import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

import 'analytics.dart';
import 'config.dart';
import 'format.dart';
import 'loader.dart';
import 'locale.dart';
import 'manifest.dart';
import 'platform.dart';

/// Texts from the Lefine edge for one app. Lookups ([t]) are synchronous and never touch the network: the verified copy
/// for the locale (`pt-br`, then `pt`), then the app's [LefineConfig.bundled] texts for it, then the source language
/// (edge, then bundled), then the key itself. A key found only in the source language, or nowhere, is reported as a
/// missing key (anonymous analytics, see README).
///
/// It is a [ChangeNotifier]: widgets under a `LefineScope` rebuild when a new release lands or [locale] changes.
class LefineStrings extends ChangeNotifier {
  LefineStrings(
    this.config, {
    String? locale,
    http.Client? client,
    AnalyticsPlatform? platform,
    bool debugMode = kDebugMode,
    DateTime Function()? now,
    void Function(String)? warn,
  })  : _locale = cdnLocale(locale ?? detectLocale()),
        _now = now ?? DateTime.now {
    final http.Client c = client ?? http.Client();
    final options = config.analytics;
    final detected = (platform ?? detectPlatform(appVersion: options?.appVersion)).checked;
    // The platform fields (os, app, dev, loc) only with analytics on; env always.
    final p = options == null ? null : detected;
    analytics = options == null || p == null
        ? null
        : LefineAnalytics(
            config: options,
            workspaceId: config.workspaceId,
            appId: config.appId,
            endpoint: options.eventsUrl(config.cdn),
            platform: p,
            client: c,
            debugMode: debugMode,
            now: now,
          );
    _loader = StringsLoader(config, client: c, platform: p, env: detected.env, now: now, warn: warn);
  }

  final LefineConfig config;
  final DateTime Function() _now;
  late final StringsLoader _loader;

  /// The analytics recorder; null when `config.analytics` is null.
  late final LefineAnalytics? analytics;

  String _locale;
  Object? _error;
  bool _ready = false;
  int _generation = 0;
  final _bundleLoadsSeen = <String>{};

  /// The locale lookups use, as the edge spells it (`pt-br`). Change it with [setLocale].
  String get locale => _locale;

  /// The published languages, from the manifest (empty before the first load or when unpublished).
  List<LefineLanguage> get languages => _loader.current?.languages ?? const [];

  /// The source language, from the manifest; else the first bundled locale.
  String? get sourceLanguage => _loader.current?.source ?? config.bundled.keys.map(cdnLocale).firstOrNull;

  /// True once [start] has run (with texts from the edge, the device, the bundle, or none at all).
  bool get isReady => _ready;

  /// Why the last load had nothing to show for [locale] (the edge was away and nothing was saved), else null.
  Object? get error => _error;

  /// Goes up by one each time the texts in memory change.
  int get generation => _generation;

  /// The manifest in memory, for tools that need more than [languages].
  LefineManifest? get manifest => _loader.current;

  List<String> _wanted() {
    final source = sourceLanguage;
    return {...localeChain(_locale), if (source != null) source}.toList();
  }

  /// Loads the saved copies from the device (shown at once), then asks the edge. Never throws: see [error].
  Future<void> start() async {
    final before = _loader.loaded.length;
    await _loader.restore(localeChain(_locale));
    // The source language is only known once the manifest is restored.
    await _loader.restore(_wanted());
    for (final l in _loader.loaded.values.skip(before)) {
      analytics?.load(l.locale, Duration.zero, LoadCache.stale, LoadSource.cache);
    }
    if (_loader.loaded.isNotEmpty) _changed();
    await refresh(force: false);
    _ready = true;
    notifyListeners();
  }

  /// Asks the edge for the manifest (past the TTL, or now with [force]) and downloads what changed for the locale and
  /// the source language. Notifies when the texts changed. Never throws: see [error].
  Future<void> refresh({bool force = true}) async {
    final stamps = {for (final e in _loader.loaded.entries) e.key: e.value.stamp};
    final wasUnpublished = _loader.isUnpublished;
    Object? failure;
    var any = false;
    try {
      await _loader.manifest(force: force);
      for (final l in _wanted()) {
        final started = _now();
        try {
          final got = await _loader.load(l);
          if (got == null) continue;
          any = true;
          if (stamps[l] != got.stamp && got.source == LoadSource.network && !got.stale) {
            analytics?.load(l, _now().difference(started), LoadCache.miss, LoadSource.network);
          }
        } catch (err) {
          failure ??= err;
        }
      }
    } catch (err) {
      failure = err;
    }
    _error = any || _loader.isUnpublished || _hasBundled() ? null : failure;
    for (final l in localeChain(_locale)) {
      if (!_loader.loaded.containsKey(l) && config.bundled.containsKey(l) && _bundleLoadsSeen.add(l)) {
        analytics?.load(l, Duration.zero, LoadCache.miss, LoadSource.bundle);
      }
    }
    final now = {for (final e in _loader.loaded.entries) e.key: e.value.stamp};
    if (!mapEquals(stamps, now) || wasUnpublished != _loader.isUnpublished) _changed();
    if (analytics != null) {
      analytics!.setPolicy(_loader.current?.analytics);
    }
  }

  bool _hasBundled() => localeChain(_locale).any(config.bundled.containsKey) || config.bundled.isNotEmpty;

  /// Switches the locale (an in-app language picker): lookups use it at once, its texts load, then listeners are told.
  Future<void> setLocale(String locale) async {
    final next = cdnLocale(locale);
    if (!isCdnLocale(next)) throw ArgumentError.value(locale, 'locale', 'is not a locale');
    if (next == _locale) return;
    _locale = next;
    _changed();
    await refresh(force: false);
  }

  void _changed() {
    _generation++;
    notifyListeners();
  }

  /// The text for [key] (`nav.home`, or `home` with `namespace: 'nav'`), formatted with [args] (ICU: `{name}`,
  /// plural, select). Never throws, never fetches.
  String t(String key, {Map<String, Object?> args = const {}, String? namespace}) {
    final full = namespace == null || namespace.isEmpty ? key : '$namespace.$key';
    final asked = localeChain(_locale);
    for (final l in asked) {
      final text = lookupText(_loader.loaded[l]?.texts, full) ?? lookupText(config.bundled[l] ?? config.bundled[_bundledKey(l)], full);
      if (text != null) return formatMessage(text, l, args);
    }
    _missing(namespace, key);
    final source = sourceLanguage;
    if (source != null && !asked.contains(source)) {
      final text = lookupText(_loader.loaded[source]?.texts, full) ?? lookupText(config.bundled[source] ?? config.bundled[_bundledKey(source)], full);
      if (text != null) {
        _fallback(source);
        return formatMessage(text, source, args);
      }
    }
    return full;
  }

  /// True when [key] has a text in the locale or the source language.
  bool has(String key, {String? namespace}) {
    final full = namespace == null || namespace.isEmpty ? key : '$namespace.$key';
    final source = sourceLanguage;
    return [...localeChain(_locale), if (source != null) source]
        .any((l) => lookupText(_loader.loaded[l]?.texts, full) != null || lookupText(config.bundled[l] ?? config.bundled[_bundledKey(l)], full) != null);
  }

  /// A bundled map may be keyed `pt-BR` or `pt_BR`: the key that spells [l].
  String? _bundledKey(String l) => config.bundled.keys.where((k) => cdnLocale(k) == l).firstOrNull;

  // A lookup never waits on these: each is a synchronous memory write that returns nothing (analytics rule 1).
  void _missing(String? namespace, String key) {
    try {
      analytics?.missingKey(namespace, key, _locale);
    } catch (_) {}
  }

  void _fallback(String to) {
    try {
      analytics?.fallback(_locale, to);
    } catch (_) {}
  }

  /// Sends the analytics that wait, if the one-a-minute rule and the backoff allow it. [leaving]: the app is going to the
  /// background (a 5 s floor instead of a minute).
  Future<void> flushAnalytics({bool leaving = false}) async => analytics?.flush(leaving: leaving);

  /// Stops analytics for this launch and drops what waits. Keeping a user's choice across launches is the app's job:
  /// pass `analytics: null`.
  void stopAnalytics() => analytics?.stop();

  @override
  void dispose() {
    analytics?.stop();
    super.dispose();
  }
}

/// The text at the dotted [path] in [tree] (`nav.home` → `tree['nav']['home']`), or a flat key with dots
/// (`tree['nav.home']`). Null when there is none or it is not a string.
String? lookupText(Map<String, Object?>? tree, String path) {
  if (tree == null) return null;
  Object? node = tree;
  for (final part in path.split('.')) {
    if (node is! Map) {
      node = null;
      break;
    }
    node = node[part];
  }
  if (node is String) return node;
  final flat = tree[path];
  return flat is String ? flat : null;
}
