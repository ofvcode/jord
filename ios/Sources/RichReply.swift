import SwiftUI

enum MarkdownMetrics {
    static let sideInset: CGFloat = 20
    static let bubbleInset: CGFloat = 14
    static let bodySize: CGFloat = 17

    static func bubbleWidth(in viewport: CGFloat) -> CGFloat {
        max(0, viewport - 2 * sideInset) * 0.85
    }

    static func lineHeight(_ base: CGFloat) -> CGFloat {
        base * 24 / bodySize
    }

    static func headingSize(_ level: Int, base: CGFloat) -> CGFloat {
        let points: [CGFloat] = [22, 20, 18, 17, 17, 17]
        return points[level - 1] * base / bodySize
    }
}

struct RichReply: View, Equatable {
    let source: String
    var isPrompt = false
    var streaming = false
    @AppStorage("jord.markdown.math") private var math = false
    @State private var note: Int?

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.source == rhs.source && lhs.isPrompt == rhs.isPrompt && lhs.streaming == rhs.streaming
    }

    var body: some View {
        let blocks = ChatMarkdown.blocks(source, isPrompt: isPrompt, math: math)
        VStack(alignment: .leading, spacing: 0) {
            ForEach(blocks.indices, id: \.self) { index in
                ReplyBlock(block: blocks[index], previous: index == 0 ? nil : blocks[index - 1],
                           math: math && !isPrompt, streaming: streaming && blocks[index].openFence)
                    .equatable()
            }
        }
        .environment(\.showFootnote, { note = $0 })
        .alert("Footnote \(note ?? 0)", isPresented: Binding(
            get: { note != nil }, set: { if !$0 { note = nil } }
        )) { Button("Done") { note = nil } } message: {
            Text(verbatim: blocks.filter { $0.footnote == note && note != nil }
                .map { String($0.text.characters) }.joined(separator: "\n"))
        }
        .textSelection(.enabled)
    }
}

private struct ReplyBlock: View, Equatable {
    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.block == rhs.block && lhs.previous == rhs.previous &&
            lhs.math == rhs.math && lhs.streaming == rhs.streaming
    }

    let block: ChatMarkdown.Block
    let previous: ChatMarkdown.Block?
    let math: Bool
    let streaming: Bool
    @ScaledMetric(relativeTo: .body) private var base = MarkdownMetrics.bodySize
    @Environment(\.colorScheme) private var scheme
    @Environment(\.displayScale) private var scale

    private var alert: String? {
        guard let quote = block.quotes.last, previous?.quotes.contains(quote) != true else { return nil }
        return quote.alert
    }

    private func accent(_ type: String?) -> Color {
        switch type {
        case "note": return Color(jordHex: "0969DA")
        case "tip": return Color(jordHex: "1A7F37")
        case "important": return Color(jordHex: "8250DF")
        case "warning": return Color(jordHex: "9A6700")
        case "caution": return Color(jordHex: "CF222E")
        default: return .secondary.opacity(0.45)
        }
    }

    private var gap: CGFloat { block.gap(after: previous) }
    private var continuedQuote: Bool {
        guard let first = block.quotes.first else { return false }
        return previous?.quotes.first == first
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let alert {
                let icons = ["note":"info.circle", "tip":"lightbulb", "important":"exclamationmark.circle",
                             "warning":"exclamationmark.triangle", "caution":"exclamationmark.octagon"]
                Label(alert.capitalized, systemImage: icons[alert] ?? "info.circle")
                    .font(.system(size: base, weight: .bold)).foregroundStyle(accent(alert))
                    .frame(minHeight: MarkdownMetrics.lineHeight(base))
                    .accessibilityAddTraits(.isHeader)
            }
            HStack(alignment: .top, spacing: 0) {
                if block.depth > 0 { marker }
                if let id = block.footnote, previous?.footnote != id {
                    Text("[\(id)] ").font(.footnote).foregroundStyle(.secondary)
                        .accessibilityLabel("Footnote \(id)")
                }
                content
            }
            // Leave room for text even in deeply nested input and accessibility sizes.
            .padding(.leading, min(72, CGFloat(max(0, block.depth - 1)) * 24))
        }
        .padding(.leading, CGFloat(min(4, block.quotes.count)) * 14)
        .padding(.top, continuedQuote ? gap : 0)
        .overlay(alignment: .leading) {
            HStack(spacing: 12) {
                ForEach(block.quotes.prefix(4), id: \.id) { quote in
                    Rectangle().fill(accent(quote.alert)).frame(width: 2)
                }
            }.accessibilityHidden(true).allowsHitTesting(false)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(block.quoted && !continuedQuote && alert == nil ? "Blockquote" : "")
        .padding(.top, continuedQuote ? 0 : gap)
    }

    @ViewBuilder private var marker: some View {
        let unit = base / MarkdownMetrics.bodySize
        let label = block.marker ?? ""
        let task = label == "☐" || label == "☑"
        let numberWidth = ("99." as NSString).size(withAttributes: [.font: UIFont.systemFont(ofSize: base, weight: .medium)]).width
        Group {
            if task {
                Image(systemName: label == "☑" ? "checkmark.square.fill" : "square")
                    .resizable().frame(width: 14 * unit, height: 14 * unit)
                    .foregroundStyle(label == "☑" ? Color.accentColor : .primary)
                    .accessibilityLabel(label == "☑" ? "Checked" : "Unchecked")
            } else if label == "•" {
                Circle().frame(width: 6 * unit, height: 6 * unit)
                    .frame(width: 3 * unit).offset(x: 1.5 * unit)
                    .accessibilityLabel(block.depth == 1 ? "Bullet point" : "Nested bullet point")
            } else if !label.isEmpty {
                Text(verbatim: label).font(.system(size: base, weight: .medium))
                    .lineLimit(1).minimumScaleFactor(0.5)
                    .frame(minWidth: numberWidth, maxWidth: max(numberWidth, 65), alignment: .trailing)
                    .fixedSize(horizontal: true, vertical: false)
            } else {
                Color.clear.frame(width: 3 * unit).accessibilityHidden(true)
            }
        }
        .frame(height: MarkdownMetrics.lineHeight(base))
        .padding(.trailing, 12 * unit)
    }

    @ViewBuilder private var content: some View {
        switch block.kind {
        case .rule: Rectangle().fill(.secondary.opacity(0.3)).frame(height: 1).accessibilityHidden(true)
        case .code(let language):
            let text = String(block.text.characters)
            let code = text.hasSuffix("\n") ? String(text.dropLast()) : text
            if language == "math", math, !block.openFence {
                Equation(source: code)
            } else {
                CodeBlockCard(language: language, code: code, streaming: streaming, complete: !block.openFence)
            }
        case .equation: Equation(source: String(block.text.characters))
        case .image(let path): MarkdownImage(path: path, alt: block.text)
        case .table:
            table.contextMenu {
                Button("Copy table", systemImage: "doc.on.doc") {
                    UIPasteboard.general.string = block.rows.map { row in
                        row.map { String($0.characters) }.joined(separator: "\t")
                    }.joined(separator: "\n")
                }
            }
        case .heading(let level):
            InlineMessage(text: block.text, heading: level).accessibilityAddTraits(.isHeader)
        case .paragraph: InlineMessage(text: block.text)
        }
    }

    // Bound the grid by the actual message width, including quotes and prompt bubbles.
    // Keep short columns compact and let longer text wrap at word boundaries.
    private var table: some View {
        let columns = block.rows.first?.indices ?? 0..<0
        let minimums = columns.map(columnMinimum)
        let required = minimums.reduce(0, +) + CGFloat(columns.count) * 12
        // Leave room for descriptions instead of giving a checkmark or number
        // the same share of the screen as a wrapping text column.
        let hasWideColumn = minimums.contains { $0 > base * 4 }
        return ViewThatFits(in: .horizontal) {
            Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                ForEach(block.rows.indices, id: \.self) { row in
                    GridRow(alignment: .top) {
                        ForEach(columns, id: \.self) { column in
                            cell(row, column, minimum: minimums[column],
                                 compact: hasWideColumn && minimums[column] <= base * 4)
                        }
                    }
                    .background(row == 0 ? JordPalette.card(scheme) : .clear)
                }
            }
            .frame(minWidth: required, idealWidth: required, maxWidth: .infinity)
            .fixedSize(horizontal: false, vertical: true)

            stackedRows
        }
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(.secondary.opacity(0.35), lineWidth: 1 / scale))
    }

    private func columnMinimum(_ column: Int) -> CGFloat {
        let limit = base * 5.8
        var width = base * 2
        for (index, row) in block.rows.enumerated() where row.indices.contains(column) {
            let font = UIFont.systemFont(ofSize: base, weight: index == 0 ? .bold : .regular)
            let words = row[column].characters.split(whereSeparator: { $0.isWhitespace })
            // A sentence of short words still needs a flexible column.
            if words.count > 1 { width = max(width, base * 4.25) }
            for word in words {
                let text = String(word.prefix(32)) as NSString
                width = max(width, ceil(text.size(withAttributes: [.font: font]).width))
                if width >= limit { return limit }
            }
        }
        return width
    }

    @ViewBuilder private var stackedRows: some View {
        if let headers = block.rows.first {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(block.rows.indices.dropFirst(block.rows.count > 1 ? 1 : 0), id: \.self) { row in
                    if row > 1 { Divider() }
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(headers.indices, id: \.self) { column in
                            HStack(alignment: .top, spacing: 10) {
                                InlineMessage(text: headers[column], headerCell: true)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                if row > 0 {
                                    InlineMessage(text: block.rows[row][column], alignment: .right)
                                        .frame(maxWidth: .infinity, alignment: .trailing)
                                }
                            }
                            .accessibilityElement(children: .contain)
                        }
                    }
                    .padding(10)
                    .background(row.isMultiple(of: 2) ? JordPalette.card(scheme) : .clear)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func cell(_ row: Int, _ column: Int, minimum: CGFloat, compact: Bool) -> some View {
        let align = block.alignments.indices.contains(column) ? block.alignments[column] : .left
        let alignment: Alignment = align == .right ? .topTrailing : align == .center ? .top : .topLeading
        return InlineMessage(text: block.rows[row][column], headerCell: row == 0,
                             alignment: align == .right ? .right : align == .center ? .center : .left)
            .frame(minWidth: minimum, maxWidth: compact ? minimum : .infinity,
                   minHeight: MarkdownMetrics.lineHeight(base), maxHeight: .infinity, alignment: alignment)
            .padding(.horizontal, 6).padding(.vertical, 7)
            .accessibilityAddTraits(row == 0 ? .isHeader : [])
            .overlay(alignment: .bottom) { Divider() }
            .overlay(alignment: .trailing) {
                Rectangle().fill(.secondary.opacity(0.35)).frame(width: 1 / scale)
            }
    }
}

private struct CodeBlockCard: View {
    let language: String
    let code: String
    let streaming: Bool
    let complete: Bool
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.displayScale) private var scale
    @State private var copied = false
    @State private var wrapped = false
    @State private var showSource = false
    @State private var highlighted: (key: String, tokens: [CodeHighlight.Token])?
    @ScaledMetric(relativeTo: .body) private var base: CGFloat = 16

    var body: some View {
        let headerSize = base * 0.9 * 0.85
        let headerHeight = 12 + 1 / scale + ceil(UIFont.systemFont(ofSize: headerSize).lineHeight)
        let diagram = language == "mermaid" && complete
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 0) {
                FileLabel(name: language, language: true)
                    .font(.system(size: headerSize, weight: .medium))
                Spacer(minLength: 0)
                if diagram {
                    Button { showSource.toggle() } label: {
                        Image(systemName: showSource ? "chart.xyaxis.line" : "chevron.left.forwardslash.chevron.right")
                            .frame(width: 36, height: headerHeight)
                    }.accessibilityLabel(showSource ? "Show diagram" : "Show source")
                }
                if !diagram || showSource {
                    Button { wrapped.toggle() } label: {
                        Image(systemName: "return").foregroundStyle(wrapped ? Color.accentColor : .secondary)
                            .frame(width: 36, height: headerHeight)
                    }.accessibilityLabel(wrapped ? "Disable line wrap" : "Wrap lines")
                }
                Button {
                    UIPasteboard.general.string = code
                    copied = true
                } label: {
                    Image(systemName: copied ? "checkmark" : "doc.on.doc")
                        .foregroundStyle(copied ? Color.green : .secondary).frame(width: 36, height: headerHeight)
                }
                .accessibilityLabel(copied ? "Copied" : "Copy code")
                .sensoryFeedback(.success, trigger: copied) { _, now in now }
                .task(id: copied) {
                    guard copied else { return }
                    try? await Task.sleep(for: .seconds(1.5))
                    if !Task.isCancelled { copied = false }
                }
            }
            .font(.system(size: base * 0.9 * 0.72))
            .buttonStyle(JordPressStyle()).padding(.leading, 12)
            .padding(.top, 3).padding(.bottom, 3)
            .overlay(alignment: .bottom) { Divider() }
            if diagram && !showSource {
                MarkdownDiagram(source: code, showSource: $showSource)
            } else if wrapped {
                codeText
            } else {
                ScrollView(.horizontal) { codeText.fixedSize() }
                    .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            }
        }
        .background(JordPalette.card(colorScheme), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(.secondary.opacity(0.3), lineWidth: 1 / scale))
    }

    private var codeText: some View {
        let key = language + "\n" + code
        return CodeText(code: code, tokens: highlighted?.key == key ? highlighted?.tokens ?? [] : [],
                        base: base, dark: colorScheme == .dark)
            .padding(.horizontal, 12 + 1 / scale).padding(.top, 6).padding(.bottom, 12 + 1 / scale)
            .task(id: key) {
                if streaming {
                    do { try await Task.sleep(for: .milliseconds(80)) } catch { return }
                }
                let tokens = await CodeHighlight.shared.tokens(code, language: language)
                if !Task.isCancelled { highlighted = (key, tokens) }
            }
    }
}
