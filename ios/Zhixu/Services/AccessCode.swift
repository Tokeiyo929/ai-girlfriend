import Foundation
import Security

enum AccessCode {
    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "com.tokeiyo929.zhixu",
         kSecAttrAccount as String: "bridge"]
    }

    static func read() -> String? {
        var lookup = query
        lookup[kSecReturnData as String] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(lookup as CFDictionary, &result) == errSecSuccess,
              let bytes = result as? Data else { return nil }
        return String(data: bytes, encoding: .utf8)
    }

    static func save(_ value: String?) throws {
        if let value {
            let fields = [kSecValueData as String: Data(value.utf8),
                          kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly] as [String: Any]
            var status = SecItemUpdate(query as CFDictionary, fields as CFDictionary)
            if status == errSecItemNotFound {
                status = SecItemAdd(query.merging(fields) { _, new in new } as CFDictionary, nil)
            }
            if status != errSecSuccess { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
        } else {
            let status = SecItemDelete(query as CFDictionary)
            if status != errSecSuccess && status != errSecItemNotFound {
                throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
            }
        }
    }
}
