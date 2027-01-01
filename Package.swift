// swift-tools-version:5.9
// Lefine Strings for Swift: texts from the Lefine edge, cached on disk, with a bundled fallback. No dependencies.
//
// This manifest sits at the repo root because Swift Package Manager only reads a Package.swift there:
//   .package(url: "https://github.com/lefinehq/sdk", from: "0.1.0")
// The code lives in packages/swift (README there). The JS workspace (package.json) ignores this file, and SPM ignores
// everything outside the paths below. Check an install with packages/swift/scripts/check-spm-install.sh.
import PackageDescription

let package = Package(
    name: "Lefine",
    defaultLocalization: "en",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "Lefine", targets: ["Lefine"]),
    ],
    targets: [
        // PrivacyInfo.xcprivacy: Apple reads it from the framework's resource bundle (privacy manifest for the analytics, see README).
        .target(name: "Lefine", path: "packages/swift/Sources/Lefine", resources: [.process("PrivacyInfo.xcprivacy")]),
        .testTarget(name: "LefineTests", dependencies: ["Lefine"], path: "packages/swift/Tests/LefineTests",
                    resources: [.process("Localized"), .copy("Fixtures")]),
    ]
)
