//! Who a process *is*, in the terms a person thinks in: which app it belongs to, which
//! user runs it, which app started it, and what kind of thing it is.
//!
//! A bare `node` or `Code Helper (Plugin)` says very little. `node` launched from Cursor's
//! terminal, or a helper that is part of Visual Studio Code, says what the user needs to
//! know before stopping it.

use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};
use sysinfo::{Process, System, Users};

use crate::icons;
use crate::ports::clean_process_name;

/// How far up the parent chain to look for a launching app. Real chains are 3–6 deep
/// (`node → zsh → login → Terminal`); the cap only guards against a corrupt table.
const MAX_DEPTH: usize = 24;

/// Accounts below this uid are system and service accounts (`root`, `_windowserver`,
/// `_mysql`, …); people start at 501 on macOS and 1000 on most Linux distributions.
#[cfg(target_os = "macos")]
const FIRST_HUMAN_UID: u32 = 500;
#[cfg(not(target_os = "macos"))]
const FIRST_HUMAN_UID: u32 = 1000;

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// The main executable of an app with a Dock icon.
    App,
    /// An app without a Dock icon: menu bar extras, agents, login items.
    Background,
    /// A helper, renderer or XPC service inside another app's bundle.
    Helper,
    /// A command-line program started from an app — usually a terminal or an editor.
    Tool,
    /// A program of yours running on its own: Homebrew services, daemons, `nohup` jobs.
    Service,
    /// Part of the operating system, or run by a system account.
    System,
}

/// A reference to an app, for the "launched by" line and the inspector's lineage.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct AppRef {
    pub pid: u32,
    pub name: String,
    /// Key for `get_icons`.
    pub icon: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Identity {
    pub kind: Kind,
    /// The app the process belongs to (its outermost `.app` bundle), if any.
    pub app_name: Option<String>,
    /// Key for `get_icons`: the app bundle, or the executable when there is no bundle.
    pub icon: Option<String>,
    /// Login name of the owning user.
    pub user: Option<String>,
    /// Whether the current user owns it. `None` when the OS would not say.
    pub owned: Option<bool>,
    /// The nearest ancestor that belongs to a *different* app — the terminal, editor or
    /// app that started this process. `None` for things launchd started directly.
    pub launched_by: Option<AppRef>,
}

impl Identity {
    /// For a PID that exited between the socket scan and the process lookup.
    pub fn unknown() -> Self {
        Identity {
            kind: Kind::Service,
            app_name: None,
            icon: None,
            user: None,
            owned: None,
            launched_by: None,
        }
    }
}

/// One step in a process's lineage, from its parent up to the root.
#[derive(Serialize, Clone, Debug)]
pub struct Ancestor {
    pub pid: u32,
    pub name: String,
    pub kind: Kind,
    pub app_name: Option<String>,
    pub icon: Option<String>,
}

/// Lookups that are expensive to repeat every two seconds: account names and bundle
/// metadata. Both change rarely, so they are cached for the life of the app.
#[derive(Default)]
pub struct Cache {
    users: Mutex<HashMap<u32, String>>,
    /// Bundle path → whether the app runs without a Dock icon.
    background: Mutex<HashMap<String, bool>>,
}

fn relock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// `/Applications/Foo.app/Contents/MacOS/foo` → `/Applications/Foo.app`. The outermost
/// bundle wins, so helpers nested inside a framework still resolve to the app the user knows.
pub fn bundle_path(exe: &str) -> Option<String> {
    exe.find(".app/").map(|idx| exe[..idx + 4].to_string())
}

/// Finder's name for a bundle: the folder name without `.app`.
pub fn bundle_name(bundle: &str) -> String {
    bundle
        .rsplit('/')
        .next()
        .unwrap_or(bundle)
        .trim_end_matches(".app")
        .to_string()
}

#[cfg(test)]
fn app_name_from_exe(exe: &str) -> Option<String> {
    bundle_path(exe).map(|bundle| bundle_name(&bundle))
}

/// `Foo.app/Contents/MacOS/foo` is the app itself; anything deeper is a helper.
fn is_main_executable(exe: &str, bundle: &str) -> bool {
    exe.strip_prefix(bundle)
        .and_then(|rest| rest.strip_prefix("/Contents/MacOS/"))
        .is_some_and(|file| !file.is_empty() && !file.contains('/'))
}

/// Toolchains shipped inside an app (`Xcode.app/Contents/Developer/usr/bin/python3`) are
/// command-line tools, not part of the app the user sees.
fn is_bundled_toolchain(exe: &str) -> bool {
    exe.contains(".app/Contents/Developer/")
}

fn is_system_path(exe: &str) -> bool {
    const ROOTS: &[&str] = &[
        "/System/",
        "/usr/libexec/",
        "/usr/sbin/",
        "/sbin/",
        "/Library/Apple/",
        "/lib/systemd/",
        "/usr/lib/systemd/",
    ];
    ROOTS.iter().any(|root| exe.starts_with(root))
}

#[cfg(unix)]
pub fn current_uid() -> u32 {
    // SAFETY: getuid has no preconditions and cannot fail.
    unsafe { libc::getuid() }
}

#[cfg(not(unix))]
pub fn current_uid() -> u32 {
    u32::MAX
}

fn uid_of(process: &Process) -> Option<u32> {
    #[cfg(unix)]
    {
        process.user_id().map(|uid| **uid)
    }
    #[cfg(not(unix))]
    {
        let _ = process;
        None
    }
}

fn exe_of(process: &Process) -> Option<String> {
    process
        .exe()
        .map(|path| path.to_string_lossy().to_string())
        .filter(|path| !path.is_empty())
}

/// Classification from facts alone, so it can be tested without a live process table.
pub fn classify(exe: Option<&str>, uid: Option<u32>, background: bool, has_launcher: bool) -> Kind {
    if let Some(exe) = exe {
        if !is_bundled_toolchain(exe) {
            if let Some(bundle) = bundle_path(exe) {
                return if !is_main_executable(exe, &bundle) {
                    Kind::Helper
                } else if background && is_system_path(exe) {
                    // The Dock, Control Center and friends: windowless parts of macOS.
                    Kind::System
                } else if background {
                    Kind::Background
                } else {
                    Kind::App
                };
            }
        }
        if is_system_path(exe) {
            return Kind::System;
        }
    }
    if uid.is_some_and(|uid| uid < FIRST_HUMAN_UID) {
        return Kind::System;
    }
    if has_launcher {
        Kind::Tool
    } else {
        Kind::Service
    }
}

impl Cache {
    pub fn user_name(&self, uid: u32) -> Option<String> {
        let mut users = relock(&self.users);
        if users.is_empty() || !users.contains_key(&uid) {
            // An account the table has not seen yet: reload once. Accounts are rarely
            // created while the app runs, so this is almost always the first lookup.
            let list = Users::new_with_refreshed_list();
            for user in list.list() {
                users.insert(**user.id(), user.name().to_string());
            }
            // Remember a miss too, so an unknown uid is not a reload every two seconds.
            users.entry(uid).or_insert_with(|| uid.to_string());
        }
        users.get(&uid).cloned()
    }

    fn is_background(&self, bundle: &str) -> bool {
        if let Some(known) = relock(&self.background).get(bundle) {
            return *known;
        }
        let flag = icons::is_background_bundle(bundle);
        relock(&self.background).insert(bundle.to_string(), flag);
        flag
    }

    /// The app a process belongs to, as `(bundle, name)`, unless it is a bundled toolchain.
    fn app_of(&self, exe: Option<&str>) -> Option<(String, String)> {
        let exe = exe?;
        if is_bundled_toolchain(exe) {
            return None;
        }
        bundle_path(exe).map(|bundle| {
            let name = bundle_name(&bundle);
            (bundle, name)
        })
    }

    /// Walk up the parent chain to the first process that belongs to a different app.
    fn launcher(
        &self,
        sys: &System,
        process: &Process,
        own_bundle: Option<&str>,
    ) -> Option<AppRef> {
        let mut next = process.parent();
        for _ in 0..MAX_DEPTH {
            let pid = next?;
            // launchd (and the kernel) start everything else; reaching them means no app did.
            if pid.as_u32() <= 1 {
                return None;
            }
            let ancestor = sys.process(pid)?;
            let exe = exe_of(ancestor);
            if let Some((bundle, name)) = self.app_of(exe.as_deref()) {
                if Some(bundle.as_str()) != own_bundle {
                    return Some(AppRef {
                        pid: pid.as_u32(),
                        name,
                        icon: Some(bundle),
                    });
                }
            }
            next = ancestor.parent();
        }
        None
    }

    pub fn identify(&self, sys: &System, process: &Process) -> Identity {
        let exe = exe_of(process);
        let uid = uid_of(process);
        let app = self.app_of(exe.as_deref());
        let launched_by = self.launcher(sys, process, app.as_ref().map(|(b, _)| b.as_str()));
        let background = app
            .as_ref()
            .is_some_and(|(bundle, _)| self.is_background(bundle));
        let kind = classify(exe.as_deref(), uid, background, launched_by.is_some());

        let (app_name, icon) = match app {
            Some((bundle, name)) => (Some(name), Some(bundle)),
            None => (None, exe),
        };

        Identity {
            kind,
            app_name,
            icon,
            user: uid.and_then(|uid| self.user_name(uid)),
            owned: uid.map(|uid| uid == current_uid()),
            launched_by,
        }
    }

    /// Parent, grandparent, … up to (and including) launchd.
    pub fn ancestry(&self, sys: &System, process: &Process) -> Vec<Ancestor> {
        let mut chain = Vec::new();
        let mut next = process.parent();
        while let Some(pid) = next {
            if chain.len() >= MAX_DEPTH {
                break;
            }
            let Some(ancestor) = sys.process(pid) else {
                break;
            };
            let identity = self.identify(sys, ancestor);
            chain.push(Ancestor {
                pid: pid.as_u32(),
                name: clean_process_name(&ancestor.name().to_string_lossy()),
                kind: identity.kind,
                app_name: identity.app_name,
                icon: identity.icon,
            });
            if pid.as_u32() <= 1 {
                break;
            }
            next = ancestor.parent();
        }
        chain
    }
}

/// `/Users/me/code/app` → `~/code/app`. Paths outside the home folder are left alone.
pub fn tidy_path(path: &str) -> String {
    match std::env::var("HOME") {
        Ok(home) if !home.is_empty() && path.starts_with(&home) => {
            format!("~{}", &path[home.len()..])
        }
        _ => path.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An ordinary login account on whichever platform runs the tests.
    const HUMAN: u32 = FIRST_HUMAN_UID + 1;

    #[test]
    fn bundle_path_takes_the_outermost_app() {
        let helper = "/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper";
        assert_eq!(
            bundle_path(helper).as_deref(),
            Some("/Applications/Google Chrome.app")
        );
        assert_eq!(app_name_from_exe(helper).as_deref(), Some("Google Chrome"));
    }

    #[test]
    fn user_applications_folder_resolves_too() {
        let exe = "/Users/me/Applications/Tool.app/Contents/MacOS/tool";
        assert_eq!(app_name_from_exe(exe).as_deref(), Some("Tool"));
    }

    #[test]
    fn plain_binaries_have_no_bundle() {
        assert_eq!(bundle_path("/usr/local/bin/node"), None);
        assert_eq!(app_name_from_exe("/usr/local/bin/node"), None);
    }

    #[test]
    fn main_executable_is_the_app_and_nested_ones_are_helpers() {
        let main = "/Applications/Cursor.app/Contents/MacOS/Cursor";
        let helper = "/Applications/Cursor.app/Contents/Frameworks/Cursor Helper (Plugin).app/Contents/MacOS/Cursor Helper (Plugin)";
        let xpc = "/Applications/Slack.app/Contents/XPCServices/Updater.xpc/Contents/MacOS/Updater";
        assert_eq!(classify(Some(main), Some(HUMAN), false, false), Kind::App);
        assert_eq!(
            classify(Some(main), Some(HUMAN), true, false),
            Kind::Background
        );
        assert_eq!(
            classify(Some(helper), Some(HUMAN), false, false),
            Kind::Helper
        );
        assert_eq!(classify(Some(xpc), Some(HUMAN), false, false), Kind::Helper);
    }

    #[test]
    fn command_line_programs_split_on_who_started_them() {
        let node = "/opt/homebrew/bin/node";
        assert_eq!(classify(Some(node), Some(HUMAN), false, true), Kind::Tool);
        assert_eq!(
            classify(Some(node), Some(HUMAN), false, false),
            Kind::Service
        );
    }

    #[test]
    fn system_paths_and_accounts_are_system() {
        assert_eq!(
            classify(Some("/usr/libexec/rapportd"), Some(HUMAN), false, false),
            Kind::System
        );
        assert_eq!(
            classify(Some("/usr/local/bin/x"), Some(0), false, true),
            Kind::System
        );
        assert_eq!(classify(None, Some(88), false, false), Kind::System);
        // Finder lives under /System but is still an app.
        assert_eq!(
            classify(
                Some("/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder"),
                Some(HUMAN),
                false,
                false
            ),
            Kind::App
        );
    }

    #[test]
    fn toolchains_inside_xcode_are_tools() {
        let py = "/Applications/Xcode.app/Contents/Developer/usr/bin/python3";
        assert_eq!(classify(Some(py), Some(HUMAN), false, true), Kind::Tool);
    }

    #[test]
    fn home_is_abbreviated() {
        if let Ok(home) = std::env::var("HOME") {
            assert_eq!(tidy_path(&format!("{}/code/app", home)), "~/code/app");
        }
        assert_eq!(tidy_path("/tmp/x"), "/tmp/x");
    }
}
