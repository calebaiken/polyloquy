import UIKit
import XCTest

class RunnerTests: XCTestCase {

  func testInstalledIdentityAndLaunchAssets() throws {
    let app = Bundle.main
    XCTAssertEqual(app.bundleIdentifier, "dev.polyloquy.polyloquy")
    XCTAssertEqual(app.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String, "Polyloquy")
    XCTAssertEqual(app.object(forInfoDictionaryKey: "UILaunchStoryboardName") as? String, "LaunchScreen")
    let image = try XCTUnwrap(UIImage(named: "LaunchImage", in: app, compatibleWith: nil))
    XCTAssertEqual(image.size, CGSize(width: 92, height: 92))
  }

  func testNoInsecureTransportOverrides() {
    let settings = Bundle.main.object(forInfoDictionaryKey: "NSAppTransportSecurity") as? [String: Any]
    XCTAssertNotEqual(settings?["NSAllowsArbitraryLoads"] as? Bool, true)
    XCTAssertNil(settings?["NSExceptionDomains"])
  }

}
