import 'analytics.dart';
import 'storage.dart';

/// The production edge. Set [LefineConfig.cdn] for a local or staging one.
final defaultCdn = Uri.parse('https://cdn.lefine.ai');

final _workspaceId = RegExp(r'^ws_[a-z0-9]{3,64}$');
final _appId = RegExp(r'^app_[a-z0-9]{3,64}$');

/// One app in Lefine: where its texts come from and what the SDK may keep and report.
class LefineConfig {
  /// Throws [ArgumentError] when [workspaceId] or [appId] is not an id (`ws_...`, `app_...`; Lefine: Settings, App).
  LefineConfig({
    required this.workspaceId,
    required this.appId,
    Uri? cdn,
    this.storage,
    this.bundled = const {},
    this.analytics = const LefineAnalyticsConfig(),
    this.manifestTtl = const Duration(seconds: 60),
    this.timeout = const Duration(seconds: 10),
    this.foregroundCheckEvery = const Duration(minutes: 15),
  }) : cdn = cdn ?? defaultCdn {
    if (!_workspaceId.hasMatch(workspaceId)) {
      throw ArgumentError.value(workspaceId, 'workspaceId', "must be the workspace's id (ws_...), not its name");
    }
    if (!_appId.hasMatch(appId)) {
      throw ArgumentError.value(appId, 'appId', "must be the app's id (app_...), not its name");
    }
  }

  /// The workspace's id, `ws_...`.
  final String workspaceId;

  /// The app's id, `app_...`.
  final String appId;

  /// The edge: `https://cdn.lefine.ai` unless set. Analytics go to this edge too (`{cdn}/v1/sdk/events`).
  final Uri cdn;

  /// Keeps the last verified manifest and files on the device, for a start without network. Null: memory only.
  final LefineStorage? storage;

  /// Texts shipped inside the app, per locale (`{'en': {'nav': {'home': 'Home'}}}`): used when the edge has no text for a
  /// key, after the source language, and before the key itself.
  final Map<String, Map<String, Object?>> bundled;

  /// Anonymous analytics (see README, Privacy). Null turns all of it off; the manifest request then carries nothing extra.
  final LefineAnalyticsConfig? analytics;

  /// How long the manifest is trusted before it is asked for again. Default 60 s.
  final Duration manifestTtl;

  /// Per request. Default 10 s.
  final Duration timeout;

  /// The least time between two checks when the app comes back to the foreground. Default 15 min.
  final Duration foregroundCheckEvery;

  /// `{cdn}/{workspaceId}/{appId}`, the app's folder on the edge.
  Uri get appBase {
    var base = cdn.toString();
    while (base.endsWith('/')) {
      base = base.substring(0, base.length - 1);
    }
    return Uri.parse('$base/$workspaceId/$appId');
  }
}
