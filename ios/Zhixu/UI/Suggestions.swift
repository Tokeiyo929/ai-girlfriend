import SwiftUI

struct Suggestions: View {
    @Environment(Assistant.self) private var model

    private var prompts: [(String, String)] {
        var rows = [("sun.horizon", "结合我的待办，今天先做什么？")]
        let sources = Set(model.sources).subtracting(model.state.excluded)
        if sources.contains("myfood") { rows.append(("fork.knife", "对比我的回购评价，晚餐吃什么？")) }
        if sources.contains("track") { rows.append(("map", "回顾我最近去过的地方")) }
        if !model.state.history.isEmpty && !model.state.excluded.contains("history") {
            rows.append(("clock", "之前聊过哪些计划？对照待办看看还有什么没做"))
        }
        if model.area == .ask && !sources.isEmpty { rows.append(("text.book.closed", "从最近的记录里整理一份个人简报")) }
        if !model.state.notes.isEmpty { rows.append(("pencil", "总结最近的随手记")) }
        return rows
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("可以问知序").font(.headline)
            ForEach(prompts, id: \.1) { icon, title in
                Button { model.submit(title) } label: {
                    HStack {
                        Image(systemName: icon).frame(width: 24).foregroundStyle(Style.tint)
                        Text(title).multilineTextAlignment(.leading)
                        Spacer()
                        Image(systemName: "arrow.up.right").foregroundStyle(.secondary)
                    }.frame(minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(.plain).disabled(model.working)
            }
        }.paper()
    }
}
