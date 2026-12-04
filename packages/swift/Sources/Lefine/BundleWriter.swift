import Foundation

/// Writes a verified locale file as a `.lproj` bundle, so Apple APIs read it unchanged:
/// `Text("Hello", bundle:)`, `String(localized:bundle:)`, `NSLocalizedString(_:bundle:)`.
///
/// Spike (2026-12-05, macOS Foundation): a `Bundle` caches its string tables per path for the life of the process, so
/// a file rewritten in place is never seen again. Each release therefore gets its own folder,
/// `bundles/<version>-<sha8>/<locale>.lproj/`, and the old one is removed after the new one is in place.
/// `.strings` are binary plists (no escaping); plurals go to `.stringsdict`.
enum BundleWriter {
    static func folderName(stamp: String) -> String {
        let parts = stamp.split(separator: ":")
        let version = parts.first.map(String.init) ?? "v"
        let sha = parts.count > 1 ? String(parts[1].prefix(8)) : ""
        return "\(version)-\(sha)"
    }

    static func lprojURL(cache: URL, locale: String, stamp: String) -> URL {
        cache.appendingPathComponent("bundles", isDirectory: true)
            .appendingPathComponent(folderName(stamp: stamp), isDirectory: true)
            .appendingPathComponent("\(locale).lproj", isDirectory: true)
    }

    /// Writes `texts` (with `fallback` filling keys it lacks) and returns the `.lproj` folder.
    @discardableResult
    static func write(cache: URL, locale: String, stamp: String, texts: Texts, fallback: Texts?) throws -> URL {
        let fm = FileManager.default
        let final = lprojURL(cache: cache, locale: locale, stamp: stamp)
        if fm.fileExists(atPath: final.path) { return final }
        let tmp = cache.appendingPathComponent("bundles/.tmp-\(UUID().uuidString)", isDirectory: true)
        try fm.createDirectory(at: tmp, withIntermediateDirectories: true)

        var tables = fallback?.tables ?? [:]
        for (name, entries) in texts.tables { tables[name, default: [:]].merge(entries) { _, mine in mine } }
        for (table, entries) in tables {
            var strings: [String: String] = [:]
            var plurals: [String: Any] = [:]
            flatten(entries, prefix: "", strings: &strings, plurals: &plurals)
            if !strings.isEmpty {
                try PropertyListSerialization.data(fromPropertyList: strings, format: .binary, options: 0)
                    .write(to: tmp.appendingPathComponent("\(table).strings"))
            }
            if !plurals.isEmpty {
                try PropertyListSerialization.data(fromPropertyList: plurals, format: .binary, options: 0)
                    .write(to: tmp.appendingPathComponent("\(table).stringsdict"))
            }
        }
        try fm.createDirectory(at: final.deletingLastPathComponent(), withIntermediateDirectories: true)
        try fm.moveItem(at: tmp, to: final)
        return final
    }

    /// Removes this locale's bundles from other releases.
    static func prune(cache: URL, locale: String, keep stamp: String) {
        let fm = FileManager.default
        let root = cache.appendingPathComponent("bundles", isDirectory: true)
        let keep = folderName(stamp: stamp)
        for name in (try? fm.contentsOfDirectory(atPath: root.path)) ?? [] where name != keep {
            let lproj = root.appendingPathComponent(name).appendingPathComponent("\(locale).lproj")
            try? fm.removeItem(at: lproj)
            if (try? fm.contentsOfDirectory(atPath: root.appendingPathComponent(name).path))?.isEmpty == true {
                try? fm.removeItem(at: root.appendingPathComponent(name))
            }
        }
    }

    private static func flatten(_ entries: [String: Any], prefix: String, strings: inout [String: String], plurals: inout [String: Any]) {
        for (key, value) in entries {
            let full = prefix.isEmpty ? key : "\(prefix).\(key)"
            if let s = value as? String {
                if let p = ICU.firstPlural(s) {
                    // ICU → .stringsdict: `#` becomes the count argument; `=0` maps to zero (Apple: exactly 0) when absent.
                    var rule: [String: Any] = ["NSStringFormatSpecTypeKey": "NSStringPluralRuleType", "NSStringFormatValueTypeKey": "ld"]
                    for (k, v) in p.forms where PluralRules.categories.contains(k) { rule[k] = v.replacingOccurrences(of: "#", with: "%ld") }
                    for (exact, name) in [("=0", "zero")] where rule[name] == nil { // =1 is not "one" (ru: 21 is one)
                        if let v = p.forms[exact] { rule[name] = v.replacingOccurrences(of: "#", with: "%ld") }
                    }
                    plurals[full] = ["NSStringLocalizedFormatKey": p.prefix + "%#@count@" + p.suffix, "count": rule]
                } else {
                    strings[full] = s
                }
            } else if let dict = value as? [String: Any] {
                flatten(dict, prefix: full, strings: &strings, plurals: &plurals)
            }
        }
    }
}
