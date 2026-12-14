import SwiftUI
import SwiftMath
import WebKit

// Only render remote Markdown images. Local paths keep Jord's file actions.
// Attachments and generated images continue through MessageRow's media viewer.
struct MarkdownImage: View {
    let path: String
    let alt: AttributedString
    @State private var expanded = false

    var body: some View {
        if let url = URL(string: path), ["https", "http"].contains(url.scheme?.lowercased()) {
            AsyncImage(url: url) { phase in
                if let image = phase.image {
                    Button { expanded = true } label: {
                        image.resizable().scaledToFit().frame(maxHeight: 260)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(alt.characters.isEmpty ? "View image" : String(alt.characters))
                    .sheet(isPresented: $expanded) {
                        NavigationStack {
                            ScrollView([.horizontal, .vertical]) { image }
                                .toolbar {
                                    ShareLink(item: url)
                                    Button("Done") { expanded = false }
                                }
                        }
                    }
                } else if phase.error != nil {
                    InlineMessage(text: alt)
                } else { ProgressView().frame(height: 70) }
            }
        } else {
            InlineMessage(text: alt)
        }
    }
}

@MainActor
enum MarkdownMath {
    final class Result {
        let image: UIImage
        let descent: CGFloat
        init(_ image: UIImage, _ descent: CGFloat) {
            self.image = image
            self.descent = descent
        }
    }
    private static let cache = NSCache<NSString, Result>()

    static func image(_ source: String, size: CGFloat, dark: Bool, display: Bool) -> Result? {
        let text = source.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.utf8.count <= 1024 else { return nil }
        let key = "\(size)/\(dark)/\(display)/\(text)" as NSString
        if let cached = cache.object(forKey: key) { return cached }
        let label = MTMathUILabel(frame: .zero)
        label.displayErrorInline = false
        label.fontSize = size
        label.textColor = dark ? .white : .black
        label.labelMode = display ? .display : .text
        label.latex = text
        guard label.error == nil else { return nil }
        // Check geometry before allocating the bitmap, including empty groups
        // and valid but extremely wide expressions from a partial response.
        let fit = label.intrinsicContentSize
        let bounds = CGSize(width: ceil(fit.width), height: ceil(fit.height))
        guard bounds.width > 0, bounds.height > 0, bounds.width <= 3072, bounds.height <= 1024,
              bounds.width * bounds.height <= 256_000 else { return nil }
        label.bounds = CGRect(origin: .zero, size: bounds)
        label.layoutIfNeeded()
        guard let layout = label.displayList else { return nil }
        let image = UIGraphicsImageRenderer(size: bounds).image { renderer in
            // SwiftMath draws with an upward y axis, UIKit images with a downward one.
            let context = renderer.cgContext
            context.translateBy(x: 0, y: bounds.height)
            context.scaleBy(x: 1, y: -1)
            layout.draw(context)
        }
        let result = Result(image, layout.descent)
        cache.totalCostLimit = 8 * 1024 * 1024
        cache.setObject(result, forKey: key, cost: (image.cgImage?.bytesPerRow ?? 0) * (image.cgImage?.height ?? 0))
        return result
    }
}

struct Equation: View {
    let source: String
    @Environment(\.colorScheme) private var scheme
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 16

    var body: some View {
        if let formula = MarkdownMath.image(source, size: size, dark: scheme == .dark, display: true) {
            ViewThatFits(in: .horizontal) {
                Image(uiImage: formula.image).fixedSize()
                ScrollView(.horizontal) { Image(uiImage: formula.image) }
            }
            .padding(8).frame(maxWidth: .infinity)
            .accessibilityLabel("Math: " + source)
        } else {
            Text(verbatim: source).font(.body.monospaced())
        }
    }
}

// Rasterize a Pele SVG in a detached, nonpersistent WebKit context. The message
// is always data, never script or markup in the document. No bridge or network.
struct MarkdownDiagram: View {
    let source: String
    @Binding var showSource: Bool
    @Environment(\.colorScheme) private var scheme
    @State private var rendered: UIImage?
    @State private var expanded = false
    private static let cache = NSCache<NSString, UIImage>()

    var body: some View {
        let key = "\(scheme == .dark):" + source
        Group {
            if let image = rendered {
                Button { expanded = true } label: {
                    Image(uiImage: image).resizable().scaledToFit().padding(12)
                }
                .accessibilityLabel("Expand diagram")
                .accessibilityHint(source)
                .sheet(isPresented: $expanded) {
                    NavigationStack {
                        ScrollView([.horizontal, .vertical]) { Image(uiImage: image) }
                            .toolbar { Button("Done") { expanded = false } }
                    }
                }
            } else {
                ProgressView().frame(maxWidth: .infinity, minHeight: 72)
            }
        }
        .task(id: key) {
            if let cached = Self.cache.object(forKey: key as NSString) { rendered = cached; return }
            rendered = nil
            let image = try? await Self.render(source, dark: scheme == .dark)
            guard !Task.isCancelled else { return }
            guard let image else { showSource = true; return }
            Self.cache.totalCostLimit = 24 * 1024 * 1024
            Self.cache.setObject(image, forKey: key as NSString,
                                 cost: (image.cgImage?.bytesPerRow ?? 0) * (image.cgImage?.height ?? 0))
            rendered = image
        }
    }

    static func render(_ source: String, dark: Bool) async throws -> UIImage? {
        guard source.utf8.count <= 32_000,
              let url = Bundle.main.url(forResource: "pele.global", withExtension: "js", subdirectory: "Markdown")
        else { return nil }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: config)
        let script = try String(contentsOf: url, encoding: .utf8)
        let result = try await view.callAsyncJavaScript(script + """

        const {svg, width, height} = pele.render(source, {
          links: false, images: false, autoDirection: false, fontFamily: "Helvetica"
        });
        if (!(width > 0 && height > 0)) return null;
        const palette = dark ? "--pele-bg:#111;--pele-fg:#fafafa;--pele-line:#aaa;--pele-muted:#aaa;--pele-surface:#262626;--pele-border:#555;" : "";
        const image = new Image();
        image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg.replace('style="', 'style="' + palette));
        await image.decode();
        const canvas = document.createElement("canvas");
        const ratio = Math.min(3, 2048 / Math.max(width, height));
        canvas.width = Math.ceil(width * ratio);
        canvas.height = Math.ceil(height * ratio);
        canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL().split(",")[1];
        """, arguments: ["source": source, "dark": dark], in: nil, contentWorld: .defaultClient)
        guard let encoded = result as? String, let data = Data(base64Encoded: encoded) else { return nil }
        return UIImage(data: data, scale: 2)
    }
}
