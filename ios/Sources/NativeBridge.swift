import Foundation
import SafariServices
import UIKit
import WebKit

@MainActor
final class NativeBridge: NSObject, WKScriptMessageHandler {
    static let handlerName = "jord"

    private weak var store: AppStore?
    private weak var webView: WKWebView?

    private let lightImpact = UIImpactFeedbackGenerator(style: .light)
    private let mediumImpact = UIImpactFeedbackGenerator(style: .medium)
    private let heavyImpact = UIImpactFeedbackGenerator(style: .heavy)
    private let softImpact = UIImpactFeedbackGenerator(style: .soft)
    private let rigidImpact = UIImpactFeedbackGenerator(style: .rigid)
    private let selectionFeedback = UISelectionFeedbackGenerator()
    private let notificationFeedback = UINotificationFeedbackGenerator()

    init(store: AppStore) {
        self.store = store
        super.init()
    }

    func attach(webView: WKWebView) {
        self.webView = webView
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        guard message.name == Self.handlerName,
              let body = message.body as? [String: Any],
              let action = body["action"] as? String
        else {
            return
        }

        handleAction(
            action: action,
            style: body["style"] as? String,
            mode: body["mode"] as? String,
            bgColor: body["bgColor"] as? String,
            text: body["text"] as? String,
            urlString: body["url"] as? String
        )
    }

    private func handleAction(
        action: String,
        style: String?,
        mode: String?,
        bgColor: String?,
        text: String?,
        urlString: String?
    ) {
        switch action {
        case "ready":
            store?.isWebReady = true
            store?.isLoading = false
            store?.loadError = nil

        case "haptic":
            triggerHaptic(style ?? "light")

        case "setTheme":
            if let mode, let bgColor {
                store?.updateTheme(mode: mode, bgColor: bgColor)
                if let uiColor = UIColor(jordHex: bgColor) {
                    webView?.backgroundColor = uiColor
                    webView?.scrollView.backgroundColor = uiColor
                    webView?.underPageBackgroundColor = uiColor
                }
            }

        case "copy":
            if let text {
                UIPasteboard.general.string = text
                triggerHaptic("light")
            }

        case "share":
            presentShareSheet(text: text, urlString: urlString)

        case "openExternal":
            if let urlString, let url = URL(string: urlString) {
                presentExternalURL(url)
            }

        case "openServerSettings":
            triggerHaptic("selection")
            store?.showServerSettings = true

        default:
            break
        }
    }

    func triggerHaptic(_ style: String) {
        switch style {
        case "medium":
            mediumImpact.prepare()
            mediumImpact.impactOccurred()
        case "heavy":
            heavyImpact.prepare()
            heavyImpact.impactOccurred()
        case "soft":
            softImpact.prepare()
            softImpact.impactOccurred()
        case "rigid":
            rigidImpact.prepare()
            rigidImpact.impactOccurred()
        case "selection":
            selectionFeedback.prepare()
            selectionFeedback.selectionChanged()
        case "success":
            notificationFeedback.prepare()
            notificationFeedback.notificationOccurred(.success)
        case "warning":
            notificationFeedback.prepare()
            notificationFeedback.notificationOccurred(.warning)
        case "error":
            notificationFeedback.prepare()
            notificationFeedback.notificationOccurred(.error)
        default:
            lightImpact.prepare()
            lightImpact.impactOccurred()
        }
    }

    func presentShareSheet(text: String?, urlString: String?) {
        var items: [Any] = []
        if let text, !text.isEmpty { items.append(text) }
        if let urlString, let url = URL(string: urlString) { items.append(url) }
        guard !items.isEmpty, let presenter = Self.topViewController() else { return }

        let controller = UIActivityViewController(activityItems: items, applicationActivities: nil)
        if let popover = controller.popoverPresentationController {
            popover.sourceView = presenter.view
            popover.sourceRect = CGRect(
                x: presenter.view.bounds.midX,
                y: presenter.view.bounds.midY,
                width: 1,
                height: 1
            )
            popover.permittedArrowDirections = []
        }
        presenter.present(controller, animated: true)
    }

    func presentExternalURL(_ url: URL) {
        let scheme = url.scheme?.lowercased() ?? ""
        if scheme == "http" || scheme == "https" {
            guard let presenter = Self.topViewController() else {
                UIApplication.shared.open(url)
                return
            }
            let safari = SFSafariViewController(url: url)
            safari.dismissButtonStyle = .done
            if let bg = store?.backgroundUIColor {
                safari.preferredBarTintColor = bg
            }
            presenter.present(safari, animated: true)
        } else {
            UIApplication.shared.open(url)
        }
    }

    static func topViewController() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let activeWindow = scenes
            .flatMap(\.windows)
            .first(where: \.isKeyWindow) ?? scenes.flatMap(\.windows).first
        var top = activeWindow?.rootViewController
        while let presented = top?.presentedViewController {
            top = presented
        }
        return top
    }
}
