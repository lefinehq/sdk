import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:lefine_flutter/lefine_flutter.dart';

/// Against the real edge, only when asked:
///   LEFINE_LIVE_WORKSPACE=ws_... LEFINE_LIVE_APP=app_... [LEFINE_LIVE_CDN=http://localhost:8787/cdn] flutter test test/live_edge_test.dart
void main() {
  final env = Platform.environment;
  final ws = env['LEFINE_LIVE_WORKSPACE'], app = env['LEFINE_LIVE_APP'];
  test('the live edge serves a manifest and a verified file', () async {
    final strings = LefineStrings(
      LefineConfig(workspaceId: ws!, appId: app!, cdn: env['LEFINE_LIVE_CDN'] == null ? null : Uri.parse(env['LEFINE_LIVE_CDN']!), analytics: null),
      client: http.Client(),
    );
    await strings.start();
    expect(strings.error, isNull);
    expect(strings.languages, isNotEmpty);
    expect(strings.sourceLanguage, isNotNull);
    await strings.setLocale(strings.sourceLanguage!);
    expect(strings.manifest!.files[strings.sourceLanguage!], isNotNull);
  }, skip: ws == null || app == null ? 'set LEFINE_LIVE_WORKSPACE and LEFINE_LIVE_APP' : false);
}
