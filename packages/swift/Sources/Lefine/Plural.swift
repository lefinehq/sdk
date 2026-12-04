import Foundation

/// CLDR plural category for a count, from the OS's own rules: one `.stringsdict` whose forms are the category names.
/// No plural tables ship with the SDK. Like Apple, `zero` is picked for 0 in every language; a text without a `zero`
/// form falls back to `other`, which is what iOS does too.
enum PluralRules {
    static let categories = ["zero", "one", "two", "few", "many", "other"]

    private static let format: String? = {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("lefine-plural-\(ProcessInfo.processInfo.processIdentifier)")
        var n: [String: Any] = ["NSStringFormatSpecTypeKey": "NSStringPluralRuleType", "NSStringFormatValueTypeKey": "ld"]
        for c in categories { n[c] = c }
        let dict: [String: Any] = ["c": ["NSStringLocalizedFormatKey": "%#@n@", "n": n]]
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try PropertyListSerialization.data(fromPropertyList: dict, format: .binary, options: 0)
                .write(to: dir.appendingPathComponent("Localizable.stringsdict"), options: .atomic)
        } catch { return nil }
        guard let bundle = Bundle(url: dir) else { return nil }
        let f = bundle.localizedString(forKey: "c", value: "", table: nil)
        return f.isEmpty || f == "c" ? nil : f
    }()

    static func category(_ count: Int, locale: String) -> String {
        guard let format else { return count == 1 ? "one" : "other" }
        let c = String(format: format, locale: Locale(identifier: locale), count)
        return categories.contains(c) ? c : "other"
    }
}
