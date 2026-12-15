# Releasing Recoil

## How a release happens

Pushing a tag matching `v*` triggers [`.github/workflows/release.yml`](../.github/workflows/release.yml),
which builds macOS (universal) and Linux (deb / rpm / AppImage) artifacts and opens a **draft**
release. Keep `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json` and the tag in
lockstep — they have drifted before.

## macOS: Recoil ships unsigned

**This is a decision, not an oversight.** Recoil is not enrolled in the Apple Developer Program and
there are no plans to enrol, so macOS builds are unsigned and un-notarized and will stay that way.

### What that means in practice

Gatekeeper blocks the app on first launch — usually with *"Recoil is damaged and can't be opened"*,
which is macOS's message for a quarantined app it cannot verify, not a sign of a corrupt download.
Users get past it one of two ways, both documented in the README and on the download page:

- **System Settings → Privacy & Security → Open Anyway.** The Control-click → Open shortcut was
  removed in macOS 15, so this is the supported route on current systems.
- **`xattr -dr com.apple.quarantine /Applications/Recoil.app`** — removes only the quarantine flag.
  Prefer this over `xattr -cr`, which strips every extended attribute on the bundle.

Always ship the *reason* alongside the instruction. A user who learns to run a command that silences
a security warning, without being told what the warning means, has been taught something genuinely
dangerous — and they will apply it to the next download too.

### Consequences to keep in mind when planning

- **Some share of downloads never become installs.** That is the cost of the decision, and no
  wording on the download page fully removes it.
- **TCC permission grants do not survive updates.** Anything needing Full Disk Access is impractical
  while the project is unsigned, because the grant is bound to the signature. This constrains
  Disk Recon's scope — see `ROADMAP.md` §9.
- **Checksums carry the integrity story alone.** With no signature, published SHA256 sums are the
  only way a careful user can verify what they downloaded. Worth adding to the release workflow.
- **The Tauri updater is unaffected.** It verifies against its own embedded key, which has nothing to
  do with Apple signing, and it does not re-apply quarantine — so the bypass is a one-time cost.

### If the decision is ever revisited

The CI plumbing is already in place: [`release.yml`](../.github/workflows/release.yml) passes
`APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`,
`APPLE_PASSWORD` and `APPLE_TEAM_ID` from repository secrets. All six are empty, and `tauri-action`
skips signing when they are, so builds are unaffected by their presence.

Turning signing on would mean: enrol in the Apple Developer Program, create a **Developer ID
Application** certificate (not Mac App Store), export it as a `.p12`, base64 it
(`base64 -i certificate.p12 | pbcopy`) into `APPLE_CERTIFICATE`, create an app-specific password at
appleid.apple.com for `APPLE_PASSWORD`, and set the remaining secrets. Tauri enables the hardened
runtime automatically once signing is on, and Recoil needs no entitlements — reading the process
table and sending signals require none.

Verify a signed build with:

```bash
codesign -dv --verbose=4 /Applications/Recoil.app     # expect "Developer ID Application"
spctl -a -vvv -t install /Applications/Recoil.app     # expect "accepted / source=Notarized Developer ID"
xcrun stapler validate /Applications/Recoil.app       # expect "The validate action worked!"
```

## Checksums

A `checksums` job runs after the build matrix, downloads every asset attached to the draft release,
and uploads a single `SHA256SUMS.txt` covering all of them. It replaces any previous sums file on a
re-run rather than checksumming it. If the release has no assets, or the release id did not come
through from the build job, the job fails loudly instead of publishing an empty or partial file.

Users verify with `shasum -a 256 -c SHA256SUMS.txt --ignore-missing` (macOS) or `sha256sum -c ...`
(Linux). Because macOS builds are unsigned, this is the strongest integrity check the project
offers — it establishes that a download matches what CI produced, not who produced it. Do not
describe it as a signature.

## Release notes

The workflow currently ships a fixed string for every release. Generate real notes from the commit
range instead — boilerplate notes on a security-relevant tool actively cost trust.
