import Foundation
import UserNotifications

final class ForegroundNotifications: NSObject, UNUserNotificationCenterDelegate {
    static let shared = ForegroundNotifications()

    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .sound, .list]
    }
}

enum Reminders {
    static func cancel(_ id: UUID) {
        let identifiers = [id.uuidString, id.uuidString + "-followup"]
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: identifiers)
        center.removeDeliveredNotifications(withIdentifiers: identifiers)
    }

    static func schedule(_ plan: Plan) async throws {
        guard plan.notify, !plan.done, let due = plan.due else {
            cancel(plan.id)
            return
        }
        let center = UNUserNotificationCenter.current()
        guard due > .now, try await center.requestAuthorization(options: [.alert, .sound]) else {
            throw CocoaError(.userCancelled)
        }
        cancel(plan.id)
        func schedule(at time: Date, followUp: Bool) async throws {
            let body = UNMutableNotificationContent()
            body.title = followUp ? "这件事办好了吗？" : "知序 · 待办提醒"
            body.body = plan.title
            body.sound = .default
            let date = Calendar.current.dateComponents([.year,.month,.day,.hour,.minute,.second], from: time)
            let trigger = UNCalendarNotificationTrigger(dateMatching: date, repeats: false)
            let key = plan.id.uuidString + (followUp ? "-followup" : "")
            try await center.add(UNNotificationRequest(identifier: key, content: body, trigger: trigger))
        }
        try await schedule(at: due, followUp: false)
        if let next = plan.followUpDate { try await schedule(at: next, followUp: true) }
    }
}
