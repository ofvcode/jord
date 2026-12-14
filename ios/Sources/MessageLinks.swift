import Foundation

// Port of T3 Code's markdownFileIcon.ts. Catalog and icon attribution in FileIcons/NOTICES.txt.
struct FileCatalog: Decodable {
    let names, extensions, colors: [String: String]

    static let shared: Self = {
        guard let url = Bundle.main.url(forResource: "catalog", withExtension: "json", subdirectory: "FileIcons"),
              let data = try? Data(contentsOf: url), let catalog = try? JSONDecoder().decode(Self.self, from: data)
        else { return Self(names: [:], extensions: [:], colors: [:]) }
        return catalog
    }()

    func kind(_ path: String) -> String? {
        let name = (path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? path)
            .lowercased().replacingOccurrences(of: #"(?:#l|:)\d+(?::\d+|-l?\d+)?$"#, with: "", options: .regularExpression)
        if let exact = names[name] { return exact }
        if name.hasPrefix("tsconfig."), name.hasSuffix(".json") { return "typescript" }
        let parts = name.components(separatedBy: ".")
        for index in parts.indices.dropFirst() {
            if let kind = extensions[parts[index...].joined(separator: ".")] { return kind }
        }
        switch parts.last {
        case "pdf": return "pdf"
        case "doc", "docx": return "document"
        case "xlsx", "xls": return "table"
        case "java": return "java"
        case "ipa", "apk": return "app"
        default: return nil
        }
    }
}

enum MessageLinks {
    static func publicHost(_ url: URL) -> String? {
        guard ["http", "https"].contains(url.scheme?.lowercased()),
              var host = url.host?.lowercased() else { return nil }
        if host.hasPrefix("www.") { host.removeFirst(4) }
        if host.last == "." { host.removeLast() }
        guard host.count <= 120,
              host.range(of: #"^(?:[a-z0-9][a-z0-9-]*\.)+[a-z][a-z0-9-]*$"#, options: .regularExpression) != nil,
              ![".local", ".internal", ".localhost", ".ts.net", ".lan", ".home.arpa"].contains(where: host.hasSuffix)
        else { return nil }
        return host
    }

    private static let filename = try! NSRegularExpression(
        pattern: #"(?<![\w@./-])(?:[~.]?\.?/)?(?:[\w@.-]+/)*[\w-]*\.[\w.-]*[\w-](?::\d+(?::\d+)?|#L\d+)?(?![\w/-])"#
    )

    static func fileURL(_ path: String) -> URL {
        URL(string: "jord-file://copy")!.appending(queryItems: [URLQueryItem(name: "path", value: path)])
    }

    static func filePath(_ url: URL) -> String? {
        guard url.scheme == "jord-file" else { return nil }
        return URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "path" }?.value
    }

    // Preserve Markdown's link ranges. Only inspect unlinked runs for filenames and inline paths.
    static func decorate(_ source: AttributedString, catalog: FileCatalog = .shared) -> AttributedString {
        var output = source
        for run in source.runs {
            if run[ChatMarkdown.Formula.self] != nil || run[ChatMarkdown.Reference.self] != nil { continue }
            if let url = run.link {
                if url.scheme == nil && url.host != nil {
                    output[run.range].link = URL(string: "https:" + url.absoluteString)
                } else if url.isFileURL || (url.scheme == nil && !url.path.isEmpty) {
                    let path = url.isFileURL ? url.path : (url.absoluteString.removingPercentEncoding ?? url.absoluteString)
                    output[run.range].link = fileURL(path)
                } else if !["https", "http", "mailto", "tel"].contains(url.scheme?.lowercased()) {
                    output[run.range].link = nil
                }
                continue
            }
            let segment = source[run.range]
            let text = String(segment.characters)
            if run.inlinePresentationIntent?.contains(.code) == true {
                if text.count < 512, !text.contains("\n"),
                   (catalog.kind(text) != nil || text.hasPrefix("/") || text.hasPrefix("~/") || text.hasPrefix("./")),
                   !text.contains("://") {
                    output[run.range].link = fileURL(text)
                }
                continue
            }
            guard text.contains(".") else { continue }
            for match in filename.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
                guard let range = Range(match.range, in: text) else { continue }
                let path = String(text[range])
                guard catalog.kind(path) != nil else { continue }
                let start = segment.characters.index(segment.startIndex, offsetBy: text.distance(from: text.startIndex, to: range.lowerBound))
                let end = segment.characters.index(start, offsetBy: path.count)
                output[start..<end].link = fileURL(path)
            }
        }
        return output
    }
}
