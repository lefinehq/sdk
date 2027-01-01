import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:lefine_flutter/lefine_flutter.dart';

import 'fake_edge.dart';
import 'support.dart';

void main() {
  group('LefineConfig', () {
    test('ids must be ids, not names', () {
      expect(() => LefineConfig(workspaceId: 'acme', appId: app), throwsArgumentError);
      expect(() => LefineConfig(workspaceId: ws, appId: 'My App'), throwsArgumentError);
      expect(LefineConfig(workspaceId: ws, appId: app).cdn.toString(), 'https://cdn.lefine.ai');
    });
  });

  group('manifest and languages', () {
    test('the manifest request names the SDK, env, revision and platform; languages come from the manifest', () async {
      final edge = FakeEdge()..publish({'en': en, 'tr': tr}, revision: 3);
      final s = make(edge);
      await s.start();
      final first = edge.manifestRequests.first.url;
      expect(first.toString(), startsWith('https://cdn.test/$ws/$app/manifest.json?'));
      expect(first.queryParameters, {'sdk': 'flutter/$lefineSdkVersion', 'env': 'android', 'os': 'android', 'app': '2.4.1', 'dev': 'phone', 'loc': 'pt-BR'});
      expect(s.languages.map((l) => l.code), ['en', 'tr']);
      expect(s.sourceLanguage, 'en');
      await s.refresh();
      expect(edge.manifestRequests.last.url.queryParameters['rev'], '3');
      expect(edge.manifestRequests.last.headers['If-None-Match'], '"m1"');
    });

    test('analytics off: the manifest request carries only sdk and env', () async {
      final edge = FakeEdge()..publish({'en': en});
      await make(edge, locale: 'en', analytics: null).start();
      expect(edge.manifestRequests.first.url.queryParameters.keys.toSet(), {'sdk', 'env'});
    });

    test('a manifest with a lower revision is ignored', () async {
      final edge = FakeEdge()..publish({'en': en, 'tr': tr}, revision: 5);
      final s = make(edge);
      await s.start();
      edge.publish({'en': en}, revision: 4, etag: '"old"');
      await s.refresh();
      expect(s.languages.map((l) => l.code), ['en', 'tr']);
    });
  });

  group('lookups', () {
    test('the locale, its parent, then the source language; ICU arguments', () async {
      final edge = FakeEdge()..publish({'en': en, 'tr': tr, 'pt': pt});
      final s = make(edge, locale: 'pt-BR');
      await s.start();
      expect(s.locale, 'pt-br');
      expect(s.t('nav.home'), 'Início'); // pt-br is not published: pt
      expect(s.t('home', namespace: 'nav'), 'Início');
      expect(s.t('files.count', args: {'n': 2}), '2 files'); // only in the source language
      expect(s.t('nope.missing'), 'nope.missing');
      await s.setLocale('tr');
      expect(s.t('files.count', args: {'n': 2}), '2 dosya');
    });

    test('bundled texts: after the edge for the locale, before the source language', () async {
      final edge = FakeEdge()..publish({'en': en, 'tr': tr});
      final s = make(edge, bundled: {
        'tr': {'only': {'source': 'Yalnızca paket'}},
      });
      await s.start();
      expect(s.t('nav.home'), 'Ana sayfa');
      expect(s.t('only.source'), 'Yalnızca paket');
    });

    test('with no edge and no saved copy: bundled texts, and error says why', () async {
      final edge = FakeEdge()..offline = true;
      final none = make(edge);
      await none.start();
      expect(none.error, isA<LefineEdgeUnreachable>());
      expect(none.t('nav.home'), 'nav.home');
      final s = make(edge, bundled: {'tr': tr});
      await s.start();
      expect(s.error, isNull);
      expect(s.t('nav.home'), 'Ana sayfa');
    });

    test('setLocale notifies listeners and loads the new language', () async {
      final edge = FakeEdge()..publish({'en': en, 'tr': tr});
      final s = make(edge, locale: 'en');
      await s.start();
      var told = 0;
      s.addListener(() => told++);
      await s.setLocale('tr');
      expect(told, greaterThan(0));
      expect(s.t('nav.settings'), 'Ayarlar');
    });
  });

  group('verified downloads', () {
    test('a file that does not match its sha256 or key count is refused; the last verified copy stays', () async {
      final edge = FakeEdge()..publish({'en': en, 'tr': tr});
      final s = make(edge, warnings: []);
      await s.start();
      expect(s.t('nav.home'), 'Ana sayfa');
      // A new release whose tr file is served with other bytes than the manifest's hash.
      edge.publish({'en': en, 'tr': {...tr, 'x': 'y'}},
          fileVersion: 'mwyyo5z5-b51cf566', revision: 2, etag: '"m2"', bytesOverride: {'tr': utf8.encode('{"nav":{"home":"EVIL"}}')});
      await s.refresh();
      expect(s.t('nav.home'), 'Ana sayfa');
    });

    test('a file is downloaded once per version: a 304 asks for nothing else', () async {
      final edge = FakeEdge()..publish({'en': en, 'tr': tr});
      final s = make(edge);
      await s.start();
      final files = edge.fileRequests.length;
      await s.refresh();
      await s.refresh();
      expect(edge.fileRequests.length, files);
    });

    test('unpublished: texts are dropped, on the device too', () async {
      final storage = MemoryStorage();
      final edge = FakeEdge()..publish({'en': en, 'tr': tr});
      final s = make(edge, storage: storage);
      await s.start();
      expect(s.t('nav.home'), 'Ana sayfa');
      edge.unpublish();
      await s.refresh();
      expect(s.t('nav.home'), 'nav.home');
      expect(s.languages, isEmpty);
      expect(storage.values['lefine:$app:tr'], isNull);
    });
  });

  group('device copy', () {
    test('a start without network serves the saved copy, and the next start online confirms it without a download', () async {
      final storage = MemoryStorage();
      final edge = FakeEdge()..publish({'en': en, 'tr': tr});
      await make(edge, storage: storage).start();
      edge.offline = true;
      final warnings = <String>[];
      final offline = make(edge, storage: storage, warnings: warnings);
      await offline.start();
      expect(offline.t('nav.home'), 'Ana sayfa');
      expect(offline.error, isNull);
      expect(warnings, hasLength(1));
      edge.offline = false;
      edge.requests.clear();
      final online = make(edge, storage: storage);
      await online.start();
      expect(online.t('nav.home'), 'Ana sayfa');
      expect(edge.fileRequests, isEmpty, reason: 'same version: the saved copy is used');
    });

    test('a saved copy that does not match the saved manifest is ignored', () async {
      final storage = MemoryStorage();
      final edge = FakeEdge()..publish({'en': en, 'tr': tr});
      await make(edge, storage: storage).start();
      storage.values['lefine:$app:tr'] = jsonEncode({'stamp': 'other', 'texts': tr});
      edge.offline = true;
      final s = make(edge, storage: storage);
      await s.start();
      expect(s.t('nav.home'), 'Home', reason: 'tr refused, en (source) still verified');
    });
  });
}
