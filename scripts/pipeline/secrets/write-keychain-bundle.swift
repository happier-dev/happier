import Foundation
import Security

// Use the login/default Keychain's generic-password item, with the same reader
// ACL as an item created by the security CLI.
let service = CommandLine.arguments[1]
let account = CommandLine.arguments[2]
let password = FileHandle.standardInput.readDataToEndOfFile()
var existing: SecKeychainItem?
var status = service.withCString { serviceName in
    account.withCString { accountName in
        SecKeychainFindGenericPassword(
            nil, UInt32(service.utf8.count), serviceName, UInt32(account.utf8.count),
            accountName, nil, nil, &existing
        )
    }
}
if status == errSecSuccess, let existing {
    status = password.withUnsafeBytes { bytes in
        SecKeychainItemModifyAttributesAndData(existing, nil, UInt32(bytes.count), bytes.baseAddress)
    }
}

if status == errSecItemNotFound {
    var reader: SecTrustedApplication?
    status = SecTrustedApplicationCreateFromPath("/usr/bin/security", &reader)
    if status == errSecSuccess, let reader {
        var access: SecAccess?
        status = SecAccessCreate("Happier pipeline secrets" as CFString, [reader] as CFArray, &access)
        if status == errSecSuccess, let access {
            let item: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: service,
                kSecAttrAccount as String: account,
                kSecValueData as String: password,
                kSecAttrAccess as String: access,
            ]
            status = SecItemAdd(item as CFDictionary, nil)
        }
    }
}

if status != errSecSuccess {
    print("OSStatus=\(status)")
    exit(1)
}
