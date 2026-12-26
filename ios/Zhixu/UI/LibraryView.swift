import SwiftUI

struct LibraryView: View {
    @Environment(Assistant.self) private var model
    @State private var query = ""
    @State private var disconnecting = false
    @State private var results = [LibraryRecord]()

    private struct Search: Equatable {
        var query: String
        var updated: Date?
        var plans: [Plan]
        var notes: [LibraryRecord]
    }

    var body: some View {
        List {
            if query.isEmpty {
                Section {
                    if model.hasAccess {
                        HStack {
                            VStack(alignment: .leading, spacing: 5) {
                                Text(model.directoryUnavailable ? "已连接 · 等待服务更新" : "已连接 · \(model.tables.count) 张数据表").font(.headline)
                                if let date = model.state.updated {
                                    Text("目录更新 \(date.formatted(date: .abbreviated, time: .shortened))")
                                        .font(.caption).foregroundStyle(.secondary)
                                }
                            }
                            Spacer()
                            if model.syncing { ProgressView() }
                            else { Button("刷新目录", systemImage: "arrow.clockwise") { Task { await model.sync() } }.labelStyle(.iconOnly) }
                        }
                    } else {
                        Button("连接我的数据", systemImage: "link") { model.connect() }
                    }
                }
                Section("这台 iPhone") {
                    sourceRow("local", count: model.state.notes.count)
                    sourceRow("tasks", count: model.state.plans.count)
                    sourceRow("history", count: model.state.history.count)
                }
                if model.hasAccess {
                    Section {
                        ForEach(model.sources, id: \.self) { source in
                            sourceRow(source, count: model.tables.filter { $0.source == source }.count)
                        }
                    } header: { Text("在线来源") }
                      footer: { Text("点进来源可直接浏览、搜索原表，或控制助理能否检索。") }
                    Section {
                        Button("重新登录") { model.connect() }
                        Button("断开连接", role: .destructive) { disconnecting = true }
                            .confirmationDialog("断开后会移除登录凭据和问答历史。随手记和待办会保留。", isPresented: $disconnecting, titleVisibility: .visible) {
                                Button("断开并清除", role: .destructive) { Task { await model.disconnect() } }
                            }
                    }.disabled(model.syncing)
                }
            } else if results.isEmpty {
                ContentUnavailableView.search(text: query)
            } else {
                ForEach(results) { row in
                    Button { model.panel = .detail(row) } label: { RecordRow(row: row) }.buttonStyle(.plain)
                }
            }
        }
        .searchable(text: $query, prompt: "搜索本机待办和随手记")
        .task(id: Search(query: query, updated: model.state.updated, plans: model.state.plans, notes: model.state.notes)) {
            results = []
            guard !query.isEmpty else { return }
            do { try await Task.sleep(for: .milliseconds(180)) } catch { return }
            let rows = model.state.notes + model.state.plans.map(\.reference)
            let search = query
            let found = await Task.detached { rows.filter { $0.text.localizedStandardContains(search) } }.value
            if !Task.isCancelled { results = found }
        }
        .navigationTitle("资料库")
        .toolbar { Button("新建随手记", systemImage: "square.and.pencil") { model.panel = .note(.note("")) } }
    }

    private func sourceRow(_ source: String, count: Int) -> some View {
        Button { model.panel = .source(source) } label: {
            HStack(spacing: 12) {
                Image(systemName: LibraryRecord.icon(source)).frame(width: 25).foregroundStyle(Style.tint)
                Text(LibraryRecord.label(source))
                Spacer()
                if model.state.excluded.contains(source) {
                    Image(systemName: "lock.fill").font(.caption).accessibilityLabel("助理检索已关闭")
                }
                Text("\(count)").foregroundStyle(.secondary)
                Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
            }.frame(minHeight: 36).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
}
