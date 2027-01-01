import 'package:flutter/foundation.dart';

import 'analytics.dart';

/// The device's first preferred language (`pt-BR`), else `en`. Never throws.
String detectLocale() {
  try {
    final locales = PlatformDispatcher.instance.locales;
    return locales.isEmpty ? 'en' : locales.first.toLanguageTag();
  } catch (_) {
    return 'en';
  }
}

/// Where the app runs: the edge's `env` (`ios`, `android`, `macos`, `browser`), the OS family, the device class from
/// the first view's size, and the device language. The app's version comes from the app ([appVersion]); the package reads
/// no package info itself. Never throws.
AnalyticsPlatform detectPlatform({String? appVersion}) {
  String? env, os, device;
  try {
    if (kIsWeb) {
      env = 'browser';
      os = 'web';
      device = 'desktop';
    } else {
      switch (defaultTargetPlatform) {
        case TargetPlatform.android:
          env = 'android';
          os = 'android';
        case TargetPlatform.iOS:
          env = 'ios';
          os = 'ios';
        case TargetPlatform.macOS:
          env = 'macos';
          os = 'macos';
          device = 'desktop';
        case TargetPlatform.windows || TargetPlatform.linux:
          device = 'desktop';
        case TargetPlatform.fuchsia:
          break;
      }
      if (device == null) {
        final views = PlatformDispatcher.instance.views;
        if (views.isNotEmpty) {
          final v = views.first;
          final shortest = v.physicalSize.shortestSide / v.devicePixelRatio;
          device = shortest == 0 ? null : (shortest >= 600 ? 'tablet' : 'phone');
        }
      }
    }
  } catch (_) {
    // a host that cannot say: nothing is sent for it
  }
  String? locale;
  try {
    final l = PlatformDispatcher.instance.locale;
    locale = l.toLanguageTag();
  } catch (_) {}
  return AnalyticsPlatform(env: env, os: os, appVersion: appVersion, device: device, locale: locale);
}
