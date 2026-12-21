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
        } else if url.path == "/profile" {
            let ts = Int64(Date.now.timeIntervalSince1970 * 1000)
            let rows = [
                Fact(id: "1", source: "myfood", category: "food", key: "food:a", fact: "喜欢清淡的家常菜，常做番茄炒蛋和清蒸鱼。", ts: ts),
                Fact(id: "2", source: "contactapp", category: "contact", key: "x", fact: "晚餐吃什么 · 不应上传", ts: ts),
                Fact(id: "3", source: "track", category: "travel", key: "y", fact: "沿江散步", ts: ts),
                Fact(id: "4", source: "myfood", category: "food", key: "food:b", fact: "晚餐想多吃绿叶蔬菜。", ts: ts-2000)
            ]
            data = try! JSONSerialization.data(withJSONObject: ["ok":true, "model":true, "count":rows.count,
                "facts":try! JSONSerialization.jsonObject(with: JSONEncoder().encode(rows))])
        } else {
            precondition(url.path == "/chatv2")
            let stream = request.httpBodyStream ?? InputStream(data: request.httpBody ?? Data())
            stream.open()
            var buffer = [UInt8](repeating: 0, count: 16000)
            let count = stream.read(&buffer, maxLength: buffer.count)
            stream.close()
            precondition(count > 0)
            let body = String(decoding: buffer.prefix(count), as: UTF8.self)
            precondition(body.contains("清蒸鱼") && !body.contains("不应上传") && !body.contains("绿叶蔬菜"))
            data = Data(#"{"choices":[{"message":{"content":"今晚可以做清蒸鱼，配一碗米饭。你偏好清淡家常菜，清蒸鱼也是你常做的一道 [1]。\n\n如果时间紧，换成番茄炒蛋也合适。"}}]}"#.utf8)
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
        await capture("welcome")
        app.connect()
        await capture("connect")
        let phone = "+8613000000000"
        await app.sendCode(to: phone)
        precondition(app.sentTo == phone && app.resendAt > .now)
        await app.sync(code: "111111", phone: phone)
        precondition(!app.hasAccess && app.connectionError != nil)
        await app.sync(code: "012345", phone: phone)
        precondition(app.facts.count == 4 && app.hasAccess)
        try? await Task.sleep(for: .seconds(1))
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
        app.panel = .note(.note("周末去河边散步，记得带相机。"))
        await capture("note")
        app.saveNote("周末去河边散步，记得带相机。", id: "note1")
        app.submit("晚餐吃什么？")
        while app.working { try? await Task.sleep(for: .milliseconds(50)) }
        precondition(app.candidates.count == 2)
        app.omitted.insert("4")
        await capture("review")
        app.send()
        while app.working { try? await Task.sleep(for: .milliseconds(50)) }
        precondition(app.answer?.sources.count == 1 && app.state.history.count == 1)
        await capture("answer")
        app.panel = .history
        await capture("history")
        app.panel = nil
        app.area = .today
        await capture("dark")
        app.submit("晚餐吃什么？")
        app.stop()
        await app.disconnect()
        precondition(app.facts.isEmpty && app.state.history.isEmpty && app.review == nil && !app.hasAccess)
        precondition(app.openPlans.count == 2 && app.state.notes.count == 1)
        await capture("done")
    }
}
#endif
