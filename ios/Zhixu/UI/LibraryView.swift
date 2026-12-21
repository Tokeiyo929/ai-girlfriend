import SwiftUI

struct LibraryView: View {
    @Environment(Assistant.self) private var model
    @State private var query = ""
    @State private var disconnecting = false
    @State private var results = [Fact]()

    private struct Search: Equatable {
        var query: String
        var updated: Date?
        var plans: [Plan]
        var notes: [Fact]
    }

    var body: some View {
        List {
            if query.isEmpty {
                Section {
                    if model.hasAccess {
                        HStack {
                            VStack(alignment: .leading, spacing: 5) {
                                Text("已连接 · \(model.facts.count) 条资料").font(.headline)
                                if let date = model.state.updated {
                                    Text("上次同步 \(date.formatted(date: .abbreviated, time: .shortened))")
                                        .font(.caption).foregroundStyle(.secondary)
                                }
                            }
                            Spacer()
                            if model.syncing { ProgressView() }
                            else { Button("同步", systemImage: "arrow.clockwise") { Task { await model.sync() } }.labelStyle(.iconOnly) }
                        }
                    } else {
                        Button("连接我的数据", systemImage: "link") { model.connect() }
                    }
                }
                Section("这台 iPhone") {
                    sourceRow("local", count: model.state.notes.count)
                    sourceRow("tasks", count: model.openPlans.count)
                }
                if model.hasAccess {
                    Section {
                        ForEach(model.sources, id: \.self) { source in
                            sourceRow(source, count: model.sourceCounts[source] ?? 0)
                        }
                    } header: { Text("已同步来源") }
                      footer: { Text("点进来源可控制助理能否检索。已关闭的来源仍可在资料库查看。") }
                    Section {
                        Button("重新输入访问码") { model.connect() }
                        Button("断开连接", role: .destructive) { disconnecting = true }
                            .confirmationDialog("断开后会移除访问码、本机同步副本和问答历史。随手记和待办会保留。", isPresented: $disconnecting, titleVisibility: .visible) {
                                Button("断开并清除", role: .destructive) { Task { await model.disconnect() } }
                            }
                    }.disabled(model.syncing)
                }
            } else if results.isEmpty {
                ContentUnavailableView.search(text: query)
            } else {
                ForEach(results) { row in
                    Button { model.panel = .detail(row) } label: { FactRow(row: row) }.buttonStyle(.plain)
                }
            }
        }
        .searchable(text: $query, prompt: "搜索本机记录和已同步资料")
        .task(id: Search(query: query, updated: model.state.updated, plans: model.state.plans, notes: model.state.notes)) {
            results = []
            guard !query.isEmpty else { return }
            do { try await Task.sleep(for: .milliseconds(180)) } catch { return }
            let rows = model.state.notes + model.openPlans.map(\.reference) + model.facts
            let search = query
            let found = await Task.detached { rows.filter { $0.fact.localizedStandardContains(search) } }.value
            if !Task.isCancelled { results = found }
        }
        .navigationTitle("资料库")
        .toolbar { Button("新建随手记", systemImage: "square.and.pencil") { model.panel = .note(.note("")) } }
    }

    private func sourceRow(_ source: String, count: Int) -> some View {
        Button { model.panel = .source(source) } label: {
            HStack(spacing: 12) {
                Image(systemName: Fact.icon(source)).frame(width: 25).foregroundStyle(Style.tint)
                Text(Fact.label(source))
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
