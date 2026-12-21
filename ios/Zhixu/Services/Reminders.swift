import Foundation
import UserNotifications

enum Reminders {
    static func cancel(_ id: UUID) {
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [id.uuidString])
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
        let body = UNMutableNotificationContent()
        body.title = "知序 · 待办提醒"
        body.body = plan.title
        body.sound = .default
        let date = Calendar.current.dateComponents([.year,.month,.day,.hour,.minute], from: due)
        let trigger = UNCalendarNotificationTrigger(dateMatching: date, repeats: false)
        try await center.add(UNNotificationRequest(identifier: plan.id.uuidString, content: body, trigger: trigger))
    }
}
