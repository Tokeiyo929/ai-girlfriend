import SwiftUI

@MainActor @Observable
final class Assistant {
    enum Area: Hashable { case today, ask, library }
    enum Panel: Identifiable {
        case connect(sendAfterLogin: Bool), plan(Plan), note(LibraryRecord), detail(LibraryRecord), source(String), history, agenda
        var id: String {
            switch self {
            case .connect: "connect"
            case .plan(let plan): "plan-\(plan.id)"
            case .note(let note): "note-\(note.id)"
            case .detail(let record): "detail-\(record.id)"
            case .source(let source): "source-\(source)"
            case .history: "history"
            case .agenda: "agenda"
            }
        }
    }

    var area = Area.today
    var panel: Panel?
    var state = Workspace()
    private(set) var tables = [Bridge.Table]()
    var ready = false
    var working = false
    var syncing = false
    var hasAccess = false
    var error: String?
    var connectionError: String?
    var smsLogin: Bool?
    var sentTo: String?
    var resendAt = Date.distantPast
    var draft = ""
    private(set) var reference: LibraryRecord?
    var answer: Exchange?
    private var generation = 0
    private var revision = 0
    private let vault: Vault
    private let bridge: Bridge
    private var job: Task<Void, Never>?
    private var pin = ""
    let testing: Bool

    init(session: URLSession = URLSession(configuration: .ephemeral), vault: Vault = Vault(), testing: Bool = false) {
        self.vault = vault
        self.bridge = Bridge(session: session)
        self.testing = testing
    }

    var openPlans: [Plan] {
        state.plans.filter { !$0.done }.sorted { ($0.due ?? .distantFuture) < ($1.due ?? .distantFuture) }
    }

    var sources: [String] { Set(tables.map(\.source)).sorted() }
    var context: [Exchange] { state.context(endingAt: answer?.id) }

    func start() async {
        do {
            if !testing { pin = AccessCode.read() ?? "" }
            hasAccess = !pin.isEmpty
            state = try await vault.load(Workspace.self, from: "workspace.json") ?? Workspace()
            try await vault.removeLegacyCache()
            ready = true
            if hasAccess { await sync() }
        } catch {
            self.error = "本机资料暂时无法读取。请解锁设备后重试，原文件已保留。"
        }
    }

    func persist() {
        revision += 1
        let version = revision
        let snapshot = state
        Task {
            do { try await vault.save(snapshot, revision: version) }
            catch { self.error = "本机写入失败，请检查可用空间。" }
        }
    }

    func connect(sendAfterLogin: Bool = false) {
        connectionError = nil
        smsLogin = nil
        panel = .connect(sendAfterLogin: sendAfterLogin)
    }

    func checkLoginMethod() async {
        connectionError = nil
        do { smsLogin = try await bridge.usesSMS() }
        catch { if !Task.isCancelled { connectionError = "无法获取登录方式，请检查网络。" } }
    }

    func sendCode(to phone: String) async {
        guard !syncing, resendAt <= .now else { return }
        syncing = true
        connectionError = nil
        defer { syncing = false }
        do {
            try await bridge.sendCode(phone: phone)
            sentTo = phone
            resendAt = .now.addingTimeInterval(60)
        } catch {
            if case Bridge.Failure.throttled(let wait) = error {
                resendAt = .now.addingTimeInterval(Double(wait))
            }
            connectionError = (error as? Bridge.Failure)?.errorDescription ?? "发送失败，请检查网络。"
        }
    }

    func sync(code: String? = nil, phone: String? = nil) async {
        guard !syncing else { return }
        syncing = true
        connectionError = nil
        defer { syncing = false }
        do {
            let value: String
            if let phone, let code {
                value = try await bridge.login(phone: phone, code: code)
                // 一次性验证码已核销。先保存会话，即使目录加载失败也能直接重试。
                if !testing { try AccessCode.save(value) }
                pin = value
                sentTo = nil
            } else {
                value = (code ?? pin).trimmingCharacters(in: .whitespacesAndNewlines)
            }
            let directory = try await bridge.directory(pin: value)
            try Task.checkCancellation()
            if !testing && phone == nil && code != nil { try AccessCode.save(value) }
            pin = value
            hasAccess = true
            tables = directory.tables
            state.updated = .now
            persist()
            if case .connect(let sendAfterLogin) = panel {
                panel = nil
                if sendAfterLogin { send() }
            }
            if directory.model == false { error = "目录已加载，服务端尚未启用模型。" }
        } catch {
            if case Bridge.Failure.unauthorized = error, code == nil || phone != nil {
                expireSession()
                return
            }
            let message = (error as? Bridge.Failure)?.errorDescription ?? "连接未完成。请检查网络后重试，本机记录不受影响。"
            if case .connect = panel { connectionError = message } else { self.error = message }
        }
    }

    var canRetryConnection: Bool { !hasAccess && pin.hasPrefix("session:") }

    private func expireSession(resumeQuestion: Bool = false) {
        stop(keepReference: resumeQuestion)
        hasAccess = false
        pin = ""
        tables = []
        if !resumeQuestion { answer = nil }
        if !testing { try? AccessCode.save(nil) }
        connect(sendAfterLogin: resumeQuestion)
    }

    func disconnect() async {
        guard !syncing else { return }
        syncing = true
        defer { syncing = false }
        do {
            stop()
            let old = pin
            if !testing { try AccessCode.save(nil) }
            pin = ""
            draft = ""
            hasAccess = false
            tables = []
            answer = nil
            state.updated = nil
            state.history = []
            persist()
            do { try await bridge.logout(old) }
            catch Bridge.Failure.unauthorized { }
            catch { self.error = "已清除本机资料。网络未连通，下次登录会使旧会话失效。" }
        } catch { self.error = "清理未完成，请重试。" }
    }

    func askAbout(_ row: LibraryRecord) {
        guard !working else { return }
        stop()
        panel = nil
        area = .ask
        answer = nil
        reference = row
        draft = "结合这条资料，有哪些值得注意的地方？"
    }

    func submit(_ input: String) {
        let question = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !question.isEmpty, !working else { return }
        if var plan = Plan.parse(question) {
            if area == .ask, let turn = context.last { plan.resolveStep(in: turn, plans: state.plans) }
            panel = .plan(plan)
            return
        }
        for prefix in ["记住","记一下","记下","随手记","笔记："] where question.hasPrefix(prefix) {
            let text = question.dropFirst(prefix.count).trimmingCharacters(in: .whitespaces.union(CharacterSet(charactersIn: "：:，")))
            panel = .note(.note(text, remember: prefix == "记住"))
            return
        }
        stop(keepReference: input == draft)
        if area != .ask { answer = nil }
        area = .ask
        draft = question
        send()
    }

    func browse(table: String, query: String, offset: Int) async throws -> Bridge.Page {
        guard hasAccess else { throw Bridge.Failure.missing }
        do { return try await bridge.page(table: table, query: query, offset: offset, pin: pin) }
        catch Bridge.Failure.unauthorized {
            expireSession()
            throw Bridge.Failure.unauthorized
        }
    }

    private func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !working else { return }
        guard hasAccess else { connect(sendAfterLogin: true); return }
        working = true
        let current = generation
        let record = reference
        let workspace = state
        let turns = context
        job = Task {
            guard current == generation else { return }
            defer { if current == generation { working = false } }
            do {
                let item = try await bridge.ask(text, context: turns, workspace: workspace, reference: record, pin: pin)
                guard current == generation else { return }
                answer = item
                state.history.insert(item, at: 0)
                state.history = Array(state.history.prefix(80))
                persist()
                draft = ""
                reference = nil
            } catch {
                if current == generation {
                    if case Bridge.Failure.unauthorized = error { expireSession(resumeQuestion: true); return }
                    self.error = (error as? Bridge.Failure)?.errorDescription ?? "请求失败，请检查网络后重试。"
                }
            }
        }
    }

    func stop(keepReference: Bool = false) {
        generation += 1
        job?.cancel()
        job = nil
        working = false
        if !keepReference { reference = nil }
    }

    func saveNote(_ text: String, id: String, remember: Bool = false) {
        if reference?.id == id { stop() }
        state.notes.removeAll { $0.id == id }
        state.notes.insert(.note(text, id: id, remember: remember), at: 0)
        persist()
        panel = nil
        if reference == nil && !working { draft = "" }
        area = .library
    }

    func savePlan(_ plan: Plan) async {
        var item = plan
        var failed = false
        do { try await Reminders.schedule(item) }
        catch { item.notify = false; Reminders.cancel(item.id); failed = true }
        if reference?.id == item.id.uuidString { stop() }
        state.plans.removeAll { $0.id == item.id }
        state.plans.insert(item, at: 0)
        persist()
        if case .plan = panel {
            panel = nil
            if reference == nil && !working { draft = "" }
            if item.exchangeID == nil { area = .today }
        }
        if failed { error = "待办已保存，提醒未开启。请检查通知权限和提醒时间。" }
    }

    func deletePlan(_ plan: Plan) {
        Reminders.cancel(plan.id)
        if reference?.id == plan.id.uuidString { stop() }
        state.plans.removeAll { $0.id == plan.id }
        persist()
    }
}
