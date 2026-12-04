import Foundation

/// One locale's file as served: `{ namespace: { key: text } }`, any depth. Keys are read as dot paths (`blog.readMore`).
struct Texts {
    let tree: [String: Any]

    init?(json data: Data) {
        guard let obj = try? JSONSerialization.jsonObject(with: data), let tree = obj as? [String: Any] else { return nil }
        self.tree = tree
    }

    /// The text at `key`: the literal key first (a flat file), then the dot path.
    func text(_ key: String) -> String? {
        if let s = tree[key] as? String { return s }
        var node: Any = tree
        for part in key.split(separator: ".", omittingEmptySubsequences: false) {
            guard let dict = node as? [String: Any], let next = dict[String(part)] else { return nil }
            node = next
        }
        return node as? String
    }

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
