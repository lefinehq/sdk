// Anonymous SDK analytics: missing keys per language, load timing and cache use, fallbacks, and the platform on the
// manifest request. Contract: Lefine's `docs/sdk-analytics.md` (`POST {cdn}/v1/sdk/events`, text/plain JSON), sent to the
// app's own `cdn`: an app on a local or staging edge never reports to production.
//
// What it sends: counts of which keys had no text in which language, how long loads took, and OS / app version / device
// class / device language. No device id, no user id, no IP; `sb` is a random number 0 to 9999 made up per launch.
// Client-reported, never proof. Opt out with `LefineConfig(analytics: null)`.
//
// The no-loop rules (each has a test, analytics_test.dart), the same as the JS and Swift SDKs:
//  1. Recording is a synchronous memory write that returns nothing. It never awaits, fetches, throws or calls back.
//  2. A repeat is dropped (it only raises `count` while its first copy waits). At most 200 waiting events, 2,000 distinct per launch.
//  3. At most one flush a minute, on a periodic timer that recording does not reset. Leaving the foreground may flush
//     early, never twice in 5 s.
//  4. A failing endpoint backs off 60 s doubling to 1 h; a batch is dropped after 2 failures; nothing is retried in the same tick.
//  5. 410, `enabled: false` in the manifest, or `analytics: null` turn recording into a no-op.
//  6. Errors are swallowed. Nothing here is reachable from a lookup's result.
import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:http/http.dart' as http;

import 'manifest.dart';
import 'version.dart';

/// Switches for the analytics of one app. Pass `null` as `LefineConfig.analytics` to turn all of it off.
class LefineAnalyticsConfig {
  const LefineAnalyticsConfig({
    this.missingKeys = true,
    this.perf = true,
    this.appVersion,
    this.endpoint,
    this.flushEvery = const Duration(seconds: 60),
    this.sendInDebugMode = false,
  });

  /// Which keys had no text in a language. On by default.
  final bool missingKeys;

  /// Load timing, cache use and fallbacks. On by default.
  final bool perf;

  /// The app's version (`2.4.1`), sent as `app` / `appv`. The package reads none itself.
  final String? appVersion;

  /// Where the events go. Null (the default): `{cdn}/v1/sdk/events` of the app's own edge, so an app pointed at a local
  /// or staging `cdn` never reports to production. https://cdn.lefine.ai/v1/sdk/events only when `cdn` is the default.
  final Uri? endpoint;

  /// The least time between two flushes. Default 60 s; lower only in tests.
  final Duration flushEvery;

  /// Debug builds record nothing, so your own testing does not count as users. `true` records anyway.
  final bool sendInDebugMode;

  /// The events URL for an app on [cdn]: [endpoint] when set, else `{cdn}/v1/sdk/events` (trailing slashes not doubled).
  Uri eventsUrl(Uri cdn) {
    if (endpoint != null) return endpoint!;
    var base = cdn.toString();
    while (base.endsWith('/')) {
      base = base.substring(0, base.length - 1);
    }
    return Uri.parse('$base/v1/sdk/events');
  }
}

/// Where the app runs, as the manifest request and the batch carry it. Coarse and allow-listed on the server side too.
class AnalyticsPlatform {
  const AnalyticsPlatform({this.env, this.os, this.appVersion, this.device, this.locale});

  /// `ios`, `android`, `macos` or `browser` (the edge's list); null elsewhere.
  final String? env;

  /// `ios`, `android/15`, `macos`, `web`.
  final String? os;
  final String? appVersion;

  /// `phone`, `tablet`, `desktop`, `other`.
  final String? device;

  /// The device language, BCP 47 (`pt-BR`).
  final String? locale;

  static final _appVersion = RegExp(r'^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$');
  static final _bcp47 = RegExp(r'^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$');

  /// The same platform with values the edge would drop left out.
  AnalyticsPlatform get checked => AnalyticsPlatform(
        env: env,
        os: os,
        appVersion: appVersion != null && _appVersion.hasMatch(appVersion!) ? appVersion : null,
        device: device,
        locale: locale != null && _bcp47.hasMatch(locale!) ? locale : null,
      );

  /// The query of a manifest request (`os`, `app`, `dev`, `loc`), each cut at 64 characters.
  Map<String, String> get query => {
        for (final (k, v) in [('os', os), ('app', appVersion), ('dev', device), ('loc', locale)])
          if (v != null && v.isNotEmpty) k: v.length > 64 ? v.substring(0, 64) : v,
      };
}

enum LoadCache { hit, miss, stale }

enum LoadSource { network, cache, bundle }

final _namespace = RegExp(r'^[A-Za-z0-9_.-]{1,64}$');
final _eventLocale = RegExp(r'^[a-z]{2,3}(-[a-z0-9]{2,8}){0,3}$');

/// A key that looks like a person's data (an email address, nine digits in a row) is an app that passed a value where a
/// key belongs: never sent. Same rule as the edge, the JS core and Swift.
final _personal = RegExp(r'[^\s@]+@[^\s@]+\.[^\s@]+|\d{9,}');

/// `(namespace, key)`: [namespace] when given, else the part before the key's first dot (none for `a`, `.a` or `a.`).
(String?, String) splitKey(String? namespace, String key) {
  if (namespace != null && namespace.isNotEmpty) return (namespace, key);
  final dot = key.indexOf('.');
  return dot > 0 && dot < key.length - 1 ? (key.substring(0, dot), key.substring(dot + 1)) : (null, key);
}

const _maxWholeKey = 256;
const _maxEvents = 200;
const _maxSeen = 2000;
const _maxKey = 128;
const _offlineCap = 50;
const _lifecycleFloor = Duration(seconds: 5);
const _backoffStart = Duration(seconds: 60);
const _backoffMax = Duration(hours: 1);
const _maxFailures = 2;

class _Item {
  _Item(this.body);
  final Map<String, Object?> body;
  int count = 1;
  int failures = 0;
}

/// One app's recorder and queue.
class LefineAnalytics {
  LefineAnalytics({
    required this.config,
    required this.workspaceId,
    required this.appId,
    required this.endpoint,
    required this.platform,
    required http.Client client,
    bool debugMode = false,
    DateTime Function()? now,
    Random? random,
  })  : _client = client,
        _off = debugMode && !config.sendInDebugMode,
        _now = now ?? DateTime.now,
        _random = random ?? Random();

  final LefineAnalyticsConfig config;
  final String workspaceId;
  final String appId;
  final Uri endpoint;
  final AnalyticsPlatform platform;
  final http.Client _client;
  final bool _off;
  final DateTime Function() _now;
  final Random _random;

  AnalyticsPolicy? _policy;
  final _order = <String>[];
  final _queue = <String, _Item>{};
  final _seen = <String>{};
  DateTime? _lastFlush;
  DateTime _blockedUntil = DateTime.fromMillisecondsSinceEpoch(0);
  Duration _backoff = _backoffStart;
  Future<void>? _inflight;
  Timer? _timer;
  int? _session;
  bool _stopped = false;

  /// Events waiting to be sent.
  int get pending => _queue.length;
  bool get isStopped => _stopped;

  /// The manifest's switches. `enabled: false` drops what waits.
  void setPolicy(AnalyticsPolicy? policy) {
    _policy = policy;
    if (policy?.enabled == false) {
      _order.clear();
      _queue.clear();
    }
  }

  bool _allowed(String type) {
    if (_stopped || _off) return false;
    final p = _policy;
    final mine = type == 'missingKeys' ? config.missingKeys : config.perf;
    if (p == null) return mine;
    if (p.enabled == false) return false;
    return mine && (type == 'missingKeys' ? p.missingKeys : p.perf) != false;
  }

  /// A key with no text in [locale], as the app wrote it: with [namespace] given, or the key's first dotted part is the
  /// namespace (`nav.home` is `home` in `nav`), as in the JS SDK.
  void missingKey(String? namespace, String key, String locale) {
    if (!_allowed('missingKeys')) return;
    // The whole key, before it is split at its first dot: "Hello ali@example.com" would otherwise leave only "com".
    // Length first, so the pattern only ever sees a bounded string.
    if (key.length > _maxWholeKey || _personal.hasMatch(key)) return;
    final (ns, k) = splitKey(namespace, key);
    // Over 128 is dropped, never cut: the edge refuses it too, and a cut key would name a different text.
    if (k.isEmpty || k.length > _maxKey || k.codeUnits.any((c) => c < 0x20 || c == 0x7f)) return;
    final lc = locale.toLowerCase();
    if (!_eventLocale.hasMatch(lc)) return;
    final named = ns != null && _namespace.hasMatch(ns) ? ns : null;
    _record('m|${named ?? ''}|$lc|$k',
        {'event': 'missing_key', 'key': k, if (named != null) 'namespace': named, 'locale': lc});
  }

  void load(String locale, Duration took, LoadCache cache, LoadSource source) {
    if (!_allowed('perf')) return;
    final lc = locale.toLowerCase();
    if (!_eventLocale.hasMatch(lc)) return;
    _record('l|$lc|${cache.name}|${source.name}',
        {'event': 'load', 'locale': lc, 'ms': max(0, took.inMilliseconds), 'cache': cache.name, 'source': source.name});
  }

  void fallback(String from, String to) {
    if (!_allowed('perf')) return;
    final a = from.toLowerCase(), b = to.toLowerCase();
    if (a == b || !_eventLocale.hasMatch(a) || !_eventLocale.hasMatch(b)) return;
    _record('f|$a|$b', {'event': 'fallback', 'locale_from': a, 'locale_to': b});
  }

  void _record(String id, Map<String, Object?> body) {
    final waiting = _queue[id];
    if (waiting != null) {
      waiting.count++;
      return;
    }
    if (_seen.contains(id) || _seen.length >= _maxSeen || _queue.length >= _maxEvents) return;
    _seen.add(id);
    _queue[id] = _Item(body);
    _order.add(id);
    _arm();
  }

  /// One periodic timer, not one per record: it flushes on its own schedule and ends when nothing waits.
  void _arm() {
    if (_timer != null || _stopped) return;
    final every = config.flushEvery < const Duration(milliseconds: 1) ? const Duration(milliseconds: 1) : config.flushEvery;
    _timer = Timer.periodic(every, (t) async {
      await flush();
      if (_queue.isEmpty) {
        t.cancel();
        if (identical(_timer, t)) _timer = null;
      }
    });
  }

  /// Stops analytics for this launch and drops what waits.
  void stop() {
    _stopped = true;
    _order.clear();
    _queue.clear();
    _timer?.cancel();
    _timer = null;
  }

  /// Sends what waits, if the minute and the backoff allow it. [leaving]: the app leaves the foreground (5 s floor). Never throws.
  /// Calls that overlap share one flush.
  Future<void> flush({bool leaving = false}) {
    return _inflight ??= _run(leaving).whenComplete(() => _inflight = null);
  }

  Future<void> _run(bool leaving) async {
    try {
      if (_stopped || _queue.isEmpty) return;
      final t = _now();
      if (t.isBefore(_blockedUntil)) return;
      final floor = leaving ? (config.flushEvery < _lifecycleFloor ? config.flushEvery : _lifecycleFloor) : config.flushEvery;
      if (_lastFlush != null && t.difference(_lastFlush!) < floor) return;
      _lastFlush = t;
      _session ??= _random.nextInt(10000);
      final ids = _order.where(_queue.containsKey).take(_maxEvents).toList();
      final events = [
        for (final id in ids) {..._queue[id]!.body, 'count': _queue[id]!.count},
      ];
      final p = platform;
      final body = <String, Object?>{
        'v': 1,
        'ws': workspaceId,
        'app': appId,
        'sdk': 'flutter/$lefineSdkVersion',
        if (p.env != null) 'env': p.env,
        'sb': _session,
        if (p.os != null) 'os': p.os,
        if (p.appVersion != null) 'appv': p.appVersion,
        if (p.device != null) 'dev': p.device,
        if (p.locale != null) 'loc': p.locale,
        'events': events,
      };
      int status = 0;
      Duration? retryAfter;
      var offline = false;
      try {
        // text/plain keeps the request CORS-simple on the web; no cookies are sent.
        final res = await _client
            .post(endpoint, headers: {'Content-Type': 'text/plain'}, body: jsonEncode(body))
            .timeout(const Duration(seconds: 10));
        status = res.statusCode;
        final ra = int.tryParse(res.headers['retry-after'] ?? '');
        if (ra != null) retryAfter = Duration(seconds: ra);
      } on http.ClientException {
        offline = true;
      } catch (_) {
        status = 0;
      }
      _answer(ids, status, retryAfter, offline);
    } catch (_) {
      // Rule 6: an analytics error never reaches the app.
    }
  }

  void _answer(List<String> ids, int status, Duration? retryAfter, bool offline) {
    void take() {
      for (final id in ids) {
        _queue.remove(id);
      }
      _order.removeWhere(ids.contains);
    }

    if (status == 410) {
      stop();
    } else if (status == 200 || status == 202 || status == 204) {
      take();
      _backoff = _backoffStart;
    } else if (status >= 400 && status < 500 && status != 429 && status != 408) {
      take(); // the batch is wrong; sending it again is wrong too
    } else if (offline) {
      // Nothing went on the wire. Keep a small number, drop the rest, no backoff.
      _lastFlush = null;
      final keep = _order.take(_offlineCap).toSet();
      _queue.removeWhere((id, _) => !keep.contains(id));
      _order.retainWhere(keep.contains);
    } else {
      final wait = retryAfter != null && retryAfter > _backoff ? retryAfter : _backoff;
      _blockedUntil = _now().add(wait);
      final doubled = _backoff * 2;
      _backoff = doubled > _backoffMax ? _backoffMax : doubled;
      for (final id in ids) {
        final item = _queue[id];
        if (item == null) continue;
        if (++item.failures >= _maxFailures) {
          _queue.remove(id);
          _order.remove(id);
        }
      }
      if (_queue.isNotEmpty) _arm();
    }
  }
}
