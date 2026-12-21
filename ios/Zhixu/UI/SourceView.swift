import SwiftUI

struct SourceView: View {
    @Environment(Assistant.self) private var model
    let source: String

    private var rows: [Fact] {
        switch source {
        case "local": model.state.notes
        case "tasks": model.openPlans.map(\.reference)
        default: model.facts.filter { $0.source == source }
        }
    }

    var body: some View {
        List {
            Section {
                Toggle("允许助理检索", isOn: Binding(get: { !model.state.excluded.contains(source) },
                                               set: { model.setAllowed($0, for: source) }))
                if source == "local" {
                    Button("新建随手记", systemImage: "plus") { model.panel = .note(.note("")) }
                } else if source == "tasks" {
                    Button("管理全部待办") { model.panel = .agenda }
                }
            } footer: { Text("关闭后不再用于新问题。以前的回答及引用可在问答历史中删除。") }
            Section(source == "tasks" ? "进行中" : "全部记录") {
                ForEach(rows) { row in
                    NavigationLink { RecordDetail(row: row) } label: { FactRow(row: row) }
                }
            }
        }
        .navigationTitle(Fact.label(source))
        .toolbar { Button("关闭") { model.panel = nil } }
    }
}
