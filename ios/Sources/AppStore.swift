import Foundation
import SwiftUI
import UIKit

struct PendingNativeEvent: Equatable {
    let id = UUID()
    let type: String
    let tab: String?

    var jsonPayload: String {
        var obj: [String: Any] = ["type": type]
        if let tab { obj["tab"] = tab }
        guard let data = try? JSONSerialization.data(withJSONObject: obj),
              let str = String(data: data, encoding: .utf8)
        else {
            return "{\"type\":\"\(type)\"}"
        }
        return str
    }
}

@MainActor
final class AppStore: ObservableObject {
    private static let serverURLKey = "jord_ios_server_url_v1"
    private static let themeBgKey = "jord_ios_theme_bg_v1"
    private static let themeModeKey = "jord_ios_theme_mode_v1"

    static let defaultServerURL = ""

    @Published var serverURL: String {
        didSet {
            UserDefaults.standard.set(serverURL, forKey: Self.serverURLKey)
        }
    }

    @Published var backgroundHex: String {
        didSet {
            UserDefaults.standard.set(backgroundHex, forKey: Self.themeBgKey)
        }
    }

    @Published var themeMode: String {
        didSet {
            UserDefaults.standard.set(themeMode, forKey: Self.themeModeKey)
        }
    }

    @Published var isWebReady: Bool = false
    @Published var isLoading: Bool = true
    @Published var loadError: String? = nil
    @Published var reloadNonce: UUID = UUID()
    @Published var showServerSettings: Bool = false
    @Published var pendingEvent: PendingNativeEvent? = nil

    var isDarkMode: Bool {
        themeMode != "light"
    }

    var preferredColorScheme: ColorScheme {
        isDarkMode ? .dark : .light
    }

    var backgroundColor: Color {
        Color(jordHex: backgroundHex)
    }

    var backgroundUIColor: UIColor {
        UIColor(jordHex: backgroundHex) ?? UIColor(red: 1.0 / 255.0, green: 4.0 / 255.0, blue: 9.0 / 255.0, alpha: 1.0)
    }

    var resolvedURL: URL? {
        let cleaned = Self.normalizeURL(serverURL)
        guard let base = URL(string: cleaned), base.scheme == "https", base == Credentials.read()?.base else { return nil }; return base
    }

    init() {
        let credentials = Credentials.read()
        if let cookie = credentials?.cookie { HTTPCookieStorage.shared.setCookie(cookie) }
        let savedURL = credentials?.base.absoluteString
        self.serverURL = Self.normalizeURL(savedURL ?? Self.defaultServerURL)
        self.backgroundHex = UserDefaults.standard.string(forKey: Self.themeBgKey) ?? "#000000"
        self.themeMode = UserDefaults.standard.string(forKey: Self.themeModeKey) ?? "dark"
    }

    static func normalizeURL(_ raw: String) -> String {
        var trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            return defaultServerURL
        }
        if !trimmed.lowercased().hasPrefix("http://") && !trimmed.lowercased().hasPrefix("https://") {
            trimmed = "https://\(trimmed)"
        }
        while trimmed.hasSuffix("/") {
            trimmed.removeLast()
        }
        return trimmed
    }

    func updateServerURL(_ raw: String) {
        let normalized = Self.normalizeURL(raw)
        serverURL = normalized
        loadError = nil
        isWebReady = false
        isLoading = true
        reloadNonce = UUID()
    }

    func triggerReload() {
        loadError = nil
        isLoading = true
        reloadNonce = UUID()
    }

    func updateTheme(mode: String, bgColor: String) {
        let normalizedMode = (mode.lowercased() == "light") ? "light" : "dark"
        if themeMode != normalizedMode {
            themeMode = normalizedMode
        }
        if UIColor(jordHex: bgColor) != nil && backgroundHex.lowercased() != bgColor.lowercased() {
            backgroundHex = bgColor
        }
    }

    func dispatchNativeEvent(type: String, tab: String? = nil) {
        pendingEvent = PendingNativeEvent(type: type, tab: tab)
    }

    func testConnection(urlString: String) async -> (ok: Bool, detail: String) {
        let normalized = Self.normalizeURL(urlString)
        guard let url = URL(string: "\(normalized)/api/health") else {
            return (false, "Invalid URL")
        }
        guard url.scheme == "https" else { return (false, "Use HTTPS") }
        var request = URLRequest(url: url)
        if let credentials = Credentials.read(), credentials.base.absoluteString == normalized {
            request.setValue("Bearer " + credentials.token, forHTTPHeaderField: "Authorization")
        }
        request.timeoutInterval = 6.0
        request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        let start = Date()
        do {
            let (data, response) = try await BridgeSession.shared.data(for: request)
            let elapsedMs = Int(Date().timeIntervalSince(start) * 1000)
            guard let http = response as? HTTPURLResponse else {
                return (false, "Unexpected response")
            }
            if http.statusCode == 401 {
                return (false, "Bridge reached. Enter a fresh code from ./jord pair.")
            }
            guard (200...299).contains(http.statusCode) else {
                return (false, "HTTP \(http.statusCode)")
            }
            if let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let model = json["defaultModel"] as? String {
                return (true, "Connected (\(elapsedMs) ms) · \(model)")
            }
            return (true, "Connected (\(elapsedMs) ms)")
        } catch {
            return (false, error.localizedDescription)
        }
    }
}
