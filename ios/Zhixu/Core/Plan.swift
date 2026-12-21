import Foundation

struct Plan: Identifiable, Codable, Hashable, Sendable {
    var id = UUID()
    var title: String
    var due: Date?
    var done = false
    var notify = false

    var reference: Fact {
        let timing = due.map { $0.formatted(date: .numeric, time: .shortened) } ?? "未定日期"
        return Fact(id: id.uuidString, source: "tasks", category: "task", key: id.uuidString,
                    fact: (done ? "已完成" : "待办") + " · " + timing + " · " + title,
                    ts: Int64((due ?? Date.now).timeIntervalSince1970 * 1000))
    }

    private static func number(_ value: Substring) -> Int? {
        if let result = Int(value) { return result }
        if value == "半" { return 30 }
        let digit: [Character: Int] = ["零":0, "〇":0, "一":1, "二":2, "两":2, "三":3, "四":4, "五":5,
                                       "六":6, "七":7, "八":8, "九":9]
        if let tens = value.firstIndex(of: "十") {
            let high = value[..<tens], low = value[value.index(after: tens)...]
            guard high.count <= 1, low.count <= 1 else { return nil }
            return (high.first.flatMap { digit[$0] } ?? 1) * 10 + (low.first.flatMap { digit[$0] } ?? 0)
        }
        return Int(value.compactMap { digit[$0].map(String.init) }.joined())
    }

    static func parse(_ text: String, now: Date = .now, calendar: Calendar = .current) -> Plan? {
        let pattern = #"(提醒我|帮我记个待办|添加待办|新建待办|待办[:： ]|记得提醒我)"#
        guard let marker = text.range(of: pattern, options: .regularExpression) else { return nil }
        var title = text
        title.removeSubrange(marker)
        let day = text.contains("后天") ? 2 : (text.contains("明天") || text.contains("明早") || text.contains("明晚")) ? 1 : 0
        var hours = 9
        var minutes = 0
        let time = #"(凌晨|清晨|早上|上午|中午|下午|晚上|晚间)?\s*(\d{1,2}|[零〇一二两三四五六七八九十]{1,3})\s*[:：点时]\s*(半|\d{1,2}|[零〇一二两三四五六七八九十]{1,3})?分?"#
        let match = try? NSRegularExpression(pattern: time).firstMatch(in: title, range: NSRange(title.startIndex..., in: title))
        if let match, let hr = Range(match.range(at: 2), in: title) {
            hours = number(title[hr]) ?? 24
            if let ms = Range(match.range(at: 3), in: title) {
                minutes = number(title[ms]) ?? 60
            }
            if ["下午","晚上","晚间","中午","明晚"].contains(where: { text.contains($0) }), hours < 12 { hours += 12 }
            if text.contains("凌晨"), hours == 12 { hours = 0 }
        }
        var due: Date?
        if (match != nil || day > 0 || text.contains("今天")), hours < 24, minutes < 60 {
            let base = calendar.date(byAdding: .day, value: day, to: now) ?? now
            due = calendar.date(bySettingHour: hours, minute: minutes, second: 0, of: base)
            if let timeSlot = due, timeSlot < now, day == 0, !text.contains("今天") {
                due = calendar.date(byAdding: .day, value: 1, to: timeSlot)
            }
            if let match, let range = Range(match.range, in: title) { title.removeSubrange(range) }
            title = title.replacingOccurrences(of: "今天|明天|后天|明早|明晚", with: "", options: .regularExpression)
        }
        let cleaned = title.trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: "，。:：")))
        return Plan(title: cleaned, due: due, notify: due != nil && text.contains("提醒"))
    }
}
