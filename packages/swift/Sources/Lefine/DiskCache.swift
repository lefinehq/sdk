import Foundation

/// The last verified copies, on disk. In an App Group container when one is given, so an app and its keyboard or
/// share extension read the same files (an extension cannot read the app's Caches folder).
struct DiskCache {
    let directory: URL

    struct SavedManifest: Codable {
        var manifest: Manifest?
        var etag: String?
        var unpublished: Bool?
    }

    struct SavedStamp: Codable {
        var stamp: String
    }

    /// `<group container>/Library/Caches/Lefine/<appId>`, else `<Caches>/Lefine/<appId>`.
    static func directory(appId: String, appGroup: String?) -> URL {
        let fm = FileManager.default
        let base: URL
        if let group = appGroup, let container = fm.containerURL(forSecurityApplicationGroupIdentifier: group) {
            base = container.appendingPathComponent("Library/Caches", isDirectory: true)
        } else {
            base = fm.urls(for: .cachesDirectory, in: .userDomainMask).first ?? fm.temporaryDirectory
        }
        return base.appendingPathComponent("Lefine", isDirectory: true).appendingPathComponent(appId, isDirectory: true)
    }

    private func url(_ name: String) -> URL { directory.appendingPathComponent(name) }

    func readManifest() -> SavedManifest? {
        guard let data = try? Data(contentsOf: url("manifest.json")) else { return nil }
        return try? JSONDecoder().decode(SavedManifest.self, from: data)
    }

    func writeManifest(_ saved: SavedManifest) {
        guard let data = try? JSONEncoder().encode(saved) else { return }
        write(data, "manifest.json")
    }

    /// The file bytes as served, and the `version:sha256` they were verified against.
    func readLocale(_ locale: String) -> (data: Data, stamp: String)? {
        guard let data = try? Data(contentsOf: url("\(locale).json")),
              let meta = try? Data(contentsOf: url("\(locale).stamp.json")),
              let stamp = try? JSONDecoder().decode(SavedStamp.self, from: meta) else { return nil }
        return (data, stamp.stamp)
    }

    func writeLocale(_ locale: String, data: Data, stamp: String) {
        guard let meta = try? JSONEncoder().encode(SavedStamp(stamp: stamp)) else { return }
        // Bytes first, stamp last: a reader that sees the new stamp sees the new bytes.
        write(data, "\(locale).json")
        write(meta, "\(locale).stamp.json")
    }

    func removeLocales() {
        let fm = FileManager.default
        guard let names = try? fm.contentsOfDirectory(atPath: directory.path) else { return }
        for name in names where name != "manifest.json" { try? fm.removeItem(at: url(name)) }
    }

    private func write(_ data: Data, _ name: String) {
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        // Atomic: a keyboard reading at the same moment never sees half a file.
        try? data.write(to: url(name), options: .atomic)
    }
}
