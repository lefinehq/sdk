#!/usr/bin/env bash
# Installs Lefine the way an app does: a fresh Swift package that depends on this repo by git URL (the committed tree at
# a revision, never the working copy) and builds `import Lefine`. Fails when the repo root has no usable Package.swift.
#
#   packages/swift/scripts/check-spm-install.sh            # HEAD of this checkout
#   packages/swift/scripts/check-spm-install.sh <rev>      # another commit
set -euo pipefail

root="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
rev="$(git -C "$root" rev-parse "${1:-HEAD}")"
work="$(mktemp -d "${TMPDIR:-/tmp}/lefine-spm-install.XXXXXX")"
trap 'rm -rf "$work"' EXIT

# A bare repo named like the real one (github.com/lefinehq/sdk), so SPM's package identity is `sdk`. A linked worktree
# cannot be cloned by SPM directly.
git init --quiet --bare "$work/sdk.git"
git -C "$root" push --quiet "$work/sdk.git" "$rev:refs/heads/check"

mkdir -p "$work/app/Sources/App"
cat > "$work/app/Package.swift" <<EOF
// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "App",
    platforms: [.iOS(.v17), .macOS(.v14)],
    dependencies: [.package(url: "file://$work/sdk.git", revision: "$rev")],
    targets: [.executableTarget(name: "App", dependencies: [.product(name: "Lefine", package: "sdk")])]
)
EOF
cat > "$work/app/Sources/App/main.swift" <<'EOF'
import Lefine

let config = LefineConfig(workspaceId: "ws_example", appId: "app_example")
print("Lefine \(lefineSDKVersion) for \(config.appId)")
EOF

cd "$work/app"
swift build --disable-sandbox --cache-path "$work/cache" --scratch-path "$work/build"
"$work/build/debug/App"
echo "ok: an app installs Lefine from $root at ${rev:0:12}"
