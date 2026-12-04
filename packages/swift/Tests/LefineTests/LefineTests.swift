import CryptoKit
import XCTest
@testable import Lefine

/// A fake edge: answers by path, records every request.
final class StubEdge: URLProtocol {
    struct Reply { var status: Int; var body: Data; var headers: [String: String] = [:] }
    nonisolated(unsafe) static var routes: [String: (URLRequest) -> Reply] = [:]
    nonisolated(unsafe) static var requests: [URLRequest] = []
    nonisolated(unsafe) static var offline = false

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        StubEdge.requests.append(request)
        if StubEdge.offline {
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet)); return
        }
        let reply = StubEdge.routes[request.url!.path]?(request) ?? Reply(status: 404, body: Data("{}".utf8))
        let res = HTTPURLResponse(url: request.url!, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: reply.headers)!
        client?.urlProtocol(self, didReceive: res, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: reply.body)
        client?.urlProtocolDidFinishLoading(self)
    }
}

func fixture(_ name: String) -> Data {
    try! Data(contentsOf: Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Fixtures")!)
}

@MainActor
final class LefineTests: XCTestCase {
    let ws = "ws_test456"
    let appId = "app_test123"
    let version = "mwyyo5z4-b51cf565"
    var dir: URL!
    var session: URLSession!

    override func setUp() async throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("lefine-tests-\(UUID().uuidString)")
        let cfg = URLSessionConfiguration.ephemeral
        cfg.protocolClasses = [StubEdge.self]
        session = URLSession(configuration: cfg)
        StubEdge.requests = []
        StubEdge.offline = false
        StubEdge.routes = [:]
        serve(["en": fixture("en"), "ru": fixture("ru")], revision: 3, etag: "\"m1\"")
    }

    override func tearDown() async throws { try? FileManager.default.removeItem(at: dir) }

    /// Serves a manifest listing `files`, and each file at its versioned path.
    func serve(_ files: [String: Data], revision: Int, etag: String, badSha: Bool = false, version v: String? = nil) {
        let ver = v ?? version
        var entries: [String] = []
        for (locale, body) in files {
            let hex = badSha ? String(repeating: "0", count: 64) : SHA256.hash(data: body).map { String(format: "%02x", $0) }.joined()
            let keys = Texts(json: body)!.keyCount
            entries.append(#""\#(locale)":{"version":"\#(ver)","sha256":"\#(hex)","keyCount":\#(keys)}"#)
            StubEdge.routes["/\(ws)/\(appId)/v/\(ver)/\(locale)/translations.json"] = { _ in .init(status: 200, body: body) }
        }
        let manifest = #"{"sourceLanguage":"en","revision":\#(revision),"languages":[{"code":"en","isSource":true}],"files":{\#(entries.joined(separator: ","))}}"#
        StubEdge.routes["/\(ws)/\(appId)/manifest.json"] = { req in
            if req.value(forHTTPHeaderField: "If-None-Match") == etag { return .init(status: 304, body: Data()) }
            return .init(status: 200, body: Data(manifest.utf8), headers: ["ETag": etag])
        }
    }

    func store(locale: String = "ru", canFetch: Bool = true) -> LefineStore {
        LefineStore(LefineConfig(workspaceId: ws, appId: appId, fallbackBundle: .module, cacheDirectory: dir, canFetch: canFetch, throttle: 0), locale: locale, session: session)
    }

    // MARK: Fetch, cache, 304

    func testFetchesOnlyActiveLocaleAndServesIt() async {
        let s = store()
        let r = await s.refresh()
        XCTAssertEqual(r, .updated(locale: "ru"))
        XCTAssertFalse(StubEdge.requests.contains { $0.url!.path.contains("/en/") }, "only the active locale")
        let file = StubEdge.requests.first { $0.url!.path.hasSuffix("translations.json") }!.url!
        XCTAssertEqual(file.path, "/\(ws)/\(appId)/v/\(version)/ru/translations.json")
        XCTAssertNil(file.query, "only the manifest carries sdk/env/rev")
        XCTAssertEqual(s.string("Hello"), "Привет")
        XCTAssertEqual(s.string("Space", table: "Keyboard"), "Пробел")
        XCTAssertEqual(s.string("Welcome, %@", "Ali"), "Добро пожаловать, Ali")
    }

    func testManifestRequestCarriesStatsSignal() async {
        await store().refresh()
        let url = StubEdge.requests.first!.url!
        let q = URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems!
        XCTAssertEqual(url.path, "/\(ws)/\(appId)/manifest.json")
        XCTAssertEqual(q.first { $0.name == "sdk" }?.value, "swift/\(lefineSDKVersion)")
        XCTAssertEqual(q.first { $0.name == "env" }?.value, "macos")
        XCTAssertNil(q.first { $0.name == "rev" }, "no rev before we hold a manifest")
    }

    func test304KeepsCopyAndSkipsDownload() async {
        let s = store()
        await s.refresh()
        StubEdge.requests = []
        let r = await s.refresh()
        XCTAssertEqual(r, .unchanged)
        XCTAssertEqual(StubEdge.requests.count, 1, "only the manifest, answered 304")
        XCTAssertEqual(StubEdge.requests[0].value(forHTTPHeaderField: "If-None-Match"), "\"m1\"")
        let q = URLComponents(url: StubEdge.requests[0].url!, resolvingAgainstBaseURL: false)!.queryItems!
        XCTAssertEqual(q.first { $0.name == "rev" }?.value, "3")
        XCTAssertEqual(s.string("Hello"), "Привет")
    }

    func testCacheHitInExtensionWithoutNetwork() async {
        await store().refresh()
        StubEdge.offline = true
        StubEdge.requests = []
        let ext = store(canFetch: false) // The keyboard: reads the App Group cache, never fetches.
        XCTAssertEqual(ext.string("Hello"), "Привет")
        if case .skipped = await ext.refresh() {} else { XCTFail("an extension never fetches") }
        XCTAssertTrue(StubEdge.requests.isEmpty)
    }

    func testThrottleSkipsAndForceAsks() async {
        let s = LefineStore(LefineConfig(workspaceId: ws, appId: appId, fallbackBundle: .module, cacheDirectory: dir, canFetch: true), locale: "ru", session: session)
        await s.refresh()
        if case .skipped = await s.refresh() {} else { XCTFail("inside 15 minutes") }
        let forced = await s.refresh(force: true)
        XCTAssertEqual(forced, .unchanged)
    }

    // MARK: Fallback to Bundle.main (the app's compiled String Catalog)

    func testOfflineFirstRunUsesFallbackBundle() async {
        StubEdge.offline = true
        let s = store(locale: "tr")
        if case .failed = await s.refresh() {} else { XCTFail() }
        XCTAssertEqual(s.string("Hello"), "Merhaba (bundle)")
        XCTAssertEqual(s.string("Only in bundle"), "Bundle only", "tr.lproj misses it: the source language's lproj")
        XCTAssertEqual(s.string("%lld songs", count: 1), "1 song (bundle)")
        XCTAssertEqual(s.string("%lld songs", count: 4), "4 songs (bundle)")
    }

    func testEdgeMissFallsBackToBundleThenKey() async {
        let s = store()
        await s.refresh()
        XCTAssertEqual(s.string("Only in bundle"), "Bundle only")
        XCTAssertEqual(s.string("nope.missing"), "nope.missing")
        XCTAssertNil(s.remoteText("nope.missing"))
    }

    // MARK: ICU plurals + Apple placeholders (fixture: the API's per-locale JSON)

    func testICUPluralWithLLDPicksCLDRCategory() async {
        let s = store()
        await s.refresh()
        XCTAssertEqual(s.string("%lld files", count: 0), "Нет файлов", "=0 wins")
        XCTAssertEqual(s.string("%lld files", count: 1), "1 файл")
        XCTAssertEqual(s.string("%lld files", count: 3), "3 файла")
        XCTAssertEqual(s.string("%lld files", count: 5), "5 файлов")
        XCTAssertEqual(s.string("%lld files", count: 21), "21 файл", "CLDR ru: 21 is one")
    }

    func testICUHashAndPositionalArg() async {
        let s = store()
        await s.refresh()
        XCTAssertEqual(s.string("%lld words in %@", count: 22, "Notes"), "22 слова в Notes")
        XCTAssertEqual(s.string("%lld words in %@", count: 5, "Notes"), "5 слов в Notes")
    }

    func testICUParser() {
        let m = "{n, plural, offset:1 =0 {nobody} one {you and # other} other {you and # others}} here"
        XCTAssertEqual(ICU.resolvePlurals(m, count: 0, locale: "en"), "nobody here")
        XCTAssertEqual(ICU.resolvePlurals(m, count: 2, locale: "en"), "you and 1 other here")
        XCTAssertEqual(ICU.resolvePlurals(m, count: 5, locale: "en"), "you and 4 others here")
        XCTAssertEqual(ICU.resolvePlurals("no plural {name}", count: 1, locale: "en"), "no plural {name}")
    }

    // MARK: Locale chain

    func testScriptAwareChain() {
        XCTAssertEqual(localeChain("zh-Hant-TW"), ["zh-hant-tw", "zh-hant"])
        XCTAssertEqual(localeChain("zh_TW"), ["zh-tw", "zh-hant"])
        XCTAssertEqual(localeChain("zh-CN"), ["zh-cn", "zh"])
        XCTAssertEqual(localeChain("zh-Hans"), ["zh-hans", "zh"])
        XCTAssertEqual(localeChain("pt-BR"), ["pt-br", "pt"])
        XCTAssertEqual(localeChain("sr-Latn"), ["sr-latn"])
    }

    func testRegionFallsBackToLanguage() async {
        let s = store(locale: "ru-RU")
        let r = await s.refresh()
        XCTAssertEqual(r, .updated(locale: "ru"), "ru-ru is not listed: ru is fetched")
        XCTAssertEqual(s.string("Hello"), "Привет")
    }

    // MARK: Integrity

    func testBadChecksumKeepsLastCopy() async {
        let s = store()
        await s.refresh()
        serve(["ru": Data(#"{"Localizable":{"Hello":"Evil"}}"#.utf8)], revision: 4, etag: "\"m2\"", badSha: true, version: "mwyyo5z5-b51cf566")
        if case .failed(let why) = await s.refresh(force: true) { XCTAssertTrue(why.contains("sha256")) } else { XCTFail() }
        XCTAssertEqual(s.string("Hello"), "Привет")
    }

    func testOlderRevisionIsIgnored() async {
        let s = store()
        await s.refresh()
        serve(["ru": Data(#"{"Localizable":{"Hello":"Old"}}"#.utf8)], revision: 2, etag: "\"old\"", version: "mwyyo5z0-b51cf560")
        let r = await s.refresh(force: true)
        XCTAssertEqual(r, .unchanged)
        XCTAssertEqual(s.string("Hello"), "Привет")
    }

    func testUnpublishedDropsCacheAndUsesBundle() async {
        let s = store(locale: "en")
        await s.refresh()
        XCTAssertEqual(s.string("Hello"), "Hello")
        StubEdge.routes["/\(ws)/\(appId)/manifest.json"] = { _ in .init(status: 404, body: Data(#"{"error":"unpublished"}"#.utf8)) }
        let r = await s.refresh(force: true)
        XCTAssertEqual(r, .unpublished)
        XCTAssertEqual(s.string("Hello"), "Hello (bundle)")
        XCTAssertEqual(store(locale: "en").string("Hello"), "Hello (bundle)", "the disk copy is gone too")
    }

    func testPlain404IsAFailureNotUnpublish() async {
        let s = store()
        await s.refresh()
        StubEdge.routes["/\(ws)/\(appId)/manifest.json"] = { _ in .init(status: 404, body: Data("{}".utf8)) }
        if case .failed = await s.refresh(force: true) {} else { XCTFail() }
        XCTAssertEqual(s.string("Hello"), "Привет")
    }

    func testPathLikeLocaleIsRefused() async {
        let s = store(locale: "../../etc")
        await s.refresh()
        XCTAssertFalse(StubEdge.requests.contains { $0.url!.path.contains("..") })
        let names = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        XCTAssertTrue(names.allSatisfy { !$0.contains("..") })
    }

    // MARK: Apple APIs through the written bundle

    func testBundleForAppleAPIsAndNewFolderPerRelease() async {
        let s = store()
        await s.refresh()
        let b1 = s.bundle()
        XCTAssertEqual(String(localized: "Hello", bundle: b1), "Привет")
        XCTAssertEqual(String(format: b1.localizedString(forKey: "%lld files", value: nil, table: nil), locale: Locale(identifier: "ru"), 5), "5 файлов")
        XCTAssertEqual(b1.localizedString(forKey: "Space", value: nil, table: "Keyboard"), "Пробел")

        let next = Data(#"{"Localizable":{"Hello":"Здравствуйте"}}"#.utf8)
        serve(["ru": next], revision: 4, etag: "\"m2\"", version: "mwyyo5z6-b51cf567")
        let r = await s.refresh(force: true)
        XCTAssertEqual(r, .updated(locale: "ru"))
        let b2 = s.bundle()
        XCTAssertNotEqual(b1.bundlePath, b2.bundlePath, "a Bundle never re-reads: new release, new folder")
        XCTAssertEqual(String(localized: "Hello", bundle: b2), "Здравствуйте")
        XCTAssertFalse(FileManager.default.fileExists(atPath: b1.bundlePath), "the old release is pruned")
    }

    func testObservationFiresOnUpdate() async {
        let s = store()
        let fired = expectation(description: "observed")
        withObservationTracking { _ = s.string("Hello") } onChange: { fired.fulfill() }
        await s.refresh()
        await fulfillment(of: [fired], timeout: 1)
    }

    func testUpdatesStream() async {
        let s = store()
        let stream = s.updates()
        await s.refresh()
        var it = stream.makeAsyncIterator()
        let first = await it.next()
        XCTAssertEqual(first, .updated(locale: "ru"))
    }
}
