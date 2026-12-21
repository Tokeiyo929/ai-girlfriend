import SwiftUI

struct NoteEditor: View {
    @Environment(Assistant.self) private var model
    let note: Fact
    @State private var text: String
    @State private var deleting = false

    init(note: Fact) {
        self.note = note
        _text = State(initialValue: note.fact)
    }

    var body: some View {
        Form {
            Section("内容") { TextEditor(text: $text).frame(minHeight: 210) }
            if model.state.notes.contains(where: { $0.id == note.id }) {
                Button("删除这条随手记", role: .destructive) { deleting = true }
                    .confirmationDialog("确定删除？", isPresented: $deleting) {
                        Button("删除", role: .destructive) {
                            model.stop()
                            model.state.notes.removeAll { $0.id == note.id }
                            model.persist()
                            model.panel = nil
                        }
                    }
            }
        }
        .navigationTitle("随手记").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("取消") { model.panel = nil } }
            ToolbarItem(placement: .confirmationAction) {
                Button("保存") { model.saveNote(text.trimmingCharacters(in: .whitespacesAndNewlines), id: note.id) }
                    .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
    }
}
