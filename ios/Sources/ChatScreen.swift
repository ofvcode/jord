import SwiftUI
import PhotosUI
import UniformTypeIdentifiers

struct ChatScreen: View {
    let hub: Workspace
    @State private var chat: Conversation
    @State private var headerModels = false
    @State private var modelOptions: [ModelCatalog.Option] = []
    @State private var providerUsage: [ProviderUsage.Card] = []
    @State private var watch: Windows.Window?
    @State private var review: Inbox.Item?
    @State private var showingFollowUps = false
    @State private var showingWakeups = false
    @State private var reconnect = UUID()
    @Environment(\.scenePhase) private var phase
    @Environment(\.colorScheme) private var colorScheme

    init(hub: Workspace, session: SessionSummary) {
        self.hub = hub
        _chat = State(initialValue: Conversation(api: hub.api, session: session))
    }

    private var children: [SessionSummary] {
        hub.sessions.filter { $0.parentSessionId == chat.session.id && $0.isSubagent == true }
    }

    private var window: Windows.Window? { hub.windows.first { $0.id == chat.session.id } }
    private var request: Inbox.Item? { hub.requests.first { $0.sessionId == chat.session.id } }

    private var contextPercent: Int? {
        guard let used = chat.session.usedTokens, let max = chat.session.contextWindow, max > 0 else { return nil }
        return min(100, Int((Double(used) / Double(max)) * 100.0))
    }

    var body: some View {
        let preview = chat.browserPreview(window)
        let browsing = phase == .active && chat.isBrowsing
        VStack(spacing: 0) {
            // Keep the transcript in its own viewport. A top safe-area inset
            // alone still lets messages scroll underneath the controls.
            if chat.wakeupCount > 0 || chat.missedWakeup != nil {
                WakeupHeader(chat: chat) { showingWakeups = true }
            }
            MessageTimeline(chat: chat, browser: preview.map { target in
                LiveBrowserPreview(window: target, watching: watch != nil) { watch = target }
            })
            .safeAreaInset(edge: .top, spacing: 0) {
                if let window, preview == nil {
                    liveBrowserBanner(window)
                        .padding(.horizontal, 12)
                        .padding(.top, 4)
                        .padding(.bottom, 6)
                        .transition(.opacity.combined(with: .offset(y: -10)))
                }
            }
            .jordAnimate(window?.id, ChatMotion.layout)
        }
            .background(JordPalette.canvas(colorScheme).ignoresSafeArea())
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(spacing: 8) {
                    if let problem = chat.problem {
                        HStack(spacing: 10) {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .foregroundStyle(.orange)
                            Text(problem).font(.footnote).lineLimit(3)
                            Spacer()
                            if !chat.connected {
                                Button("Retry") { reconnect = UUID() }
                                    .font(.footnote.weight(.semibold))
                            } else {
                                Button("Dismiss") { chat.problem = nil }
                                    .font(.footnote.weight(.semibold))
                            }
                        }
                        .padding(12)
                        .jordGlass(radius: 16, tint: .orange)
                        .transition(ChatMotion.lift)
                    }
                    if chat.needsInput || request != nil {
                        Button {
                            if let request { review = request }
                            else { fullChat() }
                        } label: {
                            Label("Review approval request", systemImage: "hand.raised.fill")
                                .font(.subheadline.bold())
                                .foregroundStyle(.orange)
                                .frame(maxWidth: .infinity)
                                .padding(12)
                                .jordGlass(radius: 16, interactive: true, tint: .orange)
                        }
                        .buttonStyle(.plain)
                        .transition(ChatMotion.lift)
                    }
                    if chat.session.isSubagent == true {
                        Label("Subagent session · read-only", systemImage: "arrow.turn.down.right")
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 10)
                            .jordGlass(radius: 18)
                    } else {
                        Composer(chat: chat, modelOptions: $modelOptions, providerUsage: $providerUsage)
                    }
                }
                .padding(.horizontal, 12)
                .padding(.bottom, 2)
                .jordAnimate(chat.problem != nil)
                .jordAnimate(chat.needsInput || request != nil)
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Button { headerModels = true } label: {
                        HStack(spacing: 8) {
                            JordHeaderMascot(mode: chat.headerMode)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(chat.session.name).font(.callout.weight(.semibold)).lineLimit(1)
                                HStack(spacing: 5) {
                                    if !chat.connected {
                                        Text("Connecting…")
                                    } else if chat.compression != nil || chat.manualCompression {
                                        WorkingLabel(status: "Compressing context")
                                    } else if chat.running {
                                        LivePulseDot(color: .blue, size: 5)
                                        Text(chat.activity.isEmpty ? "Working…" : chat.activity)
                                            .foregroundStyle(.blue)
                                            .contentTransition(.opacity)
                                            .jordAnimate(chat.activity)
                                    } else {
                                        Text("Hermes")
                                    }
                                    if !chat.running, let pct = contextPercent {
                                        Text("· \(pct)%")
                                            .foregroundStyle(pct >= 80 ? .orange : .secondary)
                                    }
                                    Image(systemName: "chevron.down").font(.system(size: 9, weight: .semibold))
                                }
                                .font(.caption2)
                                .lineLimit(1)
                                .foregroundStyle(.secondary)
                                .jordAnimate(chat.running)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Choose model and reasoning")
                    .popover(isPresented: $headerModels, arrowEdge: .top) { modelPicker }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        if let window {
                            Button("Watch browser", systemImage: "display") { watch = window }
                        }
                        Button("Model & reasoning", systemImage: "cpu") { headerModels = true }
                        if chat.session.showsFollowUps {
                            Button("Follow-ups", systemImage: "checklist") { showingFollowUps = true }
                        }
                        Button("Wakeups", systemImage: "alarm") { showingWakeups = true }
                        Button("Compress context", systemImage: "arrow.down.right.and.arrow.up.left") {
                            Task { await chat.compress() }
                        }
                        .disabled(!chat.connected || chat.running || chat.sending || chat.compression != nil)
                        Button("Fork chat", systemImage: "arrow.triangle.branch") {
                            Task { await hub.create(from: chat.session.id) }
                        }.disabled(hub.creating)
                        Button("Open in full web view", systemImage: "safari") { fullChat() }
                        if let parent = chat.session.parentSessionId, hub.sessions.contains(where: { $0.id == parent }) {
                            Button("Parent session", systemImage: "arrow.turn.up.left") { hub.path = [parent] }
                        }
                        if !children.isEmpty {
                            Section("Subagents") {
                                ForEach(children) { child in
                                    Button(child.name, systemImage: child.isRunning == true ? "waveform" : "arrow.turn.down.right") {
                                        hub.path.append(child.id)
                                    }
                                }
                            }
                        }
                    } label: { Image(systemName: "ellipsis") }
                    .accessibilityLabel("Session actions")
                }
            }
            .task(id: phase == .background ? nil : reconnect) {
                if phase != .background { await chat.listen() }
            }
            .task(id: browsing ? chat.live?.id : nil) {
                guard phase == .active, chat.running else { return }
                // Short browser actions can finish before the first poll returns.
                // Refresh once more when browsing stops to catch the final tab.
                while !Task.isCancelled {
                    await hub.refreshWindows()
                    guard browsing else { return }
                    try? await Task.sleep(for: .seconds(2))
                }
            }
            .onDisappear { chat.disconnect() }
            .onChange(of: chat.needsInput) { _, _ in Task { await hub.refresh() } }
            .onChange(of: chat.running) { _, _ in Task { await hub.refresh() } }
            .sheet(item: $watch) { WindowInspector(hub: hub, original: $0) }
            .sheet(isPresented: $showingFollowUps) { FollowUpSheet(api: chat.api) }
            .sheet(isPresented: $showingWakeups, onDismiss: { Task { await hub.refresh() } }) {
                WakeupSheet(chat: chat)
            }
            .sheet(item: $review, onDismiss: { reconnect = UUID() }) { RequestReview(hub: hub, item: $0) }
            .onChange(of: hub.web?.id) { _, id in if id == nil { reconnect = UUID() } }
    }

    private var modelPicker: some View {
        ModelPickerPopover(chat: chat, options: $modelOptions, cards: $providerUsage)
            .presentationCompactAdaptation(.popover)
    }

    private func liveBrowserBanner(_ window: Windows.Window) -> some View {
        HStack(spacing: 10) {
            Button { watch = window } label: {
                HStack(spacing: 8) {
                    if window.paused {
                        Image(systemName: "pause.fill").font(.caption2).foregroundStyle(.orange)
                    } else {
                        LivePulseDot(color: window.status == "working" ? .green : .blue, size: 7)
                    }
                    VStack(alignment: .leading, spacing: 1) {
                        Text(window.hostLabel)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                        if let latest = window.actions?.first {
                            Text("\(latest.v ?? "step") \(latest.d ?? "")")
                                .contentTransition(.opacity)
                                .jordAnimate(latest.id)
                                .font(.caption2.monospaced())
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        } else {
                            Text(window.paused ? "Browser paused" : "Live browser window")
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            }
            .buttonStyle(.plain)

            Spacer(minLength: 4)

            Button("Watch") { watch = window }
                .font(.caption.weight(.semibold))
                .padding(.horizontal, 9)
                .padding(.vertical, 5)
                .background(.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .buttonStyle(.plain)

            Button("Take over") { Task { await hub.takeOver(window) } }
                .font(.caption.weight(.semibold))
                .foregroundStyle(.blue)
                .padding(.horizontal, 9)
                .padding(.vertical, 5)
                .background(Color.blue.opacity(0.16), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .buttonStyle(.plain)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .jordGlass(radius: 16, interactive: true)
    }

    private func fullChat() {
        hub.web = WebDestination(tab: "chat", sessionID: chat.session.id)
    }
}

private struct WakeupHeader: View {
    let chat: Conversation
    let openWakeups: () -> Void
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let canvas = JordPalette.canvas(scheme)
        WakeupButton(chat: chat, open: openWakeups)
            .padding(.horizontal, 8)
            .padding(.bottom, 2)
            .frame(maxWidth: .infinity)
            .background(canvas)
            .overlay(alignment: .bottom) {
                LinearGradient(colors: [canvas, canvas.opacity(0)], startPoint: .top, endPoint: .bottom)
                    .frame(height: 10).offset(y: 10)
                    .allowsHitTesting(false)
            }
            .zIndex(1)
    }
}

// MARK: - Message Timeline

private struct MessageTimeline: View {
    let chat: Conversation
    let browser: LiveBrowserPreview?
    @Environment(Workspace.self) private var hub
    @State private var scroll = TimelineScroll()
    @State private var expanded = false
    @State private var selectedActivity: TurnActivity?

    private func forkChat() {
        Task { await hub.create(from: chat.session.id) }
    }
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineScrollReader(scroll: $scroll) { bottom in
            timeline(bottom)
        }
    }

    private func timeline(_ bottom: @escaping () -> Void) -> some View {
        let rows = TimelineRow.rows(chat.lines, live: chat.manualCompression ? nil : chat.live)
        return ScrollView {
            VStack(spacing: 0) {
                TimelineStack(rows: rows) {
                    if !expanded && chat.mayHaveEarlierMessages && !chat.running {
                        Button("Load earlier messages") {
                            expanded = true
                            Task { await chat.loadEarlier() }
                        }
                        .font(.subheadline.weight(.medium))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                    }
                } messages: { section in
                    ForEach(section, id: \.presentationID) { row in
                        MessageRow(line: row.line, api: chat.api, sessionID: chat.session.id, fallbackModel: chat.session.model,
                                   status: row.isLive ? (chat.toolPreview?.label ?? chat.activity) : nil,
                                   fork: row.id == rows.last?.id && !chat.running && !hub.creating ? forkChat : nil,
                                   activity: row.activity, browser: row.isLive ? browser : nil,
                                   openActivity: { selectedActivity = $0 })
                            .modifier(MessageEntrance(timestamp: row.line.timestamp,
                                outgoing: row.line.role == "user", enabled: chat.connected && !chat.loading))
                            .onGeometryChange(for: CGFloat.self) { proxy in
                                row.isLive ? proxy.size.height : 0
                            } action: { height in
                                // Animated scrolls chase stale lazy-stack estimates when
                                // the next line wraps before the animation finishes.
                                if height > 0 && scroll.following && scroll.pendingJump == nil {
                                    bottom()
                                }
                            }
                    }
                } footer: {
                    if chat.compression != nil || chat.compressionNotice != nil || chat.manualCompression {
                        CompressionStatus(chat: chat)
                    }
                }
                .padding(.horizontal, MarkdownMetrics.sideInset)
                .padding(.top, 16)
                TimelineEnd(state: $scroll)
            }
        }
        .sheet(item: $selectedActivity) { selection in
            TurnActivitySheet(initial: selection, chat: chat)
        }
        .defaultScrollAnchor(.bottom)
        .scrollDismissesKeyboard(.interactively)
        .simultaneousGesture(DragGesture(minimumDistance: 8).onChanged { value in
            if value.translation.height > 8 { scroll.browseHistory() }
        }.onEnded { _ in
            if scroll.atBottom { scroll.update(atBottom: true) }
        })
        .overlay {
            if chat.lines.isEmpty && !chat.running && chat.compression == nil && chat.compressionNotice == nil {
                if chat.loading {
                    ProgressView()
                } else if chat.connected {
                    VStack(spacing: 12) {
                        AgentAtWorkView(model: chat.session.model, size: 88, working: false)
                        Text("What’s on your mind?")
                            .font(.title3.weight(.semibold))
                        Text(chat.session.modelLabel(in: []))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    .allowsHitTesting(false)
                }
            }
        }
        .overlay(alignment: .bottomTrailing) {
            ZStack {
                if !scroll.atBottom && !scroll.following {
                    Button {
                        scroll.beginJump()
                        withAnimation(reduceMotion ? nil : .snappy(duration: 0.3)) {
                            bottom()
                        }
                    } label: {
                        Image(systemName: "arrow.down")
                            .font(.subheadline.weight(.bold))
                            .frame(width: 40, height: 40)
                            .jordGlassCircle(interactive: true)
                            .frame(width: 48, height: 48)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .padding(10)
                    .accessibilityLabel("Jump to latest message")
                    .transition(ChatMotion.control.combined(with: .offset(y: 6)))
                }
            }
            .jordAnimate(!scroll.atBottom && !scroll.following)
        }
        .onChange(of: rows.last?.presentationID) { _, _ in
            guard scroll.following, scroll.pendingJump == nil else { return }
            bottom()
        }
        .onChange(of: chat.running) { _, running in
            if !running && scroll.following { bottom() }
        }
        .onChange(of: chat.compressionNotice) { _, notice in
            if scroll.following && notice != nil { bottom() }
        }
        .onChange(of: chat.compression) { _, _ in
            if scroll.following { bottom() }
        }
        .onChange(of: chat.sending) { _, sending in
            if sending { scroll.beginJump(); bottom() }
        }
    }
}

// MARK: - Liquid Glass Composer

private struct Composer: View {
    @Bindable var chat: Conversation
    @Binding var modelOptions: [ModelCatalog.Option]
    @Binding var providerUsage: [ProviderUsage.Card]
    @State private var models = false
    @State private var photo: PhotosPickerItem?
    @State private var pickingPhoto = false
    @State private var importing = false
    @State private var uploading = false
    @State private var input = ComposerInput()
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let hasContent = chat.hasContent
        let canSend = chat.canSubmit && !uploading
        VStack(alignment: .leading, spacing: 3) {
            if !input.photos.isEmpty || !chat.attachments.isEmpty {
                attachmentStrip
                    .transition(ChatMotion.lift)
            }

            let placeholder = chat.running ? "Steer Jord…" : "Message Jord…"
            DraftField(chat: chat, input: input, placeholder: placeholder)
                .overlay(alignment: .topLeading) {
                    if chat.draft.isEmpty {
                        Text(placeholder).font(.callout).foregroundStyle(.tertiary)
                            .allowsHitTesting(false).accessibilityHidden(true)
                    }
                }
                .padding(.horizontal, 14)
                .padding(.top, 9)

            HStack(spacing: 4) {
                attachmentMenu
                quota
                Spacer(minLength: 0)
                modelPickerButton
                sendControls(canSend: canSend, hasContent: hasContent)
            }
        }
        .padding(3)
        .jordGlass(radius: 22)
        .jordAnimate(chat.running)
        .jordAnimate(chat.running && hasContent)
        .jordAnimate(input.photos.map(\.id), ChatMotion.layout)
        .jordAnimate(chat.attachments.filter { !$0.isImage }.map(\.id), ChatMotion.layout)
        .photosPicker(isPresented: $pickingPhoto, selection: $photo, matching: .images)
        .sensoryFeedback(.impact(weight: .light), trigger: chat.sending) { _, sending in sending }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.item]) { result in
            Task {
                do {
                    let url = try result.get()
                    let access = url.startAccessingSecurityScopedResource()
                    defer { if access { url.stopAccessingSecurityScopedResource() } }
                    uploading = true
                    defer { uploading = false }
                    let mime = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
                    let bytes = try await Task.detached { try Data(contentsOf: url, options: .mappedIfSafe) }.value
                    try await attach(bytes, name: url.lastPathComponent, mime: mime)
                } catch { chat.problem = error.localizedDescription }
            }
        }
        .task(id: photo) {
            guard let photo else { return }
            uploading = true
            defer { uploading = false; self.photo = nil }
            do {
                guard let bytes = try await photo.loadTransferable(type: Data.self) else { throw URLError(.cannotDecodeContentData) }
                let type = photo.supportedContentTypes.first ?? .jpeg
                try await attach(bytes, name: "Photo." + (type.preferredFilenameExtension ?? "jpg"),
                                 mime: type.preferredMIMEType ?? "image/jpeg")
            } catch { chat.problem = error.localizedDescription }
        }
    }

    private func attach(_ data: Data, name: String, mime: String) async throws {
        guard mime.hasPrefix("image/") else {
            let item = try await chat.api.upload(data, name: name, mime: mime)
            chat.attachments.append(item)
            return
        }
        let preview = await DraftPhoto.thumbnail(data)
        guard let token = input.insert(preview) else { throw BridgeError("Couldn’t insert this photo.") }
        do {
            let item = try await chat.api.upload(data, name: name, mime: mime)
            input.complete(token, upload: item)
        } catch {
            input.remove(token)
            throw error
        }
    }

    private var attachmentStrip: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(Array(input.photos.enumerated()), id: \.element.id) { index, photo in
                    let number = index + 1
                    ZStack(alignment: .topTrailing) {
                        Group {
                            if let preview = photo.preview {
                                Image(uiImage: preview).resizable().scaledToFill()
                            } else {
                                Image(systemName: "photo").foregroundStyle(.secondary)
                            }
                        }
                        .frame(width: 76, height: 76)
                        .background(.quaternary)
                        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(.primary.opacity(0.1)))
                        .accessibilityLabel("Image \(number)")
                        Button { input.remove(photo) } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 10, weight: .bold)).foregroundStyle(.white)
                                .frame(width: 22, height: 22).background(.black.opacity(0.64), in: Circle())
                                .padding(5).frame(width: 44, height: 44, alignment: .topTrailing)
                                .contentShape(Rectangle())
                        }
                        .accessibilityLabel("Remove image \(number)")
                    }
                    .transition(ChatMotion.control)
                }
                ForEach(chat.attachments.filter { !$0.isImage }) { item in
                    HStack(spacing: 6) {
                        FileLabel(name: item.name).font(.caption).lineLimit(1).frame(maxWidth: 160)
                        Button { chat.attachments.removeAll { $0.id == item.id } } label: {
                            Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                                .frame(width: 32, height: 36).contentShape(Rectangle())
                        }
                        .accessibilityLabel("Remove \(item.name)")
                    }
                    .padding(.leading, 10)
                    .jordGlass(radius: 12)
                }
            }
            .buttonStyle(.plain)
            .disabled(chat.sending)
            .padding(.horizontal, 8)
            .padding(.top, 8)
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
    }

    private var attachmentMenu: some View {
        Menu {
            Button("Photo library", systemImage: "photo") { pickingPhoto = true }
                .disabled(chat.running)
            Button("Choose file", systemImage: "folder") { importing = true }
                .disabled(chat.running)
            Divider()
            Section("Commands") {
                Button("Compress context", systemImage: "arrow.down.right.and.arrow.up.left") {
                    Task { await chat.compress() }
                }
                .disabled(!chat.connected || chat.running || chat.sending || chat.compression != nil)
                if chat.running {
                    Button("/queue — queue next prompt", systemImage: "text.append") {
                        chat.draft = "/queue "
                        input.view?.becomeFirstResponder()
                    }
                    Button("/btw — quick side question", systemImage: "bubble.left") {
                        chat.draft = "/btw "
                        input.view?.becomeFirstResponder()
                    }
                }
            }
        } label: {
            Group {
                if uploading {
                    ProgressView().controlSize(.small)
                } else {
                    Image(systemName: "plus")
                        .font(.system(size: 17, weight: .medium))
                }
            }
            .foregroundStyle(.white)
            .frame(width: 32, height: 32)
            .background(colorScheme == .dark ? Color.white.opacity(0.14) : Color.black.opacity(0.72), in: Circle())
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
        }
        .tint(.white)
        .accessibilityLabel("Add attachment or command")
        .disabled(uploading || chat.sending)
    }

    @ViewBuilder private func sendControls(canSend: Bool, hasContent: Bool) -> some View {
        if chat.running {
            Button { Task { await chat.stop() } } label: {
                Image(systemName: "stop.fill")
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 30, height: 30)
                    .background(Color.red.opacity(0.85), in: Circle())
                    .frame(width: 44, height: 44)
            }
            .buttonStyle(JordPressStyle())
            .transition(ChatMotion.control)
            .accessibilityLabel("Stop response")
            .disabled(!chat.connected)
        }

        if !chat.running || hasContent {
            Button {
                Task {
                    await chat.submit()
                    input.finishSending()
                }
            } label: {
                Image(systemName: chat.running ? "arrow.turn.down.right" : "arrow.up")
                    .font(.system(size: 15, weight: .bold))
                    .contentTransition(reduceMotion ? .identity : .symbolEffect(.replace))
                    .foregroundStyle(canSend ? Color.white : Color.secondary)
                    .frame(width: 32, height: 32)
                    .background(canSend ? Color(red: 0.02, green: 0.47, blue: 1) : Color.secondary.opacity(0.16), in: Circle())
                    .scaleEffect(canSend || reduceMotion ? 1 : 0.94)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
                    .jordAnimate(canSend)
            }
            .buttonStyle(JordPressStyle(scale: 0.88))
            .transition(ChatMotion.control)
            .accessibilityLabel(chat.running ? "Steer" : "Send")
            .disabled(!canSend)
            .keyboardShortcut(.return, modifiers: .command)
        }
    }

    private var quota: some View {
        let provider = ModelProvider.key(chat.session.model ?? "")
        let windows = providerUsage.first { $0.slug == provider }?.orderedGroups(
            model: chat.session.model ?? "", query: ""
        ).first?.windows ?? []
        return VStack(alignment: .leading, spacing: 1) {
            if let left = windows.first(where: { $0.period == "5h" || $0.period == "Session" })?.remaining {
                Text("5h \(left)%").accessibilityLabel("5 hours, \(left) percent left")
            }
            if let left = windows.first(where: { $0.period == "Weekly" })?.remaining {
                Text("Week \(left)%").accessibilityLabel("Weekly, \(left) percent left")
            }
        }
        .lineLimit(1).font(.caption2.monospacedDigit()).foregroundStyle(.secondary)
        .task(id: provider) {
            while !Task.isCancelled {
                let result: ProviderUsage? = try? await chat.api.request("usage", query: [.init(name: "days", value: "7")])
                if Task.isCancelled { return }
                providerUsage = result?.providers ?? []
                try? await Task.sleep(for: .seconds(60))
            }
        }
    }

    private var modelPickerButton: some View {
        let name = chat.session.modelLabel(in: modelOptions)
        let effort = chat.session.effortLabel ?? ""
        return Button { models = true } label: {
            HStack(spacing: 5) {
                if let laptop = JordBundleImage.uiImage(named: ModelBrand.laptopAsset(for: chat.session.model)) {
                    Image(uiImage: laptop).resizable().scaledToFit().frame(width: 21, height: 21)
                }
                Text(verbatim: name).truncationMode(.middle)
                if !effort.isEmpty {
                    Text("·").foregroundStyle(.tertiary)
                    Text(verbatim: effort)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.secondary)
                        .layoutPriority(1)
                }
                Image(systemName: "chevron.down").font(.caption2).foregroundStyle(.secondary)
            }
            .lineLimit(1)
            .font(.subheadline.weight(.medium))
            .minimumScaleFactor(0.8)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(JordPressStyle())
        .accessibilityLabel("Choose model and reasoning")
        .accessibilityValue(effort.isEmpty ? name : "\(name), \(effort)")
        .popover(isPresented: $models, arrowEdge: .bottom) {
            ModelPickerPopover(chat: chat, options: $modelOptions, cards: $providerUsage)
                .presentationCompactAdaptation(.popover)
        }
    }
}
