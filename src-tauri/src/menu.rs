//! The native macOS menu bar.
//!
//! Every item that acts on the UI is forwarded to the webview as a `menu` event carrying
//! the item id; the frontend owns selection state, so it decides what "Stop Process"
//! targets. Linux keeps no in-window menu bar — the same shortcuts are handled in the
//! webview there.

use tauri::menu::{Menu, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Runtime};

/// Ids the frontend listens for. Keep in sync with `MENU_ACTIONS` in `src/lib/native.ts`.
pub const SETTINGS: &str = "settings";
pub const CHECK_UPDATES: &str = "check_updates";
pub const VIEW_PORTS: &str = "view_ports";
pub const VIEW_PROCESSES: &str = "view_processes";
pub const FIND: &str = "find";
pub const REFRESH: &str = "refresh";
pub const GET_INFO: &str = "get_info";
pub const STOP: &str = "stop";
pub const REVEAL: &str = "reveal";
pub const COPY_PID: &str = "copy_pid";
pub const SHORTCUTS: &str = "shortcuts";
pub const GITHUB: &str = "github";

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let item = |id: &str, label: &str, accel: Option<&str>| {
        let builder = MenuItemBuilder::with_id(id, label);
        match accel {
            Some(accel) => builder.accelerator(accel).build(app),
            None => builder.build(app),
        }
    };

    let app_menu = SubmenuBuilder::new(app, "Recoil")
        .about(None)
        .separator()
        .item(&item(SETTINGS, "Settings…", Some("CmdOrCtrl+,"))?)
        .item(&item(CHECK_UPDATES, "Check for Updates…", None)?)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;

    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let view = SubmenuBuilder::new(app, "View")
        .item(&item(VIEW_PORTS, "Listening Ports", Some("CmdOrCtrl+1"))?)
        .item(&item(VIEW_PROCESSES, "Apps", Some("CmdOrCtrl+2"))?)
        .separator()
        .item(&item(FIND, "Find…", Some("CmdOrCtrl+F"))?)
        .item(&item(REFRESH, "Refresh", Some("CmdOrCtrl+R"))?)
        .separator()
        .fullscreen()
        .build()?;

    // Activity Monitor's own shortcuts: ⌘I inspects, ⌥⌘Q quits the selected process.
    let process = SubmenuBuilder::new(app, "Process")
        .item(&item(GET_INFO, "Get Info", Some("CmdOrCtrl+I"))?)
        .item(&item(STOP, "Stop Process…", Some("Alt+CmdOrCtrl+Q"))?)
        .separator()
        .item(&item(REVEAL, "Reveal in Finder", Some("Alt+CmdOrCtrl+R"))?)
        .item(&item(COPY_PID, "Copy PID", Some("Shift+CmdOrCtrl+C"))?)
        .build()?;

    let window = SubmenuBuilder::new(app, "Window")
        .minimize()
        .maximize()
        .separator()
        .close_window()
        .build()?;

    let help = SubmenuBuilder::new(app, "Help")
        .item(&item(SHORTCUTS, "Keyboard Shortcuts", Some("CmdOrCtrl+/"))?)
        .item(&item(GITHUB, "Recoil on GitHub", None)?)
        .build()?;

    Menu::with_items(app, &[&app_menu, &edit, &view, &process, &window, &help])
}
