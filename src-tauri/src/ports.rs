//! Listening-socket discovery.
//!
//! Uses `lsof -F` field output rather than the human-readable table: the table's columns
//! drift between macOS and Linux releases, while field mode is a stable, documented
//! machine format with one tagged value per line.
//!
//! Rows are keyed by `(pid, family, address, port)`, never by port alone. Several
//! processes routinely share one port — an IPv4 and an IPv6 listener, or every worker of a
//! pre-fork server such as nginx or gunicorn — and collapsing them hid exactly the process
//! still holding the port after the visible one had been stopped.

use serde::Serialize;
use std::collections::BTreeSet;
use std::process::Command;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

use crate::identity::{self, Identity};
use crate::safety;

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct PortInfo {
    pub pid: u32,
    pub name: String,
    pub port: u16,
    pub protocol: String,
    /// `IPv4` or `IPv6`.
    pub family: String,
    /// The bound address as lsof reports it: `*`, `127.0.0.1`, `::1`, …
    pub address: String,
    /// True when the socket accepts connections from other machines, not just this one.
    pub exposed: bool,
    /// Critical process the UI must refuse to offer as a target.
    pub protected: bool,
    /// The folder the server was started in (`~/code/storefront`) — for a dev server,
    /// which project it is.
    pub cwd: Option<String>,
    #[serde(flatten)]
    pub identity: Identity,
}

/// Why a port scan could not complete, with a next step the user can act on.
#[derive(Serialize, Debug)]
pub struct ScanError {
    pub kind: String,
    pub message: String,
    pub hint: String,
}

/// One listening socket as parsed from lsof, before names are resolved.
#[derive(Debug, PartialEq, Eq, PartialOrd, Ord, Clone)]
pub struct RawSocket {
    pub port: u16,
    pub pid: u32,
    pub family: String,
    pub address: String,
    pub command: String,
}

/// `lsof` is not present on every minimal Linux image, so a missing binary has to be a
/// message, not a panic.
fn run_lsof() -> Result<String, ScanError> {
    let output = Command::new("lsof")
        .args(["-nP", "-iTCP", "-sTCP:LISTEN", "-FpctPn"])
        .output()
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => ScanError {
                kind: "lsof_missing".into(),
                message: "lsof is not installed".into(),
                hint: "Install it with your package manager — apt install lsof, dnf install lsof, or pacman -S lsof.".into(),
            },
            _ => ScanError {
                kind: "lsof_failed".into(),
                message: format!("Could not run lsof: {}", e),
                hint: "Check that lsof is executable and on PATH.".into(),
            },
        })?;

    // lsof exits 1 when it simply found nothing, which is not an error. Treat a non-zero
    // exit as failure only when it also wrote to stderr and produced no rows.
    if !output.status.success() && output.stdout.is_empty() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        if !stderr.trim().is_empty() {
            return Err(ScanError {
                kind: "lsof_failed".into(),
                message: format!("lsof failed: {}", stderr.trim()),
                hint: "Some systems restrict lsof to root. Try running it in a terminal to see the full error.".into(),
            });
        }
    }

    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Undo lsof's escaping of spaces. Every other backslash is left alone.
pub fn clean_process_name(name: &str) -> String {
    name.replace("\\x20", " ").trim().to_string()
}

/// Split an lsof NAME such as `*:3000`, `127.0.0.1:5432` or `[::1]:8080`.
fn split_address(name: &str) -> Option<(String, u16)> {
    // Established sockets carry `local->remote`; only the local half matters here.
    let local = name.split("->").next()?;
    let (host, port) = local.rsplit_once(':')?;
    let digits: String = port.chars().take_while(|c| c.is_ascii_digit()).collect();
    let port = digits.parse::<u16>().ok()?;
    let host = host.trim_start_matches('[').trim_end_matches(']');
    Some((host.to_string(), port))
}

/// Parse `lsof -F pctPn` output. Process-level fields (`p`, `c`) precede the file-level
/// fields (`f`, `t`, `P`, `n`) of each descriptor that process owns.
pub fn parse_lsof_fields(text: &str) -> Vec<RawSocket> {
    let mut sockets = BTreeSet::new();
    let mut pid: Option<u32> = None;
    let mut command = String::new();
    let mut family = String::new();
    let mut protocol = String::new();

    for line in text.lines() {
        let Some(tag) = line.chars().next() else {
            continue;
        };
        let value = &line[tag.len_utf8()..];

        match tag {
            'p' => {
                pid = value.parse().ok();
                command.clear();
            }
            'c' => command = value.to_string(),
            // A new descriptor starts: forget the previous one's file-level fields.
            'f' => {
                family.clear();
                protocol.clear();
            }
            't' => family = value.to_string(),
            'P' => protocol = value.to_string(),
            'n' => {
                let Some(pid) = pid else { continue };
                if !protocol.is_empty() && protocol != "TCP" {
                    continue;
                }
                if let Some((address, port)) = split_address(value) {
                    sockets.insert(RawSocket {
                        port,
                        pid,
                        family: if family.is_empty() {
                            if address.contains(':') {
                                "IPv6"
                            } else {
                                "IPv4"
                            }
                            .to_string()
                        } else {
                            family.clone()
                        },
                        address,
                        command: command.clone(),
                    });
                }
            }
            _ => {}
        }
    }

    sockets.into_iter().collect()
}

/// Whether a bound address accepts connections from other machines.
pub fn is_exposed(address: &str) -> bool {
    !(address.starts_with("127.") || address == "::1" || address == "localhost")
}

/// A bare `node` or `python` says nothing useful; the script it is running does.
fn display_name(sys: &System, pid: u32, fallback: &str) -> String {
    let Some(process) = sys.process(Pid::from_u32(pid)) else {
        // lsof's COMMAND column truncates long names, but it is all there is.
        return clean_process_name(fallback);
    };

    let resolved = clean_process_name(&process.name().to_string_lossy());
    if matches!(
        resolved.as_str(),
        "node" | "electron" | "python" | "Python" | "python3" | "bun" | "deno" | "ruby"
    ) {
        if let Some(arg) = process.cmd().get(1) {
            let arg = arg.to_string_lossy();
            if !arg.starts_with('-') {
                if let Some(file_name) = std::path::Path::new(arg.as_ref()).file_name() {
                    return file_name.to_string_lossy().to_string();
                }
            }
        }
    }
    resolved
}

/// Scan every TCP listener and resolve who owns each one using the shared process table.
pub fn scan(sys: &mut System, ids: &identity::Cache) -> Result<Vec<PortInfo>, ScanError> {
    let raw = parse_lsof_fields(&run_lsof()?);

    // Every process is refreshed (cheaply — exe and user are only read once per process)
    // so the parent chain can be walked to the app that launched each listener.
    sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing()
            .with_exe(UpdateKind::OnlyIfNotSet)
            .with_user(UpdateKind::OnlyIfNotSet),
    );
    // `cmd` and `cwd` only for the listeners. `cmd` must be requested explicitly: the
    // plain refresh never loads it for processes that started after Recoil did, which
    // silently turned every new dev server back into a bare "node".
    let lookup: Vec<Pid> = raw.iter().map(|r| Pid::from_u32(r.pid)).collect();
    sys.refresh_processes_specifics(
        ProcessesToUpdate::Some(&lookup),
        false,
        ProcessRefreshKind::nothing()
            .with_cmd(UpdateKind::OnlyIfNotSet)
            .with_cwd(UpdateKind::OnlyIfNotSet),
    );

    let sys = &*sys;
    Ok(raw
        .into_iter()
        .map(|row| {
            let name = display_name(sys, row.pid, &row.command);
            let process = sys.process(Pid::from_u32(row.pid));
            // Protection is judged on the OS-reported name, not the friendlier script name.
            let os_name = process
                .map(|p| clean_process_name(&p.name().to_string_lossy()))
                .unwrap_or_else(|| name.clone());
            let identity = match process {
                Some(p) => ids.identify(sys, p),
                None => Identity::unknown(),
            };
            let cwd = process
                .and_then(|p| p.cwd())
                .map(|path| path.to_string_lossy().to_string())
                .filter(|path| !path.is_empty() && path != "/")
                .map(|path| identity::tidy_path(&path));
            PortInfo {
                protected: safety::is_protected(row.pid, &os_name),
                exposed: is_exposed(&row.address),
                pid: row.pid,
                name,
                port: row.port,
                protocol: "TCP".to_string(),
                family: row.family,
                address: row.address,
                cwd,
                identity,
            }
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    const MACOS_SAMPLE: &str = "\
p512
cnode
f23
tIPv4
PTCP
n*:3000
f24
tIPv6
PTCP
n[::1]:3000
p513
cnode
f20
tIPv6
PTCP
n*:3000
p900
cpostgres
f7
tIPv4
PTCP
n127.0.0.1:5432
";

    #[test]
    fn keeps_every_process_that_shares_a_port() {
        let rows = parse_lsof_fields(MACOS_SAMPLE);
        let on_3000: Vec<_> = rows.iter().filter(|r| r.port == 3000).collect();
        assert_eq!(
            on_3000.len(),
            3,
            "two PIDs and two families on :3000 must all survive"
        );
        assert!(on_3000.iter().any(|r| r.pid == 512 && r.family == "IPv4"));
        assert!(on_3000.iter().any(|r| r.pid == 512 && r.address == "::1"));
        assert!(on_3000.iter().any(|r| r.pid == 513));
    }

    #[test]
    fn parses_addresses_and_commands() {
        let rows = parse_lsof_fields(MACOS_SAMPLE);
        let pg = rows.iter().find(|r| r.port == 5432).unwrap();
        assert_eq!(pg.pid, 900);
        assert_eq!(pg.command, "postgres");
        assert_eq!(pg.address, "127.0.0.1");
    }

    #[test]
    fn duplicate_descriptors_collapse_to_one_row() {
        let text = "p1\ncnginx\nf6\ntIPv4\nPTCP\nn*:80\nf7\ntIPv4\nPTCP\nn*:80\n";
        assert_eq!(parse_lsof_fields(text).len(), 1);
    }

    #[test]
    fn ignores_garbage_and_empty_input() {
        assert!(parse_lsof_fields("").is_empty());
        assert!(parse_lsof_fields("nonsense\n\n???\nn*:abc\n").is_empty());
    }

    #[test]
    fn splits_ipv6_and_wildcards() {
        assert_eq!(split_address("[::1]:8080"), Some(("::1".into(), 8080)));
        assert_eq!(split_address("*:22"), Some(("*".into(), 22)));
        assert_eq!(
            split_address("10.0.0.2:5000->10.0.0.9:51000"),
            Some(("10.0.0.2".into(), 5000))
        );
        assert_eq!(split_address("no-port-here"), None);
    }

    #[test]
    fn loopback_is_not_exposed() {
        assert!(!is_exposed("127.0.0.1"));
        assert!(!is_exposed("::1"));
        assert!(is_exposed("*"));
        assert!(is_exposed("0.0.0.0"));
        assert!(is_exposed("192.168.1.4"));
    }

    #[test]
    fn clean_process_name_only_undoes_escaped_spaces() {
        assert_eq!(clean_process_name("Google\\x20Chrome"), "Google Chrome");
        assert_eq!(clean_process_name("C:\\tools\\x"), "C:\\tools\\x");
    }
}
