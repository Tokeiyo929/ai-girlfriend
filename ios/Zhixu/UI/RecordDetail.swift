import SwiftUI

struct RecordDetail: View {
    @Environment(Assistant.self) private var model
    let row: Fact

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                Text(row.date, format: .dateTime.year().month().day().hour().minute()).foregroundStyle(.secondary)
                Text(row.fact).lineSpacing(5).textSelection(.enabled)
                Divider()
                if let note = model.state.notes.first(where: { $0.id == row.id }) {
                    Button("编辑随手记", systemImage: "pencil") { model.panel = .note(note) }
                }
                if let plan = model.state.plans.first(where: { $0.id.uuidString == row.id }) {
                    Button("编辑待办", systemImage: "pencil") { model.panel = .plan(plan) }
                }
                if !model.state.excluded.contains(row.source) {
                    Button("结合这条资料提问", systemImage: "sparkle") {
                        model.stop()
                        model.panel = nil
                        model.area = .ask
                        model.answer = nil
                        model.draft = "根据这条记录，有哪些值得注意的地方？"
                        model.review = model.draft
                        model.candidates = [row]
                    }.buttonStyle(.borderedProminent).disabled(model.working)
                }
            }.padding(22).frame(maxWidth: .infinity, alignment: .leading)
        }
        .navigationTitle(Fact.label(row.source)).navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("关闭") { model.panel = nil } }
    }
}
