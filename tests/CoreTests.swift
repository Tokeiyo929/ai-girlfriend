import Foundation

@main
struct CoreTests {
    static func main() throws {
        let calendar = Calendar.current
        let now = Date(timeIntervalSince1970: 1750514400)
        let plan = Plan.parse("明天下午3点半提醒我开会", now: now)!
        precondition(plan.title == "开会" && plan.notify)
        precondition(calendar.component(.hour, from: plan.due!) == 15)
        precondition(calendar.component(.minute, from: plan.due!) == 30)
        precondition(calendar.isDate(plan.due!, inSameDayAs: calendar.date(byAdding: .day, value: 1, to: now)!))
        precondition(Plan.parse("今天有什么安排") == nil)
        precondition(Plan.parse("添加待办 取快递")?.due == nil)
        precondition(Plan.parse("明早 9 点提醒我开会")?.title == "开会")
        let evening = Plan.parse("明晚八点二十分提醒我打电话")!
        precondition(evening.title == "打电话" && calendar.component(.hour, from: evening.due!) == 20)
        precondition(calendar.component(.minute, from: evening.due!) == 20)
        precondition(Plan.parse("下午两点半提醒我取件")?.title == "取件")
        let row = Fact(id: "1", source: "myfood", category: "food", key: "food:a", fact: "酸汤鱼", ts: 3000)
        let old = Fact(id: "2", source: "myfood", category: "food", key: "food:a", fact: "旧口味", ts: 1000)
        let notes = (1...20).map { Fact.note("想法 \($0)") }
        precondition(Fact.current([old,row,row]) == [row])
        precondition(Lookup.references(for: "吃什么", in: [row] + notes) == [row])
        precondition(Lookup.references(for: "随手记", in: notes).count == 8)
        precondition(Lookup.references(for: "本月吃什么", in: [row]).isEmpty)
        precondition(Workspace().excluded.contains("contactapp"))
        print("Core checks passed")
    }
}
