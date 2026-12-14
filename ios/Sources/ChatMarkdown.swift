import Foundation

// Keep Markdown spans in native attributed strings so site and file decoration,
// selection and Dynamic Type use the same text ranges as the parser.
enum ChatMarkdown {
    enum Formula: AttributedStringKey {
        typealias Value = Bool // display vs inline
        static let name = "jord.formula"
    }
    enum Reference: AttributedStringKey {
        typealias Value = Int
        static let name = "jord.reference"
    }
    enum Alignment { case left, center, right }
    struct Quote: Equatable {
        let id: Int
        let alert: String?
    }
    struct Block: Equatable {
        enum Kind: Equatable {
            case paragraph, heading(Int), rule, code(String), table, equation, image(String)
        }
        var kind: Kind = .paragraph
        var text = AttributedString()
        var rows: [[AttributedString]] = []
        var alignments: [Alignment] = []
        var openFence = false
        var depth = 0
        var marker: String?
        var listID: Int?
        var quotes: [Quote] = []
        var quoted: Bool { !quotes.isEmpty }
        var footnote: Int?

        var marginTop: CGFloat {
            switch kind {
            case .heading, .rule: return 8
            case .code, .table, .equation: return 4
            default: return 0
            }
        }

        func gap(after previous: Block?) -> CGFloat {
            guard let previous else { return marginTop }
            if let listID, previous.listID == listID { return 0 }
            // Keep a heading close to the text it introduces and quotes together.
            if case .heading = previous.kind { return 8 }
            if let first = quotes.first, previous.quotes.first == first { return 8 }
            if case .heading = kind { return 20 }
            if case .paragraph = kind, case .paragraph = previous.kind,
               listID == nil, previous.listID == nil { return 16 }
            return 12
        }
    }

    static func blocks(_ source: String, isPrompt: Bool = false, math: Bool = false) -> [Block] {
        let reader = Reader()
        var parser = ENRMRKD_PARSER()
        parser.flags = JordMarkdownFlags
        if isPrompt { parser.flags |= UInt32(ENRMRKD_FLAG_HARD_SOFT_BREAKS) }
        if math && !isPrompt { parser.flags |= UInt32(ENRMRKD_FLAG_LATEXMATHSPANS) }
        parser.enter_block = { type, info, user in Reader.get(user).begin(type, info); return 0 }
        parser.leave_block = { type, _, user in Reader.get(user).end(type); return 0 }
        parser.enter_span = { type, info, user in Reader.get(user).push(type, info); return 0 }
        parser.leave_span = { _, _, user in Reader.get(user).pop(); return 0 }
        parser.text = { type, bytes, count, user in
            Reader.get(user).append(type, ChatMarkdown.decode(bytes, count))
            return 0
        }
        let count = source.utf8.count
        guard count <= UInt32.max, source.withCString({
            enrmrkd_parse($0, UInt32(count), &parser, Unmanaged.passUnretained(reader).toOpaque())
        }) == 0, !reader.blocks.isEmpty else { return [Block(text: AttributedString(source))] }
        return reader.blocks
    }

    private static func decode(_ bytes: UnsafePointer<CChar>?, _ count: UInt32) -> String {
        guard let bytes else { return "" }
        return String(decoding: UnsafeRawBufferPointer(start: bytes, count: Int(count)), as: UTF8.self)
    }

    private static func attribute(_ value: ENRMRKD_ATTRIBUTE) -> String {
        guard let offsets = value.substr_offsets, let types = value.substr_types,
              let bytes = value.text else { return decode(value.text, value.size) }
        var output = "", i = 0
        while offsets[i] < value.size {
            let part = decode(bytes.advanced(by: Int(offsets[i])), offsets[i+1] - offsets[i])
            output += types[i] == ENRMRKD_TEXT_ENTITY ? entity(part) : part
            i += 1
        }
        return output
    }

    private static func entity(_ text: String) -> String {
        if text.hasPrefix("&#") {
            let hex = text.lowercased().hasPrefix("&#x")
            if let value = UInt32(text.dropFirst(hex ? 3 : 2).dropLast(), radix: hex ? 16 : 10),
               let scalar = Unicode.Scalar(value), value != 0 { return String(scalar) }
            return "�"
        }
        guard let value = enrmrkd_entity_lookup(text, text.utf8.count)?.pointee else { return text }
        return [value.codepoints.0, value.codepoints.1].filter { $0 != 0 }
            .compactMap(Unicode.Scalar.init).map(String.init).joined()
    }

    // MD4C callbacks are synchronous. Copy all strings before returning to C.
    private final class Reader {
        struct List {
            let id: Int
            var next: Int?
            var marker: String?
        }
        var lists: [List] = []
        var quotes: [Quote] = []
        var blocks: [Block] = []
        var current = Block()
        var spans = [AttributeContainer()]
        var row: [AttributedString]?
        var footnote: Int?
        var serial = 0
        var image: String?
        var imageOnly = false
        var htmlLink: URL?

        static func get(_ pointer: UnsafeMutableRawPointer?) -> Reader {
            Unmanaged<Reader>.fromOpaque(pointer!).takeUnretainedValue()
        }

        func flush() {
            guard !current.text.characters.isEmpty || current.kind != .paragraph || imageOnly else { return }
            if current.kind == .paragraph {
                if imageOnly, let image { current.kind = .image(image) }
                else if current.text.runs.count == 1, current.text[Formula.self] == true { current.kind = .equation }
            }
            current.quotes = quotes
            current.footnote = footnote
            current.depth = lists.count
            current.listID = lists.first?.id
            if !lists.isEmpty {
                current.marker = lists.last?.marker
                lists[lists.count - 1].marker = nil
            }
            blocks.append(current)
            current = Block()
            imageOnly = false
            htmlLink = nil
        }

        func begin(_ type: ENRMRKD_BLOCKTYPE, _ info: UnsafeMutableRawPointer?) {
            switch type {
            case ENRMRKD_BLOCK_TR: row = []; return
            case ENRMRKD_BLOCK_TH, ENRMRKD_BLOCK_TD:
                if current.rows.isEmpty {
                    let align = info!.load(as: ENRMRKD_BLOCK_TD_DETAIL.self).align
                    current.alignments.append(align == ENRMRKD_ALIGN_RIGHT ? .right :
                                              align == ENRMRKD_ALIGN_CENTER ? .center : .left)
                }
                return
            case ENRMRKD_BLOCK_THEAD, ENRMRKD_BLOCK_TBODY: return
            default: flush()
            }
            serial += 1
            switch type {
            case ENRMRKD_BLOCK_H: current.kind = .heading(Int(info!.load(as: ENRMRKD_BLOCK_H_DETAIL.self).level))
            case ENRMRKD_BLOCK_HR: current.kind = .rule
            case ENRMRKD_BLOCK_TABLE: current.kind = .table
            case ENRMRKD_BLOCK_CODE:
                let detail = info!.load(as: ENRMRKD_BLOCK_CODE_DETAIL.self)
                current.openFence = detail.fence_char != 0 && detail.fence_closed == 0
                let lang = attribute(detail.lang)
                current.kind = .code(lang.isEmpty ? "code" : lang.lowercased())
            case ENRMRKD_BLOCK_QUOTE: quotes.append(Quote(id: serial, alert: nil))
            case ENRMRKD_BLOCK_ADMONITION:
                quotes.append(Quote(id: serial, alert: attribute(info!.load(as: ENRMRKD_BLOCK_ADMONITION_DETAIL.self).type)))
            case ENRMRKD_BLOCK_OL:
                lists.append(List(id: serial, next: Int(info!.load(as: ENRMRKD_BLOCK_OL_DETAIL.self).start)))
            case ENRMRKD_BLOCK_UL: lists.append(List(id: serial))
            case ENRMRKD_BLOCK_LI:
                let detail = info!.load(as: ENRMRKD_BLOCK_LI_DETAIL.self)
                let index = lists.count - 1
                let number = lists[index].next
                lists[index].next = number.map { $0 + 1 }
                lists[index].marker = detail.is_task != 0 ? (detail.task_mark == 32 ? "☐" : "☑")
                    : (number.map { "\($0)." } ?? "•")
            case ENRMRKD_BLOCK_FOOTNOTE_DEF_SECTION:
                current.kind = .rule
                flush()
            case ENRMRKD_BLOCK_FOOTNOTE_DEF:
                footnote = Int(info!.load(as: ENRMRKD_BLOCK_FOOTNOTE_DEF_DETAIL.self).id)
            default: break
            }
        }

        func end(_ type: ENRMRKD_BLOCKTYPE) {
            switch type {
            case ENRMRKD_BLOCK_TH, ENRMRKD_BLOCK_TD:
                htmlLink = nil
                row?.append(current.text)
                current.text = AttributedString()
                imageOnly = false
                return
            case ENRMRKD_BLOCK_TR:
                if let row { current.rows.append(row) }
                row = nil
                return
            case ENRMRKD_BLOCK_THEAD, ENRMRKD_BLOCK_TBODY: return
            default: flush()
            }
            switch type {
            case ENRMRKD_BLOCK_OL, ENRMRKD_BLOCK_UL: lists.removeLast()
            case ENRMRKD_BLOCK_QUOTE, ENRMRKD_BLOCK_ADMONITION: quotes.removeLast()
            case ENRMRKD_BLOCK_FOOTNOTE_DEF: footnote = nil
            default: break
            }
        }

        func push(_ type: ENRMRKD_SPANTYPE, _ info: UnsafeMutableRawPointer?) {
            var attributes = spans.last!
            var intent = attributes.inlinePresentationIntent ?? []
            switch type {
            case ENRMRKD_SPAN_STRONG: intent.insert(.stronglyEmphasized)
            case ENRMRKD_SPAN_EM: intent.insert(.emphasized)
            case ENRMRKD_SPAN_DEL: intent.insert(.strikethrough)
            case ENRMRKD_SPAN_CODE: intent.insert(.code)
            case ENRMRKD_SPAN_A: attributes.link = URL(string: attribute(info!.load(as: ENRMRKD_SPAN_A_DETAIL.self).href))
            case ENRMRKD_SPAN_IMG:
                image = attribute(info!.load(as: ENRMRKD_SPAN_IMG_DETAIL.self).src)
                imageOnly = current.text.characters.isEmpty && row == nil && attributes.link == nil
                if attributes.link == nil { attributes.link = image.flatMap { URL(string: $0) } }
            case ENRMRKD_SPAN_LATEXMATH, ENRMRKD_SPAN_LATEXMATH_DISPLAY:
                attributes[Formula.self] = type == ENRMRKD_SPAN_LATEXMATH_DISPLAY
            case ENRMRKD_SPAN_FOOTNOTE_REF:
                let id = Int(info!.load(as: ENRMRKD_SPAN_FOOTNOTE_REF_DETAIL.self).id)
                attributes[Reference.self] = id
                current.text.append(AttributedString("[\(id)]", attributes: attributes))
            default: break
            }
            if !intent.isEmpty { attributes.inlinePresentationIntent = intent }
            spans.append(attributes)
        }

        func pop() { spans.removeLast() }

        // MD4C recognizes these only outside inline and fenced code. Never
        // interpret HTML as a document or evaluate user-provided markup.
        private func html(_ tag: String) {
            let name = tag.dropFirst().prefix { !$0.isWhitespace && $0 != ">" }.lowercased()
            switch name {
            case "br", "br/": current.text.append(AttributedString("\n"))
            case "p", "div", "/div", "/p", "details", "/details":
                if row != nil { current.text.append(AttributedString("\n")) } else { flush() }
            case "a", "img":
                let pattern = #"(?i)\s(href|src|alt)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#
                guard let regex = try? NSRegularExpression(pattern: pattern) else { return }
                var attributes: [String:String] = [:]
                for match in regex.matches(in: tag, range: NSRange(tag.startIndex..., in: tag)) {
                    let field = (tag as NSString).substring(with: match.range(at: 1)).lowercased()
                    if let range = (2...4).compactMap({ Range(match.range(at: $0), in: tag) }).first {
                        attributes[field] = tag[range].replacingOccurrences(of: "&amp;", with: "&")
                    }
                }
                if name == "a" {
                    htmlLink = attributes["href"].flatMap { URL(string: $0) }
                } else if let src = attributes["src"] {
                    image = src
                    imageOnly = current.text.characters.isEmpty && row == nil && htmlLink == nil
                    var alt = AttributedString(attributes["alt"] ?? "Image")
                    alt.link = htmlLink ?? URL(string: src)
                    current.text.append(alt)
                }
            case "/a": htmlLink = nil
            default: break
            }
        }

        func append(_ type: ENRMRKD_TEXTTYPE, _ raw: String) {
            if imageOnly && spans.count == 1 { imageOnly = false }
            let text: String
            switch type {
            case ENRMRKD_TEXT_HTML: html(raw); return
            case ENRMRKD_TEXT_SOFTBR: text = " "
            case ENRMRKD_TEXT_BR: text = "\n"
            case ENRMRKD_TEXT_ENTITY: text = entity(raw)
            case ENRMRKD_TEXT_NULLCHAR: text = "�"
            default: text = raw
            }
            var attributes = spans.last!
            if attributes.link == nil { attributes.link = htmlLink }
            current.text.append(AttributedString(text, attributes: attributes))
        }
    }

    static func preview(_ source: String) -> String {
        let short = String(source.prefix(240))
        let lines = blocks(short).compactMap { block -> String? in
            switch block.kind {
            case .rule: return nil
            case .table:
                return block.rows.flatMap { $0 }.map { String($0.characters) }.joined(separator: " ")
            default: return String(block.text.characters)
            }
        }
        return lines.joined(separator: " ").split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }
}
