import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";

/**
 * Native app icons, fetched once per key and shared by every row that shows them.
 *
 * Rows ask for icons as they render; requests made in the same tick are batched into one
 * `get_icons` call. `undefined` = not asked yet or in flight, `null` = no icon exists (the
 * caller draws its own glyph).
 */

const cache = new Map<string, string | null>();
const queued = new Set<string>();
const listeners = new Set<() => void>();
let flushScheduled = false;
/** Bumped whenever the cache changes, so subscribers re-read. */
let version = 0;

const BATCH = 96;

function notify() {
  version++;
  listeners.forEach((listener) => listener());
}

async function flush() {
  flushScheduled = false;
  const keys = [...queued];
  queued.clear();
  for (let i = 0; i < keys.length; i += BATCH) {
    const chunk = keys.slice(i, i + BATCH);
    try {
      const entries = await invoke<{ key: string; url: string | null }[]>("get_icons", { keys: chunk });
      entries.forEach((entry) => cache.set(entry.key, entry.url));
    } catch {
      chunk.forEach((key) => cache.set(key, null));
    }
    notify();
  }
}

function request(key: string) {
  if (cache.has(key) || queued.has(key)) return;
  queued.add(key);
  if (!flushScheduled) {
    flushScheduled = true;
    queueMicrotask(() => void flush());
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The icon for a key: a data URL, `null` when there is none, `undefined` while loading. */
export function useIcon(key: string | null | undefined): string | null | undefined {
  useSyncExternalStore(subscribe, () => version);
  if (!key) return null;
  if (!cache.has(key)) request(key);
  return cache.get(key);
}
