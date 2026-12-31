import Foundation

struct Exchange: Identifiable, Codable, Hashable, Sendable {
    var id = UUID()
    var date = Date.now
    var question: String
    var answer: String
    var sources: [LibraryRecord]
    var parentID: UUID?
    var steps: [String]?
    var scope: [String]?
    var trace: [String]?
    var provider: String?
    var toolCount: Int?

    // Older saved exchanges predate the structured response metadata.
    var answerProvider: String {
        if let provider { return provider }
        switch trace?.first {
        case "MyFood · 直接查询": return "food_day"
        case "足迹 · 直接查询": return "track_day"
        case "行程 · 直接查询": return "travel_dates"
        default: return "model"
        }
    }

    var invalidReply: Bool {
        AssistantReply.hasToolMarkup(answer) || (steps ?? []).contains(where: AssistantReply.hasToolMarkup)
    }
    var displayAnswer: String { invalidReply ? "这次查询没有完成，请重新提问。" : answer }

    // A saved answer may contain names matched on the phone. Do not replay
    // those contacts in automatic history searches or model context.
    var includesDeviceContacts: Bool { sources.contains { $0.source == "deviceBirthdays" } }

    var replyText: String {
        if invalidReply { return displayAnswer }
        let list = (steps ?? []).enumerated().map { "\($0.offset + 1). \($0.element)" }
        return ([answer] + list).joined(separator: "\n")
    }
}

struct Workspace: Codable, Sendable {
    var plans = [Plan]()
    var notes = [LibraryRecord]()
    var history = [Exchange]()
    var updated: Date?

    // 只沿用户正在追问的分支回看。旧版本的独立问答没有父节点。
    func thread(endingAt id: UUID?) -> [Exchange] {
        var result = [Exchange]()
        var cursor = id
        for item in history where item.id == cursor {
            result.append(item)
            cursor = item.parentID
            if cursor == nil { break }
        }
        return result.reversed()
    }

    func context(endingAt id: UUID?) -> [Exchange] {
        let branch = thread(endingAt: id)
        return Array(branch.suffix(4))
    }

    var localRecords: [LibraryRecord] {
        var rows = notes + plans.map(\.reference)
        for turn in history where !turn.invalidReply && !turn.includesDeviceContacts {
            let id = turn.id.uuidString
            rows.append(LibraryRecord(id: id, source: "history", category: "conversation",
                             text: "问：\(turn.question)\n答：\(turn.replyText)",
                             ts: Int64(turn.date.timeIntervalSince1970 * 1000)))
        }
        return rows
    }
}

struct AssistantReply: Sendable {
    let answer: String
    let steps: [String]

    static func hasToolMarkup(_ text: String) -> Bool {
        guard text.contains("<") || text.contains("＜") else { return false }
        let pattern = #"(?i)<\s*/?\s*(?:\|+\s*DSML\b|(?:tool_calls?|function_calls?|invoke|parameter)(?:[\s>]|$))"#
        return text.precomposedStringWithCompatibilityMapping.range(of: pattern, options: .regularExpression) != nil
    }

    init(_ content: String) {
        struct Payload: Decodable {
            let answer: String
            let steps: [String]?
        }
        let json = content.hasPrefix("```") && content.hasSuffix("```") ?
            content.components(separatedBy: "\n").dropFirst().dropLast().joined(separator: "\n") : content
        guard let payload = try? JSONDecoder().decode(Payload.self, from: Data(json.utf8)) else {
            answer = content
            steps = []
            return
        }
        answer = payload.answer.trimmingCharacters(in: .whitespacesAndNewlines)
        var seen = Set<String>()
        steps = Array((payload.steps ?? []).map {
            $0.trimmingCharacters(in: .whitespacesAndNewlines)
        }.filter {
            !$0.isEmpty && $0.count <= 80 && !$0.contains("\n") && seen.insert($0).inserted
        }.prefix(4))
    }
}

enum Conversation {
    static func messages(_ turns: [Exchange], question: String) -> [[String: String]] {
        var messages = [[String: String]]()
        for turn in turns {
            messages.append(["role": "user", "content": String(turn.question.prefix(1200))])
            let reply = turn.includesDeviceContacts ? "已在手机上核对生日，名单仅保留在本机。" : turn.replyText
            messages.append(["role": "assistant", "content": String(reply.prefix(1200))])
        }
        messages.append(["role": "user", "content": question])
        return messages
    }
}
