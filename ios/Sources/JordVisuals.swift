import SwiftUI

// MARK: - Adaptive Jord Surface Palette

enum JordPalette {
    static func canvas(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.black : Color(uiColor: .systemBackground)
    }

    static func card(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(white: 0.065) : Color(uiColor: .secondarySystemGroupedBackground)
    }

    static func hairline(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.white.opacity(0.09) : Color.black.opacity(0.08)
    }

    static func userBubble(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(white: 0.105) : Color(white: 0.945)
    }
}

struct ChatActivityButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.footnote.weight(.medium))
            .lineLimit(1)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .frame(minHeight: 32)
            .jordGlassCapsule(interactive: true)
            .opacity(configuration.isPressed ? 0.7 : 1)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
    }
}

// MARK: - iOS 26 Liquid Glass Helpers

extension View {
    @ViewBuilder
    func jordGlass(radius: CGFloat = 22, interactive: Bool = false, tint: Color? = nil) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        if #available(iOS 26, *) {
            if let tint {
                if interactive {
                    self.glassEffect(.regular.tint(tint).interactive(), in: shape)
                } else {
                    self.glassEffect(.regular.tint(tint), in: shape)
                }
            } else {
                if interactive {
                    self.glassEffect(.regular.interactive(), in: shape)
                } else {
                    self.glassEffect(.regular, in: shape)
                }
            }
        } else {
            self
                .background(.ultraThinMaterial, in: shape)
                .background {
                    if let tint { shape.fill(tint.opacity(0.16)) }
                }
                .overlay(shape.stroke(.primary.opacity(0.11), lineWidth: 0.6))
        }
    }

    @ViewBuilder
    func jordGlassCapsule(interactive: Bool = false, tint: Color? = nil) -> some View {
        if #available(iOS 26, *) {
            if let tint {
                if interactive {
                    self.glassEffect(.regular.tint(tint).interactive(), in: .capsule)
                } else {
                    self.glassEffect(.regular.tint(tint), in: .capsule)
                }
            } else {
                if interactive {
                    self.glassEffect(.regular.interactive(), in: .capsule)
                } else {
                    self.glassEffect(.regular, in: .capsule)
                }
            }
        } else {
            self
                .background(.ultraThinMaterial, in: Capsule())
                .background {
                    if let tint { Capsule().fill(tint.opacity(0.18)) }
                }
                .overlay(Capsule().stroke(.primary.opacity(0.12), lineWidth: 0.6))
        }
    }

    @ViewBuilder
    func jordGlassCircle(interactive: Bool = false, tint: Color? = nil) -> some View {
        if #available(iOS 26, *) {
            if let tint {
                if interactive {
                    self.glassEffect(.regular.tint(tint).interactive(), in: .circle)
                } else {
                    self.glassEffect(.regular.tint(tint), in: .circle)
                }
            } else {
                if interactive {
                    self.glassEffect(.regular.interactive(), in: .circle)
                } else {
                    self.glassEffect(.regular, in: .circle)
                }
            }
        } else {
            self
                .background(.ultraThinMaterial, in: Circle())
                .background {
                    if let tint { Circle().fill(tint.opacity(0.18)) }
                }
                .overlay(Circle().stroke(.primary.opacity(0.12), lineWidth: 0.6))
        }
    }
}

struct JordGlassGroup<Content: View>: View {
    var spacing: CGFloat = 10
    @ViewBuilder let content: () -> Content

    var body: some View {
        if #available(iOS 26, *) {
            GlassEffectContainer(spacing: spacing) {
                content()
            }
        } else {
            content()
        }
    }
}

// MARK: - Provider & Laptop Mapping (matches PC Jord BotAvatar.tsx)

enum ModelBrand {
    static func laptopAsset(for model: String?) -> String {
        let lower = (model ?? "").lowercased()
        if lower.contains("antigravity") || lower.contains("neon") {
            return "antigravity"
        }
        if lower.contains("claude") || lower.contains("anthropic") || lower.contains("opus") || lower.contains("sonnet") || lower.contains("haiku") {
            return "claude"
        }
        if lower.contains("gemini") || lower.contains("google") {
            return "gemini"
        }
        if lower.contains("gpt") || lower.contains("openai") || lower.contains("codex") || lower.contains("o1") || lower.contains("o3") || lower.contains("o4") || lower.contains("sol") {
            return "openai"
        }
        if lower.contains("grok") || lower.contains("xai") {
            return "grok"
        }
        if lower.contains("deepseek") {
            return "deepseek"
        }
        // Some transcript rows only carry the short model name, e.g. "6.3 Astra".
        if lower == "astra" || lower.hasSuffix(" astra") || lower.hasSuffix("-astra") {
            return "openai"
        }
        return "generic"
    }

    static func providerLabel(for model: String?) -> String {
        switch laptopAsset(for: model) {
        case "openai": return "OpenAI"
        case "claude": return "Anthropic"
        case "gemini": return "Google"
        case "antigravity": return "Antigravity"
        case "grok": return "xAI"
        case "deepseek": return "DeepSeek"
        default: return "Hermes"
        }
    }

    static func accent(for model: String?) -> Color {
        switch laptopAsset(for: model) {
        case "claude": return Color(red: 0.95, green: 0.45, blue: 0.15)
        case "gemini": return Color(red: 0.25, green: 0.52, blue: 1.0)
        case "antigravity": return Color(red: 0.30, green: 0.72, blue: 1.0)
        case "deepseek": return Color(red: 0.16, green: 0.49, blue: 1.0)
        case "openai": return Color.primary
        case "grok": return Color.primary
        default: return Color.blue
        }
    }
}

// MARK: - Bundled Image Helper

enum JordBundleImage {
    static func uiImage(named name: String) -> UIImage? {
        if let img = UIImage(named: name) { return img }
        if let url = Bundle.main.url(forResource: name, withExtension: "png") {
            return UIImage(contentsOfFile: url.path)
        }
        return nil
    }
}

// MARK: - Jord Mascot & AgentAtWork (Jord peeking over the active model's laptop)

struct JordFace: View {
    var size: CGFloat
    var working = false
    var gaze: CGSize = .zero
    var blink: CGFloat = 1
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if working && !reduceMotion {
            face.phaseAnimator([false, true]) { view, lifted in
                view.offset(y: lifted ? -size * 0.05 : 0)
            } animation: { _ in .easeInOut(duration: 0.85) }
        } else {
            face
        }
    }

    private var face: some View {
        ZStack {
            if let head = JordBundleImage.uiImage(named: "head") {
                Image(uiImage: head).resizable().scaledToFit().frame(width: size * 0.89).offset(y: size * 0.07)
            }
            HStack(spacing: size * 0.06) {
                ForEach(0..<2, id: \.self) { _ in
                    Ellipse().fill(.black).frame(width: size * 0.065, height: size * 0.12)
                        .overlay(alignment: .top) {
                            Circle().fill(.white).frame(width: size * 0.026).padding(.top, size * 0.014)
                        }
                }
            }
            .scaleEffect(x: 1, y: blink)
            .offset(x: size * 0.008 + gaze.width, y: size * 0.11 + gaze.height)
            if let cap = JordBundleImage.uiImage(named: "cap") {
                Image(uiImage: cap).resizable().scaledToFit().frame(width: size * 0.87)
                    .offset(x: -size * 0.07, y: -size * 0.23)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

struct AgentAtWorkView: View {
    var model: String?
    var size: CGFloat = 38
    var working: Bool = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var laptopName: String { ModelBrand.laptopAsset(for: model) }

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            JordFace(size: size * 0.74, working: working)
                .rotationEffect(.degrees(working ? 0 : 12), anchor: .bottom)
                .offset(x: size * (working ? 0.13 : 0.28), y: -size * 0.43)
                .animation(reduceMotion ? nil : .spring(response: 0.42, dampingFraction: 0.72), value: working)

            if working, let fingers = JordBundleImage.uiImage(named: "fingers") {
                HStack(spacing: 0) {
                    Image(uiImage: fingers).resizable().scaledToFit().frame(width: size * 0.25)
                    Spacer(minLength: 0)
                    Image(uiImage: fingers).resizable().scaledToFit().frame(width: size * 0.25)
                        .scaleEffect(x: -1, y: 1)
                }
                .frame(width: size * 0.94)
                .offset(y: -size * 0.22)
                .phaseAnimator(reduceMotion ? [false] : [false, true]) { hands, raised in
                    hands.rotationEffect(.degrees(raised ? 4 : -4))
                } animation: { _ in .easeInOut(duration: 0.16) }
                .transition(.opacity)
            }

            if let laptop = JordBundleImage.uiImage(named: laptopName) {
                Image(uiImage: laptop)
                    .resizable()
                    .scaledToFit()
                    .frame(width: size * 0.78)
                    .offset(x: size * 0.05)
                    .shadow(color: .black.opacity(0.28), radius: 2, y: 1)
            }
        }
        .frame(width: size, height: size, alignment: .bottomLeading)
        .accessibilityHidden(true)
    }
}

// MARK: - Live Pulse Dot

struct LivePulseDot: View {
    var color: Color = .green
    var size: CGFloat = 7
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            if !reduceMotion {
                Circle()
                    .fill(color.opacity(0.45))
                    .frame(width: size * 1.9, height: size * 1.9)
                    .phaseAnimator([false, true]) { view, expanded in
                        view
                            .scaleEffect(expanded ? 1.25 : 0.65)
                            .opacity(expanded ? 0.0 : 0.7)
                    } animation: { _ in .easeOut(duration: 1.4) }
            }
            Circle()
                .fill(color)
                .frame(width: size, height: size)
        }
        .frame(width: size * 1.8, height: size * 1.8)
    }
}
