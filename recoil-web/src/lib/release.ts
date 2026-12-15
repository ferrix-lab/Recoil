/**
 * Single source of truth for download links.
 *
 * The version comes from the desktop app's own package.json, which release.yml already
 * forces to equal the pushed tag, Cargo.toml and tauri.conf.json. Links point at that
 * exact tag (`/releases/download/vX.Y.Z/...`) rather than `/releases/latest/download/`:
 * a versioned filename under `latest` 404s the moment a newer release ships, while a
 * tag-pinned link keeps working and simply moves forward on the next site build.
 */
import app from "../../../package.json";

export const VERSION: string = app.version;

const REPO = "https://github.com/CodeMaverick-143/Recoil";

export const RELEASES_URL = `${REPO}/releases`;
export const RELEASE_URL = `${REPO}/releases/tag/v${VERSION}`;

/** Asset names as tauri-action produces them for this version. */
export const ASSETS = {
    dmg: `Recoil_${VERSION}_universal.dmg`,
    appTarGz: "Recoil_universal.app.tar.gz",
    deb: `Recoil_${VERSION}_amd64.deb`,
    rpm: `Recoil-${VERSION}-1.x86_64.rpm`,
    appImage: `Recoil_${VERSION}_amd64.AppImage`,
    sums: "SHA256SUMS.txt",
} as const;

export function assetUrl(file: string) {
    return `${REPO}/releases/download/v${VERSION}/${file}`;
}
