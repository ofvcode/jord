import SwiftUI

// This is part of the live timeline row. A frame change doesn't change the
// row height, so watching the page won't pull a reader back down the chat.
struct LiveBrowserPreview: View {
    let window: Windows.Window
    let watching: Bool
    let open: () -> Void
    @Environment(\.colorScheme) private var scheme
    @State private var visible = true

    var body: some View {
        if #available(iOS 18.0, *) {
            card.onScrollVisibilityChange(threshold: 0.01) { visible = $0 }
        } else {
            card
        }
    }

    private var card: some View {
        Button(action: open) {
            VStack(spacing: 0) {
                HStack(spacing: 7) {
                    if window.paused {
                        Image(systemName: "pause.fill").foregroundStyle(.orange)
                        Text("Paused").foregroundStyle(.secondary)
                    } else {
                        LivePulseDot(color: .green, size: 6)
                    }
                    Text(window.hostLabel).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 4)
                    Image(systemName: "arrow.up.left.and.arrow.down.right")
                        .foregroundStyle(.secondary)
                }
                .font(.caption.weight(.medium))
                .padding(.horizontal, 12).padding(.vertical, 9)
                WindowFrame(window: window, style: .inline, suspended: watching || !visible)
            }
            .background(JordPalette.card(scheme))
            .clipShape(RoundedRectangle(cornerRadius: 13, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 13, style: .continuous)
                .strokeBorder(JordPalette.hairline(scheme)))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(window.paused ? "Paused browser, \(window.hostLabel)" : "Live browser, \(window.hostLabel)")
        .accessibilityHint("Open larger preview and browser controls")
    }
}

struct WindowFrame: View {
    enum Style { case rail, inline, inspector }
    let window: Windows.Window
    let style: Style
    var suspended = false
    @Environment(\.scenePhase) private var phase
    @Environment(Workspace.self) private var hub
    @State private var frame: (target: String, image: UIImage)?
    @State private var unavailable = false

    private var width: Int {
        switch style {
        case .rail: return 520
        case .inline: return 800
        case .inspector: return 1280
        }
    }

    var body: some View {
        let target = phase == .active && !suspended ? window.targetId : nil
        Rectangle().fill(.quaternary).aspectRatio(1.85, contentMode: .fit)
            .overlay {
                if let frame, frame.target == window.targetId {
                    Image(uiImage: frame.image).resizable()
                        .aspectRatio(contentMode: style == .rail ? .fill : .fit)
                } else if unavailable || window.targetId == nil {
                    Label("Preview unavailable", systemImage: "display")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                } else {
                    ProgressView()
                }
            }
            .clipped()
            .clipShape(RoundedRectangle(cornerRadius: style == .inline ? 0 : 11, style: .continuous))
            .task(id: target) {
                guard let target, !target.isEmpty else { return }
                unavailable = false
                while !Task.isCancelled {
                    let url = hub.api.endpoint("browser/window/\(target).jpg").appending(queryItems: [
                        URLQueryItem(name: "width", value: String(width))
                    ])
                    let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
                    let result = try? await URLSession.shared.data(for: request)
                    guard !Task.isCancelled else { return }
                    let status = (result?.1 as? HTTPURLResponse)?.statusCode
                    if status == 200, let next = result.flatMap({ UIImage(data: $0.0) }) {
                        frame = (target, next)
                        unavailable = false
                    } else {
                        frame = nil
                        unavailable = true
                        if status == 403 || status == 401 { return }
                    }
                    let delay = style == .inline ? 1.25 : style == .inspector ? 2.0 : 5.0
                    try? await Task.sleep(for: .seconds(unavailable ? 5 : delay))
                }
            }
    }
}
