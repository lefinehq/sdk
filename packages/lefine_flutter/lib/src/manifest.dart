/// One language the app publishes, as the manifest lists it.
class LefineLanguage {
  const LefineLanguage({required this.code, this.name, this.nativeName, this.isSource = false, this.flagUrl});

  /// As the edge spells it: `de`, `pt-br`.
  final String code;
  final String? name;
  final String? nativeName;
  final bool isSource;
  final String? flagUrl;

  static LefineLanguage? fromJson(Object? json) {
    if (json is! Map || json['code'] is! String) return null;
    return LefineLanguage(
      code: (json['code'] as String).toLowerCase(),
      name: json['name'] is String ? json['name'] as String : null,
      nativeName: json['nativeName'] is String ? json['nativeName'] as String : null,
      isSource: json['isSource'] == true,
      flagUrl: json['flagUrl'] is String ? json['flagUrl'] as String : null,
    );
  }

  Map<String, Object?> toJson() =>
      {'code': code, 'name': name, 'nativeName': nativeName, 'isSource': isSource, 'flagUrl': flagUrl};

  @override
  String toString() => 'LefineLanguage($code)';
}

/// A language's published file: `{cdn}/{ws}/{app}/v/{version}/{locale}/translations.json`, checked against [sha256] and [keyCount].
class ManifestFile {
  const ManifestFile({required this.version, required this.sha256, required this.keyCount});
  final String version;
  final String sha256;
  final int keyCount;

  /// `version:sha256`: changes only when the file's bytes change.
  String get stamp => '$version:$sha256';

  static final _version = RegExp(r'^[a-z0-9]{6,12}-[a-z0-9]{4,12}$');
  static final _sha = RegExp(r'^[0-9a-f]{64}$');

  /// Null when the entry is not one the SDK may download (a version or hash in another shape).
  static ManifestFile? fromJson(Object? json) {
    if (json is! Map) return null;
    final v = json['version'], s = json['sha256'], k = json['keyCount'];
    if (v is! String || !_version.hasMatch(v) || s is! String || !_sha.hasMatch(s) || k is! int) return null;
    return ManifestFile(version: v, sha256: s, keyCount: k);
  }

  Map<String, Object?> toJson() => {'version': version, 'sha256': sha256, 'keyCount': keyCount};
}

/// What the manifest's `analytics` field says; absent means all on.
class AnalyticsPolicy {
  const AnalyticsPolicy({this.enabled, this.missingKeys, this.perf});
  final bool? enabled;
  final bool? missingKeys;
  final bool? perf;

  static AnalyticsPolicy? fromJson(Object? json) {
    if (json is! Map) return null;
    bool? b(Object? v) => v is bool ? v : null;
    return AnalyticsPolicy(enabled: b(json['enabled']), missingKeys: b(json['missingKeys']), perf: b(json['perf']));
  }
}

/// The app's manifest: which languages are published and the file of each.
class LefineManifest {
  const LefineManifest({
    required this.languages,
    required this.files,
    this.sourceLanguage,
    this.revision,
    this.analytics,
    required this.raw,
  });

  final List<LefineLanguage> languages;
  final Map<String, ManifestFile> files;
  final String? sourceLanguage;
  final int? revision;
  final AnalyticsPolicy? analytics;

  /// The JSON as served, kept for the device copy.
  final Map<String, Object?> raw;

  /// The source language: `sourceLanguage`, else the language marked `isSource`.
  String? get source =>
      sourceLanguage?.toLowerCase() ?? languages.where((l) => l.isSource).map((l) => l.code).firstOrNull;

  /// Null when [json] is not a manifest (no `languages` list).
  static LefineManifest? fromJson(Object? json) {
    if (json is! Map<String, Object?> || json['languages'] is! List) return null;
    final files = <String, ManifestFile>{};
    final rawFiles = json['files'];
    if (rawFiles is Map) {
      for (final MapEntry(:key, :value) in rawFiles.entries) {
        final f = ManifestFile.fromJson(value);
        if (key is String && f != null) files[key.toLowerCase()] = f;
      }
    }
    return LefineManifest(
      languages: (json['languages'] as List).map(LefineLanguage.fromJson).whereType<LefineLanguage>().toList(),
      files: files,
      sourceLanguage: json['sourceLanguage'] is String ? json['sourceLanguage'] as String : null,
      revision: json['revision'] is int ? json['revision'] as int : null,
      analytics: AnalyticsPolicy.fromJson(json['analytics']),
      raw: json,
    );
  }
}
