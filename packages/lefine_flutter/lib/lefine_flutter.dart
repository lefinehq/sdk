/// Texts from the Lefine edge for Flutter apps: verified downloads, a device copy for offline starts, ICU plurals and
/// selects, and anonymous missing-key reports to the app's own edge.
library;

export 'src/analytics.dart' show AnalyticsPlatform, LefineAnalytics, LefineAnalyticsConfig, LoadCache, LoadSource;
export 'src/config.dart' show LefineConfig, defaultCdn;
export 'src/format.dart' show formatMessage;
export 'src/loader.dart' show LefineEdgeUnreachable, LefineIntegrityError, LoadedLocale;
export 'src/locale.dart' show cdnLocale, localeChain;
export 'src/manifest.dart' show LefineLanguage, LefineManifest;
export 'src/platform.dart' show detectLocale, detectPlatform;
export 'src/plural.dart' show pluralCategory;
export 'src/scope.dart' show LefineContext, LefineScope;
export 'src/storage.dart' show LefineStorage, MemoryStorage;
export 'src/strings.dart' show LefineStrings;
export 'src/version.dart' show lefineSdkVersion;
