import SwiftUI

struct RootView: View {
    @Environment(Assistant.self) private var model

    var body: some View {
        @Bindable var model = model
        Group {
            if model.ready {
                TabView(selection: $model.area) {
                    NavigationStack { TodayView() }
                        .tabItem { Label("今日", systemImage: "sun.horizon.fill") }
                        .tag(Assistant.Area.today)
                    NavigationStack { AskView() }
                        .tabItem { Label("助理", systemImage: "sparkle") }
                        .tag(Assistant.Area.ask)
                    NavigationStack { LibraryView() }
                        .tabItem { Label("资料库", systemImage: "square.stack.3d.up.fill") }
                        .tag(Assistant.Area.library)
                }
            } else {
                ProgressView("正在打开知序")
            }
        }
        .sheet(item: $model.panel) { panel in
            NavigationStack {
                switch panel {
                case .plan(let plan): PlanEditor(plan: plan)
                case .note(let note): NoteEditor(note: note)
                case .connect: ConnectView()
                case .detail(let record): RecordDetail(row: record)
                case .source(let key): SourceView(source: key)
                case .agenda: AgendaView()
                case .history: HistoryView()
                }
            }
            .tint(Style.tint)
        }
        .alert("知序", isPresented: Binding(get: { model.error != nil }, set: { if !$0 { model.error = nil } })) {
            if !model.ready { Button("重试") { Task { await model.start() } } }
            Button("知道了", role: .cancel) {}
        } message: { Text(model.error ?? "") }
    }
}
