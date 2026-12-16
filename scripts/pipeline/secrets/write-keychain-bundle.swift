import Foundation
import Security

// Use the login/default Keychain's generic-password item, with the same reader
// ACL as an item created by the security CLI.
let service = CommandLine.arguments[1]
let account = CommandLine.arguments[2]
let password = FileHandle.standardInput.readDataToEndOfFile()
let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: service,
    kSecAttrAccount as String: account,
]
let attributes = [kSecValueData as String: password]
// Update in place so any refusal leaves the existing item and its ACL intact.
var status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
if status == errSecItemNotFound {
    var reader: SecTrustedApplication?
    status = SecTrustedApplicationCreateFromPath("/usr/bin/security", &reader)
    if status == errSecSuccess, let reader {
        var access: SecAccess?
        status = SecAccessCreate("Happier pipeline secrets" as CFString, [reader] as CFArray, &access)
        if status == errSecSuccess, let access {
            var item = query
            item[kSecValueData as String] = password
            item[kSecAttrAccess as String] = access
            status = SecItemAdd(item as CFDictionary, nil)
        }
    }
}

if status != errSecSuccess {
    print("OSStatus=\(status)")
    exit(1)
}
