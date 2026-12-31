import Contacts
import Foundation

enum DeviceBirthdays {
    static func read() async -> BirthdayReport.Device {
        let store = CNContactStore()
        do {
            if CNContactStore.authorizationStatus(for: .contacts) == .notDetermined {
                _ = try await store.requestAccess(for: .contacts)
            }
            let status = CNContactStore.authorizationStatus(for: .contacts)
            var result = BirthdayReport.Device()
            if #available(iOS 18, *), status == .limited {
                result.notice = "只核对了你允许访问的部分 iPhone 联系人。"
            } else if status != .authorized {
                return .init(notice: "未获通讯录权限，未核对 iPhone 联系人。")
            }
            let keys: [CNKeyDescriptor] = [
                CNContactFormatter.descriptorForRequiredKeys(for: .fullName),
                CNContactNicknameKey as CNKeyDescriptor, CNContactBirthdayKey as CNKeyDescriptor,
                CNContactNonGregorianBirthdayKey as CNKeyDescriptor
            ]
            let request = CNContactFetchRequest(keysToFetch: keys)
            try store.enumerateContacts(with: request) { contact, stop in
                if Task.isCancelled { stop.pointee = true; return }
                let name = CNContactFormatter.string(from: contact, style: .fullName) ?? contact.nickname
                guard !name.isEmpty else { return }
                if let birthday = contact.birthday, let month = birthday.month, let day = birthday.day {
                    result.people.append(.init(name: name, month: month, day: day))
                }
                if let lunar = contact.nonGregorianBirthday, lunar.calendar?.identifier == .chinese,
                   let month = lunar.month, let day = lunar.day {
                    result.people.append(.init(name: name, month: month, day: day,
                                               lunar: true, leapMonth: lunar.isLeapMonth == true))
                }
            }
            return result
        } catch {
            return .init(notice: "iPhone 通讯录读取失败，本次未能核对。")
        }
    }
}
