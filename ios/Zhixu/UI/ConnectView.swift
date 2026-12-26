import SwiftUI

struct ConnectView: View {
    @Environment(Assistant.self) private var model
    @State private var code = ""
    @State private var phone = ""
    @FocusState private var typingCode: Bool

    private var number: String {
        var digits = phone.filter { $0.isASCII && $0.isNumber }
        if digits.count == 13 && digits.hasPrefix("86") { digits.removeFirst(2) }
        return digits.count == 11 && digits.hasPrefix("1") ? "+86" + digits : ""
    }

    var body: some View {
        Form {
            Section {
                Label("直接查询", systemImage: "arrow.down.circle")
                    .font(.headline)
                Text("登录只获取来源目录。浏览或提问时按需读取，不会修改原始数据。")
                Label("提问时的资料范围", systemImage: "slider.horizontal.3")
                    .font(.headline)
                Text("点发送或快捷问题会直接提问。默认可查询所有已开启的来源，包括联系人和朋友。已开启的本机随手记、待办和历史问答会发给个人数据服务，DeepSeek 可通过工具查询。也可在输入框左侧手选资料。")
                Text("回顾足迹时，iPhone 会用 Apple 的地理编码服务把近似坐标转为附近地名。").font(.footnote)
                if case .connect(true) = model.panel {
                    Text("登录成功后将直接发送本次问题。").font(.footnote.bold())
                }
            }
            Section {
                if model.canRetryConnection {
                    Text("验证已通过，来源目录尚未加载。")
                    Button("重试加载") { Task { await model.sync() } }
                } else if let sms = model.smsLogin {
                    if sms {
                        HStack {
                            Text("+86").foregroundStyle(.secondary)
                            TextField("手机号", text: $phone)
                                .textContentType(.telephoneNumber).keyboardType(.phonePad)
                                .onChange(of: number) { code = ""; model.connectionError = nil }
                        }
                        HStack {
                            TextField("6 位验证码", text: $code)
                                .textContentType(.oneTimeCode).keyboardType(.numberPad)
                                .focused($typingCode)
                                .onChange(of: code) {
                                    code = String(code.filter { $0.isASCII && $0.isNumber }.prefix(6))
                                }
                            TimelineView(.periodic(from: .now, by: 1)) { clock in
                                let wait = max(0, Int(ceil(model.resendAt.timeIntervalSince(clock.date))))
                                Button(wait > 60 ? "稍后再试" : wait > 0 ? "\(wait) 秒后重发" : "获取验证码") {
                                    code = ""
                                    Task {
                                        await model.sendCode(to: number)
                                        typingCode = model.sentTo == number
                                    }
                                }.buttonStyle(.borderless).disabled(number.isEmpty || wait > 0)
                            }
                        }
                        if model.sentTo == number && !number.isEmpty {
                            Text("验证码已发送，5 分钟内有效。").font(.footnote).foregroundStyle(.secondary)
                        }
                    } else {
                        SecureField("个人访问码", text: $code)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                    }
                    Button("登录") {
                        typingCode = false
                        Task { await model.sync(code: code, phone: sms ? number : nil) }
                    }.disabled(sms ? number.isEmpty || code.count != 6 :
                                  code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                } else if model.connectionError != nil {
                    Button("重试") { Task { await model.checkLoginMethod() } }
                } else {
                    ProgressView("正在检查登录方式")
                }
                if model.syncing { ProgressView("请稍候") }
                if let error = model.connectionError { Text(error).foregroundStyle(.red) }
            } header: { Text("aigf.tuqingyu.xyz") }
              footer: {
                  Text(model.smsLogin == true ? "仅限机主手机号登录。验证后，会话保存在本机钥匙串，下次自动登录。" :
                       "验证成功后，登录凭据保存在本机钥匙串。")
              }
        }
        .task { await model.checkLoginMethod() }
        .navigationTitle("连接我的数据")
        .toolbar { Button("取消") { model.panel = nil } }
        .disabled(model.syncing).interactiveDismissDisabled(model.syncing)
    }
}
