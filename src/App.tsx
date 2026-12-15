import { MouseEvent as ReactMouseEvent, ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  ArrowDown, ArrowUp, CheckCircle2, Info, MoreHorizontal, PanelLeft, PanelRight, Search, ShieldCheck, Square, TriangleAlert, X,
} from "lucide-react";
import clsx from "clsx";

import { loadSettings, saveSettings, Settings, track } from "./lib/telemetry";
import {
  BatchKillReport, GlobalStats, Identity, isKillFailure, isScanError, KillFailure, KillOutcome, PortGroup, PortInfo, ProcessInfo,
  groupPorts,
} from "./lib/types";
import { formatBytes } from "./lib/format";
import { describe, ownerLabel } from "./lib/identity";
import { IS_MACOS, MenuAction, MOD, shortcutToAction, useBackendEvent, useMenuActions } from "./lib/native";
import { MenuEntry, showContextMenu } from "./lib/contextMenu";
import { Button, IconButton, Kbd } from "./components/ui";
import { ConfirmKillDialog, KillTarget } from "./components/ConfirmKillDialog";
import { Toasts, Toast } from "./components/Toasts";
import { SettingsPanel } from "./components/SettingsPanel";
import { FirstRunNotice } from "./components/FirstRunNotice";
import { UpdatePrompt } from "./components/UpdatePrompt";
import { ShortcutsSheet } from "./components/ShortcutsSheet";
import { Inspector } from "./components/Inspector";
import { AppIcon } from "./components/AppIcon";
import { PortBadge } from "./components/PortBadge";
import { Section, SECTIONS, Sidebar } from "./components/Sidebar";

type SortKey = "port" | "name" | "owner" | "cpu" | "memory";
interface Sort { key: SortKey; desc: boolean }

const PORT_SECTIONS: Section[] = ["ports", "exposed"];
const isPortSection = (s: Section) => PORT_SECTIONS.includes(s);

/** What the user can actually do about each failure kind the backend reports. */
const FAILURE_HINTS: Record<string, string> = {
  permission_denied: "It belongs to another user.",
  not_found: "It had already exited.",
  protected: "Recoil refuses to stop processes your session depends on.",
  unsupported: "Not supported on this platform.",
};

/** One line in the list: a port, a process, or an app with all its helpers. */
interface Row {
  key: string;
  /** The process actions target. For an app, its main process. */
  pid: number;
  /** Every process behind the row (an app's helpers included). */
  pids: number[];
  name: string;
  id: Identity;
  protected: boolean;
  subtitle: string;
  /** Ports the row's processes listen on. */
  ports: PortGroup[];
  port?: PortGroup;
  cpu?: number;
  memory?: number;
  count?: number;
}

/** Below this width the sidebar would squeeze the list; it becomes an overlay instead. */
const NARROW = "(max-width: 779px)";

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mql = window.matchMedia(query);
    const sync = () => setMatches(mql.matches);
    mql.addEventListener("change", sync);
    return () => mql.removeEventListener("change", sync);
  }, [query]);
  return matches;
}

export default function App() {
  const queryClient = useQueryClient();
  const [section, setSection] = useState<Section>("ports");
  const [search, setSearch] = useState("");
  const [portSort, setPortSort] = useState<Sort>({ key: "port", desc: false });
  const [procSort, setProcSort] = useState<Sort>({ key: "cpu", desc: true });
  /** Selected row keys. Batch actions only ever touch this set — never "everything matching". */
  const [selection, setSelection] = useState<Set<string>>(new Set());
  /** The row keyboard and ⇧-click extend from, and the one single-row commands act on. */
  const [anchor, setAnchor] = useState<string | null>(null);
  const [inspectPid, setInspectPid] = useState<number | null>(null);
  const [confirming, setConfirming] = useState<{ targets: KillTarget[]; force: boolean } | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [manualUpdateCheck, setManualUpdateCheck] = useState(0);
  const [hovering, setHovering] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [altHeld, setAltHeld] = useState(false);
  const narrow = useMediaQuery(NARROW);
  const frozenOrder = useRef<string[] | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const nextToastId = useRef(0);

  // Native vibrancy sits behind the window on macOS; the CSS needs to know to let it through.
  useLayoutEffect(() => {
    document.documentElement.classList.toggle("vibrant", IS_MACOS);
  }, []);

  // ⌥ turns Stop into Force Stop, as it turns Quit into Force Quit in the Dock.
  useEffect(() => {
    const sync = (e: KeyboardEvent) => setAltHeld(e.altKey);
    const clear = () => setAltHeld(false);
    window.addEventListener("keydown", sync);
    window.addEventListener("keyup", sync);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("keydown", sync);
      window.removeEventListener("keyup", sync);
      window.removeEventListener("blur", clear);
    };
  }, []);

  // ---- Toasts --------------------------------------------------------------------------

  const pushToast = useCallback((toast: Omit<Toast, "id">) => {
    setToasts((prev) => [...prev.slice(-2), { ...toast, id: ++nextToastId.current }]);
  }, []);
  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
  }, []);

  // ---- Polling -------------------------------------------------------------------------

  // Polling every two seconds while nobody is looking is pure battery cost on a tool
  // people leave open. React Query refetches on focus, so the list is fresh on return.
  const [active, setActive] = useState(true);
  useEffect(() => {
    const sync = () => setActive(!document.hidden && document.hasFocus());
    sync();
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("focus", sync);
    window.addEventListener("blur", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("focus", sync);
      window.removeEventListener("blur", sync);
    };
  }, []);
  const portView = isPortSection(section);

  // Both lists stay warm: the sidebar counts both, and process rows show their ports.
  // Whichever one is off-screen refreshes less often.
  const { data: ports = [], isLoading: loadingPorts, error: portsError } = useQuery<PortInfo[]>({
    queryKey: ["active_ports"],
    queryFn: async () => await invoke("get_active_ports"),
    refetchInterval: active ? (portView || inspectPid !== null ? 2000 : 5000) : false,
    retry: false,
  });

  const { data: processes = [], isLoading: loadingProcs } = useQuery<ProcessInfo[]>({
    queryKey: ["all_processes"],
    queryFn: async () => await invoke("get_all_processes"),
    refetchInterval: active ? (portView ? 6000 : 2000) : false,
  });

  const { data: stats } = useQuery<GlobalStats>({
    queryKey: ["global_stats"],
    queryFn: async () => await invoke("get_global_stats"),
    refetchInterval: active ? 2000 : false,
  });

  useEffect(() => {
    if (portsError) track("scan_failed", { kind: isScanError(portsError) ? portsError.kind : "unknown" });
  }, [portsError]);

  const refreshAll = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["active_ports"] });
    queryClient.invalidateQueries({ queryKey: ["all_processes"] });
    queryClient.invalidateQueries({ queryKey: ["process_details"] });
  }, [queryClient]);

  // ---- Rows ----------------------------------------------------------------------------

  const portGroups = useMemo(() => groupPorts(ports), [ports]);
  const portsByPid = useMemo(() => {
    const map = new Map<number, PortGroup[]>();
    portGroups.forEach((g) => map.set(g.pid, [...(map.get(g.pid) ?? []), g]));
    map.forEach((list) => list.sort((a, b) => a.port - b.port));
    return map;
  }, [portGroups]);

  /** Apps, with every helper and renderer counted against the app the user knows. */
  const appRows = useMemo<Row[]>(() => {
    const apps = new Map<string, ProcessInfo[]>();
    for (const p of processes) {
      if (!(p.kind === "app" || p.kind === "background" || p.kind === "helper") || !p.icon) continue;
      apps.set(p.icon, [...(apps.get(p.icon) ?? []), p]);
    }
    const rows: Row[] = [];
    apps.forEach((members, bundle) => {
      const main = members.find((m) => m.kind === "app" || m.kind === "background");
      // Helpers whose app is not running (an XPC service, a lone agent) are not an app.
      if (!main) return;
      const appPorts = members.flatMap((m) => portsByPid.get(m.pid) ?? []).sort((a, b) => a.port - b.port);
      rows.push({
        key: `app:${bundle}`,
        pid: main.pid,
        pids: members.map((m) => m.pid),
        name: main.app_name ?? main.name,
        id: main,
        protected: main.protected,
        subtitle: `${main.kind === "background" ? "Background app" : "App"} · ${members.length} ${members.length === 1 ? "process" : "processes"}`,
        ports: appPorts,
        cpu: members.reduce((sum, m) => sum + m.cpu_usage, 0),
        memory: members.reduce((sum, m) => sum + m.memory_usage, 0),
        count: members.length,
      });
    });
    return rows;
  }, [processes, portsByPid]);

  const counts = useMemo(() => ({
    ports: portGroups.length,
    exposed: portGroups.filter((g) => g.exposed).length,
    apps: appRows.length,
    background: processes.filter((p) => p.kind === "background" || p.kind === "service").length,
    mine: processes.filter((p) => p.owned === true).length,
    all: processes.length,
  }), [portGroups, appRows, processes]);

  const rows = useMemo<Row[]>(() => {
    const term = search.trim().toLowerCase();
    // A bare number is most likely a port or PID: match it exactly rather than as a substring.
    const numeric = /^:?\d+$/.test(term) ? Number(term.replace(":", "")) : null;
    const matches = (row: Row) => {
      if (!term) return true;
      if (numeric !== null) return row.pids.includes(numeric) || row.ports.some((g) => g.port === numeric);
      return [row.name, row.id.app_name, row.id.launched_by?.name, row.id.user, row.subtitle]
        .some((field) => field?.toLowerCase().includes(term));
    };

    let list: Row[];
    if (portView) {
      list = portGroups
        .filter((g) => section !== "exposed" || g.exposed)
        .map((g) => ({
          key: g.key,
          pid: g.pid,
          pids: [g.pid],
          name: g.first.name,
          id: g.first,
          protected: g.first.protected,
          subtitle: describe(g.first, { cwd: g.first.cwd }),
          ports: [g],
          port: g,
        }));
    } else if (section === "apps") {
      list = appRows;
    } else {
      list = processes
        .filter((p) =>
          section === "all" ? true
            : section === "mine" ? p.owned === true
              : p.kind === "background" || p.kind === "service")
        .map((p) => ({
          key: String(p.pid),
          pid: p.pid,
          pids: [p.pid],
          name: p.name,
          id: p,
          protected: p.protected,
          subtitle: describe(p),
          ports: portsByPid.get(p.pid) ?? [],
          cpu: p.cpu_usage,
          memory: p.memory_usage,
        }));
    }

    const matched = list.filter(matches);
    const sort = portView ? portSort : procSort;
    const dir = sort.desc ? -1 : 1;
    matched.sort((a, b) => {
      const primary =
        sort.key === "port" ? (a.port?.port ?? 0) - (b.port?.port ?? 0)
          : sort.key === "cpu" ? (a.cpu ?? 0) - (b.cpu ?? 0)
            : sort.key === "memory" ? (a.memory ?? 0) - (b.memory ?? 0)
              : sort.key === "owner" ? ownerLabel(a.id).localeCompare(ownerLabel(b.id))
                : a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
      return primary * dir || a.name.localeCompare(b.name) || a.pid - b.pid;
    });
    return matched;
  }, [portView, section, portGroups, appRows, processes, portsByPid, search, portSort, procSort]);

  // While the pointer is over the list, keep the order from the moment it arrived: CPU and
  // memory sorts reorder constantly, and a row must not slide under a cursor about to click.
  const displayed = useMemo(() => {
    if (!hovering) {
      frozenOrder.current = rows.map((r) => r.key);
      return rows;
    }
    const order = frozenOrder.current;
    if (!order) return rows;
    const rank = new Map(order.map((key, i) => [key, i]));
    return [...rows].sort((a, b) => (rank.get(a.key) ?? 1e9) - (rank.get(b.key) ?? 1e9));
  }, [rows, hovering]);

  const rowByKey = useMemo(() => new Map(displayed.map((r) => [r.key, r])), [displayed]);
  const anchorRow = anchor ? rowByKey.get(anchor) ?? null : null;

  /** Forget selected rows that have gone, so a stale selection can never target a recycled PID. */
  useEffect(() => {
    setSelection((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set([...prev].filter((key) => rowByKey.has(key)));
      return next.size === prev.size ? prev : next;
    });
  }, [rowByKey]);

  const selectedRows = useMemo(
    () => [...selection].map((key) => rowByKey.get(key)).filter((r): r is Row => !!r),
    [selection, rowByKey],
  );

  const targetOf = (row: Row): KillTarget => ({ pid: row.pid, name: row.name, icon: row.id.icon, kind: row.id.kind });

  /** Every distinct process the selection would stop. Protected rows are never targets. */
  const selectedTargets = useMemo<KillTarget[]>(() => {
    const seen = new Set<number>();
    return selectedRows
      .filter((r) => !r.protected)
      .map(targetOf)
      .filter((t) => (seen.has(t.pid) ? false : (seen.add(t.pid), true)));
  }, [selectedRows]);

  const selectSection = useCallback((next: Section) => {
    setSection(next);
    setSelection(new Set());
    setAnchor(null);
    setOverlayOpen(false);
  }, []);

  useEffect(() => {
    track("view_changed", { mode: isPortSection(section) ? "ports" : "all" });
  }, [section]);

  // ---- Killing -------------------------------------------------------------------------

  const afterKill = useCallback((pids: number[]) => {
    refreshAll();
    setSelection((prev) => {
      const next = new Set([...prev].filter((key) => !pids.includes(rowByKey.get(key)?.pid ?? -1)));
      return next.size === prev.size ? prev : next;
    });
  }, [refreshAll, rowByKey]);

  const elevatedMutation = useMutation<KillOutcome, unknown, { pid: number; name: string; force: boolean }>({
    mutationFn: async ({ pid, force }) => await invoke("kill_process_elevated", { pid, force }),
    onSuccess: (outcome) => {
      afterKill([outcome.pid]);
      pushToast({ tone: "success", title: `Stopped ${outcome.name}`, detail: "Stopped with administrator rights." });
    },
    onError: (error, { name }) => {
      if (isKillFailure(error) && error.kind === "cancelled") return;
      pushToast({
        tone: "error",
        title: `Could not stop ${name}`,
        detail: isKillFailure(error) ? error.message : String(error),
      });
    },
  });

  const stopAsAdmin = useCallback(
    (pid: number, name: string, force = false) => elevatedMutation.mutate({ pid, name, force }),
    [elevatedMutation],
  );

  const reportFailure = useCallback((failure: KillFailure) => {
    pushToast({
      tone: "error",
      title: `Could not stop ${failure.name}`,
      detail: FAILURE_HINTS[failure.kind] ?? failure.message,
      action: failure.kind === "permission_denied"
        ? { label: "Stop with Administrator Password…", run: () => stopAsAdmin(failure.pid, failure.name) }
        : undefined,
    });
  }, [pushToast, stopAsAdmin]);

  const reportOutcome = useCallback((outcome: KillOutcome) => {
    pushToast({
      tone: "success",
      title: `Stopped ${outcome.name}`,
      detail: outcome.escalated ? "It ignored the request to quit, so it was forced." : undefined,
    });
  }, [pushToast]);

  const telemetryMode = portView ? "ports" : "all";

  /** One-click graceful stop: SIGTERM, three-second grace, SIGKILL only if ignored. */
  const killMutation = useMutation<KillOutcome, unknown, number>({
    mutationFn: async (pid) => await invoke("kill_process", { pid, force: false }),
    onSuccess: (outcome) => {
      afterKill([outcome.pid]);
      reportOutcome(outcome);
      track("single_kill_executed", { mode: telemetryMode, signal: outcome.signal, escalated: outcome.escalated ? 1 : 0 });
    },
    onError: (error) => {
      if (isKillFailure(error)) {
        reportFailure(error);
        track("kill_failed", { mode: telemetryMode, kind: error.kind });
      } else {
        pushToast({ tone: "error", title: "Could not stop that process", detail: String(error) });
      }
    },
  });

  const batchMutation = useMutation<BatchKillReport, unknown, { pids: number[]; force: boolean }>({
    mutationFn: async ({ pids, force }) => await invoke("kill_processes", { pids, force }),
    onSuccess: (report, variables) => {
      afterKill(report.killed.map((o) => o.pid));
      setConfirming(null);

      if (report.killed.length === 1) reportOutcome(report.killed[0]);
      else if (report.killed.length > 1) {
        const escalated = report.killed.filter((o) => o.escalated).length;
        pushToast({
          tone: "success",
          title: `Stopped ${report.killed.length} processes`,
          detail: escalated > 0 ? `${escalated} ignored the request to quit and were forced.` : undefined,
        });
      }

      if (report.failed.length === 1) reportFailure(report.failed[0]);
      else if (report.failed.length > 1) {
        const foreign = report.failed.filter((f) => f.kind === "permission_denied");
        pushToast({
          tone: "error",
          title: `${report.failed.length} processes could not be stopped`,
          detail: report.failed.map((f) => f.name).join(", "),
          action: foreign.length === 1
            ? { label: "Stop with Administrator Password…", run: () => stopAsAdmin(foreign[0].pid, foreign[0].name, variables.force) }
            : undefined,
        });
      }

      track("batch_kill_executed", {
        count: variables.pids.length,
        killed: report.killed.length,
        failed: report.failed.length,
        forced: variables.force ? 1 : 0,
        mode: telemetryMode,
      });
    },
    onError: (error) => {
      setConfirming(null);
      pushToast({ tone: "error", title: "Could not stop those processes", detail: String(error) });
    },
  });

  const stopNow = useCallback((pid: number) => killMutation.mutate(pid), [killMutation]);
  const requestStop = useCallback((targets: KillTarget[], force: boolean) => {
    if (targets.length > 0) setConfirming({ targets, force });
  }, []);

  /** The row's primary action. Ports stop at once (that is what Recoil is for); an app is
   * a bigger thing to lose and always asks first. ⌥ makes it a Force Stop. */
  const stopRow = useCallback((row: Row, force: boolean) => {
    if (row.protected) return;
    if (row.id.owned === false && !force) {
      stopAsAdmin(row.pid, row.name);
    } else if (force || section === "apps") {
      requestStop([targetOf(row)], force);
    } else {
      stopNow(row.pid);
    }
  }, [section, stopAsAdmin, requestStop, stopNow]);

  // Stops started from the menu bar report back here.
  useBackendEvent<{ outcome: KillOutcome | null; failure: KillFailure | null }>("tray-kill", (payload) => {
    if (payload.outcome) {
      afterKill([payload.outcome.pid]);
      reportOutcome(payload.outcome);
    } else if (payload.failure) {
      reportFailure(payload.failure);
    }
  });

  // ---- Small actions -------------------------------------------------------------------

  const copyText = useCallback((text: string, what: string) => {
    if (!navigator.clipboard) return;
    navigator.clipboard.writeText(text).then(
      () => pushToast({ tone: "info", title: `${what} copied` }),
      () => undefined,
    );
  }, [pushToast]);

  const reveal = useCallback((pid: number) => {
    invoke("reveal_process", { pid }).catch((e) =>
      pushToast({ tone: "error", title: `Could not show it in ${IS_MACOS ? "Finder" : "the file manager"}`, detail: String(e) }),
    );
  }, [pushToast]);

  const focusSearch = useCallback(() => {
    searchRef.current?.focus();
    searchRef.current?.select();
  }, []);

  /** The row a Process-menu command acts on: the anchor row, else the inspected process. */
  const subject = useMemo(() => {
    if (anchorRow) return anchorRow;
    if (inspectPid !== null) {
      const proc = processes.find((p) => p.pid === inspectPid);
      if (proc) return { key: String(proc.pid), pid: proc.pid, pids: [proc.pid], name: proc.name, id: proc, protected: proc.protected, subtitle: "", ports: [] } satisfies Row;
    }
    return null;
  }, [anchorRow, inspectPid, processes]);

  const modalOpen = !!confirming || showSettings || showShortcuts || !!settings?.first_run;

  const runAction = useCallback((action: MenuAction) => {
    switch (action) {
      case "settings": setShowSettings(true); break;
      case "shortcuts": setShowShortcuts(true); break;
      case "check_updates": setManualUpdateCheck((n) => n + 1); break;
      case "github": openUrl("https://github.com/CodeMaverick-143/Recoil").catch(() => undefined); break;
      case "view_ports": selectSection("ports"); break;
      case "view_processes": selectSection("apps"); break;
      case "find": focusSearch(); break;
      case "refresh": refreshAll(); break;
      case "get_info": if (subject) setInspectPid(subject.pid); break;
      case "stop":
        if (selectedTargets.length > 1) requestStop(selectedTargets, false);
        else if (subject && !subject.protected) requestStop([targetOf(subject)], false);
        break;
      case "reveal": if (subject) reveal(subject.pid); break;
      case "copy_pid": if (subject) copyText(String(subject.pid), "PID"); break;
    }
  }, [selectSection, focusSearch, refreshAll, subject, selectedTargets, requestStop, reveal, copyText]);

  useMenuActions((action) => {
    // App-level commands work everywhere; list commands wait for any open sheet to close.
    if (modalOpen && !["settings", "check_updates", "github", "shortcuts"].includes(action)) return;
    runAction(action);
  });

  // ---- Selection -----------------------------------------------------------------------

  const selectOnly = useCallback((key: string) => {
    setSelection(new Set([key]));
    setAnchor(key);
  }, []);

  /** Finder's rules: click selects one, ⌘-click toggles, ⇧-click extends from the anchor. */
  const clickRow = useCallback((e: ReactMouseEvent, row: Row) => {
    if (e.metaKey || e.ctrlKey) {
      setSelection((prev) => {
        const next = new Set(prev);
        if (next.has(row.key)) next.delete(row.key); else next.add(row.key);
        return next;
      });
      setAnchor(row.key);
    } else if (e.shiftKey && anchor) {
      const from = displayed.findIndex((r) => r.key === anchor);
      const to = displayed.findIndex((r) => r.key === row.key);
      if (from === -1 || to === -1) return selectOnly(row.key);
      const [lo, hi] = from < to ? [from, to] : [to, from];
      setSelection(new Set(displayed.slice(lo, hi + 1).map((r) => r.key)));
    } else {
      selectOnly(row.key);
    }
  }, [anchor, displayed, selectOnly]);

  const moveSelection = useCallback((delta: number, extend: boolean) => {
    if (displayed.length === 0) return;
    const index = displayed.findIndex((r) => r.key === anchor);
    const next = index === -1
      ? (delta > 0 ? 0 : displayed.length - 1)
      : Math.min(displayed.length - 1, Math.max(0, index + delta));
    const key = displayed[next].key;
    if (extend) {
      setSelection((prev) => new Set(prev).add(key));
      setAnchor(key);
    } else {
      selectOnly(key);
    }
  }, [displayed, anchor, selectOnly]);

  const openContextMenu = useCallback((e: ReactMouseEvent, row: Row) => {
    e.preventDefault();
    if (!selection.has(row.key)) selectOnly(row.key);
    const many = selection.has(row.key) && selectedTargets.length > 1;
    const isApp = section === "apps";
    const foreign = row.id.owned === false;

    const entries: MenuEntry[] = many
      ? [
        { label: `Stop ${selectedTargets.length} Processes…`, run: () => requestStop(selectedTargets, false) },
        { label: `Force Stop ${selectedTargets.length} Processes…`, run: () => requestStop(selectedTargets, true) },
      ]
      : [
        { label: "Get Info", accelerator: "CmdOrCtrl+I", run: () => setInspectPid(row.pid) },
        { label: IS_MACOS ? "Reveal in Finder" : "Show in File Manager", accelerator: "Alt+CmdOrCtrl+R", run: () => reveal(row.pid), enabled: !!row.id.icon },
        ...(row.id.launched_by
          ? [{ label: `Show ${row.id.launched_by.name}`, run: () => setInspectPid(row.id.launched_by!.pid) }]
          : []),
        "separator",
        { label: "Copy PID", accelerator: "Shift+CmdOrCtrl+C", run: () => copyText(String(row.pid), "PID") },
        ...(row.port ? [{ label: `Copy localhost:${row.port.port}`, run: () => copyText(`localhost:${row.port!.port}`, "Address") }] : []),
        ...(row.port ? [{ label: `Open localhost:${row.port.port} in Browser`, run: () => void openUrl(`http://localhost:${row.port!.port}`).catch(() => undefined) }] : []),
        "separator",
        ...(foreign
          ? [{ label: "Stop with Administrator Password…", enabled: !row.protected, run: () => stopAsAdmin(row.pid, row.name) }]
          : [
            { label: isApp ? `Quit ${row.name}…` : "Stop", accelerator: isApp ? undefined : "Alt+CmdOrCtrl+Q", enabled: !row.protected, run: () => stopRow(row, false) },
            { label: isApp ? `Force Quit ${row.name}…` : "Force Stop…", enabled: !row.protected, run: () => requestStop([targetOf(row)], true) },
          ]),
      ];
    void showContextMenu(entries);
  }, [selection, selectedTargets, section, selectOnly, requestStop, reveal, copyText, stopAsAdmin, stopRow]);

  // ---- Keyboard ------------------------------------------------------------------------

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (modalOpen) return;
      const target = e.target as HTMLElement | null;
      const inSearch = target === searchRef.current;
      const typing = !inSearch && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || !!target?.isContentEditable);

      const action = shortcutToAction(e);
      if (action) {
        e.preventDefault();
        runAction(action);
        return;
      }
      if (typing) return;

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        moveSelection(e.key === "ArrowDown" ? 1 : -1, e.shiftKey);
        if (inSearch) searchRef.current?.blur();
      } else if (e.key === "Escape") {
        if (inSearch && search) setSearch("");
        else if (inSearch) searchRef.current?.blur();
        else if (inspectPid !== null) setInspectPid(null);
        else if (search) setSearch("");
        else { setSelection(new Set()); setAnchor(null); }
      } else if (inSearch) {
        return;
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setSelection(new Set(displayed.filter((r) => !r.protected).map((r) => r.key)));
      } else if ((e.key === "Backspace" || e.key === "Delete") && (e.metaKey || e.ctrlKey) && selectedTargets.length > 0) {
        e.preventDefault();
        requestStop(selectedTargets, false);
      } else if ((e.key === "Enter" || e.key === " ") && anchorRow) {
        e.preventDefault();
        // Space toggles the inspector, as it toggles Quick Look in Finder.
        setInspectPid((cur) => (e.key === " " && cur === anchorRow.pid ? null : anchorRow.pid));
      } else if (e.key === "/") {
        e.preventDefault();
        focusSearch();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [modalOpen, runAction, moveSelection, search, inspectPid, anchorRow, displayed, selectedTargets, requestStop, focusSearch]);

  // Keep the anchor row visible as the keyboard moves it.
  useEffect(() => {
    if (!anchor) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-row="${CSS.escape(anchor)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [anchor]);

  // The inspector follows the selection once it is open.
  useEffect(() => {
    if (inspectPid !== null && anchorRow && anchorRow.pid !== inspectPid) setInspectPid(anchorRow.pid);
    // Only when the selection moves — not when the inspector navigates to a parent on its own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchorRow?.pid]);

  // ---- Settings ------------------------------------------------------------------------

  // Read persisted consent first — track() queues events until it resolves.
  useEffect(() => {
    loadSettings().then(setSettings);
  }, []);

  const finishFirstRun = (openSettings: boolean) => {
    if (!settings) return;
    const seen = { ...settings, first_run: false };
    setSettings(seen);
    saveSettings(seen).catch(() => undefined);
    if (openSettings) setShowSettings(true);
  };

  // ---- Render --------------------------------------------------------------------------

  const isLoading = portView ? loadingPorts : loadingProcs;
  const meta = SECTIONS[section];
  const shownSidebar = sidebarOpen && !narrow;

  const subtitle = portView
    ? (portsError ? "Port scan failed"
      : `${rows.length} ${rows.length === 1 ? "port" : "ports"}` +
        (section === "ports" && counts.exposed ? ` · ${counts.exposed} open to the network` : ""))
    : section === "apps"
      ? `${rows.length} ${rows.length === 1 ? "app" : "apps"} running`
      : `${rows.length} ${rows.length === 1 ? "process" : "processes"}`;

  const sort = portView ? portSort : procSort;
  const setSort = (key: SortKey) => {
    const update = (prev: Sort): Sort =>
      prev.key === key ? { key, desc: !prev.desc } : { key, desc: key === "cpu" || key === "memory" };
    if (portView) setPortSort(update); else setProcSort(update);
  };

  const columns = portView
    ? "grid-cols-[96px_minmax(0,1fr)_minmax(64px,108px)_92px]"
    : "grid-cols-[minmax(0,1fr)_64px_80px_minmax(64px,100px)_92px]";

  const HeaderCell = ({ label, sortKey, align = "left", className }: { label: string; sortKey?: SortKey; align?: "left" | "right"; className?: string }) => (
    <button
      type="button"
      disabled={!sortKey}
      onClick={() => sortKey && setSort(sortKey)}
      className={clsx(
        "flex h-full items-center gap-1 px-2 text-[11px] font-medium text-label-2 transition-colors enabled:hover:text-label",
        align === "right" && "justify-end",
        sortKey && sort.key === sortKey && "text-label",
        className,
      )}
    >
      {label}
      {sortKey && sort.key === sortKey && (sort.desc ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />)}
    </button>
  );

  const inspectRow = inspectPid !== null ? displayed.find((r) => r.pid === inspectPid) ?? null : null;
  const inspectPreview = inspectRow
    ? { ...inspectRow.id, name: inspectRow.name }
    : processes.find((p) => p.pid === inspectPid) ?? null;

  const sidebar = (
    <Sidebar
      section={section}
      onSelect={selectSection}
      counts={counts}
      stats={stats}
      live={active}
      onOpenSettings={() => setShowSettings(true)}
    />
  );

  return (
    <div className="relative flex h-full overflow-hidden text-label">
      {shownSidebar && sidebar}

      {narrow && overlayOpen && (
        <div className="absolute inset-0 z-40 flex animate-fade-in" onMouseDown={(e) => e.target === e.currentTarget && setOverlayOpen(false)}>
          <div className="h-full bg-elevated shadow-mac-lg">{sidebar}</div>
        </div>
      )}

      <main className="flex min-w-0 flex-1 flex-col bg-window">
        {/* ---- Toolbar: section title and global controls, all of it a drag region ---- */}
        <header
          data-tauri-drag-region
          className={clsx(
            "hairline-b relative z-20 flex h-[52px] flex-shrink-0 items-center gap-2 pr-3",
            !shownSidebar && IS_MACOS ? "pl-[84px]" : "pl-3",
          )}
        >
          <IconButton
            label={narrow ? "Show Sidebar" : shownSidebar ? "Hide Sidebar" : "Show Sidebar"}
            onClick={() => (narrow ? setOverlayOpen((v) => !v) : setSidebarOpen((v) => !v))}
          >
            <PanelLeft className="h-[17px] w-[17px]" strokeWidth={1.6} />
          </IconButton>

          <div data-tauri-drag-region className="ml-1 min-w-0 flex-1">
            <h1 data-tauri-drag-region className="truncate text-[15px] font-semibold leading-[19px] tracking-[-0.01em] text-label">
              {meta.title}
            </h1>
            <p data-tauri-drag-region className="truncate text-[11px] leading-[14px] text-label-2">{subtitle}</p>
          </div>

          <div className="relative w-[min(260px,34vw)]">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-label-2" strokeWidth={2} />
            <input
              ref={searchRef}
              type="search"
              spellCheck={false}
              autoCorrect="off"
              placeholder={portView ? "Search ports, apps, folders" : "Search processes, apps, users"}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="peer h-[30px] w-full rounded-[8px] bg-fill pl-8 pr-8 text-[13px] text-label placeholder:text-label-3 outline-none transition-shadow focus:bg-control focus:shadow-[0_0_0_3.5px_color-mix(in_oklab,var(--accent)_40%,transparent),0_0_0_0.5px_var(--accent)] [&::-webkit-search-cancel-button]:hidden"
            />
            {search ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => { setSearch(""); searchRef.current?.focus(); }}
                className="absolute right-2 top-1/2 flex h-4 w-4 -translate-y-1/2 items-center justify-center rounded-full bg-label-3 text-window hover:bg-label-2"
              >
                <X className="h-2.5 w-2.5" strokeWidth={3} />
              </button>
            ) : (
              <Kbd className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 peer-focus:opacity-0">
                {MOD.replace("+", "")}F
              </Kbd>
            )}
          </div>

          <IconButton
            label={`${inspectPid !== null ? "Hide" : "Show"} Inspector (${MOD}I)`}
            active={inspectPid !== null}
            disabled={!subject && inspectPid === null}
            onClick={() => setInspectPid((cur) => (cur !== null ? null : subject?.pid ?? null))}
          >
            <PanelRight className="h-[17px] w-[17px]" strokeWidth={1.6} />
          </IconButton>
        </header>

        <div className="flex min-h-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col">
          {/* Column headers */}
          {rows.length > 0 && (
            <div className={clsx("hairline-b grid h-[28px] flex-shrink-0 items-stretch px-2.5", columns)}>
              {portView ? (
                <>
                  <HeaderCell label="Port" sortKey="port" className="pl-3" />
                  <HeaderCell label="Process" sortKey="name" className="pl-[52px]" />
                  <HeaderCell label="User" sortKey="owner" />
                  <span />
                </>
              ) : (
                <>
                  <HeaderCell label={section === "apps" ? "App" : "Process"} sortKey="name" className="pl-[52px]" />
                  <HeaderCell label="CPU" sortKey="cpu" align="right" />
                  <HeaderCell label="Memory" sortKey="memory" align="right" />
                  <HeaderCell label="User" sortKey="owner" />
                  <span />
                </>
              )}
            </div>
          )}

          <div
            ref={listRef}
            role="grid"
            aria-label={meta.title}
            aria-multiselectable
            className={clsx("mac-scroll relative min-h-0 flex-1 overflow-y-auto px-2.5 py-1.5", selectedTargets.length > 1 && "pb-20")}
            onMouseEnter={() => setHovering(true)}
            onMouseLeave={() => setHovering(false)}
            onMouseDown={(e) => { if (e.target === e.currentTarget) { setSelection(new Set()); setAnchor(null); } }}
          >
            {portsError && portView ? (
              <EmptyState
                icon={<TriangleAlert className="h-7 w-7 text-sys-orange" strokeWidth={1.75} />}
                title={isScanError(portsError) ? portsError.message : "The port scan failed"}
                body={isScanError(portsError) ? portsError.hint : "Recoil could not read the list of listening ports."}
                action={<Button onClick={() => queryClient.invalidateQueries({ queryKey: ["active_ports"] })}>Try Again</Button>}
              />
            ) : isLoading && rows.length === 0 ? (
              <EmptyState icon={<div className="h-6 w-6 animate-spin rounded-full border-2 border-fill-strong border-t-accent" />} title="Scanning…" />
            ) : rows.length === 0 ? (
              search ? (
                <EmptyState
                  icon={<Search className="h-7 w-7 text-label-2" strokeWidth={1.75} />}
                  title={`No results for “${search}”`}
                  body="Try a port number, an app name, a user, or a folder."
                  action={<Button onClick={() => setSearch("")}>Clear Search</Button>}
                />
              ) : section === "exposed" ? (
                <EmptyState
                  icon={<ShieldCheck className="h-8 w-8 text-sys-green" strokeWidth={1.75} />}
                  title="Nothing is open to the network"
                  body="Every listening port on this Mac only accepts connections from this Mac."
                />
              ) : portView ? (
                <EmptyState
                  icon={<CheckCircle2 className="h-8 w-8 text-sys-green" strokeWidth={1.75} />}
                  title="Nothing is listening"
                  body="None of your processes has an open TCP port. Processes owned by other users are not visible without administrator rights."
                />
              ) : (
                <EmptyState icon={<Search className="h-7 w-7 text-label-2" strokeWidth={1.75} />} title="Nothing here" />
              )
            ) : (
              displayed.map((row) => (
                <ListRow
                  key={row.key}
                  row={row}
                  columns={columns}
                  portView={portView}
                  appView={section === "apps"}
                  selected={selection.has(row.key)}
                  windowActive={active}
                  altHeld={altHeld}
                  busy={killMutation.isPending && killMutation.variables === row.pid}
                  onClick={(e) => clickRow(e, row)}
                  onDoubleClick={() => setInspectPid(row.pid)}
                  onContextMenu={(e) => openContextMenu(e, row)}
                  onStop={(force) => stopRow(row, force)}
                  onInfo={() => { selectOnly(row.key); setInspectPid(row.pid); }}
                  onMore={(e) => openContextMenu(e, row)}
                />
              ))
            )}
          </div>
          </div>

          {inspectPid !== null && (
            <Inspector
              key={inspectPid}
              pid={inspectPid}
              ports={ports.filter((p) => p.pid === inspectPid)}
              preview={inspectPreview}
              live={active}
              onClose={() => setInspectPid(null)}
              onStop={(pid) => stopNow(pid)}
              onForceStop={(pid, name) => requestStop([{ pid, name, icon: inspectPreview?.icon, kind: inspectPreview?.kind }], true)}
              onStopAsAdmin={(pid, name) => stopAsAdmin(pid, name)}
              onReveal={reveal}
              onCopy={copyText}
              onInspect={(pid) => { setSelection(new Set()); setAnchor(null); setInspectPid(pid); }}
            />
          )}
        </div>
      </main>

      {/* ---- Floating selection bar for batch stops ---- */}
      {selectedTargets.length > 1 && (
        <div className="pointer-events-none absolute bottom-5 left-0 right-0 z-30 flex justify-center px-4">
          <div className="material pointer-events-auto flex animate-bar-in items-center gap-1 rounded-[14px] p-1.5 pl-2 shadow-mac-lg">
            <div className="mr-1 flex -space-x-2">
              {selectedRows.slice(0, 4).map((r) => (
                <AppIcon key={r.key} iconKey={r.id.icon} name={r.name} kind={r.id.kind} size={24} />
              ))}
            </div>
            <span className="tabular mr-2 text-[12px] font-medium text-label">{selectedTargets.length} selected</span>
            <Button size="sm" variant="plain" onClick={() => { setSelection(new Set()); setAnchor(null); }}>Deselect</Button>
            <Button size="sm" variant="destructive" onClick={() => requestStop(selectedTargets, false)}>
              Stop {selectedTargets.length}…
            </Button>
          </div>
        </div>
      )}

      <Toasts toasts={toasts} onDismiss={dismissToast} raised={selectedTargets.length > 1} />
      <UpdatePrompt manualCheck={manualUpdateCheck} />

      {settings?.first_run && !showSettings && (
        <FirstRunNotice onDismiss={() => finishFirstRun(false)} onOpenSettings={() => finishFirstRun(true)} />
      )}
      {showSettings && settings && (
        <SettingsPanel
          settings={settings}
          onChange={setSettings}
          onClose={() => setShowSettings(false)}
          onCheckForUpdates={() => setManualUpdateCheck((n) => n + 1)}
        />
      )}
      {showShortcuts && <ShortcutsSheet onClose={() => setShowShortcuts(false)} />}
      {confirming && (
        <ConfirmKillDialog
          targets={confirming.targets}
          forceIntent={confirming.force}
          busy={batchMutation.isPending}
          onCancel={() => setConfirming(null)}
          onConfirm={(force) => batchMutation.mutate({ pids: confirming.targets.map((t) => t.pid), force })}
        />
      )}
    </div>
  );
}

// ---- Rows ------------------------------------------------------------------------------

interface ListRowProps {
  row: Row;
  columns: string;
  portView: boolean;
  appView: boolean;
  selected: boolean;
  windowActive: boolean;
  altHeld: boolean;
  busy: boolean;
  onClick: (e: ReactMouseEvent) => void;
  onDoubleClick: () => void;
  onContextMenu: (e: ReactMouseEvent) => void;
  onStop: (force: boolean) => void;
  onInfo: () => void;
  onMore: (e: ReactMouseEvent) => void;
}

/** Owner as a quiet label, with system accounts set apart from people. */
function OwnerCell({ id, inverted }: { id: Identity; inverted: boolean }) {
  const label = ownerLabel(id);
  return (
    <span
      title={id.user ? `Runs as ${id.user}` : "Owner unknown"}
      className={clsx(
        "truncate text-[12px]",
        inverted ? "text-white/80" : id.owned ? "text-label-2" : "font-medium text-label",
      )}
    >
      {label}
    </span>
  );
}

function ListRow(props: ListRowProps) {
  const { row, columns, portView, appView, selected, windowActive, altHeld, busy } = props;
  // AppKit draws the selected row in the accent colour only while the window is key.
  const inverted = selected && windowActive;
  const secondary = inverted ? "text-white/75" : "text-label-2";
  const foreign = row.id.owned === false;
  const extraPorts = portView ? [] : row.ports;

  return (
    <div
      data-row={row.key}
      role="row"
      aria-selected={selected}
      onMouseDown={(e) => { if (e.button === 0) props.onClick(e); }}
      onDoubleClick={props.onDoubleClick}
      onContextMenu={props.onContextMenu}
      className={clsx(
        "group grid h-[50px] items-center rounded-[8px] text-[13px] transition-colors duration-75",
        columns,
        selected ? (windowActive ? "bg-selection text-white" : "bg-fill-strong") : "hover:bg-hover",
      )}
    >
      {portView && row.port && (
        <div role="gridcell" className="pl-3">
          <PortBadge port={row.port.port} exposed={row.port.exposed} inverted={inverted} />
        </div>
      )}

      {/* Identity: real icon (with the launching app badged on), name, and what it is. */}
      <div role="gridcell" className="flex min-w-0 items-center gap-3 px-2">
        <AppIcon iconKey={row.id.icon} name={row.name} kind={row.id.kind} size={32} badge={row.id.launched_by} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate font-medium leading-[17px]">{row.name}</span>
            {row.protected && (
              <span className={clsx("flex-shrink-0 rounded-[4px] px-1 text-[10px] font-semibold leading-[15px]", inverted ? "bg-white/20" : "bg-fill text-label-2")}>
                Protected
              </span>
            )}
            {extraPorts.slice(0, 3).map((g) => (
              <PortBadge key={g.key} port={g.port} exposed={g.exposed} size="sm" inverted={inverted} />
            ))}
            {extraPorts.length > 3 && <span className={clsx("text-[11px]", secondary)}>+{extraPorts.length - 3}</span>}
          </div>
          <p className={clsx("truncate text-[11.5px] leading-[15px]", secondary)} title={row.subtitle}>{row.subtitle}</p>
        </div>
      </div>

      {!portView && (
        <>
          <div role="gridcell" className={clsx("tabular px-2 text-right text-[12px]", (row.cpu ?? 0) >= 50 && !inverted ? "font-semibold text-sys-orange" : secondary)}>
            {(row.cpu ?? 0).toFixed(1)}%
          </div>
          <div role="gridcell" className={clsx("tabular px-2 text-right text-[12px]", secondary)}>
            {formatBytes(row.memory ?? 0)}
          </div>
        </>
      )}

      <div role="gridcell" className="min-w-0 px-2">
        <OwnerCell id={row.id} inverted={inverted} />
      </div>

      {/* Row actions: revealed on hover or selection, like Mail's. */}
      <div
        role="gridcell"
        className={clsx(
          "flex items-center justify-end gap-0.5 pr-1.5 transition-opacity duration-100",
          selected || busy ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-within:opacity-100",
        )}
        onMouseDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <RowButton label="Get Info" onClick={props.onInfo} inverted={inverted}>
          <Info className="h-[15px] w-[15px]" strokeWidth={1.75} />
        </RowButton>
        <RowButton label="More" onClick={(e) => props.onMore(e)} inverted={inverted}>
          <MoreHorizontal className="h-[15px] w-[15px]" strokeWidth={1.75} />
        </RowButton>
        {!row.protected && (
          <button
            type="button"
            disabled={busy}
            onClick={() => props.onStop(altHeld)}
            title={altHeld
              ? "Force Stop — ends it immediately"
              : foreign ? `Stop — asks for your administrator password (runs as ${row.id.user ?? "another user"})`
                : appView ? "Quit — asks it to quit, forces after 3 s"
                  : "Stop — asks it to quit, forces after 3 s"}
            aria-label={altHeld ? "Force Stop" : appView ? "Quit" : "Stop"}
            className={clsx(
              "ml-0.5 flex h-[24px] w-[24px] items-center justify-center rounded-full transition-[background-color,transform] duration-100 active:scale-90",
              inverted ? "bg-white/20 text-white hover:bg-white/30" : "bg-sys-red/12 text-sys-red hover:bg-sys-red hover:text-white",
            )}
          >
            {busy
              ? <span className="h-3 w-3 animate-spin rounded-full border-[1.5px] border-current border-t-transparent" />
              : altHeld ? <span className="text-[11px] font-bold leading-none">!</span>
                : <Square className="h-[9px] w-[9px] fill-current" strokeWidth={0} />}
          </button>
        )}
      </div>
    </div>
  );
}

function EmptyState({ icon, title, body, action }: { icon: ReactNode; title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="flex h-full min-h-[260px] animate-fade-in flex-col items-center justify-center gap-2 px-10 text-center">
      <div className="mb-2 flex h-16 w-16 items-center justify-center rounded-full bg-fill">{icon}</div>
      <p className="text-[15px] font-semibold tracking-[-0.01em] text-label">{title}</p>
      {body && <p className="max-w-[360px] text-[12.5px] leading-[18px] text-label-2">{body}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

function RowButton({ label, onClick, children, disabled, inverted }: {
  label: string; onClick: (e: ReactMouseEvent) => void; children: ReactNode; disabled?: boolean; inverted?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={clsx(
        "flex h-[26px] w-[26px] items-center justify-center rounded-[6px] transition-colors",
        inverted ? "text-white/85 hover:bg-white/20 hover:text-white" : "text-label-2 hover:bg-press hover:text-label",
      )}
    >
      {children}
    </button>
  );
}

