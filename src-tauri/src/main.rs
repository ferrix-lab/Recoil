#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod elevate;
mod icons;
mod identity;
// The native menu bar is macOS-only; elsewhere only its ids are used (by the tray).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod menu;
mod ports;
mod safety;
mod settings;
mod tray;

use icons::{IconCache, IconEntry};
use identity::{bundle_path, Ancestor, Identity};
use ports::{clean_process_name, PortInfo, ScanError};
use safety::{KillFailure, KillOutcome};
use serde::Serialize;
use settings::{Settings, SettingsState};
use std::sync::{Mutex, MutexGuard};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

/// Passed by the login item, so a login launch in menu bar mode can stay out of the way.
const AUTOSTART_FLAG: &str = "--autostart";

pub struct AppState {
    sys: Mutex<System>,
    pub identity: identity::Cache,
}

/// A panic while the process table is held must not take every later command with it,
/// so a poisoned lock is recovered rather than unwrapped.
pub fn lock_sys(state: &AppState) -> MutexGuard<'_, System> {
    state.sys.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(Serialize)]
struct GlobalStats {
    cpu_usage: f32,
    memory_total: u64,
    memory_used: u64,
}

#[derive(Serialize)]
struct ProcessInfo {
    pid: u32,
    name: String,
    cpu_usage: f32,
    memory_usage: u64,
    /// Critical process the UI must refuse to offer as a target.
    protected: bool,
    #[serde(flatten)]
    identity: Identity,
}

#[derive(Serialize)]
struct ProcessDetails {
    pid: u32,
    name: String,
    exe: Option<String>,
    /// The `.app` bundle the executable lives in, when there is one.
    bundle: Option<String>,
    cmd: Vec<String>,
    cwd: Option<String>,
    /// Parent first, up to launchd.
    ancestry: Vec<Ancestor>,
    /// Seconds since the Unix epoch.
    start_time: u64,
    /// Seconds.
    run_time: u64,
    cpu_usage: f32,
    memory_usage: u64,
    virtual_memory: u64,
    status: String,
    protected: bool,
    protection_reason: Option<String>,
    #[serde(flatten)]
    identity: Identity,
}

// Every command below is `async` (or `(async)`): Tauri runs synchronous commands on the
// main thread, so a kill waiting out its three-second grace period — or a full process
// refresh — used to freeze the whole window while it ran.

#[tauri::command(async)]
fn get_global_stats(state: State<AppState>) -> GlobalStats {
    let mut sys = lock_sys(&state);
    sys.refresh_cpu_all();
    sys.refresh_memory();

    GlobalStats {
        cpu_usage: sys.global_cpu_usage(),
        memory_total: sys.total_memory(),
        memory_used: sys.used_memory(),
    }
}

#[tauri::command(async)]
fn get_active_ports(state: State<AppState>) -> Result<Vec<PortInfo>, ScanError> {
    let mut sys = lock_sys(&state);
    ports::scan(&mut sys, &state.identity)
}

#[tauri::command(async)]
fn get_all_processes(state: State<AppState>) -> Vec<ProcessInfo> {
    let mut sys = lock_sys(&state);
    sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing()
            .with_cpu()
            .with_memory()
            .with_exe(UpdateKind::OnlyIfNotSet)
            .with_user(UpdateKind::OnlyIfNotSet),
    );

    let sys = &*sys;
    sys.processes()
        .values()
        .map(|p| {
            let pid = p.pid().as_u32();
            let name = clean_process_name(&p.name().to_string_lossy());
            ProcessInfo {
                protected: safety::is_protected(pid, &name),
                identity: state.identity.identify(sys, p),
                pid,
                name,
                cpu_usage: p.cpu_usage(),
                memory_usage: p.memory(),
            }
        })
        .collect()
}

#[tauri::command(async)]
fn get_process_details(state: State<AppState>, pid: u32) -> Option<ProcessDetails> {
    let mut sys = lock_sys(&state);
    let target = Pid::from_u32(pid);
    sys.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[target]),
        true,
        ProcessRefreshKind::everything(),
    );

    // Ancestors may have started after the last full refresh; their exe and user are
    // what the lineage is drawn from.
    sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        false,
        ProcessRefreshKind::nothing()
            .with_exe(UpdateKind::OnlyIfNotSet)
            .with_user(UpdateKind::OnlyIfNotSet),
    );

    let sys = &*sys;
    let p = sys.process(target)?;
    let name = clean_process_name(&p.name().to_string_lossy());
    let exe = p.exe().map(|path| path.to_string_lossy().to_string());
    let reason = safety::protection_reason(pid, &name);

    Some(ProcessDetails {
        pid,
        bundle: exe.as_deref().and_then(bundle_path),
        exe,
        cmd: p
            .cmd()
            .iter()
            .map(|arg| arg.to_string_lossy().to_string())
            .collect(),
        cwd: p
            .cwd()
            .map(|path| path.to_string_lossy().to_string())
            .filter(|path| !path.is_empty()),
        ancestry: state.identity.ancestry(sys, p),
        start_time: p.start_time(),
        run_time: p.run_time(),
        cpu_usage: p.cpu_usage(),
        memory_usage: p.memory(),
        virtual_memory: p.virtual_memory(),
        status: p.status().to_string(),
        identity: state.identity.identify(sys, p),
        protected: reason.is_some(),
        protection_reason: reason,
        name,
    })
}

/// Ask the OS what a PID is *right now*.
///
/// The name must never come from the frontend: its list is up to two seconds stale, and
/// a PID that has been recycled in the meantime would be checked against the wrong name.
fn resolve_process_name(app: &AppHandle, pid: u32) -> Option<String> {
    let state = app.state::<AppState>();
    let mut sys = lock_sys(&state);
    sys.refresh_processes(ProcessesToUpdate::Some(&[Pid::from_u32(pid)]), true);
    sys.process(Pid::from_u32(pid))
        .map(|p| clean_process_name(&p.name().to_string_lossy()))
}

fn gone(pid: u32) -> KillFailure {
    KillFailure {
        pid,
        name: format!("PID {}", pid),
        kind: "not_found".into(),
        message: "That process had already exited".into(),
    }
}

/// Resolve, guard and terminate one process. Blocking: waits out the grace period.
pub fn kill_one(app: &AppHandle, pid: u32, force: bool) -> Result<KillOutcome, KillFailure> {
    let name = resolve_process_name(app, pid).ok_or_else(|| gone(pid))?;
    // The lock is released above on purpose: terminate() waits out a grace period and
    // must not hold the process table while the UI keeps polling it.
    safety::terminate(pid, &name, force)
}

fn join_failure(pid: u32, e: impl std::fmt::Display) -> KillFailure {
    KillFailure {
        pid,
        name: format!("PID {}", pid),
        kind: "unknown".into(),
        message: format!("The termination task failed: {}", e),
    }
}

#[tauri::command]
async fn kill_process(app: AppHandle, pid: u32, force: bool) -> Result<KillOutcome, KillFailure> {
    tauri::async_runtime::spawn_blocking(move || kill_one(&app, pid, force))
        .await
        .map_err(|e| join_failure(pid, e))?
}

/// Stop a process owned by another user behind the system password prompt.
#[tauri::command]
async fn kill_process_elevated(
    app: AppHandle,
    pid: u32,
    force: bool,
) -> Result<KillOutcome, KillFailure> {
    tauri::async_runtime::spawn_blocking(move || {
        let name = resolve_process_name(&app, pid).ok_or_else(|| gone(pid))?;
        elevate::terminate_elevated(pid, &name, force)
    })
    .await
    .map_err(|e| join_failure(pid, e))?
}

/// Per-target results of a batch kill. A batch routinely succeeds in part, and the UI
/// reports exactly which targets fell and which did not.
#[derive(Serialize)]
struct BatchKillReport {
    killed: Vec<KillOutcome>,
    failed: Vec<KillFailure>,
}

#[tauri::command]
async fn kill_processes(app: AppHandle, pids: Vec<u32>, force: bool) -> BatchKillReport {
    let first = pids.first().copied().unwrap_or(0);
    let task = tauri::async_runtime::spawn_blocking(move || {
        let mut targets = Vec::with_capacity(pids.len());
        let mut failed = Vec::new();

        {
            let state = app.state::<AppState>();
            let mut sys = lock_sys(&state);
            let lookup: Vec<Pid> = pids.iter().map(|pid| Pid::from_u32(*pid)).collect();
            sys.refresh_processes(ProcessesToUpdate::Some(&lookup), true);

            for pid in pids {
                match sys.process(Pid::from_u32(pid)) {
                    Some(p) => targets.push((pid, clean_process_name(&p.name().to_string_lossy()))),
                    None => failed.push(gone(pid)),
                }
            }
        }

        let (killed, mut refused) = safety::terminate_all(&targets, force);
        failed.append(&mut refused);
        BatchKillReport { killed, failed }
    });

    task.await.unwrap_or_else(|e| BatchKillReport {
        killed: Vec::new(),
        failed: vec![join_failure(first, e)],
    })
}

/// Show a process's executable — or the app bundle that contains it — in Finder or the
/// file manager. The path is resolved here, never taken from the frontend.
#[tauri::command(async)]
fn reveal_process(state: State<AppState>, pid: u32) -> Result<(), String> {
    let exe = {
        let mut sys = lock_sys(&state);
        let target = Pid::from_u32(pid);
        sys.refresh_processes_specifics(
            ProcessesToUpdate::Some(&[target]),
            false,
            ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet),
        );
        sys.process(target)
            .ok_or("That process has exited")?
            .exe()
            .map(|path| path.to_string_lossy().to_string())
            .ok_or(
                "Recoil cannot read this process's executable path — it may belong to another user",
            )?
    };

    let target = bundle_path(&exe).unwrap_or(exe);
    tauri_plugin_opener::reveal_item_in_dir(&target).map_err(|e| e.to_string())
}

/// Native icons for the keys the list and inspector carry (`icon`, `launched_by.icon`).
#[tauri::command(async)]
fn get_icons(cache: State<IconCache>, keys: Vec<String>) -> Vec<IconEntry> {
    cache.resolve(keys)
}

#[tauri::command]
fn get_settings(state: State<SettingsState>) -> Settings {
    state.lock().clone()
}

// Deliberately synchronous: changing menu bar mode creates a status item and switches
// the activation policy, both of which belong on the main thread.
#[tauri::command]
fn set_settings(
    app: AppHandle,
    state: State<SettingsState>,
    settings: Settings,
) -> Result<Settings, String> {
    let mut settings = settings;
    let previous = state.lock().clone();
    // The install id is owned by the backend: a frontend round-trip must never be able to
    // clear it, change it, or invent one.
    settings.install_id = previous.install_id.clone();

    // Persist first: if the write fails the user is told, rather than being shown an
    // opt-out that silently reverts on the next launch.
    settings::save(&app, &settings)?;
    *state.lock() = settings.clone();

    if previous.menu_bar_mode != settings.menu_bar_mode {
        tray::apply(&app, settings.menu_bar_mode);
    }
    Ok(settings)
}

#[tauri::command(async)]
fn get_launch_at_login(app: AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn set_launch_at_login(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let manager = app.autolaunch();
    if enabled {
        manager.enable()
    } else {
        manager.disable()
    }
    .map_err(|e| e.to_string())?;
    manager.is_enabled().map_err(|e| e.to_string())
}

/// Install the panic reporter. It checks consent *when a panic happens*, not when the app
/// started — an opt-out made mid-session has to stop reports immediately.
fn install_panic_hook(app: &AppHandle) {
    let handle = app.clone();
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        // try_lock: a panic while the settings lock is held must not deadlock here, and
        // anything short of a clear "yes" means no report.
        let consented = handle
            .try_state::<SettingsState>()
            .and_then(|state| state.0.try_lock().ok().map(|s| s.anonymous_usage))
            .unwrap_or(false);

        if consented {
            use tauri_plugin_aptabase::EventTracker;
            // Where in *our* source it happened — never the payload, which routinely
            // interpolates paths and process names.
            let location = info
                .location()
                .map(|l| format!("{}:{}", l.file(), l.line()))
                .unwrap_or_else(|| "unknown".to_string());
            let _ = handle.track_event(
                "app_panicked",
                Some(serde_json::json!({ "location": location })),
            );
        }

        previous(info);
    }));
}

#[tokio::main]
async fn main() {
    // One runtime, not two: hand Tauri the one #[tokio::main] already built.
    tauri::async_runtime::set(tokio::runtime::Handle::current());

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec![AUTOSTART_FLAG]),
        ))
        .plugin(
            tauri_plugin_window_state::Builder::default()
                // Visibility is decided at launch (see setup). Restoring it would bring a
                // window back hidden after quitting from menu bar mode — an invisible app.
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        .difference(tauri_plugin_window_state::StateFlags::VISIBLE),
                )
                .build(),
        )
        .plugin(tauri_plugin_aptabase::Builder::new("A-EU-4502783907").build())
        .manage(AppState {
            sys: Mutex::new(System::new_all()),
            identity: identity::Cache::default(),
        })
        .manage(IconCache::default());

    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu::build).on_menu_event(|app, event| {
        use tauri::Emitter;
        let id = event.id().as_ref();
        // Status-item entries are handled by the tray's own handler, and context-menu
        // entries (`ctx:`) by the webview that popped them up.
        if !id.starts_with("tray:") && !id.starts_with("ctx:") {
            let _ = app.emit("menu", id.to_string());
        }
    });

    let app = builder
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let in_menu_bar = window
                    .app_handle()
                    .try_state::<SettingsState>()
                    .map(|s| s.lock().menu_bar_mode)
                    .unwrap_or(false);
                if in_menu_bar {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            let mut settings = settings::load(app.handle());

            // First launch: mint the install id and persist it before anything reads it.
            if settings.ensure_install_id() {
                if let Err(e) = settings::save(app.handle(), &settings) {
                    eprintln!("settings: could not persist install id: {}", e);
                }
            }

            let consented = settings.anonymous_usage;
            let menu_bar_mode = settings.menu_bar_mode;
            app.manage(SettingsState(Mutex::new(settings)));

            install_panic_hook(app.handle());

            if consented {
                use tauri_plugin_aptabase::EventTracker;
                // One session event, sent from here rather than from the webview, so the
                // stored opt-out is honoured before any window exists.
                if let Err(e) = app.track_event(
                    "app_started",
                    Some(serde_json::json!({ "platform": std::env::consts::OS })),
                ) {
                    eprintln!("telemetry: session event was not recorded: {}", e);
                }
            }

            if menu_bar_mode {
                tray::apply(app.handle(), true);
            }

            // The window starts hidden (tauri.conf.json) so the restored size and position
            // apply before it is ever drawn. A login launch in menu bar mode stays hidden.
            let autostarted = std::env::args().any(|arg| arg == AUTOSTART_FLAG);
            if !(autostarted && menu_bar_mode) {
                tray::show_main_window(app.handle());
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_active_ports,
            get_all_processes,
            get_global_stats,
            get_process_details,
            kill_process,
            kill_process_elevated,
            kill_processes,
            reveal_process,
            get_icons,
            get_settings,
            set_settings,
            get_launch_at_login,
            set_launch_at_login
        ])
        .build(tauri::generate_context!())
        .expect("error building tauri application");

    app.run(|_app, _event| {
        // Clicking the Dock icon with every window hidden should bring Recoil back.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } = _event
        {
            tray::show_main_window(_app);
        }
    });
}
