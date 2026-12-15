# Homebrew cask for Recoil.
#
# NOT YET SUBMITTED. To publish:
#   1. Replace the sha256 below with the real value from the release's SHA256SUMS.txt.
#   2. Check homebrew-cask's acceptance criteria — casks must meet notability thresholds
#      (stars/forks/watchers) before they are accepted into the main tap.
#   3. brew audit --new --cask recoil && brew install --cask ./recoil.rb  (test locally first)
#   4. Open a PR against homebrew/homebrew-cask.
#
# Recoil is not signed with an Apple Developer certificate, so users install it with:
#   brew install --cask --no-quarantine recoil
# Without --no-quarantine, Homebrew applies the quarantine flag and macOS blocks the app
# exactly as a manual download would. Say so in the PR description; do not hide it.
cask "recoil" do
  version "1.4.3"
  sha256 "REPLACE_WITH_SHA256_OF_THE_DMG"

  url "https://github.com/CodeMaverick-143/Recoil/releases/download/v#{version}/Recoil_#{version}_universal.dmg",
      verified: "github.com/CodeMaverick-143/Recoil/"
  name "Recoil"
  desc "Find and stop the process holding a network port"
  homepage "https://github.com/CodeMaverick-143/Recoil"

  livecheck do
    url :url
    strategy :github_latest
  end

  depends_on macos: ">= :big_sur"

  app "Recoil.app"

  zap trash: [
    "~/Library/Application Support/com.arpitsarang.recoil",
    "~/Library/Saved Application State/com.arpitsarang.recoil.savedState",
  ]

  caveats <<~EOS
    Recoil is not signed with an Apple Developer certificate. If macOS refuses to open it,
    install with --no-quarantine, or remove the quarantine flag:

      xattr -dr com.apple.quarantine /Applications/Recoil.app
  EOS
end
