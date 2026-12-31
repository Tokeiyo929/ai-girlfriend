import Foundation

struct TrackPlace: Codable, Hashable, Sendable {
    let label: String
    let lat: Double
    let lng: Double

    var isValid: Bool { !label.isEmpty && (-90...90).contains(lat) && (-180...180).contains(lng) }
    var mapURL: URL? {
        guard isValid else { return nil }
        return URL(string: "https://maps.apple.com/?ll=\(lat),\(lng)&q=\(lat),\(lng)")
    }
}

struct LibraryRecord: Codable, Identifiable, Hashable, Sendable {
    let id: String
    let source: String
    let category: String
    let text: String
    let ts: Int64
    var isMemory: Bool?
    var place: TrackPlace?
    var date: Date { Date(timeIntervalSince1970: Double(ts) / 1000) }

    static func note(_ text: String, id: String = UUID().uuidString, remember: Bool = false) -> Self {
        LibraryRecord(id: id, source: "local", category: "note", text: text,
             ts: Int64(Date.now.timeIntervalSince1970 * 1000), isMemory: remember ? true : nil)
    }

    static func label(_ source: String) -> String {
        switch source {
        case "myfood": "MyFood"
        case "contactapp": "联系人"
        case "friendsapp": "朋友"
        case "deviceBirthdays": "iPhone 通讯录"
        case "track": "足迹"
        case "travelarticles": "游记"
        case "outfitscorer": "衣橱"
        case "blog": "博客"
        case "resume": "履历"
        case "local": "随手记"
        case "tasks": "待办"
        case "history": "问答历史"
        default: source
        }
    }

    static func icon(_ source: String) -> String {
        switch source {
        case "myfood": "fork.knife"
        case "contactapp": "person.crop.rectangle"
        case "friendsapp": "person.2"
        case "deviceBirthdays": "birthday.cake"
        case "track": "map"
        case "travelarticles": "airplane"
        case "outfitscorer": "tshirt"
        case "blog": "doc.richtext"
        case "resume": "briefcase"
        case "local": "square.and.pencil"
        case "tasks": "checkmark.circle"
        case "history": "clock.arrow.circlepath"
        default: "tray"
        }
    }
}

extension LibraryRecord {
    private enum Legacy: String, CodingKey { case fact }

    // 旧版随手记和问答引用只在解码时兼容原始字段名。
    init(from decoder: Decoder) throws {
        let data = try decoder.container(keyedBy: CodingKeys.self)
        id = try data.decode(String.self, forKey: .id)
        source = try data.decode(String.self, forKey: .source)
        category = try data.decode(String.self, forKey: .category)
        ts = try data.decode(Int64.self, forKey: .ts)
        isMemory = try data.decodeIfPresent(Bool.self, forKey: .isMemory)
        place = try data.decodeIfPresent(TrackPlace.self, forKey: .place)
        text = try data.decodeIfPresent(String.self, forKey: .text)
            ?? decoder.container(keyedBy: Legacy.self).decode(String.self, forKey: .fact)
    }
}
