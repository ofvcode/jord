import SwiftUI

// Timing follows T3 Code mobile's ThreadFeed and ComposerSurface.
enum ChatMotion {
    static let layout = Animation.easeInOut(duration: 0.22)
    static let reveal = Animation.easeOut(duration: 0.22)
    static let quick = Animation.easeOut(duration: 0.16)
    static let lift = AnyTransition.offset(y: 8).combined(with: .opacity)
    static let control = AnyTransition.scale(scale: 0.84).combined(with: .opacity)
}

struct JordPressStyle: ButtonStyle {
    var scale: CGFloat = 0.93
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed && !reduceMotion ? scale : 1)
            .opacity(configuration.isPressed ? 0.72 : 1)
            .animation(reduceMotion ? nil : .snappy(duration: 0.18), value: configuration.isPressed)
    }
}

private struct ChatAnimation<Value: Equatable>: ViewModifier {
    let value: Value
    let animation: Animation
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    func body(content: Content) -> some View {
        content.animation(reduceMotion ? nil : animation, value: value)
    }
}

extension View {
    func jordAnimate<Value: Equatable>(_ value: Value, _ animation: Animation = ChatMotion.quick) -> some View {
        modifier(ChatAnimation(value: value, animation: animation))
    }
}

// Only fresh messages enter. Keep the same identity through the final history
// refresh so streaming text never blinks or replays its entrance on completion.
struct MessageEntrance: ViewModifier {
    let timestamp: Double
    let outgoing: Bool
    let enabled: Bool
    @State private var shown = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        let age = Date.now.timeIntervalSince1970 - timestamp
        let animate = enabled && !reduceMotion && age >= -1 && age < 3
        let hidden = animate && !shown
        content
            .opacity(hidden ? 0 : 1)
            .offset(y: hidden && outgoing ? 10 : 0)
            .onAppear {
                if !shown { withAnimation(animate ? ChatMotion.reveal : nil) { shown = true } }
            }
    }
}

// The moving highlight is confined to the glyphs. Only the active label draws frames.
struct WorkingLabel: View {
    let status: String
    var symbol: String? = nil
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var phase

    var body: some View {
        let label = HStack(spacing: 6) {
            if let symbol {
                Image(systemName: symbol).frame(width: 20)
                    .accessibilityHidden(true)
            }
            Text(status.isEmpty ? "Working…" : status).lineLimit(1).truncationMode(.middle)
        }
        if reduceMotion || phase != .active {
            label
        } else {
            TimelineView(.animation(minimumInterval: 1.0 / 30)) { clock in
                let time = clock.date.timeIntervalSinceReferenceDate
                // T3 mobile work-shimmer-steps uses a 1.35s sweep and 1.45s pause.
                let phase = time.truncatingRemainder(dividingBy: 2.8)
                let x = min(1, phase / 1.35) * 1.8 - 0.4
                label.foregroundStyle(LinearGradient(
                    colors: [.primary.opacity(0.55), .primary, .primary.opacity(0.55)],
                    startPoint: UnitPoint(x: x - 0.34, y: 0.5),
                    endPoint: UnitPoint(x: x + 0.34, y: 0.5)
                ))
            }
            .contentTransition(.opacity)
            .jordAnimate(status)
        }
    }
}
