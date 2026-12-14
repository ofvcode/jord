import SwiftUI

struct WakeupCountdown: View {
    let wakeup: SessionWakeup
    let count: Int

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let extra = count > 1 ? " +\(count - 1)" : ""
            Label(wakeup.countdown(at: context.date) + extra, systemImage: "alarm")
                .monospacedDigit()
                .lineLimit(1)
                .accessibilityLabel("Next wakeup \(wakeup.countdown(at: context.date)), \(wakeup.reason). \(count) scheduled.")
        }
    }
}

struct WakeupButton: View {
    let chat: Conversation
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            if let missed = chat.missedWakeup {
                Label("Missed wakeup", systemImage: "alarm.fill")
                    .foregroundStyle(.orange)
                    .accessibilityValue(missed)
            } else if let next = chat.wakeups.first {
                WakeupCountdown(wakeup: next, count: chat.wakeupCount)
                    .labelStyle(WakeupLabelStyle())
            } else {
                Label("Wakeups (\(chat.wakeupCount))", systemImage: "alarm")
                    .labelStyle(WakeupLabelStyle())
            }
        }
        .buttonStyle(ChatActivityButtonStyle())
    }

    private struct WakeupLabelStyle: LabelStyle {
        func makeBody(configuration: Configuration) -> some View {
            HStack(spacing: 6) {
                configuration.icon.foregroundStyle(.blue)
                configuration.title
            }
        }
    }
}

struct WakeupSheet: View {
    let chat: Conversation
    @Environment(\.dismiss) private var dismiss
    @State private var editor: WakeupDraft?
    @State private var cancelling: SessionWakeup?
    @State private var saving = false
    @State private var failure: String?

    var body: some View {
        NavigationStack {
            List {
                if let missed = chat.missedWakeup {
                    Section("Missed wakeup") {
                        Text(missed)
                        Button("Dismiss") { chat.missedWakeup = nil }
                    }
                }
                if let error = failure ?? chat.wakeupError {
                    Section {
                        Text(error).foregroundStyle(.orange)
                        Button("Refresh") { Task { failure = nil; await chat.refreshWakeups() } }
                    }
                }
                if chat.wakeups.isEmpty && chat.wakeupError == nil {
                    ContentUnavailableView("No scheduled wakeups", systemImage: "alarm",
                        description: Text("Wakeups ask Jord to resume work in this chat at a scheduled time."))
                }
                ForEach(chat.wakeups) { wakeup in
                    Section {
                        details(wakeup)
                        if chat.session.isSubagent != true {
                            Button("Edit wakeup") { editor = WakeupDraft(wakeup) }
                            Button("Cancel wakeup", role: .destructive) { cancelling = wakeup }
                        }
                    }
                }
            }
            .disabled(saving)
            .refreshable { await chat.refreshWakeups() }
            .navigationTitle("Wakeups")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } }
                if chat.session.isSubagent != true {
                    ToolbarItem(placement: .primaryAction) {
                        Button("New wakeup", systemImage: "plus") { editor = WakeupDraft(nil) }
                    }
                }
            }
            .task { await chat.refreshWakeups() }
            .sheet(item: $editor) { draft in WakeupEditor(chat: chat, draft: draft) }
            .confirmationDialog("Cancel this wakeup?", isPresented: Binding(
                get: { cancelling != nil }, set: { if !$0 { cancelling = nil } }
            ), presenting: cancelling) { wakeup in
                Button("Cancel wakeup", role: .destructive) {
                    Task { await cancel(wakeup) }
                }
                Button("Keep wakeup", role: .cancel) {}
            } message: { wakeup in Text(wakeup.reason) }
        }
    }

    private func details(_ wakeup: SessionWakeup) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            WakeupCountdown(wakeup: wakeup, count: 1).foregroundStyle(.blue)
            Text(wakeup.reason).font(.headline)
            Text(wakeup.date.formatted(date: .abbreviated, time: .shortened))
            if let minutes = wakeup.everyMinutes {
                Text("Repeats every \(minutes.formatted()) min")
                if let end = wakeup.untilAt {
                    Text("Until \(Date(timeIntervalSince1970: end).formatted())")
                }
            }
            if let after = wakeup.cancelOnReplyAfter {
                Text("Cancels if you reply after \(Date(timeIntervalSince1970: after).formatted())")
            } else if wakeup.cancelOnUserReply == true {
                Text("Cancels if you reply")
            }
            if let retry = wakeup.retryCount, retry > 0 {
                Text("Retry \(retry) of \(wakeup.maxRetries ?? 2)").foregroundStyle(.orange)
            }
            if let hop = wakeup.hopCount, let limit = wakeup.maxHops, hop > 1 || wakeup.everyMinutes != nil {
                Text("Wakeup \(hop) of \(limit)").foregroundStyle(.secondary)
            }
        }
        .font(.subheadline)
        .padding(.vertical, 4)
    }

    private func cancel(_ wakeup: SessionWakeup) async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        failure = nil
        do {
            let _: Receipt = try await chat.api.request("wakeups/\(wakeup.id)", method: "DELETE")
        } catch { failure = error.localizedDescription }
        await chat.refreshWakeups()
    }
}

private struct WakeupDraft: Identifiable {
    let id = UUID()
    let original: SessionWakeup?
    var reason: String
    var date: Date
    var interval = 0
    var cancelOnReply = false

    init(_ wakeup: SessionWakeup?) {
        original = wakeup
        reason = wakeup?.reason ?? ""
        date = wakeup?.date ?? Date.now.addingTimeInterval(1800)
    }
}

private struct WakeupEditor: View {
    let chat: Conversation
    @State var draft: WakeupDraft
    @Environment(\.dismiss) private var dismiss
    @State private var saving = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section("What should Jord do in this chat?") {
                    TextField("Reason", text: $draft.reason, axis: .vertical).lineLimit(2...6)
                    DatePicker("Wake up", selection: $draft.date)
                }
                if draft.original == nil {
                    Picker("Repeat", selection: $draft.interval) {
                        Text("Once").tag(0)
                        ForEach([5, 15, 30, 60, 120, 360, 720, 1440], id: \.self) { minutes in
                            Text("Every \(minutes) min").tag(minutes)
                        }
                    }
                    Toggle("Cancel if I reply", isOn: $draft.cancelOnReply)
                }
                if let error { Text(error).foregroundStyle(.orange) }
            }
            .disabled(saving)
            .navigationTitle(draft.original == nil ? "New wakeup" : "Edit wakeup")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }
                        .disabled(saving || draft.reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
        .interactiveDismissDisabled(saving)
    }

    private func save() async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        var body: [String: Any] = ["session_id": chat.session.id, "reason": draft.reason]
        if draft.original?.date != draft.date { body["fire_at"] = draft.date.timeIntervalSince1970 }
        if draft.original == nil {
            body["cancel_on_user_reply"] = draft.cancelOnReply
            if draft.interval > 0 { body["every_minutes"] = draft.interval }
        }
        do {
            let path = draft.original.map { "wakeups/\($0.id)" } ?? "wakeups"
            let _: Receipt = try await chat.api.request(path, method: draft.original == nil ? "POST" : "PATCH", body: body)
            await chat.refreshWakeups()
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}
