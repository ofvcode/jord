import SwiftUI

// T3 mobile separates the turn clock, current work and the expandable work log.
struct TurnHeader: View {
    let activity: TurnActivity?
    let status: String?
    let model: String?
    let timestamp: Double
    let open: (TurnActivity) -> Void
    @State private var expanded = false
    @State private var logHeight: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if let activity {
            VStack(alignment: .leading, spacing: 0) {
                if activity.steps.isEmpty {
                    summary(activity)
                } else {
                    Button {
                        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) {
                            expanded.toggle()
                        }
                    } label: { summary(activity) }
                    .buttonStyle(JordPressStyle(scale: 0.985))
                    .accessibilityHint(expanded ? "Collapse activity" : "Show \(activity.countLabel)")
                    if expanded {
                        log(activity).transition(.opacity)
                    }
                }
                if activity.isLive && !(expanded && activity.steps.contains(where: \.isRunning)) {
                    currentWork(activity)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
                        .transition(.opacity)
                }
                Divider().opacity(0.55)
            }
            .jordAnimate(activity.isLive, ChatMotion.layout)
        }
    }

    private func summary(_ activity: TurnActivity) -> some View {
        HStack(spacing: 7) {
            AgentAtWorkView(model: model, size: 27, working: activity.isLive)
            if activity.isLive {
                TimelineView(.periodic(from: .now, by: 1)) { ctx in
                    let elapsed = max(0, Int(ctx.date.timeIntervalSince1970 - timestamp))
                    Text("Working for \(TurnActivity.duration(elapsed))")
                        .monospacedDigit().contentTransition(.numericText()).jordAnimate(elapsed)
                }
            } else {
                Text(activity.label).monospacedDigit()
            }
            if activity.steps.contains(where: { $0.status == "failed" }) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .foregroundStyle(.orange).accessibilityLabel("Includes failed actions")
            }
            if !activity.steps.isEmpty {
                Image(systemName: "chevron.right").font(.caption.weight(.semibold))
                    .rotationEffect(.degrees(expanded ? 90 : 0))
                    .accessibilityHidden(true)
            }
        }
        .font(.subheadline.weight(.medium))
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
    }

    @ViewBuilder private func currentWork(_ activity: TurnActivity) -> some View {
        let running = activity.steps.filter(\.isRunning)
        if let step = running.last {
            if !expanded {
                HStack(spacing: 5) {
                    WorkingLabel(status: step.displayLabel, symbol: step.activitySymbol)
                    if running.count > 1 {
                        Text("+\(running.count - 1)").monospacedDigit()
                            .accessibilityLabel("\(running.count - 1) other tools running")
                    }
                }
            }
        } else {
            let label = status.flatMap { $0.isEmpty ? nil : $0 } ?? "Thinking"
            WorkingLabel(status: label, symbol: label == "Writing" ? "pencil" : "brain")
        }
    }

    private func log(_ activity: TurnActivity) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(activity.steps.indices, id: \.self) { index in
                        ActivityStep(step: activity.steps[index], live: activity.isLive, compact: true)
                    }
                }
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { logHeight = $0 }
            }
            .scrollBounceBehavior(.basedOnSize)
            .defaultScrollAnchor(activity.isLive ? .bottom : .top)
            .frame(height: min(256, max(logHeight, CGFloat(activity.steps.count) * 38)))
            Button { open(activity) } label: {
                HStack(spacing: 6) {
                    Text(activity.countLabel)
                    Image(systemName: "arrow.up.left.and.arrow.down.right")
                }
                .font(.caption.weight(.medium)).foregroundStyle(.secondary)
                .frame(minHeight: 34)
            }
            .accessibilityLabel("Open full activity log")
            .buttonStyle(JordPressStyle())
        }
    }
}

struct TurnActivitySheet: View {
    let initial: TurnActivity
    let chat: Conversation
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme

    // Keep the open sheet current through streamed updates and the final history refresh.
    private var activity: TurnActivity {
        guard initial.isLive else { return initial }
        return TimelineRow.rows(chat.lines, live: chat.live)
            .compactMap(\.activity).first(where: { $0.id == initial.id }) ?? initial
    }

    var body: some View {
        let log = activity
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 6) {
                        Text(log.countLabel)
                        if log.isLive {
                            Text("·")
                            WorkingLabel(status: chat.activity)
                        } else if let seconds = log.seconds {
                            Text("·")
                            Text(TurnActivity.duration(seconds))
                        }
                    }
                    .font(.footnote.monospacedDigit())
                    .foregroundStyle(.secondary)
                    .padding(.vertical, 8)
                    ForEach(log.steps.indices, id: \.self) { index in
                        ActivityStep(step: log.steps[index], live: log.isLive)
                    }
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 20)
            }
            .background(JordPalette.canvas(scheme).ignoresSafeArea())
            .navigationTitle("Activity")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }
}

private struct ActivityStep: View {
    let step: ToolStep
    let live: Bool
    @State private var expanded = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var compact = false

    var body: some View {
        let failed = step.status == "failed"
        let title = step.activityTitle
        let symbol = step.activitySymbol
        let running = live && step.isRunning
        let output = step.output ?? ""
        Divider().opacity(0.6)
        Button {
            withAnimation(reduceMotion ? nil : .snappy) { expanded.toggle() }
        } label: {
            HStack(spacing: 11) {
                Group {
                    if running {
                        Image(systemName: symbol).foregroundStyle(.secondary).accessibilityLabel("In progress")
                    } else {
                        Image(systemName: failed ? "exclamationmark.triangle.fill" : symbol)
                            .foregroundStyle(failed ? Color.orange : .secondary)
                            .accessibilityLabel(failed ? "Failed" : "")
                    }
                }
                .frame(width: 18)
                VStack(alignment: .leading, spacing: 3) {
                    if running {
                        WorkingLabel(status: step.displayLabel)
                    } else if compact && !expanded {
                        Text(step.displayLabel).lineLimit(1).truncationMode(.middle)
                    } else if let hint = step.args?.toolSummary, !hint.isEmpty, hint != title {
                        Text(hint).lineLimit(expanded ? nil : 2)
                        Text(title).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    } else {
                        Text(title).lineLimit(expanded ? nil : 2)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if let ms = step.durationMs, ms > 0 {
                    Text(ms < 1000 ? "<1s" : TurnActivity.duration(Int(ms / 1000)))
                        .font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                }
                if !output.isEmpty {
                    Image(systemName: "chevron.right")
                        .rotationEffect(.degrees(expanded ? 90 : 0))
                        .font(.caption2.weight(.semibold)).foregroundStyle(.secondary)
                }
            }
            .font(compact ? .footnote : .subheadline)
            .padding(.vertical, compact ? 3 : 8)
            .frame(minHeight: compact ? 37 : 46)
            .contentShape(Rectangle())
        }
        .buttonStyle(JordPressStyle(scale: 0.985))
        .disabled(output.isEmpty)
        .contextMenu {
            if !output.isEmpty {
                Button("Copy output", systemImage: "doc.on.doc") { UIPasteboard.general.string = output }
            }
        }
        .accessibilityValue(output.isEmpty ? "" : expanded ? "Expanded" : "Collapsed")
        if expanded && !output.isEmpty {
            Text(verbatim: output)
                .font(.caption.monospaced())
                .textSelection(.enabled)
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(.primary.opacity(0.055), in: RoundedRectangle(cornerRadius: 10))
                .padding(.bottom, 12)
                .transition(.opacity.combined(with: .offset(y: -5)))
        }
    }
}
