import Foundation
#if os(iOS)
import UIKit
#endif

// Anonymous SDK analytics for Strings: missing keys per language, load timing and cache use, fallbacks, and the platform
// on the manifest request. Contract: lefine `docs/sdk-analytics.md` (`POST {cdn}/v1/sdk/events`, text/plain JSON), on the
// app's own `cdn`: a local or staging app never reports to production.
//
// What it sends: counts of which keys had no text in which language, how long loads took, and OS / app version / device
// class / device language. No device id, no user id, no IP; `sb` is a random number 0 to 9999 made up per launch.
// Client-reported, never proof. Opt out with `LefineConfig(analytics: nil)`. See PrivacyInfo.xcprivacy.
//
// The no-loop rules (each has a test, AnalyticsTests.swift):
//  1. Recording is a synchronous memory write that returns nothing. It never awaits, fetches, throws or calls back into the store.
//  2. A repeat is dropped (it only raises `count` while its first copy waits). At most 200 waiting events, 2,000 distinct per launch.
//  3. At most one flush a minute, on a periodic tick that recording does not reset. Background may flush early, never twice in 5 s.
//  4. A failing endpoint backs off 60 s doubling to 1 h; a batch is dropped after 2 failures; nothing is retried in the same tick.
//  5. 410, `enabled: false` in the manifest, or `analytics: nil` turn recording into a no-op.
//  6. Errors are swallowed. Nothing here is reachable from a lookup's result.
//
// App extensions (keyboard, share, action) NEVER touch the network. They only count, and write the counts into the App
// Group folder (`analytics/pending-<bundle id>.json`); the app drains those files into its own batch.

/// Switches for the analytics of one app. Pass `nil` as `LefineConfig.analytics` to turn all of it off.
public struct LefineAnalyticsConfig: Sendable {
    /// Which keys had no text in a language. On by default.
    public var missingKeys: Bool
    /// Load timing, cache use and fallbacks. On by default.
    public var perf: Bool
    /// The app's version; default `CFBundleShortVersionString`.
    public var appVersion: String?
    /// Where the events go. Nil (the default): `{cdn}/v1/sdk/events` of the app's own edge, so an app pointed at a local or
    /// staging `cdn` never reports to production. https://cdn.lefine.ai/v1/sdk/events only when `cdn` is the default.
    public var endpoint: URL?
    /// The least time between two flushes. Default 60 s; lower only in tests.
    public var flushEvery: TimeInterval
    /// Debug builds record nothing, so your own testing does not count as users. `true` records anyway.
    public var sendInDebugBuilds: Bool

    public init(missingKeys: Bool = true, perf: Bool = true, appVersion: String? = nil,
                endpoint: URL? = nil,
                flushEvery: TimeInterval = 60, sendInDebugBuilds: Bool = false) {
        self.missingKeys = missingKeys
        self.perf = perf
        self.appVersion = appVersion
        self.endpoint = endpoint
        self.flushEvery = flushEvery
        self.sendInDebugBuilds = sendInDebugBuilds
    }

    /// The events URL for an app on `cdn`: the endpoint the app set, else `{cdn}/v1/sdk/events` (trailing slashes not doubled).
    func eventsURL(on cdn: URL) -> URL {
        if let endpoint { return endpoint }
        var base = cdn.absoluteString
        while base.hasSuffix("/") { base.removeLast() }
        return URL(string: base + "/v1/sdk/events") ?? defaultEventsURL
    }
}

/// Production's events endpoint, for a recorder made without an edge (tests).
let defaultEventsURL = URL(string: "https://cdn.lefine.ai/v1/sdk/events")!

/// What the manifest's `analytics` field says; absent means all on.
struct AnalyticsPolicy: Codable, Equatable {
    var enabled: Bool?
    var missingKeys: Bool?
    var perf: Bool?
    var contentReads: Bool?
}

/// Coarse and allow-listed on the server side too.
struct AnalyticsPlatform: Equatable, Sendable {
    var os: String?
    var appVersion: String?
    var device: String?
    var locale: String?
}

enum LoadCache: String { case hit, miss, stale }
enum LoadSource: String { case network, cache, bundle }

private let namespacePattern = try! NSRegularExpression(pattern: "^[A-Za-z0-9_.-]{1,64}$")
private let localeEventPattern = try! NSRegularExpression(pattern: "^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$")
/// A key that looks like a person's data (an email address, nine digits in a row) is an app that passed a value where a key belongs: never sent. The edge applies the same rule.
// Same rule as the edge and the JS core: no overlapping quantifiers around "@", and it only runs on a key already capped by length.
private let personalPattern = try! NSRegularExpression(pattern: "[^\\s@]+@[^\\s@]+\\.[^\\s@]+|\\d{9,}")
private let appVersionPattern = try! NSRegularExpression(pattern: "^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$")

private let maxEvents = 200
private let maxSeen = 2_000
private let maxKey = 128
private let offlineCap = 50
private let lifecycleFloor: TimeInterval = 5
private let backoffStart: TimeInterval = 60
private let backoffMax: TimeInterval = 3_600
private let maxFailures = 2

/// One app's recorder and queue. Thread-safe; recording never blocks on I/O except the extension's small file write.
final class LefineAnalytics: @unchecked Sendable {
    /// What a send answered: the HTTP status (0 = no answer) and `Retry-After`.
    struct Answer { var status: Int; var retryAfter: TimeInterval?; var offline = false }
    typealias Sender = @Sendable (URLRequest) async -> Answer

    struct Item {
        var body: [String: Any]
        var count: Int
        var failures = 0
    }

    private let lock = NSLock()
    private let config: LefineAnalyticsConfig
    private let workspaceId: String
    private let appId: String
    private let platform: AnalyticsPlatform
    private let canSend: Bool
    private let queueFile: URL?
    private let now: @Sendable () -> Date
    private let send: Sender?

    private var policy: AnalyticsPolicy?
    private var order: [String] = []
    private var queue: [String: Item] = [:]
    private var seen = Set<String>()
    private var lastFlush: Date?
    private var blockedUntil = Date.distantPast
    private var backoff = backoffStart
    private var inflight: Task<Void, Never>?
    private var timer: Task<Void, Never>?
    private var session: Int?
    private var stopped = false
    private let debugOff: Bool

    /// `canSend` false = an app extension: counts go to `queueFile`, nothing goes on the network.
    init(config: LefineAnalyticsConfig, workspaceId: String, appId: String, platform: AnalyticsPlatform, canSend: Bool,
         queueDirectory: URL, now: @escaping @Sendable () -> Date = { Date() }, send: Sender?) {
        self.config = config
        self.workspaceId = workspaceId
        self.appId = appId
        self.platform = platform
        self.canSend = canSend
        self.now = now
        self.send = send
        var off = false
        #if DEBUG
        off = !config.sendInDebugBuilds
        #endif
        self.debugOff = off
        let id = (Bundle.main.bundleIdentifier ?? "app").map { $0.isLetter || $0.isNumber || $0 == "." || $0 == "-" ? $0 : "_" }
        self.queueFile = canSend ? nil : queueDirectory.appendingPathComponent("analytics").appendingPathComponent("pending-\(String(id)).json")
        self.queueDirectory = queueDirectory.appendingPathComponent("analytics")
    }

    private let queueDirectory: URL

    // MARK: Recording (sync, no throw, no callbacks)

    var pending: Int { lock.withLock { queue.count } }
    var isStopped: Bool { lock.withLock { stopped } }

    func setPolicy(_ policy: AnalyticsPolicy?) {
        lock.withLock {
            self.policy = policy
            // An app that switched analytics off: what waits is dropped.
            if policy?.enabled == false { order.removeAll(); queue.removeAll() }
        }
    }

    private func allowed(_ type: String) -> Bool {
        if stopped || debugOff { return false }
        guard let p = policy else { return type == "missingKeys" ? config.missingKeys : config.perf }
        if p.enabled == false { return false }
        if type == "missingKeys" { return config.missingKeys && p.missingKeys != false }
        return config.perf && p.perf != false
    }

    func missingKey(table: String, key: String, locale: String) {
        lock.lock()
        defer { lock.unlock() }
        guard allowed("missingKeys") else { return }
        // Over 128 is dropped, never cut (security review 2026-12-05): a cut could split an email so the check below misses it, and
        // the length check first means the regex only ever sees a bounded string.
        guard key.count <= maxKey else { return }
        let k = key
        let lc = locale.lowercased()
        guard !k.isEmpty, !k.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7f }), !matches(personalPattern, k), matches(localeEventPattern, lc) else { return }
        var body: [String: Any] = ["event": "missing_key", "key": k, "locale": lc]
        if matches(namespacePattern, table) { body["namespace"] = table }
        record(id: "m|\(table)|\(lc)|\(k)", body: body)
    }

    func load(locale: String, ms: Double, cache: LoadCache, source: LoadSource) {
        lock.lock()
        defer { lock.unlock() }
        guard allowed("perf"), ms.isFinite else { return }
        let lc = locale.lowercased()
        guard matches(localeEventPattern, lc) else { return }
        record(id: "l|\(lc)|\(cache.rawValue)|\(source.rawValue)",
               body: ["event": "load", "locale": lc, "ms": Int(max(0, ms.rounded())), "cache": cache.rawValue, "source": source.rawValue])
    }

    func fallback(from: String, to: String) {
        lock.lock()
        defer { lock.unlock() }
        guard allowed("perf") else { return }
        let a = from.lowercased(), b = to.lowercased()
        guard a != b, matches(localeEventPattern, a), matches(localeEventPattern, b) else { return }
        record(id: "f|\(a)|\(b)", body: ["event": "fallback", "locale_from": a, "locale_to": b])
    }

    /// Called with the lock held.
    private func record(id: String, body: [String: Any]) {
        if var waiting = queue[id] {
            waiting.count += 1
            queue[id] = waiting
            return
        }
        guard !seen.contains(id), seen.count < maxSeen, queue.count < maxEvents else { return }
        seen.insert(id)
        queue[id] = Item(body: body, count: 1)
        order.append(id)
        if canSend { arm() } else { persistLocked() }
    }

    /// One periodic tick, not one per record: it flushes on its own schedule and ends when nothing waits. Called with the lock held.
    private func arm() {
        guard timer == nil, !stopped else { return }
        let every = max(config.flushEvery, 1)
        timer = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: UInt64(every * 1_000_000_000))
                guard let self else { return }
                await self.flush()
                let done = self.lock.withLock { () -> Bool in
                    if self.queue.isEmpty { self.timer = nil; return true }
                    return false
                }
                if done { return }
            }
        }
    }

    func stop() {
        lock.withLock {
            stopped = true
            order.removeAll()
            queue.removeAll()
            timer?.cancel()
            timer = nil
        }
        if let queueFile { try? FileManager.default.removeItem(at: queueFile) }
    }

    // MARK: Extension: counts into the App Group folder

    /// An extension writes what it counted; the app reads it later. Called with the lock held. Never throws.
    /// The file keeps the counts of earlier launches as they were, and this launch's current counts (rewritten each time).
    private func persistLocked() {
        guard let queueFile else { return }
        var items: [[String: Any]] = []
        if let data = try? Data(contentsOf: queueFile), let old = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] {
            items = old.filter { ($0["launch"] as? String) != launchID }
        }
        for id in order {
            guard let q = queue[id] else { continue }
            items.append(["id": id, "body": q.body, "count": q.count, "launch": launchID])
        }
        guard let data = try? JSONSerialization.data(withJSONObject: Array(items.suffix(maxEvents))) else { return }
        try? FileManager.default.createDirectory(at: queueDirectory, withIntermediateDirectories: true)
        try? data.write(to: queueFile, options: .atomic)
    }

    private let launchID = UUID().uuidString

    /// An extension's explicit write, for counts raised after the last new event.
    func persistExtensionCounts() {
        lock.withLock { persistLocked() }
    }

    /// The app reads what extensions counted. Each file is renamed first, so a write that lands after that is a new file, not a lost one.
    private func drainExtensionFiles() {
        let fm = FileManager.default
        guard let names = try? fm.contentsOfDirectory(atPath: queueDirectory.path) else { return }
        for name in names where name.hasPrefix("pending-") && name.hasSuffix(".json") {
            let from = queueDirectory.appendingPathComponent(name)
            let taken = queueDirectory.appendingPathComponent("draining-\(UUID().uuidString).json")
            guard (try? fm.moveItem(at: from, to: taken)) != nil else { continue }
            defer { try? fm.removeItem(at: taken) }
            guard let data = try? Data(contentsOf: taken), let items = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] else { continue }
            for item in items {
                guard let body = item["body"] as? [String: Any], let event = body["event"] as? String, ["missing_key", "load", "fallback"].contains(event) else { continue }
                let count = max(1, min((item["count"] as? Int) ?? 1, 1_000_000))
                let id = "ext|" + ((item["id"] as? String) ?? UUID().uuidString) // the same event from two launches adds up
                lock.withLock {
                    if var waiting = queue[id] { waiting.count += count; queue[id] = waiting }
                    else if queue.count < maxEvents && !stopped { queue[id] = Item(body: body, count: count); order.append(id) }
                }
            }
        }
    }

    // MARK: Flush (the app only)

    /// Sends what waits, if the minute, the backoff and the network allow it. Never throws. Callers that overlap share one flush.
    func flush(final: Bool = false) async {
        guard canSend, let send else { return }
        let task: Task<Void, Never> = lock.withLock {
            if let inflight { return inflight }
            let t = Task { await self.run(final: final, send: send) }
            inflight = t
            return t
        }
        await task.value
        lock.withLock { if inflight == task { inflight = nil } }
    }

    private func run(final: Bool, send: Sender) async {
        drainExtensionFiles()
        let prepared: (Data, [String])? = lock.withLock {
            if stopped || queue.isEmpty { return nil }
            let t = now()
            if t < blockedUntil { return nil }
            if let last = lastFlush, t.timeIntervalSince(last) < (final ? min(lifecycleFloor, config.flushEvery) : config.flushEvery) { return nil }
            lastFlush = t
            session = session ?? Int.random(in: 0..<10_000)
            let ids = Array(order.filter { queue[$0] != nil }.prefix(maxEvents))
            let events = ids.map { id -> [String: Any] in
                var b = queue[id]!.body
                b["count"] = queue[id]!.count
                return b
            }
            var body: [String: Any] = ["v": 1, "ws": workspaceId, "app": appId, "sdk": "swift/\(lefineSDKVersion)", "env": platformEnv, "sb": session!, "events": events]
            if let v = platform.os { body["os"] = v }
            if let v = platform.appVersion { body["appv"] = v }
            if let v = platform.device { body["dev"] = v }
            if let v = platform.locale { body["loc"] = v }
            guard let data = try? JSONSerialization.data(withJSONObject: body) else { return nil }
            return (data, ids)
        }
        guard let (data, ids) = prepared else { return }
        var request = URLRequest(url: config.endpoint ?? defaultEventsURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        request.httpMethod = "POST"
        request.httpBody = data
        // text/plain keeps the request CORS-simple on the edge; no cookies are sent.
        request.setValue("text/plain", forHTTPHeaderField: "Content-Type")
        request.httpShouldHandleCookies = false
        let answer = await send(request)

        lock.withLock {
            let taken = ids.compactMap { id in queue[id].map { (id, $0) } }
            func take() { for id in ids { queue[id] = nil }; order.removeAll { ids.contains($0) } }
            switch answer.status {
            case 410:
                stopped = true
                order.removeAll(); queue.removeAll()
                timer?.cancel(); timer = nil
            case 200, 202, 204:
                take()
                backoff = backoffStart
            case 400..<500 where answer.status != 429 && answer.status != 408:
                take() // the batch is wrong; sending it again is wrong too
            default:
                if answer.offline {
                    // Offline: nothing went on the wire. Keep a small number, drop the rest, no backoff.
                    lastFlush = nil
                    let keep = Set(order.prefix(offlineCap))
                    for id in order where !keep.contains(id) { queue[id] = nil }
                    order = order.filter { keep.contains($0) }
                    return
                }
                blockedUntil = now().addingTimeInterval(max(backoff, answer.retryAfter ?? 0))
                backoff = min(backoff * 2, backoffMax)
                for (id, item) in taken {
                    var failed = item
                    failed.failures += 1
                    if failed.failures >= maxFailures { queue[id] = nil; order.removeAll { $0 == id } } else { queue[id] = failed }
                }
                if !queue.isEmpty { arm() }
            }
        }
    }
}

// MARK: Platform

extension AnalyticsPlatform {
    /// Where this process runs: OS family and major version, app version, device class, device language. Never throws.
    @MainActor
    static func detect(appVersion override: String?) -> AnalyticsPlatform {
        let major = ProcessInfo.processInfo.operatingSystemVersion.majorVersion
        var os: String?
        var device: String?
        #if targetEnvironment(macCatalyst)
        os = "macos/\(major)"; device = "desktop"
        #elseif os(iOS)
        switch UIDevice.current.userInterfaceIdiom {
        case .pad: os = "ipados/\(major)"; device = "tablet"
        case .phone: os = "ios/\(major)"; device = "phone"
        default: os = "ios/\(major)"; device = "other"
        }
        #elseif os(macOS)
        os = "macos/\(major)"; device = "desktop"
        #endif
        let raw = override ?? (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String)
        let app = raw.map { String($0.prefix(64)) }.flatMap { matches(appVersionPattern, $0) ? $0 : nil }
        let loc = Locale.preferredLanguages.first.map { String($0.prefix(64)) }.flatMap { matches(localeEventPattern, $0) ? $0 : nil }
        return AnalyticsPlatform(os: os, appVersion: app, device: device, locale: loc)
    }

    /// The query items a manifest request carries (`os`, `app`, `dev`, `loc`).
    var queryItems: [URLQueryItem] {
        [("os", os), ("app", appVersion), ("dev", device), ("loc", locale)].compactMap { name, value in
            value.map { URLQueryItem(name: name, value: String($0.prefix(64))) }
        }
    }
}
