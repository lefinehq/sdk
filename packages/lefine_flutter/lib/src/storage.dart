/// Where the app keeps the last verified manifest and language files between launches, for a start without network.
/// Two async calls, so any store fits; the package depends on none. With `shared_preferences`:
///
/// ```dart
/// class PrefsStorage implements LefineStorage {
///   PrefsStorage(this.prefs);
///   final SharedPreferencesAsync prefs;
///   @override
///   Future<String?> read(String key) => prefs.getString(key);
///   @override
///   Future<void> write(String key, String? value) => value == null ? prefs.remove(key) : prefs.setString(key, value);
/// }
/// ```
///
/// Errors are ignored: it is a cache. Only verified texts are written, and what is read is checked again.
abstract interface class LefineStorage {
  Future<String?> read(String key);

  /// `null` removes the key.
  Future<void> write(String key, String? value);
}

/// Keeps everything in memory (tests, or an app that wants no device copy).
class MemoryStorage implements LefineStorage {
  final Map<String, String> values = {};

  @override
  Future<String?> read(String key) async => values[key];

  @override
  Future<void> write(String key, String? value) async {
    if (value == null) {
      values.remove(key);
    } else {
      values[key] = value;
    }
  }
}
