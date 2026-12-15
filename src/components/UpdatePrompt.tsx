import { useCallback, useEffect, useRef, useState } from "react";
import { check, Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { AlertTriangle, CheckCircle2, Download, X } from "lucide-react";
import { track } from "../lib/telemetry";
import { Button } from "./ui";

type Status = "idle" | "checking" | "available" | "downloading" | "ready" | "relaunch_failed" | "error" | "current";

const CHECK_EVERY_MS = 30 * 60 * 1000;

interface UpdatePromptProps {
  /** Increments each time the user asks for a check (menu or Settings). */
  manualCheck: number;
}

/**
 * Update notice as a small floating panel under the toolbar.
 *
 * Automatic checks are quiet when they fail — an offline laptop should not get a fresh
 * error banner every half hour — but are still counted. A check the user asked for always
 * answers, including "you're up to date". Relaunching needs the process plugin; if it is
 * refused anyway, the panel says so and offers a manual restart rather than hanging on
 * "Relaunching…".
 */
export function UpdatePrompt({ manualCheck }: UpdatePromptProps) {
  const [update, setUpdate] = useState<Update | null>(null);
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);
  const [downloaded, setDownloaded] = useState(0);
  const [contentLength, setContentLength] = useState<number | null>(null);
  const statusRef = useRef<Status>("idle");
  statusRef.current = status;

  const runCheck = useCallback(async (manual: boolean) => {
    // A periodic check landing mid-download used to reset the panel and offer the
    // download button again, which started a second download.
    if (["downloading", "ready", "relaunch_failed"].includes(statusRef.current)) return;
    if (manual) setStatus("checking");
    try {
      const available = await check();
      if (available) {
        setUpdate(available);
        setStatus("available");
        track("update_available", { version: available.version });
      } else {
        setStatus(manual ? "current" : (s) => (s === "checking" ? "idle" : s));
      }
    } catch (e) {
      console.error("Update check failed:", e);
      track("update_failed", { stage: "check" });
      if (manual) {
        setError("Could not reach the update server. Check your connection and try again.");
        setStatus("error");
      }
    }
  }, []);

  useEffect(() => {
    runCheck(false);
    const interval = setInterval(() => runCheck(false), CHECK_EVERY_MS);
    return () => clearInterval(interval);
  }, [runCheck]);

  useEffect(() => {
    if (manualCheck > 0) runCheck(true);
  }, [manualCheck, runCheck]);

  // "Up to date" is an answer, not a state to keep on screen.
  useEffect(() => {
    if (status !== "current") return;
    const timer = setTimeout(() => setStatus("idle"), 3500);
    return () => clearTimeout(timer);
  }, [status]);

  const restart = async () => {
    try {
      await relaunch();
    } catch (e) {
      console.error("Relaunch failed:", e);
      setStatus("relaunch_failed");
    }
  };

  const install = async () => {
    if (!update) return;
    try {
      setStatus("downloading");
      setDownloaded(0);
      setContentLength(null);
      track("update_started", {});

      await update.downloadAndInstall((event) => {
        if (event.event === "Started") {
          setContentLength(event.data.contentLength ?? null);
        } else if (event.event === "Progress") {
          setDownloaded((prev) => prev + event.data.chunkLength);
        }
      });

      setStatus("ready");
      track("update_installed", {});
      setTimeout(restart, 1200);
    } catch (e) {
      console.error("Update failed:", e);
      setStatus("error");
      setError("The download or signature check failed. Reinstalling from the releases page is the reliable fix.");
      track("update_failed", { stage: "install" });
    }
  };

  if (status === "idle") return null;

  const dismiss = () => {
    setStatus("idle");
    setError(null);
  };
  const percent = contentLength ? Math.min(100, (downloaded / contentLength) * 100) : null;
  const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);
  const dismissable = status !== "downloading" && status !== "ready";

  let icon = <Download className="h-4 w-4 text-accent" />;
  let title = "Checking for updates…";
  let body: string | null = null;

  switch (status) {
    case "available":
      title = `Recoil ${update?.version} is available`;
      body = "Install it now — Recoil will restart when it is done.";
      break;
    case "downloading":
      title = "Downloading update…";
      break;
    case "ready":
      title = "Update installed";
      body = "Restarting Recoil…";
      icon = <CheckCircle2 className="h-4 w-4 text-sys-green" />;
      break;
    case "relaunch_failed":
      title = "Update installed";
      body = "Recoil could not restart itself. Quit and reopen it to finish.";
      icon = <CheckCircle2 className="h-4 w-4 text-sys-green" />;
      break;
    case "current":
      title = "Recoil is up to date";
      icon = <CheckCircle2 className="h-4 w-4 text-sys-green" />;
      break;
    case "error":
      title = "Update failed";
      body = error;
      icon = <AlertTriangle className="h-4 w-4 text-sys-orange" />;
      break;
  }

  return (
    <div className="absolute right-3 top-[60px] z-40 w-[320px] animate-pop-in">
      <div role="status" className="material rounded-[12px] p-3.5 shadow-mac-lg">
        <div className="flex items-start gap-2.5">
          <span className="mt-px">{icon}</span>
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-semibold text-label">{title}</p>
            {body && <p className="mt-0.5 text-[12px] leading-[16px] text-label-2">{body}</p>}

            {(status === "downloading" || status === "checking") && (
              <div className="mt-2.5">
                <div className="h-[5px] w-full overflow-hidden rounded-full bg-fill">
                  {percent !== null ? (
                    <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${percent}%` }} />
                  ) : (
                    <div className="h-full w-1/3 animate-indeterminate rounded-full bg-accent" />
                  )}
                </div>
                {status === "downloading" && (
                  <p className="tabular mt-1 text-[11px] text-label-2">
                    {mb(downloaded)}{contentLength ? ` of ${mb(contentLength)}` : ""} MB
                  </p>
                )}
              </div>
            )}

            {status === "available" && (
              <div className="mt-2.5 flex gap-2">
                <Button size="sm" variant="primary" onClick={install}>Install and Restart</Button>
                <Button size="sm" onClick={dismiss}>Later</Button>
              </div>
            )}
            {status === "relaunch_failed" && (
              <div className="mt-2.5">
                <Button size="sm" variant="primary" onClick={restart}>Try Restart Again</Button>
              </div>
            )}
          </div>
          {dismissable && (
            <button
              type="button"
              onClick={dismiss}
              aria-label="Dismiss"
              className="-mr-1 rounded-full p-0.5 text-label-3 hover:bg-hover hover:text-label"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
