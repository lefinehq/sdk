import 'dart:async';

// Flutter 3.47+ moves Material to package:material_ui; this import keeps the example running on 3.22 and later.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:lefine_flutter/lefine_flutter.dart';

void main() {
  final strings = LefineStrings(LefineConfig(
    workspaceId: 'ws_example',
    appId: 'app_example',
    // Texts shipped in the app: shown when the edge has none (first launch offline).
    bundled: {
      'en': {
        'home': {'title': 'Hello', 'items': '{n, plural, =0 {No items} one {# item} other {# items}}'},
      },
    },
    analytics: const LefineAnalyticsConfig(appVersion: '1.0.0'),
  ));
  unawaited(strings.start()); // the first frame never waits for the network
  runApp(LefineScope(strings: strings, child: const App()));
}

class App extends StatelessWidget {
  const App({super.key});

  @override
  Widget build(BuildContext context) {
    final strings = context.lefine;
    return MaterialApp(
      home: Scaffold(
        appBar: AppBar(title: Text(context.t('home.title'))),
        body: Column(children: [
          Text(context.t('home.items', args: {'n': 3})),
          for (final language in strings.languages)
            TextButton(
              onPressed: () => strings.setLocale(language.code),
              child: Text(language.nativeName ?? language.code),
            ),
        ]),
      ),
    );
  }
}
