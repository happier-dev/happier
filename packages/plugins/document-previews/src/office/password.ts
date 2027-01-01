import { PluginError } from '@happier-dev/plugin-sdk/errors';

// Password-protected OOXML uses an OLE wrapper with both of these named streams.
const oleSignature = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const streamNames = ['EncryptedPackage\0', 'EncryptionInfo\0'].map(name =>
    Array.from(name).flatMap(character => [character.charCodeAt(0), 0]));

function contains(bytes: Uint8Array, name: readonly number[]) {
    for (let offset = oleSignature.length; offset <= bytes.length - name.length; offset++) {
        if (bytes[offset] === name[0] && name.every((byte, index) => byte === bytes[offset + index])) return true;
    }
    return false;
}

export function isPasswordProtectedOffice(bytes: Uint8Array): boolean {
    return oleSignature.every((byte, index) => byte === bytes[index])
        && streamNames.every(name => contains(bytes, name));
}

export function rejectPassword(bytes: Uint8Array): void {
    if (isPasswordProtectedOffice(bytes)) {
        throw new PluginError({ code: 'office_password' });
    }
}
