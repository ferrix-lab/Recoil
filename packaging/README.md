# Packaging

Ready-to-submit package definitions. Neither has been published yet — both need a real checksum
from a release and a submission step that has to happen from a maintainer's account.

| File | Target | Blocked on |
| --- | --- | --- |
| `recoil.rb` | Homebrew cask | Real dmg sha256; homebrew-cask notability criteria |
| `PKGBUILD` | AUR (`recoil-bin`) | Real deb sha256; an AUR account and SSH key |

Both carry the same caveat in their own words: macOS builds are unsigned, so cask users need
`--no-quarantine`. Do not paper over that in a submission — a package that silently works around
Gatekeeper for people is worse than one that explains why it has to.

Update `version` and the checksums on every release, or the package installs a stale build.
