import SwiftUI

struct SourceView: View {
    @Environment(Assistant.self) private var model
    let source: String

    private var rows: [LibraryRecord] {
        switch source {
        case "local": model.state.notes
        case "tasks": model.state.plans.map(\.reference)
        default: []
        }
    }

    var body: some View {
        List {
            Section {
                Toggle("允许助理检索", isOn: Binding(get: { !model.state.excluded.contains(source) },
                                               set: { model.setAllowed($0, for: source) }))
                if source == "local" {
                    Button("新建随手记", systemImage: "plus") { model.panel = .note(.note("")) }
                } else if source == "tasks" {
                    Button("管理全部待办") { model.panel = .agenda }
                } else if source == "history" {
                    Button("管理问答历史") { model.panel = .history }
                }
            } footer: { Text("关闭后不再用于新问题。以前的回答及引用可在问答历史中删除。") }
            if !rows.isEmpty {
                Section("全部记录") {
                    ForEach(rows) { row in
                        NavigationLink { RecordDetail(row: row) } label: { RecordRow(row: row) }
                    }
                }
            }
            ForEach(model.tables.filter { $0.source == source }) { item in
                NavigationLink(item.title) {
                    TableView(table: item)
                }
            }
        }
        .navigationTitle(LibraryRecord.label(source))
        .toolbar { Button("关闭") { model.panel = nil } }
    }
}

private extension Bridge.Table {
    var title: String {
        let names = ["foods": "食物", "quotes": "摘抄", "ingredients": "食材", "categories": "分类",
                     "music_tracks": "收藏音乐", "contacts": "联系人", "friends": "朋友", "outfits": "穿搭",
                     "garments": "衣物", "outfit_garments": "穿搭明细", "outfit_inspirations": "穿搭灵感",
                     "resume": "履历", "track_points": "定位记录", "posts": "文章",
                     "journeys": "行程", "cities": "到访城市", "trips": "游记"]
        return names[table] ?? table
    }
}

private struct TableView: View {
    @Environment(Assistant.self) private var model
    let table: Bridge.Table
    @State private var query = ""
    @State private var page = 0
    @State private var result: Bridge.Page?
    @State private var failed = false
    @State private var retry = 0

    var body: some View {
        List {
            if let result {
                ForEach(result.records) { row in
                    NavigationLink { RecordDetail(row: row) } label: { RecordRow(row: row) }
                }
                if result.records.isEmpty { Text("没有找到记录") }
                if page > 0 { Button("上一页") { page -= 1 } }
                if result.next != nil { Button("下一页") { page += 1 } }
            } else if failed {
                Text("暂时无法读取这张表。请检查连接和数据源。")
                Button("重试") { retry += 1 }
            } else {
                ProgressView("正在读取…")
            }
        }
        .navigationTitle(table.title)
        .searchable(text: $query, prompt: "搜索这张表")
        .onChange(of: query) { page = 0 }
        .task(id: "\(page)-\(retry)-\(query)") {
            failed = false
            result = nil
            do {
                if !query.isEmpty { try await Task.sleep(for: .milliseconds(300)) }
                let loaded = try await model.browse(table: table.table, query: query, offset: page * 5)
                try Task.checkCancellation()
                result = loaded
            } catch {
                if !Task.isCancelled { failed = true }
            }
        }
    }
}
