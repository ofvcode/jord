import SwiftUI

struct ContentView: View {
    @ObservedObject var store: AppStore

    var body: some View {
        Group {
            if let base = store.resolvedURL, base.host != nil {
                NativeHome(store: store, base: base)
                    .id(base)
            } else {
                Button("Configure Jord Bridge") { store.showServerSettings = true }
            }
        }
        .preferredColorScheme(store.preferredColorScheme)
        .sheet(isPresented: $store.showServerSettings) {
            ServerSettingsSheet(store: store)
        }
    }
}

private struct NativeHome: View {
    @ObservedObject var store: AppStore
    @State private var workspace: Workspace
    @Environment(\.scenePhase) private var phase

    init(store: AppStore, base: URL) {
        self.store = store
        _workspace = State(initialValue: Workspace(base: base))
    }

    var body: some View {
        @Bindable var hub = workspace
        NavigationStack(path: $hub.path) {
            SessionBrowser(store: store, hub: hub)
                .navigationDestination(for: String.self) { id in
                    if let session = hub.sessions.first(where: { $0.id == id }) {
                        ChatScreen(hub: hub, session: session).id(id)
                    } else {
                        ContentUnavailableView("Session unavailable", systemImage: "bubble.left")
                    }
                }
        }
        .environment(hub)
        .task(id: phase == .background ? nil : store.reloadNonce) {
            if phase != .background { await hub.watch() }
        }
        .onChange(of: hub.path) { _, path in
            if path.isEmpty { Task { await hub.refresh() } }
        }
        .onChange(of: store.pendingEvent, initial: true) { _, event in
            guard let event else { return }
            store.pendingEvent = nil
            switch event.type {
            case "openNewChat":
                hub.web = nil
                Task { await hub.create() }
            case "openTab":
                if let tab = event.tab, tab != "chat" {
                    hub.web = WebDestination(tab: tab)
                } else {
                    hub.web = nil
                    hub.path = []
                }
            default: break
            }
        }
        .sheet(item: $hub.web, onDismiss: { Task { await hub.refresh() } }) { destination in
            WebTools(store: store, destination: destination)
        }
        .alert("Jord", isPresented: Binding(get: { hub.errorMessage != nil }, set: { if !$0 { hub.errorMessage = nil } })) {
            Button("OK") { hub.errorMessage = nil }
        } message: { Text(hub.errorMessage ?? "") }
    }
}

private struct WebTools: View {
    @ObservedObject var store: AppStore
    let destination: WebDestination
    @Environment(\.dismiss) private var dismiss
    @State private var mounted = false

    var body: some View {
        ZStack {
            store.backgroundColor.ignoresSafeArea()
            if mounted { JordWebView(store: store, destination: destination) }
            if let error = store.loadError {
                ContentUnavailableView {
                    Label("Connection interrupted", systemImage: "wifi.exclamationmark")
                } description: { Text(error) } actions: {
                    Button("Retry") { store.triggerReload() }
                }.background(store.backgroundColor)
            } else if !store.isWebReady {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity).background(store.backgroundColor)
            }
        }
        .presentationDragIndicator(.visible)
        .safeAreaInset(edge: .top) {
            HStack {
                Text(destinationTitle).font(.headline)
                Spacer()
                Button("Done") { dismiss() }
                    .font(.subheadline.weight(.semibold))
                    .padding(.horizontal, 14)
                    .padding(.vertical, 6)
                    .jordGlassCapsule(interactive: true)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
        }
        .onAppear {
            store.isWebReady = false
            store.loadError = nil
            mounted = true
        }
        .sheet(isPresented: $store.showServerSettings) { ServerSettingsSheet(store: store) }
    }

    private var destinationTitle: String {
        switch destination.tab {
        case "screen": return "Live Screen"
        case "usage": return "Usage"
        case "routines": return "Routines"
        case "hub": return "Hermes Hub"
        default: return "Jord Web"
        }
    }
}
