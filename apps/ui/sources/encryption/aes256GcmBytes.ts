import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { gcm } from '@noble/ciphers/aes.js';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { Platform } from 'react-native';
import type { AESEncryptionKey, AESSealedData } from 'expo-crypto';

const AES_256_KEY_BYTES = 32;
const AES_GCM_NONCE_BYTES = 12;
const AES_GCM_AUTH_TAG_BYTES = 16;

function validate(input: Readonly<{ key: Uint8Array; nonce: Uint8Array }>): void {
    if (input.key.byteLength !== AES_256_KEY_BYTES || input.nonce.byteLength !== AES_GCM_NONCE_BYTES) {
        throw new Error('aes_256_gcm_invalid_parameters');
    }
}

function toWebCryptoArrayBuffer(bytes: Uint8Array): ArrayBuffer {
    const backing = bytes.buffer;
    if (
        backing instanceof ArrayBuffer
        && bytes.byteOffset === 0
        && bytes.byteLength === backing.byteLength
        && (backing as ArrayBuffer & Readonly<{ resizable?: boolean }>).resizable !== true
    ) {
        try {
            // Constructing a view rejects detached buffers without copying owned bytes.
            new Uint8Array(backing, 0, bytes.byteLength);
        } catch {
            throw new Error('aes_256_gcm_invalid_parameters');
        }
        return backing;
    }

    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy.buffer;
}

type NativeAes = Readonly<{
    EncryptionKey: { import(key: Uint8Array): Promise<AESEncryptionKey> };
    SealedData: { fromParts(nonce: Uint8Array, ciphertext: Uint8Array, tagLength: number): AESSealedData };
    encryptAsync(plaintext: Uint8Array, key: AESEncryptionKey, options: {
        nonce: string; tagLength: number; additionalData: string;
    }): Promise<AESSealedData>;
    decryptAsync(sealed: AESSealedData, key: AESEncryptionKey, options: { additionalData: string }): Promise<Uint8Array>;
}>;

const importedNativeKeys = new WeakMap<Uint8Array, Promise<AESEncryptionKey>>();
const importedKeyCacheBySubtle = new WeakMap<SubtleCrypto, WeakMap<Uint8Array, Promise<CryptoKey>>>();

function importKey(subtle: SubtleCrypto, key: Uint8Array): Promise<CryptoKey> {
    let byKey = importedKeyCacheBySubtle.get(subtle);
    if (!byKey) {
        byKey = new WeakMap<Uint8Array, Promise<CryptoKey>>();
        importedKeyCacheBySubtle.set(subtle, byKey);
    }
    return reuseImportedKey(byKey, key, () => subtle.importKey(
        'raw', toWebCryptoArrayBuffer(key), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'],
    ));
}

function getNativeAes(): NativeAes | null {
    if (Platform.OS !== 'ios' && Platform.OS !== 'android') return null;
    // The workspace patch removes the JS AES barrel export. Expo still registers this bridge on both mobile platforms.
    return requireOptionalNativeModule<NativeAes>('ExpoCryptoAES');
}

function reuseImportedKey<Key>(byKey: WeakMap<Uint8Array, Promise<Key>>, key: Uint8Array, importRaw: () => Promise<Key>): Promise<Key> {
    const cached = byKey.get(key);
    if (cached) return cached;
    const imported = importRaw();
    byKey.set(key, imported);
    void imported.catch(() => {
        if (byKey.get(key) === imported) byKey.delete(key);
    });
    return imported;
}

export async function sealAes256GcmBytes(input: Readonly<{
    key: Uint8Array;
    nonce: Uint8Array;
    aad: Uint8Array;
    plaintext: Uint8Array;
}>): Promise<Uint8Array> {
    validate(input);
    const subtle = globalThis.crypto?.subtle ?? null;
    if (!subtle) {
        const native = getNativeAes();
        if (!native) return gcm(input.key, input.nonce, input.aad).encrypt(input.plaintext);
        const key = await reuseImportedKey(importedNativeKeys, input.key, () => native.EncryptionKey.import(input.key));
        const sealed = await native.encryptAsync(input.plaintext, key, {
            nonce: encodeBase64(input.nonce),
            additionalData: encodeBase64(input.aad),
            tagLength: AES_GCM_AUTH_TAG_BYTES,
        });
        return sealed.ciphertext({ includeTag: true });
    }
    const key = await importKey(subtle, input.key);
    return new Uint8Array(await subtle.encrypt({
        name: 'AES-GCM',
        iv: toWebCryptoArrayBuffer(input.nonce),
        additionalData: toWebCryptoArrayBuffer(input.aad),
    }, key, toWebCryptoArrayBuffer(input.plaintext)));
}

export async function openAes256GcmBytes(input: Readonly<{
    key: Uint8Array;
    nonce: Uint8Array;
    aad: Uint8Array;
    ciphertext: Uint8Array;
}>): Promise<Uint8Array> {
    validate(input);
    if (input.ciphertext.byteLength < AES_GCM_AUTH_TAG_BYTES) {
        throw new Error('aes_256_gcm_authentication_failed');
    }
    try {
        const subtle = globalThis.crypto?.subtle ?? null;
        if (!subtle) {
            const native = getNativeAes();
            if (!native) return gcm(input.key, input.nonce, input.aad).decrypt(input.ciphertext);
            const key = await reuseImportedKey(importedNativeKeys, input.key, () => native.EncryptionKey.import(input.key));
            const sealed = native.SealedData.fromParts(input.nonce, input.ciphertext, AES_GCM_AUTH_TAG_BYTES);
            return await native.decryptAsync(sealed, key, { additionalData: encodeBase64(input.aad) });
        }
        const key = await importKey(subtle, input.key);
        return new Uint8Array(await subtle.decrypt({
            name: 'AES-GCM',
            iv: toWebCryptoArrayBuffer(input.nonce),
            additionalData: toWebCryptoArrayBuffer(input.aad),
        }, key, toWebCryptoArrayBuffer(input.ciphertext)));
    } catch {
        throw new Error('aes_256_gcm_authentication_failed');
    }
}
