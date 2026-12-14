import Foundation

// Use the account key Hermes accepts in models/select. The model family alone
// cannot distinguish e.g. native Anthropic from an Antigravity Claude model.
struct ModelProvider: Identifiable {
    let id: String
    let models: [ModelCatalog.Option]

    static func key(_ id: String) -> String {
        let components = id.split(separator: ":", maxSplits: 2)
        guard components.count > 1 else { return "other" }
        if components.first == "custom" { return components.prefix(2).joined(separator: ":") }
        return String(components[0])
    }

    static func title(_ key: String) -> String {
        switch key {
        case "antigravity-acp": return "Antigravity"
        case "anthropic": return "Anthropic"
        case "openai-codex": return "OpenAI / Codex"
        case "xai-oauth": return "xAI Grok"
        case "custom:nanogpt": return "NanoGPT"
        default: return key.replacingOccurrences(of: "custom:", with: "").capitalized
        }
    }

    var name: String { Self.title(id) }

    func card(in cards: [ProviderUsage.Card]) -> ProviderUsage.Card? {
        cards.first { $0.slug == id } ?? cards.first { "custom:" + $0.slug == id }
    }

    static func groups(_ options: [ModelCatalog.Option], current: String?, query: String) -> [Self] {
        let active = current.map(key)
        let search = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let slug = search.split(whereSeparator: { $0.isWhitespace }).joined(separator: "-")
        let order = ["antigravity-acp", "anthropic",
                     "openai-codex", "xai-oauth", "custom:nanogpt"]
        let all = Dictionary(grouping: options) { key($0.id) }
        let keys = all.keys.sorted { a, b in
            if a == active || b == active { return a == active && a != b }
            let i = order.firstIndex(of: a) ?? order.count
            let j = order.firstIndex(of: b) ?? order.count
            return i == j ? a < b : i < j
        }
        return keys.compactMap { key in
            let showAll = search.isEmpty || title(key).localizedCaseInsensitiveContains(search)
            var matches = (all[key] ?? []).filter {
                showAll || $0.name.localizedCaseInsensitiveContains(search) || $0.id.localizedCaseInsensitiveContains(slug)
            }
            guard !matches.isEmpty else { return nil }
            if let index = matches.firstIndex(where: { $0.id == current }), index != 0 {
                let selected = matches.remove(at: index)
                matches.insert(selected, at: 0)
            }
            return Self(id: key, models: matches)
        }
    }
}

extension SessionSummary {
    // The catalog loads on demand, so format the session ID the same way before opening the picker.
    func modelLabel(in options: [ModelCatalog.Option]) -> String {
        if let option = options.first(where: { $0.id == model }) { return option.displayName }
        return ModelProvider.label(modelName)
    }

    var effortLabel: String? {
        guard let effort = reasoningEffort?.trimmingCharacters(in: .whitespacesAndNewlines),
              !effort.isEmpty else { return nil }
        return effort.lowercased() == "xhigh" ? "Extra High" : effort.capitalized
    }
}

extension ModelProvider {
    static func label(_ name: String) -> String {
        let text = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.contains("/"), !text.contains(":") else { return text }
        let short = text.replacingOccurrences(of: #"(?i)^gpt[- ](?=[0-9])"#, with: "", options: .regularExpression)
        guard !short.contains(" ") else { return short }
        return short.split(whereSeparator: { $0 == "-" || $0 == "_" }).map { part in
            part.prefix(1).uppercased() + part.dropFirst()
        }.joined(separator: " ")
    }
}

extension ModelCatalog.Option {
    var displayName: String {
        if let separator = name.range(of: " · ") { return ModelProvider.label(String(name[separator.upperBound...])) }
        let key = ModelProvider.key(id)
        if id == name, id.hasPrefix(key + ":") { return ModelProvider.label(String(id.dropFirst(key.count + 1))) }
        return ModelProvider.label(name)
    }
}

struct ProviderUsage: Decodable {
    let providers: [Card]
    struct Card: Decodable {
        let slug: String
        let windows: [Window]
        let usage: Local?
        let quotaSource: String?

        // Show the same quota family across accounts, even when searching for a different model.
        func orderedGroups(model: String, query: String) -> [Group] {
            func family(_ text: String) -> String? {
                let name = text.lowercased()
                if name.contains("gemini") { return "Gemini" }
                if name.contains("claude") || name.contains("gpt") { return "Claude/GPT" }
                return nil
            }
            let preferred = family(query) ?? family(model) ?? "Gemini"
            var result = groups
            if let index = result.firstIndex(where: { $0.id == preferred }), index != 0 {
                let first = result.remove(at: index)
                result.insert(first, at: 0)
            }
            return result
        }

        var groups: [Group] {
            var labels: [String] = []
            for window in windows where !labels.contains(window.family) { labels.append(window.family) }
            return labels.map { label in
                let all = windows.filter { $0.family == label }
                let short = all.filter { $0.period == "5h" }
                return Group(id: label, windows: short + all.filter { $0.period != "5h" })
            }
        }
    }
    struct Local: Decodable {
        let calls, totalTokens: Int?
    }
    struct Group: Identifiable {
        let id: String
        let windows: [Window]
    }
    struct Window: Decodable {
        let label: String
        let group, resetsAt: String?
        let usedPercent, remainingPercent: Double?
        let disabled: Bool?

        var family: String {
            let value = group ?? ""
            if value.localizedCaseInsensitiveContains("gemini") { return "Gemini" }
            if value.localizedCaseInsensitiveContains("claude") || value.localizedCaseInsensitiveContains("gpt") { return "Claude/GPT" }
            return value
        }
        var period: String {
            if label.lowercased().hasPrefix("5-hour") { return "5h" }
            if label.lowercased().hasPrefix("weekly") { return "Weekly" }
            return label
        }
        var remaining: Int? {
            guard disabled != true, let pct = remainingPercent ?? usedPercent.map({ 100 - $0 }) else { return nil }
            return Int(min(100, max(0, pct)).rounded())
        }
        var reset: Date? {
            guard disabled != true, let resetsAt else { return nil }
            let date = (try? Date(resetsAt, strategy: .iso8601)) ??
                (try? Date(resetsAt, strategy: .iso8601.time(includingFractionalSeconds: true)))
            return date.flatMap { $0 > Date.now ? $0 : nil }
        }
    }
}
