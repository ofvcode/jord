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

struct DeviceRevoked: Error {}
struct BridgeError: LocalizedError {
    let errorDescription: String?
    init(_ text: String) { errorDescription = text }
}

struct JordAPI: Codable {
    let token: String
    let base: URL

    func endpoint(_ path: String) -> URL { base.appending(path: "api/" + path) }

    func request<T: Decodable>(_ path: String, method: String = "GET",
                               body: [String: Any]? = nil, query: [URLQueryItem] = []) async throws -> T {
        var request = URLRequest(url: endpoint(path).appending(queryItems: query))
        request.httpMethod = method
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        return try await perform(request)
    }

    private func perform<T: Decodable>(_ original: URLRequest) async throws -> T {
        var request = original
        request.timeoutInterval = 30
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        let (data, response) = try await SafeTransport.session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        if http.statusCode == 401 {
            if token == "pair" { throw BridgeError("Invalid or expired pairing code.") }
            throw DeviceRevoked()
        }
        guard (200...299).contains(http.statusCode) else {
            let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            throw BridgeError(json?["detail"] as? String ?? "Jord returned HTTP \(http.statusCode).")
        }
        return try JSONDecoder().decode(T.self, from: data)
    }

    func upload(_ data: Data, name: String, mime: String) async throws -> Attachment {
        guard data.count <= 8 * 1024 * 1024 else { throw BridgeError("Choose a file under 8 MB.") }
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
        var request = URLRequest(url: url)
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        let task = SafeTransport.session.webSocketTask(with: request)
        task.maximumMessageSize = 16 * 1024 * 1024
        return task
    }
}


// Never forward pairing or device credentials to a redirect target.
final class SafeTransport: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCache = nil
        return URLSession(configuration: config, delegate: SafeTransport(), delegateQueue: nil)
    }()
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
