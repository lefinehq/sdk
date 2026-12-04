// swift-tools-version:5.9
// Lefine Strings for Swift: texts from the Lefine edge, cached on disk, with a bundled fallback. No dependencies.
import PackageDescription

let package = Package(
    name: "Lefine",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [
        .library(name: "Lefine", targets: ["Lefine"]),
    ],
    targets: [
        .target(name: "Lefine"),
        .testTarget(name: "LefineTests", dependencies: ["Lefine"], resources: [.process("Resources")]),
    ]
)
