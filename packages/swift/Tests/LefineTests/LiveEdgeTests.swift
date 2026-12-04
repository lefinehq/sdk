import XCTest
@testable import Lefine

/// Against the real edge. Skipped unless LEFINE_LIVE_WORKSPACE=ws_... and LEFINE_LIVE_APP=app_... (a published app) are set.
@MainActor
final class LiveEdgeTests: XCTestCase {
    func testLiveManifestFileAnd304() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let appId = env["LEFINE_LIVE_APP"], let ws = env["LEFINE_LIVE_WORKSPACE"] else { throw XCTSkip("set LEFINE_LIVE_WORKSPACE and LEFINE_LIVE_APP") }
        let locale = ProcessInfo.processInfo.environment["LEFINE_LIVE_LOCALE"] ?? "en"
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("lefine-live-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let c = await LefineStore(LefineConfig(workspaceId: ws, appId: appId, cacheDirectory: dir, canFetch: true), locale: locale, session: URLSession(configuration: .ephemeral))
        let first = await c.refresh()
        XCTAssertEqual(first, .updated(locale: locale))
        let second = await c.refresh(force: true)
        XCTAssertEqual(second, .unchanged, "the edge answers 304 to our ETag")
    }
}
