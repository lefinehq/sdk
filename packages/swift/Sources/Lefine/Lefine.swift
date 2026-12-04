import CryptoKit
import Foundation

/// The version this source reports to the edge (`?sdk=swift/<version>`).
public let lefineSDKVersion = "0.1.0"

/// What one `refresh` did.
public enum LefineRefreshResult: Equatable, Sendable {
    /// At least one locale changed: new verified texts are on disk and in memory.
    case updated(locales: [String])
    /// The edge said nothing changed (304), or the files we hold are the live ones.
    case unchanged
    /// The app was taken offline in Lefine. Cached copies were dropped; lookups use the bundled files.
    case unpublished
    /// No network, an edge error, or a download that failed its checks. The last verified copies stay in use.
    case failed(String)
}

/// Settings for one Lefine app.
public struct LefineConfig: Sendable {
    /// The app's id in Lefine (`app_...`).
    public var appId: String
    /// Used when the asked locale has no text: the app's source language. The manifest's value wins once known.
    public var sourceLocale: String
    /// An App Group id shared by the app and its extensions, so they read one cache. Nil: the process's Caches folder.
    public var appGroup: String?
    /// Where the bundled fallback files are: `<bundledPrefix><locale>.json`, e.g. `lefine-en.json`.
    public var bundle: Bundle
    public var bundledPrefix: String
    public var cdn: URL
    /// Overrides the cache folder (tests). Nil: from `appGroup`.
    public var cacheDirectory: URL?
    public var timeout: TimeInterval

    public init(appId: String, sourceLocale: String = "en", appGroup: String? = nil, bundle: Bundle = .main,
                bundledPrefix: String = "lefine-", cdn: URL = URL(string: "https://cdn.lefine.ai")!,
                cacheDirectory: URL? = nil, timeout: TimeInterval = 10) {
        self.appId = appId
        self.sourceLocale = sourceLocale
        self.appGroup = appGroup
        self.bundle = bundle
        self.bundledPrefix = bundledPrefix
        self.cdn = cdn
        self.cacheDirectory = cacheDirectory
        self.timeout = timeout
    }
}

/// Texts from the Lefine edge for one app. Lookups are synchronous and never touch the network: memory, then the
/// last verified copy on disk, then the bundled file. `refresh` is the only network call; call it at launch and when
/// the app comes to the foreground. A keyboard extension without Full Access has no network: lookups still work.
public final class LefineClient: @unchecked Sendable {
    public let config: LefineConfig
    private let cache: DiskCache
    private let session: URLSession
    private let lock = NSLock()
    /// Parsed texts per locale. `nil` value = looked for and not found, so a miss is not read from disk again.
    private var remote: [String: Texts?] = [:]
    private var bundled: [String: Texts?] = [:]
    private var source: String?
    private var refreshing: Task<LefineRefreshResult, Never>?

    public init(_ config: LefineConfig, session: URLSession = .shared) {
        precondition(matches(appIdPattern, config.appId), "Lefine: appId must be the app's id (app_...)")
        self.config = config
        self.session = session
        self.cache = DiskCache(directory: config.cacheDirectory ?? DiskCache.directory(appId: config.appId, appGroup: config.appGroup))
    }

    // MARK: Lookup

    /// The text for `key` in `locale`, or nil. Tries `pt-br`, then `pt`, then the source language.
    public func text(_ key: String, locale: String) -> String? {
        for loc in lookupChain(locale) {
            if let s = remoteTexts(loc)?.text(key) ?? bundledTexts(loc)?.text(key) { return s }
        }
        return nil
    }

    /// The text for `key`, with `{name}` placeholders filled. An unknown key returns the key itself.
    public func string(_ key: String, locale: String, _ args: [String: String] = [:]) -> String {
        interpolate(text(key, locale: locale) ?? key, args)
    }

    private func lookupChain(_ locale: String) -> [String] {
        let source = sourceLocale()
        var chain = localeChain(locale)
        for l in localeChain(source) where !chain.contains(l) { chain.append(l) }
        // A locale becomes a file name: only `en`, `pt-br`, ... (never `../x`).
        return chain.filter { matches(localePattern, $0) }
    }

    private func sourceLocale() -> String {
        lock.lock(); defer { lock.unlock() }
        if let source { return source }
        let s = cdnLocale(cache.readManifestSource() ?? config.sourceLocale)
        source = s
        return s
    }

    /// Forgets what is in memory, so the next lookup reads the disk again: for an extension after the app refreshed.
    public func reload() {
        lock.withLock { remote.removeAll(); source = nil }
    }

    private func remoteTexts(_ locale: String) -> Texts? {
        lock.lock(); defer { lock.unlock() }
        if let hit = remote[locale] { return hit }
        let texts = cache.readLocale(locale).flatMap { Texts(json: $0.data) }
        remote[locale] = .some(texts)
        return texts
    }

    private func bundledTexts(_ locale: String) -> Texts? {
        lock.lock(); defer { lock.unlock() }
        if let hit = bundled[locale] { return hit }
        let url = config.bundle.url(forResource: config.bundledPrefix + locale, withExtension: "json")
        let texts = url.flatMap { try? Data(contentsOf: $0) }.flatMap { Texts(json: $0) }
        bundled[locale] = .some(texts)
        return texts
    }

    // MARK: Refresh

    /// Asks the edge for the manifest (If-None-Match), then downloads each asked locale whose release changed, checks
    /// its sha256 and key count, and saves it. Never throws: a failure keeps the last verified copies. Calls made while
    /// one runs wait for it.
    @discardableResult
    public func refresh(locales: [String]) async -> LefineRefreshResult {
        let task: Task<LefineRefreshResult, Never> = lock.withLock {
            if let running = refreshing { return running }
            let t = Task { await self.runRefresh(locales.map(cdnLocale).filter { matches(localePattern, $0) }) }
            refreshing = t
            return t
        }
        let result = await task.value
        lock.withLock { if refreshing == task { refreshing = nil } }
        return result
    }

    private func runRefresh(_ locales: [String]) async -> LefineRefreshResult {
        let saved = cache.readManifest()
        var request = URLRequest(url: manifestURL(revision: saved?.manifest?.revision), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: config.timeout)
        if let etag = saved?.etag, saved?.manifest != nil { request.setValue(etag, forHTTPHeaderField: "If-None-Match") }

        let manifest: Manifest
        do {
            let (data, response) = try await session.data(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if status == 304, let held = saved?.manifest {
                manifest = held
            } else if status == 404, isUnpublished(data) {
                cache.removeLocales()
                cache.writeManifest(.init(manifest: nil, etag: nil, unpublished: true))
                lock.withLock { remote.removeAll() }
                return .unpublished
            } else if status == 200 {
                guard let fresh = try? JSONDecoder().decode(Manifest.self, from: data) else { return .failed("the manifest is not valid JSON") }
                if let have = saved?.manifest?.revision, let got = fresh.revision, got < have {
                    manifest = saved!.manifest! // An older copy from a cache on the way: keep ours.
                } else {
                    manifest = fresh
                    let etag = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "ETag")
                    cache.writeManifest(.init(manifest: fresh, etag: etag, unpublished: nil))
                    lock.withLock { source = nil }
                }
            } else {
                return .failed("manifest \(status)")
            }
        } catch {
            return .failed(error.localizedDescription)
        }

        var updated: [String] = []
        var failure: String?
        for locale in locales {
            guard let entry = manifest.files?[locale] else { continue } // Not a language of this app.
            guard let version = entry.version, matches(versionPattern, version), let sha = entry.sha256, let keyCount = entry.keyCount else {
                failure = "\(locale): the manifest entry is incomplete"; continue
            }
            let stamp = "\(version):\(sha)"
            if cache.readLocale(locale)?.stamp == stamp { continue }
            do {
                let req = URLRequest(url: fileURL(version: version, locale: locale), timeoutInterval: config.timeout)
                let (data, response) = try await session.data(for: req)
                let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                guard status == 200 else { failure = "\(locale): \(status)"; continue }
                guard sha256Hex(data) == sha.lowercased() else { failure = "\(locale): sha256 does not match"; continue }
                guard let texts = Texts(json: data), texts.keyCount == keyCount, keyCount > 0 else { failure = "\(locale): key count does not match"; continue }
                cache.writeLocale(locale, data: data, stamp: stamp)
                lock.withLock { remote[locale] = .some(texts) }
                updated.append(locale)
            } catch {
                failure = "\(locale): \(error.localizedDescription)"
            }
        }
        if !updated.isEmpty { return .updated(locales: updated) }
        if let failure { return .failed(failure) }
        return .unchanged
    }

    /// `{cdn}/{appId}/manifest.json?sdk=swift/0.1.0&env=ios&rev=3`: the query the edge counts per SDK and platform.
    func manifestURL(revision: Int?) -> URL {
        var c = URLComponents(url: config.cdn.appendingPathComponent(config.appId).appendingPathComponent("manifest.json"), resolvingAgainstBaseURL: false)!
        var q = [URLQueryItem(name: "sdk", value: "swift/\(lefineSDKVersion)"), URLQueryItem(name: "env", value: platformEnv)]
        if let revision { q.append(URLQueryItem(name: "rev", value: String(revision))) }
        c.queryItems = q
        return c.url!
    }

    /// The immutable versioned file, built here (never taken from the manifest's url).
    func fileURL(version: String, locale: String) -> URL {
        config.cdn.appendingPathComponent(config.appId).appendingPathComponent("v").appendingPathComponent(version)
            .appendingPathComponent(locale).appendingPathComponent("translations.json")
    }
}

#if os(iOS)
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

extension DiskCache {
    func readManifestSource() -> String? { readManifest()?.manifest?.sourceLanguage }
}

// MARK: - Shared instance

/// One app per process: `Lefine.configure(...)` once, then `Lefine.string("key", locale: "tr")` anywhere.
public enum Lefine {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var _shared: LefineClient?

    public static var shared: LefineClient? { lock.withLock { _shared } }

    @discardableResult
    public static func configure(_ config: LefineConfig, session: URLSession = .shared) -> LefineClient {
        let client = LefineClient(config, session: session)
        lock.withLock { _shared = client }
        return client
    }

    /// The text, or the key itself when it is unknown or `configure` was not called.
    public static func string(_ key: String, locale: String, _ args: [String: String] = [:]) -> String {
        shared?.string(key, locale: locale, args) ?? interpolate(key, args)
    }

    @discardableResult
    public static func refresh(locales: [String]) async -> LefineRefreshResult {
        await shared?.refresh(locales: locales) ?? .failed("Lefine.configure was not called")
    }
}
