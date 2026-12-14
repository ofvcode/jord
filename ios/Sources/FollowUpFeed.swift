import Foundation
import Observation

struct FollowUp: Decodable, Identifiable {
    let id, scope, title, kind, status: String
    let revision, ack, minutes: Int
    let impact: String
    let due, expected, check_at, snooze: Double?
    let body, reason, delivery, advice: String?

    var ended: Bool { ["done", "dropped", "expired"].contains(status) }
    var deadline: Double? { kind == "expectation" ? expected : due }

    func change(_ op: String, until: Date? = nil) -> [String: Any] {
        var body: [String: Any] = ["op": op, "id": id, "revision": revision]
        if let until { body["due"] = until.timeIntervalSince1970 }
        return body
    }
}

struct FollowUpFeed: Decodable {
    let items: [FollowUp]
    let mode: String
    let night_push, wake: Bool
    var open: [FollowUp] { items.filter { !$0.ended } }

    var preview: String {
        if mode == "shadow" { return "Shadow mode" }
        if mode == "paused" { return "Paused" }
        if let note = open.first(where: { $0.delivery != "shadow" && $0.body?.isEmpty == false })?.body {
            return note
        }
        return "\(open.count) open"
    }
}

struct FollowUpDraft: Identifiable {
    let id = UUID()
    let original: FollowUp?
    var title = ""
    var scope = "Personal"
    var kind = "task"
    var scheduled = false
    var date = Date.now.addingTimeInterval(3600)
    var minutes = 0
    var impact = ""

    init(_ item: FollowUp? = nil) {
        original = item
        guard let item else { return }
        title = item.title
        scope = item.scope
        kind = item.kind
        minutes = item.minutes
        impact = item.impact
        if let deadline = item.deadline {
            date = Date(timeIntervalSince1970: deadline)
            scheduled = true
        }
    }

    var needsDate: Bool { scheduled || kind == "expectation" }
    var valid: Bool {
        !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
        !scope.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
        (!needsDate || date > .now) && (0...1440).contains(minutes)
    }

    var change: [String: Any] {
        var body: [String: Any] = original?.change("timing") ??
            ["op": "add", "value": title, "scope": scope, "kind": kind]
        if needsDate { body["due"] = date.timeIntervalSince1970 }
        if kind != "expectation" {
            body["minutes"] = minutes
            body["impact"] = impact
        }
        return body
    }
}

@Observable @MainActor
final class FollowUpStore {
    let api: JordAPI
    private(set) var feed: FollowUpFeed?
    private(set) var saving = false
    private(set) var loadError: String?
    private var revision = 0

    init(api: JordAPI) { self.api = api }

    func refresh() async {
        guard !saving else { return }
        revision += 1
        let current = revision
        do {
            let result: FollowUpFeed = try await api.request("attention")
            guard current == revision, !Task.isCancelled else { return }
            feed = result
            loadError = nil
        } catch {
            if current == revision && !Task.isCancelled { loadError = error.localizedDescription }
        }
    }

    func apply(_ change: [String: Any]) async throws {
        guard !saving else { throw BridgeError("Another change is in progress.") }
        saving = true
        revision += 1
        defer { saving = false }
        feed = try await api.request("attention", method: "POST", body: change)
        loadError = nil
    }
}
