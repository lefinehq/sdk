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

final class LefineTests: XCTestCase {
    let appId = "app_test123"
    let version = "mwyyo5z4-b51cf565"
    let en = Data(#"{"home":{"title":"Hello","greet":"Hi {name}"},"flat.key":"Flat"}"#.utf8)
    var dir: URL!
    var session: URLSession!

    override func setUp() {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("lefine-tests-\(UUID().uuidString)")
        let cfg = URLSessionConfiguration.ephemeral
        cfg.protocolClasses = [StubEdge.self]
        session = URLSession(configuration: cfg)
        StubEdge.requests = []
        StubEdge.offline = false
        StubEdge.routes = [:]
        serve(en: en, revision: 3, etag: "\"m1\"")
    }

    override func tearDown() { try? FileManager.default.removeItem(at: dir) }

    func serve(en body: Data, revision: Int, etag: String, sha: String? = nil, keyCount: Int = 3) {
        let hex = sha ?? SHA256.hash(data: body).map { String(format: "%02x", $0) }.joined()
        let manifest = """
        {"sourceLanguage":"en","revision":\(revision),"languages":[{"code":"en","isSource":true}],
         "files":{"en":{"version":"\(version)","sha256":"\(hex)","keyCount":\(keyCount)}}}
        """
        StubEdge.routes["/\(appId)/manifest.json"] = { req in
            if req.value(forHTTPHeaderField: "If-None-Match") == etag { return .init(status: 304, body: Data()) }
            return .init(status: 200, body: Data(manifest.utf8), headers: ["ETag": etag])
        }
        StubEdge.routes["/\(appId)/v/\(version)/en/translations.json"] = { _ in .init(status: 200, body: body) }
    }

    func client() -> LefineClient {
        LefineClient(LefineConfig(appId: appId, sourceLocale: "en", bundle: Bundle.module, cacheDirectory: dir), session: session)
    }

    func testFetchVerifiesAndServes() async {
        let c = client()
        let result = await c.refresh(locales: ["en"])
        XCTAssertEqual(result, .updated(locales: ["en"]))
        XCTAssertEqual(c.string("home.title", locale: "en"), "Hello")
        XCTAssertEqual(c.string("home.greet", locale: "en", ["name": "Ali"]), "Hi Ali")
        XCTAssertEqual(c.string("flat.key", locale: "en"), "Flat")
    }

    func testManifestRequestCarriesStatsSignal() async {
        await client().refresh(locales: ["en"])
        let url = StubEdge.requests.first!.url!
        let q = URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems!
        XCTAssertEqual(url.path, "/\(appId)/manifest.json")
        XCTAssertEqual(q.first { $0.name == "sdk" }?.value, "swift/\(lefineSDKVersion)")
        XCTAssertEqual(q.first { $0.name == "env" }?.value, "macos")
        XCTAssertNil(q.first { $0.name == "rev" }, "no rev before we hold a manifest")
    }

    func testCacheHitSurvivesRestartWithoutNetwork() async {
        await client().refresh(locales: ["en"])
        StubEdge.offline = true
        let fresh = client() // A new process: the keyboard extension, or the next launch.
        XCTAssertEqual(fresh.string("home.title", locale: "en"), "Hello")
        if case .failed = await fresh.refresh(locales: ["en"]) {} else { XCTFail("offline refresh must report failed") }
        XCTAssertEqual(fresh.string("home.title", locale: "en"), "Hello")
    }

    func test304KeepsCopyAndSkipsDownload() async {
        let c = client()
        await c.refresh(locales: ["en"])
        StubEdge.requests = []
        let result = await c.refresh(locales: ["en"])
        XCTAssertEqual(result, .unchanged)
        XCTAssertEqual(StubEdge.requests.count, 1, "only the manifest, answered 304")
        XCTAssertEqual(StubEdge.requests[0].value(forHTTPHeaderField: "If-None-Match"), "\"m1\"")
        let q = URLComponents(url: StubEdge.requests[0].url!, resolvingAgainstBaseURL: false)!.queryItems!
        XCTAssertEqual(q.first { $0.name == "rev" }?.value, "3")
        XCTAssertEqual(c.string("home.title", locale: "en"), "Hello")
    }

    func testOfflineFirstRunUsesBundle() async {
        StubEdge.offline = true
        let c = client()
        if case .failed = await c.refresh(locales: ["en"]) {} else { XCTFail() }
        XCTAssertEqual(c.string("home.title", locale: "en"), "Bundled hello")
    }

    func testUnknownKeyReturnsKey() async {
        let c = client()
        await c.refresh(locales: ["en"])
        XCTAssertEqual(c.string("nope.missing", locale: "en"), "nope.missing")
        XCTAssertNil(c.text("nope.missing", locale: "en"))
    }

    func testLocaleFallsBackToLanguageThenSource() async {
        let c = client()
        await c.refresh(locales: ["en"])
        XCTAssertEqual(c.string("home.title", locale: "en_GB"), "Hello")
        XCTAssertEqual(c.string("home.title", locale: "tr"), "Hello", "no tr anywhere: the source language")
    }

    func testBadChecksumKeepsLastCopy() async {
        let c = client()
        await c.refresh(locales: ["en"])
        let tampered = Data(#"{"home":{"title":"Evil","greet":"x"},"flat.key":"y"}"#.utf8)
        serve(en: tampered, revision: 4, etag: "\"m2\"", sha: String(repeating: "0", count: 64))
        StubEdge.routes["/\(appId)/v/\(version)/en/translations.json"] = { _ in .init(status: 200, body: tampered) }
        if case .failed(let why) = await c.refresh(locales: ["en"]) { XCTAssertTrue(why.contains("sha256")) } else { XCTFail() }
        XCTAssertEqual(c.string("home.title", locale: "en"), "Hello")
    }

    func testOlderRevisionIsIgnored() async {
        let c = client()
        await c.refresh(locales: ["en"])
        serve(en: Data(#"{"a":"b"}"#.utf8), revision: 2, etag: "\"old\"", keyCount: 1)
        let r = await c.refresh(locales: ["en"])
        XCTAssertEqual(r, .unchanged)
        XCTAssertEqual(c.string("home.title", locale: "en"), "Hello")
    }

    func testUnpublishedDropsCacheAndUsesBundle() async {
        let c = client()
        await c.refresh(locales: ["en"])
        StubEdge.routes["/\(appId)/manifest.json"] = { _ in .init(status: 404, body: Data(#"{"error":"unpublished"}"#.utf8)) }
        let r = await c.refresh(locales: ["en"])
        XCTAssertEqual(r, .unpublished)
        XCTAssertEqual(c.string("home.title", locale: "en"), "Bundled hello")
        XCTAssertEqual(client().string("home.title", locale: "en"), "Bundled hello", "the disk copy is gone too")
    }

    func testPlain404IsAFailureNotUnpublish() async {
        let c = client()
        await c.refresh(locales: ["en"])
        StubEdge.routes["/\(appId)/manifest.json"] = { _ in .init(status: 404, body: Data("{}".utf8)) }
        if case .failed = await c.refresh(locales: ["en"]) {} else { XCTFail() }
        XCTAssertEqual(c.string("home.title", locale: "en"), "Hello")
    }

    func testPathLikeLocaleIsRefused() async {
        let c = client()
        await c.refresh(locales: ["en", "../../etc"])
        XCTAssertFalse(StubEdge.requests.contains { $0.url!.path.contains("..") })
        XCTAssertEqual(c.string("home.title", locale: "../en"), "Hello", "falls through to the source language")
        let names = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        XCTAssertTrue(names.allSatisfy { !$0.contains("..") })
    }
}
