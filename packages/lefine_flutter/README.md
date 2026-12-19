# Lefine for Flutter

Texts from the Lefine edge for Flutter apps (iOS, Android, macOS, web). Lefine's own code, no i18n framework underneath.

- **Lookups are synchronous** and never touch the network.
- **Verified downloads.** Each language file must match the manifest's sha256 and key count; anything else keeps the last good copy.
- **Offline starts** from a device copy you plug in (`LefineStorage`), and **bundled texts** for a first launch with no network.
- **ICU messages:** `{name}`, `plural` (CLDR rules in the package, `=0`, `offset:`), `select`.
- **Missing keys reported** (anonymous) to the app's own edge, so the dashboard shows what each language lacks.

## Install

```sh
flutter pub add lefine_flutter
```

Not on pub.dev yet. Until then: `lefine_flutter: { git: { url: https://github.com/lefinehq/sdk, path: packages/lefine_flutter } }`.

## Setup

```dart
import 'package:lefine_flutter/lefine_flutter.dart';

final strings = LefineStrings(LefineConfig(workspaceId: 'ws_...', appId: 'app_...'));
unawaited(strings.start());               // saved copy first, then the edge; never throws (see strings.error)
runApp(LefineScope(strings: strings, child: const MyApp()));

// In widgets:
Text(context.t('nav.home'));
Text(context.t('files.count', args: {'n': files.length}));
```

## API

| Call | What it does |
|---|---|
| `context.t('nav.home')` / `strings.t('home', namespace: 'nav')` | The text, formatted. The widget rebuilds when a release lands or the locale changes. |
| `strings.languages` | The published languages, from the manifest (`code`, `name`, `nativeName`, `isSource`). |
| `strings.setLocale('tr')` | In-app language picker. Default: the device's first language. |
| `strings.refresh()` | Ask the edge now. `LefineScope` does it when the app returns to the foreground (at most every 15 min). |
| `strings.has('nav.home')` | True when the key has a text in the locale or the source language. |
| `strings.error` | Why there is nothing to show (edge away, nothing saved, nothing bundled), else null. |

Lookup order: the edge's copy for `pt-br`, then `pt` (a script is never dropped: `zh-hant` never falls to `zh`), then your
`bundled` texts for the same, then the source language (edge, then bundled), then the key itself.

## What the edge serves

`GET {cdn}/{workspaceId}/{appId}/manifest.json?sdk=flutter/0.1.0&env=android&rev=3` with `If-None-Match`, then
`GET {cdn}/{workspaceId}/{appId}/v/{version}/{locale}/translations.json` (immutable). A manifest with a lower `revision` than
the one held is ignored. `404 {"error":"unpublished"}` drops every text, on the device too. `cdn` defaults to
`https://cdn.lefine.ai`; set it for a local or staging edge.

## Device copy

`LefineStorage` is two async calls, so any store fits and the package depends on none. With `shared_preferences`:

```dart
class PrefsStorage implements LefineStorage {
  PrefsStorage(this.prefs);
  final SharedPreferencesAsync prefs;
  @override
  Future<String?> read(String key) => prefs.getString(key);
  @override
  Future<void> write(String key, String? value) => value == null ? prefs.remove(key) : prefs.setString(key, value);
}

LefineConfig(workspaceId: 'ws_...', appId: 'app_...', storage: PrefsStorage(SharedPreferencesAsync()));
```

Only verified texts are written; what is read back is checked against the saved manifest again.

## Privacy: anonymous analytics

The SDK counts **which keys had no text in which language**, load times, and which language was served instead of the one
asked for, and sends them in a batch to `{cdn}/v1/sdk/events` of the app's own edge (`https://cdn.lefine.ai/v1/sdk/events`
unless `cdn` is set; `LefineAnalyticsConfig(endpoint:)` overrides it), at most once a minute and when the app goes to the
background. The manifest request also carries the OS family, the app version you pass (`appVersion`), the device class and
the device language. **No device id, no user id, no advertising id, no IP address stored, no cookies**; a random number 0 to
9999 is made up per launch. Client-reported, never proof. Debug builds send nothing unless `sendInDebugMode: true`.

Turn it off with `LefineConfig(analytics: null)`, or per type with `LefineAnalyticsConfig(missingKeys: false, perf: false)`.
The app's manifest can switch it off too. A 410 from the endpoint stops it for the launch; a failing endpoint backs off
60 s, doubling to 1 h.

## Tests

```sh
flutter test        # fake edge, no network
flutter analyze
```

## Name and publishing

The pub.dev name is **`lefine_flutter`**: it depends on Flutter, and it leaves `lefine` free for a pure-Dart core if a
server-side Dart SDK is ever needed (the `sentry` / `sentry_flutter` split). `better_i18n` on pub.dev is the old Better i18n
package (`packages/flutter` here) and is left as it is.

Not published. `publish_to: none` in pubspec.yaml stops an accidental `dart pub publish`. Publishing needs Ali's go and,
before it: a verified publisher for lefine.ai on pub.dev, the `publish_to` line removed, and a publish workflow for this
folder (the old `publish-flutter.yml` watches `packages/flutter/**` only).
