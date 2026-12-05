import Foundation

/// The edge's `manifest.json` (schema 2). Only the fields the SDK reads.
struct Manifest: Codable, Equatable {
    struct Language: Codable, Equatable {
        var code: String
        var isSource: Bool?
    }

    struct File: Codable, Equatable {
        var version: String?
        var sha256: String?
        var keyCount: Int?
    }

    var sourceLanguage: String?
    var languages: [Language]
    var files: [String: File]?
    var revision: Int?
    var version: String?
    /// What the app may report (`{ enabled, missingKeys, perf, contentReads }`); absent means all on.
    var analytics: AnalyticsPolicy?
}

/// The edge's spelling of a locale: trimmed, lowercase, dashes. `pt_BR`, `pt-BR` and ` PT-br` are one language.
func cdnLocale(_ locale: String) -> String {
    locale.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "_", with: "-").lowercased()
}

/// The script a language is written in when none is named. Only languages written in more than one script.
private let defaultScript: [String: String] = [
    "zh": "hans", "sr": "cyrl", "uz": "latn", "az": "latn", "bs": "latn", "pa": "guru", "mn": "cyrl",
    "kk": "cyrl", "ha": "latn", "ks": "arab", "sd": "arab", "ms": "latn", "ff": "latn", "shi": "tfng", "vai": "vaii",
]
/// Regions whose Chinese is Traditional.
private let hantRegions: Set<String> = ["tw", "hk", "mo"]

/// The lookup order for a locale, script-aware: exact, then language+script, then language — but only when the bare
/// language is written in the same script. `zh-hant-tw` → [`zh-hant-tw`, `zh-hant`] (never `zh`, which is Simplified);
/// `zh-tw` → [`zh-tw`, `zh-hant`]; `pt-br` → [`pt-br`, `pt`]; `sr-latn` → [`sr-latn`]. The source language is added by
/// the caller.
func localeChain(_ locale: String) -> [String] {
    let parts = cdnLocale(locale).split(separator: "-").map(String.init)
    guard let language = parts.first else { return [] }
    let named = parts.dropFirst().first { $0.count == 4 }
    let region = parts.dropFirst().first { $0.count == 2 || ($0.count == 3 && $0.allSatisfy(\.isNumber)) }
    let script = named ?? (language == "zh" && region.map(hantRegions.contains) == true ? "hant" : nil)

    var chain = [parts.joined(separator: "-")]
    func add(_ l: String) { if !chain.contains(l) { chain.append(l) } }
    if let script { add("\(language)-\(script)") }
    if script == nil || defaultScript[language] == nil || script == defaultScript[language] { add(language) }
    return chain
}

let workspaceIdPattern = try! NSRegularExpression(pattern: "^ws_[a-z0-9]{3,64}$")
let appIdPattern = try! NSRegularExpression(pattern: "^app_[a-z0-9]{3,64}$")
let versionPattern = try! NSRegularExpression(pattern: "^[a-z0-9]{6,12}-[a-z0-9]{4,12}$")
let localePattern = try! NSRegularExpression(pattern: "^[a-z]{2,3}(-[a-z0-9]{2,8})*$")

func matches(_ re: NSRegularExpression, _ s: String) -> Bool {
    re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
}
