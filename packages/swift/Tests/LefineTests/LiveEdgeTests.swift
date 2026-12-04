import XCTest
@testable import Lefine

/// Against the real edge. Skipped unless LEFINE_LIVE_APP=app_... (a published app) is set.
final class LiveEdgeTests: XCTestCase {
    func testLiveManifestFileAnd304() async throws {
        guard let appId = ProcessInfo.processInfo.environment["LEFINE_LIVE_APP"] else { throw XCTSkip("set LEFINE_LIVE_APP") }
        let locale = ProcessInfo.processInfo.environment["LEFINE_LIVE_LOCALE"] ?? "en"
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("lefine-live-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let c = LefineClient(LefineConfig(appId: appId, cacheDirectory: dir), session: URLSession(configuration: .ephemeral))
        let first = await c.refresh(locales: [locale])
        XCTAssertEqual(first, .updated(locales: [locale]))
        let second = await c.refresh(locales: [locale])
        XCTAssertEqual(second, .unchanged, "the edge answers 304 to our ETag")
    }
}
