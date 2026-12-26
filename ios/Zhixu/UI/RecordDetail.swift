import SwiftUI

struct RecordDetail: View {
    @Environment(Assistant.self) private var model
    let row: LibraryRecord

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                if row.ts > 0 { Text(row.date, format: .dateTime.year().month().day().hour().minute()).foregroundStyle(.secondary) }
                Text(row.text).lineSpacing(5).textSelection(.enabled)
                if row.source == "track", let url = row.place?.mapURL {
                    Link(destination: url) { Label("在地图中查看附近位置", systemImage: "map") }
                }
                Divider()
                if let note = model.state.notes.first(where: { $0.id == row.id }) {
                    Button("编辑随手记", systemImage: "pencil") { model.panel = .note(note) }
                }
                if let plan = model.state.plans.first(where: { $0.id.uuidString == row.id }) {
                    Button("编辑待办", systemImage: "pencil") { model.panel = .plan(plan) }
                }
                if !model.state.excluded.contains(row.source) {
                    Button("结合这条资料提问", systemImage: "sparkle") {
                        model.panel = nil
                        model.draft = "根据这条记录，有哪些值得注意的地方？"
                        model.selectFragments(record: row)
                    }.buttonStyle(.borderedProminent).disabled(model.working)
                }
            }.padding(22).frame(maxWidth: .infinity, alignment: .leading)
        }
        .navigationTitle(LibraryRecord.label(row.source)).navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("关闭") { model.panel = nil } }
    }
}
