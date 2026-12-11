import { decryptBox, decryptSecretBoxBytes, encryptBox, encryptSecretBox, encryptSecretBoxBytes } from "@/encryption/libsodium";
import { encodeBase64, decodeBase64 } from "@/encryption/base64";
import sodium from '@/encryption/libsodium.lib';
import { decodeUTF8, encodeUTF8 } from "@/encryption/text";
import { decryptAESGCMString, encryptAESGCMString } from "@/encryption/aes";
import { openAes256GcmBytes, sealAes256GcmBytes } from '@/encryption/aes256GcmBytes';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { frameSessionDataKeyBundleV0, readSessionDataKeyBundle, parseSessionDataKeyValue, readSessionDataKeyBundleV0, serializeSessionDataKeyValue, SESSION_DATA_KEY_NONCE_BYTES } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { parseSerializedJsonValue, stringifySerializedJsonValue } from '@happier-dev/protocol/crypto/serializedJsonValue';
import { syncPerformanceTelemetry } from '../runtime/syncPerformanceTelemetry';
import { yieldToEventLoop } from './cryptoBatchYield';
import {
    decryptAesGcmJsonBase64BatchWithNativeWorker,
    decryptAesGcmJsonBatchWithNativeWorker,
    decryptSecretboxJsonBase64BatchWithNativeWorker,
    decryptSecretboxJsonBatchWithNativeWorker,
    type NativeJsonDecryptWorkerBinding,
} from './nativeCryptoWorker/nativeJsonDecryptBatch';

import { createWebSessionDataKeyOpener, encodeSessionMessageContent, decodeSessionMessageContent, sealSessionMessageContent, openSessionMessageContent } from './sessionMessageContent';

export type EncryptOptions = Readonly<{ contentCodec?: 'session-message' }>;

export interface Encryptor {
    encrypt(data: any[], options?: EncryptOptions): Promise<Uint8Array[]>;
}

export interface Decryptor {
    decrypt(data: Uint8Array[], options?: DecryptOptions): Promise<(any | null)[]>;
}

type Base64DecryptFunction = ((data: readonly string[], options?: DecryptOptions) => Promise<(any | null)[]>) & {
    shouldDecryptBase64?: (data: readonly string[]) => boolean;
};

export interface Base64Decryptor {
    decryptBase64: Base64DecryptFunction;
}

type MaybeBase64Decryptor = Decryptor & Partial<Base64Decryptor>;

export function hasBase64Decryptor(decryptor: Decryptor): decryptor is Decryptor & Base64Decryptor {
    const candidate = decryptor as MaybeBase64Decryptor;
    return typeof candidate.decryptBase64 === 'function';
}

export type DecryptOptions = Readonly<{
    /** The caller holds active demand for this authorized historical Session. */
    historicalSessionDemand?: true;
    signal?: AbortSignal;
    onAuthenticationFailure?: (index: number) => void;
}>;

// The native JSON ABI uses null for both authenticated JSON null and failed
// opening. Recheck only those ambiguous items with the same cipher, without
// changing that ABI or guessing from a domain schema. Ordinary valid rows stay
// on the native batch path.
async function decryptWithNativeAuthenticationClassification<T>(
    data: readonly T[],
    binding: NativeJsonDecryptWorkerBinding,
    run: () => Promise<unknown[]>,
    classify: (item: T, onFailure: () => void) => Promise<unknown>,
    options: DecryptOptions,
): Promise<unknown[]> {
    const scope = binding.getScope();
    const results = await run();
    if (!options.onAuthenticationFailure || options.signal?.aborted || binding.isScopeCurrent?.(scope) === false) return results;
    const failures: number[] = [];
    for (let index = 0; index < results.length; index++) {
        if (results[index] !== null) continue;
        await classify(data[index], () => failures.push(index));
    }
    if (!options.signal?.aborted && binding.isScopeCurrent?.(scope) !== false) {
        for (const index of failures) options.onAuthenticationFailure(index);
    }
    return results;
}

export type SecretBoxEncryptionOptions = Readonly<{
    nativeCryptoWorker?: NativeJsonDecryptWorkerBinding;
}>;

type AesStringCryptoAdapter = Readonly<{
    encryptString: (data: string, key64: string) => Promise<string>;
    decryptString: (data: string, key64: string) => Promise<string | null>;
}>;

export type AES256EncryptionOptions = Partial<AesStringCryptoAdapter> & Readonly<{
    batchConcurrencyLimit?: number;
    nativeCryptoWorker?: NativeJsonDecryptWorkerBinding;
}>;

export const DEFAULT_AES_BATCH_CONCURRENCY_LIMIT = 4;
const EMPTY_AES_GCM_AAD = new Uint8Array(0);
const DEFAULT_AES_BASE64_DECRYPT_WORKER_THRESHOLD_BYTES = 256 * 1024;
const STATIC_EXPO_PUBLIC_HAPPIER_CRYPTO_JSON_DECRYPT_WORKER_THRESHOLD_BYTES =
    process.env.EXPO_PUBLIC_HAPPIER_CRYPTO_JSON_DECRYPT_WORKER_THRESHOLD_BYTES;

export function normalizeAesBatchConcurrencyLimit(value: number | null | undefined): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return DEFAULT_AES_BATCH_CONCURRENCY_LIMIT;
    }
    return Math.max(1, Math.trunc(value));
}

function readAesBase64DecryptWorkerThresholdBytes(): number {
    const raw = String(STATIC_EXPO_PUBLIC_HAPPIER_CRYPTO_JSON_DECRYPT_WORKER_THRESHOLD_BYTES ?? '').trim();
    if (!raw) return DEFAULT_AES_BASE64_DECRYPT_WORKER_THRESHOLD_BYTES;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return DEFAULT_AES_BASE64_DECRYPT_WORKER_THRESHOLD_BYTES;
    return Math.max(0, Math.min(64 * 1024 * 1024, parsed));
}

function hasBase64PayloadAtLeastBytes(value: string, thresholdBytes: number): boolean {
    if (thresholdBytes <= 0) return true;
    const raw = typeof value === 'string' ? value : String(value ?? '');
    // Stripping whitespace can only shrink the decoded byte count, so small strings settle in O(1) without regex copies.
    if (Math.floor((raw.length * 3) / 4) < thresholdBytes) return false;
    let nonWhitespace = 0;
    for (let i = 0; i < raw.length; i += 1) {
        const code = raw.charCodeAt(i);
        if (code === 32 || (code >= 9 && code <= 13) || (code >= 160 && /\s/.test(raw[i]!))) continue;
        nonWhitespace += 1;
        if (Math.floor((nonWhitespace * 3) / 4) >= thresholdBytes) return true;
    }
    return false;
}

function shouldUseLargePayloadAesBase64Path(values: readonly string[]): boolean {
    const threshold = readAesBase64DecryptWorkerThresholdBytes();
    if (threshold <= 0) return values.length > 0;
    for (let i = 0; i < values.length; i += 1) {
        if (hasBase64PayloadAtLeastBytes(values[i]!, threshold)) return true;
    }
    return false;
}

async function mapWithConcurrency<T, R>(
    items: readonly T[],
    concurrencyLimit: number,
    mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
    if (items.length === 0) {
        return [];
    }

    const results = new Array<R>(items.length);
    const workerCount = Math.min(items.length, normalizeAesBatchConcurrencyLimit(concurrencyLimit));
    let nextIndex = 0;

    await Promise.all(Array.from({ length: workerCount }, async () => {
        while (true) {
            const index = nextIndex;
            nextIndex += 1;
            if (index >= items.length) {
                return;
            }
            results[index] = await mapper(items[index]!, index);
        }
    }));

    return results;
}

export class SecretBoxEncryption implements Encryptor, Decryptor {
    private readonly secretKey: Uint8Array;
    private readonly nativeCryptoWorker?: NativeJsonDecryptWorkerBinding;
    readonly decryptBase64?: Base64DecryptFunction;

    constructor(secretKey: Uint8Array, options: SecretBoxEncryptionOptions = {}) {
        this.secretKey = secretKey;
        this.nativeCryptoWorker = options.nativeCryptoWorker;
        if (this.nativeCryptoWorker) {
            this.decryptBase64 = async (data, decryptOptions = {}) => this.decryptBase64WithNativeWorker(data, decryptOptions);
        }
    }

    private async decryptReference(data: readonly Uint8Array[], options: DecryptOptions = {}): Promise<(any | null)[]> {
        const results: (any | null)[] = [];
        for (const item of data) {
            const index = results.length;
            const bytes = decryptSecretBoxBytes(item, this.secretKey, () => options.onAuthenticationFailure?.(index));
            const decoded = bytes === null ? null : await decodeSessionMessageContent(bytes);
            results.push(decoded?.status === 'authenticated' ? decoded.value : null);
        }
        return results;
    }

    async decrypt(data: Uint8Array[], options: DecryptOptions = {}): Promise<(any | null)[]> {
        return syncPerformanceTelemetry.measureAsync(
            'sync.encryption.crypto.secretbox.decrypt',
            { items: data.length },
            async () => {
                const referenceRun = async () => this.decryptReference(data);
                const nativeCryptoWorker = this.nativeCryptoWorker;
                if (nativeCryptoWorker) {
                    return await decryptWithNativeAuthenticationClassification(data, nativeCryptoWorker, () => decryptSecretboxJsonBatchWithNativeWorker(
                        data,
                        this.secretKey,
                        nativeCryptoWorker,
                        referenceRun,
                        { signal: options.signal },
                    ), async (item, onFailure) => (await this.decryptReference([item], { onAuthenticationFailure: onFailure }))[0], options);
                }
                return this.decryptReference(data, options);
            },
        );
    }

    private async decryptBase64Reference(data: readonly string[], options: DecryptOptions = {}): Promise<(any | null)[]> {
        const results: (any | null)[] = new Array(data.length);
        for (let index = 0; index < data.length; index += 1) {
            let raw: Uint8Array;
            try {
                raw = decodeBase64(data[index]!, 'base64');
            } catch {
                options.onAuthenticationFailure?.(index);
                results[index] = null;
                continue;
            }
            const bytes = decryptSecretBoxBytes(raw, this.secretKey, () => options.onAuthenticationFailure?.(index));
            const decoded = bytes === null ? null : await decodeSessionMessageContent(bytes);
            results[index] = decoded?.status === 'authenticated' ? decoded.value : null;
        }
        return results;
    }

    private async decryptBase64WithNativeWorker(
        data: readonly string[],
        options: DecryptOptions = {},
    ): Promise<(any | null)[]> {
        return syncPerformanceTelemetry.measureAsync(
            'sync.encryption.crypto.secretbox.decrypt',
            { items: data.length },
            async () => {
                const referenceRun = async () => this.decryptBase64Reference(data);
                const nativeCryptoWorker = this.nativeCryptoWorker;
                if (nativeCryptoWorker) {
                    return await decryptWithNativeAuthenticationClassification(data, nativeCryptoWorker, () => decryptSecretboxJsonBase64BatchWithNativeWorker(
                        data,
                        this.secretKey,
                        nativeCryptoWorker,
                        referenceRun,
                        { signal: options.signal },
                    ), async (item, onFailure) => (await this.decryptBase64Reference([item], { onAuthenticationFailure: onFailure }))[0], options);
                }
                return this.decryptBase64Reference(data, options);
            },
        );
    }

    async encrypt(data: any[], options: EncryptOptions = {}): Promise<Uint8Array[]> {
        if (options.contentCodec === 'session-message') {
            const results: Uint8Array[] = [];
            for (const value of data) results.push(encryptSecretBoxBytes(await encodeSessionMessageContent(value), this.secretKey));
            return results;
        }
        return syncPerformanceTelemetry.measure(
            'sync.encryption.crypto.secretbox.encrypt',
            { items: data.length },
            () => {
                // Process as batch, not Promise.all - more efficient
                const results: Uint8Array[] = [];
                for (const item of data) {
                    results.push(encryptSecretBox(item, this.secretKey));
                }
                return results;
            },
        );
    }
}

export class BoxEncryption implements Encryptor, Decryptor {
    private readonly privateKey: Uint8Array;
    private readonly publicKey: Uint8Array;

    constructor(seed: Uint8Array) {
        // Use the seed to generate a proper keypair
        const keypair = sodium.crypto_box_seed_keypair(seed);
        this.privateKey = keypair.privateKey;
        this.publicKey = keypair.publicKey;
    }

    async encrypt(data: any[]): Promise<Uint8Array[]> {
        return syncPerformanceTelemetry.measure(
            'sync.encryption.crypto.box.encrypt',
            { items: data.length },
            () => {
                // Process as batch, not Promise.all - more efficient
                const results: Uint8Array[] = [];
                for (const item of data) {
                    results.push(encryptBox(encodeUTF8(stringifySerializedJsonValue(item)), this.publicKey));
                }
                return results;
            },
        );
    }

    async decrypt(data: Uint8Array[], _options: DecryptOptions = {}): Promise<(any | null)[]> {
        return syncPerformanceTelemetry.measure(
            'sync.encryption.crypto.box.decrypt',
            { items: data.length },
            () => {
                // Process as batch, not Promise.all - more efficient
                const results: (any | null)[] = [];
                for (const item of data) {
                    let decrypted = decryptBox(item, this.privateKey);
                    if (!decrypted) {
                        results.push(null);
                        continue;
                    }
                    results.push(parseSerializedJsonValue(decodeUTF8(decrypted)));
                }
                return results;
            },
        );
    }
}

export class AES256Encryption implements Encryptor, Decryptor {
    private readonly secretKey: Uint8Array;
    private readonly secretKeyB64: string;
    private readonly batchConcurrencyLimit: number;
    private readonly encryptString: AesStringCryptoAdapter['encryptString'];
    private readonly decryptString: AesStringCryptoAdapter['decryptString'];
    private readonly webOpener: ReturnType<typeof createWebSessionDataKeyOpener>;
    private webEncryptKey: Promise<CryptoKey> | undefined;
    private readonly nativeCryptoWorker?: NativeJsonDecryptWorkerBinding;
    readonly decryptBase64?: Base64DecryptFunction;

    constructor(secretKey: Uint8Array, options: AES256EncryptionOptions = {}) {
        this.webOpener = createWebSessionDataKeyOpener(secretKey);
        this.secretKey = this.webOpener ? new Uint8Array(secretKey) : secretKey;
        this.secretKeyB64 = encodeBase64(this.secretKey);
        this.batchConcurrencyLimit = normalizeAesBatchConcurrencyLimit(options.batchConcurrencyLimit);
        this.encryptString = options.encryptString ?? encryptAESGCMString;
        this.decryptString = options.decryptString ?? decryptAESGCMString;
        this.nativeCryptoWorker = options.nativeCryptoWorker;
        if (this.nativeCryptoWorker) {
            this.decryptBase64 = async (data, decryptOptions = {}) => this.decryptBase64WithNativeWorker(data, decryptOptions);
            this.decryptBase64.shouldDecryptBase64 = () => true;
        } else {
            this.decryptBase64 = async (data, decryptOptions = {}) => this.decryptBase64WithoutNativeWorker(data, decryptOptions);
            this.decryptBase64.shouldDecryptBase64 = shouldUseLargePayloadAesBase64Path;
        }
    }

    /** Raw payloads use the same V0 frame, without the JSON/string adapter. */
    async encryptBytes(plaintext: Uint8Array): Promise<Uint8Array> {
        const nonce = getRandomBytes(SESSION_DATA_KEY_NONCE_BYTES);
        const ciphertext = await sealAes256GcmBytes({ key: this.secretKey, nonce, aad: EMPTY_AES_GCM_AAD, plaintext });
        const payload = new Uint8Array(nonce.length + ciphertext.length);
        payload.set(nonce);
        payload.set(ciphertext, nonce.length);
        return frameSessionDataKeyBundleV0(payload);
    }

    async decryptBytes(bundle: Uint8Array): Promise<Uint8Array> {
        const parts = readSessionDataKeyBundleV0(bundle);
        if (parts.status !== 'ready') throw new Error('Unsupported Artifact binary encryption frame');
        return openAes256GcmBytes({ key: this.secretKey, nonce: parts.nonce, aad: EMPTY_AES_GCM_AAD,
            ciphertext: parts.payload.subarray(SESSION_DATA_KEY_NONCE_BYTES) });
    }

    private getWebEncryptKey(): Promise<CryptoKey> {
        this.webEncryptKey ??= globalThis.crypto.subtle.importKey(
            'raw',
            new Uint8Array(this.secretKey),
            { name: 'AES-GCM' },
            false,
            ['encrypt'],
        ).catch((error) => {
            this.webEncryptKey = undefined;
            throw error;
        });
        return this.webEncryptKey;
    }

    async encrypt(data: any[], options: EncryptOptions = {}): Promise<Uint8Array[]> {
        if (options.contentCodec === 'session-message') {
            return await mapWithConcurrency(data, this.batchConcurrencyLimit, value => sealSessionMessageContent(value, this.secretKey));
        }
        const canUseCachedWebSealer = Boolean(
            this.webOpener
            && this.encryptString === encryptAESGCMString
            && typeof globalThis.crypto?.subtle?.importKey === 'function'
            && typeof globalThis.crypto?.subtle?.encrypt === 'function',
        );
        return syncPerformanceTelemetry.measureAsync(
            'sync.encryption.crypto.aes.encrypt',
            { items: data.length, concurrency: this.batchConcurrencyLimit },
            async () => {
                if (canUseCachedWebSealer) {
                    const key = await this.getWebEncryptKey();
                    return await mapWithConcurrency(data, this.batchConcurrencyLimit, async (item) => {
                        const plaintext = encodeUTF8(serializeSessionDataKeyValue(item));
                        const rawIv = getRandomBytes(SESSION_DATA_KEY_NONCE_BYTES);
                        const iv = rawIv.buffer instanceof ArrayBuffer && rawIv.byteOffset === 0 && rawIv.byteLength === rawIv.buffer.byteLength
                            ? rawIv as Uint8Array<ArrayBuffer>
                            : new Uint8Array(rawIv);
                        const plaintextInput = plaintext.buffer instanceof ArrayBuffer && plaintext.byteOffset === 0 && plaintext.byteLength === plaintext.buffer.byteLength
                            ? plaintext as Uint8Array<ArrayBuffer>
                            : new Uint8Array(plaintext);
                        const ciphertext = await globalThis.crypto.subtle.encrypt(
                            { name: 'AES-GCM', iv },
                            key,
                            plaintextInput,
                        );
                        const ciphertextBytes = new Uint8Array(ciphertext);
                        const payload = new Uint8Array(iv.length + ciphertextBytes.length);
                        payload.set(iv, 0);
                        payload.set(ciphertextBytes, iv.length);
                        return frameSessionDataKeyBundleV0(payload);
                    });
                }
                return await mapWithConcurrency(data, this.batchConcurrencyLimit, async (item) => {
                    // Serialize to JSON string first
                    const encrypted = decodeBase64(
                        await this.encryptString(serializeSessionDataKeyValue(item), this.secretKeyB64)
                    );
                    return frameSessionDataKeyBundleV0(encrypted);
                });
            },
        );
    }

    async decrypt(data: Uint8Array[], options: DecryptOptions = {}): Promise<(any | null)[]> {
        return syncPerformanceTelemetry.measureAsync(
            'sync.encryption.crypto.aes.decrypt',
            { items: data.length, concurrency: this.batchConcurrencyLimit },
            async () => {
                const referenceRun = async () => this.decryptReference(data);
                const nativeCryptoWorker = this.nativeCryptoWorker;
                if (nativeCryptoWorker) {
                    return await decryptWithNativeAuthenticationClassification(data, nativeCryptoWorker, () => decryptAesGcmJsonBatchWithNativeWorker(
                        data,
                        this.secretKey,
                        nativeCryptoWorker,
                        referenceRun,
                        { signal: options.signal },
                    ), (item, onFailure) => this.decryptReference([item], { onAuthenticationFailure: onFailure }), options);
                }
                return await this.decryptReference(data, options);
            },
        );
    }

    private async decryptSingleBundle(item: Uint8Array, index: number, options: DecryptOptions): Promise<any | null> {
        let decryptedString: string | null;
        try {
            const parts = readSessionDataKeyBundle(item);
            if (parts.status !== 'ready') {
                options.onAuthenticationFailure?.(index);
                return null;
            }
            if (parts.version === 1) {
                const opened = this.webOpener
                    ? await this.webOpener.openBundle(parts)
                    : await openSessionMessageContent(item, this.secretKey);
                if (opened.status === 'authentication_failed' || opened.status === 'unsupported') options.onAuthenticationFailure?.(index);
                return opened.status === 'authenticated' ? opened.value : null;
            }
            decryptedString = this.webOpener && this.decryptString === decryptAESGCMString
                ? decodeUTF8(await this.webOpener.openPayload(parts.payload)).trim()
                : await this.decryptString(encodeBase64(parts.payload), this.secretKeyB64);
        } catch (error) {
            options.onAuthenticationFailure?.(index);
            return null;
        }
        if (decryptedString === null) {
            options.onAuthenticationFailure?.(index);
            return null;
        }
        const result = parseSessionDataKeyValue(decryptedString);
        return result.status === 'authenticated' ? result.value : null;
    }

    private async decryptReference(data: readonly Uint8Array[], options: DecryptOptions = {}): Promise<(any | null)[]> {
        return await mapWithConcurrency(data, this.batchConcurrencyLimit, (item, index) => this.decryptSingleBundle(item, index, options));
    }

    private async decryptBase64Reference(data: readonly string[], options: DecryptOptions = {}): Promise<(any | null)[]> {
        const thresholdBytes = readAesBase64DecryptWorkerThresholdBytes();
        const isLargeByIndex = thresholdBytes <= 0
            ? null
            : data.map((value) => hasBase64PayloadAtLeastBytes(value, thresholdBytes));
        const hasLargePayload = thresholdBytes <= 0
            ? data.length > 0
            : isLargeByIndex!.some(Boolean);
        const decryptOne = async (item: string, index: number): Promise<any | null> => {
            try {
                return await this.decryptSingleBundle(decodeBase64(item, 'base64'), index, options);
            } catch {
                options.onAuthenticationFailure?.(index);
                return null;
            }
        };
        if (!hasLargePayload) {
            return await mapWithConcurrency(data, this.batchConcurrencyLimit, decryptOne);
        }
        const results: (any | null)[] = new Array(data.length);
        if (isLargeByIndex === null) {
            for (let index = 0; index < data.length; index += 1) {
                results[index] = await decryptOne(data[index]!, index);
                await yieldToEventLoop();
            }
            return results;
        }
        const smallIndices: number[] = [];
        const largeIndices: number[] = [];
        for (let index = 0; index < data.length; index += 1) {
            if (isLargeByIndex[index]) {
                largeIndices.push(index);
            } else {
                smallIndices.push(index);
            }
        }
        const runLarge = async () => {
            for (let i = 0; i < largeIndices.length; i += 1) {
                const index = largeIndices[i]!;
                results[index] = await decryptOne(data[index]!, index);
                await yieldToEventLoop();
            }
        };
        if (smallIndices.length === 0) {
            await runLarge();
            return results;
        }
        await Promise.all([
            mapWithConcurrency(smallIndices, this.batchConcurrencyLimit, async (index) => {
                results[index] = await decryptOne(data[index]!, index);
            }),
            runLarge(),
        ]);
        return results;
    }

    private async decryptBase64WithNativeWorker(
        data: readonly string[],
        options: DecryptOptions = {},
    ): Promise<(any | null)[]> {
        return syncPerformanceTelemetry.measureAsync(
            'sync.encryption.crypto.aes.decrypt',
            { items: data.length, concurrency: this.batchConcurrencyLimit },
            async () => {
                const referenceRun = async () => this.decryptBase64Reference(data);
                const nativeCryptoWorker = this.nativeCryptoWorker;
                if (nativeCryptoWorker) {
                    return await decryptWithNativeAuthenticationClassification(data, nativeCryptoWorker, () => decryptAesGcmJsonBase64BatchWithNativeWorker(
                        data,
                        this.secretKey,
                        nativeCryptoWorker,
                        referenceRun,
                        { signal: options.signal },
                    ), (item, onFailure) => this.decryptBase64Reference([item], { onAuthenticationFailure: onFailure }), options);
                }
                return await this.decryptBase64Reference(data, options);
            },
        );
    }

    private async decryptBase64WithoutNativeWorker(
        data: readonly string[],
        options: DecryptOptions = {},
    ): Promise<(any | null)[]> {
        return await syncPerformanceTelemetry.measureAsync(
            'sync.encryption.crypto.aes.decrypt',
            { items: data.length, concurrency: this.batchConcurrencyLimit },
            async () => this.decryptBase64Reference(data, options),
        );
    }
}
