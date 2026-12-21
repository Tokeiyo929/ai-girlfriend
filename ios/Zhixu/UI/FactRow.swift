import SwiftUI

struct FactRow: View {
    let row: Fact
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Label(Fact.label(row.source), systemImage: Fact.icon(row.source))
                Spacer()
                Text(row.date, style: .date)
            }.font(.caption).foregroundStyle(.secondary)
            Text(row.fact).font(.subheadline).lineLimit(3).multilineTextAlignment(.leading)
        }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
    }
}
