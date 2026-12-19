import 'package:lefine_flutter/lefine_flutter.dart';

import 'fake_edge.dart';

const platform = AnalyticsPlatform(env: 'android', os: 'android', appVersion: '2.4.1', device: 'phone', locale: 'pt-BR');

final en = <String, Object?>{
  'nav': {'home': 'Home', 'settings': 'Settings'},
  'files': {'count': '{n, plural, one {# file} other {# files}}'},
  'only': {'source': 'Only in English'},
};
final tr = <String, Object?>{
  'nav': {'home': 'Ana sayfa', 'settings': 'Ayarlar'},
  'files': {'count': '{n, plural, other {# dosya}}'},
};
final pt = <String, Object?>{
  'nav': {'home': 'Início', 'settings': 'Configurações'},
};

LefineStrings make(FakeEdge edge,
    {String locale = 'tr',
    LefineStorage? storage,
    Map<String, Map<String, Object?>> bundled = const {},
    LefineAnalyticsConfig? analytics = const LefineAnalyticsConfig(flushEvery: Duration(hours: 1), sendInDebugMode: true),
    List<String>? warnings}) {
  return LefineStrings(
    LefineConfig(workspaceId: ws, appId: app, cdn: Uri.parse(edge.host), storage: storage, bundled: bundled, analytics: analytics),
    locale: locale,
    client: edge.client,
    platform: platform,
    warn: (m) => warnings?.add(m),
  );
}
