import Foundation

struct Fact: Codable, Identifiable, Hashable, Sendable {
    let id: String
    let source: String
    let category: String
    let key: String
    let fact: String
    let ts: Int64
    var created_at: Int64?
    var date: Date { Date(timeIntervalSince1970: Double(ts) / 1000) }

    static func note(_ text: String, id: String = UUID().uuidString) -> Self {
        Fact(id: id, source: "local", category: "note", key: id, fact: text,
             ts: Int64(Date.now.timeIntervalSince1970 * 1000))
    }

    static func current(_ rows: [Self]) -> [Self] {
        var seen = Set<String>()
        return rows.sorted {
            if $0.ts != $1.ts { return $0.ts > $1.ts }
            if $0.created_at != $1.created_at { return ($0.created_at ?? 0) > ($1.created_at ?? 0) }
            return $0.id > $1.id
        }.filter { row in
            let key = row.key.isEmpty ? row.id : row.key
            return !row.fact.isEmpty && seen.insert(row.source + "\0" + key).inserted
        }
    }

    static func label(_ source: String) -> String {
        switch source {
        case "myfood": "MyFood"
        case "contactapp": "联系人"
        case "friendsapp": "朋友"
        case "track": "足迹"
        case "travelarticles": "游记"
        case "outfitscorer": "衣橱"
        case "blog": "博客"
        case "resume": "履历"
        case "local": "随手记"
        case "tasks": "待办"
        default: source
        }
    }

    static func icon(_ source: String) -> String {
        switch source {
        case "myfood": "fork.knife"
        case "contactapp": "person.crop.rectangle"
        case "friendsapp": "person.2"
        case "track": "map"
        case "travelarticles": "airplane"
        case "outfitscorer": "tshirt"
        case "blog": "doc.richtext"
        case "resume": "briefcase"
        case "local": "square.and.pencil"
        case "tasks": "checkmark.circle"
        default: "tray"
        }
    }
}
