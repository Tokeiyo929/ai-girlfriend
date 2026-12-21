import SwiftUI

struct AskView: View {
    @Environment(Assistant.self) private var model

    var body: some View {
        @Bindable var model = model
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if model.review != nil {
                    VStack(alignment: .leading, spacing: 14) {
                        Text("本次问题").font(.headline)
                        TextField("输入问题", text: $model.draft, axis: .vertical).lineLimit(1...6)
                            .disabled(model.working)
                        if model.review != model.draft {
                            Button("按新问题重新检索") { model.submit(model.draft) }
                        }
                    }.paper()
                    VStack(alignment: .leading, spacing: 14) {
                        HStack {
                            Text("发送给 DeepSeek").font(.headline)
                            Spacer()
                            Text("已选 \(model.selected.count) 条").foregroundStyle(.secondary).font(.caption)
                        }
                        Text(model.candidates.isEmpty ? "没有匹配的资料。确认后只发送问题。" : "仅发送问题和勾选的资料，每条最多 1,200 字。点正文可查看原文。")
                            .font(.subheadline).foregroundStyle(.secondary)
                        ForEach(model.candidates) { row in
                            Divider()
                            HStack(spacing: 14) {
                                Button(model.omitted.contains(row.id) ? "选中" : "取消选择",
                                       systemImage: model.omitted.contains(row.id) ? "circle" : "checkmark.circle.fill") {
                                    if !model.omitted.insert(row.id).inserted { model.omitted.remove(row.id) }
                                }.labelStyle(.iconOnly).font(.title2).frame(minHeight: 44)
                                Button { model.panel = .detail(row) } label: { FactRow(row: row) }.buttonStyle(.plain)
                            }.disabled(model.working)
                        }
                    }.paper()
                } else if model.working {
                    ProgressView("正在本机查找相关资料…").paper()
                } else if let item = model.answer {
                    AnswerView(item: item)
                } else {
                    VStack(alignment: .leading, spacing: 12) {
                        Image(systemName: "sparkles").font(.largeTitle).foregroundStyle(Style.tint)
                        Text("有什么我能帮忙的？").font(.title2.bold())
                        Text("可以问我，也可以输入“记下……”或“提醒我……”。发给模型前，你能先检查引用的资料。")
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
                        Text(model.review != nil ? "正在整理回答…" : "正在检索…")
                        Spacer()
                        Button("停止") { model.stop() }
                    }
                } else if model.review != nil {
                    HStack {
                        Button("返回修改") { model.stop() }
                        Spacer()
                        Button(model.hasAccess ? "确认发送" : "连接我的数据") { model.send() }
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
