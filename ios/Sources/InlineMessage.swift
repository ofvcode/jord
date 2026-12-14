import SwiftUI
import UIKit

private struct SiteMetadata: Decodable {
    let ok: Bool
    let dark, light: String?
    let invertDark: Bool
}

private struct SiteBadge {
    let metadata: SiteMetadata
    let image: UIImage
}

// Keep shared, in-flight icon requests separate for each configured Jord bridge.
@MainActor private final class SiteIcons {
    static let shared = SiteIcons()
    private struct Response: Decodable { let sites: [String: SiteMetadata] }
    private var pending: [URL: Task<SiteBadge?, Never>] = [:]
    private var cache: [URL: (Date, SiteBadge?)] = [:]

    func badge(_ host: String, api: JordAPI) async -> SiteBadge? {
        let url = api.endpoint("site-icon/\(host).png")
        if let (expiry, value) = cache[url], expiry > Date() { return value }
        if let task = pending[url] { return await task.value }
        let task = Task<SiteBadge?, Never> {
            guard let response: Response = try? await api.request("site-meta", query: [.init(name: "hosts", value: host)]),
                  let meta = response.sites[host], meta.ok,
                  let (data, _) = try? await URLSession.shared.data(from: url),
                  let image = UIImage(data: data) else { return nil }
            return SiteBadge(metadata: meta, image: image)
        }
        pending[url] = task
        let value = await task.value
        pending[url] = nil
        if cache.count >= 200 { cache.removeAll(keepingCapacity: true) }
        cache[url] = (Date().addingTimeInterval(value == nil ? 120 : 86400), value)
        return value
    }
}

struct FileMark {
    let kind: String
    init(_ path: String, language: Bool = false) {
        let catalog = FileCatalog.shared
        let key = path.lowercased()
        if language, catalog.colors[key] != nil { kind = key }
        else { kind = catalog.kind(language ? "code." + key : path) ?? "default" }
    }

    func tint(_ dark: Bool) -> UIColor {
        let extra = ["pdf":"#d52c36", "java":"#d47628", "document":"#1a85d4", "app":"#693acf"]
        let hex = FileCatalog.shared.colors[kind] ?? extra[kind] ?? "#84848a"
        guard let base = UIColor(jordHex: hex) else { return .secondaryLabel }
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        base.getRed(&r, green: &g, blue: &b, alpha: &a)
        let y = 0.213*r + 0.715*g + 0.072*b
        let mix = dark ? max(0, (0.69 - y) / max(1 - y, 0.01)) : max(0, 1 - 0.38 / max(y, 0.01))
        func component(_ x: CGFloat) -> CGFloat { x * (1 - mix) + (dark ? mix : 0) }
        return UIColor(red: component(r), green: component(g), blue: component(b), alpha: 1)
    }

    var image: UIImage? {
        if let path = Bundle.main.path(forResource: "pierre_" + kind, ofType: "png", inDirectory: "FileIcons") {
            return UIImage(named: "FileIcons/" + (path as NSString).lastPathComponent) ?? UIImage(contentsOfFile: path)
        }
        let symbols = ["pdf":"doc.richtext", "document":"doc.text", "java":"cup.and.saucer.fill", "app":"app.fill"]
        return UIImage(systemName: symbols[kind] ?? "doc")
    }
}

struct FileLabel: View {
    let name: String
    var language = false
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let mark = FileMark(name, language: language)
        HStack(spacing: 5) {
            if let icon = mark.image {
                Image(uiImage: icon).renderingMode(.template).resizable().scaledToFit()
                    .frame(width: 15, height: 15).accessibilityHidden(true)
            }
            Text(verbatim: name).lineLimit(1).truncationMode(.middle)
        }
        .foregroundStyle(Color(uiColor: mark.tint(scheme == .dark)))
    }
}

extension EnvironmentValues {
    @Entry var showFootnote: (Int) -> Void = { _ in }
}

struct InlineMessage: View {
    let text: AttributedString
    var heading: Int?
    var headerCell = false
    var alignment: NSTextAlignment = .natural
    @Environment(Workspace.self) private var hub
    @Environment(\.colorScheme) private var scheme
    @Environment(\.legibilityWeight) private var legibility
    @Environment(\.showFootnote) private var showFootnote
    @ScaledMetric(relativeTo: .body) private var base = MarkdownMetrics.bodySize
    @State private var badges: [String: SiteBadge] = [:]
    @State private var selectedPath: String?

    var body: some View {
        let value = MessageLinks.decorate(text)
        let hosts = Set(value.runs.compactMap(\.link).compactMap(MessageLinks.publicHost)).sorted()
        let size = heading.map { MarkdownMetrics.headingSize($0, base: base) } ?? base
        LinkedText(value: value, size: size, codeSize: base * 14.4 / MarkdownMetrics.bodySize,
                   lineHeight: heading == nil ? MarkdownMetrics.lineHeight(base) : size * 1.35,
                   bold: heading != nil || headerCell, heavier: legibility == .bold,
                   dark: scheme == .dark, alignment: alignment, badges: badges,
                   showFootnote: showFootnote) { selectedPath = $0 }
            .task(id: hosts) {
                let api = hub.api
                for host in hosts {
                    guard !Task.isCancelled else { return }
                    let badge = await SiteIcons.shared.badge(host, api: api)
                    if !Task.isCancelled { badges[host] = badge }
                }
            }
            .confirmationDialog(selectedPath ?? "", isPresented: Binding(
                get: { selectedPath != nil }, set: { if !$0 { selectedPath = nil } }
            ), titleVisibility: .visible, presenting: selectedPath) { path in
                Button("Copy path") { UIPasteboard.general.string = path }
                ShareLink(item: path)
            }
    }
}

// UITextView keeps a logo and its label on the same tappable, selectable text run.
// An empty linkTextAttributes dictionary lets each link use its own foreground color.
private struct LinkedText: UIViewRepresentable {
    let value: AttributedString
    let size: CGFloat
    let codeSize: CGFloat
    let lineHeight: CGFloat
    let bold, heavier, dark: Bool
    let alignment: NSTextAlignment
    let badges: [String: SiteBadge]
    let showFootnote: (Int) -> Void
    let selectPath: (String) -> Void

    final class Coordinator: NSObject, UITextViewDelegate {
        var note: (Int) -> Void = { _ in }
        var select: (String) -> Void
        init(_ select: @escaping (String) -> Void) { self.select = select }

        func textView(_ textView: UITextView, primaryActionFor textItem: UITextItem,
                      defaultAction: UIAction) -> UIAction? {
            if case .link(let url) = textItem.content, let path = MessageLinks.filePath(url) {
                return UIAction { [weak self] _ in self?.select(path) }
            }
            if case .link(let url) = textItem.content, url.scheme == "jord-note",
               let id = Int(url.lastPathComponent) {
                return UIAction { [weak self] _ in self?.note(id) }
            }
            return defaultAction
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(selectPath) }

    func makeUIView(context: Context) -> UITextView {
        // Match the native renderer's paragraph metrics across wrapped lines.
        // TextKit 2 shortened the last line of multiline paragraphs in the phone fixture.
        let view = UITextView(usingTextLayoutManager: false)
        view.delegate = context.coordinator
        view.isScrollEnabled = false
        view.isEditable = false
        view.isSelectable = true
        view.backgroundColor = .clear
        view.linkTextAttributes = [:]
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return view
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        let width = proposal.width ?? 300
        guard width > 0, width.isFinite else { return .zero }
        let natural = ceil(uiView.attributedText.size().width)
        let available = max(1, min(width, natural))
        let fit = uiView.sizeThatFits(CGSize(width: available, height: .greatestFiniteMagnitude))
        return CGSize(width: available, height: max(lineHeight, fit.height))
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.select = selectPath
        context.coordinator.note = showFootnote
        let output = NSMutableAttributedString()
        let paragraph = NSMutableParagraphStyle()
        paragraph.minimumLineHeight = lineHeight
        paragraph.alignment = alignment
        let baseline = max(0, (lineHeight - UIFont.systemFont(ofSize: size).lineHeight) / 2)
        var lastURL: URL?
        for run in value.runs {
            let style = run.inlinePresentationIntent ?? []
            let strong = style.contains(.stronglyEmphasized)
            let weight: UIFont.Weight = bold || strong ? .bold : heavier ? .medium : .regular
            var font = style.contains(.code) ? UIFont.monospacedSystemFont(ofSize: codeSize, weight: weight)
                                            : UIFont.systemFont(ofSize: size, weight: weight)
            if style.contains(.emphasized), let italic = font.fontDescriptor.withSymbolicTraits(font.fontDescriptor.symbolicTraits.union(.traitItalic)) {
                font = UIFont(descriptor: italic, size: font.pointSize)
            }
            var attributes: [NSAttributedString.Key: Any] = [
                .font: font, .baselineOffset: baseline, .paragraphStyle: paragraph,
                .foregroundColor: UIColor.label.withAlphaComponent(style.contains(.code) ? 0.78 : bold || strong ? 1 : 0.91)
            ]
            if style.contains(.strikethrough) { attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
            var label = String(value[run.range].characters)
            if let id = run[ChatMarkdown.Reference.self] {
                attributes[.link] = URL(string: "jord-note://show/\(id)")
                attributes[.foregroundColor] = UIColor.systemBlue
                attributes[.font] = UIFont.systemFont(ofSize: size * 0.75)
                attributes[.baselineOffset] = baseline + size * 0.3
            } else if let display = run[ChatMarkdown.Formula.self],
                      let formula = MarkdownMath.image(label, size: size, dark: dark, display: display),
                      formula.image.size.width <= 12 * size {
                let attachment = NSTextAttachment()
                attachment.image = formula.image
                attachment.accessibilityLabel = "Math: " + label
                attachment.bounds = CGRect(x: 0, y: -formula.descent, width: formula.image.size.width,
                                           height: formula.image.size.height)
                attributes[.attachment] = attachment
                label = "\u{fffc}"
            } else if let url = run.link {
                let (icon, color) = badge(for: url)
                attributes[.link] = url
                attributes[.foregroundColor] = color
                if url != lastURL, let icon {
                    let attachment = NSTextAttachment()
                    let side = size * 0.94
                    attachment.image = icon
                    attachment.bounds = CGRect(x: 0, y: (font.capHeight - side) / 2, width: side, height: side)
                    let glyph = NSMutableAttributedString(attachment: attachment)
                    glyph.addAttributes(attributes, range: NSRange(location: 0, length: glyph.length))
                    output.append(glyph)
                    output.append(NSAttributedString(string: "\u{00a0}", attributes: attributes))
                }
                if let path = MessageLinks.filePath(url), label == path {
                    label = (path as NSString).lastPathComponent
                }
            }
            output.append(NSAttributedString(string: label, attributes: attributes))
            lastURL = run.link
        }
        if !view.attributedText.isEqual(to: output) { view.attributedText = output }
    }

    private func badge(for url: URL) -> (UIImage?, UIColor) {
        if let path = MessageLinks.filePath(url) {
            let file = FileMark(path)
            let tint = file.tint(dark)
            return (file.image?.withTintColor(tint, renderingMode: .alwaysOriginal), tint)
        }
        if let host = MessageLinks.publicHost(url), let badge = badges[host] {
            let hex = dark ? badge.metadata.dark : badge.metadata.light
            let icon = dark && badge.metadata.invertDark ? badge.image.withTintColor(.white, renderingMode: .alwaysOriginal) : badge.image
            return (icon, hex.flatMap { UIColor(jordHex: $0) } ?? .label)
        }
        return (UIImage(systemName: "link")?.withTintColor(.systemBlue, renderingMode: .alwaysOriginal), .systemBlue)
    }
}
