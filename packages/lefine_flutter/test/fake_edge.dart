import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

const ws = 'ws_test456';
const app = 'app_test123';
const version = 'mwyyo5z4-b51cf565';

/// A Lefine edge in memory: the manifest (with ETag and 304), the versioned files, and the events endpoint.
class FakeEdge {
  FakeEdge({this.host = 'https://cdn.test'});

  final String host;
  final requests = <http.Request>[];
  final routes = <String, http.Response Function(http.Request)>{};
  bool offline = false;
  int eventsStatus = 202;
  Map<String, String> eventsHeaders = const {};

  late final http.Client client = MockClient((req) async {
    requests.add(req);
    if (offline) throw http.ClientException('offline', req.url);
    if (req.method == 'POST' && req.url.path.endsWith('/v1/sdk/events')) {
      return http.Response('{"received":1}', eventsStatus, headers: eventsHeaders);
    }
    final route = routes[req.url.path];
    return route != null ? route(req) : http.Response('{}', 404);
  });

  static String sha(List<int> bytes) => sha256.convert(bytes).toString();

  /// Publishes [files] (`{'en': {'nav': {'home': 'Home'}}}`) as one release.
  void publish(
    Map<String, Map<String, Object?>> files, {
    String source = 'en',
    int revision = 1,
    String fileVersion = version,
    Map<String, Object?>? analytics,
    String etag = '"m1"',
    Map<String, List<int>>? bytesOverride,
  }) {
    final entries = <String, Object?>{};
    for (final MapEntry(key: locale, value: texts) in files.entries) {
      final bytes = utf8.encode(jsonEncode(texts));
      final served = bytesOverride?[locale] ?? bytes;
      entries[locale] = {'version': fileVersion, 'sha256': sha(bytes), 'keyCount': _count(texts)};
      routes['/$ws/$app/v/$fileVersion/$locale/translations.json'] = (_) => http.Response.bytes(served, 200);
    }
    final manifest = jsonEncode({
      'sourceLanguage': source,
      'revision': revision,
      'languages': [
        for (final l in files.keys) {'code': l, 'name': l.toUpperCase(), 'isSource': l == source},
      ],
      'files': entries,
      if (analytics != null) 'analytics': analytics,
    });
    routes['/$ws/$app/manifest.json'] = (req) => req.headers['If-None-Match'] == etag
        ? http.Response('', 304)
        : http.Response(manifest, 200, headers: {'etag': etag, 'content-type': 'application/json'});
  }

  void unpublish() {
    routes['/$ws/$app/manifest.json'] = (_) => http.Response('{"error":"unpublished"}', 404);
  }

  List<http.Request> get manifestRequests => requests.where((r) => r.url.path.endsWith('/manifest.json')).toList();
  List<http.Request> get fileRequests => requests.where((r) => r.url.path.endsWith('/translations.json')).toList();
  List<http.Request> get eventRequests => requests.where((r) => r.url.path.endsWith('/v1/sdk/events')).toList();
  List<Map<String, Object?>> get batches => eventRequests.map((r) => jsonDecode(r.body) as Map<String, Object?>).toList();

  static int _count(Object? v) => v is Map ? v.values.fold(0, (n, x) => n + (x is Map ? _count(x) : 1)) : 0;
}
