import { trackEvent } from "@aptabase/tauri";
import { invoke } from "@tauri-apps/api/core";

export interface Settings {
    /** Anonymous usage counts. Never process names, paths, command lines, or ports. */
    anonymous_usage: boolean;
    /** True until the user has dismissed the first-run disclosure. */
    first_run: boolean;
    /** Random UUIDv4 identifying the installation, not the person. Owned by the backend. */
    install_id: string;
    /** Live in the menu bar / tray, without a Dock icon. */
    menu_bar_mode: boolean;
}

/**
 * Every event this build can send, so `TELEMETRY.md`, `PRIVACY.md` and the settings panel
 * stay honest. `app_started` and `app_panicked` originate in Rust; the rest are sent here.
 */
export const TRACKED_EVENTS = [
    "app_started",
    "app_panicked",
    "view_changed",
    "single_kill_executed",
    "batch_kill_executed",
    "kill_failed",
    "scan_failed",
    "update_available",
    "update_started",
    "update_installed",
    "update_failed",
    "ui_crashed",
] as const;

type EventProps = Record<string, string | number>;

/**
 * `null` until the persisted setting has been read. Events raised before that are held
 * rather than sent, because assuming consent for the first few events is exactly the
 * behaviour an opt-out is supposed to prevent.
 */
let enabled: boolean | null = null;
let queue: Array<[string, EventProps | undefined]> = [];

function send(name: string, props?: EventProps) {
    // Telemetry must never surface as an unhandled rejection in the app.
    trackEvent(name, props).catch(() => undefined);
}

export function track(name: string, props?: EventProps) {
    if (enabled === null) {
        queue.push([name, props]);
        return;
    }
    if (!enabled) return;
    send(name, props);
}

function apply(settings: Settings) {
    enabled = settings.anonymous_usage;
    const held = queue;
    queue = [];
    if (enabled) held.forEach(([name, props]) => send(name, props));
}

export async function loadSettings(): Promise<Settings> {
    try {
        const settings = await invoke<Settings>("get_settings");
        apply(settings);
        return settings;
    } catch {
        // If settings cannot be read, stay silent rather than guessing consent.
        const silent: Settings = { anonymous_usage: false, first_run: false, install_id: "", menu_bar_mode: false };
        apply(silent);
        return silent;
    }
}

export async function saveSettings(settings: Settings): Promise<Settings> {
    const saved = await invoke<Settings>("set_settings", { settings });
    apply(saved);
    return saved;
}
