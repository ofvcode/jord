import SwiftUI
import UIKit

extension UIColor {
    convenience init?(jordHex: String) {
        var cleaned = jordHex.trimmingCharacters(in: .whitespacesAndNewlines)
        if cleaned.hasPrefix("#") {
            cleaned.removeFirst()
        }
        guard cleaned.count == 6, let rgb = UInt64(cleaned, radix: 16) else {
            return nil
        }
        let r = CGFloat((rgb >> 16) & 0xFF) / 255.0
        let g = CGFloat((rgb >> 8) & 0xFF) / 255.0
        let b = CGFloat(rgb & 0xFF) / 255.0
        self.init(red: r, green: g, blue: b, alpha: 1.0)
    }
}

extension Color {
    init(jordHex: String, fallback: Color = Color(red: 1.0 / 255.0, green: 4.0 / 255.0, blue: 9.0 / 255.0)) {
        if let uiColor = UIColor(jordHex: jordHex) {
            self.init(uiColor: uiColor)
        } else {
            self = fallback
        }
    }
}
