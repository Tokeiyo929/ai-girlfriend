import SwiftUI

struct PlanRow: View {
    @Environment(Assistant.self) private var model
    let plan: Plan
    @State private var changing = false

    var body: some View {
        HStack {
            Button(plan.done ? "恢复" : "完成", systemImage: plan.done ? "checkmark.circle.fill" : "circle") {
                changing = true
                Task {
                    var changed = plan
                    changed.done.toggle()
                    if changed.done { changed.notify = false }
                    await model.savePlan(changed)
                    changing = false
                }
            }
            .disabled(changing).labelStyle(.iconOnly).buttonStyle(.borderless).font(.title2)
            .frame(width: 36, height: 44)
            Button {
                model.panel = .plan(plan)
            } label: {
                VStack(alignment: .leading, spacing: 4) {
                    Text(plan.title).strikethrough(plan.done).lineLimit(3).multilineTextAlignment(.leading)
                    if let due = plan.due {
                        HStack {
                            if plan.notify { Image(systemName: "bell.fill") }
                            Text(due, format: .dateTime.month().day().hour().minute())
                        }.font(.caption).foregroundStyle(!plan.done && due < .now ? Color.red : .secondary)
                    }
                }.frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
            }.buttonStyle(.plain)
        }
    }
}
