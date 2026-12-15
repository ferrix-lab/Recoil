//! Menu bar mode.
//!
//! A status item listing what is listening, with Stop / Force Stop per port, so the most
//! common job — free a port — never needs the window. While the mode is on, Recoil has no
//! Dock icon and closing the window hides it rather than quitting.
//!
//! The menu is rebuilt by a background thread every few seconds, only when the set of
//! listeners actually changed, and only while the mode is on.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use tauri::image::Image;
use tauri::menu::{Menu, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::ports::PortInfo;
use crate::safety::{KillFailure, KillOutcome};
use crate::{lock_sys, AppState};

/// Sent to the window after a stop from the menu bar, so it can show the same toast — and
/// offer the same administrator retry — as a stop from the list.
#[derive(serde::Serialize, Clone)]
struct TrayKill {
    outcome: Option<KillOutcome>,
    failure: Option<KillFailure>,
}

const TRAY_ID: &str = "recoil-menubar";
const REFRESH_EVERY: Duration = Duration::from_secs(4);
/// A menu longer than this stops being glanceable; the window is one click away.
const MAX_PORTS: usize = 12;

static REFRESHER_RUNNING: AtomicBool = AtomicBool::new(false);
/// The listener set the current menu was built from, so unchanged scans cost no rebuild.
static LAST_SIGNATURE: Mutex<Option<String>> = Mutex::new(None);

/// Ask the refresher to rebuild on its next pass even if nothing changed.
pub fn invalidate() {
    *LAST_SIGNATURE.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

pub fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Turn menu bar mode on or off. Safe to call repeatedly with the same value.
pub fn apply(app: &AppHandle, enabled: bool) {
    #[cfg(target_os = "macos")]
    {
        let policy = if enabled {
            tauri::ActivationPolicy::Accessory
        } else {
            tauri::ActivationPolicy::Regular
        };
        if let Err(e) = app.set_activation_policy(policy) {
            eprintln!("tray: could not change activation policy: {}", e);
        }
    }

    if !enabled {
        let _ = app.remove_tray_by_id(TRAY_ID);
        return;
    }

    if app.tray_by_id(TRAY_ID).is_none() {
        if let Err(e) = create(app) {
            eprintln!("tray: could not create the menu bar item: {}", e);
            return;
        }
    }

    if !REFRESHER_RUNNING.swap(true, Ordering::SeqCst) {
        let handle = app.clone();
        std::thread::spawn(move || {
            refresh_loop(&handle);
            REFRESHER_RUNNING.store(false, Ordering::SeqCst);
        });
    }
}

fn create(app: &AppHandle) -> tauri::Result<()> {
    invalidate();
    let menu = build_menu(app, &[])?;
    let icon = Image::from_bytes(include_bytes!("../icons/tray-template.png"))?;

    TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        // A template image is drawn by macOS in the menu bar's own colour, so it is
        // correct in light mode, dark mode and over any wallpaper tint.
        .icon_as_template(true)
        .tooltip("Recoil")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| handle_menu_event(app, event.id().as_ref()))
        .build(app)?;
    Ok(())
}

fn refresh_loop(app: &AppHandle) {
    loop {
        let Some(tray) = app.tray_by_id(TRAY_ID) else {
            return;
        };

        let ports = {
            let state = app.state::<AppState>();
            let mut sys = lock_sys(&state);
            crate::ports::scan(&mut sys, &state.identity).unwrap_or_default()
        };

        let signature = ports
            .iter()
            .map(|p| format!("{}:{}:{}:{}", p.pid, p.port, p.address, p.name))
            .collect::<Vec<_>>()
            .join("|");

        let changed = {
            let mut last = LAST_SIGNATURE.lock().unwrap_or_else(|e| e.into_inner());
            if last.as_deref() == Some(signature.as_str()) {
                false
            } else {
                *last = Some(signature);
                true
            }
        };

        if changed {
            match build_menu(app, &ports) {
                Ok(menu) => {
                    let _ = tray.set_menu(Some(menu));
                    let count = ports.len();
                    let _ = tray.set_tooltip(Some(match count {
                        0 => "Recoil — nothing listening".to_string(),
                        1 => "Recoil — 1 listening port".to_string(),
                        n => format!("Recoil — {} listening ports", n),
                    }));
                }
                Err(e) => eprintln!("tray: could not rebuild the menu: {}", e),
            }
        }

        std::thread::sleep(REFRESH_EVERY);
    }
}

fn build_menu<R: Runtime>(app: &AppHandle<R>, ports: &[PortInfo]) -> tauri::Result<Menu<R>> {
    let menu = Menu::new(app)?;
    menu.append(&MenuItemBuilder::with_id("tray:open", "Open Recoil").build(app)?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;

    // One entry per (pid, port): the menu acts on processes, so the IPv4 and IPv6 sockets
    // of a single listener would just be the same action twice.
    let mut seen = std::collections::BTreeSet::new();
    let unique: Vec<&PortInfo> = ports
        .iter()
        .filter(|p| seen.insert((p.port, p.pid)))
        .collect();

    let header = match unique.len() {
        0 => "Nothing is listening".to_string(),
        1 => "1 listening port".to_string(),
        n => format!("{} listening ports", n),
    };
    menu.append(
        &MenuItemBuilder::with_id("tray:header", header)
            .enabled(false)
            .build(app)?,
    )?;

    for port in unique.iter().take(MAX_PORTS) {
        let title = format!(":{}  {}  ·  PID {}", port.port, port.name, port.pid);
        if port.protected {
            menu.append(
                &MenuItemBuilder::with_id(format!("tray:protected:{}", port.pid), title)
                    .enabled(false)
                    .build(app)?,
            )?;
            continue;
        }
        let submenu = SubmenuBuilder::new(app, title)
            .item(&MenuItemBuilder::with_id(format!("tray:stop:{}", port.pid), "Stop").build(app)?)
            .item(
                &MenuItemBuilder::with_id(format!("tray:force:{}", port.pid), "Force Stop")
                    .build(app)?,
            )
            .build()?;
        menu.append(&submenu)?;
    }

    if unique.len() > MAX_PORTS {
        menu.append(
            &MenuItemBuilder::with_id(
                "tray:more",
                format!("{} more in Recoil…", unique.len() - MAX_PORTS),
            )
            .build(app)?,
        )?;
    }

    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItemBuilder::with_id("tray:settings", "Settings…").build(app)?)?;
    menu.append(
        &MenuItemBuilder::with_id("tray:quit", "Quit Recoil")
            .accelerator("CmdOrCtrl+Q")
            .build(app)?,
    )?;
    Ok(menu)
}

fn handle_menu_event(app: &AppHandle, id: &str) {
    match id {
        "tray:open" | "tray:more" => show_main_window(app),
        "tray:settings" => {
            show_main_window(app);
            let _ = app.emit("menu", crate::menu::SETTINGS);
        }
        "tray:quit" => app.exit(0),
        _ => {
            let (force, pid) = if let Some(pid) = id.strip_prefix("tray:stop:") {
                (false, pid)
            } else if let Some(pid) = id.strip_prefix("tray:force:") {
                (true, pid)
            } else {
                return;
            };
            let Ok(pid) = pid.parse::<u32>() else { return };

            // terminate() waits out a grace period — never on the event-loop thread.
            let handle = app.clone();
            std::thread::spawn(move || {
                let result = crate::kill_one(&handle, pid, force);
                invalidate();
                if result.is_err() {
                    // A failure needs explaining and may need the admin prompt; both
                    // live in the window.
                    show_main_window(&handle);
                }
                let (outcome, failure) = match result {
                    Ok(outcome) => (Some(outcome), None),
                    Err(failure) => (None, Some(failure)),
                };
                let _ = handle.emit("tray-kill", TrayKill { outcome, failure });
            });
        }
    }
}
