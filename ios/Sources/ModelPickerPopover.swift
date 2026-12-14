import SwiftUI

// MARK: - Grouped Model & Reasoning Picker

struct ModelPickerPopover: View {
    let chat: Conversation
    @Environment(\.dismiss) private var dismiss
    @Binding var options: [ModelCatalog.Option]
    @State private var query = ""
    @State private var busy = false
    @State private var errorText: String?

    @Binding var cards: [ProviderUsage.Card]
    @State private var loadingUsage = true
    @State private var usageFailed = false
    @State private var loadingModels = true
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var searching = false
    @FocusState private var searchFocused: Bool
    @State private var account: String?
    @State private var selecting: String?
    @State private var showUsage = false
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let groups = ModelProvider.groups(options, current: chat.session.model, query: query)
        let provider = groups.first { $0.id == account }
        VStack(spacing: 0) {
            header(provider)
            Divider()
            if let errorText {
                Text(errorText).font(.caption).foregroundStyle(.red).lineLimit(2).padding(4)
            }
            if loadingModels && options.isEmpty {
                ProgressView().frame(maxHeight: .infinity)
            } else {
                ScrollView {
                    LazyVStack(spacing: 0) {
                        if let provider {
                            modelList(provider)
                        } else {
                            quotaHeader
                            if groups.isEmpty {
                                Text("No matching models").font(.footnote).foregroundStyle(.secondary).padding()
                            }
                            ForEach(groups) { group in
                                providerButton(group)
                            }
                        }
                    }
                    .padding(.bottom, 5)
                }
                .scrollDismissesKeyboard(.interactively)
                .refreshable {
                    if options.isEmpty || errorText != nil { await loadModels() }
                    await loadUsage(refresh: true)
                }
                .id(account)
                .transition(reduceMotion ? .opacity : .asymmetric(
                    insertion: .opacity.combined(with: .offset(x: provider == nil ? -14 : 14)),
                    removal: .opacity))
            }
        }
        .frame(width: 284, height: typeSize.isAccessibilitySize ? 332 : 252)
        .task { await loadModels() }
        .task { await loadUsage() }
    }

    private var quotaHeader: some View {
        HStack(spacing: 4) {
            Text(usageFailed ? "Pull to retry" : (chat.running ? "In use · Quota left" : "Quota left"))
            if loadingUsage || busy { ProgressView().controlSize(.mini) }
            Spacer(minLength: 0)
            Text("5h").frame(width: 48)
            Text("Week").frame(width: 48)
        }
        .font(.caption2.weight(.medium))
        .foregroundStyle(.secondary)
        .padding(.leading, 13).padding(.trailing, 26)
        .frame(minHeight: 22)
    }

    private func header(_ provider: ModelProvider?) -> some View {
        HStack(spacing: 0) {
            if let provider {
                Button {
                    withAnimation(reduceMotion ? nil : ChatMotion.layout) { account = nil }
                } label: {
                    Image(systemName: "chevron.left").frame(width: 40, height: 44)
                }
                .accessibilityLabel("Back to providers")
                Text(provider.name).font(.footnote.weight(.semibold))
                Spacer(minLength: 0)
            } else if searching {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary).padding(.horizontal, 10)
                TextField("Model or provider", text: $query)
                    .font(.subheadline)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .focused($searchFocused)
                    .onAppear { searchFocused = true }
            } else {
                JordFace(size: 26, working: chat.running).padding(.leading, 11).padding(.trailing, 7)
                Text(chat.session.modelLabel(in: options))
                    .font(.footnote.weight(.semibold))
                    .truncationMode(.middle)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.trailing, 6)
                if let efforts = chat.session.reasoningOptions, !efforts.isEmpty {
                    Menu {
                        Picker("Reasoning", selection: Binding(
                            get: { chat.session.reasoningEffort ?? efforts[0] },
                            set: { choose(effort: $0) }
                        )) {
                            ForEach(efforts, id: \.self) { Text($0.capitalized).tag($0) }
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Text((chat.session.reasoningEffort ?? efforts[0]).capitalized)
                            Image(systemName: "chevron.down").font(.caption2)
                        }
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.primary)
                        .frame(minWidth: 40, minHeight: 44)
                    }
                    .fixedSize()
                    .accessibilityHint("Change reasoning effort")
                    .disabled(chat.running || busy)
                }
            }
            Button {
                withAnimation(reduceMotion ? nil : ChatMotion.quick) {
                    account = nil
                    searching.toggle()
                    if !searching { query = "" }
                }
            } label: {
                Image(systemName: searching ? "xmark" : "magnifyingglass")
                    .font(.subheadline.weight(.medium))
                    .frame(width: 40, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(searching ? "Close search" : "Search models")
        }
        .lineLimit(1)
        .buttonStyle(JordPressStyle())
        .background(RadialGradient(colors: [.indigo.opacity(0.18), .clear],
                                    center: .topLeading, startRadius: 0, endRadius: 150))
    }

    private func providerButton(_ provider: ModelProvider) -> some View {
        let card = provider.card(in: cards)
        let primary = card?.orderedGroups(model: chat.session.modelName, query: query).first
        return Button {
            showUsage = false
            searchFocused = false
            withAnimation(reduceMotion ? nil : ChatMotion.layout) { account = provider.id }
        } label: {
            ProviderSummary(provider: provider, group: primary, usage: card?.usage,
                            selected: chat.session.model.map(ModelProvider.key) == provider.id)
        }
        .buttonStyle(JordPressStyle(scale: 0.98))
        .accessibilityHint("Show matching models and usage details")
    }

    @ViewBuilder private func modelList(_ provider: ModelProvider) -> some View {
        if let card = provider.card(in: cards) {
            Button {
                withAnimation(reduceMotion ? nil : ChatMotion.quick) { showUsage.toggle() }
            } label: {
                HStack(spacing: 4) {
                    VStack(spacing: 2) {
                        if card.windows.isEmpty {
                            Text("7-day usage").frame(maxWidth: .infinity, alignment: .leading)
                        }
                        ForEach(card.orderedGroups(model: chat.session.modelName, query: query)) { group in
                            HStack(spacing: 2) {
                                Text(group.id.isEmpty ? "Quota left" : group.id)
                                Spacer(minLength: 0)
                                UsagePair(group: group, detailed: true)
                            }
                        }
                    }
                    .font(.caption2.weight(.medium))
                    Image(systemName: "chevron.down").font(.system(size: 9, weight: .medium))
                        .foregroundStyle(.secondary).rotationEffect(.degrees(showUsage ? 180 : 0))
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .frame(minHeight: 42)
                .contentShape(Rectangle())
            }
            .buttonStyle(JordPressStyle(scale: 0.98))
            .accessibilityHint("Toggle reset times and seven-day usage")
            if showUsage { UsageDetails(card: card) }
            Divider()
        }
        ForEach(provider.models) { model in
            Button { choose(model: model.id) } label: {
                HStack(spacing: 7) {
                    if let laptop = JordBundleImage.uiImage(named: ModelBrand.laptopAsset(for: model.id)) {
                        Image(uiImage: laptop).resizable().scaledToFit().frame(width: 20, height: 20)
                    }
                    Text(model.displayName).font(.footnote).lineLimit(2).truncationMode(.middle)
                    Spacer(minLength: 0)
                    if chat.session.model == model.id {
                        Image(systemName: "checkmark").font(.caption.bold()).foregroundStyle(.blue)
                    }
                    if busy && selecting == model.id { ProgressView().controlSize(.mini) }
                }
                .padding(.horizontal, 13)
                .frame(minHeight: 42)
                .contentShape(Rectangle())
            }
            .buttonStyle(JordPressStyle(scale: 0.98))
            .disabled(chat.running || busy)
        }
    }

    private func loadModels() async {
        loadingModels = true
        defer { loadingModels = false }
        do {
            let catalog: ModelCatalog = try await chat.api.request("models")
            options = catalog.models
            errorText = nil
        } catch { errorText = error.localizedDescription }
    }

    private func loadUsage(refresh: Bool = false) async {
        guard !refresh || !loadingUsage else { return }
        loadingUsage = true
        defer { loadingUsage = false }
        do {
            let result: ProviderUsage = try await chat.api.request("usage", query: [
                URLQueryItem(name: "days", value: "7"),
                URLQueryItem(name: "refresh", value: refresh ? "1" : "0")
            ])
            cards = result.providers
            usageFailed = false
        } catch {
            if !Task.isCancelled { usageFailed = true }
        }
    }

    private func choose(model: String? = nil, effort: String? = nil) {
        selecting = model
        busy = true
        Task {
            defer { busy = false }
            do {
                try await chat.select(model: model, effort: effort)
                if model != nil { dismiss() }
            } catch { errorText = error.localizedDescription }
        }
    }
}


private struct ProviderSummary: View {
    let provider: ModelProvider
    let group: ProviderUsage.Group?
    let usage: ProviderUsage.Local?
    let selected: Bool
    @Environment(\.dynamicTypeSize) private var typeSize

    private var mark: String? {
        switch provider.id {
        case "anthropic": return "claude"
        case "openai-codex": return "openai"
        case "xai-oauth": return "grok"
        case let id where id.hasPrefix("antigravity-acp"): return "antigravity"
        default: return nil
        }
    }

    var body: some View {
        HStack(spacing: 6) {
            Group {
                if let mark, let image = JordBundleImage.uiImage(named: "provider-" + mark) {
                    Image(uiImage: image)
                        .renderingMode(mark == "grok" || mark == "openai" ? .template : .original)
                        .resizable().scaledToFit()
                } else {
                    Image(systemName: provider.id == "custom:nanogpt" ? "n.square" : "cpu")
                        .foregroundStyle(.purple)
                }
            }
            .frame(width: 18, height: 18)
            .accessibilityHidden(true)
            HStack(spacing: 3) {
                Text(provider.name).font(.footnote.weight(selected ? .semibold : .medium))
                    .lineLimit(1).minimumScaleFactor(0.82)
                if selected {
                    Image(systemName: "checkmark").font(.caption2.bold()).foregroundStyle(.blue)
                        .accessibilityLabel("Current provider")
                }
            }
            Spacer(minLength: 0)
            if let group {
                UsagePair(group: group)
            } else if let calls = usage?.calls {
                Text("\(calls.formatted(.number.notation(.compactName))) calls · 7d")
                    .font(.caption2).foregroundStyle(.secondary)
            } else {
                Text("—").foregroundStyle(.secondary)
                    .accessibilityLabel("Quota unavailable")
            }
            Image(systemName: "chevron.right").font(.system(size: 9, weight: .semibold))
                .foregroundStyle(.tertiary).frame(width: 9)
        }
        .padding(.leading, 13).padding(.trailing, 11)
        .frame(minHeight: typeSize.isAccessibilitySize ? 50 : 36)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

private struct UsagePair: View {
    let group: ProviderUsage.Group
    var detailed = false

    var body: some View {
        HStack(spacing: 4) {
            ring("5h", color: .cyan)
            ring("Weekly", color: Color(red: 0.57, green: 0.5, blue: 1))
        }
        .fixedSize()
    }

    private func ring(_ period: String, color: Color) -> some View {
        let window = group.windows.first { $0.period == period }
        return HStack(spacing: 3) {
            if detailed { Text(period == "Weekly" ? "Week" : period).foregroundStyle(.secondary) }
            if let left = window?.remaining {
                let tint = left <= 5 ? Color.red : (left <= 20 ? Color.orange : color)
                Circle().stroke(tint.opacity(0.23), lineWidth: 2.1)
                    .overlay {
                        Circle().trim(from: 0, to: CGFloat(left) / 100)
                            .stroke(tint, style: StrokeStyle(lineWidth: 2.1, lineCap: .round))
                            .rotationEffect(.degrees(-90))
                    }
                    .frame(width: 12, height: 12).jordAnimate(left)
                Text("\(left)%").monospacedDigit().minimumScaleFactor(0.85)
                    .contentTransition(.numericText()).jordAnimate(left)
                    .accessibilityLabel("\(group.id) \(period), \(left) percent remaining")
            } else {
                Text(window?.disabled == true ? "Off" : "—")
                    .foregroundStyle(.secondary)
                    .accessibilityLabel("\(period), \(window?.disabled == true ? "disabled" : "unavailable")")
            }
        }
        .font(.system(size: 11, weight: .medium))
        .lineLimit(1).frame(width: detailed ? 80 : 48)
    }
}

private struct UsageDetails: View {
    let card: ProviderUsage.Card

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            if let calls = card.usage?.calls, let tokens = card.usage?.totalTokens {
                Text("7 days · \(calls.formatted()) calls · \(tokens.formatted(.number.notation(.compactName))) tokens")
            } else if card.windows.allSatisfy({ $0.reset == nil }) {
                Text("No usage details available")
            }
            ForEach(card.windows.indices, id: \.self) { index in
                let window = card.windows[index]
                let name = window.family.isEmpty ? window.period : "\(window.family) \(window.period)"
                if window.period != "Weekly", window.period != "5h", let left = window.remaining {
                    Text("\(name) · \(left)% left")
                }
                if let date = window.reset {
                    Text("\(name) resets in \(date, style: .relative)")
                }
            }
        }
        .font(.caption2).foregroundStyle(.secondary)
        .padding(.horizontal, 14).padding(.vertical, 5)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
