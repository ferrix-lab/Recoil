import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";

export const IS_MACOS = typeof navigator !== "undefined" && /Mac/i.test(navigator.userAgent);

/** ⌘ on macOS, Ctrl elsewhere — for rendering shortcut hints. */
export const MOD = IS_MACOS ? "⌘" : "Ctrl+";
export const ALT = IS_MACOS ? "⌥" : "Alt+";
export const SHIFT = IS_MACOS ? "⇧" : "Shift+";

/**
 * Ids sent by the native menu (`src-tauri/src/menu.rs`). On Linux there is no menu bar, so
 * `useShortcuts` raises the same ids from the keyboard.
 */
export type MenuAction =
  | "settings"
  | "check_updates"
  | "view_ports"
  | "view_processes"
  | "find"
  | "refresh"
  | "get_info"
  | "stop"
  | "reveal"
  | "copy_pid"
  | "shortcuts"
  | "github";

/** Subscribe to native menu actions. The latest handler is always the one called. */
export function useMenuActions(handler: (action: MenuAction) => void) {
  const ref = useRef(handler);
  ref.current = handler;

  useEffect(() => {
    const unlisten = listen<string>("menu", (event) => ref.current(event.payload as MenuAction));
    return () => {
      unlisten.then((stop) => stop()).catch(() => undefined);
    };
  }, []);
}

/** Subscribe to any backend event with an always-current handler. */
export function useBackendEvent<T>(name: string, handler: (payload: T) => void) {
  const ref = useRef(handler);
  ref.current = handler;

  useEffect(() => {
    const unlisten = listen<T>(name, (event) => ref.current(event.payload));
    return () => {
      unlisten.then((stop) => stop()).catch(() => undefined);
    };
  }, [name]);
}

/**
 * Keyboard equivalents for the menu. On macOS the menu's own accelerators fire first and
 * the webview never sees these keys, so this only does work on Linux — except for the few
 * shortcuts that have no menu item.
 */
export function shortcutToAction(e: KeyboardEvent): MenuAction | null {
  const mod = IS_MACOS ? e.metaKey : e.ctrlKey;
  if (!mod) return null;
  const key = e.key.toLowerCase();
  if (e.altKey && key === "q") return "stop";
  if (e.altKey && key === "r") return "reveal";
  if (e.shiftKey && key === "c") return "copy_pid";
  if (e.altKey || e.shiftKey) return null;
  switch (key) {
    case ",": return "settings";
    case "1": return "view_ports";
    case "2": return "view_processes";
    case "f": return "find";
    case "k": return "find";
    case "r": return "refresh";
    case "i": return "get_info";
    case "/": return "shortcuts";
    default: return null;
  }
}
