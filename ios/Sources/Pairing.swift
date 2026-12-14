import Foundation
import Security

struct DeviceCredentials: Codable {
    let token: String
    let base: URL

    var cookie: HTTPCookie? {
        HTTPCookie.cookies(withResponseHeaderFields: [
            "Set-Cookie": "jord=\(token); Path=/api; Secure; HttpOnly; SameSite=Strict"
        ], for: base).first
    }
}

enum Credentials {
    static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: (Bundle.main.bundleIdentifier ?? "Jord") + ".bridge",
         kSecAttrAccount as String: "device"]
    }
    static func read() -> DeviceCredentials? {
        var q = query
        q[kSecReturnData as String] = true
        var data: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &data) == errSecSuccess,
              let raw = data as? Data else { return nil }
        return try? JSONDecoder().decode(DeviceCredentials.self, from: raw)
    }
    static func clear() { SecItemDelete(query as CFDictionary) }
    static func save(_ api: DeviceCredentials) throws {
        var q = query
        q[kSecValueData as String] = try JSONEncoder().encode(api)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        clear()
        guard SecItemAdd(q as CFDictionary, nil) == errSecSuccess else {
            throw BridgeError("Couldn’t save your device in Keychain.")
        }
    }
}


final class BridgeSession: NSObject, URLSessionTaskDelegate {
    static let shared = URLSession(configuration: .ephemeral, delegate: BridgeSession(), delegateQueue: nil)

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
