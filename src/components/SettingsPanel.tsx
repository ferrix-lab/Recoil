import { ReactNode, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Check, Copy, ExternalLink, Info, Settings2, ShieldCheck } from "lucide-react";
import clsx from "clsx";
import { Settings, TRACKED_EVENTS, saveSettings } from "../lib/telemetry";
import { IS_MACOS } from "../lib/native";
import { Button, Sheet, Switch } from "./ui";

const PRIVACY_POLICY_URL = "https://github.com/CodeMaverick-143/Recoil/blob/main/PRIVACY.md";
const REPO_URL = "https://github.com/CodeMaverick-143/Recoil";

type Tab = "general" | "privacy" | "about";

interface SettingsPanelProps {
    settings: Settings;
    onChange: (settings: Settings) => void;
    onClose: () => void;
    onCheckForUpdates: () => void;
}

/** One row of a grouped settings list: label and explanation left, control right. */
function Row({ title, detail, children }: { title: string; detail?: string; children: ReactNode }) {
    return (
        <div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
            <div className="min-w-0">
                <p className="text-[13px] text-label">{title}</p>
                {detail && <p className="mt-0.5 text-[11px] leading-[15px] text-label-2">{detail}</p>}
            </div>
            {children}
        </div>
    );
}

function Group({ children }: { children: ReactNode }) {
    return <div className="divide-y divide-separator rounded-[10px] bg-fill/50">{children}</div>;
}

export function SettingsPanel({ settings, onChange, onClose, onCheckForUpdates }: SettingsPanelProps) {
    const [tab, setTab] = useState<Tab>("general");
    const [error, setError] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);
    const [launchAtLogin, setLaunchAtLogin] = useState<boolean | null>(null);
    const [version, setVersion] = useState("");

    useEffect(() => {
        invoke<boolean>("get_launch_at_login").then(setLaunchAtLogin, () => setLaunchAtLogin(null));
        getVersion().then(setVersion, () => undefined);
    }, []);

    /** Persist first and only then reflect it: a switch that silently reverts is worse than none. */
    const update = async (patch: Partial<Settings>) => {
        try {
            onChange(await saveSettings({ ...settings, ...patch }));
            setError(null);
        } catch (e) {
            setError(`Could not save: ${String(e)}`);
        }
    };

    const toggleLogin = async (enabled: boolean) => {
        try {
            setLaunchAtLogin(await invoke<boolean>("set_launch_at_login", { enabled }));
            setError(null);
        } catch (e) {
            setError(`Could not change the login item: ${String(e)}`);
        }
    };

    const copyInstallId = () => {
        if (!settings.install_id || !navigator.clipboard) return;
        navigator.clipboard.writeText(settings.install_id).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        }, () => undefined);
    };

    const TABS: { id: Tab; label: string; icon: typeof Info }[] = [
        { id: "general", label: "General", icon: Settings2 },
        { id: "privacy", label: "Privacy", icon: ShieldCheck },
        { id: "about", label: "About", icon: Info },
    ];

    return (
        <Sheet onClose={onClose} labelledBy="settings-title" width={500}>
            {/* The Settings-window toolbar: icon tabs, centred. */}
            <div className="hairline-b flex flex-col items-center bg-chrome px-4 pb-2 pt-3">
                <h2 id="settings-title" className="sr-only">Settings</h2>
                <div role="tablist" className="flex gap-1">
                    {TABS.map(({ id, label, icon: Icon }) => (
                        <button
                            key={id}
                            role="tab"
                            aria-selected={tab === id}
                            onClick={() => setTab(id)}
                            className={clsx(
                                "flex w-[72px] flex-col items-center gap-0.5 rounded-[6px] py-1.5 text-[11px] transition-colors",
                                tab === id ? "bg-press text-accent" : "text-label-2 hover:bg-hover hover:text-label",
                            )}
                        >
                            <Icon className="h-[18px] w-[18px]" strokeWidth={1.75} />
                            {label}
                        </button>
                    ))}
                </div>
            </div>

            <div className="mac-scroll min-h-[300px] overflow-y-auto px-5 py-4">
                {tab === "general" && (
                    <div className="grid gap-4">
                        <Group>
                            <Row
                                title={IS_MACOS ? "Keep Recoil in the menu bar" : "Keep Recoil in the system tray"}
                                detail={IS_MACOS
                                    ? "Listening ports are one click away in the menu bar. Recoil leaves the Dock, and closing the window hides it instead of quitting."
                                    : "Listening ports are one click away in the tray, and closing the window hides it instead of quitting."}
                            >
                                <Switch
                                    label="Menu bar mode"
                                    checked={settings.menu_bar_mode}
                                    onChange={(menu_bar_mode) => update({ menu_bar_mode })}
                                />
                            </Row>
                            <Row
                                title="Open at login"
                                detail={settings.menu_bar_mode
                                    ? "Starts quietly in the menu bar when you log in."
                                    : "Opens the Recoil window when you log in."}
                            >
                                <Switch
                                    label="Open at login"
                                    checked={launchAtLogin === true}
                                    disabled={launchAtLogin === null}
                                    onChange={toggleLogin}
                                />
                            </Row>
                        </Group>

                        <Group>
                            <Row title="Software update" detail="Updates are signed and verified before they are installed.">
                                <Button size="sm" onClick={() => { onClose(); onCheckForUpdates(); }}>
                                    Check Now
                                </Button>
                            </Row>
                        </Group>
                    </div>
                )}

                {tab === "privacy" && (
                    <div className="grid gap-4">
                        <Group>
                            <Row
                                title="Share anonymous usage counts"
                                detail="Which features get used, plus your platform and app version. Never process names, command lines, paths, ports or hostnames."
                            >
                                <Switch
                                    label="Anonymous usage analytics"
                                    checked={settings.anonymous_usage}
                                    onChange={(anonymous_usage) => update({ anonymous_usage })}
                                />
                            </Row>
                        </Group>

                        <div>
                            <p className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wide text-label-3">
                                Every event this build can send
                            </p>
                            <div className="flex flex-wrap gap-1 rounded-[10px] bg-fill/50 p-2.5">
                                {TRACKED_EVENTS.map((event) => (
                                    <span key={event} className="rounded-[4px] bg-control px-1.5 py-0.5 font-mono text-[10.5px] text-label-2 shadow-mac-sm">
                                        {event}
                                    </span>
                                ))}
                            </div>
                        </div>

                        <Group>
                            <Row title="Installation ID" detail="A random identifier for this installation — not derived from your hardware, and not sent anywhere yet.">
                                <Button size="sm" onClick={copyInstallId} disabled={!settings.install_id}>
                                    {copied ? <Check className="h-3 w-3 text-sys-green" /> : <Copy className="h-3 w-3" />}
                                    {copied ? "Copied" : "Copy"}
                                </Button>
                            </Row>
                            <p className="selectable break-all px-3.5 pb-2.5 font-mono text-[11px] text-label-2">
                                {settings.install_id || "Not generated"}
                            </p>
                        </Group>

                        <button
                            type="button"
                            onClick={() => openUrl(PRIVACY_POLICY_URL)}
                            className="flex items-center gap-1 justify-self-start px-1 text-[12px] text-accent hover:underline"
                        >
                            Privacy Policy <ExternalLink className="h-3 w-3" />
                        </button>
                    </div>
                )}

                {tab === "about" && (
                    <div className="flex flex-col items-center py-4 text-center">
                        <img src="/app-icon.png" alt="" className="h-20 w-20 drop-shadow-md" draggable={false} />
                        <h3 className="mt-3 text-[17px] font-semibold text-label">Recoil</h3>
                        <p className="tabular mt-0.5 text-[12px] text-label-2">Version {version || "—"}</p>
                        <p className="mt-3 max-w-[320px] text-[12px] leading-[17px] text-label-2">
                            Find what's holding the port. Stop it cleanly. Graceful by default,
                            and it refuses to touch the processes your session depends on.
                        </p>
                        <div className="mt-4 flex gap-2">
                            <Button size="sm" onClick={() => openUrl(REPO_URL)}>
                                Source Code <ExternalLink className="h-3 w-3" />
                            </Button>
                            <Button size="sm" onClick={() => openUrl(PRIVACY_POLICY_URL)}>
                                Privacy Policy <ExternalLink className="h-3 w-3" />
                            </Button>
                        </div>
                        <p className="mt-4 text-[11px] text-label-3">MIT License</p>
                    </div>
                )}

                {error && (
                    <p role="alert" className="mt-4 rounded-[8px] bg-sys-red/10 px-3 py-2 text-[12px] text-sys-red">
                        {error}
                    </p>
                )}
            </div>

            <div className="hairline-t flex justify-end px-5 py-3">
                <Button variant="primary" onClick={onClose}>Done</Button>
            </div>
        </Sheet>
    );
}
