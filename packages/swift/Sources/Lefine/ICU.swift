import Foundation

/// ICU plural messages as the edge serves them: `{count, plural, =0 {none} one {# item} other {%lld items}}`.
/// Only `plural` is resolved (the contract); any other text, Apple placeholders included, is left as written.
enum ICU {
    /// Replaces each top-level `{var, plural, ...}` with its branch for `count`: an exact `=N` first, then the CLDR
    /// category, then `other`. `#` in the branch becomes the count. Text that does not parse is returned unchanged.
    static func resolvePlurals(_ message: String, count: Int, locale: String) -> String {
        let chars = Array(message)
        var out = ""
        var i = 0
        while i < chars.count {
            if chars[i] == "{", let end = matchingBrace(chars, from: i),
               let branch = pluralBranch(String(chars[(i + 1)..<end]), count: count, locale: locale) {
                out += branch
                i = end + 1
            } else {
                out.append(chars[i])
                i += 1
            }
        }
        return out
    }

    /// True when the text has a `{x, plural, ...}` block.
    static func hasPlural(_ message: String) -> Bool {
        message.range(of: #"\{\s*\w+\s*,\s*plural\s*,"#, options: .regularExpression) != nil
    }

    private static func matchingBrace(_ chars: [Character], from start: Int) -> Int? {
        var depth = 0
        for j in start..<chars.count {
            if chars[j] == "{" { depth += 1 }
            if chars[j] == "}" { depth -= 1; if depth == 0 { return j } }
        }
        return nil
    }

    /// `count, plural, one {...} other {...}` → the selectors and their branches, or nil when not a plural block.
    static func pluralForms(_ body: String) -> (offset: Int, forms: [String: String])? {
        let head = body.split(separator: ",", maxSplits: 2, omittingEmptySubsequences: false)
        guard head.count == 3, head[1].trimmingCharacters(in: .whitespaces) == "plural" else { return nil }
        let rest = Array(head[2])
        var offset = 0
        var forms: [String: String] = [:]
        var i = 0
        while i < rest.count {
            while i < rest.count, rest[i].isWhitespace { i += 1 }
            var selector = ""
            while i < rest.count, !rest[i].isWhitespace, rest[i] != "{" { selector.append(rest[i]); i += 1 }
            if selector.hasPrefix("offset:") { offset = Int(selector.dropFirst(7)) ?? 0; continue }
            while i < rest.count, rest[i].isWhitespace { i += 1 }
            guard i < rest.count, rest[i] == "{", let end = matchingBrace(rest, from: i) else { break }
            if !selector.isEmpty { forms[selector] = String(rest[(i + 1)..<end]) }
            i = end + 1
        }
        return forms["other"] == nil ? nil : (offset, forms)
    }

    /// The first top-level plural block: text before it, its forms, text after it.
    static func firstPlural(_ message: String) -> (prefix: String, forms: [String: String], suffix: String)? {
        let chars = Array(message)
        for i in chars.indices where chars[i] == "{" {
            guard let end = matchingBrace(chars, from: i) else { return nil }
            if let p = pluralForms(String(chars[(i + 1)..<end])) {
                return (String(chars[..<i]), p.forms, String(chars[(end + 1)...]))
            }
        }
        return nil
    }

    private static func pluralBranch(_ body: String, count: Int, locale: String) -> String? {
        guard let (offset, forms) = pluralForms(body) else { return nil }
        let shown = count - offset
        guard let chosen = forms["=\(count)"] ?? forms[PluralRules.category(shown, locale: locale)] ?? forms["other"] else { return nil }
        let f = NumberFormatter()
        f.locale = Locale(identifier: locale)
        f.numberStyle = .decimal
        let number = f.string(from: NSNumber(value: shown)) ?? String(shown)
        // Nested plurals in the branch use the same count; then `#`.
        return resolvePlurals(chosen, count: count, locale: locale).replacingOccurrences(of: "#", with: number)
    }
}
