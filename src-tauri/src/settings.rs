//! User settings, persisted to disk.
//!
//! These live in Rust rather than the webview because the opt-out has to be readable
//! *before* the frontend exists: `app_started` is tracked from `setup()`, and a setting
//! stored in `localStorage` would arrive too late to suppress it.

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use tauri::{AppHandle, Manager};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(default)]
pub struct Settings {
    /// Anonymous usage counts (feature usage, platform). Never process names, paths,
    /// command lines, or ports. On by default, per the consent model in the roadmap.
    pub anonymous_usage: bool,

    /// True until the user has seen the first-run disclosure.
    pub first_run: bool,

    /// A random UUIDv4 generated on first launch. Deliberately **not** derived from
    /// hardware — it is a join key for future error reports, not a fingerprint, and it
    /// identifies an installation rather than a person. Empty until generated.
    pub install_id: String,

    /// Live in the menu bar: a status item with the listening ports, no Dock icon, and
    /// closing the window hides it instead of quitting.
    pub menu_bar_mode: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            anonymous_usage: true,
            first_run: true,
            install_id: String::new(),
            menu_bar_mode: false,
        }
    }
}

impl Settings {
    /// Fills in an install id if this is the first launch that needed one.
    pub fn ensure_install_id(&mut self) -> bool {
        if self.install_id.is_empty() {
            self.install_id = uuid::Uuid::new_v4().to_string();
            true
        } else {
            false
        }
    }

    /// What to use when a settings file exists but cannot be read.
    ///
    /// The file existing means the user has run Recoil before and may have opted out.
    /// Falling back to the defaults would silently opt them back in — so a damaged file
    /// fails closed: no telemetry, and no first-run card for someone who has seen it.
    pub fn unreadable() -> Self {
        Settings {
            anonymous_usage: false,
            first_run: false,
            ..Settings::default()
        }
    }

    /// Parse a settings file's contents, failing closed on anything malformed.
    pub fn parse(raw: &str) -> Self {
        serde_json::from_str(raw).unwrap_or_else(|_| Settings::unreadable())
    }
}

/// The in-memory copy, so reads never touch the disk.
pub struct SettingsState(pub Mutex<Settings>);

impl SettingsState {
    /// A panic elsewhere must not lock every later settings read, so a poisoned mutex is
    /// recovered rather than propagated.
    pub fn lock(&self) -> MutexGuard<'_, Settings> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("settings.json"))
}

/// Reads settings from disk. A missing file is a first launch and gets the defaults; a
/// file that exists but cannot be read or parsed fails closed (see [`Settings::unreadable`]).
/// Either way the app starts — a broken settings file must never stop it.
pub fn load(app: &AppHandle) -> Settings {
    match settings_path(app) {
        Some(path) => load_from(&path),
        None => Settings::default(),
    }
}

pub fn load_from(path: &Path) -> Settings {
    match fs::read_to_string(path) {
        Ok(raw) => Settings::parse(&raw),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Settings::default(),
        Err(_) => Settings::unreadable(),
    }
}

pub fn save(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let path = settings_path(app).ok_or("could not resolve the app config directory")?;
    save_to(&path, settings)
}

/// Write-then-rename, so a crash or power cut mid-write leaves either the old file or the
/// new one — never a truncated file that would be read back as "unreadable".
pub fn save_to(path: &Path, settings: &Settings) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    let body = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    {
        let mut file = fs::File::create(&tmp).map_err(|e| e.to_string())?;
        file.write_all(body.as_bytes()).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
    }
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "recoil-settings-test-{}-{}",
            name,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn telemetry_is_on_by_default() {
        assert!(Settings::default().anonymous_usage);
    }

    #[test]
    fn install_id_is_generated_once_and_then_kept() {
        let mut settings = Settings::default();
        assert!(settings.ensure_install_id(), "first call generates");
        let first = settings.install_id.clone();

        assert!(!settings.ensure_install_id(), "second call is a no-op");
        assert_eq!(
            settings.install_id, first,
            "the id must be stable across launches"
        );
        assert_eq!(uuid::Uuid::parse_str(&first).unwrap().get_version_num(), 4);
    }

    #[test]
    fn install_ids_differ_between_installs() {
        let mut a = Settings::default();
        let mut b = Settings::default();
        a.ensure_install_id();
        b.ensure_install_id();
        assert_ne!(a.install_id, b.install_id);
    }

    #[test]
    fn missing_fields_fall_back_to_defaults() {
        let parsed: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(parsed, Settings::default());
    }

    #[test]
    fn stored_opt_out_survives_a_round_trip() {
        let opted_out = Settings {
            anonymous_usage: false,
            ..Settings::default()
        };
        let raw = serde_json::to_string(&opted_out).unwrap();
        assert_eq!(serde_json::from_str::<Settings>(&raw).unwrap(), opted_out);
    }

    #[test]
    fn corrupt_file_fails_closed_instead_of_opting_back_in() {
        // What a write interrupted halfway through used to leave behind.
        let truncated = "{\n  \"anonymous_usage\": fal";
        assert!(!Settings::parse(truncated).anonymous_usage);
        assert!(!Settings::parse("").anonymous_usage);
        assert!(!Settings::parse("not json").anonymous_usage);
    }

    #[test]
    fn missing_file_is_a_first_launch() {
        let dir = scratch_dir("missing");
        assert_eq!(load_from(&dir.join("settings.json")), Settings::default());
    }

    #[test]
    fn save_is_atomic_and_round_trips() {
        let dir = scratch_dir("roundtrip");
        let path = dir.join("settings.json");
        let settings = Settings {
            anonymous_usage: false,
            menu_bar_mode: true,
            ..Settings::default()
        };
        save_to(&path, &settings).unwrap();
        assert_eq!(load_from(&path), settings);
        assert!(
            !path.with_extension("json.tmp").exists(),
            "the temporary file must be renamed away"
        );
    }
}
