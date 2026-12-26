import SwiftUI

struct PlanEditor: View {
    @Environment(Assistant.self) private var model
    @State var plan: Plan
    @State private var deleting = false
    @State private var saving = false

    var body: some View {
        let existing = model.state.plans.contains { $0.id == plan.id }
        let invalid = plan.notify && (plan.due ?? .distantPast) < Date.now.addingTimeInterval(1)
        Form {
            Section {
                TextField("要做什么？", text: $plan.title, axis: .vertical).lineLimit(2...8)
                Toggle("设置时间", isOn: Binding(get: { plan.due != nil }, set: {
                    plan.due = $0 ? .now.addingTimeInterval(3600) : nil
                    if !$0 { plan.notify = false }
                }))
                if let date = plan.due {
                    DatePicker("时间", selection: Binding(get: { plan.due ?? date }, set: { plan.due = $0 }))
                    if !plan.done { Toggle("到时通知我", isOn: $plan.notify) }
                    if !plan.done && plan.notify {
                        Toggle("未完成时，一小时后再提醒", isOn: Binding(
                            get: { plan.followUp == true }, set: { plan.followUp = $0 }))
                    }
                    if invalid { Text("请将提醒设在未来。").foregroundStyle(.red) }
                }
            } footer: { Text("待办保存在本机。开启提醒后，知序会申请通知权限。") }
            if existing {
                if let turn = model.state.history.first(where: { $0.id == plan.exchangeID }) {
                    Button("回到相关对话", systemImage: "bubble.left.and.bubble.right") {
                        model.stop()
                        model.answer = turn
                        model.area = .ask
                        model.panel = nil
                        model.draft = ""
                    }
                }
                Button("删除待办", role: .destructive) { deleting = true }
                    .confirmationDialog("确定删除这项待办？", isPresented: $deleting) {
                        Button("删除", role: .destructive) { model.deletePlan(plan); model.panel = nil }
                    }
            }
        }
        .navigationTitle(existing ? "编辑待办" : "新建待办").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("取消") { model.panel = nil } }
            ToolbarItem(placement: .confirmationAction) {
                Button("保存") {
                    saving = true
                    plan.title = plan.title.trimmingCharacters(in: .whitespacesAndNewlines)
                    Task { await model.savePlan(plan) }
                }.disabled(plan.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || invalid)
            }
        }.disabled(saving).interactiveDismissDisabled(saving)
    }
}
