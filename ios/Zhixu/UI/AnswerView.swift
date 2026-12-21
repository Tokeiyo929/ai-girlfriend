import SwiftUI

struct AnswerView: View {
    @Environment(Assistant.self) private var model
    let item: Exchange

    private var linkedAnswer: AttributedString {
        var answer = AttributedString(item.answer)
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
            Text(item.question).font(.title2.bold()).textSelection(.enabled)
            VStack(alignment: .leading, spacing: 16) {
                Label("知序 · DeepSeek", systemImage: "sparkles").font(.caption.bold()).foregroundStyle(Style.tint)
                Text(linkedAnswer).lineSpacing(6).textSelection(.enabled)
                    .environment(\.openURL, OpenURLAction { url in
                        guard url.scheme == "zhixu", url.host == "citation",
                              let i = Int(url.lastPathComponent), item.sources.indices.contains(i) else { return .discarded }
                        model.panel = .detail(item.sources[i])
                        return .handled
                    })
                Divider()
                HStack {
                    Button("存为笔记", systemImage: "square.and.pencil") { model.panel = .note(.note(item.answer)) }
                    Spacer()
                    Button("转为待办", systemImage: "plus.circle") { model.panel = .plan(Plan(title: item.answer)) }
                }.font(.subheadline)
            }.paper()
            if !item.sources.isEmpty {
                VStack(alignment: .leading, spacing: 14) {
                    Text("本次参考资料").font(.headline)
                    ForEach(Array(item.sources.enumerated()), id: \.element.id) { index, row in
                        Divider()
                        Button { model.panel = .detail(row) } label: {
                            HStack(alignment: .top) {
                                Text("[\(index + 1)]").font(.caption).foregroundStyle(Style.tint)
                                FactRow(row: row)
                            }
                        }.buttonStyle(.plain)
                    }
                }.paper()
            }
        }
    }
}
