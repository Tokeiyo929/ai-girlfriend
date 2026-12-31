import Foundation

struct Bridge: Sendable {
    let session: URLSession
    static let host = "https://aigf.tuqingyu.xyz"

    struct Table: Decodable, Sendable, Identifiable {
        let table: String
        let source: String
        var id: String { table }
    }

    struct Directory: Decodable, Sendable {
        let tables: [Table]
        let model: Bool
    }

    struct Page: Decodable, Sendable {
        let records: [LibraryRecord]
        let next: Int?
    }

    enum Failure: LocalizedError {
        case unauthorized, malformed, unavailable(Int), empty, invalidReply, missing, rejected, throttled(Int), smsUnavailable
        var errorDescription: String? {
            switch self {
            case .unauthorized: "登录已失效，请重新登录。"
            case .rejected: "手机号或验证码有误，或验证码已失效。"
            case .throttled(let wait): wait > 60 ? "今天的短信已达上限，请稍后再试。" : "请在 \(wait) 秒后重新获取。"
            case .smsUnavailable: "短信服务暂不可用，请稍后重试。"
            case .malformed: "服务返回的数据不完整，已保留本机内容。"
            case .unavailable(let code): "服务暂时不可用（\(code)），请稍后重试。"
            case .empty: "没有收到正文，请重试。"
            case .invalidReply: "这次查询没有完成，问题已保留，请再试一次。"
            case .missing: "请先在资料库连接个人数据服务。"
            }
        }
    }

    private func request(_ path: String, pin: String? = nil, body: Data? = nil) async throws -> Data {
        guard let url = URL(string: Self.host + path) else { throw Failure.malformed }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 125)
        if let pin {
            guard !pin.isEmpty else { throw Failure.missing }
            if pin.hasPrefix("session:") {
                req.setValue("Bearer " + pin.dropFirst(8), forHTTPHeaderField: "Authorization")
            } else {
                req.setValue(pin, forHTTPHeaderField: "X-Pin")
            }
        }
        if let body {
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = body
        }
        let (data, response) = try await session.data(for: req)
        try Task.checkCancellation()
        guard let http = response as? HTTPURLResponse else { throw Failure.malformed }
        switch http.statusCode {
        case 200..<300: return data
        case 401, 403: throw pin == nil ? Failure.rejected : Failure.unauthorized
        case 429 where path == "/auth/send":
            struct Retry: Decodable { let retryAfter: Int }
            let retry = try? JSONDecoder().decode(Retry.self, from: data)
            throw Failure.throttled(retry?.retryAfter ?? 60)
        case 502 where path == "/assistant":
            if (try? JSONDecoder().decode(AgentError.self, from: data))?.error == "invalid tool response" {
                throw Failure.invalidReply
            }
            throw Failure.unavailable(502)
        case 503 where pin == nil: throw Failure.smsUnavailable
        default: throw Failure.unavailable(http.statusCode)
        }
    }

    private struct AgentError: Decodable { let error: String }

    func usesSMS() async throws -> Bool {
        struct Status: Decodable { let sms: Bool }
        do {
            let data = try await request("/auth/status")
            return try JSONDecoder().decode(Status.self, from: data).sms
        } catch Failure.unavailable(404) {
            return false
        }
    }

    func sendCode(phone: String) async throws {
        let body = try JSONEncoder().encode(["phone": phone])
        let data = try await request("/auth/send", body: body)
        struct Sent: Decodable { let ok: Bool }
        guard try JSONDecoder().decode(Sent.self, from: data).ok else { throw Failure.smsUnavailable }
    }

    func login(phone: String, code: String) async throws -> String {
        struct Session: Decodable { let token: String }
        let body = try JSONEncoder().encode(["phone": phone, "code": code])
        let data = try await request("/auth/verify", body: body)
        let token = try JSONDecoder().decode(Session.self, from: data).token
        guard token.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else { throw Failure.malformed }
        return "session:" + token
    }

    func logout(_ value: String) async throws {
        guard value.hasPrefix("session:") else { return }
        _ = try await request("/auth/logout", pin: value, body: Data("{}".utf8))
    }

    func directory(pin: String) async throws -> Directory {
        let data = try await request("/sources", pin: pin)
        return try JSONDecoder().decode(Directory.self, from: data)
    }

    func page(table: String, query: String, offset: Int, pin: String) async throws -> Page {
        struct Filter: Encodable {
            let table: String
            let contains: String?
            let offset: Int
        }
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let filter = Filter(table: table, contains: term.isEmpty ? nil : term, offset: offset)
        let data = try await request("/records", pin: pin, body: JSONEncoder().encode(filter))
        return try JSONDecoder().decode(Page.self, from: data)
    }

    func ask(_ text: String, context: [Exchange], workspace: Workspace, reference: LibraryRecord?, pin: String) async throws -> Exchange {
        struct Query: Encodable {
            let allSources: Bool
            let excluded: Set<String>
            let local: [LibraryRecord]
            let reference: LibraryRecord?
            let timeZone: String
            let messages: [[String: String]]
        }
        struct Result: Decodable {
            let content: String
            let sources: [LibraryRecord]
            let scope: [String]
            let trace: [String]
            let provider: String?
            let toolCount: Int?
            let birthdays: BirthdayReport?
        }
        let query = Query(allSources: true, excluded: [], local: workspace.localRecords, reference: reference,
                          timeZone: TimeZone.current.identifier, messages: Conversation.messages(context, question: text))
        let data = try await request("/assistant", pin: pin, body: JSONEncoder().encode(query))
        let result = try JSONDecoder().decode(Result.self, from: data)
        let reply = AssistantReply(result.content)
        guard !reply.answer.isEmpty else { throw Failure.empty }
        guard !AssistantReply.hasToolMarkup(reply.answer),
              !reply.steps.contains(where: AssistantReply.hasToolMarkup) else { throw Failure.invalidReply }
        var scope = Set(result.scope)
        for turn in context { scope.formUnion(turn.scope ?? turn.sources.map(\.source)) }
        var item = Exchange(question: text, answer: reply.answer, sources: result.sources,
                            parentID: context.last?.id, steps: reply.steps, scope: scope.sorted(), trace: result.trace,
                            provider: result.provider, toolCount: result.toolCount)
        if item.answerProvider == "birthdays", let report = result.birthdays {
            try Task.checkCancellation()
            let device = await DeviceBirthdays.read()
            try Task.checkCancellation()
            report.merge(device, into: &item)
        } else if item.answerProvider == "track_day" {
            item.answer = await PlaceNames.resolve(reply.answer, sources: result.sources)
            try Task.checkCancellation()
        }
        return item
    }
}
