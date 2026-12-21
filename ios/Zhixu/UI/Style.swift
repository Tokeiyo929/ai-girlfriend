import SwiftUI

enum Style {
    static let tint = Color(red: 0.84, green: 0.30, blue: 0.12)
    static let orange = Color(red: 1, green: 0.45, blue: 0.18)
    static let canvas = Color(.systemGroupedBackground)
    static let paper = Color(.secondarySystemGroupedBackground)
}

extension View {
    func paper() -> some View {
        self.padding(18).frame(maxWidth: .infinity, alignment: .leading)
            .background(Style.paper, in: .rect(cornerRadius: 22))
    }
}
