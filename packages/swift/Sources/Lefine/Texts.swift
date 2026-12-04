import Foundation

/// One locale's file as served: `{ table: { key: value } }`. A table is a String Catalog table (`Localizable`, ...);
/// a value is a text: Apple placeholders (`%@`, `%lld`, `%1$@`) as written, plurals as ICU `{count, plural, ...}`.
struct Texts {
    let tree: [String: Any]

    init?(json data: Data) {
        guard let obj = try? JSONSerialization.jsonObject(with: data), let tree = obj as? [String: Any] else { return nil }
        self.tree = tree
    }

    /// The raw value of (table, key): the literal key first (catalog keys are sentences with dots), then a dot path
    /// inside the table (nested Lefine namespaces).
    func text(_ key: String, table: String) -> String? { value(key, table: table) as? String }

    private func value(_ key: String, table: String) -> Any? {
        guard let t = tree[table] as? [String: Any] else { return nil }
        if let v = t[key] { return v }
        var node: Any = t
        for part in key.split(separator: ".", omittingEmptySubsequences: false) {
            guard let dict = node as? [String: Any], let next = dict[String(part)] else { return nil }
            node = next
        }
        return node
    }

    /// Every (key, value) of every table, for writing a `.lproj` bundle.
    var tables: [String: [String: Any]] { tree.compactMapValues { $0 as? [String: Any] } }

    /// Leaf count, the way the manifest's `keyCount` counts (the JS loader's countKeys).
    var keyCount: Int { Texts.count(tree) }

    private static func count(_ value: Any) -> Int {
        guard let dict = value as? [String: Any] else { return 0 }
        return dict.values.reduce(0) { n, v in n + ((v is [String: Any]) ? count(v) : 1) }
    }
}

/// `{name}` → the value. Unknown placeholders stay as written.
func interpolate(_ text: String, _ args: [String: String]) -> String {
    guard !args.isEmpty else { return text }
    var out = text
    for (k, v) in args { out = out.replacingOccurrences(of: "{\(k)}", with: v) }
    return out
}
