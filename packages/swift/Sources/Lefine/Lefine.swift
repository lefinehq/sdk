import CryptoKit
import Foundation
import Observation

/// The version this source reports to the edge (`?sdk=swift/<version>`).
public let lefineSDKVersion = "0.1.0"

/// What one `refresh` did.
public enum LefineRefreshResult: Equatable, Sendable {
    /// The active locale changed: new verified texts are on disk and in memory.
    case updated(locale: String)
    /// The edge said nothing changed (304), or the file we hold is the live one.
    case unchanged
    /// The app was taken offline in Lefine. Cached copies were dropped; lookups use the fallback bundle.
    case unpublished
    /// Not asked: an app extension (only the app fetches), or the 15-minute throttle / failure back-off.
    case skipped(String)
    /// No network, an edge error, or a download that failed its checks. The last verified copy stays in use.
    case failed(String)
}

/// Settings for one Lefine app.
public struct LefineConfig: Sendable {
    /// The workspace's id in Lefine (`ws_...`): the first part of every edge path.
    public var workspaceId: String
    /// The app's id in Lefine (`app_...`).
    public var appId: String
    /// An App Group shared by the app and its extensions. The app writes the cache there; extensions only read it.
    /// Nil: the process's own Caches folder (an extension then sees nothing the app fetched).
    public var appGroup: String?
    /// Where a miss is looked up: the app's own compiled `Localizable.xcstrings`.
    public var fallbackBundle: Bundle
    public var cdn: URL
    /// Overrides the cache folder (tests). Nil: from `appGroup`.
    public var cacheDirectory: URL?
    /// Nil: fetch only in the app, never in an `.appex`. Set to force either way (tests).
    public var canFetch: Bool?
    public var timeout: TimeInterval
    /// The least time between two manifest checks. `refresh(force: true)` ignores it.
    public var throttle: TimeInterval
    /// Anonymous analytics: which keys had no text in which language, load timing, fallbacks, and OS / app version / device
    /// class / language on the manifest request. No device id, no user id, no IP; batched at most once a minute.
    /// `nil` turns all of it off (the manifest request then carries nothing extra). Extensions never touch the network:
    /// they count into the App Group and the app sends. See the README privacy section and PrivacyInfo.xcprivacy.
    public var analytics: LefineAnalyticsConfig?

    public init(workspaceId: String, appId: String, appGroup: String? = nil, fallbackBundle: Bundle = .main,
                cdn: URL = URL(string: "https://cdn.lefine.ai")!, cacheDirectory: URL? = nil,
                canFetch: Bool? = nil, timeout: TimeInterval = 10, throttle: TimeInterval = 15 * 60,
                analytics: LefineAnalyticsConfig? = LefineAnalyticsConfig()) {
        self.workspaceId = workspaceId
        self.appId = appId
        self.appGroup = appGroup
        self.fallbackBundle = fallbackBundle
        self.cdn = cdn
        self.cacheDirectory = cacheDirectory
        self.canFetch = canFetch
        self.timeout = timeout
        self.throttle = throttle
        self.analytics = analytics
    }
}

/// Texts from the Lefine edge for one app. Lookups are synchronous and never touch the network: the verified copy
/// from the edge (in the App Group), then the fallback bundle (`Bundle.main`'s compiled String Catalog), then the key.
/// No swizzling: lookups go through this store, or through `bundle()` with Apple's own APIs.
///
/// SwiftUI views that read it (`Text(lefine:)`) render again when a new release lands or `locale` changes.
@MainActor
@Observable
public final class LefineStore {
    public let config: LefineConfig
    /// The locale lookups use. Defaults to the user's first preferred language; set it for an in-app language picker.
    public var locale: String
    /// Goes up by one each time the texts in memory change.
    public private(set) var generation = 0

    @ObservationIgnored private let cache: DiskCache
    @ObservationIgnored private let session: URLSession
    @ObservationIgnored private var remote: [String: Texts?] = [:]
    @ObservationIgnored private var source: String?
    @ObservationIgnored private var running: Task<LefineRefreshResult, Never>?
    @ObservationIgnored private var lastCheck: Date?
    @ObservationIgnored private var failures = 0
    @ObservationIgnored private var listeners: [UUID: AsyncStream<LefineRefreshResult>.Continuation] = [:]
    /// The analytics recorder; nil when `config.analytics` is nil.
    @ObservationIgnored let analytics: LefineAnalytics?
    @ObservationIgnored nonisolated let platform: AnalyticsPlatform?
    @ObservationIgnored private var flushTask: Task<Void, Never>?

    public init(_ config: LefineConfig, locale: String? = nil, session: URLSession = .shared) {
        precondition(matches(workspaceIdPattern, config.workspaceId), "Lefine: workspaceId must be the workspace's id (ws_...)")
        precondition(matches(appIdPattern, config.appId), "Lefine: appId must be the app's id (app_...)")
        self.config = config
        self.session = session
        self.locale = locale ?? Locale.preferredLanguages.first ?? "en"
        self.cache = DiskCache(directory: config.cacheDirectory ?? DiskCache.directory(appId: config.appId, appGroup: config.appGroup))
        let canFetch = config.canFetch ?? (Bundle.main.bundleURL.pathExtension != "appex")
        if var options = config.analytics {
            // Events go to the edge the texts come from: an app on a local or staging `cdn` never reports to production.
            options.endpoint = options.eventsURL(on: config.cdn)
            let platform = AnalyticsPlatform.detect(appVersion: options.appVersion)
            self.platform = platform
            let sender: LefineAnalytics.Sender = { request in
                do {
                    let (_, response) = try await session.data(for: request)
                    let http = response as? HTTPURLResponse
                    return .init(status: http?.statusCode ?? 0, retryAfter: http?.value(forHTTPHeaderField: "Retry-After").flatMap { TimeInterval($0) })
                } catch let error as URLError where [.notConnectedToInternet, .networkConnectionLost, .dataNotAllowed].contains(error.code) {
                    return .init(status: 0, retryAfter: nil, offline: true)
                } catch {
                    return .init(status: 0, retryAfter: nil)
                }
            }
            let recorder = LefineAnalytics(config: options, workspaceId: config.workspaceId, appId: config.appId, platform: platform,
                                           canSend: canFetch, queueDirectory: cache.directory, send: canFetch ? sender : nil)
            // The switches of the manifest from the last launch apply from the first lookup.
            recorder.setPolicy(cache.readManifest()?.manifest?.analytics)
            self.analytics = recorder
            if canFetch { Self.flushWhenLeavingForeground(recorder) }
        } else {
            self.analytics = nil
            self.platform = nil
        }
    }

    /// Flush when the app goes to the background (iOS) or loses focus (macOS). By name, so no UIKit/AppKit import is needed.
    private static func flushWhenLeavingForeground(_ recorder: LefineAnalytics) {
        for name in ["UIApplicationDidEnterBackgroundNotification", "NSApplicationDidResignActiveNotification"] {
            NotificationCenter.default.addObserver(forName: Notification.Name(name), object: nil, queue: nil) { [weak recorder] _ in
                guard let recorder else { return }
                Task { await recorder.flush(final: true) }
            }
        }
    }

    /// Sends the analytics that wait, if the one-a-minute rule and the backoff allow it. Does nothing in an extension or when off.
    public func flushAnalytics() async {
        await flushTask?.value
        await analytics?.flush(final: true)
    }

    /// Stops analytics for this launch and drops what waits. Keeping a user's choice across launches is the app's job: pass `analytics: nil`.
    public func stopAnalytics() { analytics?.stop() }

    // MARK: Lookup

    /// The text for (table, key), with Apple placeholders filled from `args` (`%@`, `%lld`, `%1$@`).
    public func string(_ key: String, table: String = "Localizable", locale: String? = nil, _ args: CVarArg...) -> String {
        resolve(key, table: table, locale: locale ?? self.locale, count: nil, args: args)
    }

    /// A plural text for `count`: an ICU `{count, plural, ...}` from the edge, or the bundle's `.stringsdict` form.
    /// `count` is the first format argument, so `%lld` in the chosen form is the count; `args` follow it.
    public func string(_ key: String, table: String = "Localizable", count: Int, locale: String? = nil, _ args: CVarArg...) -> String {
        resolve(key, table: table, locale: locale ?? self.locale, count: count, args: args)
    }

    /// The raw text from the edge's copy, unformatted, or nil (then the fallback bundle applies).
    public func remoteText(_ key: String, table: String = "Localizable", locale: String? = nil) -> String? {
        remoteLookup(key, table: table, locale: locale ?? self.locale)?.text
    }

    /// The edge's text and the locale of the file it came from.
    private func remoteLookup(_ key: String, table: String, locale: String) -> (text: String, locale: String)? {
        _ = generation
        for loc in chain(locale) {
            if let s = remoteTexts(loc)?.text(key, table: table) { return (s, loc) }
        }
        return nil
    }

    func resolve(_ key: String, table: String, locale: String, count: Int?, args: [CVarArg]) -> String {
        let loc = cdnLocale(locale)
        let formatArgs: [CVarArg] = (count.map { [$0] } ?? []) + args
        var text: String
        var served: String?
        if let remote = remoteLookup(key, table: table, locale: loc) {
            text = remote.text
            served = remote.locale
            if let count, ICU.hasPlural(text) { text = ICU.resolvePlurals(text, count: count, locale: loc) }
        } else if let fallback = fallbackText(key, table: table, locale: loc) {
            text = fallback.text
            served = fallback.locale
        } else {
            text = key
        }
        noteLookup(key, table: table, asked: loc, served: served)
        return formatArgs.isEmpty ? text : String(format: text, locale: Locale(identifier: loc), arguments: formatArgs)
    }

    /// `Bundle.main`'s compiled catalog: the `.lproj` for the locale chain, then the bundle's own development language.
    /// What a lookup says to the analytics: nothing found at all, or found only in a language outside the one asked for (the
    /// source language), is a missing key for `asked` (and the second is a fallback). A parent language (`pt-br` → `pt`) is not.
    /// One synchronous write into a queue: it never calls back into the store, so it cannot change a result or cause a render.
    private func noteLookup(_ key: String, table: String, asked: String, served: String?) {
        guard let analytics else { return }
        if let served, localeChain(asked).contains(served) { return }
        analytics.missingKey(table: table, key: key, locale: asked)
        if let served { analytics.fallback(from: asked, to: served) }
    }

    private func fallbackText(_ key: String, table: String, locale: String) -> (text: String, locale: String)? {
        let bundle = config.fallbackBundle
        let miss = "\u{1}lefine-miss\u{1}"
        let byLower = Dictionary(bundle.localizations.map { (cdnLocale($0), $0) }, uniquingKeysWith: { a, _ in a })
        for loc in chain(locale) {
            guard let name = byLower[loc], let path = bundle.path(forResource: name, ofType: "lproj"), let lproj = Bundle(path: path) else { continue }
            let s = lproj.localizedString(forKey: key, value: miss, table: table)
            if s != miss { return (s, loc) }
        }
        let s = bundle.localizedString(forKey: key, value: miss, table: table)
        return s == miss ? nil : (s, sourceLocale())
    }

    /// Exact, language+script, language (script-aware), then the app's source language.
    private func chain(_ locale: String) -> [String] {
        var out = localeChain(locale)
        for l in localeChain(sourceLocale()) where !out.contains(l) { out.append(l) }
        // A locale becomes a file name: only `en`, `pt-br`, ... (never `../x`).
        return out.filter { matches(localePattern, $0) }
    }

    private func sourceLocale() -> String {
        if let source { return source }
        let s = cdnLocale(cache.readManifest()?.manifest?.sourceLanguage ?? config.fallbackBundle.developmentLocalization ?? "en")
        source = s
        return s
    }

    private func remoteTexts(_ locale: String) -> Texts? {
        if let hit = remote[locale] { return hit }
        let started = DispatchTime.now().uptimeNanoseconds
        let texts = cache.readLocale(locale).flatMap { Texts(json: $0.data) }
        remote[locale] = .some(texts)
        // A copy read from the device (the first time this launch), or the active language answered from the app's bundle.
        if texts != nil {
            analytics?.load(locale: locale, ms: Double(DispatchTime.now().uptimeNanoseconds - started) / 1e6, cache: .hit, source: .cache)
        } else if locale == cdnLocale(self.locale) {
            analytics?.load(locale: locale, ms: 0, cache: .miss, source: .bundle)
        }
        return texts
    }

    // MARK: Apple APIs

    /// A `.lproj` bundle with the edge's texts for `locale` (default: `self.locale`), for Apple's own APIs:
    /// `Text("Hello", bundle: store.bundle())`, `String(localized: "Hello", bundle: store.bundle())`.
    /// `fallbackBundle` before the app has fetched a release. Each release is its own folder, because a `Bundle`
    /// never re-reads a file it has loaded (spike, 2026-12-05).
    public func bundle(locale: String? = nil) -> Bundle {
        _ = generation
        for loc in chain(locale ?? self.locale) {
            guard let saved = cache.readLocale(loc) else { continue }
            let url = BundleWriter.lprojURL(cache: cache.directory, locale: loc, stamp: saved.stamp)
            if let b = Bundle(url: url) { return b }
        }
        return config.fallbackBundle
    }

    // MARK: Updates

    /// Each refresh result that changed the texts, for non-UI code. Views re-render through observation instead.
    public func updates() -> AsyncStream<LefineRefreshResult> {
        AsyncStream { continuation in
            let id = UUID()
            listeners[id] = continuation
            continuation.onTermination = { [weak self] _ in Task { @MainActor in self?.listeners[id] = nil } }
        }
    }

    /// Forgets what is in memory so the next lookup reads the cache again: for an extension, on each appearance, to
    /// pick up a release the app fetched meanwhile.
    public func reload() {
        analytics?.persistExtensionCounts()
        remote.removeAll()
        source = nil
        generation += 1
    }

    // MARK: Refresh (the app only)

    private var fetchAllowed: Bool {
        config.canFetch ?? (Bundle.main.bundleURL.pathExtension != "appex")
    }

    /// Asks the edge for the manifest (If-None-Match), then downloads the active locale if its release changed,
    /// checks its sha256 and key count, and swaps it in. At most every `throttle` seconds unless `force`; backs off
    /// after failures. Never throws: a failure keeps the last verified copy. Extensions never fetch.
    @discardableResult
    public func refresh(force: Bool = false) async -> LefineRefreshResult {
        guard fetchAllowed else { return .skipped("app extensions read the cache; only the app fetches") }
        if let running { return await running.value }
        if !force, let last = lastCheck {
            let wait = failures == 0 ? config.throttle : min(config.throttle, 30 * pow(2, Double(failures - 1)))
            let since = Date().timeIntervalSince(last)
            if since < wait { return .skipped("checked \(Int(since))s ago") }
        }
        let task = Task { await self.runRefresh() }
        running = task
        let result = await task.value
        running = nil
        lastCheck = Date()
        // The app sends what it counted (and what its extensions counted); the recorder keeps the one-a-minute rule. Never awaited here.
        if let analytics { flushTask = Task { await analytics.flush() } }
        if case .failed = result { failures += 1 } else { failures = 0 }
        switch result {
        case .updated, .unpublished: for l in listeners.values { l.yield(result) }
        default: break
        }
        return result
    }

    private func runRefresh() async -> LefineRefreshResult {
        let saved = cache.readManifest()
        var request = URLRequest(url: manifestURL(revision: saved?.manifest?.revision), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: config.timeout)
        if let etag = saved?.etag, saved?.manifest != nil { request.setValue(etag, forHTTPHeaderField: "If-None-Match") }

        let manifest: Manifest
        do {
            let (data, response) = try await session.data(for: request)
            let http = response as? HTTPURLResponse
            let status = http?.statusCode ?? 0
            if status == 304, let held = saved?.manifest {
                manifest = held
                analytics?.setPolicy(held.analytics)
            } else if status == 404, isUnpublished(data) {
                cache.removeLocales()
                cache.writeManifest(.init(manifest: nil, etag: nil, unpublished: true))
                reload()
                return .unpublished
            } else if status == 200 {
                guard let fresh = try? JSONDecoder().decode(Manifest.self, from: data) else { return .failed("the manifest is not valid JSON") }
                if let held = saved?.manifest, let have = held.revision, let got = fresh.revision, got < have {
                    manifest = held // An older copy from a cache on the way: keep ours.
                } else {
                    manifest = fresh
                    analytics?.setPolicy(fresh.analytics)
                    cache.writeManifest(.init(manifest: fresh, etag: http?.value(forHTTPHeaderField: "ETag"), unpublished: nil))
                    source = nil
                }
            } else {
                return .failed("manifest \(status)")
            }
        } catch {
            return .failed(error.localizedDescription)
        }

        // Only the active locale: the first of its chain the app has. The rest come from the fallback bundle.
        guard let locale = chain(self.locale).first(where: { manifest.files?[$0] != nil }), let entry = manifest.files?[locale] else { return .unchanged }
        guard let version = entry.version, matches(versionPattern, version), let sha = entry.sha256, let keyCount = entry.keyCount else {
            return .failed("\(locale): the manifest entry is incomplete")
        }
        let stamp = "\(version):\(sha)"
        if cache.readLocale(locale)?.stamp == stamp { return .unchanged }
        let downloadStarted = DispatchTime.now().uptimeNanoseconds
        do {
            let req = URLRequest(url: fileURL(version: version, locale: locale), timeoutInterval: config.timeout)
            let (data, response) = try await session.data(for: req)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard status == 200 else { return .failed("\(locale): \(status)") }
            guard sha256Hex(data) == sha.lowercased() else { return .failed("\(locale): sha256 does not match") }
            guard let texts = Texts(json: data), keyCount > 0, texts.keyCount == keyCount else { return .failed("\(locale): key count does not match") }
            // Validate, write the bundle, then swap: a reader sees the old release or the new one, never half.
            try BundleWriter.write(cache: cache.directory, locale: locale, stamp: stamp, texts: texts, fallback: nil)
            cache.writeLocale(locale, data: data, stamp: stamp)
            BundleWriter.prune(cache: cache.directory, locale: locale, keep: stamp)
            remote[locale] = .some(texts)
            generation += 1
            analytics?.load(locale: locale, ms: Double(DispatchTime.now().uptimeNanoseconds - downloadStarted) / 1e6, cache: .miss, source: .network)
            return .updated(locale: locale)
        } catch {
            return .failed("\(locale): \(error.localizedDescription)")
        }
    }

    /// `{cdn}/{workspaceId}/{appId}/manifest.json?sdk=swift/0.1.0&env=ios&rev=3&os=ios/18&app=2.4.1&dev=phone&loc=pt-BR` (the last four
    /// only with analytics on). Only the manifest carries the query;
    /// it is what the edge counts per SDK and platform.
    nonisolated func manifestURL(revision: Int?) -> URL {
        var c = URLComponents(url: appRoot.appendingPathComponent("manifest.json"), resolvingAgainstBaseURL: false)!
        var q = [URLQueryItem(name: "sdk", value: "swift/\(lefineSDKVersion)"), URLQueryItem(name: "env", value: platformEnv)]
        if let revision { q.append(URLQueryItem(name: "rev", value: String(revision))) }
        // os, app version, device class and device language: only when analytics are on.
        q.append(contentsOf: platform?.queryItems ?? [])
        c.queryItems = q
        return c.url!
    }

    nonisolated private var appRoot: URL {
        config.cdn.appendingPathComponent(config.workspaceId).appendingPathComponent(config.appId)
    }

    /// `{cdn}/{workspaceId}/{appId}/v/{version}/{locale}/translations.json`: the immutable versioned file, built here (never taken from the manifest's url).
    nonisolated func fileURL(version: String, locale: String) -> URL {
        appRoot.appendingPathComponent("v").appendingPathComponent(version)
            .appendingPathComponent(locale).appendingPathComponent("translations.json")
    }
}

// The edge's `env` value. Mac Catalyst is a Mac app, so it reports `macos`.
#if targetEnvironment(macCatalyst)
let platformEnv = "macos"
#elseif os(iOS)
let platformEnv = "ios"
#elseif os(macOS)
let platformEnv = "macos"
#else
let platformEnv = "server"
#endif

private func isUnpublished(_ data: Data) -> Bool {
    ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["error"] as? String == "unpublished"
}

private func sha256Hex(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

// MARK: - Shared store

/// One app per process: `Lefine.configure(...)` once at launch, then `Text(lefine: "key")` or `Lefine.string(...)`.
@MainActor
public enum Lefine {
    public private(set) static var store: LefineStore?

    @discardableResult
    public static func configure(_ config: LefineConfig, locale: String? = nil, session: URLSession = .shared) -> LefineStore {
        let s = LefineStore(config, locale: locale, session: session)
        store = s
        return s
    }

    /// The text; before `configure`, `Bundle.main`'s, else the key.
    public static func string(_ key: String, table: String = "Localizable", _ args: CVarArg...) -> String {
        if let store { return store.resolve(key, table: table, locale: store.locale, count: nil, args: args) }
        let s = Bundle.main.localizedString(forKey: key, value: key, table: table)
        return args.isEmpty ? s : String(format: s, arguments: args)
    }

    /// The bundle for Apple's APIs (`Text("Hello", bundle: Lefine.bundle)`); `Bundle.main` before `configure`.
    public static var bundle: Bundle { store?.bundle() ?? .main }
}
