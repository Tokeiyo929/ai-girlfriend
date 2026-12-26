#if DEBUG
import SwiftUI

private final class Fixture: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        let url = request.url!
        let token = String(repeating: "a", count: 64)
        precondition(request.value(forHTTPHeaderField: "X-Pin") == nil)
        var status = 200
        if !url.path.hasPrefix("/auth/") {
            precondition(request.value(forHTTPHeaderField: "Authorization") == "Bearer " + token)
        }
        var data: Data
        if url.path == "/auth/status" {
            data = Data(#"{"sms":true}"#.utf8)
        } else if url.path == "/auth/send" || url.path == "/auth/logout" {
            data = Data(#"{"ok":true}"#.utf8)
        } else if url.path == "/auth/verify" {
            let stream = request.httpBodyStream ?? InputStream(data: request.httpBody ?? Data())
            stream.open()
            var buf = [UInt8](repeating: 0, count: 512)
            let count = stream.read(&buf, maxLength: buf.count)
            stream.close()
            precondition(count > 0)
            let input = try! JSONDecoder().decode([String:String].self, from: Data(buf.prefix(count)))
            if input["code"] != "012345" { status = 401 }
            data = try! JSONEncoder().encode(["token": token])
        } else if url.path == "/sources" {
            data = Data(#"{"model":true,"tables":[{"table":"foods","source":"myfood"},{"table":"contacts","source":"contactapp"},{"table":"track_points","source":"track"}]}"#.utf8)
        } else if url.path == "/records" {
            data = Data(#"{"records":[{"id":"foods:1","source":"myfood","category":"foods","text":"清蒸鱼","ts":0}]}"#.utf8)
        } else {
            precondition(url.path == "/assistant" || url.path == "/chatv2")
            let stream = request.httpBodyStream ?? InputStream(data: request.httpBody ?? Data())
            stream.open()
            var buffer = [UInt8](repeating: 0, count: 16000)
            let count = stream.read(&buffer, maxLength: buffer.count)
            stream.close()
            precondition(count > 0)
            let body = String(decoding: buffer.prefix(count), as: UTF8.self)
            if url.path == "/assistant" {
                let query = try! JSONSerialization.jsonObject(with: Data(buffer.prefix(count))) as! [String: Any]
                let messages = query["messages"] as! [[String: String]]
                precondition(query["allSources"] as? Bool == true && (query["excluded"] as! [String]).isEmpty)
                precondition(body.contains("带相机") && body.contains("整理出行清单"))
                if messages.count == 1 {
                    precondition(!body.contains("清蒸鱼"))
                } else {
                    precondition(messages.count == 3 && messages[1]["role"] == "assistant")
                    precondition(messages[1]["content"]!.contains("买鱼"))
                }
                data = Data(#"{"content":"{\"answer\":\"今晚可以做清蒸鱼 [1]。\",\"steps\":[\"买鱼\",\"准备配菜\"]}","sources":[{"id":"1","source":"myfood","category":"food","text":"喜欢清淡的家常菜，常做清蒸鱼。","ts":1750514400000}],"scope":["myfood","contactapp","tasks","local"],"trace":["可查 7 条","搜索 · 命中 2 条"]}"#.utf8)
            } else {
                precondition(body.contains("带相机") && !body.contains("整理出行清单") && !body.contains("清蒸鱼"))
                data = Data(#"{"choices":[{"message":{"content":"清蒸鱼 [1]。"}}]}"#.utf8)
            }
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }
}

@MainActor
enum TestDriver {
    static var enabled: Bool { ProcessInfo.processInfo.arguments.contains("-autoSmoke") }

    static func model() -> Assistant {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [Fixture.self]
        return Assistant(session: URLSession(configuration: config),
                         vault: Vault(folder: URL.temporaryDirectory.appending(path: UUID().uuidString)), testing: true)
    }

    static func capture(_ screen: String) async {
        try? await Task.sleep(for: .seconds(1.1))
        let tmp = URL.temporaryDirectory
        try! Data().write(to: tmp.appending(path: "now-" + screen))
        for _ in 0..<600 {
            if FileManager.default.fileExists(atPath: tmp.appending(path: "ack-" + screen).path) { return }
            try? await Task.sleep(for: .milliseconds(100))
        }
        fatalError("screenshot timeout")
    }

    static func run(_ app: Assistant) async {
        precondition(app.ready && !app.hasAccess)
        let visit = LibraryRecord(id: "track:1", source: "track", category: "track_points", text: "足迹", ts: 0,
                                  place: TrackPlace(label: "区域 A", lat: 20, lng: 100))
        var lookups = 0
        let timeline = await PlaceNames.resolve("区域 A附近 [1]，又回到区域 A附近 [2]", sources: [visit, visit]) { _ in
            lookups += 1
            return "示例路"
        }
        precondition(lookups == 1 && timeline == "示例路附近 [1]，又回到示例路附近 [2]")
        let offline = await PlaceNames.resolve("区域 A附近 [1]", sources: [visit]) { _ in nil }
        precondition(offline == "区域 A附近 [1]")
        await capture("welcome")
        app.submit("取消这次提问")
        guard case .connect(true) = app.panel else { fatalError("missing login") }
        app.panel = nil
        app.area = .today
        app.connect()
        await capture("connect")
        let phone = "+8613000000000"
        await app.sendCode(to: phone)
        precondition(app.sentTo == phone && app.resendAt > .now)
        await app.sync(code: "111111", phone: phone)
        precondition(!app.hasAccess && app.connectionError != nil)
        await app.sync(code: "012345", phone: phone)
        precondition(app.tables.count == 3 && app.hasAccess)
        try? await Task.sleep(for: .seconds(1))
        precondition(!app.working && app.state.history.isEmpty && app.draft == "取消这次提问")
        app.draft = ""
        app.submit("明天下午3点提醒我整理出行清单")
        guard case .plan(var plan) = app.panel else { fatalError("missing plan") }
        await capture("plan")
        plan.notify = false
        await app.savePlan(plan)
        await app.savePlan(Plan(title: "准备周末的食材", due: .now.addingTimeInterval(600)))
        await capture("today")
        app.area = .library
        await capture("library")
        app.panel = .source("myfood")
        await capture("source")
        let page = try! await app.browse(table: "foods", query: "鱼", offset: 0)
        precondition(page.records.first?.text == "清蒸鱼")
        app.panel = .note(.note("周末去河边散步，记得带相机。"))
        await capture("note")
        app.saveNote("周末去河边散步，记得带相机。", id: "note1")
        app.area = .today
        app.submit("晚餐吃什么？")
        precondition(app.area == .ask && app.working && app.fullAccess && app.candidates.isEmpty)
        app.submit("重复点击")
        precondition(app.draft == "晚餐吃什么？")
        while app.working { try? await Task.sleep(for: .milliseconds(50)) }
        precondition(app.draft.isEmpty && app.answer?.question == "晚餐吃什么？")
        precondition(app.answer?.sources.count == 1 && app.state.history.count == 1)
        precondition(app.answer?.steps == ["买鱼", "准备配菜"])
        await capture("answer")
        let firstID = app.answer!.id
        app.submit("还要准备什么？")
        precondition(app.working)
        while app.working { try? await Task.sleep(for: .milliseconds(50)) }
        precondition(app.answer?.parentID == firstID && app.context.count == 2)
        app.draft = "晚餐吃什么？"
        app.selectFragments()
        precondition(!app.working && !app.fullAccess && app.candidates.count == 3)
        app.omitted.remove("note1")
        await capture("manual")
        app.send()
        while app.working { try? await Task.sleep(for: .milliseconds(50)) }
        precondition(app.fullAccess && app.answer?.parentID == nil && app.state.history.count == 3)
        app.panel = .history
        await capture("history")
        app.panel = nil
        app.area = .today
        await capture("dark")
        app.submit("晚餐吃什么？")
        app.stop()
        precondition(!app.working && app.draft == "晚餐吃什么？")
        await app.disconnect()
        precondition(app.tables.isEmpty && app.state.history.isEmpty && app.draft.isEmpty && !app.hasAccess)
        precondition(app.openPlans.count == 2 && app.state.notes.count == 1)
        app.selectFragments(record: app.state.notes[0])
        app.draft = "带什么？"
        app.send()
        guard case .connect(true) = app.panel else { fatalError("missing login for selection") }
        await app.sync(code: "012345", phone: phone)
        while app.working { try? await Task.sleep(for: .milliseconds(50)) }
        precondition(app.answer?.sources.map(\.id) == ["note1"] && app.state.history.count == 1)
        await app.disconnect()
        await capture("done")
    }
}
#endif
