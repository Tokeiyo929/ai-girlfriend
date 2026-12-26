import SwiftUI

struct TodayView: View {
    @Environment(Assistant.self) private var model

    private var greeting: String {
        switch Calendar.current.component(.hour, from: .now) {
        case 5..<11: "早上好"
        case 11..<14: "中午好"
        case 14..<18: "下午好"
        default: "晚上好"
        }
    }

    var body: some View {
        let plans = model.openPlans
        let today = plans.filter { $0.due.map { Calendar.current.isDateInToday($0) } ?? false }
        let overdue = plans.filter { ($0.due ?? .distantFuture) < .now }
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                VStack(alignment: .leading, spacing: 8) {
                    Text(Date.now, format: .dateTime.month().day().weekday(.wide)).font(.subheadline.weight(.medium))
                    Text(greeting).font(.largeTitle.bold())
                    Text(overdue.isEmpty ? (today.isEmpty ? "今天还没有定时安排" : "今天有 \(today.count) 项安排") :
                         "今日 \(today.count) 项 · 逾期 \(overdue.count) 项")
                        .font(.callout)
                }
                .foregroundStyle(Color(red: 0.28, green: 0.15, blue: 0.09))
                .padding(.leading, 22).padding(.trailing, 90).padding(.top, 22).padding(.bottom, 68)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background { Sunrise() }
                .clipShape(.rect(cornerRadius: 26))

                VStack(spacing: 12) {
                    if model.working || model.reference != nil {
                        Button(model.working ? "查看回答进度" : "继续提问", systemImage: "arrow.right.circle") {
                            model.area = .ask
                        }.frame(minHeight: 44)
                    } else {
                        Composer()
                    }
                    HStack(spacing: 12) {
                        Button("随手记", systemImage: "square.and.pencil") { model.panel = .note(.note("")) }
                            .frame(maxWidth: .infinity)
                        Divider().frame(height: 18)
                        Button("加提醒", systemImage: "bell.badge") {
                            model.panel = .plan(Plan(title: "", due: .now.addingTimeInterval(3600), notify: true))
                        }.frame(maxWidth: .infinity)
                    }.font(.subheadline.weight(.medium)).frame(minHeight: 40)
                }
                VStack(spacing: 12) {
                    HStack {
                        Text(overdue.isEmpty ? "待办" : "有 \(overdue.count) 件事需要跟进").font(.title3.bold())
                        Spacer()
                        Button("全部 \(model.state.plans.count)  ›") { model.panel = .agenda }
                            .font(.subheadline)
                    }
                    if plans.isEmpty {
                        Button("添加待办", systemImage: "plus.circle") { model.panel = .plan(Plan(title: "")) }
                            .frame(maxWidth: .infinity, alignment: .leading).frame(minHeight: 44)
                    }
                    ForEach(plans.prefix(3)) { item in
                        Divider()
                        PlanRow(plan: item)
                        if overdue.first?.id == item.id {
                            Button("一小时后提醒我", systemImage: "clock.arrow.circlepath") {
                                var next = item
                                next.notify = true
                                next.due = Date.now.addingTimeInterval(3600)
                                model.panel = .plan(next)
                            }.font(.subheadline)
                        }
                    }
                }.paper()
                if !model.hasAccess {
                    Button { model.connect() } label: {
                        HStack(spacing: 14) {
                            Image(systemName: "link.circle.fill").font(.title).foregroundStyle(Style.tint)
                            VStack(alignment: .leading, spacing: 5) {
                                Text("连接我的数据").font(.headline)
                                Text("用 MyFood、足迹和更多资料生成个人回顾。")
                                    .foregroundStyle(.secondary).font(.subheadline)
                            }
                            Spacer()
                            Image(systemName: "chevron.right").font(.caption.bold())
                        }.paper()
                    }.buttonStyle(.plain)
                } else if model.reference == nil {
                    Suggestions()
                }
            }.padding(18)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Style.canvas)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .navigationBar)
    }
}
