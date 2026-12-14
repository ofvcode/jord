import SwiftUI
import UIKit

@MainActor
final class JordAppDelegate: NSObject, UIApplicationDelegate {
    static var pendingShortcutType: String?
    static var onShortcut: ((String) -> Void)?

    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        if let shortcut = options.shortcutItem {
            Self.pendingShortcutType = shortcut.type
        }
        let config = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        config.delegateClass = JordSceneDelegate.self
        return config
    }
}

@MainActor
final class JordSceneDelegate: NSObject, UIWindowSceneDelegate {
    func windowScene(
        _ windowScene: UIWindowScene,
        performActionFor shortcutItem: UIApplicationShortcutItem,
        completionHandler: @escaping (Bool) -> Void
    ) {
        if let handler = JordAppDelegate.onShortcut {
            handler(shortcutItem.type)
        } else {
            JordAppDelegate.pendingShortcutType = shortcutItem.type
        }
        completionHandler(true)
    }
}

@main
struct JordApp: App {
    @UIApplicationDelegateAdaptor(JordAppDelegate.self) private var appDelegate
    @StateObject private var store = AppStore()

    var body: some Scene {
        WindowGroup {
            ContentView(store: store)
                .onAppear {
                    let appStore = store
                    JordAppDelegate.onShortcut = { [weak appStore] type in
                        guard let appStore else { return }
                        Self.handleShortcut(type, store: appStore)
                    }
                    if let pending = JordAppDelegate.pendingShortcutType {
                        JordAppDelegate.pendingShortcutType = nil
                        Self.handleShortcut(pending, store: appStore)
                    }
                }
                .onOpenURL { url in
                    Self.handleDeepLink(url, store: store)
                }
        }
    }

    private static func handleShortcut(_ shortcutType: String, store: AppStore) {
        switch shortcutType {
        case "io.github.ofvcode.jord.newchat":
            store.dispatchNativeEvent(type: "openNewChat")
        case "io.github.ofvcode.jord.screen":
            store.dispatchNativeEvent(type: "openTab", tab: "screen")
        case "io.github.ofvcode.jord.usage":
            store.dispatchNativeEvent(type: "openTab", tab: "usage")
        default:
            break
        }
    }

    private static func handleDeepLink(_ url: URL, store: AppStore) {
        guard url.scheme?.lowercased() == "jord" else { return }
        let host = (url.host ?? "").lowercased()
        switch host {
        case "new", "newchat":
            store.dispatchNativeEvent(type: "openNewChat")
        case "chat", "screen", "routines", "usage", "hub":
            store.dispatchNativeEvent(type: "openTab", tab: host)
        case "settings":
            store.showServerSettings = true
        default:
            break
        }
    }
}
