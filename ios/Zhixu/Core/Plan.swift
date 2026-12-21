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

    static func parse(_ text: String, now: Date = .now, calendar: Calendar = .current) -> Plan? {
        let pattern = #"(提醒我|帮我记个待办|添加待办|新建待办|待办[:： ]|记得提醒我)"#
        guard let marker = text.range(of: pattern, options: .regularExpression) else { return nil }
        var title = text
        title.removeSubrange(marker)
        let day = text.contains("后天") ? 2 : (text.contains("明天") || text.contains("明早") || text.contains("明晚")) ? 1 : 0
        var hours = 9
        var minutes = 0
        let time = #"(凌晨|清晨|早上|上午|中午|下午|晚上|晚间)?\s*(\d{1,2})\s*(?:[:：点时])(\d{1,2}|半)?分?"#
        let match = try? NSRegularExpression(pattern: time).firstMatch(in: text, range: NSRange(text.startIndex..., in: text))
        if let match, let hr = Range(match.range(at: 2), in: text) {
            hours = Int(text[hr]) ?? 9
            if let ms = Range(match.range(at: 3), in: text) {
                minutes = text[ms] == "半" ? 30 : (Int(text[ms]) ?? 0)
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
            title = title.replacingOccurrences(of: time, with: "", options: .regularExpression)
                .replacingOccurrences(of: "今天|明天|后天|明早|明晚", with: "", options: .regularExpression)
        }
        let cleaned = title.trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: "，。:：")))
        return Plan(title: cleaned, due: due, notify: due != nil && text.contains("提醒"))
    }
}
