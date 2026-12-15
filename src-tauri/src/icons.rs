//! Real file icons for processes, as Finder and Activity Monitor show them.
//!
//! macOS renders each icon through NSWorkspace into a small PNG once, then serves it from
//! a cache: an app's icon never changes while it runs. Elsewhere there is no native icon
//! source, and the frontend draws its own glyphs.

use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;

/// Rendered edge in pixels: crisp at 48pt on a Retina display, ~10–25 KB per icon.
#[cfg(target_os = "macos")]
const ICON_PX: isize = 128;

/// The most icons one request may ask for, so a runaway caller cannot pin a thread.
const MAX_PER_REQUEST: usize = 96;

#[derive(Default)]
pub struct IconCache(Mutex<HashMap<String, Option<String>>>);

#[derive(Serialize)]
pub struct IconEntry {
    pub key: String,
    /// `data:image/png;base64,…`, or `None` when no icon could be produced.
    pub url: Option<String>,
}

impl IconCache {
    pub fn resolve(&self, keys: Vec<String>) -> Vec<IconEntry> {
        let mut out = Vec::with_capacity(keys.len().min(MAX_PER_REQUEST));
        for key in keys.into_iter().take(MAX_PER_REQUEST) {
            // Keys are file paths the backend handed out. Anything else is not looked up.
            if !key.starts_with('/') || key.contains('\0') {
                out.push(IconEntry { key, url: None });
                continue;
            }
            let cached = self
                .0
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(&key)
                .cloned();
            let url = match cached {
                Some(url) => url,
                None => {
                    // Rendered outside the lock: a slow icon must not stall other lookups.
                    let url = render(&key);
                    self.0
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .insert(key.clone(), url.clone());
                    url
                }
            };
            out.push(IconEntry { key, url });
        }
        out
    }
}

#[cfg(target_os = "macos")]
fn render(path: &str) -> Option<String> {
    use base64::Engine;
    use objc2::rc::autoreleasepool;
    use objc2::AllocAnyThread;
    use objc2_app_kit::{
        NSBitmapImageFileType, NSBitmapImageRep, NSCompositingOperation, NSDeviceRGBColorSpace,
        NSGraphicsContext, NSImageInterpolation, NSWorkspace,
    };
    use objc2_foundation::{NSDictionary, NSPoint, NSRect, NSSize, NSString};

    // Resolve symlinks first: Homebrew's `bin/` is all links, and Finder draws a link's
    // icon with an alias arrow on it.
    let real = std::fs::canonicalize(path).ok()?;
    let real = real.to_string_lossy();

    autoreleasepool(|_| {
        let image = NSWorkspace::sharedWorkspace().iconForFile(&NSString::from_str(&real));

        // SAFETY: a null `planes` pointer asks AppKit to allocate the pixel buffer itself;
        // the remaining arguments describe a standard 8-bit RGBA bitmap.
        let rep = unsafe {
            NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel(
                NSBitmapImageRep::alloc(),
                std::ptr::null_mut(),
                ICON_PX,
                ICON_PX,
                8,
                4,
                true,
                false,
                NSDeviceRGBColorSpace,
                0,
                0,
            )
        }?;

        let context = NSGraphicsContext::graphicsContextWithBitmapImageRep(&rep)?;
        // Graphics contexts are per-thread state; save and restore whatever was current.
        NSGraphicsContext::saveGraphicsState_class();
        NSGraphicsContext::setCurrentContext(Some(&context));
        context.setImageInterpolation(NSImageInterpolation::High);
        let edge = ICON_PX as f64;
        image.drawInRect_fromRect_operation_fraction(
            NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(edge, edge)),
            NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(0.0, 0.0)),
            NSCompositingOperation::SourceOver,
            1.0,
        );
        context.flushGraphics();
        NSGraphicsContext::restoreGraphicsState_class();

        // SAFETY: an empty properties dictionary is valid for every file type.
        let png = unsafe {
            rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
        }?;
        let encoded = base64::engine::general_purpose::STANDARD.encode(png.to_vec());
        Some(format!("data:image/png;base64,{}", encoded))
    })
}

#[cfg(not(target_os = "macos"))]
fn render(_path: &str) -> Option<String> {
    None
}

/// Whether an app bundle runs without a Dock icon (`LSUIElement` / `LSBackgroundOnly`):
/// menu bar extras, agents and login items.
#[cfg(target_os = "macos")]
pub fn is_background_bundle(bundle: &str) -> bool {
    use objc2::rc::autoreleasepool;
    use objc2_foundation::{NSBundle, NSNumber, NSString};

    autoreleasepool(|_| {
        let Some(info) = NSBundle::bundleWithPath(&NSString::from_str(bundle)) else {
            return false;
        };
        ["LSUIElement", "LSBackgroundOnly"].iter().any(|key| {
            let Some(value) = info.objectForInfoDictionaryKey(&NSString::from_str(key)) else {
                return false;
            };
            // Info.plists in the wild use both a boolean and the string "1".
            if let Ok(number) = value.clone().downcast::<NSNumber>() {
                return number.as_bool();
            }
            if let Ok(text) = value.downcast::<NSString>() {
                let text = text.to_string();
                return matches!(text.trim(), "1" | "true" | "YES" | "yes");
            }
            false
        })
    })
}

#[cfg(not(target_os = "macos"))]
pub fn is_background_bundle(_bundle: &str) -> bool {
    false
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn renders_a_png_for_a_system_app() {
        let cache = IconCache::default();
        let out = cache.resolve(vec!["/System/Applications/Calculator.app".into()]);
        let url = out[0].url.as_deref().expect("Calculator has an icon");
        assert!(url.starts_with("data:image/png;base64,"));
        assert!(url.len() > 1000);
    }

    #[test]
    fn rejects_relative_and_missing_paths() {
        let cache = IconCache::default();
        let out = cache.resolve(vec!["relative/path".into(), "/no/such/file".into()]);
        assert!(out.iter().all(|e| e.url.is_none()));
    }

    #[test]
    fn reads_background_flags() {
        assert!(!is_background_bundle("/System/Applications/Calculator.app"));
    }
}
