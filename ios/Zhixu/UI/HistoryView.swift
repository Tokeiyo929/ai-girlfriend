import SwiftUI

struct HistoryView: View {
    @Environment(Assistant.self) private var model

    var body: some View {
        List {
            ForEach(model.state.history) { item in
                Button {
                    model.stop()
                    model.answer = item
                    model.area = .ask
                    model.draft = ""
                    model.panel = nil
                } label: {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(item.question).font(.headline).lineLimit(2)
                        Text(item.displayAnswer).font(.subheadline).lineLimit(2)
                        Text(item.date, style: .date).font(.caption).foregroundStyle(.secondary)
                    }
                }.buttonStyle(.plain)
            }.onDelete { indices in
                if indices.contains(where: { model.state.history[$0].id == model.answer?.id }) { model.answer = nil }
                model.state.history.remove(atOffsets: indices)
                model.persist()
            }
        }
        .overlay { if model.state.history.isEmpty { ContentUnavailableView("还没有问答", systemImage: "clock") } }
        .navigationTitle("问答历史")
        .toolbar { Button("关闭") { model.panel = nil } }
    }
}
