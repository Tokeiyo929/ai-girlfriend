import SwiftUI

struct AskView: View {
    @Environment(Assistant.self) private var model

    var body: some View {
        @Bindable var model = model
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if model.working {
                    Text(model.draft).font(.title2.bold())
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else if !model.fullAccess {
                    VStack(alignment: .leading, spacing: 14) {
                        Text("本次问题").font(.headline)
                        TextField("输入问题", text: $model.draft, axis: .vertical).lineLimit(1...6)
                    }.paper()
                    VStack(alignment: .leading, spacing: 14) {
                        HStack {
                            Text("发送给 DeepSeek").font(.headline)
                            Spacer()
                            Text("已选 \(model.selected.count) 条").foregroundStyle(.secondary).font(.caption)
                        }
                        Text("仅发送问题和勾选的内容，每条最多 1200 字，不带上文，不调用工具。")
                            .font(.subheadline).foregroundStyle(.secondary)
                        if model.directoryUnavailable {
                            Text("当前服务仅支持手选问答。服务更新后，在资料库刷新目录即可启用查库。")
                                .font(.subheadline).foregroundStyle(.secondary)
                        }
                        ForEach(model.candidates) { row in
                            Divider()
                            HStack(spacing: 14) {
                                Button(model.omitted.contains(row.id) ? "选中" : "取消选择",
                                       systemImage: model.omitted.contains(row.id) ? "circle" : "checkmark.circle.fill") {
                                    if !model.omitted.insert(row.id).inserted { model.omitted.remove(row.id) }
                                }.labelStyle(.iconOnly).font(.title2).frame(minHeight: 44)
                                Button { model.panel = .detail(row) } label: { RecordRow(row: row) }.buttonStyle(.plain)
                            }
                        }
                    }.paper()
                } else if let item = model.answer {
                    AnswerView(item: item)
                } else {
                    VStack(alignment: .leading, spacing: 12) {
                        Image(systemName: "sparkles").font(.largeTitle).foregroundStyle(Style.tint)
                        Text("有什么我能帮忙的？").font(.title2.bold())
                        Text("我能查你的记录、对比不同时间的变化，也能接着之前的对话帮你安排下一步。")
                            .foregroundStyle(.secondary)
                    }.padding(.vertical)
                    Suggestions()
                }
            }.padding(18)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom) {
            Group {
                if model.working {
                    HStack {
                        ProgressView()
                        Text(model.fullAccess ? "正在查资料、整理回答…" : "正在处理…")
                        Spacer()
                        Button("停止") { model.stop(keepSelection: true) }
                    }
                } else if !model.fullAccess {
                    HStack {
                        Button(model.directoryUnavailable ? "返回" : "改用助理查库") { model.stop() }
                        Spacer()
                        Button("发送") { model.send() }
                            .buttonStyle(.borderedProminent)
                            .disabled(model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                } else { Composer() }
            }.padding(.horizontal, 18).padding(.vertical, 10).background(.regularMaterial)
        }
        .background(Style.canvas)
        .navigationTitle("知序").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button("问答历史", systemImage: "clock.arrow.circlepath") { model.panel = .history }.disabled(model.working)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button("新问题", systemImage: "plus") { model.stop(); model.answer = nil; model.draft = "" }
            }
        }
    }
}

struct ScopeReview: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(Assistant.self) private var model

    var body: some View {
        let excluded = model.state.excluded
        let turns = model.area == .ask ? model.context : []
        VStack(alignment: .leading, spacing: 14) {
            Label(excluded.isEmpty ? "查询全部资料" : "查询已开启的资料", systemImage: "magnifyingglass")
                .font(.headline)
            Text("DeepSeek 可按需多次查询业务原表，包括已接入的联系人、朋友、轨迹明细。")
            if !excluded.isEmpty {
                Text("已关闭：" + excluded.sorted().map(LibraryRecord.label).joined(separator: "、"))
            }
            if !turns.isEmpty {
                DisclosureGroup("接着聊 · 最近 \(turns.count) 轮") {
                    ForEach(turns) { item in
                        VStack(alignment: .leading, spacing: 5) {
                            Text(String(item.question.prefix(1200))).bold()
                            Text(String(item.replyText.prefix(1200)))
                        }.frame(maxWidth: .infinity, alignment: .leading).padding(.top, 8)
                    }
                }
            }
            Text("直接提问时，已开启的本机随手记、待办和问答历史会发给个人数据服务。模型会收到问题、上文、资料目录、近期偏好和工具结果。")
                .foregroundStyle(.secondary)
            Button("手选本机资料") {
                dismiss()
                model.selectFragments()
            }.buttonStyle(.borderedProminent)
        }.font(.subheadline).paper()
    }
}
