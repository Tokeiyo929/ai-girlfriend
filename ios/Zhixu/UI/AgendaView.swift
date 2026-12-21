import SwiftUI

struct AgendaView: View {
    @Environment(Assistant.self) private var model

    var body: some View {
        List {
            Section("进行中") {
                ForEach(model.openPlans) { plan in PlanRow(plan: plan) }
                Button("新建待办", systemImage: "plus") { model.panel = .plan(Plan(title: "")) }
            }
            let finished = model.state.plans.filter(\.done)
            if !finished.isEmpty {
                Section("已完成") {
                    ForEach(finished) { plan in PlanRow(plan: plan) }
                }
            }
        }
        .navigationTitle("全部待办")
        .toolbar { Button("关闭") { model.panel = nil } }
    }
}
