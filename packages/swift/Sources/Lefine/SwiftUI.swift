#if canImport(SwiftUI)
import SwiftUI

public extension Text {
    /// A text from Lefine by (table, key). Renders again when a new release lands or the store's locale changes,
    /// because it reads the `@Observable` store. Before `Lefine.configure`, `Bundle.main`'s text, else the key.
    @MainActor
    init(lefine key: String, table: String = "Localizable", _ args: CVarArg...) {
        if let store = Lefine.store {
            self.init(verbatim: store.resolve(key, table: table, locale: store.locale, count: nil, args: args))
        } else {
            let s = Bundle.main.localizedString(forKey: key, value: key, table: table)
            self.init(verbatim: args.isEmpty ? s : String(format: s, arguments: args))
        }
    }

    /// A plural text from Lefine for `count`.
    @MainActor
    init(lefine key: String, table: String = "Localizable", count: Int) {
        self.init(verbatim: Lefine.store?.string(key, table: table, count: count) ?? String(format: key, count))
    }
}
#endif
