import Foundation
import Observation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// Mirrors web/src/App.tsx's mascotModeForTool. Prefer Hermes' explicit mood
// when available, including when rejoining a running session.
enum JordMode: String, CaseIterable {
    case idle, thinking, search, execute, edit, browse

    static func tool(_ title: String, kind: String?) -> Self {
        let name = title.lowercased()
        let kind = kind?.lowercased()
        if kind == "fetch" || ["browser", "computer_use", "web_extract"].contains(where: name.contains) { return .browse }
        if kind == "edit" || ["write_file", "patch", "edit"].contains(where: name.contains) { return .edit }
        if kind == "search" || kind == "read" || ["search", "read", "skill_view", "vision"].contains(where: name.contains) { return .search }
        return .execute
    }

    static func activeTool(_ tools: [ToolStep]?) -> Self? {
        guard let tool = tools?.last(where: \.isRunning) else { return nil }
        return .tool([tool.name, tool.title].compactMap { $0 }.joined(separator: " "), kind: tool.kind)
    }

    static func resume(_ run: RunSnapshot) -> Self {
        guard run.running else { return .idle }
        if let mood = run.liveMood.flatMap(Self.init(rawValue:)) { return mood }
        if let tool = activeTool(run.toolCalls) { return tool }
        switch run.activity {
        case "writing": return .edit
        case "casting": return .execute
        default: return .thinking
        }
    }
}

@MainActor @Observable
final class Conversation {
    let api: JordAPI
    var session: SessionSummary
    private(set) var wakeups: [SessionWakeup] = []
    private(set) var wakeupCount = 0
    private var wakeupRevision = 0
    var wakeupError: String?
    var missedWakeup: String?
    var lines: [ChatLine] = []
    var live: ChatLine?
    var activity = ""
    var compression: CompressionProgress?
    var compressionNotice: String?
    var toolPreview: ToolPreview?
    private var compressionResult: String?
    private(set) var manualCompression = false
    private var activeMode: JordMode = .thinking
    var headerMode: JordMode { connected && running ? activeMode : .idle }
    var isBrowsing: Bool {
        guard connected, let live, !manualCompression else { return false }
        if headerMode == .browse { return true }
        // A second tool can change the header while the browser is still running.
        return live.toolCalls?.contains { step in
            step.isRunning && JordMode.tool(step.name ?? step.title ?? "", kind: step.kind) == .browse
        } == true
    }

    func browserPreview(_ window: Windows.Window?) -> Windows.Window? {
        guard connected, let live, !manualCompression, let window, window.id == session.id,
              window.targetId?.isEmpty == false, window.status != "idle" else { return nil }
        // Keep the screen between browser steps, but never resurrect an older
        // turn's tab just because the bridge still has it open.
        guard let last = window.lastAt, last >= live.timestamp - 1 else { return nil }
        return isBrowsing || (headerMode == .thinking && window.status == "working") || window.paused ? window : nil
    }

    var connected = false
    var sending = false
    var loading = true
    var problem: String?
    private var openRequests: Set<String> = []
    var needsInput: Bool { !openRequests.isEmpty }
    var attachments: [Attachment] = []
    var draft: String {
        didSet {
            // Uploads are session-only. Never restore orphaned TextKit characters.
            UserDefaults.standard.set(draft.replacingOccurrences(of: "\u{fffc}", with: ""), forKey: draftKey)
        }
    }
    private let draftKey: String
    private var socket: URLSessionWebSocketTask?
    private var generation = UUID()
    private var limit = 150
    private var cacheKey: String { "chat-" + session.id }
    var running: Bool { live != nil }

    init(api: JordAPI, session: SessionSummary) {
        self.api = api
        self.session = session
        if let next = session.nextWakeup, next.sessionId == session.id, next.status == "pending" {
            wakeups = [next]
        }
        let key = "draft.\(api.base.absoluteString).\(session.id)"
        draftKey = key
        draft = UserDefaults.standard.string(forKey: key) ?? ""
        wakeupCount = max(session.wakeupCount ?? 0, wakeups.count)
    }

    private func applyWakeups(_ list: WakeupList) {
        wakeupRevision += 1
        wakeups = list.pending(for: session.id)
        wakeupCount = wakeups.count
        wakeupError = nil
    }

    func refreshWakeups() async {
        // A socket snapshot can supersede an in-flight sheet refresh.
        wakeupRevision += 1
        let revision = wakeupRevision
        do {
            let list: WakeupList = try await api.request("wakeups",
                query: [URLQueryItem(name: "session_id", value: session.id)])
            guard !Task.isCancelled, revision == wakeupRevision else { return }
            applyWakeups(list)
        } catch {
            if !Task.isCancelled, revision == wakeupRevision { wakeupError = error.localizedDescription }
        }
    }

    func disconnect() {
        generation = UUID()
        connected = false
        compression = nil
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
    }

    func listen() async {
        disconnect()
        let token = generation
        if lines.isEmpty, let cached = await ReadingCache.shared.read(Transcript.self, base: api.base, key: cacheKey),
           generation == token {
            lines = cached.messages
        }
        var delay = 1
        while !Task.isCancelled && token == generation {
            do {
                let channel = try api.socket(for: session.id)
                socket = channel
                channel.resume()
                try await withTaskCancellationHandler {
                    defer { channel.cancel(with: .goingAway, reason: nil) }
                    let heartbeat = Task {
                        while !Task.isCancelled {
                            try await Task.sleep(for: .seconds(20))
                            channel.sendPing { error in
                                if error != nil { channel.cancel(with: .goingAway, reason: nil) }
                            }
                        }
                    }
                    defer { heartbeat.cancel() }
                    while !Task.isCancelled && generation == token {
                        let frame = try await channel.receive()
                        guard token == generation, !Task.isCancelled else { return }
                        let bytes: Data
                        switch frame {
                        case .string(let value): bytes = Data(value.utf8)
                        case .data(let value): bytes = value
                        @unknown default: continue
                        }
                        guard let event = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
                              let type = event["type"] as? String else { continue }
                        if type == "run_state" {
                            // The socket buffers subsequent updates while the persisted history loads.
                            try await reload(token)
                            guard token == generation else { return }
                            live = nil
                            compression = nil
                            toolPreview = nil
                            manualCompression = false
                            openRequests.removeAll()
                            if event["running"] as? Bool == true {
                                apply(try JSONDecoder().decode(RunSnapshot.self, from: bytes))
                            }
                            connected = true
                            loading = false
                            problem = nil
                            delay = 1
                        } else if ["done", "cancelled", "error"].contains(type) {
                            if let id = event["runId"] as? String, let live, live.id != id { continue }
                            if manualCompression {
                                finishCompressionCommand(report: live?.content, error: event["message"] as? String)
                            } else if var finished = live, !finished.content.isEmpty || finished.toolCalls?.isEmpty == false {
                                finished.timestamp = event["timestamp"] as? Double ?? Date.now.timeIntervalSince1970
                                lines.append(finished)
                            }
                            live = nil
                            toolPreview = nil
                            activity = ""
                            openRequests.removeAll()
                            if type == "error" { problem = event["message"] as? String ?? "Hermes stopped unexpectedly." }
                            try await Task.sleep(for: .milliseconds(250))
                            try await reload(token)
                        } else if type == "subagent_progress" {
                            try await reload(token)
                        } else {
                            consume(type, event)
                        }
                    }
                } onCancel: {
                    channel.cancel(with: .goingAway, reason: nil)
                }
            } catch {
                guard !Task.isCancelled, token == generation else { return }
                connected = false
                loading = false
                problem = "Reconnecting · " + error.localizedDescription
                try? await Task.sleep(for: .seconds(delay))
                delay = min(delay * 2, 15)
            }
        }
    }

    private func reload(_ token: UUID) async throws {
        let response: Transcript = try await api.request("chats/\(session.id)/messages",
            query: [URLQueryItem(name: "limit", value: String(limit))])
        guard token == generation, !Task.isCancelled else { return }
        lines = Self.reconciled(response.messages, previous: lines)
        session = response.session
        let cache = Transcript(session: session, messages: Array(lines.suffix(80)), activeRun: nil)
        await ReadingCache.shared.save(cache, base: api.base, key: cacheKey)
    }

    // Hermes replaces provisional prompt IDs when saving the transcript. Match
    // each pending prompt once, without changing persisted IDs or message content.
    static func reconciled(_ history: [ChatLine], previous: [ChatLine]) -> [ChatLine] {
        let known = Dictionary(previous.compactMap { line in
            line.promptDisplayID.map { (line.id, $0) }
        }, uniquingKeysWith: { first, _ in first })
        let ids = Set(history.map(\.id))
        var pending = previous.filter {
            $0.role == "user" && ($0.id.hasPrefix("user-run-") || $0.id.hasPrefix("steer-")) && !ids.contains($0.id)
        }
        guard !pending.isEmpty || !known.isEmpty else { return history }
        var result = history
        let existing = Set(previous.map(\.id))
        for index in result.indices.reversed() where result[index].role == "user" {
            let line = result[index]
            if let displayID = known[line.id] {
                result[index].promptDisplayID = displayID
            } else if !existing.contains(line.id), line.compaction == nil,
                      let match = pending.lastIndex(where: {
                          $0.content == line.content && abs($0.timestamp - line.timestamp) < 3
                      }) {
                result[index].promptDisplayID = pending.remove(at: match).id
            }
        }
        return result
    }

    // The server applies its limit before folding result rows into tool calls.
    var mayHaveEarlierMessages: Bool {
        lines.reduce(lines.count) { $0 + ($1.toolCalls?.count ?? 0) } >= 100
    }

    func loadEarlier() async {
        limit = 500
        do { try await reload(generation) }
        catch { problem = error.localizedDescription }
    }

    private func addPrompt(_ line: ChatLine?) {
        guard let line, !line.id.isEmpty, !lines.contains(where: { $0.id == line.id }) else { return }
        if let last = lines.last(where: { $0.role == "user" }),
           last.content == line.content, abs(last.timestamp - line.timestamp) < 3 { return }
        lines.append(line)
    }

    private func apply(_ run: RunSnapshot) {
        manualCompression = Self.compressionCommand(run.userMessage?.content ?? "") != nil
        if !manualCompression { addPrompt(run.userMessage) }
        for steer in run.steers ?? [] {
            addPrompt(ChatLine(id: steer.id, role: "user", content: steer.text, timestamp: steer.timestamp))
        }
        toolPreview = run.toolStream
        activeMode = .resume(run)
        activity = run.liveStatus ?? "Working"
        live = ChatLine(id: run.runId, role: "assistant", content: run.content ?? "",
                        timestamp: run.startedAt, model: run.model, toolCalls: run.toolCalls ?? [])
    }

    static func compressionCommand(_ text: String) -> String? {
        let parts = text.split(maxSplits: 1, whereSeparator: \.isWhitespace)
        guard let key = parts.first?.lowercased(), ["/compact", "/compress"].contains(key) else { return nil }
        return parts.count == 1 ? "/compress" : "/compress " + parts[1]
    }

    // Slash-command replies are transient. Keep the report outside the transcript
    // so a subsequent history fetch cannot erase a failure or preview.
    func finishCompressionCommand(report: String?, error: String?) {
        manualCompression = false
        compressionResult = (error ?? report)?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let result = compressionResult, !result.isEmpty { compressionNotice = result }
        compression = nil
    }

    private func updateCompression(_ event: [String: Any], now: Double) {
        let started = event["startedAt"] as? Double ?? now
        let before = event["before"] as? Int
        switch event["state"] as? String {
        case "running":
            compressionNotice = nil
            compressionResult = nil
            compression = CompressionProgress(startedAt: started, before: before)
        case "done", "failed":
            if let compression, started < compression.startedAt { return }
            compression = nil
            let when = event["doneAt"] as? Double ?? now
            // The socket replays recent completions on reconnect. The transcript
            // already has that marker when the initial history load won the race.
            if let id = event["summaryId"] as? Int, lines.contains(where: { $0.compaction != nil && $0.id == String(id) }) {
                compressionNotice = nil
                return
            }
            if let id = event["summaryId"] as? Int, event["state"] as? String == "done", event["noop"] as? Bool != true {
                compressionNotice = nil
                if !lines.contains(where: { $0.id == String(id) }) {
                    let stats = ChatLine.Compaction(nth: event["count"] as? Int, messages: event["messages"] as? Int,
                                                    before: before, after: event["after"] as? Int)
                    lines.append(ChatLine(id: String(id), role: "user", content: "", timestamp: when, compaction: stats))
                }
            } else {
                let report = event["message"] as? String ?? compressionResult ?? ""
                compressionNotice = report.isEmpty ? "Hermes didn’t save a new context summary." : report
            }
        default: break
        }
    }

    func consume(_ type: String, _ event: [String: Any]) {
        if type == "wakeups_updated" || type == "wakeup_missed" {
            guard event["sessionId"] as? String == session.id else { return }
            if type == "wakeups_updated" {
                if let data = try? JSONSerialization.data(withJSONObject: event),
                   let list = try? JSONDecoder().decode(WakeupList.self, from: data) {
                    applyWakeups(list)
                }
            } else {
                let item = event["wakeup"] as? [String: Any]
                let reason = item?["reason"] as? String ?? "Scheduled wakeup"
                missedWakeup = [reason, event["reason"] as? String].compactMap { $0 }.joined(separator: " · ")
            }
            return
        }
        let now = event["timestamp"] as? Double ?? Date.now.timeIntervalSince1970
        let text = event["text"] as? String ?? ""
        if type == "compression" {
            updateCompression(event, now: now)
            return
        }
        if type == "turn_start", let id = event["runId"] as? String {
            let prompt = (event["userMessage"] as? [String: Any])?["content"] as? String ?? ""
            manualCompression = Self.compressionCommand(prompt) != nil
            compressionResult = nil
            compressionNotice = nil
            toolPreview = nil
            if !manualCompression, let user = event["userMessage"] as? [String: Any],
               let data = try? JSONSerialization.data(withJSONObject: user) {
                addPrompt(try? JSONDecoder().decode(ChatLine.self, from: data))
            }
            live = ChatLine(id: id, role: "assistant", content: "", timestamp: now,
                            model: event["model"] as? String, toolCalls: [])
            activeMode = .thinking
            activity = "Thinking"
            return
        }
        if let id = event["runId"] as? String, let live, id != live.id { return }
        switch type {
        case "status_update":
            activity = event["status"] as? String ?? activity
            if let mood = event["mood"] as? String, let mode = JordMode(rawValue: mood) { activeMode = mode }
        case "thought":
            if toolPreview != nil { toolPreview = nil }
            if activeMode != .thinking { activeMode = .thinking }
            if activity != "Thinking" { activity = "Thinking" }
        case "delta":
            if toolPreview != nil { toolPreview = nil }
            live?.content.append(text)
            if activeMode != .edit { activeMode = .edit }
            if activity != "Writing" { activity = "Writing" }
        case "tool_stream":
            if event["clear"] as? Bool == true { toolPreview = nil; return }
            let preview = ToolPreview(tool: event["tool"] as? String, path: event["path"] as? String,
                                      mode: event["mode"] as? String)
            if preview != toolPreview { toolPreview = preview }
            let mode = JordMode.tool(event["tool"] as? String ?? "", kind: event["mode"] as? String)
            if activeMode != mode { activeMode = mode }
        case "tool_start":
            toolPreview = nil
            if let id = event["toolCallId"] as? String {
                let title = event["title"] as? String ?? "Using a tool"
                activity = title
                let kind = event["kind"] as? String
                activeMode = .tool(title, kind: kind)
                if live?.toolCalls?.contains(where: { $0.id == id }) == false {
                    live?.toolCalls?.append(ToolStep(id: id, title: title,
                        status: event["status"] as? String ?? "in_progress",
                        kind: kind, args: .init(input: event["rawInput"])))
                }
            }
        case "tool_update":
            if let id = event["toolCallId"] as? String, let index = live?.toolCalls?.lastIndex(where: { $0.id == id }) {
                if let title = event["title"] as? String { live?.toolCalls?[index].title = title }
                if let status = event["status"] as? String { live?.toolCalls?[index].status = status }
                if let current = JordMode.activeTool(live?.toolCalls) {
                    activeMode = current
                    if let pending = live?.toolCalls?.last(where: { $0.isRunning }) {
                        activity = pending.title ?? pending.name ?? "Working"
                    }
                } else if activeMode != .edit || activity != "Writing" {
                    activeMode = .thinking
                    activity = "Thinking"
                }
                if let output = event["rawOutput"] as? String {
                    live?.toolCalls?[index].output = output
                } else if let value = event["rawOutput"], JSONSerialization.isValidJSONObject(value),
                          let data = try? JSONSerialization.data(withJSONObject: value, options: [.prettyPrinted]) {
                    live?.toolCalls?[index].output = String(decoding: data, as: UTF8.self)
                }
            }
        case "steer_ack":
            if let steer = event["steer"] as? [String: Any], let id = steer["id"] as? String {
                addPrompt(ChatLine(id: id, role: "user", content: text, timestamp: now))
            }
        case "usage":
            session.usedTokens = event["usedTokens"] as? Int ?? session.usedTokens
            session.contextWindow = event["contextWindow"] as? Int ?? session.contextWindow
        case "server_request":
            if let request = event["request"] as? [String: Any], let id = request["id"] as? String {
                openRequests.insert(id)
            }
        case "server_request_cancel", "server_request_ack":
            if let id = event["id"] as? String { openRequests.remove(id) }
        case "notice": problem = text
        default: break
        }
    }

    private func transmit(_ payload: [String: Any]) async throws {
        guard connected, let socket else { throw URLError(.notConnectedToInternet) }
        let data = try JSONSerialization.data(withJSONObject: payload)
        try await socket.send(.string(String(decoding: data, as: UTF8.self)))
    }

    var hasContent: Bool {
        !attachments.isEmpty || draft.contains { !$0.isWhitespace }
    }

    var canSubmit: Bool {
        connected && !sending && hasContent && (!running || attachments.isEmpty)
    }

    // The bridge sends images as separate blocks in attachment order. Keep
    // positional references in the prompt, including after history reloads.
    var promptText: String {
        let parts = draft.components(separatedBy: "\u{fffc}")
        var text = parts[0]
        let count = attachments.filter(\.isImage).count
        for index in parts.indices.dropFirst() {
            if index <= count { text += "[Image \(index)]" }
            text += parts[index]
        }
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    func submit() async {
        guard canSubmit else { return }
        let text = promptText
        if let command = Self.compressionCommand(text) {
            guard attachments.isEmpty else { problem = "Remove attachments before compressing context."; return }
            if await compress(command) { draft = "" }
            return
        }
        sending = true
        defer { sending = false }
        do {
            let command = text.split(separator: " ").first
            let midrun = command == "/queue" || command == "/btw"
            let type = running ? (midrun ? "midrun_command" : "steer") : "prompt"
            let files = try JSONSerialization.jsonObject(with: JSONEncoder().encode(attachments))
            problem = nil
            try await transmit(["type": type, "text": text, "attachments": files])
            draft = ""
            attachments = []
        } catch {
            problem = "Delivery uncertain. Check the chat before retrying. " + error.localizedDescription
        }
    }

    @discardableResult
    func compress(_ command: String = "/compress") async -> Bool {
        guard connected, !sending, !running, compression == nil else {
            problem = "Compress context when Jord is connected and idle."
            return false
        }
        sending = true
        defer { sending = false }
        do {
            problem = nil
            compressionNotice = nil
            try await transmit(["type": "prompt", "text": command, "attachments": []])
            return true
        } catch {
            problem = "Couldn’t send the compression request. " + error.localizedDescription
            return false
        }
    }

    func stop() async {
        do { try await transmit(["type": "cancel"]) }
        catch { problem = error.localizedDescription }
    }

    func select(model: String? = nil, effort: String? = nil) async throws {
        var payload: [String: Any] = ["sessionId": session.id, "setAsDefault": false]
        payload["modelId"] = model
        payload["effort"] = effort
        let result: Selection = try await api.request(model != nil ? "models/select" : "reasoning/select",
                                                      method: "POST", body: payload)
        session.model = result.modelId ?? session.model
        session.reasoningEffort = result.effort ?? result.reasoningEffort
        session.reasoningOptions = result.reasoningOptions ?? session.reasoningOptions
    }
}
