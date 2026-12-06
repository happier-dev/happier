import { KeyTree, crypto } from "privacy-kit";

let keyTree: KeyTree | null = null;

export async function initEncrypt(masterSecret = process.env.HANDY_MASTER_SECRET!) {
    keyTree = new KeyTree(await crypto.deriveSecureKey({
        key: masterSecret,
        usage: 'happy-server-tokens'
    }));
}

export function encryptString(path: string[], string: string) {
    return keyTree!.symmetricEncrypt(path, string);
}

export function encryptBytes(path: string[], bytes: Uint8Array<ArrayBuffer>) {
    return keyTree!.symmetricEncrypt(path, bytes);
}

export const symmetricEnvelopeOverheadBytes = KeyTree.symmetricEnvelopeOverheadBytes;

export function encryptBytesChunks(path: string[], chunks: AsyncIterable<Uint8Array>) {
    return keyTree!.symmetricEncryptChunks(path, chunks);
}

export function decryptString(path: string[], encrypted: Uint8Array<ArrayBuffer>) {
    return keyTree!.symmetricDecryptString(path, encrypted);
}

export function decryptBytes(path: string[], encrypted: Uint8Array<ArrayBuffer>) {
    return keyTree!.symmetricDecryptBuffer(path, encrypted);
}
