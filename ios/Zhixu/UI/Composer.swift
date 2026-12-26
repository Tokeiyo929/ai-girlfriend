import SwiftUI

struct Composer: View {
    @Environment(Assistant.self) private var model
    @FocusState private var focused: Bool
    @State private var showingScope = false

    var body: some View {
        @Bindable var model = model
        HStack(alignment: .bottom) {
            Button("资料范围", systemImage: "slider.horizontal.3") {
                focused = false
                showingScope = true
            }
            .labelStyle(.iconOnly).frame(width: 44, height: 44)
            TextField(model.area == .ask && !model.context.isEmpty ? "接着问知序…" : "问问题，或说“明早 9 点提醒我…”", text: $model.draft, axis: .vertical)
                .focused($focused)
                .lineLimit(1...5)
                .padding(.vertical, 11)
            Button("发送", systemImage: "arrow.up.circle.fill") {
                focused = false
                model.submit(model.draft)
            }
            .labelStyle(.iconOnly).font(.largeTitle)
            .frame(width: 44, height: 44)
            .disabled(model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .disabled(model.working)
        .padding(6)
        .background(Style.paper, in: .rect(cornerRadius: 22))
        .overlay { RoundedRectangle(cornerRadius: 22).stroke(Style.tint.opacity(0.25)) }
        .sheet(isPresented: $showingScope) {
            NavigationStack {
                ScrollView { ScopeReview().padding() }
                    .background(Style.canvas)
                    .navigationTitle("资料范围").navigationBarTitleDisplayMode(.inline)
                    .toolbar { Button("关闭") { showingScope = false } }
            }
            .presentationDetents([.medium, .large])
        }
    }
}
