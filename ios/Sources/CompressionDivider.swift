import SwiftUI

struct CompressionDivider: View {
    let stats: ChatLine.Compaction
    let sessionID: String
    let messageID: String
    let api: JordAPI
    @State private var expanded = false
    @State private var summary: String?
    @State private var failed = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) { expanded.toggle() }
            } label: {
                HStack(spacing: 9) {
                    DividerLine()
                    Image(systemName: "arrow.down.right.and.arrow.up.left")
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 5) { label }.fixedSize()
                        VStack(alignment: .leading, spacing: 2) { label }
                    }
                    Image(systemName: "chevron.right").font(.caption2)
                        .rotationEffect(.degrees(expanded ? 90 : 0))
                    DividerLine()
                }
                .font(.caption.weight(.medium))
                .foregroundStyle(.secondary)
                .frame(minHeight: 36)
                .contentShape(Rectangle())
            }
            .buttonStyle(JordPressStyle(scale: 0.985))
            .accessibilityHint(expanded ? "Hide context summary" : "Show context summary")
            if expanded {
                Group {
                    if let summary {
                        if summary.isEmpty {
                            Text("No summary text was saved.").font(.caption).foregroundStyle(.secondary)
                        } else {
                            RichReply(source: summary).equatable()
                        }
                    } else if failed {
                        Button("Couldn’t load summary. Retry") { failed = false }.font(.footnote)
                    } else {
                        ProgressView().controlSize(.small)
                    }
                }
                .task(id: failed) {
                    guard !failed, summary == nil else { return }
                    struct Payload: Decodable { let summary: String }
                    do {
                        let result: Payload = try await api.request("chats/\(sessionID)/compactions/\(messageID)")
                        summary = result.summary
                    } catch {
                        if !Task.isCancelled { failed = true }
                    }
                }
            }
        }
    }

    @ViewBuilder private var label: some View {
        Text("Context compressed")
        if let counts = stats.counts { Text(counts).monospacedDigit() }
    }
}

private struct DividerLine: View {
    var body: some View {
        Rectangle().fill(Color.secondary.opacity(0.22)).frame(minWidth: 12, maxWidth: .infinity)
            .frame(height: 0.5).layoutPriority(-1)
    }
}

struct CompressionStatus: View {
    let chat: Conversation
    var body: some View {
        if let progress = chat.compression {
            HStack(spacing: 8) {
                DividerLine()
                Image(systemName: "arrow.down.right.and.arrow.up.left")
                WorkingLabel(status: "Compressing context")
                if let before = progress.before, before > 0 {
                    Text(before.formatted(.number.notation(.compactName))).monospacedDigit()
                }
                Text(Date(timeIntervalSince1970: progress.startedAt), style: .timer)
                    .monospacedDigit().fixedSize()
                DividerLine()
            }
            .font(.caption.weight(.medium))
            .foregroundStyle(.secondary)
            .frame(minHeight: 32)
        } else if chat.manualCompression {
            WorkingLabel(status: "Compressing context", symbol: "arrow.down.right.and.arrow.up.left")
                .font(.caption.weight(.medium))
        } else if let notice = chat.compressionNotice {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "info.circle")
                Text(verbatim: notice).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button { chat.compressionNotice = nil } label: {
                    Image(systemName: "xmark").padding(6)
                }
                .accessibilityLabel("Dismiss compression result")
            }
            .font(.footnote).foregroundStyle(.secondary)
        }
    }
}
