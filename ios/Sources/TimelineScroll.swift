import SwiftUI

// A keyboard resize can leave LazyVStack at its estimated bottom with no
// rows mounted. Keep a small screenful of real rows beside the end anchor.
struct TimelineStack<Row, Header: View, Messages: View, Footer: View>: View {
    let rows: [Row]
    @ViewBuilder let header: () -> Header
    @ViewBuilder let messages: (ArraySlice<Row>) -> Messages
    @ViewBuilder let footer: () -> Footer

    @State private var tailSlots = 0
    private let spacing: CGFloat = 24
    private let slotHeight: CGFloat = 160

    var body: some View {
        let history = rows.dropLast(8)
        VStack(alignment: .leading, spacing: spacing) {
            header()
            if !history.isEmpty {
                LazyVStack(alignment: .leading, spacing: spacing) {
                    messages(history)
                    // Keep the lazy stack in the viewport even when only the
                    // eager tail is visible. Otherwise its height estimate can
                    // drift by screens on every line wrap. Use row-sized slots
                    // so a long answer never becomes the estimated row height.
                    ForEach(0..<tailSlots, id: \.self) { _ in
                        Color.clear.frame(height: slotHeight - spacing)
                            .allowsHitTesting(false).accessibilityHidden(true)
                    }
                }
                // The real rows below occupy the same space as the slots.
                .padding(.bottom, -CGFloat(tailSlots) * slotHeight)
                // Estimated rows can temporarily draw past the end of history.
                .clipped()
            }
            VStack(alignment: .leading, spacing: spacing) {
                messages(rows[history.endIndex...])
                footer()
            }
            .onGeometryChange(for: Int.self) { proxy in
                history.isEmpty ? 0 : Int(ceil(proxy.size.height / slotHeight))
            } action: { tailSlots = $0 }
        }
    }
}

struct TimelineScroll {
    private(set) var atBottom = true
    private(set) var following = true
    private(set) var pendingJump: UUID?

    mutating func update(atBottom: Bool) {
        self.atBottom = atBottom
        if atBottom {
            pendingJump = nil
            following = true
        }
    }

    mutating func browseHistory() {
        following = false
        pendingJump = nil
    }

    mutating func beginJump() {
        following = true
        pendingJump = atBottom ? nil : UUID()
    }

    mutating func finishJump(_ id: UUID) {
        guard pendingJump == id else { return }
        pendingJump = nil
    }
}

struct TimelineScrollReader<Content: View>: View {
    @Binding var scroll: TimelineScroll
    @State private var viewportHeight: CGFloat?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ViewBuilder let content: (@escaping () -> Void) -> Content

    var body: some View {
        ScrollViewReader { proxy in
            Group {
                if #available(iOS 18.0, *) {
                    EdgeScrollReader { bottom in
                        content(bottom)
                    }
                } else {
                    content { proxy.scrollTo("latest", anchor: .bottom) }
                }
            }
            .onGeometryChange(for: CGFloat.self) { proxy in
                proxy.size.height - proxy.safeAreaInsets.top - proxy.safeAreaInsets.bottom
            } action: { height in
                viewportHeight = height
            }
            .task(id: viewportHeight) {
                // Let the keyboard and the lazy history settle before correcting
                // the end. A drag into history must always cancel the correction.
                guard viewportHeight != nil, scroll.following else { return }
                do { try await Task.sleep(for: .milliseconds(280)) }
                catch { return }
                guard scroll.following, !scroll.atBottom, scroll.pendingJump == nil else { return }
                proxy.scrollTo("latest", anchor: .bottom)
            }
            .task(id: scroll.pendingJump) {
                // A long jump can change the lazy stack's estimated height. Correct
                // once after layout, unless we arrived or the reader dragged away.
                guard let id = scroll.pendingJump else { return }
                do { try await Task.sleep(for: .milliseconds(reduceMotion ? 50 : 350)) }
                catch { return }
                guard scroll.pendingJump == id else { return }
                proxy.scrollTo("latest", anchor: .bottom)
                scroll.finishJump(id)
            }
        }
    }
}

// Use the scroll view's actual edge, independent of which lazy rows are mounted.
@available(iOS 18.0, macOS 15.0, *)
private struct EdgeScrollReader<Content: View>: View {
    @State private var position = ScrollPosition()
    @ViewBuilder let content: (@escaping () -> Void) -> Content

    var body: some View {
        content { position.scrollTo(edge: .bottom) }
            .scrollPosition($position)
    }
}

// Keep the destination outside the lazy rows. Its local viewport already
// accounts for the keyboard, composer and any approval banner.
struct TimelineEnd: View {
    @Binding var state: TimelineScroll
    var body: some View {
        Color.clear.frame(height: 26)
            .onGeometryChange(for: Bool.self) { proxy in
                guard let viewport = proxy.bounds(of: .scrollView) else { return false }
                return viewport.maxY >= proxy.size.height - 16
            } action: { state.update(atBottom: $0) }
            .id("latest")
    }
}
