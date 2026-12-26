import SwiftUI

struct Composer: View {
    @Environment(Assistant.self) private var model
    @FocusState private var focused: Bool

    var body: some View {
        @Bindable var model = model
        if let row = model.reference {
            HStack {
                Label(String(row.text.prefix(100)), systemImage: "quote.opening").lineLimit(1)
                Spacer()
                Button("移除引用", systemImage: "xmark.circle.fill") { model.stop() }.labelStyle(.iconOnly)
            }.font(.subheadline).foregroundStyle(.secondary).padding(.horizontal, 8)
        }
        HStack(alignment: .bottom) {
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
        .padding(.leading, 16).padding(.trailing, 6).padding(.vertical, 6)
        .background(Style.paper, in: .rect(cornerRadius: 22))
        .overlay { RoundedRectangle(cornerRadius: 22).stroke(Style.tint.opacity(0.25)) }
    }
}
