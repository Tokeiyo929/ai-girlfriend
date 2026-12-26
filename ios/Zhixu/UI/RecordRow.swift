import SwiftUI

struct RecordRow: View {
    let row: LibraryRecord
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Label(LibraryRecord.label(row.source), systemImage: LibraryRecord.icon(row.source))
                if row.isMemory == true { Text("长期偏好").foregroundStyle(Style.tint) }
                Spacer()
                if row.ts > 0 { Text(row.date, style: .date) }
            }.font(.caption).foregroundStyle(.secondary)
            Text(row.text).font(.subheadline).lineLimit(3).multilineTextAlignment(.leading)
        }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
    }
}
