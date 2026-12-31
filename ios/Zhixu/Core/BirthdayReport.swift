import Foundation

struct BirthdayReport: Decodable, Sendable {
    struct Match: Decodable, Sendable {
        let name: String
        let date: String
        let ref: Int
    }

    struct Person: Sendable {
        let name: String
        let month: Int
        let day: Int
        var lunar = false
        var leapMonth = false
    }

    struct Device: Sendable {
        var people: [Person] = []
        var notice: String?
    }

    let from: String
    let through: String
    let today: String
    let items: [Match]
    let dated: Int
    let warnings: [String]

    // Interpret the server's ISO dates as civil days. Each day has both a
    // Gregorian and Chinese month/day key, including the lunar leap-month flag.
    private struct Key: Hashable {
        let month: Int
        let day: Int
        let lunar: Bool
        let leap: Bool
    }

    private func calendarDays() -> [Key: String] {
        let iso = DateFormatter()
        iso.locale = Locale(identifier: "en_US_POSIX")
        iso.timeZone = TimeZone(secondsFromGMT: 0)
        iso.dateFormat = "yyyy-MM-dd"
        guard var date = iso.date(from: from), let end = iso.date(from: through) else { return [:] }
        var solar = Calendar(identifier: .gregorian)
        var lunar = Calendar(identifier: .chinese)
        solar.timeZone = iso.timeZone
        lunar.timeZone = iso.timeZone
        var days = [Key: String]()
        for _ in 0..<90 {
            if date > end { break }
            let stamp = iso.string(from: date)
            for calendar in [solar, lunar] {
                let parts = calendar.dateComponents([.month, .day, .isLeapMonth], from: date)
                guard let month = parts.month, let day = parts.day else { continue }
                days[Key(month: month, day: day, lunar: calendar.identifier == .chinese,
                         leap: parts.isLeapMonth == true)] = stamp
            }
            date.addTimeInterval(86400)
        }
        return days
    }

    func merge(_ device: Device, into item: inout Exchange) {
        let days = calendarDays()
        var matches = items
        var seen = Set(items.map { $0.date + "|" + $0.name })
        for person in device.people {
            let key = Key(month: person.month, day: person.day, lunar: person.lunar, leap: person.leapMonth)
            guard let date = days[key], seen.insert(date + "|" + person.name).inserted else { continue }
            let label = person.lunar ? "农历" + (person.leapMonth ? "闰" : "") : ""
            let text = "\(person.name) · \(label)\(person.month)月\(person.day)日生日"
            item.sources.append(LibraryRecord(id: UUID().uuidString, source: "deviceBirthdays",
                                              category: "birthday", text: text, ts: 0))
            matches.append(Match(name: person.name, date: date, ref: item.sources.count))
        }
        matches.sort { $0.date == $1.date ? $0.ref < $1.ref : $0.date < $1.date }
        let range = from == through ? from : "\(from) 至 \(through)"
        var lines = [range]
        for match in matches {
            let day = match.date == today ? "今天" : match.date
            lines.append("\(day) · \(match.name) [\(match.ref)]")
        }
        if matches.isEmpty {
            if dated + device.people.count == 0 {
                lines.append("可查资料里缺少生日月日，无法确认谁过生日。可以说「记住小林的生日是3月8日」。")
            } else {
                lines.append("已记录的生日中，这段时间没有匹配项。")
            }
        }
        lines.append(contentsOf: warnings)
        if let notice = device.notice { lines.append(notice) }
        item.answer = lines.joined(separator: "\n")
        item.trace?.append("iPhone 通讯录 · 有生日月日 \(device.people.count) 条")
        if let notice = device.notice { item.trace?.append(notice) }
        item.scope?.append("deviceBirthdays")
    }
}
