import SwiftUI

struct AskView: View {
    @Environment(Assistant.self) private var model

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if model.working {
                    Text(model.draft).font(.title2.bold())
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else if let item = model.answer {
                    AnswerView(item: item)
                } else {
                    VStack(alignment: .leading, spacing: 12) {
                        Image(systemName: "sparkles").font(.largeTitle).foregroundStyle(Style.tint)
                        Text("有什么我能帮忙的？").font(.title2.bold())
                        Text("我能查你的记录、对比不同时间的变化，也能接着之前的对话帮你安排下一步。")
                            .foregroundStyle(.secondary)
                    }.padding(.vertical)
                    if model.reference == nil { Suggestions() }
                }
            }.padding(18)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 10) {
                if model.working {
                    HStack {
                        ProgressView()
                        Text("正在查资料、整理回答…")
                        Spacer()
                        Button("停止") { model.stop(keepReference: true) }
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
