import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

struct SessionList: Codable {
    let chats: [SessionSummary]
    let folders: [Folder]
    struct Folder: Codable, Identifiable {
        let id, name: String
    }
}

struct SessionSummary: Codable, Identifiable {
    let id: String
    var title: String
    var model, reasoningEffort: String?
    var reasoningOptions: [String]?
    var usedTokens, contextWindow: Int?
    let lastActivityAt: Double?
    var pinned, isRunning: Bool?
    let isMain, isBotChat, isSubagent: Bool?
    let parentSessionId, folderId, liveStatus, preview: String?
    let botId: String?
    let wakeupCount: Int?
    let nextWakeup: SessionWakeup?

    var showsFollowUps: Bool { isBotChat == true && botId == "jord" }

    var name: String { title.isEmpty ? "Untitled chat" : title }

    // Older bridges may only mark the main bot session as isMain.
    var isBotSession: Bool { isBotChat == true || isMain == true }

    static func browserOrder(_ a: Self, _ b: Self) -> Bool {
        if a.isBotSession != b.isBotSession { return a.isBotSession }
        if !a.isBotSession && (a.pinned == true) != (b.pinned == true) { return a.pinned == true }
        return (a.lastActivityAt ?? 0) > (b.lastActivityAt ?? 0)
    }

    var modelName: String { model?.components(separatedBy: ":").last ?? "Default model" }
}

struct SessionWakeup: Codable, Identifiable, Equatable {
    let id, sessionId, reason, status: String
    let fireAt: Double
    let everyMinutes, untilAt, cancelOnReplyAfter: Double?
    let cancelOnUserReply: Bool?
    let retryCount, maxRetries, hopCount, maxHops: Int?

    var date: Date { Date(timeIntervalSince1970: fireAt) }

    func countdown(at now: Date) -> String {
        let seconds = Int(ceil(date.timeIntervalSince(now)))
        guard seconds > 0 else { return "Due now" }
        if seconds < 60 { return "in \(seconds)s" }
        let minutes = seconds / 60
        if minutes < 60 { return "in \(minutes)m" }
        let hours = minutes / 60
        if hours >= 24 { return "in \(hours / 24)d \(hours % 24)h" }
        return minutes % 60 == 0 ? "in \(hours)h" : "in \(hours)h \(minutes % 60)m"
    }
}

struct WakeupList: Decodable {
    let wakeups: [SessionWakeup]

    func pending(for id: String) -> [SessionWakeup] {
        wakeups.filter { $0.sessionId == id && $0.status == "pending" }.sorted { $0.fireAt < $1.fireAt }
    }
}

struct ModelCatalog: Decodable {
    let models: [Option]
    struct Option: Decodable, Identifiable {
        let id, name: String
        let group: String?
    }
}

struct Selection: Decodable {
    let modelId, effort, reasoningEffort: String?
    let reasoningOptions: [String]?
}

struct Attachment: Codable, Identifiable {
    let id, name, path, uri, mimeType, previewUrl: String
    let size: Int
    let isImage: Bool
}

struct ToolStep: Codable, Identifiable {
    let id: String
    var title, name, status, output: String?
    var durationMs: Double?
    var kind: String?
    var args: Context?
    var isRunning: Bool { status == "in_progress" || status == "pending" || status == "running" }

    // The wire format varies between live tool events and stored Hermes calls.
    // Keep only the short display hint in the transcript cache.
    struct Context: Codable {
        let toolSummary: String?

        init(input: Any?) {
            var object = input as? [String: Any]
            if let string = input as? String {
                object = (try? JSONSerialization.jsonObject(with: Data(string.utf8))) as? [String: Any]
            }
            let summary = object?["toolSummary"] as? String
            let path = (object?["path"] ?? object?["Path"]) as? String
            let hint = summary ?? path?.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init)
            toolSummary = hint.map { String($0.prefix(180)).trimmingCharacters(in: .whitespacesAndNewlines) }
        }

        init(from decoder: Decoder) throws {
            let value = try decoder.singleValueContainer()
            if let text = try? value.decode(String.self) {
                self.init(input: text)
            } else {
                struct Fields: Decodable { let toolSummary, path, Path: String? }
                let fields = try? value.decode(Fields.self)
                self.init(input: ["toolSummary": fields?.toolSummary, "path": fields?.path ?? fields?.Path].compactMapValues { $0 })
            }
        }
    }
}

struct ChatLine: Codable, Identifiable {
    let id, role: String
    var content: String
    var timestamp: Double
    var model: String?
    var toolCalls: [ToolStep]?
    var attachments: [Attachment]?
    var images: [String]?
    var compaction: Compaction?
    var turnStatus: Note?
    var promptDisplayID: String?
    var displayID: String { promptDisplayID ?? id }
    struct Compaction: Codable {
        var nth, messages, before, after: Int?

        var counts: String? {
            func compact(_ tokens: Int) -> String {
                tokens.formatted(.number.notation(.compactName).precision(.fractionLength(0...1)))
            }
            if let before, let after, before > 0, after > 0 {
                return "\(compact(before)) → \(compact(after)) tokens"
            }
            if let messages, messages > 0 { return "\(messages) messages" }
            return nil
        }
    }
    struct Note: Codable { let label: String; let detail: String? }
}

struct Transcript: Codable {
    let session: SessionSummary
    let messages: [ChatLine]
    let activeRun: RunSnapshot?
}

struct ToolPreview: Codable, Equatable {
    let tool, path, mode: String?
    var label: String {
        let action = (tool ?? "").replacingOccurrences(of: "_", with: " ")
        let file = path?.split(separator: "/").last.map(String.init)
        return [action.isEmpty ? "Preparing tool" : action.prefix(1).uppercased() + action.dropFirst(), file]
            .compactMap { $0 }.joined(separator: " · ")
    }
}

struct CompressionProgress: Equatable {
    let startedAt: Double
    let before: Int?
}

struct RunSnapshot: Codable {
    let runId: String
    let running: Bool
    let startedAt: Double
    let userMessage: ChatLine?
    let content, model, liveStatus, liveMood, activity: String?
    let toolCalls: [ToolStep]?
    let steers: [Steer]?
    var toolStream: ToolPreview?
    struct Steer: Codable { let id, text: String; let timestamp: Double }
}

struct Windows: Decodable {
    let windows: [Window]
    let memory: Memory?
    let humanControl: Bool?

    struct Memory: Decodable {
        let usedMb, maxMb: Int?
    }

    struct Action: Decodable, Identifiable {
        let t: Double?
        let v: String?
        let d: String?
        let p: Int?
        var pending: Bool { p == 1 }
        var id: String { "\(t ?? 0)-\(v ?? "")-\(d ?? "")" }
    }

    struct Window: Decodable, Identifiable {
        let sessionId, title, url, status: String
        let model: String?
        let pageTitle: String?
        let targetId: String?
        let lastAt: Double?
        let paused: Bool
        let actions: [Action]?
        var id: String { sessionId }

        var hostLabel: String {
            if let host = URL(string: url)?.host, !host.isEmpty {
                return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
            }
            return url.isEmpty ? status.capitalized : url
        }
    }
}

struct Inbox: Decodable {
    let items: [Item]
    struct Item: Decodable, Identifiable {
        let sessionId, chatTitle: String
        let request: Request
        var id: String { sessionId + ":" + request.id }
    }
    struct Request: Decodable {
        let id, method: String
        let params: Params?
    }
    struct Params: Decodable {
        let command, description: String?
    }
}

struct Receipt: Decodable { let ok: Bool }

struct BridgeError: LocalizedError {
    let errorDescription: String?
    init(_ text: String) { errorDescription = text }
}

struct JordAPI {
    let base: URL

    func endpoint(_ path: String) -> URL { base.appending(path: "api/" + path) }

    func request<T: Decodable>(_ path: String, method: String = "GET",
                               body: [String: Any]? = nil, query: [URLQueryItem] = []) async throws -> T {
        let url = endpoint(path)
        var request = URLRequest(url: query.isEmpty ? url : url.appending(queryItems: query))
        request.httpMethod = method
        if path == "attention", method == "POST" {
            request.setValue("1", forHTTPHeaderField: "X-Jord-Attention")
        }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        return try await perform(request, pairing: path == "pair")
    }

    private func perform<T: Decodable>(_ original: URLRequest, pairing: Bool = false) async throws -> T {
        var request = original
        request.timeoutInterval = 30
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.httpShouldHandleCookies = false
        if pairing {
            request.setValue("Bearer pair", forHTTPHeaderField: "Authorization")
        } else if let credentials = Credentials.read(), credentials.base == base {
            request.setValue("Bearer " + credentials.token, forHTTPHeaderField: "Authorization")
        } else { throw BridgeError("Pair this device with your bridge.") }
        let (data, response) = try await BridgeSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        guard (200...299).contains(http.statusCode) else {
            let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            throw BridgeError(json?["detail"] as? String ?? "Jord returned HTTP \(http.statusCode).")
        }
        return try JSONDecoder().decode(T.self, from: data)
    }

    func upload(_ data: Data, name: String, mime: String) async throws -> Attachment {
        guard data.count <= 25 * 1024 * 1024 else { throw BridgeError("Choose a file under 25 MB.") }
        var request = URLRequest(url: endpoint("uploads"))
        let boundary = UUID().uuidString
        let safeName = name.components(separatedBy: CharacterSet(charactersIn: "\"\r\n")).joined(separator: "_")
        request.httpMethod = "POST"
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        var payload = Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(safeName)\"\r\nContent-Type: \(mime)\r\n\r\n".utf8)
        payload.append(data)
        payload.append(Data("\r\n--\(boundary)--\r\n".utf8))
        request.httpBody = payload
        return try await perform(request)
    }

    func socket(for id: String) throws -> URLSessionWebSocketTask {
        var parts = URLComponents(url: endpoint("ws/chat/\(id)"), resolvingAgainstBaseURL: false)
        parts?.scheme = base.scheme == "https" ? "wss" : "ws"
        guard let url = parts?.url else { throw URLError(.badURL) }
        guard let credentials = Credentials.read(), credentials.base == base else {
            throw BridgeError("Pair this device with your bridge.")
        }
        var request = URLRequest(url: url)
        request.setValue("Bearer " + credentials.token, forHTTPHeaderField: "Authorization")
        let task = BridgeSession.shared.webSocketTask(with: request)
        task.maximumMessageSize = 16 * 1024 * 1024
        return task
    }
}

// Keep only a bounded copy of recent history. The bridge is authoritative on reconnect.
actor ReadingCache {
    static let shared = ReadingCache()

    private func directory(_ base: URL) -> URL {
        let key = Data(base.absoluteString.utf8).base64EncodedString().replacingOccurrences(of: "/", with: "_")
        return FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appending(path: "Jord/" + key, directoryHint: .isDirectory)
    }

    func read<T: Decodable>(_ type: T.Type, base: URL, key: String) -> T? {
        guard let data = try? Data(contentsOf: directory(base).appending(component: key)) else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }

    func save<T: Encodable>(_ value: T, base: URL, key: String) {
        let folder = directory(base)
        guard let data = try? JSONEncoder().encode(value), data.count <= 5_000_000 else { return }
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? data.write(to: folder.appending(component: key), options: [.atomic, .completeFileProtection])
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        if files.count > 24 {
            let sorted = files.sorted { modified($0) > modified($1) }
            for file in sorted.dropFirst(24) { try? FileManager.default.removeItem(at: file) }
        }
    }

    private func modified(_ url: URL) -> Date {
        (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
    }
}
