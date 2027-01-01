import 'dart:io';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lefine_flutter/lefine_flutter.dart';

import 'fake_edge.dart';
import 'support.dart';

void main() {
  testWidgets('context.t rebuilds when the locale changes; leaving the foreground flushes analytics', (tester) async {
    final edge = FakeEdge()..publish({'en': en, 'tr': tr});
    final strings = make(edge, locale: 'en');
    await tester.runAsync(strings.start);
    await tester.pumpWidget(LefineScope(
      strings: strings,
      child: Directionality(
        textDirection: TextDirection.ltr,
        child: Builder(builder: (context) => Text(context.t('nav.home'))),
      ),
    ));
    expect(find.text('Home'), findsOneWidget);
    await tester.runAsync(() => strings.setLocale('tr'));
    await tester.pump();
    expect(find.text('Ana sayfa'), findsOneWidget);

    strings.t('nope.missing');
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    await tester.pump();
    expect(edge.eventRequests, hasLength(1));
    strings.dispose();
  });

  test('lefineSdkVersion is the version in pubspec.yaml', () {
    final pubspec = File('pubspec.yaml').readAsStringSync();
    expect(RegExp(r'^version: (\S+)$', multiLine: true).firstMatch(pubspec)?.group(1), lefineSdkVersion);
  });
}
