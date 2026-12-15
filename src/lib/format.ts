export function formatBytes(bytes: number) {
  const mb = bytes / 1024 / 1024;
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  if (mb >= 10) return `${mb.toFixed(0)} MB`;
  return `${mb.toFixed(1)} MB`;
}

export function formatDuration(seconds: number) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${seconds}s`;
}

export function formatStart(epochSeconds: number) {
  if (!epochSeconds) return "—";
  return new Date(epochSeconds * 1000).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Human label for a bound address. */
export function describeAddress(address: string, family: string) {
  if (address === "*" || address === "0.0.0.0" || address === "::") {
    return family === "IPv6" ? "All interfaces (IPv6)" : "All interfaces";
  }
  if (address === "127.0.0.1" || address === "::1") return `Localhost (${family})`;
  return address;
}

const SECRET_KEY = /(token|secret|passw(or)?d|pwd|api[-_]?key|auth|credential|private[-_]?key|session)/i;

/**
 * Blank out values that look like credentials before a command line is shown. Command
 * lines routinely carry tokens (`--api-key=…`, `DATABASE_URL=postgres://user:pass@…`), and
 * the inspector is exactly the panel that ends up in a screenshot.
 */
export function redactArgs(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const eq = arg.indexOf("=");
    if (eq > 0 && SECRET_KEY.test(arg.slice(0, eq))) {
      out.push(`${arg.slice(0, eq + 1)}••••••`);
      continue;
    }
    // `--password hunter2`: the flag survives, the value after it does not.
    if (/^--?[\w-]+$/.test(arg) && SECRET_KEY.test(arg) && i + 1 < args.length && !args[i + 1].startsWith("-")) {
      out.push(arg, "••••••");
      i++;
      continue;
    }
    // Credentials embedded in a URL: scheme://user:password@host
    out.push(arg.replace(/(\w+:\/\/[^:/\s]+:)[^@/\s]+@/g, "$1••••••@"));
  }
  return out;
}

export function shellQuote(arg: string) {
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}
