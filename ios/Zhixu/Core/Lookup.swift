import Foundation

enum Lookup {
    private static let topics = [
        ("food", ["美食","吃","餐厅","菜","口味","食材","餐馆","菜单"]),
        ("travel", ["去过","行程","去的","旅行","出行","足迹","游记","旅游","走过"]),
        ("work", ["履历","工作","经历","简历","项目"]),
        ("contact", ["联系","电话","通讯录","号码","生日"]),
        ("social", ["朋友","同学","认识","生日"]),
        ("style", ["穿","衣","搭配","鞋","裤","外套"]),
        ("blog", ["博客","写过","文章"]),
        ("note", ["笔记","随手记","记过","想法"]),
        ("task", ["安排","日程","计划","待办","提醒","要做","优先"])
    ]

    // 资料不交给远程向量库。先按日期和主题过滤，再用连续词组给候选打分。
    static func references(for question: String, in rows: [Fact], now: Date = .now) -> [Fact] {
        let query = String(question.lowercased().prefix(300))
        var categories = Set(topics.filter { topic in topic.1.contains { query.contains($0) } }.map(\.0))
        if categories.isEmpty && query.contains("今天") { categories.insert("task") }
        let music = ["歌","音乐","听过"].contains { query.contains($0) }
        let broad = ["总结","回顾","概览","近况","最近","关于我","了解我","简报"].contains { query.contains($0) }
        let tokens = query.components(separatedBy: .punctuationCharacters.union(.whitespacesAndNewlines))
        var pairs = Set<String>()
        for token in tokens where token.count > 1 {
            let chars = Array(token)
            for i in 1..<chars.count { pairs.insert(String(chars[(i - 1)...i])) }
        }
        let calendar = Calendar.current
        let days = query.contains("本周") ? calendar.dateInterval(of: .weekOfYear, for: now) :
            query.contains("本月") ? calendar.dateInterval(of: .month, for: now) :
            query.contains("上周") ? calendar.dateInterval(of: .weekOfYear, for: now.addingTimeInterval(-7 * 86400)) : nil
        let names = Set(rows.map(\.source)).filter { query.contains(Fact.label($0).lowercased()) }
        var hits = [(Int, Fact)]()
        for row in rows {
            if let days, !(days.start..<days.end).contains(row.date) { continue }
            let value = row.fact.lowercased()
            let match = pairs.reduce(0) { $0 + (value.contains($1) ? 6 : 0) }
            let byCategory = categories.contains(row.category)
            let byMusic = music && row.key.hasPrefix("music:")
            let byName = names.contains(row.source)
            let general = broad && categories.isEmpty && !music && !["contact","social"].contains(row.category)
            guard match > 0 || byCategory || byMusic || byName || general else { continue }
            var score = match + (byCategory ? 5 : 0) + (byMusic ? 12 : 0) + (byName ? 4 : 0)
            if row.source == "tasks", row.fact.hasPrefix("待办") { score += 8 }
            if row.key.hasPrefix("food:") && byCategory { score += 2 }
            hits.append((score, row))
        }
        hits.sort { $0.0 == $1.0 ? $0.1.ts > $1.1.ts : $0.0 > $1.0 }
        var picked = [Fact]()
        var sources = Set<String>()
        if broad && categories.isEmpty && names.isEmpty && !music {
            for (_, row) in hits where sources.insert(row.source).inserted {
                picked.append(row)
                if picked.count == 8 { return picked }
            }
        }
        for (_, row) in hits where !picked.contains(row) {
            picked.append(row)
            if picked.count == 8 { break }
        }
        return picked
    }
}
