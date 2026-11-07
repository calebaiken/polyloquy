import Flutter
import UIKit
import Security

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  private var credentialChannel: FlutterMethodChannel?
  private static var credentialOwner: String?
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    guard let registrar = engineBridge.pluginRegistry.registrar(forPlugin: "PolyloquyCredentialVault") else { return }
    let channel = FlutterMethodChannel(name: "app.polyloquy/credentials", binaryMessenger: registrar.messenger())
    credentialChannel = channel
    channel.setMethodCallHandler { call, result in
      Self.handleCredential(call, result: result)
    }
  }

  // One device-only Keychain item. No arbitrary caller-selected key/access group.
  private static func handleCredential(_ call: FlutterMethodCall, result: FlutterResult) {
    func fail() { result(FlutterError(code: "protected_session_unavailable", message: "Protected session unavailable", details: nil)) }
    guard Thread.isMainThread else { fail(); return }
    if call.method == "open" {
      guard credentialOwner == nil else { fail(); return }
      let lease = UUID().uuidString
      credentialOwner = lease
      result(lease)
      return
    }
    guard let arguments = call.arguments as? [String: Any],
          let lease = arguments["lease"] as? String, lease == credentialOwner else { fail(); return }
    if call.method == "close" { credentialOwner = nil; result(nil); return }
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "app.polyloquy.owner-session.v1",
      kSecAttrAccount as String: "owner",
      kSecAttrSynchronizable as String: false
    ]
    switch call.method {
    case "read":
      var lookup = query
      lookup[kSecReturnData as String] = true
      lookup[kSecReturnAttributes as String] = true
      lookup[kSecMatchLimit as String] = kSecMatchLimitOne
      var output: CFTypeRef?
      let status = SecItemCopyMatching(lookup as CFDictionary, &output)
      if status == errSecItemNotFound { result(nil); return }
      guard status == errSecSuccess, let item = output as? [String: Any],
            let data = item[kSecValueData as String] as? Data, data.count <= 2560,
            item[kSecAttrAccessible as String] as? String == kSecAttrAccessibleWhenUnlockedThisDeviceOnly as String,
            let text = String(data: data, encoding: .utf8) else { fail(); return }
      result(text)
    case "replace":
      guard let text = arguments["value"] as? String, let data = text.data(using: .utf8),
            !data.isEmpty, data.count <= 2560 else { fail(); return }
      let attributes: [String: Any] = [kSecValueData as String: data,
        kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
      let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
      if status == errSecSuccess { result(nil); return }
      // Only an absent item may be added. Other update failures never delete it.
      guard status == errSecItemNotFound else { fail(); return }
      var insertion = query
      attributes.forEach { insertion[$0.key] = $0.value }
      guard SecItemAdd(insertion as CFDictionary, nil) == errSecSuccess else { fail(); return }
      result(nil)
    case "remove":
      let status = SecItemDelete(query as CFDictionary)
      guard status == errSecSuccess || status == errSecItemNotFound else { fail(); return }
      result(nil)
    default: result(FlutterMethodNotImplemented)
    }
  }
}
