import { ReactNode, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Copy, Eye, EyeOff, FolderOpen, KeyRound, Lock, Square, UserRound, X, Zap } from "lucide-react";
import clsx from "clsx";
import { Identity, PortInfo, ProcessDetails, groupPorts } from "../lib/types";
import { formatBytes, formatDuration, formatStart, redactArgs, shellQuote } from "../lib/format";
import { KIND_LABEL, ownerLabel } from "../lib/identity";
import { IS_MACOS } from "../lib/native";
import { IconButton } from "./ui";
import { AppIcon } from "./AppIcon";
import { PortBadge } from "./PortBadge";

interface InspectorProps {
  pid: number;
  /** Sockets this PID holds, when the Ports scan has them. */
  ports: PortInfo[];
  /** What the list already knows, so the header draws before details arrive. */
  preview?: (Identity & { name: string }) | null;
  live: boolean;
  onClose: () => void;
  onStop: (pid: number, name: string) => void;
  onForceStop: (pid: number, name: string) => void;
  onStopAsAdmin: (pid: number, name: string) => void;
  onReveal: (pid: number) => void;
  onCopy: (text: string, what: string) => void;
  onInspect: (pid: number) => void;
}

function Card({ title, children, className }: { title?: string; children: ReactNode; className?: string }) {
  return (
    <section className={clsx("mb-3", className)}>
      {title && <h3 className="mb-1.5 px-1 text-[11px] font-semibold text-label-2">{title}</h3>}
      <div className="overflow-hidden rounded-[10px] bg-card shadow-[0_0_0_0.5px_var(--separator)]">{children}</div>
    </section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 px-3 py-[7px] [&+&]:shadow-[inset_0_0.5px_0_var(--separator)]">
      <span className="flex-shrink-0 text-[12px] text-label-2">{label}</span>
      <span className="min-w-0 text-right text-[12px] text-label">{children}</span>
    </div>
  );
}

function Chip({ icon, children, title }: { icon?: ReactNode; children: ReactNode; title?: string }) {
  return (
    <span title={title} className="inline-flex h-[22px] items-center gap-1 rounded-full bg-fill px-2 text-[11px] font-medium text-label-2">
      {icon}
      {children}
    </span>
  );
}

export function Inspector(props: InspectorProps) {
  const { pid, ports, preview, live, onClose, onStop, onForceStop, onStopAsAdmin, onReveal, onCopy, onInspect } = props;
  const [revealSecrets, setRevealSecrets] = useState(false);

  const { data: details, isLoading } = useQuery<ProcessDetails | null>({
    queryKey: ["process_details", pid],
    queryFn: async () => await invoke("get_process_details", { pid }),
    refetchInterval: live ? 2000 : false,
  });

  const command = useMemo(() => {
    if (!details?.cmd.length) return null;
    const args = revealSecrets ? details.cmd : redactArgs(details.cmd);
    return args.map(shellQuote).join(" ");
  }, [details, revealSecrets]);

  const redacted = useMemo(
    () => !!details && redactArgs(details.cmd).join("\0") !== details.cmd.join("\0"),
    [details],
  );

  const grouped = useMemo(() => groupPorts(ports).sort((a, b) => a.port - b.port), [ports]);
  const id: (Identity & { name: string }) | null = details ?? preview ?? null;
  const name = id?.name ?? ports[0]?.name ?? `PID ${pid}`;
  const foreign = details?.owned === false;

  return (
    <aside
      aria-label={`Details for ${name}`}
      className="relative flex w-[320px] flex-shrink-0 animate-inspector-in flex-col bg-inspector shadow-[inset_0.5px_0_0_var(--separator-strong)]"
    >
      <IconButton label="Close Inspector" onClick={onClose} className="absolute right-2 top-2 z-10">
        <X className="h-4 w-4" strokeWidth={1.75} />
      </IconButton>

      <div className="mac-scroll flex-1 overflow-y-auto px-4 pb-20 pt-6">
        {/* Identity: the icon, the name, and who it belongs to. */}
        <header className="mb-4 flex flex-col items-center text-center">
          {id ? (
            <AppIcon iconKey={id.icon} name={name} kind={id.kind} size={72} badge={id.launched_by} className="mb-2.5" />
          ) : (
            <span className="mb-2.5 h-[72px] w-[72px]" />
          )}
          <h2 className="selectable max-w-full truncate text-[17px] font-semibold leading-[22px] tracking-[-0.01em] text-label" title={name}>
            {name}
          </h2>
          {id && (
            <p className="mt-0.5 text-[12px] text-label-2">
              {KIND_LABEL[id.kind]}
              {id.app_name && id.app_name !== name ? ` · ${id.app_name}` : ""}
            </p>
          )}
          <div className="mt-2.5 flex flex-wrap justify-center gap-1.5">
            {id && (
              <Chip icon={<UserRound className="h-3 w-3" strokeWidth={2} />} title={id.user ? `Runs as ${id.user}` : undefined}>
                {ownerLabel(id)}
              </Chip>
            )}
            <Chip>PID <span className="tabular font-mono">{pid}</span></Chip>
            {details && <Chip>Up {formatDuration(details.run_time)}</Chip>}
          </div>
        </header>

        {details === null && !isLoading && (
          <p className="mt-4 text-center text-[12px] text-label-2">This process has exited.</p>
        )}

        {details?.protected && (
          <div className="mb-3 flex items-start gap-2 rounded-[10px] bg-fill px-3 py-2.5 text-[11.5px] leading-[16px] text-label-2">
            <Lock className="mt-px h-3.5 w-3.5 flex-shrink-0" />
            <span>Protected — {details.protection_reason}. Recoil will not stop it.</span>
          </div>
        )}

        {grouped.length > 0 && (
          <Card title={grouped.length === 1 ? "Listening On" : `Listening On ${grouped.length} Ports`}>
            {grouped.map((group) => (
              <div key={group.key} className="flex items-center gap-3 px-3 py-2 [&+&]:shadow-[inset_0_0.5px_0_var(--separator)]">
                <PortBadge port={group.port} exposed={group.exposed} />
                <div className="min-w-0 flex-1 text-right text-[11px] leading-[15px] text-label-2">
                  {group.sockets.map((s) => (
                    <p key={`${s.family}${s.address}`} className="truncate font-mono">
                      {s.address === "*" ? (s.family === "IPv6" ? "[::]" : "0.0.0.0") : s.address}
                    </p>
                  ))}
                </div>
              </div>
            ))}
          </Card>
        )}

        {details && (
          <>
            <section className="mb-3 grid grid-cols-3 gap-2">
              {[
                ["CPU", `${details.cpu_usage.toFixed(1)}%`],
                ["Memory", formatBytes(details.memory_usage)],
                ["Virtual", formatBytes(details.virtual_memory)],
              ].map(([label, value]) => (
                <div key={label} className="rounded-[10px] bg-card px-2.5 py-2 shadow-[0_0_0_0.5px_var(--separator)]">
                  <p className="text-[10.5px] font-medium text-label-2">{label}</p>
                  <p className="tabular mt-px text-[14px] font-semibold tracking-[-0.01em] text-label">{value}</p>
                </div>
              ))}
            </section>

            {details.ancestry.length > 0 && (
              <Card title="Started By">
                {details.ancestry.map((a, index) => (
                  <button
                    key={a.pid}
                    type="button"
                    onClick={() => onInspect(a.pid)}
                    title={`Inspect ${a.name} (PID ${a.pid})`}
                    className="group flex w-full items-center gap-2.5 px-3 py-[6px] text-left hover:bg-hover [&+&]:shadow-[inset_0_0.5px_0_var(--separator)]"
                  >
                    <span className="tabular w-3 text-[10px] text-label-3">{index + 1}</span>
                    <AppIcon iconKey={a.icon} name={a.name} kind={a.kind} size={20} />
                    <span className="min-w-0 flex-1 truncate text-[12px] text-label">
                      {a.app_name && a.kind !== "tool" ? a.app_name : a.name}
                      {a.app_name && a.kind !== "tool" && a.app_name !== a.name && (
                        <span className="text-label-2"> · {a.name}</span>
                      )}
                    </span>
                    <span className="tabular font-mono text-[10.5px] text-label-3">{a.pid}</span>
                    <ChevronRight className="h-3 w-3 text-label-3 opacity-0 group-hover:opacity-100" />
                  </button>
                ))}
              </Card>
            )}

            <Card title="Details">
              <Field label="Status">{details.status}</Field>
              <Field label="User">{details.user ?? "Unknown"}{details.owned ? " (you)" : ""}</Field>
              <Field label="Started">{formatStart(details.start_time)}</Field>
              {(details.bundle || details.exe) && (
                <Field label={details.bundle ? "App" : "Executable"}>
                  <span className="selectable block break-all font-mono text-[11px] leading-[15px]">{details.bundle ?? details.exe}</span>
                </Field>
              )}
              {details.cwd && details.cwd !== "/" && (
                <Field label="Folder">
                  <span className="selectable block break-all font-mono text-[11px] leading-[15px]">{details.cwd}</span>
                </Field>
              )}
            </Card>

            {command && (
              <section className="mb-3">
                <div className="mb-1.5 flex items-center justify-between px-1">
                  <h3 className="text-[11px] font-semibold text-label-2">Command</h3>
                  <div className="-my-1 flex gap-0.5">
                    {redacted && (
                      <IconButton label={revealSecrets ? "Hide Secrets" : "Show Secrets"} onClick={() => setRevealSecrets((v) => !v)} className="h-6 w-6">
                        {revealSecrets ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </IconButton>
                    )}
                    <IconButton label="Copy Command" onClick={() => onCopy(command, "Command")} className="h-6 w-6">
                      <Copy className="h-3.5 w-3.5" />
                    </IconButton>
                  </div>
                </div>
                <p className="selectable max-h-[140px] overflow-y-auto break-all rounded-[10px] bg-card px-3 py-2.5 font-mono text-[11px] leading-[16px] text-label shadow-[0_0_0_0.5px_var(--separator)]">
                  {command}
                </p>
                {redacted && !revealSecrets && (
                  <p className="mt-1 px-1 text-[10.5px] text-label-3">Values that look like credentials are hidden.</p>
                )}
              </section>
            )}
          </>
        )}
      </div>

      {/* The panel's verbs, always in reach. */}
      {details && (
        <div className="absolute inset-x-3 bottom-3 flex items-center justify-between rounded-[12px] bg-elevated p-1 shadow-mac-md">
          <div className="flex">
            <IconButton label={IS_MACOS ? "Reveal in Finder" : "Show in File Manager"} onClick={() => onReveal(pid)} disabled={!details.exe}>
              <FolderOpen className="h-4 w-4" strokeWidth={1.75} />
            </IconButton>
            <IconButton label="Copy PID" onClick={() => onCopy(String(pid), "PID")}>
              <Copy className="h-4 w-4" strokeWidth={1.75} />
            </IconButton>
          </div>
          {!details.protected && (
            <div className="flex gap-1">
              {foreign ? (
                <button
                  type="button"
                  onClick={() => onStopAsAdmin(pid, name)}
                  className="flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] font-medium text-sys-red hover:bg-sys-red/10"
                >
                  <KeyRound className="h-3.5 w-3.5" /> Stop as Admin…
                </button>
              ) : (
                <>
                  <IconButton label="Force Stop…" onClick={() => onForceStop(pid, name)} className="hover:text-sys-red">
                    <Zap className="h-4 w-4" strokeWidth={1.75} />
                  </IconButton>
                  <button
                    type="button"
                    onClick={() => onStop(pid, name)}
                    className="flex h-7 items-center gap-1.5 rounded-[7px] bg-gradient-to-b from-[#ff5f57] to-[#e5342a] px-3.5 text-[12px] font-semibold text-white shadow-[0_0_0_0.5px_rgba(0,0,0,0.12),0_1px_2px_rgba(0,0,0,0.2),inset_0_0.5px_0_rgba(255,255,255,0.3)] hover:brightness-105 active:brightness-95"
                  >
                    <Square className="h-2.5 w-2.5 fill-current" /> Stop
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
