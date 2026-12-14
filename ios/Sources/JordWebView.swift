import SafariServices
import SwiftUI
import UIKit
import WebKit

/// WKWebView subclass tailored for Jord's React + Astryx shell:
/// - Suppresses the redundant Safari keyboard accessory bar above the Astryx composer
/// - Supports iPad / hardware keyboard shortcuts (Cmd+N, Cmd+R, Cmd+,)
final class JordWKWebView: WKWebView {
    var onNewChatShortcut: (() -> Void)?
    var onReloadShortcut: (() -> Void)?
    var onSettingsShortcut: (() -> Void)?

    override var inputAccessoryView: UIView? {
        nil
    }

    override var keyCommands: [UIKeyCommand]? {
        [
            UIKeyCommand(title: "New Chat", action: #selector(handleNewChatKey), input: "n", modifierFlags: .command),
            UIKeyCommand(title: "Reload", action: #selector(handleReloadKey), input: "r", modifierFlags: .command),
            UIKeyCommand(title: "Server Settings", action: #selector(handleSettingsKey), input: ",", modifierFlags: .command),
        ]
    }

    @objc private func handleNewChatKey() {
        onNewChatShortcut?()
    }

    @objc private func handleReloadKey() {
        onReloadShortcut?()
    }

    @objc private func handleSettingsKey() {
        onSettingsShortcut?()
    }
}

struct JordWebView: UIViewRepresentable {
    @ObservedObject var store: AppStore
    let destination: WebDestination
    @Environment(\.scenePhase) private var phase

    func makeCoordinator() -> Coordinator {
        Coordinator(store: store, destination: destination)
    }

    func makeUIView(context: Context) -> JordWKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.allowsAirPlayForMediaPlayback = true
        config.allowsPictureInPictureMediaPlayback = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.defaultWebpagePreferences.allowsContentJavaScript = true

        let ucc = WKUserContentController()
        let bootstrapJS = """
        window.__JORD_IOS_NATIVE__ = { platform: "ios", version: "1.0.0" };
        document.documentElement.setAttribute("data-jord-native", "ios");
        """
        ucc.addUserScript(WKUserScript(
            source: bootstrapJS,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        ))
        ucc.add(context.coordinator.bridge, name: NativeBridge.handlerName)
        config.userContentController = ucc

        let webView = JordWKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = false
        webView.allowsLinkPreview = true
        webView.isOpaque = false
        webView.backgroundColor = store.backgroundUIColor
        webView.underPageBackgroundColor = store.backgroundUIColor
        webView.scrollView.backgroundColor = store.backgroundUIColor
        webView.scrollView.bounces = false
        webView.scrollView.alwaysBounceVertical = false
        webView.scrollView.alwaysBounceHorizontal = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.showsHorizontalScrollIndicator = false
        webView.scrollView.showsVerticalScrollIndicator = false
        webView.customUserAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) JordIOS/1.0.0 Mobile/15E148"

        #if DEBUG
        if #available(iOS 16.4, *) {
            webView.isInspectable = true
        }
        #endif

        let appStore = store
        webView.onNewChatShortcut = { [weak appStore] in
            appStore?.dispatchNativeEvent(type: "openNewChat")
        }
        webView.onReloadShortcut = { [weak appStore] in
            appStore?.triggerReload()
        }
        webView.onSettingsShortcut = { [weak appStore] in
            appStore?.showServerSettings = true
        }

        context.coordinator.webView = webView
        context.coordinator.bridge.attach(webView: webView)
        context.coordinator.loadCurrentURL(in: webView)
        return webView
    }

    func updateUIView(_ webView: JordWKWebView, context: Context) {
        let bg = store.backgroundUIColor
        if webView.backgroundColor != bg {
            webView.backgroundColor = bg
            webView.scrollView.backgroundColor = bg
            webView.underPageBackgroundColor = bg
        }

        if context.coordinator.lastReloadNonce != store.reloadNonce {
            context.coordinator.lastReloadNonce = store.reloadNonce
            context.coordinator.loadCurrentURL(in: webView)
        }

        defer { if phase != .inactive { context.coordinator.lastPhase = phase } }
        if store.isWebReady, !context.coordinator.opened {
            context.coordinator.opened = true
            let event = PendingNativeEvent(type: "openTab", tab: destination.tab)
            let takeover = destination.takeControl ? "sessionStorage.setItem('jord_screen_autotakeover', '1');" : ""
            let js = takeover + "window.dispatchEvent(new CustomEvent('jord:native', { detail: \(event.jsonPayload) }));"
            webView.evaluateJavaScript(js, completionHandler: nil)
        } else if store.isWebReady, phase == .active, context.coordinator.lastPhase == .background {
            webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('jord:native', { detail: {type:'foreground'} }));", completionHandler: nil)
        }
    }

    static func dismantleUIView(_ uiView: JordWKWebView, coordinator: Coordinator) {
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: NativeBridge.handlerName)
        uiView.navigationDelegate = nil
        uiView.uiDelegate = nil
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        let store: AppStore
        let bridge: NativeBridge
        weak var webView: WKWebView?
        var lastReloadNonce: UUID
        let destination: WebDestination
        var opened = false
        var lastPhase: ScenePhase = .active

        init(store: AppStore, destination: WebDestination) {
            self.store = store
            self.destination = destination
            self.bridge = NativeBridge(store: store)
            self.lastReloadNonce = store.reloadNonce
            super.init()
        }

        func loadCurrentURL(in webView: WKWebView) {
            guard let url = store.resolvedURL else {
                store.isLoading = false
                store.loadError = "Invalid Jord bridge URL: \(store.serverURL)"
                return
            }
            store.loadError = nil
            store.isLoading = true
            opened = false
            let target = destination.sessionID.map { url.appending(queryItems: [URLQueryItem(name: "chat", value: $0)]) } ?? url
            var request = URLRequest(url: target)
            request.timeoutInterval = 20
            guard let credentials = Credentials.read(), credentials.base == url, let cookie = credentials.cookie else { return }
            webView.configuration.websiteDataStore.httpCookieStore.setCookie(cookie) {
                webView.load(request)
            }
        }

        private func isBridgeOrigin(_ url: URL) -> Bool {
            guard let bridgeURL = store.resolvedURL else { return false }
            return url.scheme == "https" && url.host?.lowercased() == bridgeURL.host?.lowercased()
                && (url.port ?? defaultPort(for: url.scheme)) == (bridgeURL.port ?? defaultPort(for: bridgeURL.scheme))
        }

        private func defaultPort(for scheme: String?) -> Int {
            (scheme?.lowercased() == "https") ? 443 : 80
        }

        // MARK: - WKNavigationDelegate

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            store.isLoading = true
            store.loadError = nil
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            store.isLoading = false
            store.loadError = nil
            // Fallback readiness in case a cached older web bundle doesn't emit `ready`
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: 250_000_000)
                if !self.store.isWebReady {
                    self.store.isWebReady = true
                }
            }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            handleLoadError(error)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            handleLoadError(error)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            // iOS reclaimed WebContent while backgrounded — recover transparently
            store.isWebReady = false
            webView.reload()
        }

        private func handleLoadError(_ error: Error) {
            let nsErr = error as NSError
            if nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorCancelled {
                return
            }
            store.isLoading = false
            store.isWebReady = false
            store.loadError = error.localizedDescription
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            guard let url = navigationAction.request.url else {
                decisionHandler(.allow)
                return
            }

            let scheme = url.scheme?.lowercased() ?? ""
            if scheme == "about" || scheme == "blob" || scheme == "data" {
                decisionHandler(.allow)
                return
            }

            if scheme == "http" || scheme == "https" {
                if isBridgeOrigin(url) {
                    decisionHandler(.allow)
                    return
                }
                if navigationAction.navigationType == .linkActivated || navigationAction.targetFrame == nil {
                    bridge.presentExternalURL(url)
                    decisionHandler(.cancel)
                    return
                }
                decisionHandler(.allow)
                return
            }

            UIApplication.shared.open(url)
            decisionHandler(.cancel)
        }

        // MARK: - WKUIDelegate

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            if let url = navigationAction.request.url {
                if isBridgeOrigin(url) {
                    webView.load(navigationAction.request)
                } else {
                    bridge.presentExternalURL(url)
                }
            }
            return nil
        }

        func webView(
            _ webView: WKWebView,
            requestMediaCapturePermissionFor origin: WKSecurityOrigin,
            initiatedByFrame frame: WKFrameInfo,
            type: WKMediaCaptureType,
            decisionHandler: @escaping (WKPermissionDecision) -> Void
        ) {
            if let bridgeHost = store.resolvedURL?.host?.lowercased(),
               origin.host.lowercased() == bridgeHost {
                decisionHandler(.grant)
            } else {
                decisionHandler(.prompt)
            }
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptAlertPanelWithMessage message: String,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping () -> Void
        ) {
            guard let presenter = NativeBridge.topViewController() else {
                completionHandler()
                return
            }
            let alert = UIAlertController(title: "Jord", message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
            presenter.present(alert, animated: true)
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptConfirmPanelWithMessage message: String,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping (Bool) -> Void
        ) {
            guard let presenter = NativeBridge.topViewController() else {
                completionHandler(false)
                return
            }
            let alert = UIAlertController(title: "Jord", message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
            presenter.present(alert, animated: true)
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptTextInputPanelWithPrompt prompt: String,
            defaultText: String?,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping (String?) -> Void
        ) {
            guard let presenter = NativeBridge.topViewController() else {
                completionHandler(nil)
                return
            }
            let alert = UIAlertController(title: "Jord", message: prompt, preferredStyle: .alert)
            alert.addTextField { tf in
                tf.text = defaultText
            }
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in
                completionHandler(alert.textFields?.first?.text)
            })
            presenter.present(alert, animated: true)
        }
    }
}
