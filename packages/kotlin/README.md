# Lefine for Kotlin (Android) — design note

**Status: not built.** This is the plan for the Android port of [`packages/swift`](../swift/README.md). Same edge
contract, same behaviour, same public API shape. Build it when there is an Android app to use it.

## Edge contract (same as Swift)

- Manifest: `GET {cdn}/{appId}/manifest.json?sdk=kotlin/<version>&env=android&rev=<held revision>`,
  with `If-None-Match: <held ETag>`. 304 keeps the held copy.
- `404 {"error":"unpublished"}` drops the cached files; any other 404 or error keeps them.
- A manifest with a lower `revision` than the held one is ignored.
- File: `GET {cdn}/{appId}/v/{version}/{locale}/translations.json`, built from the manifest entry, never from its `url`.
  Saved only when its sha256 and leaf count match the manifest entry.
- The `sdk` value must match `^[a-z][a-z0-9-]{0,15}/\d+\.\d+\.\d+` or the edge drops it from the stats.

## API (mirrors Swift)

| Swift | Kotlin |
|---|---|
| `LefineStore` (`@Observable`) | `LefineStore` exposing `StateFlow<Int>` generation; Compose helper `lefineString("key")` reads it |
| `store.string(key, table:, args...)` | `store.string(key, table = "strings", vararg args)`; Java `String.format` placeholders as written |
| `store.string(key, count:)` | ICU plural from the edge, category from `android.icu.text.PluralRules` (API 24+); `=0` first, then `other` |
| Miss → `Bundle.main` | Miss → the app's own `res/values*/strings.xml` (`Resources.getIdentifier`, then `getQuantityString`) |
| `store.bundle()` for Apple APIs | `ContextWrapper` whose `Resources` checks Lefine first (Crowdin pattern), so `getString`/`stringResource` see CDN texts. Wrap the IME context too (`attachBaseContext`) |
| Only the app fetches | The IME is in the app's process and package: it may fetch, but keep one writer (a single `WorkManager` unique job) |

## Android specifics

| Topic | Choice | Why |
|---|---|---|
| HTTP | `HttpURLConnection` | No OkHttp dependency; the SDK makes two kinds of GET. |
| Hash | `java.security.MessageDigest("SHA-256")` | In the platform. |
| JSON | `org.json` | In the platform. No kotlinx.serialization dependency. |
| Cache folder | `context.noBackupFilesDir/lefine/<appId>/` | An IME (`InputMethodService`) runs in the app's own package, so it shares the app's files. No App Group step like iOS. Not backed up: it is a cache. |
| Writes | write to `*.tmp`, then `File.renameTo` | Atomic on the same folder: the IME never reads half a file. |
| Bundled fallback | `assets/lefine-<locale>.json` | Read with `context.assets`. |
| Threads | `refresh` is a `suspend fun` on `Dispatchers.IO`; lookups are plain synchronous reads | Same split as Swift: lookups never touch the network. |
| Refresh trigger | App start and `ProcessLifecycleOwner` ON_START; optional `WorkManager` periodic job | No work in the IME's `onCreate` beyond reading the cache. |
| Min SDK | 24 | Covers the IME APIs used and >97% of devices. |

## Wordigo integration (when an Android app exists)

1. Add the module and the same `lefine-en.json` the iOS app bundles, under `src/main/assets/`.
2. Configure once in `Application.onCreate`.
3. Call `refresh` on app start; the IME reads the cache the app wrote, with no extra setup.
4. Replace hard-coded strings with lookups by key; the keys are the ones the iOS app uses.

The edge stats need `env=android` accepted by the edge (today it keeps only `browser|server|edge|rn`), same as
`ios`/`macos` for Swift.
