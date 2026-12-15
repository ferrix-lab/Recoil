import { ReactNode } from "react";
import clsx from "clsx";
import { AppWindow, Globe2, Layers, MoonStar, Radar, Settings as SettingsIcon, UserRound } from "lucide-react";
import { GlobalStats } from "../lib/types";
import { IS_MACOS, MOD } from "../lib/native";

export type Section = "ports" | "exposed" | "apps" | "background" | "mine" | "all";

export const SECTIONS: Record<Section, { title: string; icon: typeof Radar; tint: string; hint: string }> = {
  ports: { title: "Listening Ports", icon: Radar, tint: "text-accent", hint: "Every process with an open TCP port" },
  exposed: { title: "Open to Network", icon: Globe2, tint: "text-sys-orange", hint: "Ports other devices on your network can reach" },
  apps: { title: "Apps", icon: AppWindow, tint: "text-accent", hint: "Running apps, with all their helpers counted together" },
  background: { title: "Background", icon: MoonStar, tint: "text-sys-indigo", hint: "Background apps, menu bar extras and services" },
  mine: { title: "My Processes", icon: UserRound, tint: "text-accent", hint: "Everything running as you" },
  all: { title: "All Processes", icon: Layers, tint: "text-label-2", hint: "Every process on this Mac" },
};

interface SidebarProps {
  section: Section;
  onSelect: (section: Section) => void;
  counts: Partial<Record<Section, number>>;
  stats?: GlobalStats;
  live: boolean;
  onOpenSettings: () => void;
}

function Item({ id, active, count, onSelect, shortcut }: {
  id: Section; active: boolean; count?: number; onSelect: (s: Section) => void; shortcut?: string;
}) {
  const meta = SECTIONS[id];
  const Icon = meta.icon;
  return (
    <button
      type="button"
      onClick={() => onSelect(id)}
      title={shortcut ? `${meta.hint} (${shortcut})` : meta.hint}
      aria-current={active ? "page" : undefined}
      className={clsx(
        "group flex h-[30px] w-full items-center gap-2.5 rounded-[7px] px-2 text-left text-[13px] transition-colors duration-100",
        active ? "bg-sidebar-selection font-medium text-label" : "text-label hover:bg-hover",
      )}
    >
      <Icon className={clsx("h-[17px] w-[17px] flex-shrink-0", meta.tint)} strokeWidth={1.75} />
      <span className="flex-1 truncate">{meta.title}</span>
      {count !== undefined && count > 0 && (
        <span className={clsx(
          "tabular rounded-full px-1.5 text-[11px] leading-[16px]",
          id === "exposed" ? "bg-sys-orange/15 font-semibold text-sys-orange" : "text-label-2",
        )}>
          {count}
        </span>
      )}
    </button>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mb-4">
      <h2 className="mb-0.5 px-2 text-[11px] font-semibold text-label-3">{title}</h2>
      <div className="flex flex-col gap-px">{children}</div>
    </div>
  );
}

/** Load bands shared by the gauge and its readout, so the two can never disagree. */
function tone(percent: number) {
  if (percent >= 85) return "var(--red)";
  if (percent >= 60) return "var(--orange)";
  return "var(--green)";
}

function Gauge({ label, percent, readout, title }: { label: string; percent: number; readout: string; title: string }) {
  return (
    <div title={title}>
      <div className="mb-1 flex items-baseline justify-between">
        <span className="text-[11px] font-medium text-label-2">{label}</span>
        <span className="tabular text-[11px] text-label-2">{readout}</span>
      </div>
      <div className="h-[4px] overflow-hidden rounded-full bg-fill">
        <div
          className="h-full rounded-full transition-[width,background-color] duration-700 ease-out"
          style={{ width: `${Math.max(2, Math.min(100, percent))}%`, background: tone(percent) }}
        />
      </div>
    </div>
  );
}

/** Source list on vibrancy, as in Finder, Mail and Music. */
export function Sidebar({ section, onSelect, counts, stats, live, onOpenSettings }: SidebarProps) {
  const cpu = stats?.cpu_usage ?? 0;
  const memTotal = stats?.memory_total || 1;
  const memUsed = stats?.memory_used ?? 0;
  const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);

  return (
    <nav
      aria-label="Sections"
      className="flex w-[232px] flex-shrink-0 flex-col bg-sidebar shadow-[inset_-0.5px_0_0_var(--separator-strong)]"
    >
      {/* Room for the traffic lights; the whole strip drags the window. */}
      <div data-tauri-drag-region className={clsx("flex-shrink-0", IS_MACOS ? "h-[52px]" : "h-3")} />

      <div className="mac-scroll flex-1 overflow-y-auto px-2.5 pt-1">
        <Group title="Network">
          <Item id="ports" active={section === "ports"} count={counts.ports} onSelect={onSelect} shortcut={`${MOD}1`} />
          <Item id="exposed" active={section === "exposed"} count={counts.exposed} onSelect={onSelect} />
        </Group>
        <Group title="Processes">
          <Item id="apps" active={section === "apps"} count={counts.apps} onSelect={onSelect} shortcut={`${MOD}2`} />
          <Item id="background" active={section === "background"} count={counts.background} onSelect={onSelect} />
          <Item id="mine" active={section === "mine"} count={counts.mine} onSelect={onSelect} />
          <Item id="all" active={section === "all"} count={counts.all} onSelect={onSelect} />
        </Group>
      </div>

      <div className="flex-shrink-0 px-3.5 pb-3">
        <div className="space-y-2.5 rounded-[10px] bg-sidebar-card px-3 py-2.5 shadow-[inset_0_0_0_0.5px_var(--separator)]">
          <Gauge
            label="CPU"
            percent={cpu}
            readout={`${cpu.toFixed(0)}%`}
            title={`Total CPU load across all cores: ${cpu.toFixed(1)}%`}
          />
          <Gauge
            label="Memory"
            percent={(memUsed / memTotal) * 100}
            readout={`${gb(memUsed)} of ${gb(memTotal)} GB`}
            title={`Memory in use: ${gb(memUsed)} of ${gb(memTotal)} GB`}
          />
        </div>
        <div className="mt-2 flex items-center justify-between px-0.5">
          <span className="flex items-center gap-1.5 text-[11px] text-label-3" title={live ? "Updating every two seconds" : "Paused while Recoil is in the background"}>
            <span className={clsx("h-[6px] w-[6px] rounded-full", live ? "animate-pulse-dot bg-sys-green" : "bg-label-3")} />
            {live ? "Live" : "Paused"}
          </span>
          <button
            type="button"
            onClick={onOpenSettings}
            aria-label={`Settings (${MOD},)`}
            title={`Settings (${MOD},)`}
            className="flex h-6 w-6 items-center justify-center rounded-[6px] text-label-2 hover:bg-hover hover:text-label"
          >
            <SettingsIcon className="h-[15px] w-[15px]" strokeWidth={1.75} />
          </button>
        </div>
      </div>
    </nav>
  );
}
