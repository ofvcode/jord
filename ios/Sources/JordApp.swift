import SwiftUI
import Security

private enum Credentials {
    static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: (Bundle.main.bundleIdentifier ?? "Jord") + ".bridge",
         kSecAttrAccount as String: "device"]
    }
    static func read() -> JordAPI? {
        var q = query
        q[kSecReturnData as String] = true
        var data: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &data) == errSecSuccess,
              let raw = data as? Data else { return nil }
        return try? JSONDecoder().decode(JordAPI.self, from: raw)
    }
    static func clear() { SecItemDelete(query as CFDictionary) }
    static func save(_ api: JordAPI) throws {
        var q = query
        q[kSecValueData as String] = try JSONEncoder().encode(api)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        clear()
        guard SecItemAdd(q as CFDictionary, nil) == errSecSuccess else {
            throw BridgeError("Couldn’t save your device in Keychain.")
        }
    }
}

@main
struct JordApp: App {
    @State private var api = Credentials.read()
    var body: some Scene {
        WindowGroup {
            if let api {
                Sessions(api: api) { Credentials.clear(); self.api = nil }
            } else {
                PairDevice { self.api = $0 }
            }
        }
    }
}

private struct PairDevice: View {
    let connected: (JordAPI) -> Void
    @State private var address = ""
    @State private var code = ""
    @State private var busy = false
    @State private var problem: String?
    struct Paired: Decodable { let token: String }
    var body: some View {
        VStack(spacing: 18) {
            AgentAtWorkView(model: nil, size: 100, working: busy)
            Text("Connect your Hermes").font(.title2.bold())
            Text("Enter your bridge address and the one-time code from ./jord pair.")
                .multilineTextAlignment(.center).foregroundStyle(.secondary)
            TextField("https://your-bridge.example", text: $address)
                .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
            SecureField("Pairing code", text: $code).textContentType(.oneTimeCode)
            if let problem { Text(problem).foregroundStyle(.orange).font(.footnote) }
            Button(busy ? "Connecting…" : "Connect") { Task { await pair() } }
                .buttonStyle(.borderedProminent).disabled(busy || code.isEmpty || address.isEmpty)
        }
        .textFieldStyle(.roundedBorder).padding(28).frame(maxWidth: 440)
    }
    private func pair() async {
        guard let base = URL(string: address.trimmingCharacters(in: .whitespacesAndNewlines)),
              base.scheme == "https", base.host != nil, base.user == nil, base.password == nil,
              base.query == nil, base.fragment == nil, ["","/"].contains(base.path) else {
            problem = "Use the HTTPS address of your bridge, without a path."
            return
        }
        busy = true
        defer { busy = false }
        do {
            let pair: Paired = try await JordAPI(token: "pair", base: base).request("pair", method: "POST", body: ["code": code])
            let api = JordAPI(token: pair.token, base: base)
            try Credentials.save(api)
            connected(api)
        } catch { problem = error.localizedDescription }
    }
}

@Observable @MainActor final class Workspace {
    let api: JordAPI
    var sessions: [SessionSummary] = []
    var requests: [Inbox.Item] = []
    var path: [String] = []
    var issue: String?
    var creating = false
    var revoked = false
    init(api: JordAPI) { self.api = api }

    func refresh() async {
        do {
            let list: SessionList = try await api.request("chats")
            let inbox: Inbox = try await api.request("inbox")
            sessions = list.chats
            requests = inbox.items
            issue = nil
        } catch is DeviceRevoked { revoked = true }
        catch { if !Task.isCancelled { issue = error.localizedDescription } }
    }

    func create() async {
        guard !creating else { return }
        creating = true
        defer { creating = false }
        do {
            let chat: SessionSummary = try await api.request("chats", method: "POST", body: [:])
            sessions.removeAll { $0.id == chat.id }
            sessions.insert(chat, at: 0)
            path = [chat.id]
        } catch { issue = error.localizedDescription }
    }
}

private struct Sessions: View {
    @State private var hub: Workspace
    @AppStorage("jord.markdown.math") private var math = false
    let leave: () -> Void
    init(api: JordAPI, leave: @escaping () -> Void) {
        _hub = State(initialValue: Workspace(api: api))
        self.leave = leave
    }
    var body: some View {
        @Bindable var hub = hub
        NavigationStack(path: $hub.path) {
            List {
                if let issue = hub.issue { Text(issue).foregroundStyle(.orange) }
                Button { Task { await hub.create() } } label: {
                    Label(hub.creating ? "Opening Hermes…" : "New chat", systemImage: "square.and.pencil")
                }.disabled(hub.creating)
                ForEach(hub.sessions) { chat in
                    NavigationLink(value: chat.id) {
                        VStack(alignment: .leading, spacing: 5) {
                            Text(chat.name).lineLimit(2)
                            Text(chat.isRunning == true ? "Working…" : chat.modelName)
                                .font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
            }
            .navigationTitle("Jord")
            .refreshable { await hub.refresh() }
            .toolbar {
                Menu {
                    Text(hub.api.base.host ?? "Your bridge")
                    Toggle("Render math", isOn: $math)
                    Button("Disconnect", role: .destructive) {
                        let api = hub.api
                        leave()
                        Task { let _: Receipt? = try? await api.request("logout", method: "POST") }
                    }
                } label: { Image(systemName: "gearshape") }
            }
            .navigationDestination(for: String.self) { id in
                if let session = hub.sessions.first(where: { $0.id == id }) {
                    ChatScreen(hub: hub, session: session).id(id)
                }
            }
        }
        .environment(hub)
        .onChange(of: hub.revoked) { _, revoked in if revoked { leave() } }
        .task {
            while !Task.isCancelled {
                await hub.refresh()
                try? await Task.sleep(for: .seconds(6))
            }
        }
    }
}

struct RequestReview: View {
    let hub: Workspace
    let item: Inbox.Item
    @Environment(\.dismiss) private var dismiss
    @State private var problem: String?
    var body: some View {
        NavigationStack {
            Form {
                Text(item.request.params?.description ?? "Hermes needs permission.")
                Text(item.request.params?.command ?? "").font(.body.monospaced()).textSelection(.enabled)
                if let problem { Text(problem).foregroundStyle(.orange) }
                Button("Allow once") { respond("allow_once") }
                Button("Deny", role: .destructive) { respond("deny") }
            }.navigationTitle("Review action")
        }
    }
    private func respond(_ choice: String) {
        Task {
            do {
                let _: Receipt = try await hub.api.request("inbox/respond", method: "POST",
                    body: ["sessionId": item.sessionId, "id": item.request.id, "result": ["choice": choice]])
                await hub.refresh()
                dismiss()
            } catch { problem = error.localizedDescription }
        }
    }
}

struct ModelPickerPopover: View {
    let chat: Conversation
    @Binding var options: [ModelCatalog.Option]
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    var body: some View {
        VStack {
            TextField("Find model", text: $query).textFieldStyle(.roundedBorder).padding(.horizontal)
            List(options.filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) }) { option in
                Button {
                    Task {
                        do { try await chat.select(model: option.id); dismiss() }
                        catch { chat.problem = error.localizedDescription; dismiss() }
                    }
                } label: {
                    HStack {
                        Text(option.name)
                        if chat.session.model == option.id { Image(systemName: "checkmark") }
                    }
                }.disabled(chat.running)
            }.listStyle(.plain)
        }
        .frame(width: 310, height: 360).padding(.vertical)
        .task {
            do {
                let list: ModelCatalog = try await chat.api.request("models", query: [.init(name: "sessionId", value: chat.session.id)])
                options = list.models
            } catch { chat.problem = error.localizedDescription }
        }
    }
}
