import SwiftUI

// Same separate props and motion paths as web/src/components/JordMascot.tsx.
// Keep the stage width fixed so changing tools never moves the session title.
struct JordHeaderMascot: View {
    let mode: JordMode
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var phase

    var body: some View {
        let moving = !reduceMotion && phase == .active && mode != .idle
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !moving)) { clock in
            let t = moving ? clock.date.timeIntervalSinceReferenceDate : 0
            ZStack(alignment: .topLeading) {
                Color.clear.frame(width: 42, height: 30)
                JordFace(size: 29, gaze: gaze(t), blink: moving ? blink(t) : 1)
                    .rotationEffect(.degrees(tilt(t)), anchor: .bottom)
                    .offset(x: mode == .idle ? 6 : 0, y: moving ? -sin(t * 2.5) : 0)
                props(t)
                    .id(mode)
                    .transition(.scale(scale: 0.45, anchor: .bottom).combined(with: .opacity))
            }
            .frame(width: 42, height: 30)
            .jordAnimate(mode, .spring(duration: 0.32, bounce: 0.16))
        }
        .frame(width: 42, height: 32)
        .accessibilityHidden(true)
    }

    private func blink(_ time: Double) -> CGFloat {
        let cycle = time.truncatingRemainder(dividingBy: 4.3)
        return cycle < 0.16 ? 1 - 0.92 * sin(cycle * .pi / 0.16) : 1
    }

    private func gaze(_ t: Double) -> CGSize {
        switch mode {
        case .idle: return .zero
        case .thinking: return CGSize(width: 0.45, height: -0.75)
        case .search: return CGSize(width: 0.4 + sin(t * 2.3) * 0.5, height: sin(t * 4.6) * 0.3)
        case .execute: return CGSize(width: sin(t * 7.5) * 0.45, height: 0.65)
        case .edit: return CGSize(width: 0.45, height: t.truncatingRemainder(dividingBy: 3) > 2.4 ? -0.3 : 0.7)
        case .browse: return CGSize(width: 0.75, height: cos(t * 2.1) * 0.6)
        }
    }

    private func tilt(_ t: Double) -> Double {
        switch mode {
        case .idle: return 0
        case .thinking: return -5 + sin(t * 1.2) * 2
        case .search: return 2.5 + sin(t * 2.3) * 3.2
        case .execute: return sin(t * 5.2) * 2.6
        case .edit: return 3.6 + sin(t * 3.4) * 1.4
        case .browse: return 1.5 + sin(t * 1.7) * 2.6
        }
    }

    @ViewBuilder private func prop(_ name: String, size: CGFloat) -> some View {
        if let image = JordBundleImage.uiImage(named: name) {
            Image(uiImage: image).resizable().scaledToFit().frame(width: size, height: size)
        }
    }

    @ViewBuilder private func props(_ t: Double) -> some View {
        switch mode {
        case .idle: EmptyView()
        case .thinking:
            prop("lightbulb", size: 18)
                .shadow(color: .yellow.opacity(0.46), radius: 3)
                .rotationEffect(.degrees(8 * sin(t * 2.2)))
                .scaleEffect(1 + sin(t * 4.5) * 0.06)
                .offset(x: 25, y: 1 - 1.7 * sin(t * 3.2))
        case .search:
            prop("magnifier", size: 19)
                .rotationEffect(.degrees(-8 + 14 * sin(t * 2.3)))
                .offset(x: 21 + 3 * sin(t * 2.3), y: 10 + 1.5 * sin(t * 4.6))
        case .execute:
            let stroke = sin(t * 11.5)
            prop("keyboard", size: 23)
                .rotationEffect(.degrees(4.5 * stroke))
                .offset(x: 19, y: 12 - abs(stroke) * 2)
        case .edit:
            ZStack(alignment: .topLeading) {
                prop("notepad", size: 18)
                    .rotationEffect(.degrees(-7))
                    .offset(x: 22, y: 12 + sin(t * 2.8))
                prop("pencil", size: 16)
                    .rotationEffect(.degrees(-6 + 11 * sin(t * 10.5)))
                    .offset(x: 26 + 2.5 * sin(t * 10.5), y: 4 + 1.6 * cos(t * 5.25))
            }
        case .browse:
            ZStack(alignment: .topLeading) {
                prop("window", size: 21)
                    .rotationEffect(.degrees(3 * sin(t * 1.4)))
                    .offset(x: 21, y: 1 - 1.5 * sin(t * 2.6))
                prop("cursor", size: 12)
                    .scaleEffect(t.truncatingRemainder(dividingBy: 1.4) > 1.22 ? 0.82 : 1)
                    .offset(x: 27 + 3 * sin(t * 2.1), y: 16 + 2.3 * cos(t * 2.1))
            }
        }
    }
}
