import {
  Box, Braces, Coffee, Cog, Container, Database, Gem, Hexagon, KeyRound, LucideIcon, Radio, Server, Terminal, Workflow,
} from "lucide-react";
import { Identity, ProcessKind } from "./types";

/**
 * A designed glyph for programs that have no app icon of their own — the dev servers,
 * databases and daemons Recoil is mostly used on. Drawn as a gradient tile in the style
 * of a macOS app icon, so they sit naturally next to real ones.
 */
export interface Glyph {
  icon: LucideIcon;
  /** Gradient stops, top to bottom. */
  from: string;
  to: string;
  label: string;
}

const RUNTIMES: { match: RegExp; glyph: Glyph }[] = [
  { match: /^(node|nodejs|npm|npx|pnpm|yarn|next-server|vite|nuxt|bun|deno|tsx|ts-node|electron)\b/i, glyph: { icon: Hexagon, from: "#5fbf5c", to: "#2f7d32", label: "JavaScript runtime" } },
  { match: /^(python|python3|uvicorn|gunicorn|flask|django|celery|jupyter|ipykernel)/i, glyph: { icon: Braces, from: "#4b8bd6", to: "#2b5b9e", label: "Python" } },
  { match: /^(postgres|postmaster|mysqld|mysql|mariadbd?|mongod|mongos|redis-server|redis|valkey|memcached|clickhouse|cockroach|sqlserver|influxd|etcd|meilisearch|elasticsearch|opensearch)/i, glyph: { icon: Database, from: "#6f74f2", to: "#3f43c4", label: "Database" } },
  { match: /^(nginx|httpd|apache2?|caddy|traefik|haproxy|envoy|lighttpd)/i, glyph: { icon: Server, from: "#22b8c7", to: "#0f7f91", label: "Web server" } },
  { match: /^(docker|dockerd|com\.docker|containerd|vpnkit|orbstack|colima|limactl|podman|qemu)/i, glyph: { icon: Container, from: "#2f9bf0", to: "#1662b8", label: "Containers" } },
  { match: /^(java|gradle|kotlin|mvn|maven|jetty|tomcat)/i, glyph: { icon: Coffee, from: "#f0893c", to: "#c2531a", label: "Java VM" } },
  { match: /^(ruby|rails|puma|unicorn|sidekiq|bundle)/i, glyph: { icon: Gem, from: "#ef5a5a", to: "#b02525", label: "Ruby" } },
  { match: /^(sshd?|ssh-agent|gpg-agent)/i, glyph: { icon: KeyRound, from: "#8e8e96", to: "#55555d", label: "Secure shell" } },
  { match: /^(rapportd|sharingd|mdnsresponder|airplay|controlcenter|bluetoothd|wifi)/i, glyph: { icon: Radio, from: "#8e8e96", to: "#55555d", label: "Networking" } },
  { match: /^(alloy|grafana|prometheus|otel|vector|fluent)/i, glyph: { icon: Workflow, from: "#f4a73b", to: "#d0661c", label: "Observability" } },
];

const SYSTEM_GLYPH: Glyph = { icon: Cog, from: "#a1a1a8", to: "#5f5f66", label: "System" };
const TOOL_GLYPH: Glyph = { icon: Terminal, from: "#4a4a50", to: "#1f1f23", label: "Command-line tool" };
const APP_GLYPH: Glyph = { icon: Box, from: "#9a9aa2", to: "#64646b", label: "App" };

/** The designed glyph for a process name, if it is a well-known runtime or server. */
export function runtimeGlyph(name: string): Glyph | null {
  const bare = name.replace(/^.*\//, "");
  return RUNTIMES.find((r) => r.match.test(bare))?.glyph ?? null;
}

const baseName = (path?: string | null) => (path ? path.replace(/\/+$/, "").replace(/^.*\//, "") : "");
const isBundle = (path?: string | null) => !!path && path.endsWith(".app");

/** A runtime glyph from the process name, or from the executable behind it (`server.js` → node). */
function runtimeFor(name: string, iconKey?: string | null): Glyph | null {
  return runtimeGlyph(name) ?? (isBundle(iconKey) ? null : runtimeGlyph(baseName(iconKey)));
}

/** The glyph drawn when there is no native icon (and for runtimes, even when there is). */
export function fallbackGlyph(name: string, kind: ProcessKind, iconKey?: string | null): Glyph {
  return runtimeFor(name, iconKey) ?? (kind === "system" ? SYSTEM_GLYPH : kind === "tool" || kind === "service" ? TOOL_GLYPH : APP_GLYPH);
}

/**
 * Whether the designed glyph should win over the native icon. A bare executable's native
 * icon is the same generic terminal for everything; for `node` or `postgres` the glyph is
 * far more informative. Anything inside an app bundle keeps the app's real icon.
 */
export function prefersGlyph(name: string, kind: ProcessKind, iconKey?: string | null): boolean {
  if (kind === "app" || kind === "background" || kind === "helper" || isBundle(iconKey)) return false;
  return runtimeFor(name, iconKey) !== null || kind === "system";
}

export const KIND_LABEL: Record<ProcessKind, string> = {
  app: "App",
  background: "Background App",
  helper: "App Helper",
  tool: "Command-Line Tool",
  service: "Background Service",
  system: "System Process",
};

/** Who runs it, as a short label: "You", "root", "mysql". */
export function ownerLabel(id: Pick<Identity, "owned" | "user">): string {
  if (id.owned) return "You";
  if (!id.user) return "Unknown";
  return id.user.replace(/^_/, "");
}

/** The one line under a row's name that says what it is and where it came from. */
export function describe(id: Identity, extra?: { cwd?: string | null }): string {
  const parts: string[] = [];
  switch (id.kind) {
    case "app":
      parts.push("App");
      break;
    case "background":
      parts.push("Background app");
      break;
    case "helper":
      parts.push(id.app_name ? `Part of ${id.app_name}` : "App helper");
      break;
    case "tool":
      parts.push(id.launched_by ? `Started from ${id.launched_by.name}` : "Command-line tool");
      break;
    case "service":
      parts.push("Background service");
      break;
    case "system":
      parts.push(id.app_name ? `macOS · ${id.app_name}` : "System process");
      break;
  }
  if (id.kind === "helper" && id.launched_by) parts.push(`via ${id.launched_by.name}`);
  if (extra?.cwd) parts.push(extra.cwd);
  return parts.join(" · ");
}
