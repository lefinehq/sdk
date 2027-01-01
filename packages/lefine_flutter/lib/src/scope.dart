import 'dart:async';

import 'package:flutter/widgets.dart';

import 'strings.dart';

/// Puts a [LefineStrings] above the app. Widgets that read it (`context.t('nav.home')`) rebuild when a new release lands or
/// the locale changes. It also follows the app's lifecycle: going to the background sends the analytics that wait, and
/// coming back asks the edge for a new release (at most once per `foregroundCheckEvery`, default 15 min).
///
/// It does not call `start()`: call it once at launch (`unawaited(strings.start())`), so the first frame never waits.
class LefineScope extends StatefulWidget {
  const LefineScope({super.key, required this.strings, required this.child});

  final LefineStrings strings;
  final Widget child;

  /// The nearest [LefineStrings]; the caller rebuilds when it changes. Throws when there is no [LefineScope] above.
  static LefineStrings of(BuildContext context) {
    final scope = context.dependOnInheritedWidgetOfExactType<_LefineInherited>();
    assert(scope != null, 'No LefineScope above this widget. Wrap the app in LefineScope(strings: ..., child: ...).');
    return scope!.notifier!;
  }

  /// The nearest [LefineStrings] without depending on it (for callbacks), or null.
  static LefineStrings? maybeRead(BuildContext context) =>
      context.getInheritedWidgetOfExactType<_LefineInherited>()?.notifier;

  @override
  State<LefineScope> createState() => _LefineScopeState();
}

class _LefineScopeState extends State<LefineScope> with WidgetsBindingObserver {
  DateTime _lastCheck = DateTime.now();

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final strings = widget.strings;
    if (state == AppLifecycleState.paused || state == AppLifecycleState.hidden) {
      unawaited(strings.flushAnalytics(leaving: true));
    } else if (state == AppLifecycleState.resumed) {
      final now = DateTime.now();
      if (now.difference(_lastCheck) >= strings.config.foregroundCheckEvery) {
        _lastCheck = now;
        unawaited(strings.refresh());
      }
    }
  }

  @override
  Widget build(BuildContext context) => _LefineInherited(notifier: widget.strings, child: widget.child);
}

class _LefineInherited extends InheritedNotifier<LefineStrings> {
  const _LefineInherited({required super.notifier, required super.child});
}

/// `context.t('nav.home')` and `context.lefine` under a [LefineScope].
extension LefineContext on BuildContext {
  /// The nearest [LefineStrings]; this widget rebuilds when it changes.
  LefineStrings get lefine => LefineScope.of(this);

  /// The text for [key] in the current locale (see [LefineStrings.t]); this widget rebuilds when it changes.
  String t(String key, {Map<String, Object?> args = const {}, String? namespace}) =>
      LefineScope.of(this).t(key, args: args, namespace: namespace);
}
