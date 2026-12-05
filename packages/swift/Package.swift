// swift-tools-version:5.9
// Lefine Strings for Swift: texts from the Lefine edge, cached on disk, with a bundled fallback. No dependencies.
import PackageDescription

let package = Package(
    name: "Lefine",
    defaultLocalization: "en",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "Lefine", targets: ["Lefine"]),
    ],
    targets: [
        .target(name: "Lefine"),
        .testTarget(name: "LefineTests", dependencies: ["Lefine"], resources: [.process("Localized"), .copy("Fixtures")]),
    ]
)
