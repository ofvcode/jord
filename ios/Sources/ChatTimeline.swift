import Foundation

struct TurnActivity: Identifiable {
    let id: String
    let steps: [ToolStep]
    let seconds: Int?
    let isLive: Bool

    var countLabel: String { steps.count == 1 ? "1 action" : "\(steps.count) actions" }
    var label: String {
        guard let seconds else { return "Activity · \(countLabel)" }
        return "Worked for " + Self.duration(seconds)
    }

    static func duration(_ seconds: Int) -> String {
        if seconds >= 3600 { return "\(seconds / 3600)h \(seconds / 60 % 60)m" }
        if seconds >= 60 { return "\(seconds / 60)m \(seconds % 60)s" }
        return "\(seconds)s"
    }
}

struct TimelineRow: Identifiable {
    let line: ChatLine
    var activity: TurnActivity?
    var isLive = false
    var id: String { line.id }
    var presentationID: String { activity.map { "turn/" + $0.id } ?? "line/" + line.displayID }

    // Hermes persists each tool batch as an assistant message. Keep the original
    // transcript intact for caching and fold the batches only for presentation.
    static func rows(_ history: [ChatLine], live: ChatLine? = nil) -> [TimelineRow] {
        var rows: [TimelineRow] = []
        var prompt: ChatLine?
        var lastBatch: ChatLine?
        var steps: [ToolStep] = []

        func finish(_ reply: ChatLine? = nil, streaming: Bool = false) {
            defer {
                prompt = nil
                steps = []
                lastBatch = nil
            }
            guard let line = reply ?? lastBatch else { return }
            var row = TimelineRow(line: line, isLive: streaming)
            // Timestamp equality is a real zero-second turn. A truncated
            // history with no prompt has no measured duration.
            var seconds: Int?
            if !streaming, let start = prompt?.timestamp, start > 0,
               line.timestamp >= start, line.timestamp - start < 86400 {
                seconds = Int(line.timestamp - start)
            }
            if streaming || seconds != nil || !steps.isEmpty {
                row.activity = TurnActivity(id: prompt?.displayID ?? line.id, steps: steps,
                                            seconds: seconds, isLive: streaming)
            }
            if rows.last?.id == row.id {
                rows[rows.count - 1] = row
            } else {
                rows.append(row)
            }
        }

        for line in history {
            let visible = line.content.contains { !$0.isWhitespace } ||
                line.images?.isEmpty == false || line.attachments?.isEmpty == false
            if line.role != "assistant" || line.compaction != nil {
                finish()
                // Empty wakeups delimit turns but must not insert blank message rows.
                if visible || line.compaction != nil || line.turnStatus != nil {
                    rows.append(TimelineRow(line: line))
                }
                if line.role == "user", line.compaction == nil { prompt = line }
                continue
            }
            if let batch = line.toolCalls, !batch.isEmpty {
                steps.append(contentsOf: batch)
                lastBatch = line
                if line.turnStatus != nil { finish(line) }
                else if visible { rows.append(TimelineRow(line: line)) }
            } else if visible || line.turnStatus != nil {
                finish(line)
            }
        }
        if let live {
            // A reconnect may return the same steps via history and run_state.
            let current = live.toolCalls ?? []
            let refreshed = Set(current.map(\.id))
            steps.removeAll { refreshed.contains($0.id) }
            steps.append(contentsOf: current)
            finish(live, streaming: true)
        } else {
            finish()
        }
        return rows
    }
}

extension ToolStep {
    var displayLabel: String {
        if let hint = args?.toolSummary, !hint.isEmpty, hint != activityTitle {
            return activityTitle + " · " + hint
        }
        return activityTitle
    }

    var activityTitle: String {
        if let title = title, !title.isEmpty { return title }
        switch name {
        case "browser_exec": return "Browser"
        case "vision_analyze": return "Analyze image"
        case "session_wakeup": return "Schedule wakeup"
        default: break
        }
        let name = (self.name ?? "Tool").replacingOccurrences(of: "_", with: " ")
        return name.prefix(1).uppercased() + name.dropFirst()
    }

    var activitySymbol: String {
        let key = (name ?? activityTitle).lowercased()
        if key.contains("browser") { return "globe" }
        if key.contains("search") { return "magnifyingglass" }
        if key.contains("file") { return "doc.text" }
        if key.contains("command") || key.contains("terminal") { return "terminal" }
        if key.contains("vision") { return "photo" }
        if key.contains("code") { return "chevron.left.forwardslash.chevron.right" }
        return "bolt"
    }
}
