//! Guards that stand between a click in the UI and an actual signal being delivered.
//!
//! Two responsibilities:
//!   1. Refuse to signal processes whose death takes the machine (or Recoil itself) with them.
//!   2. Terminate gracefully — SIGTERM, a short grace period, SIGKILL only if the target survives.

use serde::Serialize;
use std::io;
use std::time::{Duration, Instant};

/// How long a process gets to exit on its own after SIGTERM before we escalate.
const GRACE_PERIOD: Duration = Duration::from_millis(3000);
/// How often we check whether the target has gone away during the grace period.
const POLL_INTERVAL: Duration = Duration::from_millis(50);

/// Processes that must never be signalled. Matched case-insensitively against the
/// process name as reported by the OS, with any `.exe` suffix stripped.
#[cfg(target_os = "macos")]
const PROTECTED_PROCESS_NAMES: &[&str] = &[
    "kernel_task",
    "launchd",
    "WindowServer",
    "loginwindow",
    "logd",
    "configd",
    "opendirectoryd",
    "securityd",
    "syspolicyd",
    "amfid",
    "trustd",
    "notifyd",
    "diskarbitrationd",
    "powerd",
    "watchdogd",
    "hidd",
    "coreaudiod",
    "distnoted",
    "cfprefsd",
    "launchservicesd",
    "mDNSResponder",
    "UserEventAgent",
    "systemstats",
    "kextd",
    "nsurlsessiond",
];

#[cfg(target_os = "linux")]
const PROTECTED_PROCESS_NAMES: &[&str] = &[
    "init",
    "systemd",
    "kthreadd",
    "systemd-journald",
    "systemd-logind",
    "systemd-udevd",
    "systemd-resolved",
    "systemd-oomd",
    "elogind",
    "seatd",
    "udevd",
    "dbus-daemon",
    "dbus-broker",
    "polkitd",
    "NetworkManager",
    "wpa_supplicant",
    "sshd",
    "login",
    "agetty",
    "Xorg",
    "Xwayland",
    "gnome-shell",
    "gnome-session-binary",
    "mutter",
    "kwin_x11",
    "kwin_wayland",
    "plasmashell",
    "gdm",
    "gdm3",
    "gdm-session-worker",
    "sddm",
    "sddm-helper",
    "lightdm",
    "xdm",
    // Wayland compositors and the session services a desktop cannot survive losing.
    "sway",
    "Hyprland",
    "weston",
    "ksmserver",
    "pipewire",
    "wireplumber",
    "pulseaudio",
    "xdg-desktop-portal",
    "gnome-keyring-daemon",
];

/// Linux reports a process name from `/proc/<pid>/stat`, which the kernel cuts to
/// `TASK_COMM_LEN - 1` = 15 bytes. `gnome-session-binary` arrives as `gnome-session-b`,
/// so an exact comparison could never match it — and it runs as the logged-in user, so
/// nothing else stood between a click and a logout.
#[cfg(target_os = "linux")]
const TRUNCATED_NAME_LEN: Option<usize> = Some(15);
#[cfg(not(target_os = "linux"))]
const TRUNCATED_NAME_LEN: Option<usize> = None;

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
const PROTECTED_PROCESS_NAMES: &[&str] = &[
    "System",
    "Idle",
    "Registry",
    "MemCompression",
    "smss",
    "csrss",
    "wininit",
    "winlogon",
    "services",
    "lsass",
    "lsaiso",
    "svchost",
    "dwm",
    "fontdrvhost",
];

/// Why a kill was refused or failed. `kind` is a stable machine-readable tag the UI
/// branches on; `message` is the sentence shown to the user.
#[derive(Serialize, Clone, Debug)]
pub struct KillFailure {
    pub pid: u32,
    pub name: String,
    pub kind: String,
    pub message: String,
}

impl KillFailure {
    fn new(pid: u32, name: &str, kind: &str, message: impl Into<String>) -> Self {
        KillFailure {
            pid,
            name: name.to_string(),
            kind: kind.to_string(),
            message: message.into(),
        }
    }
}

/// What actually happened to a process we successfully signalled.
#[derive(Serialize, Clone, Debug)]
pub struct KillOutcome {
    pub pid: u32,
    pub name: String,
    /// The signal the process ultimately died to: `SIGTERM` or `SIGKILL`.
    pub signal: String,
    /// True when SIGTERM was ignored and we had to escalate.
    pub escalated: bool,
}

/// Returns the reason this process is off-limits, or `None` if it may be signalled.
///
/// Callers must pass the name the OS currently reports for `pid` — never a name that
/// travelled from the frontend, which may describe a PID that has since been recycled.
pub fn protection_reason(pid: u32, name: &str) -> Option<String> {
    if pid == std::process::id() {
        return Some("Recoil cannot terminate itself".to_string());
    }

    if pid == 0 {
        return Some("PID 0 is the kernel scheduler".to_string());
    }

    if pid == 1 {
        return Some("PID 1 is the system init process".to_string());
    }

    let normalized = name.trim().trim_end_matches(".exe");
    if PROTECTED_PROCESS_NAMES
        .iter()
        .any(|protected| name_matches(protected, normalized, TRUNCATED_NAME_LEN))
    {
        return Some(format!(
            "{} is critical to this system's session",
            normalized
        ));
    }

    None
}

/// Case-insensitive name comparison that also accepts a kernel-truncated name.
///
/// A reported name of exactly `truncated_len` bytes may be the head of a longer one, so it
/// matches any protected name it is a prefix of. Shorter names must match exactly — a
/// prefix rule for those would protect `sys` because `systemd` exists.
fn name_matches(protected: &str, reported: &str, truncated_len: Option<usize>) -> bool {
    if protected.eq_ignore_ascii_case(reported) {
        return true;
    }
    match truncated_len {
        Some(len) if reported.len() == len && protected.len() > len => protected
            .get(..len)
            .is_some_and(|head| head.eq_ignore_ascii_case(reported)),
        _ => false,
    }
}

/// Convenience wrapper for the process-list commands, which only need a boolean.
pub fn is_protected(pid: u32, name: &str) -> bool {
    protection_reason(pid, name).is_some()
}

#[cfg(unix)]
fn send_signal(pid: u32, signal: i32) -> io::Result<()> {
    // Guarded above, but repeated here because a negative/zero pid signals a whole
    // process group and that mistake is unrecoverable.
    if pid == 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "refusing to signal the entire process group",
        ));
    }

    let result = unsafe { libc::kill(pid as libc::pid_t, signal) };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(not(unix))]
fn send_signal(_pid: u32, _signal: i32) -> io::Result<()> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "process termination is not implemented on this platform",
    ))
}

/// Signal 0 delivers nothing but still performs the permission and existence checks,
/// so `EPERM` means "alive, but not ours" and `ESRCH` means "gone".
#[cfg(unix)]
fn is_alive(pid: u32) -> bool {
    match send_signal(pid, 0) {
        Ok(()) => true,
        Err(e) => e.raw_os_error() == Some(libc::EPERM),
    }
}

#[cfg(not(unix))]
fn is_alive(_pid: u32) -> bool {
    false
}

#[cfg(unix)]
fn classify(pid: u32, name: &str, error: &io::Error) -> KillFailure {
    match error.raw_os_error() {
        Some(libc::EPERM) => KillFailure::new(
            pid,
            name,
            "permission_denied",
            format!(
                "{} is owned by another user — Recoil needs elevated privileges to stop it",
                name
            ),
        ),
        Some(libc::ESRCH) => KillFailure::new(
            pid,
            name,
            "not_found",
            format!("{} had already exited", name),
        ),
        _ => KillFailure::new(pid, name, "unknown", error.to_string()),
    }
}

#[cfg(not(unix))]
fn classify(pid: u32, name: &str, error: &io::Error) -> KillFailure {
    KillFailure::new(pid, name, "unsupported", error.to_string())
}

/// Terminate `pid`, which the OS currently reports as `name`.
///
/// The default path asks politely: SIGTERM, up to [`GRACE_PERIOD`] to shut down cleanly,
/// then SIGKILL only for processes that ignored it. `force` skips straight to SIGKILL and
/// is a deliberate, separately confirmed action in the UI — it gives the target no chance
/// to flush buffers, close sockets, or release locks.
pub fn terminate(pid: u32, name: &str, force: bool) -> Result<KillOutcome, KillFailure> {
    if let Some(reason) = protection_reason(pid, name) {
        return Err(KillFailure::new(pid, name, "protected", reason));
    }

    if force {
        return match send_signal(pid, SIGKILL) {
            Ok(()) => Ok(KillOutcome {
                pid,
                name: name.to_string(),
                signal: "SIGKILL".to_string(),
                escalated: false,
            }),
            Err(e) => Err(classify(pid, name, &e)),
        };
    }

    if let Err(e) = send_signal(pid, SIGTERM) {
        return Err(classify(pid, name, &e));
    }

    let deadline = Instant::now() + GRACE_PERIOD;
    while Instant::now() < deadline {
        if !is_alive(pid) {
            return Ok(KillOutcome {
                pid,
                name: name.to_string(),
                signal: "SIGTERM".to_string(),
                escalated: false,
            });
        }
        std::thread::sleep(POLL_INTERVAL);
    }

    // Ignored the polite request — escalate.
    match send_signal(pid, SIGKILL) {
        Ok(()) => Ok(KillOutcome {
            pid,
            name: name.to_string(),
            signal: "SIGKILL".to_string(),
            escalated: true,
        }),
        Err(e) => {
            // ESRCH here means it exited in the window between the last poll and now,
            // which is a success, not a failure.
            let failure = classify(pid, name, &e);
            if failure.kind == "not_found" {
                Ok(KillOutcome {
                    pid,
                    name: name.to_string(),
                    signal: "SIGTERM".to_string(),
                    escalated: false,
                })
            } else {
                Err(failure)
            }
        }
    }
}

/// Terminate several processes with a single shared grace period.
///
/// Doing this one-by-one would cost [`GRACE_PERIOD`] per target, so instead every
/// target gets SIGTERM up front, the grace period is waited out once, and only the
/// survivors are escalated to SIGKILL.
pub fn terminate_all(
    targets: &[(u32, String)],
    force: bool,
) -> (Vec<KillOutcome>, Vec<KillFailure>) {
    let mut killed = Vec::new();
    let mut failed = Vec::new();

    if force {
        for (pid, name) in targets {
            match terminate(*pid, name, true) {
                Ok(outcome) => killed.push(outcome),
                Err(failure) => failed.push(failure),
            }
        }
        return (killed, failed);
    }

    let mut pending: Vec<(u32, &str)> = Vec::new();
    for (pid, name) in targets {
        if let Some(reason) = protection_reason(*pid, name) {
            failed.push(KillFailure::new(*pid, name, "protected", reason));
            continue;
        }

        match send_signal(*pid, SIGTERM) {
            Ok(()) => pending.push((*pid, name.as_str())),
            Err(e) => failed.push(classify(*pid, name, &e)),
        }
    }

    let deadline = Instant::now() + GRACE_PERIOD;
    while !pending.is_empty() && Instant::now() < deadline {
        pending.retain(|(pid, name)| {
            if is_alive(*pid) {
                true
            } else {
                killed.push(KillOutcome {
                    pid: *pid,
                    name: name.to_string(),
                    signal: "SIGTERM".to_string(),
                    escalated: false,
                });
                false
            }
        });

        if pending.is_empty() {
            break;
        }
        std::thread::sleep(POLL_INTERVAL);
    }

    for (pid, name) in pending {
        match send_signal(pid, SIGKILL) {
            Ok(()) => killed.push(KillOutcome {
                pid,
                name: name.to_string(),
                signal: "SIGKILL".to_string(),
                escalated: true,
            }),
            Err(e) => {
                let failure = classify(pid, name, &e);
                if failure.kind == "not_found" {
                    killed.push(KillOutcome {
                        pid,
                        name: name.to_string(),
                        signal: "SIGTERM".to_string(),
                        escalated: false,
                    });
                } else {
                    failed.push(failure);
                }
            }
        }
    }

    (killed, failed)
}

#[cfg(unix)]
const SIGTERM: i32 = libc::SIGTERM;
#[cfg(unix)]
const SIGKILL: i32 = libc::SIGKILL;
#[cfg(not(unix))]
const SIGTERM: i32 = 15;
#[cfg(not(unix))]
const SIGKILL: i32 = 9;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn own_process_is_protected() {
        assert!(protection_reason(std::process::id(), "recoil").is_some());
    }

    #[test]
    fn init_and_kernel_pids_are_protected() {
        assert!(protection_reason(0, "anything").is_some());
        assert!(protection_reason(1, "anything").is_some());
    }

    #[test]
    fn protected_names_match_case_insensitively() {
        let sample = PROTECTED_PROCESS_NAMES[0];
        assert!(protection_reason(424242, &sample.to_uppercase()).is_some());
        assert!(protection_reason(424242, &sample.to_lowercase()).is_some());
    }

    #[test]
    fn kernel_truncated_names_still_match() {
        // What /proc/<pid>/stat reports for these on Linux.
        assert!(name_matches(
            "gnome-session-binary",
            "gnome-session-b",
            Some(15)
        ));
        assert!(name_matches(
            "systemd-journald",
            "systemd-journal",
            Some(15)
        ));
        assert!(name_matches(
            "gdm-session-worker",
            "gdm-session-wor",
            Some(15)
        ));
    }

    #[test]
    fn truncation_rule_does_not_over_match() {
        // Shorter than the truncation length: must be exact.
        assert!(!name_matches("systemd", "sys", Some(15)));
        // Exactly 15 bytes but not a prefix of the protected name.
        assert!(!name_matches(
            "gnome-session-binary",
            "gnome-terminal-",
            Some(15)
        ));
        // No truncation on this platform: exact only.
        assert!(!name_matches(
            "gnome-session-binary",
            "gnome-session-b",
            None
        ));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_session_process_is_protected_under_truncation() {
        assert!(protection_reason(424242, "gnome-session-b").is_some());
    }

    #[test]
    fn ordinary_processes_are_not_protected() {
        assert!(protection_reason(424242, "node").is_none());
        assert!(protection_reason(424242, "vite").is_none());
    }

    /// Spawns a real child, terminates it, and reaps it concurrently so it never lingers
    /// as a zombie — a zombie still answers `kill(pid, 0)` and would look alive to us.
    #[cfg(unix)]
    fn terminate_live_child(force: bool) -> KillOutcome {
        let mut child = std::process::Command::new("sleep")
            .arg("30")
            .spawn()
            .expect("failed to spawn test child");
        let pid = child.id();

        let handle = std::thread::spawn(move || terminate(pid, "sleep", force));
        child.wait().expect("failed to reap test child");
        handle
            .join()
            .unwrap()
            .expect("terminate reported a failure")
    }

    #[cfg(unix)]
    #[test]
    fn sigterm_stops_a_cooperative_process_without_escalating() {
        let outcome = terminate_live_child(false);
        assert_eq!(outcome.signal, "SIGTERM");
        assert!(
            !outcome.escalated,
            "sleep handles SIGTERM, so no SIGKILL should be needed"
        );
    }

    #[cfg(unix)]
    #[test]
    fn force_skips_straight_to_sigkill() {
        let outcome = terminate_live_child(true);
        assert_eq!(outcome.signal, "SIGKILL");
        assert!(
            !outcome.escalated,
            "a forced kill is deliberate, not an escalation"
        );
    }

    #[cfg(unix)]
    #[test]
    fn terminating_an_exited_process_reports_not_found() {
        let mut child = std::process::Command::new("sleep")
            .arg("0")
            .spawn()
            .expect("failed to spawn test child");
        let pid = child.id();
        child.wait().expect("failed to reap test child");

        let failure = terminate(pid, "sleep", true).unwrap_err();
        assert_eq!(failure.kind, "not_found");
    }

    #[test]
    fn terminate_all_reports_protected_targets_as_failures() {
        let targets = vec![(1u32, "init".to_string()), (0u32, "kernel".to_string())];
        let (killed, failed) = terminate_all(&targets, true);
        assert!(killed.is_empty());
        assert_eq!(failed.len(), 2);
        assert!(failed.iter().all(|f| f.kind == "protected"));
    }

    #[test]
    fn terminate_refuses_protected_targets_without_signalling() {
        let failure = terminate(1, "systemd", true).unwrap_err();
        assert_eq!(failure.kind, "protected");
    }
}
