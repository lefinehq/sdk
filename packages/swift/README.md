# Lefine for Swift

Texts from the Lefine edge for iOS and macOS apps **and their extensions** (keyboard, share, action).
No dependencies, no swizzling. iOS 17+ / macOS 14+.

- **Cached first.** Lookups are synchronous and never touch the network.
- **Only the app fetches.** It writes a verified copy into an App Group; extensions read it, even with Full Access off.
- **A miss falls back to `Bundle.main`**, your app's own compiled `Localizable.xcstrings`.
- **Plurals by CLDR** (ICU from the edge, `.stringsdict` from the bundle), Apple placeholders as written.

## Install

Swift Package Manager, from the repo root (the manifest is `Package.swift` there):

```swift
.package(url: "https://github.com/lefinehq/sdk", from: "0.1.0")   // product "Lefine"
```

In Xcode: File > Add Package Dependencies, `https://github.com/lefinehq/sdk`. Until the first Swift release is tagged
(a plain `0.1.0` tag; the JS packages use `name@version` tags, which SPM ignores), use `branch: "main"`.

## Setup (5 lines)

```swift
import Lefine

// 1. At launch (app and every extension), same App Group in all targets:
Lefine.configure(LefineConfig(workspaceId: "ws_...", appId: "app_...", appGroup: "group.com.example"))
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

`GET https://cdn.lefine.ai/{workspaceId}/{appId}/manifest.json?sdk=swift/0.1.0&env=ios&rev=3` with `If-None-Match`, then
`GET https://cdn.lefine.ai/{workspaceId}/{appId}/v/{version}/{locale}/translations.json` (immutable). The file is
`{ "<table>": { "<key>": "<text>" } }`; the table is the String Catalog table, the key is the catalog key, a plural is
an ICU message: `{count, plural, one {%lld file} other {%lld files}}`. `.xcstrings` import/export lives in the Lefine
CLI/API, not here.

Only the manifest carries `sdk`, `env` and `rev`: they are what the edge's request stats count. `env` is `ios`, or
`macos` on a Mac (Mac Catalyst included).

## Privacy: anonymous analytics

The SDK counts **which keys had no text in which language** (Text shown from the source language or as the raw key), load times, and
which language was served instead of the one asked for, and sends them in a batch to `https://cdn.lefine.ai/v1/sdk/events`, at most
once a minute. The manifest request also carries the OS and major version (`ios/18`), the app version, the device class and the device
language. **No device id, no user id, no IDFA/IDFV, no IP address stored, no cookies**; a random number 0 to 9999 is made up per launch.
Client-reported, never proof. The package ships `PrivacyInfo.xcprivacy`: `NSPrivacyTracking` false, no tracking domains, and three
collected data types, **not linked to the person**, for **App Functionality** and **Analytics**: Performance Data (load times), Other
Diagnostic Data (OS, app version, device class, language), Product Interaction (which keys are missing). No required-reason API.
Apple asks the app, not the SDK, for the App Store privacy label: declare these three if you keep analytics on. Not legal advice; the
Google Play data-safety wording was not researched.

```swift
LefineConfig(workspaceId: "ws_...", appId: "app_...")                                               // on (debug builds record nothing)
LefineConfig(workspaceId: "ws_...", appId: "app_...", analytics: LefineAnalyticsConfig(missingKeys: false))  // one type off
LefineConfig(workspaceId: "ws_...", appId: "app_...", analytics: nil)                               // all off: nothing recorded, nothing added to the request
```

**Extensions never use the network.** A keyboard or share extension only counts, into `analytics/pending-<bundle id>.json` in the App
Group folder (written on each new event and in `store.reload()`); the app sends those counts with its own, then deletes the file. An app
without an App Group still works: its extensions count into their own folder and nothing is sent for them.

It stays quiet, with a test for each rule: a lookup records into a queue and returns (no await, no fetch, no callback into the store, so
a miss cannot cause a render or another request); a repeat only raises a count (200 events a batch); at most one flush a minute, plus
when the app goes to the background (never twice in 5 s); a failing endpoint backs off 60 s doubling to 1 h and drops a batch after 2
failures; offline keeps at most 50 events; a 410 or `analytics.enabled: false` in the manifest stops it for the launch. `store.flushAnalytics()`
sends now (if allowed); `store.stopAnalytics()` stops for this launch. Remembering a user's choice across launches is the app's job.

## Wordigo integration (steps for the Wordigo owner)

Targets: Wordigo (macOS), WordigoPhone (iOS), WordigoKeyboard + WordigoAction (extensions), WordigoCore (framework).

1. **Add the package** (`https://github.com/lefinehq/sdk`, see Install) in `project.yml` and link `Lefine` to WordigoCore
   (or to each target).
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

From the repo root:

```sh
swift test                                                  # unit tests, a fake edge
LEFINE_LIVE_WORKSPACE=ws_... LEFINE_LIVE_APP=app_... swift test --filter LiveEdge   # cdn.lefine.ai
packages/swift/scripts/check-spm-install.sh                 # a fresh app installs the committed HEAD by git URL
```
