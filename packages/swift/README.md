# Lefine for Swift

Texts from the Lefine edge for iOS and macOS apps **and their extensions** (keyboard, share, action).
No dependencies, no swizzling. iOS 17+ / macOS 14+.

- **Cached first.** Lookups are synchronous and never touch the network.
- **Only the app fetches.** It writes a verified copy into an App Group; extensions read it, even with Full Access off.
- **A miss falls back to `Bundle.main`**, your app's own compiled `Localizable.xcstrings`.
- **Plurals by CLDR** (ICU from the edge, `.stringsdict` from the bundle), Apple placeholders as written.

## Setup (5 lines)

```swift
import Lefine

// 1. At launch (app and every extension), same App Group in all targets:
Lefine.configure(LefineConfig(appId: "app_...", appGroup: "group.com.example"))
// 2. In the app only, on launch and on foreground (an extension's call is a no-op):
Task { await Lefine.store?.refresh() }
// 3. In views:
Text(lefine: "Hello")
```

## API

| Call | What it does |
|---|---|
| `Text(lefine: "Hello", table: "Localizable")` | SwiftUI text. Re-renders when a new release lands or `locale` changes. |
| `Text(lefine: "%lld files", count: n)` | Plural text. `n` is also the first format argument. |
| `store.string("Welcome, %@", "Ali")` | Same lookup for non-UI code. Apple placeholders (`%@`, `%lld`, `%1$@`). |
| `store.string("%lld files", count: n)` | Plural, CLDR category for the locale, `=0` first, then `other`. |
| `store.locale = "tr"` | In-app language picker. Default: the user's first preferred language. |
| `store.bundle()` / `Lefine.bundle` | A `.lproj` bundle with the edge's texts, for Apple APIs: `Text("Hello", bundle: Lefine.bundle)`, `String(localized:bundle:)`. |
| `store.refresh(force:)` | Manifest with ETag → 304, or download the active locale, verify sha256 + key count, swap. Throttle 15 min; `force` ignores it. |
| `store.updates()` | `AsyncStream` of `.updated` / `.unpublished`, for non-UI code. |
| `store.reload()` | An extension calls it on each appearance to pick up a release the app fetched meanwhile. |

Lookup order: the edge's copy for `pt-br`, then `pt` (script-aware: `zh-Hant` never falls to `zh`), then the source
language, then `Bundle.main` for the same chain, then the key itself.

## What the edge serves

`GET https://cdn.lefine.ai/{appId}/manifest.json?sdk=swift/0.1.0&env=ios&rev=3` with `If-None-Match`, then
`GET https://cdn.lefine.ai/{appId}/v/{version}/{locale}/translations.json` (immutable). The file is
`{ "<table>": { "<key>": "<text>" } }`; the table is the String Catalog table, the key is the catalog key, a plural is
an ICU message: `{count, plural, one {%lld file} other {%lld files}}`. `.xcstrings` import/export lives in the Lefine
CLI/API, not here.

The `sdk`, `env` and `rev` values are what the edge's request stats count. The `sdk` field works after the edge
deploy with request stats; `env=ios|macos` also needs the edge to accept those values (today: `browser|server|edge|rn`).

## Wordigo integration (steps for the Wordigo owner)

Targets: Wordigo (macOS), WordigoPhone (iOS), WordigoKeyboard + WordigoAction (extensions), WordigoCore (framework).

1. **Add the package** as a local package in `project.yml` and link `Lefine` to WordigoCore (or to each target).
   Remote SwiftPM needs a `Package.swift` at the repo root or a mirror repo; not decided, not published.
2. **Strings stay Apple-native** (research decision 8). Add `Localizable.xcstrings` to WordigoCore; keep literals as
   `Text("...")` so Xcode extracts them; dynamic strings become `String(localized:)`. Push the catalog with the Lefine
   CLI. Do not hide keys behind a custom `t()`.
3. **Point Apple's lookups at Lefine** where a text should update from the CDN: `Text("Hello", bundle: Lefine.bundle)`
   (or `Text(lefine: "Hello")`). Plain `Text("Hello")` keeps the shipped text.
4. **App Group:** the targets already share `group.app.getwordigo`. Pass it as `appGroup` in all four targets.
   Configure in each `@main` / extension entry point; call `refresh()` in the two apps on launch and on
   `scenePhase == .active`. The keyboard calls `Lefine.store?.reload()` in `viewWillAppear`.
5. **Memory:** the keyboard loads one locale file (~7 KB per 200 keys). Measure on device under the 70 MB limit.

`Resources/LanguagePacks` are keyboard data, not UI text; a later candidate for CDN delivery.

## Device spike (Ali, ~30 min — needs a phone, not done)

What is proven on macOS Foundation (2026-12-05): a `Bundle` from a container folder loads `.strings`/`.stringsdict`;
a file rewritten in place is never re-read (hence a folder per release); the OS gives CLDR plural categories.
Not proven: the same inside an iOS keyboard extension.

1. Build WordigoPhone + WordigoKeyboard with the package and `appGroup: "group.app.getwordigo"`; one view in the
   keyboard shows `Text("Hello", bundle: Lefine.bundle)` and `Text(lefine: "Hello")`.
2. Publish "Hello" in Lefine as "Merhaba v1". Open the app once (it fetches), then open the keyboard in Notes with
   **Full Access off**. Expect: "Merhaba v1".
3. Publish "Merhaba v2". Open the app, then the keyboard again **without killing it**. Expect: v2 after `reload()`.
4. Turn on Airplane mode, kill both, open the keyboard. Expect: v2 from the cache.
5. Xcode memory gauge on the keyboard: note the number. Report any step that fails.

## Tests

```sh
swift test                                                  # 20 unit tests, a fake edge
LEFINE_LIVE_APP=app_... swift test --filter LiveEdge        # against cdn.lefine.ai
```
