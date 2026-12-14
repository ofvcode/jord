import SwiftUI

struct MessageRow: View {
    let line: ChatLine
    let api: JordAPI
    let sessionID: String
    var fallbackModel: String? = nil
    var status: String? = nil
    var fork: (() -> Void)? = nil
    var activity: TurnActivity?
    let openActivity: (TurnActivity) -> Void
    @Environment(\.colorScheme) private var colorScheme

    private var effectiveModel: String? { line.model ?? fallbackModel }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let stats = line.compaction {
                CompressionDivider(stats: stats, sessionID: sessionID, messageID: line.id, api: api)
            } else if line.role == "user" {
                VStack(alignment: .trailing, spacing: 8) {
                    if line.content.contains(where: { !$0.isWhitespace }) {
                        PromptBody(text: line.content)
                            .padding(.horizontal, MarkdownMetrics.bubbleInset)
                            .padding(.vertical, 10)
                            .background(
                                JordPalette.userBubble(colorScheme),
                                in: RoundedRectangle(cornerRadius: 21, style: .continuous)
                            )
                    }
                }
                .containerRelativeFrame(.horizontal, alignment: .trailing) { length, _ in MarkdownMetrics.bubbleWidth(in: length) }
                .frame(maxWidth: .infinity, alignment: .trailing)
            } else {
                TurnHeader(activity: activity, status: status, model: effectiveModel,
                           timestamp: line.timestamp, open: openActivity)


                if line.content.contains(where: { !$0.isWhitespace }) {
                    RichReply(source: line.content, streaming: status != nil).equatable()
                        .transition(.opacity)
                }


                if let note = line.turnStatus {
                    HStack(spacing: 6) {
                        Image(systemName: "info.circle").font(.caption)
                        Text(note.detail ?? note.label).font(.caption)
                    }
                    .foregroundStyle(.secondary)
                }

                if status == nil, line.content.contains(where: { !$0.isWhitespace }) {
                    ReplyActions(text: line.content, timestamp: line.timestamp, fork: fork)
                        .transition(ChatMotion.lift)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .jordAnimate(status != nil && !line.content.isEmpty)
        .jordAnimate(status != nil, ChatMotion.layout)
        .contextMenu {
            if line.content.contains(where: { !$0.isWhitespace }) {
                Button("Copy message", systemImage: "doc.on.doc") {
                    UIPasteboard.general.string = line.content
                }
                ShareLink(item: line.content)
            }
        }
    }

}

// Keep eight lines visible when a long prompt is folded.
private struct PromptBody: View {
    let text: String
    @State private var expanded = false
    @State private var fullHeight: CGFloat = 0
    @ScaledMetric(relativeTo: .body) private var limit = 8 * MarkdownMetrics.lineHeight(MarkdownMetrics.bodySize)
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let canFold = fullHeight > limit + 8
        VStack(alignment: .leading, spacing: 5) {
            RichReply(source: text, isPrompt: true).equatable()
                .fixedSize(horizontal: false, vertical: true)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { fullHeight = $0 }
                .frame(maxHeight: canFold && !expanded ? limit : nil, alignment: .topLeading)
                .clipped()
                .mask {
                    if canFold && !expanded {
                        LinearGradient(stops: [.init(color: .black, location: 0.84), .init(color: .clear, location: 1)],
                                       startPoint: .top, endPoint: .bottom)
                    } else { Color.black }
                }

            if canFold {
                Button {
                    withAnimation(reduceMotion ? nil : .snappy) { expanded.toggle() }
                } label: {
                    Label(expanded ? "Show less" : "Show full message",
                          systemImage: expanded ? "chevron.up" : "chevron.down")
                        .font(.subheadline.weight(.semibold))
                        .padding(.vertical, 4)
                }
                .buttonStyle(.plain)
                .foregroundStyle(.blue)
            }
        }
    }
}

private struct ReplyActions: View {
    let text: String
    let timestamp: Double
    let fork: (() -> Void)?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var copied = false

    var body: some View {
        HStack(spacing: 0) {
            Button {
                UIPasteboard.general.string = text
                copied = true
            } label: {
                Image(systemName: copied ? "checkmark" : "doc.on.doc")
                    .contentTransition(reduceMotion ? .identity : .symbolEffect(.replace))
                    .foregroundStyle(copied ? Color.green : Color.secondary)
                    .jordAnimate(copied)
                    .frame(width: 31, height: 29)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(copied ? "Copied" : "Copy reply")
            .sensoryFeedback(.success, trigger: copied) { _, now in now }
            .task(id: copied) {
                guard copied else { return }
                try? await Task.sleep(for: .seconds(1.5))
                if !Task.isCancelled { copied = false }
            }

            ShareLink(item: text) {
                Image(systemName: "square.and.arrow.up")
                    .frame(width: 31, height: 29)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("Share reply")
            if let fork {
                Button(action: fork) {
                    Image(systemName: "arrow.triangle.branch")
                        .frame(width: 31, height: 29)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Fork this chat")
            }
            Text(Date(timeIntervalSince1970: timestamp), style: .time)
                .font(.caption.weight(.medium).monospacedDigit())
                .padding(.leading, 5)
        }
        .font(.caption)
        .padding(.leading, -6)
        .foregroundStyle(.secondary)
        .buttonStyle(JordPressStyle(scale: 0.88))
    }
}
