import CryptoKit
import XCTest
@testable import Lefine

final class TestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var t = Date(timeIntervalSince1970: 1_800_000_000)
    var now: Date { lock.withLock { t } }
    func advance(_ s: TimeInterval) { lock.withLock { t = t.addingTimeInterval(s) } }
}

/// Sent batches and the answers to give, in order (then 202).
final class FakeSend: @unchecked Sendable {
    private let lock = NSLock()
    private var answers: [LefineAnalytics.Answer]
    private(set) var bodies: [[String: Any]] = []
    private(set) var requests: [URLRequest] = []
    init(_ answers: [LefineAnalytics.Answer] = []) { self.answers = answers }
    var sender: LefineAnalytics.Sender {
        { [self] request in
            lock.withLock {
                requests.append(request)
                bodies.append((try? JSONSerialization.jsonObject(with: request.httpBody ?? Data())) as? [String: Any] ?? [:])
                return answers.isEmpty ? .init(status: 202) : answers.removeFirst()
            }
        }
    }
    var events: [[[String: Any]]] { bodies.map { ($0["events"] as? [[String: Any]]) ?? [] } }
}

private let platform = AnalyticsPlatform(os: "ios/18", appVersion: "2.4.1", device: "phone", locale: "pt-BR")

/// Debug builds record nothing unless asked: tests ask.
private func options(_ tweak: (inout LefineAnalyticsConfig) -> Void = { _ in }) -> LefineAnalyticsConfig {
    var c = LefineAnalyticsConfig(sendInDebugBuilds: true)
    tweak(&c)
    return c
}

final class AnalyticsCoreTests: XCTestCase {
    var dir: URL!
    override func setUp() { dir = FileManager.default.temporaryDirectory.appendingPathComponent("lefine-analytics-\(UUID().uuidString)") }
    override func tearDown() { try? FileManager.default.removeItem(at: dir) }

    func testTheEventsEndpointFollowsTheAppsEdge() {
        func url(_ c: LefineAnalyticsConfig, _ cdn: String) -> String { c.eventsURL(on: URL(string: cdn)!).absoluteString }
        XCTAssertNil(LefineAnalyticsConfig().endpoint, "unset: the store takes the app's cdn")
        XCTAssertEqual(url(LefineAnalyticsConfig(), "https://cdn.lefine.ai"), "https://cdn.lefine.ai/v1/sdk/events")
        XCTAssertEqual(url(LefineAnalyticsConfig(), "http://localhost:8787/"), "http://localhost:8787/v1/sdk/events")
        XCTAssertEqual(url(LefineAnalyticsConfig(), "https://staging.cdn.test/cdn//"), "https://staging.cdn.test/cdn/v1/sdk/events")
        XCTAssertEqual(url(LefineAnalyticsConfig(endpoint: URL(string: "https://mine.test/e")!), "http://localhost:8787"), "https://mine.test/e",
                       "an endpoint the app sets wins")
    }

    func make(_ config: LefineAnalyticsConfig? = nil, send: FakeSend, clock: TestClock, canSend: Bool = true) -> LefineAnalytics {
        LefineAnalytics(config: config ?? options(), workspaceId: "ws_test456", appId: "app_test123", platform: platform, canSend: canSend,
                        queueDirectory: dir, now: { clock.now }, send: canSend ? send.sender : nil)
    }

    func testDedupeBatchAndBodyShape() async {
        let send = FakeSend(), clock = TestClock()
        let a = make(send: send, clock: clock)
        for _ in 0..<5 { a.missingKey(table: "Localizable", key: "Hello", locale: "TR") }
        a.missingKey(table: "Localizable", key: "Hello", locale: "de")
        a.load(locale: "tr", ms: 12.4, cache: .miss, source: .network)
        a.fallback(from: "pt-BR", to: "en")
        XCTAssertEqual(a.pending, 4)
        await a.flush()
        XCTAssertEqual(send.bodies.count, 1)
        let body = send.bodies[0]
        XCTAssertEqual(body["v"] as? Int, 1)
        XCTAssertEqual(body["ws"] as? String, "ws_test456")
        XCTAssertEqual(body["app"] as? String, "app_test123")
        XCTAssertEqual(body["os"] as? String, "ios/18")
        XCTAssertEqual(body["appv"] as? String, "2.4.1")
        XCTAssertEqual(body["dev"] as? String, "phone")
        XCTAssertEqual(body["loc"] as? String, "pt-BR")
        XCTAssertEqual(body["sdk"] as? String, "swift/\(lefineSDKVersion)")
        let sb = body["sb"] as? Int
        XCTAssertTrue((0..<10_000).contains(sb ?? -1))
        XCTAssertEqual(Set(body.keys), ["v", "ws", "app", "sdk", "env", "os", "appv", "dev", "loc", "sb", "events"], "no id of any kind")
        let events = send.events[0]
        XCTAssertEqual(events.map { $0["event"] as? String }, ["missing_key", "missing_key", "load", "fallback"])
        XCTAssertEqual(events[0]["count"] as? Int, 5)
        XCTAssertEqual(events[0]["locale"] as? String, "tr")
        XCTAssertEqual(events[0]["namespace"] as? String, "Localizable")
        XCTAssertEqual(events[2]["ms"] as? Int, 12)
        XCTAssertEqual(events[3]["locale_from"] as? String, "pt-br")
        let request = send.requests[0]
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "text/plain")
        XCTAssertFalse(request.httpShouldHandleCookies)
        // sent once: not recorded again this launch
        clock.advance(61)
        a.missingKey(table: "Localizable", key: "Hello", locale: "tr")
        XCTAssertEqual(a.pending, 0)
    }

    func testSanitisesWhatItRecords() {
        let a = make(send: FakeSend(), clock: TestClock())
        a.missingKey(table: "Localizable", key: "bad\u{0}key", locale: "tr")
        a.missingKey(table: "Localizable", key: "", locale: "tr")
        a.missingKey(table: "Localizable", key: "k", locale: "not a locale!")
        a.load(locale: "tr", ms: .nan, cache: .hit, source: .cache)
        XCTAssertEqual(a.pending, 0)
        // Over 128 is dropped, never cut (an email across the cut would slip past the check).
        a.missingKey(table: "Localizable", key: String(repeating: "k", count: 129), locale: "tr")
        a.missingKey(table: "Localizable", key: String(repeating: "a", count: 120) + ".ali@example.com", locale: "tr")
        XCTAssertEqual(a.pending, 0)
        a.missingKey(table: "Localizable", key: String(repeating: "k", count: 128), locale: "tr")
        XCTAssertEqual(a.pending, 1)
    }

    func testDropsAKeyThatLooksLikePersonalData() {
        let a = make(send: FakeSend(), clock: TestClock())
        a.missingKey(table: "Localizable", key: "Hello ali@example.com", locale: "tr")
        a.missingKey(table: "Localizable", key: "call 905321234567", locale: "tr")
        XCTAssertEqual(a.pending, 0)
        a.missingKey(table: "Localizable", key: "billing.2024.title", locale: "tr")
        a.missingKey(table: "Localizable", key: "Hello world", locale: "tr")
        XCTAssertEqual(a.pending, 2)
    }

    func testCapsWaitingEventsAt200() async {
        let send = FakeSend(), clock = TestClock()
        let a = make(send: send, clock: clock)
        for i in 0..<500 { a.missingKey(table: "T", key: "k\(i)", locale: "tr") }
        XCTAssertEqual(a.pending, 200)
        await a.flush()
        XCTAssertEqual(send.events[0].count, 200)
    }

    func testAtMostOneFlushAMinuteAndLifecycleFloor() async {
        let send = FakeSend(), clock = TestClock()
        let a = make(send: send, clock: clock)
        a.missingKey(table: "T", key: "a", locale: "tr")
        await a.flush()
        a.missingKey(table: "T", key: "b", locale: "tr")
        await a.flush()
        clock.advance(59)
        await a.flush()
        XCTAssertEqual(send.bodies.count, 1)
        clock.advance(2)
        await a.flush()
        XCTAssertEqual(send.bodies.count, 2)
        // background: early, but never twice within 5 s
        a.missingKey(table: "T", key: "c", locale: "tr")
        clock.advance(2)
        await a.flush(final: true)
        XCTAssertEqual(send.bodies.count, 2)
        clock.advance(4)
        await a.flush(final: true)
        XCTAssertEqual(send.bodies.count, 3)
    }

    func testBackoffDoublesNeverRetriesInSameTickAndDropsAfterTwoFailures() async {
        let send = FakeSend([.init(status: 500), .init(status: 429, retryAfter: 60)]), clock = TestClock()
        let a = make(send: send, clock: clock)
        a.missingKey(table: "T", key: "a", locale: "tr")
        await a.flush()                      // failure 1
        XCTAssertEqual(a.pending, 1)
        await a.flush(final: true)           // same tick, even a background flush: blocked
        clock.advance(30)
        await a.flush()
        XCTAssertEqual(send.bodies.count, 1)
        clock.advance(31)
        await a.flush()                      // failure 2: dropped
        XCTAssertEqual(send.bodies.count, 2)
        XCTAssertEqual(a.pending, 0)
        a.missingKey(table: "T", key: "b", locale: "tr")
        clock.advance(100)
        await a.flush()
        XCTAssertEqual(send.bodies.count, 2, "the next back-off is 120 s")
        clock.advance(21)
        await a.flush()
        XCTAssertEqual(send.bodies.count, 3)
    }

    func test410StopsForTheSession() async {
        let send = FakeSend([.init(status: 410)]), clock = TestClock()
        let a = make(send: send, clock: clock)
        a.missingKey(table: "T", key: "a", locale: "tr")
        await a.flush()
        XCTAssertTrue(a.isStopped)
        a.missingKey(table: "T", key: "b", locale: "tr")
        XCTAssertEqual(a.pending, 0)
        clock.advance(7_200)
        await a.flush()
        XCTAssertEqual(send.bodies.count, 1)
    }

    func test400And413DropTheBatchWithoutBackoff() async {
        let send = FakeSend([.init(status: 400), .init(status: 413)]), clock = TestClock()
        let a = make(send: send, clock: clock)
        a.missingKey(table: "T", key: "a", locale: "tr")
        await a.flush()
        XCTAssertEqual(a.pending, 0)
        a.missingKey(table: "T", key: "b", locale: "tr")
        clock.advance(61)
        await a.flush()
        XCTAssertEqual(send.bodies.count, 2)
        XCTAssertEqual(a.pending, 0)
    }

    func testOfflineKeepsASmallNumberAndDoesNotBackOff() async {
        let send = FakeSend([.init(status: 0, retryAfter: nil, offline: true)]), clock = TestClock()
        let a = make(send: send, clock: clock)
        for i in 0..<120 { a.missingKey(table: "T", key: "k\(i)", locale: "tr") }
        await a.flush()
        XCTAssertEqual(a.pending, 50)
        clock.advance(61)
        await a.flush()
        XCTAssertEqual(send.bodies.count, 2, "no back-off: nothing went on the wire")
    }

    func testSwitchesAndManifestPolicy() async {
        let send = FakeSend(), clock = TestClock()
        let noKeys = make(options { $0.missingKeys = false }, send: send, clock: clock)
        noKeys.missingKey(table: "T", key: "a", locale: "tr")
        noKeys.load(locale: "tr", ms: 1, cache: .hit, source: .cache)
        XCTAssertEqual(noKeys.pending, 1)
        let noPerf = make(options { $0.perf = false }, send: send, clock: clock)
        noPerf.load(locale: "tr", ms: 1, cache: .hit, source: .cache)
        noPerf.fallback(from: "tr", to: "en")
        noPerf.missingKey(table: "T", key: "a", locale: "tr")
        XCTAssertEqual(noPerf.pending, 1)
        let policy = make(send: send, clock: clock)
        policy.setPolicy(.init(enabled: true, missingKeys: false, perf: nil, contentReads: nil))
        policy.missingKey(table: "T", key: "a", locale: "tr")
        policy.load(locale: "tr", ms: 1, cache: .hit, source: .cache)
        XCTAssertEqual(policy.pending, 1)
        policy.setPolicy(.init(enabled: false))
        XCTAssertEqual(policy.pending, 0)
        policy.load(locale: "tr", ms: 1, cache: .hit, source: .cache)
        XCTAssertEqual(policy.pending, 0)
    }

    func testDebugBuildsRecordNothingByDefault() {
        let a = make(LefineAnalyticsConfig(), send: FakeSend(), clock: TestClock())
        a.missingKey(table: "T", key: "a", locale: "tr")
        #if DEBUG
        XCTAssertEqual(a.pending, 0)
        #else
        XCTAssertEqual(a.pending, 1)
        #endif
    }

    // MARK: Extensions

    func testExtensionNeverTouchesTheNetworkAndTheAppDrainsItsCounts() async {
        let extSend = FakeSend(), clock = TestClock()
        let ext = make(send: extSend, clock: clock, canSend: false)
        ext.missingKey(table: "Keyboard", key: "Space", locale: "tr")
        ext.missingKey(table: "Keyboard", key: "Space", locale: "tr")
        ext.persistExtensionCounts()
        await ext.flush()   // an extension's flush is a no-op: it has no sender
        await ext.flush(final: true)
        XCTAssertTrue(extSend.requests.isEmpty)
        let files = (try? FileManager.default.contentsOfDirectory(atPath: dir.appendingPathComponent("analytics").path)) ?? []
        XCTAssertEqual(files.filter { $0.hasPrefix("pending-") }.count, 1)

        let appSend = FakeSend()
        let app = make(send: appSend, clock: clock)
        app.missingKey(table: "Keyboard", key: "Space", locale: "tr")
        await app.flush()
        XCTAssertEqual(appSend.bodies.count, 1)
        let events = appSend.events[0]
        XCTAssertEqual(events.count, 2, "its own record and the extension's, as two sessions")
        XCTAssertEqual(events.compactMap { $0["count"] as? Int }.sorted(), [1, 2])
        let left = (try? FileManager.default.contentsOfDirectory(atPath: dir.appendingPathComponent("analytics").path)) ?? []
        XCTAssertTrue(left.isEmpty, "drained files are removed")
    }

    func testSecondExtensionLaunchAddsToTheFile() async {
        let clock = TestClock()
        let first = make(send: FakeSend(), clock: clock, canSend: false)
        first.missingKey(table: "Keyboard", key: "Space", locale: "tr")
        let second = make(send: FakeSend(), clock: clock, canSend: false)
        second.missingKey(table: "Keyboard", key: "Return", locale: "tr")
        let appSend = FakeSend()
        await make(send: appSend, clock: clock).flush()
        XCTAssertEqual(Set(appSend.events[0].compactMap { $0["key"] as? String }), ["Space", "Return"])
    }

    func testPrivacyManifest() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/Lefine/PrivacyInfo.xcprivacy")
        let plist = try XCTUnwrap(PropertyListSerialization.propertyList(from: Data(contentsOf: url), format: nil) as? [String: Any])
        XCTAssertEqual(plist["NSPrivacyTracking"] as? Bool, false)
        XCTAssertEqual((plist["NSPrivacyTrackingDomains"] as? [Any])?.count, 0)
        let types = try XCTUnwrap(plist["NSPrivacyCollectedDataTypes"] as? [[String: Any]])
        XCTAssertEqual(Set(types.compactMap { $0["NSPrivacyCollectedDataType"] as? String }),
                       ["NSPrivacyCollectedDataTypePerformanceData", "NSPrivacyCollectedDataTypeOtherDiagnosticData", "NSPrivacyCollectedDataTypeProductInteraction"])
        for t in types {
            XCTAssertEqual(t["NSPrivacyCollectedDataTypeLinked"] as? Bool, false, "not linked to the person")
            XCTAssertEqual(t["NSPrivacyCollectedDataTypeTracking"] as? Bool, false)
            XCTAssertEqual(Set((t["NSPrivacyCollectedDataTypePurposes"] as? [String]) ?? []),
                           ["NSPrivacyCollectedDataTypePurposeAppFunctionality", "NSPrivacyCollectedDataTypePurposeAnalytics"])
        }
        XCTAssertEqual((plist["NSPrivacyAccessedAPITypes"] as? [Any])?.count, 0)
    }
}

// MARK: The store, end to end against the fake edge

@MainActor
final class AnalyticsStoreTests: XCTestCase {
    let ws = "ws_test456"
    let appId = "app_test123"
    var dir: URL!
    var session: URLSession!

    override func setUp() async throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("lefine-astore-\(UUID().uuidString)")
        let cfg = URLSessionConfiguration.ephemeral
        cfg.protocolClasses = [StubEdge.self]
        session = URLSession(configuration: cfg)
        StubEdge.requests = []
        StubEdge.offline = false
        StubEdge.routes = [:]
        let en = fixture("en"), ru = fixture("ru")
        var entries: [String] = []
        for (locale, body) in ["en": en, "ru": ru] {
            let hex = sha(body)
            entries.append(#""\#(locale)":{"version":"mwyyo5z4-b51cf565","sha256":"\#(hex)","keyCount":\#(Texts(json: body)!.keyCount)}"#)
            StubEdge.routes["/\(ws)/\(appId)/v/mwyyo5z4-b51cf565/\(locale)/translations.json"] = { _ in .init(status: 200, body: body) }
        }
        manifestExtra = ""
        StubEdge.routes["/\(ws)/\(appId)/manifest.json"] = { [entries] _ in
            .init(status: 200, body: Data(#"{"sourceLanguage":"en","revision":3,"languages":[{"code":"en","isSource":true}],"files":{\#(entries.joined(separator: ","))}\#(self.manifestExtra)}"#.utf8), headers: ["ETag": "\"m1\""])
        }
        StubEdge.routes["/v1/sdk/events"] = { _ in .init(status: 202, body: Data(#"{"accepted":1}"#.utf8)) }
    }
    nonisolated(unsafe) var manifestExtra = ""

    override func tearDown() async throws { try? FileManager.default.removeItem(at: dir) }

    func sha(_ d: Data) -> String { SHA256.hash(data: d).map { String(format: "%02x", $0) }.joined() }

    func store(locale: String = "ru", canFetch: Bool = true, analytics: LefineAnalyticsConfig? = LefineAnalyticsConfig(endpoint: URL(string: "https://cdn.test/v1/sdk/events")!, flushEvery: 0, sendInDebugBuilds: true)) -> LefineStore {
        LefineStore(LefineConfig(workspaceId: ws, appId: appId, fallbackBundle: .module, cdn: URL(string: "https://cdn.test")!, cacheDirectory: dir, canFetch: canFetch, throttle: 0, analytics: analytics), locale: locale, session: session)
    }

    var eventRequests: [URLRequest] { StubEdge.requests.filter { $0.url!.path == "/v1/sdk/events" } }
    /// URLProtocol receives the body as a stream, not `httpBody`.
    func body(_ request: URLRequest) -> Data? {
        if let data = request.httpBody { return data }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let n = stream.read(&buffer, maxLength: buffer.count)
            if n <= 0 { break }
            data.append(buffer, count: n)
        }
        return data
    }
    func batches() -> [[String: Any]] { eventRequests.compactMap { body($0).flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any] } }

    func testManifestRequestCarriesPlatformAndTheBatchCarriesTheCounts() async throws {
        let s = store()
        await s.refresh()
        _ = s.string("nope.missing")         // in neither the edge nor the bundle
        _ = s.string("nope.missing")
        _ = s.string("Hello")                // found: not a miss
        await s.flushAnalytics()
        let manifest = StubEdge.requests.first { $0.url!.path.hasSuffix("manifest.json") }!
        let q = Dictionary(uniqueKeysWithValues: URLComponents(url: manifest.url!, resolvingAgainstBaseURL: false)!.queryItems!.map { ($0.name, $0.value ?? "") })
        XCTAssertEqual(q["env"], "macos")
        XCTAssertTrue(q["os"]?.hasPrefix("macos/") == true)
        XCTAssertEqual(q["dev"], "desktop")
        XCTAssertNotNil(q["loc"])
        let sent = try XCTUnwrap(batches().last)
        XCTAssertEqual(sent["app"] as? String, appId)
        let events = try XCTUnwrap(sent["events"] as? [[String: Any]])
        let miss = try XCTUnwrap(events.first { $0["event"] as? String == "missing_key" })
        XCTAssertEqual(miss["key"] as? String, "nope.missing")
        XCTAssertEqual(miss["locale"] as? String, "ru")
        XCTAssertEqual(miss["count"] as? Int, 2)
        XCTAssertEqual(events.filter { $0["event"] as? String == "missing_key" }.count, 1)
        let load = try XCTUnwrap(events.first { $0["event"] as? String == "load" && $0["source"] as? String == "network" })
        XCTAssertEqual(load["cache"] as? String, "miss")
        XCTAssertEqual(load["locale"] as? String, "ru")
    }

    func testFallbackToTheSourceLanguageIsMissingAndFallback() async throws {
        let s = store(locale: "ru")
        await s.refresh()
        // "Only in bundle" is not in ru's file or ru's bundle: the bundle's source-language text is shown.
        XCTAssertEqual(s.string("Only in bundle"), "Bundle only")
        await s.flushAnalytics()
        let events = try XCTUnwrap(batches().last?["events"] as? [[String: Any]])
        XCTAssertTrue(events.contains { $0["event"] as? String == "missing_key" && $0["key"] as? String == "Only in bundle" })
        XCTAssertTrue(events.contains { $0["event"] as? String == "fallback" && $0["locale_from"] as? String == "ru" && $0["locale_to"] as? String == "en" })
    }

    func testAParentLanguageIsNotAMiss() async throws {
        let s = store(locale: "ru-RU")
        await s.refresh()
        XCTAssertEqual(s.string("Hello"), "Привет")
        await s.flushAnalytics()
        let events = (batches().last?["events"] as? [[String: Any]]) ?? []
        XCTAssertFalse(events.contains { $0["event"] as? String == "missing_key" })
        XCTAssertFalse(events.contains { $0["event"] as? String == "fallback" })
    }

    func testNilAnalyticsAddsNothingToTheRequestAndSendsNothing() async {
        let s = store(analytics: nil)
        await s.refresh()
        _ = s.string("nope.missing")
        await s.flushAnalytics()
        let url = StubEdge.requests.first { $0.url!.path.hasSuffix("manifest.json") }!.url!
        let names = Set(URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems!.map(\.name))
        XCTAssertEqual(names, ["sdk", "env"])
        XCTAssertTrue(eventRequests.isEmpty)
        XCTAssertNil(s.analytics)
    }

    func testWithoutAnEndpointEventsGoToTheAppsOwnEdge() async throws {
        // `cdn` is https://cdn.test (a local or staging edge): the events go there, never to production.
        let s = store(analytics: LefineAnalyticsConfig(flushEvery: 0, sendInDebugBuilds: true))
        await s.refresh()
        _ = s.string("nope.missing")
        await s.flushAnalytics()
        XCTAssertEqual(eventRequests.map { $0.url!.absoluteString }, ["https://cdn.test/v1/sdk/events"])
    }

    func testManifestCanSwitchTheAppOff() async {
        manifestExtra = #","analytics":{"enabled":false}"#
        let s = store()
        await s.refresh()
        _ = s.string("nope.missing")
        await s.flushAnalytics()
        XCTAssertTrue(eventRequests.isEmpty)
    }

    func testOnlyTheEventsRequestFollowsAFlushAndLookupsMakeNoRequests() async {
        let s = store()
        await s.refresh()
        await s.flushAnalytics()
        let before = StubEdge.requests.count
        for i in 0..<50 { _ = s.string("missing-\(i)") }
        XCTAssertEqual(StubEdge.requests.count, before, "a lookup never fetches, a miss least of all")
        await s.flushAnalytics()
        let after = StubEdge.requests[before...]
        XCTAssertEqual(after.map { $0.url!.path }, ["/v1/sdk/events"], "the flush is the only request: no manifest, no file")
    }

    func test410FromTheEndpointStopsIt() async {
        StubEdge.routes["/v1/sdk/events"] = { _ in .init(status: 410, body: Data(#"{"analytics":"off"}"#.utf8)) }
        let s = store()
        await s.refresh()
        _ = s.string("a.missing")
        await s.flushAnalytics()
        XCTAssertTrue(s.analytics!.isStopped)
        _ = s.string("b.missing")
        XCTAssertEqual(s.analytics!.pending, 0)
    }

    func testAnExtensionOnlyCountsAndTheAppSends() async throws {
        let app = store()
        await app.refresh()
        await app.flushAnalytics()
        StubEdge.requests = []
        let ext = store(canFetch: false)
        _ = ext.string("keyboard.missing")
        ext.reload()    // an extension's appearance: counts go to the App Group folder
        XCTAssertTrue(StubEdge.requests.isEmpty, "an extension never touches the network")
        await ext.flushAnalytics()
        XCTAssertTrue(StubEdge.requests.isEmpty)
        await app.refresh()
        await app.flushAnalytics()
        let events = try XCTUnwrap(batches().last?["events"] as? [[String: Any]])
        XCTAssertTrue(events.contains { $0["key"] as? String == "keyboard.missing" })
    }
}
