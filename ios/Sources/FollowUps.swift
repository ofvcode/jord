import SwiftUI

struct FollowUpSheet: View {
    @State private var store: FollowUpStore
    @Environment(\.scenePhase) private var phase
    @Environment(\.dismiss) private var dismiss
    @State private var tab = "Open"
    @State private var editor: FollowUpDraft?
    @State private var failure: String?

    init(api: JordAPI) { _store = State(initialValue: FollowUpStore(api: api)) }

    var body: some View {
        NavigationStack {
            List {
                Picker("Follow-ups", selection: $tab) {
                    ForEach(["Open", "History", "Settings"], id: \.self) { Text($0).tag($0) }
                }
                .pickerStyle(.segmented)
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)

                if let error = store.loadError {
                    Section {
                        Text(error).foregroundStyle(.orange)
                        Button("Retry") { Task { await store.refresh() } }
                    }
                }
                if let feed = store.feed {
                    if tab == "Settings" {
                        settings(feed)
                    } else {
                        let items = tab == "Open" ? feed.open : feed.items.filter(\.ended)
                        if items.isEmpty {
                            ContentUnavailableView(tab == "Open" ? "No open follow-ups" : "No past follow-ups",
                                                   systemImage: "checkmark.circle")
                        }
                        ForEach(items) { item in
                            Section {
                                details(item)
                                actions(item)
                            }
                        }
                    }
                } else if store.loadError == nil {
                    ProgressView()
                }
            }
            .disabled(store.saving)
            .refreshable { await store.refresh() }
            .task(id: phase) {
                guard phase == .active else { return }
                while !Task.isCancelled {
                    await store.refresh()
                    try? await Task.sleep(for: .seconds(30))
                }
            }
            .navigationTitle("Follow-ups")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } }
                ToolbarItem(placement: .primaryAction) {
                    Button("New follow-up", systemImage: "plus") { editor = FollowUpDraft() }
                        .disabled(store.saving || store.feed == nil)
                }
            }
            .sheet(item: $editor) { draft in
                FollowUpEditor(store: store, draft: draft) { tab = "Open" }
            }
            .alert("Couldn’t update follow-ups", isPresented: Binding(
                get: { failure != nil }, set: { if !$0 { failure = nil } }
            )) { Button("OK") {} } message: { Text(failure ?? "") }
        }
    }

    private func details(_ item: FollowUp) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text([item.scope, item.status.capitalized, item.ack == 1 ? "Acknowledged" : nil]
                .compactMap { $0 }.joined(separator: " · "))
                .font(.caption).foregroundStyle(.secondary)
            Text(item.title).font(.headline)
            if let deadline = item.deadline {
                let label = item.kind == "expectation" ? "Expected" : "Due"
                Text("\(label) \(Date(timeIntervalSince1970: deadline).formatted())")
            }
            if !item.ended, let check = item.check_at {
                let label = item.snooze == nil ? "Next check" : "Snoozed until"
                Text("\(label) \(Date(timeIntervalSince1970: check).formatted())").foregroundStyle(.secondary)
            }
            if let body = item.body {
                Text((item.delivery == "shadow" ? "Preview · " : "") + body).foregroundStyle(.blue)
            }
            if let reason = item.reason ?? item.advice, !reason.isEmpty {
                Text(reason).foregroundStyle(.secondary)
            }
        }
        .font(.subheadline)
        .padding(.vertical, 4)
    }

    @ViewBuilder private func actions(_ item: FollowUp) -> some View {
        if item.ended {
            Button("Reopen") { apply(item.change("reopen")) }
        } else {
            HStack {
                if item.status == "candidate" {
                    Button("Track") { apply(item.change("confirm")) }
                } else {
                    Button(item.kind == "expectation" ? "Received" : "Done") { apply(item.change("done")) }
                    Menu("Snooze") {
                        ForEach([5, 30, 60], id: \.self) { minutes in
                            Button("\(minutes) min") {
                                apply(item.change("snooze", until: .now.addingTimeInterval(Double(minutes * 60))))
                            }
                        }
                    }
                }
                Spacer()
                Menu {
                    if item.ack == 0, item.status != "candidate" {
                        Button("Acknowledge") { apply(item.change("ack")) }
                    }
                    Button("Edit timing") { editor = FollowUpDraft(item) }
                    Button("Dismiss", role: .destructive) { apply(item.change("dropped")) }
                } label: { Image(systemName: "ellipsis.circle").accessibilityLabel("More actions") }
            }
            .buttonStyle(.borderless)
        }
    }

    private func settings(_ feed: FollowUpFeed) -> some View {
        Section {
            Picker("Delivery", selection: Binding(get: { feed.mode }, set: { apply(["op": "mode", "value": $0]) })) {
                Text("Log only").tag("shadow")
                Text("Bot Chat cards").tag("cards")
                Text("Cards and pushes").tag("live")
                Text("Paused").tag("paused")
            }
            if feed.mode == "live" {
                Toggle("Overnight deadline pushes", isOn: Binding(get: { feed.night_push }, set: {
                    apply(["op": "night_push", "value": $0 ? "on" : "off"])
                }))
            }
            LabeledContent("Automatic Bot Chat wakes", value: feed.wake ? "On" : "Off")
        } header: {
            Text("Active State")
        } footer: {
            Text("These settings apply across devices. Changing delivery turns off automatic Bot Chat wakes. Pushes go to subscribed web browsers. Scheduled session wakeups are independent.")
        }
    }

    private func apply(_ change: [String: Any]) {
        Task {
            do { try await store.apply(change) }
            catch {
                failure = error.localizedDescription
                await store.refresh()
            }
        }
    }
}

private struct FollowUpEditor: View {
    let store: FollowUpStore
    @State var draft: FollowUpDraft
    let onSave: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                if draft.original == nil {
                    Picker("Kind", selection: $draft.kind) {
                        Text("Task").tag("task")
                        Text("Goal").tag("goal")
                        Text("Expectation").tag("expectation")
                    }
                    TextField("Title", text: $draft.title, axis: .vertical)
                    TextField("Scope", text: $draft.scope)
                } else {
                    Text(draft.title)
                }
                if draft.kind != "expectation" {
                    if draft.original?.deadline == nil { Toggle("Deadline", isOn: $draft.scheduled) }
                    LabeledContent("Minutes needed") {
                        TextField("Minutes", value: $draft.minutes, format: .number)
                            .keyboardType(.numberPad).multilineTextAlignment(.trailing)
                    }
                    TextField("Impact (optional)", text: $draft.impact)
                }
                if draft.needsDate {
                    DatePicker(draft.kind == "expectation" ? "Expected" : "Due", selection: $draft.date)
                    if draft.date <= .now { Text("Choose a future time.").foregroundStyle(.orange) }
                }
                if let error { Text(error).foregroundStyle(.orange) }
            }
            .disabled(store.saving)
            .navigationTitle(draft.original == nil ? "New follow-up" : "Edit timing")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        Task {
                            do {
                                try await store.apply(draft.change)
                                onSave()
                                dismiss()
                            } catch { self.error = error.localizedDescription }
                        }
                    }
                    .disabled(store.saving || !draft.valid)
                }
            }
        }
        .interactiveDismissDisabled(store.saving)
    }
}
