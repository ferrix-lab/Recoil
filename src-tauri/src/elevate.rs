//! Stopping processes owned by another user, behind the system's own password prompt.
//!
//! macOS uses `osascript … with administrator privileges`, which shows the standard
//! authentication dialog (Touch ID where available). Linux uses `pkexec`, which asks the
//! desktop's polkit agent. Recoil itself never runs as root and never sees the password.
//!
//! The protected-process check runs *before* the prompt, against the name the OS reports
//! right now. Because the user may sit on the dialog for a while, the elevated script also
//! re-checks the process start time, so a PID recycled in the meantime is left alone.

use crate::safety::{self, KillFailure, KillOutcome};
use std::process::Command;

/// Exit status and stderr marker the elevated script uses for "that PID is now a different
/// process". The marker matters on macOS, where `do shell script` turns a failing script's
/// stderr into the error text and osascript itself always exits 1.
const CHANGED_EXIT: i32 = 3;
const CHANGED_MARKER: &str = "recoil-target-changed";

/// `ps -o lstart=` for a PID, e.g. `Tue Dec 15 10:00:00 2026`. Readable for any user's
/// process, which is what lets us pin the target before elevating.
fn start_stamp(pid: u32) -> Option<String> {
    let output = Command::new("ps")
        .args(["-o", "lstart=", "-p", &pid.to_string()])
        .output()
        .ok()?;
    let stamp = String::from_utf8_lossy(&output.stdout).trim().to_string();
    // It is interpolated into a shell script, so accept only the characters it can contain.
    let safe = !stamp.is_empty()
        && stamp
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == ' ' || c == ':');
    safe.then_some(stamp)
}

/// The script the privileged shell runs. Every interpolated value is either a `u32` or a
/// stamp validated by [`start_stamp`], so nothing user-controlled reaches the shell.
pub fn build_script(pid: u32, stamp: &str, force: bool) -> String {
    let guard = format!(
        "[ \"$(ps -o lstart= -p {pid} | sed 's/^ *//;s/ *$//')\" = \"{stamp}\" ] || \
         {{ echo {CHANGED_MARKER} >&2; exit {CHANGED_EXIT}; }}; "
    );
    if force {
        format!("{guard}/bin/kill -KILL {pid}")
    } else {
        // SIGTERM, up to three seconds to exit, then SIGKILL — the same contract as the
        // unprivileged path, done inside one prompt rather than two.
        format!(
            "{guard}/bin/kill -TERM {pid} || exit 1; i=0; while [ $i -lt 30 ]; do \
             /bin/kill -0 {pid} 2>/dev/null || exit 0; sleep 0.1; i=$((i+1)); done; \
             /bin/kill -KILL {pid} 2>/dev/null; echo escalated"
        )
    }
}

/// Escape a string for inclusion in an AppleScript string literal.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn applescript_string(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

fn elevated_command(script: &str, name: &str, pid: u32) -> Result<Command, KillFailure> {
    #[cfg(target_os = "macos")]
    {
        let prompt = format!(
            "Recoil needs an administrator password to stop {} (PID {}).",
            name, pid
        );
        let applescript = format!(
            "do shell script \"{}\" with prompt \"{}\" with administrator privileges",
            applescript_string(script),
            applescript_string(&prompt)
        );
        let mut cmd = Command::new("/usr/bin/osascript");
        cmd.args(["-e", &applescript]);
        Ok(cmd)
    }

    #[cfg(target_os = "linux")]
    {
        let _ = (name, pid);
        let mut cmd = Command::new("pkexec");
        cmd.args(["/bin/sh", "-c", script]);
        Ok(cmd)
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = script;
        Err(KillFailure {
            pid,
            name: name.to_string(),
            kind: "unsupported".into(),
            message: "Elevated termination is not implemented on this platform".into(),
        })
    }
}

fn failure(pid: u32, name: &str, kind: &str, message: impl Into<String>) -> KillFailure {
    KillFailure {
        pid,
        name: name.to_string(),
        kind: kind.to_string(),
        message: message.into(),
    }
}

/// Stop `pid`, which the OS currently reports as `name`, with administrator rights.
/// Blocks until the user answers the prompt — call it off the main thread.
pub fn terminate_elevated(pid: u32, name: &str, force: bool) -> Result<KillOutcome, KillFailure> {
    if let Some(reason) = safety::protection_reason(pid, name) {
        return Err(failure(pid, name, "protected", reason));
    }

    let Some(stamp) = start_stamp(pid) else {
        return Err(failure(
            pid,
            name,
            "not_found",
            format!("{} had already exited", name),
        ));
    };

    let script = build_script(pid, &stamp, force);
    let output = elevated_command(&script, name, pid)?
        .output()
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => failure(
                pid,
                name,
                "unsupported",
                "No authentication helper (pkexec) is installed",
            ),
            _ => failure(pid, name, "unknown", e.to_string()),
        })?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);

    if output.status.success() {
        let escalated = stdout.contains("escalated");
        return Ok(KillOutcome {
            pid,
            name: name.to_string(),
            signal: if force || escalated {
                "SIGKILL"
            } else {
                "SIGTERM"
            }
            .to_string(),
            escalated: escalated && !force,
        });
    }

    // osascript reports a dismissed dialog as error -128; pkexec exits 126 when the user
    // cancels and 127 when authentication fails.
    let code = output.status.code();
    if stderr.contains("-128") || code == Some(126) {
        return Err(failure(
            pid,
            name,
            "cancelled",
            "Authentication was cancelled",
        ));
    }
    if code == Some(127) {
        return Err(failure(pid, name, "auth_failed", "Authentication failed"));
    }
    if stderr.contains(CHANGED_MARKER) {
        return Err(failure(
            pid,
            name,
            "not_found",
            format!("{} exited before it could be stopped", name),
        ));
    }

    Err(failure(pid, name, "unknown", stderr.trim().to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn script_pins_the_target_by_start_time() {
        let script = build_script(4242, "Tue Dec 15 10:00:00 2026", false);
        assert!(script.contains("ps -o lstart= -p 4242"));
        assert!(script.contains("\"Tue Dec 15 10:00:00 2026\""));
        assert!(script.contains(CHANGED_MARKER));
        assert!(script.contains("exit 3"));
        assert!(script.contains("/bin/kill -TERM 4242"));
        assert!(script.contains("/bin/kill -KILL 4242"));
    }

    #[test]
    fn force_script_skips_the_grace_period() {
        let script = build_script(7, "Mon Jan  1 00:00:00 2026", true);
        assert!(script.contains("/bin/kill -KILL 7"));
        assert!(!script.contains("-TERM"));
    }

    #[test]
    fn applescript_strings_are_escaped() {
        assert_eq!(applescript_string(r#"a "b" \c"#), r#"a \"b\" \\c"#);
    }

    #[test]
    fn own_process_start_stamp_is_readable_and_safe() {
        let stamp = start_stamp(std::process::id()).expect("ps should describe us");
        assert!(stamp
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == ' ' || c == ':'));
    }

    #[test]
    fn protected_targets_are_refused_before_any_prompt() {
        let err = terminate_elevated(1, "launchd", false).unwrap_err();
        assert_eq!(err.kind, "protected");
    }
}
