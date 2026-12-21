import SwiftUI

struct Sunrise: View {
    var body: some View {
        Canvas { context, size in
            let w = size.width, h = size.height
            let disc = min(w * 0.21, h * 0.48)
            context.fill(Path(ellipseIn: CGRect(x: w * 0.75, y: h * 0.19, width: disc, height: disc)),
                         with: .linearGradient(Gradient(colors: [.yellow, Style.orange]), startPoint: CGPoint(x: 0, y: h * 0.18), endPoint: CGPoint(x: 0, y: h * 0.6)))
            for index in 0..<3 {
                let i = CGFloat(index)
                var hill = Path()
                hill.move(to: CGPoint(x: 0, y: h * (0.79 + i * 0.07)))
                hill.addCurve(to: CGPoint(x: w, y: h * (0.37 + i * 0.19)),
                              control1: CGPoint(x: w * 0.56, y: h * (1.05 - i * 0.2)),
                              control2: CGPoint(x: w * 0.63, y: h * (0.37 + i * 0.35)))
                hill.addLine(to: CGPoint(x: w, y: h))
                hill.addLine(to: CGPoint(x: 0, y: h))
                hill.closeSubpath()
                context.fill(hill, with: .color([Color(red: 1, green: 0.81, blue: 0.55), Color(red: 1, green: 0.65, blue: 0.37), Style.orange][index]))
            }
        }
        .background(LinearGradient(colors: [Color(red: 1, green: 0.95, blue: 0.86), Color(red: 1, green: 0.87, blue: 0.71)], startPoint: .topLeading, endPoint: .bottomTrailing))
        .accessibilityHidden(true)
    }
}
