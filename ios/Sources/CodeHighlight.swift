import JavaScriptCore
import SwiftUI

// Isolate grammar evaluation from scrolling and token delivery. Only trusted
// bundle code is evaluated. JavaScript and NSTextStorage both use UTF-16.
actor CodeHighlight {
    static let shared = CodeHighlight()
    struct Token {
        let range: NSRange
        let scope: String
    }
    private lazy var tokenize: JSValue? = {
        guard let url = Bundle.main.url(forResource: "highlight.min", withExtension: "js", subdirectory: "Markdown"),
              let script = try? String(contentsOf: url, encoding: .utf8), let context = JSContext() else { return nil }
        context.evaluateScript(script)
        return context.evaluateScript("""
        (function(source, lang) {
          if (!hljs.getLanguage(lang)) return [];
          const tree = hljs.highlight(source, {language:lang, ignoreIllegals:true})._emitter.rootNode;
          let offset = 0, tokens = [];
          function visit(node, scope) {
            if (typeof node === 'string') {
              if (scope && node.length) tokens.push([offset, node.length, scope]);
              offset += node.length;
            } else {
              for (const child of node.children) visit(child, node.scope || scope);
            }
          }
          visit(tree, null);
          return tokens;
        })
        """)
    }()

    func tokens(_ code: String, language: String) -> [Token] {
        let aliases = ["tsx":"typescript", "jsx":"javascript", "zsh":"bash", "shell":"bash", "sh":"bash"]
        guard !Task.isCancelled, code.utf8.count <= 32_000,
              !["text", "txt", "code", "plaintext", "mermaid"].contains(language),
              let raw = tokenize?.call(withArguments: [code, aliases[language] ?? language])?.toArray() as? [[Any]]
        else { return [] }
        let length = code.utf16.count
        return raw.compactMap { token in
            guard token.count == 3, let start = token[0] as? Int, let count = token[1] as? Int,
                  let scope = token[2] as? String, start >= 0, count > 0, start + count <= length else { return nil }
            return Token(range: NSRange(location: start, length: count), scope: scope)
        }
    }

    static func color(_ scope: String, dark: Bool) -> UIColor? {
        let hex: String
        switch scope {
        case "comment", "quote": hex = dark ? "8b949e" : "6e7781"
        case "string", "regexp", "code", "link": hex = dark ? "a5d6ff" : "0a3069"
        case "number", "literal", "property", "attr", "attribute", "symbol": hex = dark ? "79c0ff" : "0550ae"
        case "keyword", "meta", "deletion": hex = dark ? "ff7b72" : "cf222e"
        case "title.function", "title", "section": hex = dark ? "d2a8ff" : "8250df"
        case "type", "title.class", "built_in", "class": hex = dark ? "ffa657" : "953800"
        case "name", "tag", "addition": hex = dark ? "7ee787" : "116329"
        default: return nil
        }
        return UIColor(jordHex: hex)
    }
}

struct CodeText: UIViewRepresentable {
    let code: String
    let tokens: [CodeHighlight.Token]
    let base: CGFloat
    let dark: Bool

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView(usingTextLayoutManager: false)
        view.isEditable = false
        view.isScrollEnabled = false
        view.isSelectable = true
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        let font = UIFont.monospacedSystemFont(ofSize: base * 0.9, weight: .regular)
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineBreakMode = .byCharWrapping
        paragraph.minimumLineHeight = base * 23 / 16
        paragraph.maximumLineHeight = paragraph.minimumLineHeight
        let output = NSMutableAttributedString(string: code, attributes: [
            .font: font, .foregroundColor: UIColor.label, .paragraphStyle: paragraph,
            .baselineOffset: max(0, (paragraph.minimumLineHeight - font.lineHeight) / 2)
        ])
        for token in tokens {
            if let color = CodeHighlight.color(token.scope, dark: dark) {
                output.addAttribute(.foregroundColor, value: color, range: token.range)
            }
        }
        if !view.attributedText.isEqual(to: output) { view.attributedText = output }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        let width = max(1, proposal.width ?? ceil(uiView.attributedText.size().width) + 1)
        guard width.isFinite else { return nil }
        let fit = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        return CGSize(width: width, height: max(fit.height, base * 23 / 16))
    }
}
