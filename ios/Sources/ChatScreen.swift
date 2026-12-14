import SwiftUI
import PhotosUI
import UniformTypeIdentifiers

struct ChatScreen: View {
    let hub: Workspace
    @State private var chat: Conversation
    @State private var headerModels = false
    @State private var modelOptions: [ModelCatalog.Option] = []
    @State private var review: Inbox.Item?
    @State private var reconnect = UUID()
    @Environment(\.scenePhase) private var phase
    @Environment(\.colorScheme) private var colorScheme

    init(hub: Workspace, session: SessionSummary) {
        self.hub = hub
        _chat = State(initialValue: Conversation(api: hub.api, session: session))
    }

    private var request: Inbox.Item? { hub.requests.first { $0.sessionId == chat.session.id } }

    private var contextPercent: Int? {
        guard let used = chat.session.usedTokens, let max = chat.session.contextWindow, max > 0 else { return nil }
        return min(100, Int((Double(used) / Double(max)) * 100.0))
    }

    var body: some View {
        MessageTimeline(chat: chat)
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
                            else { Task { await hub.refresh() } }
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
                        Composer(chat: chat, modelOptions: $modelOptions)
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
                    .accessibilityHint("Choose model")
                    .popover(isPresented: $headerModels, arrowEdge: .top) { modelPicker }
                }
            }
            .task(id: phase == .background ? nil : reconnect) {
                if phase != .background { await chat.listen() }
            }
            .onDisappear { chat.disconnect() }
            .onChange(of: chat.needsInput) { _, _ in Task { await hub.refresh() } }
            .onChange(of: chat.running) { _, _ in Task { await hub.refresh() } }
            .sheet(item: $review, onDismiss: { reconnect = UUID() }) { RequestReview(hub: hub, item: $0) }
    }

    private var modelPicker: some View {
        ModelPickerPopover(chat: chat, options: $modelOptions)
            .presentationCompactAdaptation(.popover)
    }

}

private struct MessageTimeline: View {
    let chat: Conversation
    @Environment(Workspace.self) private var hub
    @State private var scroll = TimelineScroll()
    @State private var expanded = false
    @State private var selectedActivity: TurnActivity?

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
                                   activity: row.activity,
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

            let placeholder = chat.running ? "Next message…" : "Message Jord…"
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
        guard chat.attachments.count < 4 else { throw BridgeError("Send up to four attachments at once.") }
        if mime.hasPrefix("image/"), !["image/jpeg", "image/png", "image/gif", "image/webp"].contains(mime) {
            guard let jpeg = UIImage(data: data)?.jpegData(compressionQuality: 0.85) else { throw BridgeError("Choose a supported image.") }
            return try await attach(jpeg, name: "Photo.jpg", mime: "image/jpeg")
        }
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

        if !chat.running {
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
            .accessibilityLabel("Send")
            .disabled(!canSend)
            .keyboardShortcut(.return, modifiers: .command)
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
        .accessibilityLabel("Choose model")
        .accessibilityValue(effort.isEmpty ? name : "\(name), \(effort)")
        .popover(isPresented: $models, arrowEdge: .bottom) {
            ModelPickerPopover(chat: chat, options: $modelOptions)
                .presentationCompactAdaptation(.popover)
        }
    }
}
