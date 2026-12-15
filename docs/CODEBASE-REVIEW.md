# Recoil — Codebase Review & Path to an Advanced Process Analyzer

**Reviewed:** 2026-12-15 · **Version on `main`:** 1.4.3 + unreleased working-tree changes ·
**Platforms:** macOS (universal) and Linux (deb / rpm / AppImage)

> **Status update (2026-12-16).** Fixed on `main` since this review: **C1** (process plugin
> registered and `process:allow-restart` granted; relaunch failures now offer a manual
> restart), **C2** (every command is async; kills run on a blocking thread), **C3** (ports
> keyed by PID, family, address and port; parsed from `lsof -F`), **H1** (15-character
> truncation rule plus more Linux session processes), **H2** (panic hook re-checks consent
> when it fires), **H3** (atomic write-then-rename; an unreadable file fails closed),
> **H4** (site links pinned to the tag, version read from `package.json`), **W1/W2**
> (self-hosted fonts, bundled analytics SDK), **M1**, **M2**, **M3**, **M4**, **L1**. Also
> found and fixed: new processes were never given their command line, so `node` rows lost
> their script names; and `core:default` does not include `start-dragging`, so the title bar
> could not move the window. New: native menu bar, ⌘, Settings, menu bar mode, open at
> login, restored window position, Reveal in Finder, administrator-password stop, process
> inspector, and a native light/dark interface. W3 is fixed as well (iPad detection, no `navigator.platform`). Still open: **H5**, M5–M8, L2–L5, W4–W5.
>
> **Interface redesign (2026-12-16).** Rows now show identity, not just a name. A new
> backend module, [`identity.rs`](../src-tauri/src/identity.rs), classifies each process
> as app, background app, helper, tool, service or system. It also resolves the owning
> user and the app that launched the process (by walking the parent chain).
> [`icons.rs`](../src-tauri/src/icons.rs) renders real app icons through NSWorkspace and
> caches them (`get_icons`). The window is now a sidebar layout: Listening Ports, Open to
> Network, Apps, Background, My Processes, All Processes. Rows show port badges, launcher
> badges and the owner. There is Finder-style selection and a native context menu. The
> inspector shows the full lineage. Linux gets designed glyphs instead of native icons.

This review covers the working tree as it stands, including uncommitted changes. It
complements [`ROADMAP.md`](../ROADMAP.md) rather than repeating it. Anything ROADMAP already
tracks is only cross-referenced here. Findings marked **NEW** are not in ROADMAP. Some
ROADMAP items are marked `RESOLVED` but are only partly fixed; those are called out.

---

## 1. What the repository contains

| Area | Path | What it is |
| --- | --- | --- |
| Desktop backend | [`src-tauri/src/main.rs`](../src-tauri/src/main.rs) | Tauri v2 commands: port scan (`lsof`), process list (`sysinfo`), CPU/RAM stats, single and batch kill, settings |
| Kill safety | [`src-tauri/src/safety.rs`](../src-tauri/src/safety.rs) | Per-OS denylist, PID 0/1/self guard, SIGTERM → 3 s grace → SIGKILL, errno classification, 9 tests |
| Settings | [`src-tauri/src/settings.rs`](../src-tauri/src/settings.rs) | `settings.json` in the app config dir: telemetry consent, `first_run`, `install_id`, 5 tests |
| Desktop UI (webview) | [`src/`](../src/) | React 19 + TanStack Query + Tailwind v4. Single screen with "Ports" and "System" views, confirm dialog, toasts, settings, first-run notice, updater prompt, error boundary |
| Telemetry wrapper | [`src/lib/telemetry.ts`](../src/lib/telemetry.ts) | Consent-gated Aptabase events. Events are queued until consent has been read |
| Marketing site | [`recoil-web/`](../recoil-web/) | Astro 5 site: hero, features, install and download, release notes, privacy page, optional Aptabase web analytics |
| CI/CD | [`.github/workflows/`](../.github/workflows/) | `ci.yml` (fmt, clippy, tests, tsc, build), `release.yml` (tag → draft release + `SHA256SUMS`), `audit.yml`, `download-stats.yml` |
| Packaging | [`packaging/`](../packaging/) | Homebrew cask and AUR `PKGBUILD`, ready but not submitted |
| Docs | `README`, `ROADMAP`, `SECURITY`, `PRIVACY`, `TELEMETRY`, `CONTRIBUTING`, `docs/` | Thorough. ROADMAP is the main engineering log |

**Data flow.** The React UI polls three commands every 2 s: `get_active_ports`, or
`get_all_processes` depending on the view, plus `get_global_stats`. Kills go through
`kill_process` or `kill_processes`. Both re-resolve the PID's name from the OS at kill time and
check it against the denylist before any signal is sent.

---

## 2. What is implemented and working

Working, as far as reading the code can tell (see §6 for what was actually executed):

- **Port discovery.** Lists TCP `LISTEN` sockets via `lsof -iTCP -sTCP:LISTEN -P -n`. For
  `node` / `python` / `electron`, the row is named after the script being run. A missing
  `lsof` gives a clear install hint instead of a crash.
- **System view.** Lists every process with CPU %, RSS memory and the parent `.app` bundle
  name. Sorts by name by default, with CPU sort as an option. Row order freezes while the
  pointer is over the list.
- **Safe termination.** SIGTERM, then up to 3 s for the process to exit, then SIGKILL. Force
  kill is separate and needs its own confirmation. A batch shares one grace period. Signals go
  through `libc::kill` directly. Failures are typed as `permission_denied`, `not_found`,
  `protected` or `unknown`, and the UI gives a next step for each.
- **Protected processes.** PID 0, PID 1 and Recoil's own PID are always refused, plus a
  per-OS name denylist. Protected rows show a lock badge and cannot be selected.
- **Multi-select batch kill.** It acts only on ticked rows. "Select all" exists only in Ports
  view, and the confirm dialog names each target.
- **UX.** ⌘K or `/` focuses search and Esc clears it. Port-range chips. Click a PID to copy
  it. Three different empty states. Toasts. First-run notice. Accessible labels and focus
  rings.
- **Telemetry and privacy.** Opt-out that persists across launches, `install_id`, panic hook,
  UI error boundary. Events describe what kind of thing happened and never contain process
  names, command lines or ports.
- **Updater.** Signed update check every 30 minutes, with real download progress and a
  visible error when it fails. *Relaunching after an update is broken; see C1.*
- **Hardening.** A real CSP, bundled fonts (the app makes no outbound calls other than the
  update check), CI actions pinned to commit SHAs, `npm ci`, dependency audits, Dependabot,
  release checksums, and a release job that fails if the version numbers disagree.

---

## 3. Do the standard macOS features work?

| Expected macOS behaviour | Status | Notes |
| --- | --- | --- |
| Native app menu, ⌘Q, ⌘H, ⌘C/⌘V in inputs | ✅ | Tauri adds the default macOS menu |
| Overlay title bar, traffic lights, drag region | ✅ | `titleBarStyle: Overlay`, `pl-[76px]` applied on macOS only |
| Universal binary (Apple Silicon + Intel) | ✅ | `--target universal-apple-darwin` |
| Auto-update, including relaunch | ❌ **Broken** | See **C1**. The update installs but the app cannot relaunch itself |
| ⌘, opens Settings | ❌ | Not wired up. Settings opens only from the footer gear |
| ⌘F for search | ⚠️ | Uses ⌘K and `/` instead. ⌘F is what Mac users try first |
| Menu bar / tray mode | ❌ | Not built, and the `tray-icon` feature is not enabled. This is the natural home for this app |
| Launch at login | ❌ | Not built. Needs `tauri-plugin-autostart` |
| Restore window size and position | ❌ | Not built. Needs `tauri-plugin-window-state` |
| Native notifications | ❌ | Not built. Useful for watch rules and long batch kills |
| Reveal in Finder / Open file location | ❌ | `opener` can do this with `revealItemInDir`, but nothing calls it yet |
| Kill root-owned processes with an admin prompt | ❌ | Only a "use sudo" message is shown. See §5 |
| Light mode / `prefers-color-scheme` | ❌ | Dark only |
| Vibrancy / translucent window | ⚠️ | `transparent: true` and `macOSPrivateApi` are on, but the UI paints an opaque background and no `windowEffects` are set. You pay the private-API cost for nothing visible |
| Gatekeeper / notarization | ⚠️ By decision | Unsigned, documented in README. This also blocks any feature that needs a durable Full Disk Access grant, because the grant is lost on each update |
| Activity Monitor parity (process tree, inspect, sample, open files, energy) | ❌ | This is the analyzer gap. See §5 |

---

## 4. Issues found

Severity: **Critical** = a core feature is broken or a safety/privacy promise is broken.
**High** = visible to users in normal use. **Medium** / **Low** as usual.

### Critical

**C1 — NEW — The app cannot relaunch after an update.**
[`UpdatePrompt.tsx:72`](../src/components/UpdatePrompt.tsx#L72) calls `relaunch()` from
`@tauri-apps/plugin-process`. The Rust side never registers `tauri_plugin_process`. The crate
is in neither `Cargo.toml` nor `Cargo.lock`, and the capability file grants no `process:`
permission. So `relaunch()` rejects inside a `setTimeout`, which becomes an unhandled
rejection. The update is already installed on disk, but the user sees "Relaunching…" and
nothing happens until they quit and reopen the app themselves.
*Fix:* add `tauri-plugin-process = "2"`, call `.plugin(tauri_plugin_process::init())`, add
`"process:allow-restart"` to [`capabilities/default.json`](../src-tauri/capabilities/default.json),
and catch the error so the UI can tell the user to restart manually.

**C2 — NEW — A kill freezes the whole UI for up to 3 seconds.**
Per the Tauri v2 docs, *"Commands without the `async` keyword are executed on the main
thread."* `kill_process` and `kill_processes`
([`main.rs:216`](../src-tauri/src/main.rs#L216), [`main.rs:285`](../src-tauri/src/main.rs#L285))
are synchronous and sleep through the 3 s grace period on the main thread. During that time
the window does not respond, no other command (including polling) can be served, and
`get_all_processes`, which refreshes every process on the main thread every 2 s, also causes
jank. The `SniperButton` spinner may itself stall. ROADMAP marks per-row disabling
"RESOLVED", but nothing else can respond while a kill is running anyway.
*Fix:* mark every command `#[tauri::command(async)]`, or make them `async fn` and wrap the
blocking work in `tokio::task::spawn_blocking`.

**C3 — NEW — Ports view hides processes that share a port, which is the app's core promise.**
[`main.rs:162-198`](../src-tauri/src/main.rs#L162-L198) collects rows into a
`HashMap<u16, PortInfo>` keyed by port number, so the last row for each port wins. Common
cases where this loses information:
- An IPv4 listener and a separate IPv6 listener on the same port, owned by different PIDs.
- `SO_REUSEPORT` / pre-fork servers (nginx master + workers, gunicorn, puma, Node `cluster`).
  Only one worker is shown, killing it leaves the port held, and the master usually starts a
  new worker.
- `127.0.0.1:5432` and `*:5432` from different processes.

The user kills the one row shown, the port is still taken, and nothing tells them why.
*Fix:* key by `(pid, port, address)`. Also return the bind address (it is already in lsof's
NAME column) and group rows by port in the UI. This is also the strongest argument for
process-tree kill (§5.1).

### High

**H1 — NEW — The Linux denylist misses names longer than 15 characters.**
On Linux, `sysinfo` 0.33 takes `name()` from `/proc/<pid>/stat` `comm`, which the kernel cuts
to 15 characters. These entries in
[`safety.rs:48`](../src-tauri/src/safety.rs#L48) can therefore never match:
`systemd-journald` and `systemd-resolved` (16 characters, reported as `systemd-journal` and
`systemd-resolve`), `gnome-session-binary` and `gdm-session-worker`. The dangerous one is
**`gnome-session-binary`**. It runs as the logged-in user, so Recoil's kill succeeds and the
user is logged out. The others run as root, so `EPERM` stops them for now.
*Fix:* compare on the basename of `exe()` as well as `comm`, or compare on a 15-character
prefix. Add a unit test that checks the denylist under 15-character truncation.
*Also worth protecting on Linux:* `sway`, `Hyprland`, `weston`, `pipewire`, `wireplumber`,
`pulseaudio`, `xdg-desktop-portal*`, `gnome-keyring-daemon`, `ksmserver`.

**H2 — NEW — Turning telemetry off mid-session does not stop panic reports.**
The panic hook ([`main.rs:371-388`](../src-tauri/src/main.rs#L371-L388)) is installed once, at
boot, if consent was on at that moment. It then sends `app_panicked` every time without
checking the setting again. A user who opts out in Settings is still reported until the next
launch, which contradicts PRIVACY.md.
*Fix:* always install the hook, and inside it read `SettingsState` with `try_lock`, sending
only if `anonymous_usage` is true.

**H3 — NEW — A corrupted settings file silently turns telemetry back on.**
[`settings.rs:78`](../src-tauri/src/settings.rs#L78) writes `settings.json` in place, and
`load()` falls back to defaults on any parse error. A crash or power loss during the write
therefore resets `anonymous_usage` to `true` and creates a new `install_id`. Opted-out users
get opted back in without being told.
*Fix:* write to a temporary file, `fsync`, then `rename`. If an existing file fails to parse,
default `anonymous_usage` to `false`, not `true`.

**H4 — NEW — The website's download links will 404 on the next release.**
[`Installation.astro`](../recoil-web/src/components/Installation.astro) and
[`Hero.astro`](../recoil-web/src/components/Hero.astro) build URLs like
`releases/latest/download/Recoil_1.4.3_universal.dmg`. `/latest/` always points to the newest
release, but the filename has `1.4.3` hard-coded. When 1.4.4 ships, every download button
breaks until someone edits the site.
*Fix:* add a CI step that copies unversioned asset names (`Recoil_universal.dmg`) onto each
release, or read the version from the GitHub API or `update.json` when the site is built.

**H5 — PID reuse is only partly handled.**
The kill path checks the denylist against the name the OS reports when the kill happens
(good). It does not check that this is the same process the user clicked on. The UI list can
be up to 2.5 s old (2 s poll plus the 500 ms lock-on delay). If the PID has been reused by
another unprotected process in that time, that other process is killed.
*Fix:* send the process `start_time` (from `sysinfo`) with each row, return it with the kill
request, and refuse with a new `changed` failure kind if it does not match.

### Medium

- **M1 — NEW — The 30-minute update check can interrupt a download.** `checkForUpdate` sets
  `status` to `"checking"` and then `"idle"` while a download is running
  ([`UpdatePrompt.tsx:26`](../src/components/UpdatePrompt.tsx#L26)). That brings the "Apply
  patch" button back mid-download, so a second click starts a second download. Offline users
  also get a new error banner every 30 minutes. Skip the check while
  `downloading`/`downloaded`, and show check failures only once per session.
- **M2 — NEW — Global stats keep polling while the window is unfocused.** ROADMAP says polling
  stops when the window is unfocused. The two list queries do stop, but the `global_stats`
  query ([`App.tsx:192`](../src/App.tsx#L192), [`TelemetryBar.tsx:26`](../src/components/TelemetryBar.tsx#L26))
  keeps a fixed 2000 ms interval.
- **M3 — NEW — A single panic disables the app for the rest of the session.** All state uses
  `Mutex::lock().unwrap()`. If anything panics while holding the `System` lock, the mutex is
  poisoned and every later command panics too. Use `parking_lot::Mutex`, or recover with
  `lock().unwrap_or_else(|e| e.into_inner())`.
- **M4 — NEW — Two Tokio runtimes.** `#[tokio::main]` creates one runtime and Tauri creates its
  own. Either remove `#[tokio::main]` (nothing in `main` awaits) or call
  `tauri::async_runtime::set(tokio::runtime::Handle::current())`. `tokio` with `"full"`
  features also adds build weight for no benefit.
- **M5 — NEW — Unprivileged `lsof` misses other users' listeners, and the UI does not say so.**
  It cannot see Postgres running as `_postgres`, Docker's `com.docker.backend` helpers, or
  root daemons. "Nothing is listening" can therefore be wrong. Add a caveat ("showing
  processes you own"), or on macOS use `proc_pidfdinfo` / `libproc` through FFI. That reads
  socket info without forking and is faster.
- **M6 — The System view does not scale.** 500–1500 rows re-render every 2 s with per-row
  animations and no virtualization. Use `@tanstack/react-virtual`.
- **M7 — The lsof parser depends on column positions** (already in ROADMAP §2, P3). Switch to
  `lsof -F pcn` field output, which is a stable machine format. Then the parser can have unit
  tests with recorded output from macOS and Linux.
- **M8 — NEW — Unreleased changes may not reach `/latest` and the updater promptly.**
  `release.yml` uses `releaseDraft: true`. Until someone publishes the draft by hand,
  `releases/latest/download/latest.json` (the updater endpoint) and the site's download links
  keep pointing at 1.4.3. Document this or automate the publish step. ROADMAP already says to
  cut a release.

### Low

- **L1** — Cargo.toml still has template metadata: `description = "A Tauri App"`,
  `authors = ["you"]`. README clone URL is `yourusername/recoil`.
- **L2** — `is_alive()` treats a zombie as alive. A target whose parent never reaps it gets
  escalated to SIGKILL and reported as "ignored SIGTERM", which is not what happened. On
  Linux, check `/proc/<pid>/stat` state `Z`. On macOS, check `proc_pidinfo` status `SZOMB`.
- **L3** — In Ports view, selection is stored by PID. Ticking one port of a process that
  listens on several ports ticks all of its rows. That is correct, since killing the PID
  frees all of them, but the UI should say so.
- **L4** — CI type-checks only `main.tsx` and `App.tsx` with options passed on the command
  line. There is no `tsconfig.json`, so editors and CI may disagree. `UpdatePrompt.tsx` uses
  `any`.
- **L5** — `windows_subsystem = "windows"` and the Windows denylist are dead code while
  Windows is unsupported. They are harmless, but CI never builds them.

### Issues on the web side

The desktop UI is a web app running in a webview, and `recoil-web` is a public website. The
web-specific issues are:

| # | Where | Issue |
| --- | --- | --- |
| W1 | Website [`Layout.astro:24-27`](../recoil-web/src/layouts/Layout.astro#L24-L27) | **NEW** — Loads Google Fonts, which sends every visitor's IP to Google. You already removed Google Fonts from the app for this reason. The privacy page does not list Google. Self-host the fonts with `@fontsource`, as the app does |
| W2 | Website [`Analytics.astro`](../recoil-web/src/components/Analytics.astro) | **NEW** — Imports `https://esm.sh/@aptabase/web@0.4.3` at runtime with no integrity hash. A compromised CDN could run arbitrary JavaScript on the download page, which is the worst page for that to happen on. It also sends visitor IPs to esm.sh, which is not listed as a sub-processor. Bundle the package with npm instead |
| W3 | Website `Hero.astro` / `Installation.astro` | H4 (hard-coded version in filenames). Uses `navigator.platform`, which is deprecated. iPadOS reports itself as "Macintosh", so iPad visitors are offered a `.dmg` |
| W4 | Website `Navbar.astro` | Fetches the star count from the GitHub API at build time *and* in the browser. Unauthenticated requests are limited to 60 per hour per IP, and failures are only `console.error`. Fetching at build time is enough |
| W5 | Website | No CSP or security headers configured at the host. No `og:image` / social preview was found. No sitemap |
| W6 | App webview | C2 (frozen IPC thread) is the main reason the app can feel stuck |
| W7 | App webview | M2, M6 (polling and rendering cost) |
| W8 | App webview | `index.html` still uses the Vite favicon and title template. The CSP allows `style-src 'unsafe-inline'`, which Tailwind needs and is acceptable |

---

## 5. Turning Recoil into an advanced process analyzer

Recoil already has a safe kill path, which most process tools do not. The analyzer features
below build on it. They are ordered by how much value they add and how well they fit the app.

### 5.1 Process-tree kill (the feature you asked about)

**Why it matters.** `npm run dev` → `node` → `esbuild`/`vite` workers. `cargo watch` →
`cargo` → your binary. Pre-fork servers like nginx and gunicorn. Killing only the process
that holds the port often leaves the parent to restart it, or leaves orphans holding other
ports. Killing only the parent can leave children re-parented to `launchd`/`init`, still
holding the port.

**Design that avoids the obvious pitfalls:**
1. **Take a snapshot of the tree first.** Build parent → children from `sysinfo`
   (`Process::parent()`) and record `(pid, start_time)` for every node. Once you signal the
   root, its children are re-parented to PID 1 and the tree can no longer be discovered.
2. **Check protection for the whole tree.** Refuse the tree kill if any node is protected, is
   Recoil itself, or is an ancestor of Recoil. Show the whole tree in `ConfirmKillDialog`,
   indented, so the user sees everything that will die.
3. **Stop the tree from respawning.** Send `SIGSTOP` to every node first, so supervisors and
   `cluster` masters cannot start replacements. Then send SIGTERM to leaves first and the root
   last, send `SIGCONT` so the processes can handle the TERM, wait one shared grace period
   (reuse `terminate_all`), and SIGKILL whatever survives.
4. **Check the process group.** If the root leads its own process group and the user's shell
   is not in that group, `killpg` is simpler and catches children you did not see. Never
   signal a group that contains Recoil or the login shell.
5. **Check each PID again** against its recorded `start_time` before every signal (see H5).
6. **Detect supervisors and warn.** If the parent is `launchd` with a label (macOS), a systemd
   unit with `Restart=` (Linux, `/proc/<pid>/cgroup`), `pm2`, `nodemon`, `supervisord`,
   `docker-proxy` / `containerd-shim`, or `tmux`/`screen`, say so: *"launchd will restart
   this. Stop it with `launchctl bootout gui/501/com.x.y`."* Killing a supervised process
   without telling the user this just looks like a bug.

New command: `kill_tree(pid, start_time, force) -> BatchKillReport`. UI: a "Kill tree"
option in the row menu, and an automatic "this port's parent will respawn it" hint in Ports
view.

### 5.2 Process inspection (Activity Monitor's "Inspect" window, and more)

- **Process tree view** in the System view (collapsible). Group by app bundle, so all of
  Chrome's helpers roll up under "Google Chrome".
- **Detail drawer:** full command line, with tokens/passwords/`--key=` values blanked by
  default and a "reveal" toggle. Also: working directory, user, parent chain, start time and
  uptime, thread count, open file-descriptor count, executable path.
- **Name the project behind a dev server.** Use the cwd and the nearest `.git`/`package.json`
  to show *"vite: ~/code/storefront (branch `feat/cart`)"*. No other tool does this, and it
  answers what developers actually want to know about port 5173.
- **Open files and sockets** for a process (`lsof -p` or `libproc`).
- **Code signature status (macOS):** signed / ad-hoc / unsigned, Team ID, notarized. Read
  through `SecStaticCodeCheckValidity` or `codesign -dv`. **Linux:** flag executables that
  were deleted or replaced on disk while running (`/proc/<pid>/exe` shows ` (deleted)`).
- **Reveal in Finder / file manager** and **Copy command line**.
- **Environment variables.** Only on explicit request, never in telemetry, blanked by
  default. The same macOS SIP limits that `ps eww` has apply here.

### 5.3 Network analysis

- UDP listeners and **established connections** with remote endpoints. Add a "Connections"
  tab.
- **Exposure warnings:** a dev server bound to `0.0.0.0` / `::` is reachable from the LAN. On
  café Wi-Fi that matters. Show a badge, and suggest `--host 127.0.0.1`.
- **Well-known port labels** (5432 Postgres, 6379 Redis, 27017 Mongo, 9229 Node inspector).
  Warn when an *inspector or debug port* is exposed, because it allows remote code execution.
- **Per-process bandwidth.** macOS has `nettop -P -L 1` or `NStat`. Linux has `/proc/<pid>/net`
  plus eBPF, which is advanced.
- **Docker / Podman port mapping:** map `com.docker.backend` / `docker-proxy` back to the
  container name and image through the Docker socket.
- **Port conflict helper:** *"5173 is taken by X (your other project). Kill it, or start on
  5174?"*

### 5.4 Resource analytics over time

- A **history ring buffer in Rust** (for example 10 minutes at 2 s per process) with
  sparklines per row.
- **Leak and runaway detection:** RSS growing steadily, CPU over 90% for more than N seconds,
  file-descriptor count climbing. Show these as an "Anomalies" list.
- **Disk I/O per process** (`sysinfo::Process::disk_usage`), **energy impact** on macOS
  (`proc_pid_rusage` → `ri_energy_nj` / `ri_billed_energy`), **memory pressure** and swap,
  thermal state.
- **Problem-process finder:** zombies, orphaned dev servers (parent is PID 1 and the cwd is a
  repo), processes in uninterruptible sleep (`D` state on Linux), and dev servers that have
  been idle for more than 24 h ("forgotten servers").

### 5.5 Actions beyond kill

- **Suspend / resume** (`SIGSTOP` / `SIGCONT`). Freeze a runaway build without losing it.
- **Send any signal**, for example `SIGHUP` to reload config or `SIGINT` to stop the way
  Ctrl-C does, which many dev servers handle better than SIGTERM. You could make "Ctrl-C"
  the default polite kill for terminal-launched processes.
- **Renice** (change priority).
- **Restart:** capture cmd, cwd and env, kill, and start again detached. Very useful for dev
  servers.
- **Elevation for root-owned processes.** On macOS without signing, the realistic route is a
  one-shot `osascript -e 'do shell script "kill -TERM <pid>" with administrator privileges'`,
  which gives the native password / Touch ID prompt. SMAppService helpers require a signed
  app. On Linux, use `pkexec kill`. Keep the denylist check *before* elevating.
- **Sample / spindump** on macOS (`sample <pid> 3`) to diagnose a hang before killing.

### 5.6 Automation and form factor

- **Menu bar / tray mode** with a top-5 listening-ports list and one-click kill. This suits
  the app better than a full window.
- **Global hotkey** to open a quick port lookup (`tauri-plugin-global-shortcut`).
- **Watch rules:** "warn when anything binds 5432", "auto-kill orphaned `vite` after 2 h",
  "notify when a process uses more than 4 GB RAM". These need the notification plugin.
- **CLI companion** (`recoil port 3000`, `recoil kill :3000 --tree`) sharing the Rust
  `safety` core. Split it into a `recoil-core` crate first.
- **URL scheme / Raycast or Alfred extension** (`recoil://kill?port=3000`).
- **Export a snapshot** (JSON/CSV) to attach to bug reports. Blank out command lines.
- **Kill history** log with signal, escalation and time, stored locally only.

### 5.7 Security-oriented analysis

This is optional and a different audience, but it fits a tool that already reads process
and socket data:

- An unsigned or ad-hoc-signed binary **listening on a port**.
- Processes running from `/tmp`, `~/Downloads`, or hidden directories.
- Persistence inventory: LaunchAgents/LaunchDaemons, Login Items, systemd user units,
  crontabs. Show which running processes each one starts. This works without Full Disk
  Access for user-level locations.
- Hash an executable and open its VirusTotal page. Only on explicit click, and never
  automatically, to stay consistent with the privacy stance.

### 5.8 Suggested sequencing

1. **Fix C1–C3, H1–H3 and cut a release.** These are small, and C1 decides whether later
   updates can relaunch at all.
2. Switch to `lsof -F`, key rows by `(pid, port, addr)`, add `start_time` to rows, and show
   the bind address with exposure warnings.
3. **Process-tree kill + supervisor detection + tree view.** This is your flagship analyzer
   feature.
4. Detail drawer, dev-server project naming, Reveal in Finder, copy command line.
5. Menu bar mode, ⌘, for Settings, window-state restore, launch at login.
6. History buffer, anomalies, suspend/resume, signal menu, elevation.
7. Connections tab, Docker mapping, watch rules, CLI.

---

## 6. What was verified and how

- Every finding above comes from reading the source. C1 was confirmed by checking that
  `tauri-plugin-process` is absent from `Cargo.toml`, `Cargo.lock`, `main.rs` and the
  capability file. C2 was confirmed against the Tauri v2 docs ("commands without the `async`
  keyword are executed on the main thread"). H1 was confirmed against the sysinfo 0.33.1
  source: on Linux the name comes from `/proc/<pid>/stat` with no fallback to the full name.
- The app was **not** launched, and nothing was tested on a running macOS or Linux desktop.
  `node_modules` is not installed in this checkout, so the frontend build was not run.
- Rust backend: `cargo test --bin recoil` compiles, and all **14 tests pass** on macOS
  (9 in `safety`, 5 in `settings`). None of these tests cover lsof parsing, the process
  list, or the bugs listed above.
