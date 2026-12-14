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
        case "antigravity-acp": return "Antigravity 1"
        case "antigravity-acp-2": return "Antigravity 2"
        case "antigravity-acp-3": return "Antigravity 3"
        case "anthropic": return "Anthropic"
        case "openai-codex": return "OpenAI / Codex"
        case "xai-oauth": return "xAI Grok"
        case "custom:nanogpt": return "NanoGPT"
        default: return key.replacingOccurrences(of: "custom:", with: "").capitalized
        }
    }

    var name: String { Self.title(id) }

    static func groups(_ options: [ModelCatalog.Option], current: String?, query: String) -> [Self] {
        let active = current.map(key)
        let search = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let slug = search.split(whereSeparator: { $0.isWhitespace }).joined(separator: "-")
        let order = ["antigravity-acp", "antigravity-acp-2", "antigravity-acp-3", "anthropic",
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

