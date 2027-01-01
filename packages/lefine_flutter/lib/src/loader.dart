// Texts from the Lefine edge: the manifest, then each language's versioned file. The rules are the JS SDK's
// (`lefine/strings` loader) and Swift's:
//
//  - The manifest is asked for with If-None-Match; a 304 keeps the copy we have.
//  - A manifest with a lower `revision` than the one we have is older: ignored.
//  - A language is fetched again only when its `version` or `sha256` changed, from the immutable
//    `{cdn}/{ws}/{app}/v/{version}/{locale}/translations.json` (built here, never taken from the manifest).
//  - A download must match the manifest's `sha256` and `keyCount`, and is never `{}`. Anything else keeps the last
//    verified copy; with none, it throws.
//  - The edge being away: with a copy to use (memory or the device) the loader warns once and serves it; with none it
//    throws one [LefineEdgeUnreachable] that says what to do.
//  - 404 `{"error": "unpublished"}`: the app was unpublished. Everything held is dropped, on the device too.
import 'dart:async';
import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:http/http.dart' as http;

import 'analytics.dart';
import 'config.dart';
import 'locale.dart';
import 'manifest.dart';
import 'version.dart';

/// The edge could not be reached (or answered badly) and there is no verified copy to serve instead.
class LefineEdgeUnreachable implements Exception {
  LefineEdgeUnreachable(this.message, [this.cause]);
  final String message;
  final Object? cause;
  @override
  String toString() => 'LefineEdgeUnreachable: $message';
}

/// The edge answered with a file that does not match its manifest.
class LefineIntegrityError implements Exception {
  LefineIntegrityError(this.message);
  final String message;
  @override
  String toString() => 'LefineIntegrityError: $message';
}

/// One language's verified texts.
class LoadedLocale {
  const LoadedLocale({required this.locale, required this.texts, required this.stamp, required this.stale, required this.source});
  final String locale;

  /// The file as served: `{namespace: {key: text}}`.
  final Map<String, Object?> texts;

  /// `version:sha256` of the file.
  final String stamp;

  /// True when this is the last verified copy because a fresh one could not be had, or the device copy the edge has not confirmed yet.
  final bool stale;
  final LoadSource source;

  LoadedLocale copyWith({bool? stale}) =>
      LoadedLocale(locale: locale, texts: texts, stamp: stamp, stale: stale ?? this.stale, source: source);
}

/// Counts the texts in a file: every leaf that is not a map.
int countKeys(Object? value) {
  if (value is! Map) return 0;
  var n = 0;
  for (final v in value.values) {
    n += v is Map ? countKeys(v) : 1;
  }
  return n;
}

class StringsLoader {
  StringsLoader(this.config, {required http.Client client, this.platform, this.env, DateTime Function()? now, void Function(String)? warn})
      : _client = client,
        _now = now ?? DateTime.now,
        _warn = warn ?? ((m) => print(m)); // ignore: avoid_print

  final LefineConfig config;

  /// Carried on the manifest request (os, app, dev, loc). Null when analytics are off: the request then names only the SDK.
  final AnalyticsPlatform? platform;

  /// Where the SDK runs (`ios`, `android`, `macos`, `browser`), sent on every manifest request, analytics on or off (as JS and Swift do).
  final String? env;
  final http.Client _client;
  final DateTime Function() _now;
  final void Function(String) _warn;

  LefineManifest? _manifest;
  String? _etag;
  DateTime? _at;
  bool _unpublished = false;
  bool _warned = false;

  /// The last manifest call reached the edge (200 or 304): what we hold is confirmed live.
  bool _live = false;
  final _verified = <String, LoadedLocale>{};
  final _inFlight = <String, Future<LoadedLocale?>>{};
  Future<LefineManifest?>? _pending;

  /// The manifest in memory (null before the first load, or when unpublished).
  LefineManifest? get current => _unpublished ? null : _manifest;
  bool get isUnpublished => _unpublished;

  /// What is verified in memory now, by locale.
  Map<String, LoadedLocale> get loaded => Map.unmodifiable(_verified);

  String _key(String name) => 'lefine:${config.appId}:$name';

  /// The manifest request: `{base}/manifest.json?sdk=flutter/0.1.0&env=android&rev=3&os=android&app=2.4.1&dev=phone&loc=pt-BR`
  /// (the last four only with analytics on).
  Uri manifestUrl() {
    final q = <String, String>{
      'sdk': 'flutter/$lefineSdkVersion',
      if (env != null) 'env': env!,
      if (_manifest?.revision != null) 'rev': '${_manifest!.revision}',
      ...?platform?.query,
    };
    return Uri.parse('${config.appBase}/manifest.json').replace(queryParameters: q);
  }

  /// `{base}/v/{version}/{locale}/translations.json`: the immutable file, built here.
  Uri fileUrl(String locale, ManifestFile file) => Uri.parse('${config.appBase}/v/${file.version}/$locale/translations.json');

  void _warnOnce(Object why) {
    if (_warned) return;
    _warned = true;
    _warn('lefine: no fresh texts from the Lefine edge (${config.appBase}): $why. Serving the last verified copy instead.');
  }

  /// Reads the manifest and the given languages' files from the device into memory, as stale copies (the edge has not
  /// confirmed them). Only copies that match the saved manifest's `sha256` stamp and key count are used. Never throws.
  Future<void> restore(Iterable<String> locales) async {
    final store = config.storage;
    if (store == null || _unpublished) return;
    try {
      if (_manifest == null) {
        final saved = jsonDecode(await store.read(_key('manifest')) ?? 'null');
        if (saved is! Map) return;
        if (saved['unpublished'] == true) {
          _unpublished = true;
          return;
        }
        final restored = LefineManifest.fromJson(saved['manifest']);
        if (restored == null) return;
        _manifest = restored;
        _etag = saved['etag'] is String ? saved['etag'] as String : null;
        _at = null; // old: the next manifest() asks the edge
      }
      final manifest = _manifest!;
      for (final locale in locales.map(cdnLocale).toSet()) {
        final entry = manifest.files[locale];
        if (entry == null || _verified.containsKey(locale)) continue;
        try {
          final copy = jsonDecode(await store.read(_key(locale)) ?? 'null');
          if (copy is! Map || copy['stamp'] != entry.stamp) continue;
          final texts = copy['texts'];
          if (texts is! Map<String, Object?> || countKeys(texts) != entry.keyCount) continue;
          _verified[locale] = LoadedLocale(locale: locale, texts: texts, stamp: entry.stamp, stale: true, source: LoadSource.cache);
        } catch (_) {
          // a broken copy is ignored
        }
      }
    } catch (_) {
      // the device copy is optional
    }
  }

  Future<void> _save(String name, Object? value) async {
    try {
      await config.storage?.write(_key(name), value == null ? null : jsonEncode(value));
    } catch (_) {
      // device storage is optional
    }
  }

  /// The manifest: from memory within the TTL, else from the edge (one request in flight). Null when the app is
  /// unpublished. [force] asks the edge even within the TTL. Throws [LefineEdgeUnreachable] only with no copy at all.
  Future<LefineManifest?> manifest({bool force = false}) {
    final at = _at;
    if (!force && (_manifest != null || _unpublished) && at != null && _now().difference(at) < config.manifestTtl) {
      return Future.value(current);
    }
    return _pending ??= _fetchManifest().whenComplete(() => _pending = null);
  }

  Future<LefineManifest?> _fetchManifest() async {
    try {
      final res = await _client
          .get(manifestUrl(), headers: {'Accept': 'application/json', if (_etag != null && !_unpublished) 'If-None-Match': _etag!})
          .timeout(config.timeout);
      if (res.statusCode == 404 && _isUnpublished(res.body)) {
        _live = true;
        _unpublished = true;
        _manifest = null;
        _etag = null;
        _at = _now();
        final locales = _verified.keys.toList();
        _verified.clear();
        await _save('manifest', {'unpublished': true});
        for (final l in locales) {
          await _save(l, null);
        }
        return null;
      }
      if (res.statusCode == 304 && _manifest != null) {
        _live = true;
        _at = _now();
        return _manifest;
      }
      if (res.statusCode != 200) throw http.ClientException('manifest answered ${res.statusCode}');
      final manifest = LefineManifest.fromJson(jsonDecode(utf8.decode(res.bodyBytes)));
      if (manifest == null) throw http.ClientException('the manifest has no languages');
      _live = true;
      final held = _manifest?.revision;
      if (held != null && manifest.revision != null && manifest.revision! < held) {
        _at = _now(); // an older manifest (a cache behind): ignored
        return _manifest;
      }
      _manifest = manifest;
      _unpublished = false;
      _etag = res.headers['etag'];
      _at = _now();
      await _save('manifest', {'manifest': manifest.raw, 'etag': _etag});
      return manifest;
    } catch (err) {
      _live = false;
      if (_manifest != null || _unpublished) {
        // Asked again after the TTL, not on every call while the edge or the network is away.
        _at = _now();
        _warnOnce(err);
        return current;
      }
      throw LefineEdgeUnreachable(
          'cannot get the manifest from the Lefine edge (${config.appBase}): $err. There is no saved copy to use instead. '
          'Check the network, workspaceId, appId and cdn.',
          err);
    }
  }

  static bool _isUnpublished(String body) {
    try {
      final json = jsonDecode(body);
      return json is Map && (json['error'] == 'unpublished' || json['error'] == 'not_published');
    } catch (_) {
      return false;
    }
  }

  /// [locale]'s texts for the current manifest: the copy in memory when its stamp matches, else a verified download.
  /// Null when the app is unpublished or does not publish [locale]. A failed download keeps the last verified copy
  /// (marked stale); with none it throws ([LefineEdgeUnreachable], or [LefineIntegrityError] for a file that does not match).
  Future<LoadedLocale?> load(String requested) async {
    final locale = cdnLocale(requested);
    if (!isCdnLocale(locale)) throw ArgumentError.value(requested, 'locale', 'is not a locale');
    final manifest = await this.manifest();
    if (manifest == null) return null;
    final entry = manifest.files[locale];
    if (entry == null) return null;
    final last = _verified[locale];
    if (last != null && last.stamp == entry.stamp) {
      // The live manifest confirms the device copy: fresh again.
      if (last.stale && _live) _verified[locale] = last.copyWith(stale: false);
      return _verified[locale];
    }
    final key = '$locale|${entry.stamp}';
    // A block body: `=> _inFlight.remove(key)` would hand whenComplete this very future to wait for.
    return _inFlight[key] ??= _download(locale, entry, last).whenComplete(() {
      _inFlight.remove(key);
    });
  }

  Future<LoadedLocale?> _download(String locale, ManifestFile entry, LoadedLocale? last) async {
    try {
      final res = await _client.get(fileUrl(locale, entry), headers: {'Accept': 'application/json'}).timeout(config.timeout);
      if (res.statusCode != 200) throw http.ClientException('$locale answered ${res.statusCode}');
      final bytes = res.bodyBytes;
      if (sha256.convert(bytes).toString() != entry.sha256) throw LefineIntegrityError("$locale does not match the manifest's sha256");
      final Object? texts;
      try {
        texts = jsonDecode(utf8.decode(bytes));
      } catch (_) {
        throw LefineIntegrityError('$locale is not JSON');
      }
      if (texts is! Map<String, Object?> || texts.isEmpty) throw LefineIntegrityError('$locale is empty');
      final n = countKeys(texts);
      if (n != entry.keyCount) throw LefineIntegrityError('$locale has $n texts, the manifest says ${entry.keyCount}');
      final fresh = LoadedLocale(locale: locale, texts: texts, stamp: entry.stamp, stale: false, source: LoadSource.network);
      if (_unpublished) return null;
      _verified[locale] = fresh;
      await _save(locale, {'stamp': fresh.stamp, 'texts': texts});
      return fresh;
    } catch (err) {
      if (last != null) {
        _warnOnce(err);
        final kept = last.copyWith(stale: true);
        _verified[locale] = kept;
        return kept;
      }
      if (err is LefineIntegrityError) rethrow;
      throw LefineEdgeUnreachable('cannot get $locale from the Lefine edge (${config.appBase}): $err', err);
    }
  }
}
