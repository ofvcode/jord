import Foundation
import Observation

struct WebDestination: Identifiable {
    let id = UUID()
    let tab: String
    var sessionID: String?
    var takeControl = false
}

@MainActor @Observable
final class Workspace {
    let api: JordAPI
    var sessions: [SessionSummary] = []
    var windows: [Windows.Window] = []
    var browserMemory: Windows.Memory?
    var requests: [Inbox.Item] = []
    var path: [String] = []
    var web: WebDestination?
    var loading = true
    var creating = false
    var offline: String?
    var errorMessage: String?
    private var revision = 0
    private var windowRevision = 0

    init(base: URL) { api = JordAPI(base: base) }

    func watch() async {
        if sessions.isEmpty, let cached = await ReadingCache.shared.read(SessionList.self, base: api.base, key: "sessions"),
           sessions.isEmpty {
            sessions = cached.chats
        }
        while !Task.isCancelled {
            await refresh()
            try? await Task.sleep(for: .seconds(windows.isEmpty && requests.isEmpty ? 12 : 6))
        }
    }

    func refresh() async {
        revision += 1
        let current = revision
        async let rail: Void = refreshWindows()
        async let inbox: Inbox? = try? api.request("inbox")
        do {
            let list: SessionList = try await api.request("chats", query: [URLQueryItem(name: "limit", value: "200")])
            guard current == revision, !Task.isCancelled else { return }
            sessions = list.chats
            offline = nil
            loading = false
            await ReadingCache.shared.save(list, base: api.base, key: "sessions")
        } catch {
            guard current == revision, !Task.isCancelled else { return }
            offline = error.localizedDescription
            loading = false
        }
        let (_, pending) = await (rail, inbox)
        guard current == revision, !Task.isCancelled else { return }
        requests = pending?.items ?? []
    }

    // Live chat can discover new tabs without reloading the whole session list.
    func refreshWindows() async {
        windowRevision += 1
        let current = windowRevision
        let browser: Windows? = try? await api.request("browser/windows")
        guard current == windowRevision, !Task.isCancelled else { return }
        windows = browser?.windows ?? []
        browserMemory = browser?.memory
    }

    func delete(_ id: String) async {
        do {
            let _: Receipt = try await api.request("chats/\(id)", method: "DELETE")
            sessions.removeAll { $0.id == id }
            path.removeAll { $0 == id }
            await refresh()
        } catch { errorMessage = error.localizedDescription }
    }

    func takeOver(_ window: Windows.Window) async {
        var query: [URLQueryItem] = []
        if let targetId = window.targetId, !targetId.isEmpty {
            query.append(URLQueryItem(name: "targetId", value: targetId))
        }
        do {
            let _: Receipt = try await api.request("browser/windows/\(window.id)/focus", method: "POST", query: query)
            web = WebDestination(tab: "screen", takeControl: true)
        } catch { errorMessage = error.localizedDescription }
    }

    func create(from source: String? = nil) async {
        guard !creating else { return }
        creating = true
        defer { creating = false }
        do {
            let route = source.map { "chats/\($0)/fork" } ?? "chats"
            let session: SessionSummary = try await api.request(route, method: "POST", body: [:])
            revision += 1
            sessions.removeAll { $0.id == session.id }
            sessions.insert(session, at: 0)
            path = [session.id]
        } catch { errorMessage = error.localizedDescription }
    }

    func update(_ id: String, title: String? = nil, pinned: Bool? = nil) async {
        var change: [String: Any] = [:]
        change["title"] = title
        change["pinned"] = pinned
        do {
            let _: Receipt = try await api.request("chats/\(id)", method: "PATCH", body: change)
            await refresh()
        } catch { errorMessage = error.localizedDescription }
    }

    func pause(_ window: Windows.Window) async {
        do {
            let _: Receipt = try await api.request("browser/windows/\(window.id)/pause", method: "POST",
                                                    body: ["paused": !window.paused])
            await refresh()
        } catch { errorMessage = error.localizedDescription }
    }

    func respond(_ item: Inbox.Item, choice: String) async throws {
        let receipt: Receipt = try await api.request("inbox/respond", method: "POST", body: [
            "sessionId": item.sessionId, "id": item.request.id, "result": ["choice": choice]
        ])
        await refresh()
        if !receipt.ok { throw BridgeError("This request has already been handled or expired.") }
    }
}
