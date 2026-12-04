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
}

/// The edge's spelling of a locale: trimmed, lowercase, dashes. `pt_BR`, `pt-BR` and ` PT-br` are one language.
func cdnLocale(_ locale: String) -> String {
    locale.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "_", with: "-").lowercased()
}

/// `pt-br` → [`pt-br`, `pt`]: the locale, then its language.
func localeChain(_ locale: String) -> [String] {
    let l = cdnLocale(locale)
    guard let dash = l.firstIndex(of: "-") else { return [l] }
    return [l, String(l[..<dash])]
}

let appIdPattern = try! NSRegularExpression(pattern: "^app_[a-z0-9]{3,64}$")
let versionPattern = try! NSRegularExpression(pattern: "^[a-z0-9]{6,12}-[a-z0-9]{4,12}$")
let localePattern = try! NSRegularExpression(pattern: "^[a-z]{2,3}(-[a-z0-9]{2,8})*$")

func matches(_ re: NSRegularExpression, _ s: String) -> Bool {
    re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
}
