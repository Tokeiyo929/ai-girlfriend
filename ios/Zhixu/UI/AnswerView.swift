import SwiftUI

struct AnswerView: View {
    @Environment(Assistant.self) private var model
    let item: Exchange

    private var linkedAnswer: AttributedString {
        var answer = AttributedString(item.displayAnswer)
        for i in item.sources.indices {
            let marker = "[\(i + 1)]"
            var start = answer.startIndex
            while let range = answer[start...].range(of: marker) {
                answer[range].link = URL(string: "zhixu://citation/\(i)")
                start = range.upperBound
            }
        }
        return answer
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            let previous = model.state.thread(endingAt: item.id).dropLast()
            if !previous.isEmpty {
                DisclosureGroup("此前 \(previous.count) 轮对话") {
                    ForEach(previous) { turn in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(turn.question).bold()
                            Text(turn.replyText).textSelection(.enabled)
                        }.frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 8)
                    }
                }.font(.subheadline)
            }
            Text(item.question).font(.title2.bold()).textSelection(.enabled)
            VStack(alignment: .leading, spacing: 16) {
                Label(provider,
                      systemImage: "sparkles").font(.caption.bold()).foregroundStyle(Style.tint)
                Text(linkedAnswer).lineSpacing(6).textSelection(.enabled)
                    .environment(\.openURL, OpenURLAction { url in
                        guard url.scheme == "zhixu", url.host == "citation",
                              let i = Int(url.lastPathComponent), item.sources.indices.contains(i) else { return .discarded }
                        model.panel = .detail(item.sources[i])
                        return .handled
                    })
                if !item.invalidReply {
                    Divider()
                    HStack {
                        Button("存为笔记", systemImage: "square.and.pencil") { model.panel = .note(.note(item.replyText)) }
                        Spacer()
                        Button("转为待办", systemImage: "plus.circle") { model.panel = .plan(Plan(title: item.answer, exchangeID: item.id)) }
                    }.font(.subheadline)
                }
            }.paper()
            if !item.invalidReply, let steps = item.steps, !steps.isEmpty {
                VStack(alignment: .leading, spacing: 12) {
                    Text("下一步").font(.headline)
                    ForEach(steps.indices, id: \.self) { index in
                        if let plan = model.state.plans.first(where: { $0.exchangeID == item.id && $0.stepIndex == index }) {
                            PlanRow(plan: plan)
                        } else {
                            Button {
                                model.panel = .plan(Plan(title: steps[index], followUp: true,
                                                         exchangeID: item.id, stepIndex: index))
                            } label: {
                                Label(steps[index], systemImage: "plus.circle").multilineTextAlignment(.leading)
                                    .frame(minHeight: 44)
                            }
                        }
                    }
                }.paper()
            }
            if let trace = item.trace, !trace.isEmpty {
                DisclosureGroup(item.toolCount.map { "查阅过程 · \($0) 次工具调用" } ?? "查阅过程") {
                    ForEach(trace.indices, id: \.self) { index in
                        Text(trace[index]).frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 6)
                    }
                }.font(.subheadline).paper()
            }
            if !item.sources.isEmpty {
                DisclosureGroup("本次参考资料 · \(item.sources.count) 条") {
                    ForEach(Array(item.sources.enumerated()), id: \.offset) { index, row in
                        Divider()
                        Button { model.panel = .detail(row) } label: {
                            HStack(alignment: .top) {
                                Text("[\(index + 1)]").font(.caption).foregroundStyle(Style.tint)
                                RecordRow(row: row)
                            }
                        }.buttonStyle(.plain)
                    }
                }.paper()
            }
        }
    }

    private var provider: String {
        switch item.answerProvider {
        case "food_day": "知序 · MyFood"
        case "birthdays": "知序 · 生日"
        case "track_day": "知序 · 足迹"
        case "search_trips": "知序 · 游记"
        case "travel_dates":
            if item.sources.contains(where: { $0.source == "track" }) {
                item.sources.contains(where: { $0.source == "travelarticles" }) ? "知序 · 足迹和行程" : "知序 · 足迹"
            } else { "知序 · 行程" }
        default: "知序 · DeepSeek"
        }
    }
}
