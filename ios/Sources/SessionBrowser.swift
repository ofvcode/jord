import SwiftUI

struct SessionBrowser: View {
    @ObservedObject var store: AppStore
    let hub: Workspace
    @Environment(\.colorScheme) private var colorScheme
    @State private var search = ""
    @State private var searching = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var searchFocused: Bool
    @State private var renaming: SessionSummary?
    @State private var deleting: SessionSummary?
    @State private var title = ""
    @State private var review: Inbox.Item?
    @State private var watching: Windows.Window?

    private var visible: [SessionSummary] {
        let ids = Set(hub.sessions.map(\.id))
        return hub.sessions.filter { session in
            if search.isEmpty {
                return session.isSubagent != true || !ids.contains(session.parentSessionId ?? "")
            }
            return session.name.localizedCaseInsensitiveContains(search)
                || (session.preview ?? "").localizedCaseInsensitiveContains(search)
                || session.modelName.localizedCaseInsensitiveContains(search)
        }.sorted(by: SessionSummary.browserOrder)
    }

    private func subagentCount(for parentId: String) -> Int {
        hub.sessions.filter { $0.parentSessionId == parentId && $0.isSubagent == true }.count
    }

    var body: some View {
        let chats = visible
        List {
            if !searching {
                masthead
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 4, trailing: 16))
            }
            if let error = hub.offline {
                Section {
                    Button { Task { await hub.refresh() } } label: {
                        HStack(spacing: 10) {
                            Image(systemName: "wifi.exclamationmark")
                                .foregroundStyle(.orange)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Bridge offline · Tap to retry").font(.subheadline.weight(.semibold))
                                Text(error).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                            }
                        }
                    }
                }
            }
            if !searching {
                dashboard
            }
            if chats.isEmpty {
                if hub.loading {
                    ProgressView().frame(maxWidth: .infinity).padding(.vertical, 32).listRowBackground(Color.clear)
                } else if hub.offline == nil {
                    ContentUnavailableView(
                        search.isEmpty ? "No sessions yet" : "No matching sessions",
                        systemImage: "bubble.left.and.bubble.right",
                        description: Text(search.isEmpty ? "Tap New Chat below to start a chat with Jord." : "Try a different title, message, or model.")
                    )
                    .listRowBackground(Color.clear)
                }
            } else {
                rows(chats)
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(JordPalette.canvas(colorScheme).ignoresSafeArea())
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("Jord")
        .navigationBarTitleDisplayMode(.inline)
        .safeAreaInset(edge: .top) {
            if searching {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                    TextField("Search chats", text: $search)
                        .font(.callout)
                        .focused($searchFocused)
                        .autocorrectionDisabled()
                        .submitLabel(.search)
                    if !search.isEmpty {
                        Button("Clear", systemImage: "xmark.circle.fill") { search = "" }
                            .labelStyle(.iconOnly).foregroundStyle(.secondary)
                    }
                }
                .padding(.vertical, 10)
                .padding(.horizontal, 14)
                .jordGlass(radius: 16)
                .padding(.horizontal, 14)
                .transition(.opacity.combined(with: .offset(y: -10)))
                .onAppear { searchFocused = true }
            }
        }
        .refreshable { await hub.refresh() }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !searching {
                newChatButton
                    .padding(.horizontal, 14)
                    .padding(.bottom, 8)
                    .transition(ChatMotion.lift)
            }
        }
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Menu {
                    Button("Bridge settings", systemImage: "server.rack") { store.showServerSettings = true }
                    Button(store.isDarkMode ? "Light appearance" : "Dark appearance", systemImage: "circle.lefthalf.filled") {
                        store.updateTheme(mode: store.isDarkMode ? "light" : "dark",
                                          bgColor: store.isDarkMode ? "#FFFFFF" : "#000000")
                    }
                    Button("Full web app", systemImage: "safari") {
                        hub.web = WebDestination(tab: "chat")
                    }
                } label: {
                    Image(systemName: "line.3.horizontal")
                }
                .accessibilityLabel("Settings")
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    if searching { searchFocused = false }
                    withAnimation(reduceMotion ? nil : ChatMotion.layout) {
                        searching.toggle()
                        if !searching { search = "" }
                    }
                } label: {
                    Image(systemName: searching ? "xmark" : "magnifyingglass")
                        .contentTransition(reduceMotion ? .identity : .symbolEffect(.replace))
                }
                .accessibilityLabel(searching ? "Close search" : "Search chats")
                .keyboardShortcut("f")
            }
        }
        .sheet(item: $watching) { window in WindowInspector(hub: hub, original: window) }
        .sheet(item: $review) { item in RequestReview(hub: hub, item: item) }
        .alert("Rename session", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Title", text: $title)
            Button("Save") {
                if let id = renaming?.id { Task { await hub.update(id, title: title) } }
            }.disabled(title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Button("Cancel", role: .cancel) {}
        }
        .confirmationDialog(
            "Delete \"\(deleting?.name ?? "session")\"?",
            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
            titleVisibility: .visible
        ) {
            Button("Delete session", role: .destructive) {
                if let id = deleting?.id { Task { await hub.delete(id) } }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This removes the conversation from Hermes.")
        }
    }

    // MARK: - Masthead

    private var masthead: some View {
        let runningSessions = hub.sessions.filter { $0.isRunning == true && $0.isSubagent != true }
        let active = runningSessions.count
        let leadModel = runningSessions.first?.model ?? hub.sessions.first?.model

        return HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 5) {
                Text("Sessions")
                    .font(.title3.weight(.bold))
                HStack(spacing: 6) {
                    if hub.loading {
                        ProgressView().controlSize(.mini)
                        Text("Connecting to Hermes…")
                    } else if hub.offline != nil {
                        Circle().fill(.orange).frame(width: 7, height: 7)
                        Text("Offline · Cached on iPhone")
                    } else {
                        if active > 0 {
                            LivePulseDot(color: .green, size: 7)
                        } else {
                            Circle().fill(.green.opacity(0.75)).frame(width: 7, height: 7)
                        }
                        Text(active == 0 ? "Ready · \(hub.sessions.count) sessions"
                             : active == 1 ? "1 session running"
                             : "\(active) sessions running")
                            .contentTransition(.numericText())
                            .jordAnimate(active)
                            .jordAnimate(hub.sessions.count)
                    }
                }
                .font(.subheadline)
                .foregroundStyle(.secondary)

                if let used = hub.browserMemory?.usedMb, let maxMB = hub.browserMemory?.maxMb, !hub.windows.isEmpty, maxMB > 0 {
                    let ratio = min(Double(used) / Double(maxMB), 1.0)
                    HStack(spacing: 6) {
                        Image(systemName: "globe")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                        GeometryReader { geo in
                            ZStack(alignment: .leading) {
                                RoundedRectangle(cornerRadius: 2).fill(.primary.opacity(0.12))
                                RoundedRectangle(cornerRadius: 2)
                                    .fill(ratio > 0.8 ? Color.orange : Color.blue)
                                    .frame(width: max(4, geo.size.width * ratio))
                                    .jordAnimate(used, ChatMotion.layout)
                            }
                        }
                        .frame(width: 58, height: 4)
                        Text("\(used)/\(maxMB) MB")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(.secondary)
                    }
                    .padding(.top, 1)
                }
            }
            Spacer()
            AgentAtWorkView(model: leadModel, size: 44, working: active > 0)
                .background {
                    RadialGradient(
                        colors: [(active > 0 ? Color.blue : Color.indigo).opacity(0.28), .clear],
                        center: .center, startRadius: 2, endRadius: 38
                    )
                    .frame(width: 76, height: 76)
                }
        }
        .padding(.vertical, 4)
    }

    // MARK: - Dashboard (Needs You + Live Browser Rail)

    @ViewBuilder private var dashboard: some View {
        if !hub.requests.isEmpty {
            Section {
                ForEach(hub.requests) { item in
                    Button { review = item } label: {
                        HStack(spacing: 11) {
                            Image(systemName: "hand.raised.fill")
                                .font(.body)
                                .foregroundStyle(.orange)
                                .frame(width: 32, height: 32)
                                .background(Color.orange.opacity(0.14), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.chatTitle).font(.subheadline.weight(.semibold)).lineLimit(1).foregroundStyle(.primary)
                                Text(item.request.params?.command ?? item.request.params?.description ?? "Waiting for approval")
                                    .font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(1)
                            }
                            Spacer()
                            Text("Review")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.orange)
                        }
                        .padding(10)
                        .background(JordPalette.card(colorScheme), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 13, style: .continuous).stroke(Color.orange.opacity(0.35), lineWidth: 0.8))
                    }
                    .buttonStyle(.plain)
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
                }
            } header: {
                Text("Needs you").font(.caption.weight(.semibold)).foregroundStyle(.orange).textCase(.uppercase)
            }
        }

        if !hub.windows.isEmpty {
            Section {
                ScrollView(.horizontal) {
                    LazyHStack(spacing: 12) {
                        ForEach(hub.windows) { window in
                            BrowserWindowCard(hub: hub, window: window) {
                                watching = window
                            }
                        }
                    }
                    .scrollTargetLayout()
                    .padding(.horizontal, 16)
                    .padding(.vertical, 4)
                }
                .scrollTargetBehavior(.viewAligned)
                .scrollIndicators(.hidden)
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 6, trailing: 0))
            } header: {
                HStack {
                    Text("Browser windows").font(.caption.weight(.semibold)).foregroundStyle(.secondary).textCase(.uppercase)
                    Spacer()
                    Text("\(hub.windows.count) live").font(.caption2.monospacedDigit()).foregroundStyle(.secondary)
                }
            }
        }
    }

    private var newChatButton: some View {
        Button { Task { await hub.create() } } label: {
            HStack(spacing: 8) {
                if hub.creating {
                    ProgressView().controlSize(.small)
                } else {
                    Image(systemName: "square.and.pencil")
                }
                Text("New Chat")
            }
            .font(.callout.weight(.semibold))
            .padding(.horizontal, 18)
            .frame(minHeight: 48)
            .jordGlassCapsule(interactive: true, tint: .blue)
        }
        .buttonStyle(.plain)
        .jordAnimate(hub.creating)
        .disabled(hub.creating)
        .accessibilityLabel("New chat")
        .keyboardShortcut("n")
        .frame(maxWidth: .infinity, alignment: .trailing)
    }

    // MARK: - Session Rows

    private func rows(_ sessions: [SessionSummary]) -> some View {
        ForEach(sessions) { session in
            NavigationLink(value: session.id) {
                SessionRow(session: session, subagentCount: subagentCount(for: session.id))
            }
            .listRowInsets(EdgeInsets(top: 0, leading: 15, bottom: 0, trailing: 14))
            .listRowBackground(Color.clear)
            .swipeActions(edge: .leading) {
                if !session.isBotSession {
                    Button(session.pinned == true ? "Unpin" : "Pin", systemImage: session.pinned == true ? "pin.slash" : "pin") {
                        Task { await hub.update(session.id, pinned: session.pinned != true) }
                    }.tint(.purple)
                }
            }
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                Button("Delete", systemImage: "trash", role: .destructive) {
                    deleting = session
                }
                Button("Rename", systemImage: "pencil") {
                    title = session.name
                    renaming = session
                }.tint(.orange)
                Button("Fork", systemImage: "arrow.triangle.branch") {
                    Task { await hub.create(from: session.id) }
                }.tint(.blue).disabled(hub.creating)
            }
        }
    }
}

// MARK: - Browser Window Card (Mobile A3 Rail)

private struct BrowserWindowCard: View {
    let hub: Workspace
    let window: Windows.Window
    let onInspect: () -> Void
    @Environment(\.colorScheme) private var colorScheme
    @State private var busy = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button(action: onInspect) {
                ZStack(alignment: .topLeading) {
                    WindowFrame(window: window, style: .rail)
                    HStack(spacing: 5) {
                        if window.paused {
                            Image(systemName: "pause.fill").font(.system(size: 8)).foregroundStyle(.orange)
                        } else {
                            LivePulseDot(color: window.status == "working" ? .green : .blue, size: 6)
                        }
                        Text(window.hostLabel)
                            .font(.caption2.weight(.semibold))
                            .lineLimit(1)
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .jordGlass(radius: 8)
                    .padding(7)
                }
            }
            .buttonStyle(.plain)

            HStack(spacing: 7) {
                if let laptop = JordBundleImage.uiImage(named: ModelBrand.laptopAsset(for: window.model)) {
                    Image(uiImage: laptop).resizable().scaledToFit().frame(width: 20, height: 20)
                }
                Text(window.title)
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(1)
            }

            if let latest = window.actions?.first {
                HStack(spacing: 5) {
                    Text(latest.v ?? "step")
                        .font(.caption2.monospaced().weight(.semibold))
                        .foregroundStyle(latest.pending ? Color.blue : Color.secondary)
                    Text(latest.d ?? "")
                        .font(.caption2.monospaced())
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }

            HStack(spacing: 8) {
                Button {
                    busy = true
                    Task { await hub.pause(window); busy = false }
                } label: {
                    Label(window.paused ? "Resume" : "Pause", systemImage: window.paused ? "play.fill" : "pause.fill")
                        .font(.caption.weight(.medium))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                        .background(.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(busy)

                Button {
                    Task { await hub.takeOver(window) }
                } label: {
                    Label("Take over", systemImage: "hand.raised")
                        .font(.caption.weight(.medium))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                        .background(Color.blue.opacity(0.18), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        .foregroundStyle(.blue)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(10)
        .frame(width: 248, alignment: .leading)
        .background(JordPalette.card(colorScheme), in: RoundedRectangle(cornerRadius: 15, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 15, style: .continuous).stroke(JordPalette.hairline(colorScheme), lineWidth: 0.8))
    }
}

// MARK: - Session Row (with Jord + Model Laptop Mascot)

struct SessionRow: View {
    let session: SessionSummary
    var subagentCount: Int = 0

    var body: some View {
        HStack(alignment: .center, spacing: 10) {
            if session.isSubagent == true {
                Image(systemName: "arrow.turn.down.right")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 30, height: 30)
            } else {
                AgentAtWorkView(model: session.model, size: 30, working: session.isRunning == true)
            }

            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    if session.isBotSession || session.pinned == true {
                        Image(systemName: "pin.fill")
                            .font(.caption)
                            .foregroundStyle(session.isBotSession ? Color.blue : Color.purple)
                            .accessibilityLabel(session.isBotSession ? "Pinned bot" : "Pinned session")
                    }
                    Text(session.name)
                        .font(.callout.weight(.semibold))
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    if let next = session.nextWakeup, next.sessionId == session.id, next.status == "pending" {
                        WakeupCountdown(wakeup: next, count: session.wakeupCount ?? 1)
                            .font(.caption2)
                            .foregroundStyle(.blue)
                            .layoutPriority(1)
                    } else if (session.wakeupCount ?? 0) > 0 {
                        Label("\(session.wakeupCount ?? 0)", systemImage: "alarm")
                            .font(.caption2)
                            .foregroundStyle(.blue)
                            .accessibilityLabel("\(session.wakeupCount ?? 0) wakeups")
                    } else if let date = session.lastActivityAt {
                        Text(Date(timeIntervalSince1970: date), format: .relative(presentation: .numeric, unitsStyle: .abbreviated))
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }

                if session.isRunning == true {
                    HStack(spacing: 6) {
                        LivePulseDot(color: .blue, size: 6)
                        Text(session.liveStatus ?? "Working")
                            .contentTransition(.opacity)
                            .jordAnimate(session.liveStatus)
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(.blue)
                            .lineLimit(1)
                    }
                } else if let preview = session.preview, !preview.isEmpty {
                    Text(ChatMarkdown.preview(preview))
                        .lineLimit(1)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }

                if subagentCount > 0 {
                    Label("\(subagentCount) subagent\(subagentCount == 1 ? "" : "s")", systemImage: "arrow.turn.down.right")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }
        }
        .padding(.vertical, 11)
        .jordAnimate(session.isRunning)
        .jordAnimate(session.pinned)
        .jordAnimate(subagentCount)
    }
}

// MARK: - Upgraded Browser Window Inspector (with Live Action Log + Take Over)

struct WindowInspector: View {
    let hub: Workspace
    let original: Windows.Window
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme
    @State private var busy = false

    var body: some View {
        NavigationStack {
            ScrollView {
                if let window = hub.windows.first(where: { $0.id == original.id }) {
                    VStack(alignment: .leading, spacing: 16) {
                        WindowFrame(window: window, style: .inspector)

                        VStack(alignment: .leading, spacing: 4) {
                            HStack(spacing: 6) {
                                LivePulseDot(color: window.paused ? .orange : .green, size: 7)
                                Text(window.hostLabel).font(.subheadline.weight(.semibold))
                                Spacer()
                                Text(window.paused ? "Paused" : window.status.capitalized)
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(window.paused ? .orange : .secondary)
                            }
                            if !window.url.isEmpty {
                                Text(window.url)
                                    .font(.caption.monospaced())
                                    .foregroundStyle(.secondary)
                                    .textSelection(.enabled)
                                    .lineLimit(2)
                            }
                        }

                        if let actions = window.actions, !actions.isEmpty {
                            VStack(alignment: .leading, spacing: 6) {
                                Text("Recent browser actions")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.secondary)
                                    .textCase(.uppercase)
                                ForEach(actions) { act in
                                    HStack(spacing: 8) {
                                        if let ts = act.t {
                                            Text(Date(timeIntervalSince1970: ts), format: .dateTime.hour().minute().second())
                                                .font(.caption2.monospaced())
                                                .foregroundStyle(.secondary)
                                        }
                                        Text(act.v ?? "step")
                                            .font(.caption.monospaced().weight(.semibold))
                                            .foregroundStyle(act.pending ? Color.blue : Color.primary)
                                        Text(act.d ?? "")
                                            .font(.caption.monospaced())
                                            .foregroundStyle(.secondary)
                                            .lineLimit(1)
                                        Spacer()
                                    }
                                }
                            }
                            .padding(12)
                            .background(JordPalette.card(colorScheme), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        }

                        JordGlassGroup(spacing: 10) {
                            HStack(spacing: 10) {
                                Button {
                                    busy = true
                                    Task { await hub.pause(window); busy = false }
                                } label: {
                                    Label(window.paused ? "Resume" : "Pause", systemImage: window.paused ? "play.fill" : "pause.fill")
                                        .font(.subheadline.weight(.semibold))
                                        .frame(maxWidth: .infinity)
                                        .padding(.vertical, 11)
                                        .jordGlass(radius: 14, interactive: true)
                                }
                                .buttonStyle(.plain)
                                .disabled(busy)

                                Button {
                                    dismiss()
                                    Task { await hub.takeOver(window) }
                                } label: {
                                    Label("Take over", systemImage: "hand.raised.fill")
                                        .font(.subheadline.weight(.semibold))
                                        .frame(maxWidth: .infinity)
                                        .padding(.vertical, 11)
                                        .jordGlass(radius: 14, interactive: true, tint: .blue)
                                }
                                .buttonStyle(.plain)
                            }
                        }

                        Button {
                            dismiss()
                            if hub.path.last != window.id { hub.path = [window.id] }
                        } label: {
                            Label("Open chat session", systemImage: "bubble.left.and.text.bubble.right")
                                .font(.subheadline.weight(.medium))
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 11)
                                .background(JordPalette.card(colorScheme), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        }
                        .buttonStyle(.plain)
                    }
                    .padding()
                } else {
                    ContentUnavailableView("Window closed", systemImage: "display")
                }
            }
            .background(JordPalette.canvas(colorScheme))
            .navigationTitle(original.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Done") { dismiss() } }
        }
        .presentationDetents([.medium, .large])
    }
}

// MARK: - Approval Request Review

struct RequestReview: View {
    let hub: Workspace
    let item: Inbox.Item
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme
    @State private var busy = false
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text(item.chatTitle).font(.title3.bold())
                    if let description = item.request.params?.description { Text(description) }
                    if let command = item.request.params?.command {
                        Text(command)
                            .font(.callout.monospaced())
                            .textSelection(.enabled)
                            .padding(12)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(JordPalette.card(colorScheme), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                    if let problem { Text(problem).foregroundStyle(.red).font(.footnote) }
                    if item.request.method == "approval" && item.request.params?.command?.isEmpty == false {
                        JordGlassGroup(spacing: 12) {
                            HStack(spacing: 12) {
                                Button(role: .destructive) { respond("deny") } label: {
                                    Text("Deny")
                                        .font(.subheadline.weight(.semibold))
                                        .frame(maxWidth: .infinity)
                                        .padding(.vertical, 12)
                                        .jordGlass(radius: 14, interactive: true, tint: .red)
                                }
                                .buttonStyle(.plain)

                                Button { respond("once") } label: {
                                    Text("Allow once")
                                        .font(.subheadline.weight(.semibold))
                                        .frame(maxWidth: .infinity)
                                        .padding(.vertical, 12)
                                        .jordGlass(radius: 14, interactive: true, tint: .green)
                                }
                                .buttonStyle(.plain)
                            }
                            .disabled(busy)
                        }
                    } else {
                        Button("Review in full chat", systemImage: "arrow.up.right.square") {
                            dismiss()
                            hub.web = WebDestination(tab: "chat", sessionID: item.sessionId)
                        }
                        .buttonStyle(.borderedProminent)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding()
            }
            .background(JordPalette.canvas(colorScheme))
            .navigationTitle("Needs you")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Close") { dismiss() } }
        }
        .presentationDetents([.medium, .large])
    }

    private func respond(_ choice: String) {
        busy = true
        Task {
            do { try await hub.respond(item, choice: choice); dismiss() }
            catch { problem = error.localizedDescription; busy = false }
        }
    }
}
