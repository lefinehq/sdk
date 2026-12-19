import 'package:flutter_test/flutter_test.dart';
import 'package:lefine_flutter/lefine_flutter.dart';

import 'fake_edge.dart';
import 'support.dart';

class Clock {
  DateTime t = DateTime.utc(2026, 12, 19, 12);
  DateTime now() => t;
  void advance(Duration d) => t = t.add(d);
}

LefineAnalytics recorder(FakeEdge edge, Clock clock,
    {LefineAnalyticsConfig config = const LefineAnalyticsConfig(sendInDebugMode: true), bool debugMode = false}) {
  return LefineAnalytics(
    config: config,
    workspaceId: ws,
    appId: app,
    endpoint: config.eventsUrl(Uri.parse(edge.host)),
    platform: platform,
    client: edge.client,
    debugMode: debugMode,
    now: clock.now,
  );
}

void main() {
  group('the events endpoint follows the app\'s edge (cdn)', () {
    test('default production, a local or staging cdn, and an endpoint the app sets', () {
      const c = LefineAnalyticsConfig();
      expect(c.endpoint, isNull);
      expect(c.eventsUrl(defaultCdn).toString(), 'https://cdn.lefine.ai/v1/sdk/events');
      expect(c.eventsUrl(Uri.parse('http://localhost:8787/')).toString(), 'http://localhost:8787/v1/sdk/events');
      expect(c.eventsUrl(Uri.parse('https://staging.cdn.test/cdn//')).toString(), 'https://staging.cdn.test/cdn/v1/sdk/events');
      expect(LefineAnalyticsConfig(endpoint: Uri.parse('https://mine.test/e')).eventsUrl(Uri.parse('http://localhost:8787')).toString(),
          'https://mine.test/e');
    });

    test('a store on cdn.test sends its batch to https://cdn.test/v1/sdk/events, with the platform and the counts', () async {
      final edge = FakeEdge()..publish({'en': en, 'tr': tr});
      final s = make(edge);
      await s.start();
      s.t('nope.missing');
      s.t('nope.missing');
      s.t('only.source'); // English only: missing in tr, and a fallback to en
      s.t('nav.home'); // found: not a miss
      await s.flushAnalytics();
      expect(edge.eventRequests.map((r) => r.url.toString()), ['https://cdn.test/v1/sdk/events']);
      expect(edge.eventRequests.single.headers['Content-Type'], startsWith('text/plain'));
      final b = edge.batches.single;
      expect(b['v'], 1);
      expect(b['ws'], ws);
      expect(b['app'], app);
      expect(b['sdk'], 'flutter/$lefineSdkVersion');
      expect(b['env'], 'android');
      expect(b['os'], 'android');
      expect(b['appv'], '2.4.1');
      expect(b['dev'], 'phone');
      expect(b['loc'], 'pt-BR');
      expect(b['sb'], inInclusiveRange(0, 9999));
      final events = (b['events'] as List).cast<Map<String, Object?>>();
      expect(events.where((e) => e['event'] == 'missing_key'), [
        {'event': 'missing_key', 'key': 'missing', 'namespace': 'nope', 'locale': 'tr', 'count': 2},
        {'event': 'missing_key', 'key': 'source', 'namespace': 'only', 'locale': 'tr', 'count': 1},
      ]);
      expect(events.where((e) => e['event'] == 'fallback'), [
        {'event': 'fallback', 'locale_from': 'tr', 'locale_to': 'en', 'count': 1},
      ]);
      final load = events.firstWhere((e) => e['event'] == 'load' && e['locale'] == 'tr');
      expect([load['cache'], load['source']], ['miss', 'network']);
      s.dispose();
    });

    test('analytics: null sends nothing and adds nothing to the manifest request', () async {
      final edge = FakeEdge()..publish({'en': en, 'tr': tr});
      final s = make(edge, analytics: null);
      await s.start();
      s.t('nope.missing');
      await s.flushAnalytics();
      expect(s.analytics, isNull);
      expect(edge.eventRequests, isEmpty);
    });

    test('the manifest can switch the app off', () async {
      final edge = FakeEdge()..publish({'en': en, 'tr': tr}, analytics: {'enabled': false});
      final s = make(edge);
      await s.start();
      s.t('nope.missing');
      await s.flushAnalytics();
      expect(edge.eventRequests, isEmpty);
      s.dispose();
    });
  });

  group('the no-loop rules', () {
    test('at most one flush a minute; leaving the foreground flushes after 5 s', () async {
      final edge = FakeEdge(), clock = Clock();
      final a = recorder(edge, clock);
      a.missingKey(null, 'a.one', 'de');
      await a.flush();
      a.missingKey(null, 'a.two', 'de');
      await a.flush();
      expect(edge.eventRequests, hasLength(1));
      clock.advance(const Duration(seconds: 6));
      await a.flush(leaving: true);
      expect(edge.eventRequests, hasLength(2));
      a.stop();
    });

    test('a repeat only raises the count; a key that looks personal, or is too long, is never sent', () async {
      final edge = FakeEdge(), clock = Clock();
      final a = recorder(edge, clock);
      for (var i = 0; i < 5; i++) {
        a.missingKey('nav', 'home', 'DE');
      }
      a.missingKey(null, 'Hello ali@example.com', 'de');
      a.missingKey(null, 'order.123456789', 'de');
      a.missingKey(null, 'x.${'k' * 129}', 'de');
      a.missingKey(null, 'bad\nkey', 'de');
      expect(a.pending, 1);
      await a.flush();
      expect(edge.batches.single['events'], [
        {'event': 'missing_key', 'key': 'home', 'namespace': 'nav', 'locale': 'de', 'count': 5},
      ]);
      a.stop();
    });

    test('410 stops recording for the launch', () async {
      final edge = FakeEdge()..eventsStatus = 410;
      final a = recorder(edge, Clock());
      a.missingKey(null, 'a.b', 'de');
      await a.flush();
      expect(a.isStopped, isTrue);
      a.missingKey(null, 'c.d', 'de');
      expect(a.pending, 0);
    });

    test('a failing endpoint backs off 60 s, and a batch is dropped after 2 failures', () async {
      final edge = FakeEdge()..eventsStatus = 503;
      final clock = Clock();
      final a = recorder(edge, clock, config: const LefineAnalyticsConfig(sendInDebugMode: true, flushEvery: Duration(seconds: 1)));
      a.missingKey(null, 'a.b', 'de');
      await a.flush();
      clock.advance(const Duration(seconds: 30));
      await a.flush();
      expect(edge.eventRequests, hasLength(1), reason: 'blocked for 60 s');
      clock.advance(const Duration(seconds: 31));
      await a.flush();
      expect(edge.eventRequests, hasLength(2));
      expect(a.pending, 0, reason: 'dropped after the second failure');
      a.stop();
    });

    test('offline: kept for later, no backoff', () async {
      final edge = FakeEdge()..offline = true;
      final a = recorder(edge, Clock());
      a.missingKey(null, 'a.b', 'de');
      await a.flush();
      expect(a.pending, 1);
      edge.offline = false;
      await a.flush();
      expect(a.pending, 0);
      a.stop();
    });

    test('debug builds record nothing unless asked', () {
      final a = recorder(FakeEdge(), Clock(), config: const LefineAnalyticsConfig(), debugMode: true);
      a.missingKey(null, 'a.b', 'de');
      expect(a.pending, 0);
    });
  });
}
