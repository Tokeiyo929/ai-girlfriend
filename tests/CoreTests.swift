import Foundation

@main
struct CoreTests {
    static func main() throws {
        try checkBirthdays()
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
        let old = Data(#"{"id":"1","source":"myfood","category":"food","key":"food:a","fact":"酸汤鱼","ts":3000}"#.utf8)
        let row = try JSONDecoder().decode(LibraryRecord.self, from: old)
        precondition(row.text == "酸汤鱼")
        let updated = try JSONEncoder().encode(row)
        let restored = try JSONDecoder().decode(LibraryRecord.self, from: updated)
        precondition(row == restored && !String(decoding: updated, as: UTF8.self).contains("fact"))
        let location = Data(#"{"id":"track:1","source":"track","category":"track_points","text":"区域 A","ts":5000,"place":{"lat":20.1,"lng":100.5,"label":"区域 A"}}"#.utf8)
        let visit = try JSONDecoder().decode(LibraryRecord.self, from: location)
        precondition(visit.place?.mapURL?.host == "maps.apple.com")
        precondition(TrackPlace(label: "区域 B", lat: 91, lng: 100).mapURL == nil)
        let saved = try JSONDecoder().decode(LibraryRecord.self, from: JSONEncoder().encode(visit))
        precondition(saved == visit)
        var state = Workspace()
        let prior = Exchange(question: "行程", answer: "旧回答", sources: [], trace: ["行程 · 直接查询"])
        precondition(prior.answerProvider == "travel_dates" && prior.toolCount == nil)
        let route = Exchange(question: "行程", answer: "新回答", sources: [], trace: ["说明", "行程", "足迹"],
                             provider: "travel_dates", toolCount: 1)
        let decodedRoute = try JSONDecoder().decode(Exchange.self, from: JSONEncoder().encode(route))
        precondition(decodedRoute.answerProvider == "travel_dates" && decodedRoute.toolCount == 1)
        let reply = AssistantReply(#"{"answer":" 好的 ","steps":["去买菜","去买菜"," ","做饭"]}"#)
        precondition(reply.answer == "好的" && reply.steps == ["去买菜","做饭"])
        precondition(AssistantReply("普通回答").steps.isEmpty)
        let bad = Exchange(question: "出行日期", answer: #"<｜｜DSML｜｜ calls><｜｜DSML｜｜ invoke name="search_history">"#, sources: [])
        precondition(bad.invalidReply && !bad.displayAnswer.contains("DSML"))
        precondition(AssistantReply.hasToolMarkup("<||DSML|| parameter"))
        precondition(!AssistantReply.hasToolMarkup("日期 < 2026-01-01"))
        precondition(!Conversation.messages([bad], question: "再查一下")[1]["content"]!.contains("DSML"))
        state.history = [bad]
        precondition(state.localRecords.isEmpty)
        let first = Exchange(question: "今天做什么", answer: reply.answer, sources: [row], steps: reply.steps)
        var action = Plan.parse("明早九点提醒我做第二项", now: now)!
        action.resolveStep(in: first, plans: [])
        precondition(action.title == "做饭" && action.exchangeID == first.id && action.notify)
        let other = Exchange(question: "其他话题", answer: "不串线", sources: [])
        let next = Exchange(question: "第二项呢", answer: "做饭", sources: [], parentID: first.id, scope: ["myfood"])
        state.history = [next, other, first]
        let turns = state.context(endingAt: next.id)
        precondition(turns == [first, next])
        let messages = Conversation.messages(turns, question: "然后呢")
        precondition(messages.map { $0["role"]! } == ["user","assistant","user","assistant","user"])
        precondition(messages[1]["content"]!.contains("2. 做饭"))
        state.notes = [.note("不吃辣", remember: true)]
        state.plans = [Plan(title: "取菜", done: true)]
        precondition(state.localRecords.count == 5)
        var oldWorkspace = try JSONSerialization.jsonObject(with: JSONEncoder().encode(state)) as! [String: Any]
        oldWorkspace["sourcePolicyVersion"] = 2
        oldWorkspace["excluded"] = ["track", "travelarticles", "myfood", "history", "local", "tasks"]
        let migrated = try JSONDecoder().decode(Workspace.self, from: JSONSerialization.data(withJSONObject: oldWorkspace))
        precondition(migrated.context(endingAt: next.id).count == 2 && migrated.localRecords.count == 5)
        let encoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(migrated)) as! [String: Any]
        precondition(encoded["excluded"] == nil && encoded["sourcePolicyVersion"] == nil)
        var follow = Plan(title: "买鱼", due: now, notify: true, followUp: true)
        precondition(follow.followUpDate == now.addingTimeInterval(3600))
        follow.done = true
        precondition(follow.followUpDate == nil)
        let legacy = try JSONDecoder().decode(Workspace.self, from: Data(#"{"plans":[],"notes":[],"history":[],"excluded":["friendsapp","contactapp"]}"#.utf8))
        precondition(legacy.history.isEmpty)
        print("Core checks passed")
    }

    static func checkBirthdays() throws {
        let json = #"{"today":"2026-12-31","from":"2026-12-31","through":"2027-01-29","items":[{"name":"小张","date":"2027-01-03","ref":1}],"dated":1,"warnings":[]}"#
        let report = try JSONDecoder().decode(BirthdayReport.self, from: Data(json.utf8))
        let source = LibraryRecord(id: "1", source: "local", category: "birthday", text: "小张生日1月3日", ts: 0)
        var turn = Exchange(question: "最近有谁过生日吗", answer: "", sources: [source],
                            scope: ["local"], trace: ["生日"], provider: "birthdays", toolCount: 1)
        let device = BirthdayReport.Device(people: [
            .init(name: "小张", month: 1, day: 3),
            .init(name: "阿林", month: 12, day: 31),
            .init(name: "阿乔", month: 1, day: 29),
            .init(name: "阿秋", month: 1, day: 30)
        ], notice: "只核对了部分联系人。")
        report.merge(device, into: &turn)
        precondition(turn.answer.contains("今天 · 阿林 [2]\n2027-01-03 · 小张 [1]\n2027-01-29 · 阿乔 [3]"))
        precondition(turn.answer.contains("部分联系人") && !turn.answer.contains("阿秋"))
        precondition(turn.sources.count == 3 && turn.includesDeviceContacts)
        var workspace = Workspace()
        workspace.history = [turn]
        precondition(workspace.localRecords.isEmpty)
        let followUp = Conversation.messages([turn], question: "那下个月呢")
        precondition(followUp[0]["content"] == turn.question && !followUp[1]["content"]!.contains("阿林"))
        let festival = BirthdayReport(from: "2026-02-17", through: "2026-02-17", today: "2026-02-17",
                                      items: [], dated: 0, warnings: [])
        var lunar = Exchange(question: "今天谁生日", answer: "", sources: [])
        festival.merge(.init(people: [.init(name: "阿杰", month: 1, day: 1, lunar: true),
                                      .init(name: "闰月", month: 1, day: 1, lunar: true, leapMonth: true)]), into: &lunar)
        precondition(lunar.sources.count == 1 && lunar.answer.contains("阿杰"))
        var denied = Exchange(question: "今天谁生日", answer: "", sources: [])
        festival.merge(.init(notice: "未获通讯录权限"), into: &denied)
        precondition(denied.answer.contains("缺少生日月日") && denied.answer.contains("未获通讯录权限"))
    }
}
