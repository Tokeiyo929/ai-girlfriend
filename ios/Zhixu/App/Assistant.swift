import SwiftUI

@MainActor @Observable
final class Assistant {
    enum Area: Hashable { case today, ask, library }
    enum Panel: Identifiable {
        case connect, plan(Plan), note(Fact), detail(Fact), source(String), history, agenda
        var id: String {
            switch self {
            case .connect: "connect"
            case .plan(let plan): "plan-\(plan.id)"
            case .note(let note): "note-\(note.id)"
            case .detail(let fact): "detail-\(fact.id)"
            case .source(let source): "source-\(source)"
            case .history: "history"
            case .agenda: "agenda"
            }
        }
    }

    var area = Area.today
    var panel: Panel?
    var state = Workspace()
    private(set) var facts = [Fact]() {
        didSet { sourceCounts = facts.reduce(into: [:]) { $0[$1.source, default: 0] += 1 } }
    }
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
    var review: String?
    var candidates = [Fact]()
    var omitted = Set<String>()
    var answer: Exchange?
    private(set) var sourceCounts = [String: Int]()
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

    var selected: [Fact] { candidates.filter { !omitted.contains($0.id) } }
    var sources: [String] { sourceCounts.keys.sorted() }

    func start() async {
        do {
            if !testing { pin = AccessCode.read() ?? "" }
            hasAccess = !pin.isEmpty
            state = try await vault.load(Workspace.self, from: "workspace.json") ?? Workspace()
            if hasAccess { facts = try await vault.load([Fact].self, from: "profile.json") ?? [] }
            ready = true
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

    func connect() {
        connectionError = nil
        smsLogin = nil
        panel = .connect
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
                // 一次性验证码已核销。先保存会话，即使下载失败也能直接重试同步。
                if !testing { try AccessCode.save(value) }
                pin = value
                sentTo = nil
            } else {
                value = (code ?? pin).trimmingCharacters(in: .whitespacesAndNewlines)
            }
            let profile = try await bridge.profile(pin: value)
            let rows = await Task.detached { Fact.current(profile.facts) }.value
            try Task.checkCancellation()
            if !testing && phone == nil && code != nil { try AccessCode.save(value) }
            try await vault.cache(rows)
            let retry = !hasAccess && review != nil && !working
            if retry { stop() }
            pin = value
            hasAccess = true
            facts = rows
            state.updated = .now
            persist()
            if case .connect = panel { panel = nil }
            if retry { submit(draft) }
            if profile.model == false { error = "资料已同步，服务端尚未启用模型。" }
        } catch {
            if case Bridge.Failure.unauthorized = error, code == nil || phone != nil {
                expireSession()
                return
            }
            let message = (error as? Bridge.Failure)?.errorDescription ?? "连接未完成。请检查网络后重试，本机记录不受影响。"
            if case .connect = panel { connectionError = message } else { self.error = message }
        }
    }

    var canRetryProfile: Bool { !hasAccess && pin.hasPrefix("session:") }

    private func expireSession() {
        stop()
        hasAccess = false
        pin = ""
        facts = []
        answer = nil
        if !testing { try? AccessCode.save(nil) }
        connect()
    }

    func disconnect() async {
        guard !syncing else { return }
        syncing = true
        defer { syncing = false }
        do {
            stop()
            let old = pin
            try await vault.cache([])
            if !testing { try AccessCode.save(nil) }
            pin = ""
            draft = ""
            hasAccess = false
            facts = []
            answer = nil
            state.updated = nil
            state.history = []
            state.excluded = Workspace().excluded
            persist()
            do { try await bridge.logout(old) }
            catch Bridge.Failure.unauthorized { }
            catch { self.error = "已清除本机资料。网络未连通，下次登录会使旧会话失效。" }
        } catch { self.error = "清理未完成，请重试。" }
    }

    func setAllowed(_ allowed: Bool, for source: String) {
        stop()
        if allowed { state.excluded.remove(source) } else { state.excluded.insert(source) }
        persist()
    }

    func submit(_ input: String) {
        let question = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !question.isEmpty, !working else { return }
        if let plan = Plan.parse(question) {
            panel = .plan(plan)
            return
        }
        for prefix in ["记住","记一下","记下","随手记","笔记："] where question.hasPrefix(prefix) {
            let text = question.dropFirst(prefix.count).trimmingCharacters(in: .whitespaces.union(CharacterSet(charactersIn: "：:，")))
            panel = .note(.note(text))
            return
        }
        stop()
        area = .ask
        draft = question
        answer = nil
        let excluded = state.excluded
        let rows = facts + state.notes + openPlans.map(\.reference)
        working = true
        let current = generation
        job = Task {
            let matches = await Task.detached(priority: .userInitiated) {
                Lookup.references(for: question, in: rows.filter { !excluded.contains($0.source) })
            }.value
            guard current == generation else { return }
            working = false
            candidates = matches
            review = question
        }
    }

    func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard review != nil, !text.isEmpty, !working else { return }
        guard hasAccess else { connect(); return }
        working = true
        let current = generation
        let sources = selected
        job = Task {
            defer { if current == generation { working = false } }
            do {
                let response = try await bridge.answer(text, sources: sources, pin: pin)
                guard current == generation else { return }
                let item = Exchange(question: text, answer: response, sources: sources)
                answer = item
                state.history.insert(item, at: 0)
                state.history = Array(state.history.prefix(80))
                persist()
                draft = ""
                review = nil
                candidates = []
            } catch {
                if current == generation {
                    if case Bridge.Failure.unauthorized = error { expireSession(); return }
                    self.error = (error as? Bridge.Failure)?.errorDescription ?? "请求失败，请检查网络后重试。"
                }
            }
        }
    }

    func stop() {
        generation += 1
        job?.cancel()
        job = nil
        working = false
        review = nil
        omitted = []
        candidates = []
    }

    func saveNote(_ text: String, id: String) {
        if candidates.contains(where: { $0.id == id }) { stop() }
        state.notes.removeAll { $0.id == id }
        state.notes.insert(.note(text, id: id), at: 0)
        persist()
        panel = nil
        if review == nil && !working { draft = "" }
        area = .library
    }

    func savePlan(_ plan: Plan) async {
        var item = plan
        var failed = false
        do { try await Reminders.schedule(item) }
        catch { item.notify = false; Reminders.cancel(item.id); failed = true }
        if candidates.contains(where: { $0.id == item.id.uuidString }) { stop() }
        state.plans.removeAll { $0.id == item.id }
        state.plans.insert(item, at: 0)
        persist()
        if case .plan = panel {
            panel = nil
            if review == nil && !working { draft = "" }
            area = .today
        }
        if failed { error = "待办已保存，提醒未开启。请检查通知权限和提醒时间。" }
    }

    func deletePlan(_ plan: Plan) {
        Reminders.cancel(plan.id)
        if candidates.contains(where: { $0.id == plan.id.uuidString }) { stop() }
        state.plans.removeAll { $0.id == plan.id }
        persist()
    }
}
