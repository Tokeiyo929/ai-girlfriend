import SwiftUI

struct ConnectView: View {
    @Environment(Assistant.self) private var model
    @State private var code = ""

    var body: some View {
        Form {
            Section {
                Label("只读同步", systemImage: "arrow.down.circle")
                    .font(.headline)
                Text("从个人数据服务下载资料，在本机检索。不会修改 MyFood 等来源。")
                Label("每次发送前确认", systemImage: "hand.raised")
                    .font(.headline)
                Text("只有确认发送时，问题和勾选的片段才会经服务交给 DeepSeek。联系人和朋友默认不参与检索。")
            }
            Section {
                SecureField("个人访问码", text: $code)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                if let error = model.connectionError { Text(error).foregroundStyle(.red) }
                Button {
                    Task { await model.sync(code: code) }
                } label: {
                    if model.syncing { ProgressView("正在连接") } else { Text("连接并同步") }
                }.disabled(code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            } header: { Text("aigf.tuqingyu.xyz") }
              footer: { Text("使用数据服务的访问码。验证成功后存入本机钥匙串。") }
        }
        .navigationTitle("连接我的数据")
        .toolbar { Button("取消") { model.panel = nil } }
        .disabled(model.syncing).interactiveDismissDisabled(model.syncing)
    }
}
