/** Shapes returned by the Rust commands in `src-tauri/src/main.rs`. */

/** What a process is, in the terms a person thinks in (`src-tauri/src/identity.rs`). */
export type ProcessKind = "app" | "background" | "helper" | "tool" | "service" | "system";

export interface AppRef {
  pid: number;
  name: string;
  /** Key for `get_icons`. */
  icon?: string | null;
}

export interface Identity {
  kind: ProcessKind;
  /** The app the process belongs to, if any. */
  app_name?: string | null;
  /** Key for `get_icons`: the app bundle, or the executable. */
  icon?: string | null;
  /** Login name of the owning user. */
  user?: string | null;
  /** Owned by the current user. `null` when the OS would not say. */
  owned?: boolean | null;
  /** The terminal, editor or app that started it. */
  launched_by?: AppRef | null;
}

export interface PortInfo extends Identity {
  pid: number;
  name: string;
  port: number;
  protocol: string;
  family: "IPv4" | "IPv6" | string;
  address: string;
  /** Reachable from other machines, not only this one. */
  exposed: boolean;
  protected: boolean;
  /** Folder the server was started in, `~`-abbreviated. */
  cwd?: string | null;
}

export interface ProcessInfo extends Identity {
  pid: number;
  name: string;
  cpu_usage: number;
  memory_usage: number;
  protected: boolean;
}

export interface Ancestor {
  pid: number;
  name: string;
  kind: ProcessKind;
  app_name?: string | null;
  icon?: string | null;
}

export interface ProcessDetails extends Identity {
  pid: number;
  name: string;
  exe?: string | null;
  bundle?: string | null;
  cmd: string[];
  cwd?: string | null;
  /** Parent first, up to launchd. */
  ancestry: Ancestor[];
  start_time: number;
  run_time: number;
  cpu_usage: number;
  memory_usage: number;
  virtual_memory: number;
  status: string;
  protected: boolean;
  protection_reason?: string | null;
}

export interface KillOutcome {
  pid: number;
  name: string;
  signal: "SIGTERM" | "SIGKILL";
  escalated: boolean;
}

export interface KillFailure {
  pid: number;
  name: string;
  kind: string;
  message: string;
}

export interface BatchKillReport {
  killed: KillOutcome[];
  failed: KillFailure[];
}

export interface GlobalStats {
  cpu_usage: number;
  memory_total: number;
  memory_used: number;
}

export interface ScanError {
  kind: string;
  message: string;
  hint: string;
}

export function isScanError(error: unknown): error is ScanError {
  return typeof error === "object" && error !== null && "kind" in error && "hint" in error;
}

export function isKillFailure(error: unknown): error is KillFailure {
  return typeof error === "object" && error !== null && "kind" in error && "message" in error;
}

/**
 * One listening port of one process. lsof reports a socket per address family and bound
 * address; people think of "node on :3000", so those are folded together here.
 */
export interface PortGroup {
  key: string;
  pid: number;
  port: number;
  /** Every socket behind this row. */
  sockets: PortInfo[];
  /** Reachable from other machines on any of its addresses. */
  exposed: boolean;
  first: PortInfo;
}

export function groupPorts(ports: PortInfo[]): PortGroup[] {
  const groups = new Map<string, PortGroup>();
  for (const p of ports) {
    const key = `${p.pid}:${p.port}`;
    const group = groups.get(key);
    if (group) {
      group.sockets.push(p);
      group.exposed ||= p.exposed;
    } else {
      groups.set(key, { key, pid: p.pid, port: p.port, sockets: [p], exposed: p.exposed, first: p });
    }
  }
  return [...groups.values()];
}
