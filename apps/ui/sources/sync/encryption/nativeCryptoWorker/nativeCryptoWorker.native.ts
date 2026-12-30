import { requireNativeModule } from 'expo-modules-core';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, XWING_BOX_V1_OVERHEAD_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { decodeEncryptedDataKeyEnvelopeV1Base64 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import type { XWingBoxOpenInput } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { parseSerializedJsonValue } from '@happier-dev/protocol/crypto/serializedJsonValue';

import {
    NATIVE_CRYPTO_WORKER_OPERATION,
    NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON,
    NativeCryptoWorkerUnavailableError,
    type CryptoWorkerBatchRequest,
    type NativeCryptoWorker,
    type NativeCryptoWorkerAesGcmJsonItem,
    type NativeCryptoWorkerBatchResult,
    type NativeCryptoWorkerCapability,
    type NativeCryptoWorkerDataKeyEnvelopeItem,
    type NativeCryptoWorkerDataKeyEnvelopeMaterial,
    type NativeCryptoWorkerDataKeyEnvelopeRequest,
    type NativeCryptoWorkerOperation,
    type NativeCryptoWorkerProbeFailureReason,
    type NativeCryptoWorkerSecretboxJsonItem,
} from './types';

type NativeCapabilitiesResult = Readonly<{
    moduleVersion?: unknown;
    platform?: unknown;
    supportedOperations?: unknown;
}>;

type NativeContentOpenResult = Readonly<{ status: 'authenticated'; serializedJson: string }>
    | Readonly<{ status: 'unsupported' | 'authentication_failed' | 'invalid_payload' }>;

type HappierCryptoWorkerNativeModule = Readonly<{
    openAesGcmContentBatch?: (items: readonly NativeCryptoWorkerAesGcmJsonItem[]) => Promise<readonly NativeContentOpenResult[]>;
    encodeContentValueBase64?: (jsonBase64: string) => Promise<string | null>;
    decodeContentValueBase64?: (frameBase64: string) => Promise<string | null>;
    encryptAesGcmContentBatch?: (items: readonly Readonly<{ jsonBase64: string; keyBase64: string; nonceBase64: string }>[]) => Promise<readonly (string | null)[]>;
    derivePasswordEnvelopeKey?: (request: NativePasswordEnvelopeKeyRequest) => Promise<string>;
    getCapabilities?: () => Promise<NativeCapabilitiesResult>;
    echoBatchForDiagnostics?: (values: readonly string[]) => Promise<readonly string[]>;
    decryptDataKeyEnvelopeV1SharedMaterialBatch?: (
        envelopes: readonly string[],
        material: NativeCryptoWorkerDataKeyEnvelopeMaterial,
    ) => Promise<readonly (string | null)[]>;
    decryptDataKeyEnvelopeV1PerItemMaterialBatch?: (
        items: readonly NativeCryptoWorkerDataKeyEnvelopeItem[],
        material: NativeCryptoWorkerDataKeyEnvelopeMaterial,
    ) => Promise<readonly (string | null)[]>;
    decryptOtherDataKeyEnvelopeV1Batch?: (
        bodies: readonly string[],
        material: Readonly<{ otherRecipientSeedBase64: string; otherPurpose: string }>,
    ) => Promise<readonly (string | null)[]>;
    openXWingBoxV1?: (
        body: string,
        material: Readonly<{ otherRecipientSeedBase64: string; otherRecipientPublicKeyBase64: string; otherPurpose: string }>,
        context: string,
        plaintextBytes: number,
    ) => Promise<string | null>;
    decryptSecretboxJsonBatch?: (
        items: readonly NativeCryptoWorkerSecretboxJsonItem[],
    ) => Promise<readonly (string | null)[]>;
    decryptAesGcmJsonBatch?: (
        items: readonly NativeCryptoWorkerAesGcmJsonItem[],
    ) => Promise<readonly (string | null)[]>;
}>;

/** Codec and byte AES remain on the native worker queue; no string cipher fallback. */
export async function encodeNativeContentValue(json: Uint8Array): Promise<Uint8Array> {
    const module = getNativeModule();
    if (!module?.encodeContentValueBase64) throw new NativeCryptoWorkerUnavailableError(NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.missing);
    const encoded = await module.encodeContentValueBase64(encodeBase64(json));
    if (encoded === null) throw new Error('Native content encoding failed');
    return decodeBase64(encoded);
}

export async function decodeNativeContentValue(frame: Uint8Array): Promise<string | null> {
    const module = getNativeModule();
    if (!module?.decodeContentValueBase64) throw new NativeCryptoWorkerUnavailableError(NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.missing);
    return await module.decodeContentValueBase64(encodeBase64(frame));
}

export async function sealNativeSessionMessageContent(json: Uint8Array, key: Uint8Array, nonce: Uint8Array): Promise<Uint8Array> {
    const module = getNativeModule();
    if (!module?.encryptAesGcmContentBatch) throw new NativeCryptoWorkerUnavailableError(NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.missing);
    const [sealed] = await module.encryptAesGcmContentBatch([{ jsonBase64: encodeBase64(json), keyBase64: encodeBase64(key), nonceBase64: encodeBase64(nonce) }]);
    if (sealed == null) throw new Error('Native content encryption failed');
    return decodeBase64(sealed);
}

export async function openNativeSessionMessageContent(bundle: Uint8Array, key: Uint8Array): Promise<NativeContentOpenResult> {
    const module = getNativeModule();
    if (!module?.openAesGcmContentBatch) throw new NativeCryptoWorkerUnavailableError(NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.missing);
    const [opened] = await module.openAesGcmContentBatch([{ encryptedPayloadBase64: encodeBase64(bundle), keyBase64: encodeBase64(key) }]);
    if (!opened) throw new Error('Native content decryption returned no result');
    return opened;
}

const probeEchoPayload = 'happier-crypto-worker-probe';

let nativeModule: HappierCryptoWorkerNativeModule | null | undefined;

function getNativeModule(): HappierCryptoWorkerNativeModule | null {
    if (nativeModule !== undefined) return nativeModule;
    try {
        nativeModule = requireNativeModule<HappierCryptoWorkerNativeModule>('HappierCryptoWorker');
    } catch {
        nativeModule = null;
    }
    return nativeModule;
}

function unavailable(reason: NativeCryptoWorkerProbeFailureReason): NativeCryptoWorkerCapability {
    return {
        available: false,
        failureReason: reason,
    };
}

function nowMs(): number {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
        return performance.now();
    }
    return Date.now();
}

function normalizeNativeVersion(value: unknown): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    const nativeVersion = Math.trunc(value);
    return nativeVersion > 0 ? nativeVersion : null;
}

function normalizeWarmupMs(startedAtMs: number): number {
    return Math.max(0, Math.trunc(nowMs() - startedAtMs));
}

function normalizeSupportedOperations(value: unknown): NativeCryptoWorkerOperation[] {
    if (!Array.isArray(value)) return [];
    const supported = new Set(Object.values(NATIVE_CRYPTO_WORKER_OPERATION));
    return value.filter((operation): operation is NativeCryptoWorkerOperation =>
        typeof operation === 'string' && supported.has(operation as NativeCryptoWorkerOperation)
    );
}

function parseNativeSerializedJsonItem(value: string | null): unknown | null {
    if (value === null) return null;
    try {
        return parseSerializedJsonValue(value);
    } catch {
        return null;
    }
}

async function probeNativeModule(module: HappierCryptoWorkerNativeModule): Promise<NativeCryptoWorkerCapability> {
    if (!module.getCapabilities || !module.echoBatchForDiagnostics) {
        return unavailable(NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.missing);
    }

    const startedAtMs = nowMs();
    const capabilities = await module.getCapabilities();
    const nativeVersion = normalizeNativeVersion(capabilities.moduleVersion);
    if (nativeVersion === null) {
        return unavailable(NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.wrongVersion);
    }

    const echo = await module.echoBatchForDiagnostics([probeEchoPayload]);
    if (echo.length !== 1 || echo[0] !== probeEchoPayload) {
        return unavailable(NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.echoFailed);
    }

    return {
        available: true,
        failureReason: NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.ok,
        nativeVersion,
        warmupMs: normalizeWarmupMs(startedAtMs),
        supportedOperations: normalizeSupportedOperations(capabilities.supportedOperations).filter(operation =>
            operation !== NATIVE_CRYPTO_WORKER_OPERATION.decryptDataKeyEnvelopeV1
            || typeof module.decryptDataKeyEnvelopeV1SharedMaterialBatch === 'function'),
    };
}

export async function probeNativeXWingBoxV1(): Promise<NativeCryptoWorkerCapability> {
    const module = getNativeModule();
    if (typeof module?.openXWingBoxV1 !== 'function') return unavailable(NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.missing);
    const capability = await probeNativeModule(module);
    return capability.available
        ? { ...capability, supportedOperations: [NATIVE_CRYPTO_WORKER_OPERATION.openXWingBoxV1] }
        : capability;
}

export async function openNativeXWingBoxV1(input: XWingBoxOpenInput): Promise<Uint8Array | null> {
    const module = getNativeModule();
    if (!module?.openXWingBoxV1) throw new NativeCryptoWorkerUnavailableError(NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.missing);
    const { envelope, recipient, purpose, context } = input;
    const plaintextBytes = envelope.length - XWING_BOX_V1_OVERHEAD_BYTES;
    if (envelope[0] !== ENCRYPTED_DATA_KEY_OTHER_TAG || plaintextBytes <= 0) return null;
    const opened = await module.openXWingBoxV1(encodeBase64(envelope.subarray(1)), {
        otherRecipientSeedBase64: encodeBase64(recipient.secretKey),
        otherRecipientPublicKeyBase64: encodeBase64(recipient.publicKey),
        otherPurpose: purpose,
    }, encodeBase64(context), plaintextBytes);
    if (opened === null) return null;
    const plaintext = decodeBase64(opened);
    if (plaintext.length !== plaintextBytes || encodeBase64(plaintext) !== opened) {
        plaintext.fill(0);
        throw new NativeCryptoWorkerUnavailableError(NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.unknown);
    }
    return plaintext;
}

function unavailableResult<T>(request: CryptoWorkerBatchRequest<unknown>): NativeCryptoWorkerBatchResult<T> {
    if (request.signal?.aborted === true) {
        return { status: 'cancelled', source: 'cancelled', items: [] };
    }
    throw new NativeCryptoWorkerUnavailableError(NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.missing);
}

export function createNativeCryptoWorker(): NativeCryptoWorker {
    return {
        async probe() {
            const module = getNativeModule();
            if (!module) {
                return unavailable(NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.missing);
            }
            try {
                return await probeNativeModule(module);
            } catch {
                return unavailable(NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.unknown);
            }
        },
        async decryptDataKeyEnvelopeV1(
            request: NativeCryptoWorkerDataKeyEnvelopeRequest,
        ): Promise<NativeCryptoWorkerBatchResult<string | null>> {
            if (request.signal?.aborted === true) {
                return { status: 'cancelled', source: 'cancelled', items: [] };
            }
            const module = getNativeModule();
            if (request.other) {
                if (!module?.decryptOtherDataKeyEnvelopeV1Batch) return unavailableResult(request);
                const bodies = request.items.map(({ envelopeBase64 }) => {
                    const bytes = decodeEncryptedDataKeyEnvelopeV1Base64(envelopeBase64);
                    return bytes?.[0] === ENCRYPTED_DATA_KEY_OTHER_TAG ? encodeBase64(bytes.subarray(1)) : '';
                });
                return {
                    status: 'ok',
                    source: 'native',
                    items: await module.decryptOtherDataKeyEnvelopeV1Batch(bodies, {
                        otherRecipientSeedBase64: request.other.recipientSeedBase64,
                        otherPurpose: request.other.purpose,
                    }),
                };
            }
            if (request.items.some(item => item.selfWrappingKeyBase64 !== undefined)) {
                if (!module?.decryptDataKeyEnvelopeV1PerItemMaterialBatch) return unavailableResult(request);
                return {
                    status: 'ok',
                    source: 'native',
                    items: await module.decryptDataKeyEnvelopeV1PerItemMaterialBatch(request.items, request.material),
                };
            }
            if (!module?.decryptDataKeyEnvelopeV1SharedMaterialBatch) {
                return unavailableResult(request);
            }
            return {
                status: 'ok',
                source: 'native',
                items: await module.decryptDataKeyEnvelopeV1SharedMaterialBatch(request.items.map(item => item.envelopeBase64), request.material),
            };
        },
        async decryptSecretboxJson(
            request: CryptoWorkerBatchRequest<NativeCryptoWorkerSecretboxJsonItem>,
        ): Promise<NativeCryptoWorkerBatchResult<unknown | null>> {
            if (request.signal?.aborted === true) {
                return { status: 'cancelled', source: 'cancelled', items: [] };
            }
            const module = getNativeModule();
            if (!module?.decryptSecretboxJsonBatch) {
                return unavailableResult(request);
            }
            const items = await module.decryptSecretboxJsonBatch(request.items);
            return {
                status: 'ok',
                source: 'native',
                items: items.map(parseNativeSerializedJsonItem),
            };
        },
        async decryptAesGcmJson(
            request: CryptoWorkerBatchRequest<NativeCryptoWorkerAesGcmJsonItem>,
        ): Promise<NativeCryptoWorkerBatchResult<unknown | null>> {
            if (request.signal?.aborted === true) {
                return { status: 'cancelled', source: 'cancelled', items: [] };
            }
            const module = getNativeModule();
            if (!module?.decryptAesGcmJsonBatch) {
                return unavailableResult(request);
            }
            const items = await module.decryptAesGcmJsonBatch(request.items);
            return {
                status: 'ok',
                source: 'native',
                items: items.map(parseNativeSerializedJsonItem),
            };
        },
    };
}

/** The input bytes have already passed the shared exact UTF-8 password policy. */
export type NativePasswordEnvelopeKeyRequest = Readonly<{
    passwordBase64: string;
    saltBase64: string;
    opsLimit: number;
    memLimitBytes: number;
    outputBytes: 32;
}>;

/** Password KDF never uses the batch worker's reference fallback or routing thresholds. */
export async function derivePasswordEnvelopeKey(
    request: NativePasswordEnvelopeKeyRequest,
    signal?: AbortSignal,
): Promise<Uint8Array> {
    const throwIfAborted = () => {
        if (signal?.aborted) {
            const error = new Error('Password derivation cancelled');
            error.name = 'AbortError';
            throw error;
        }
    };
    throwIfAborted();
    const module = getNativeModule();
    if (!module?.derivePasswordEnvelopeKey) {
        throw new NativeCryptoWorkerUnavailableError(NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.missing);
    }
    const encoded = await module.derivePasswordEnvelopeKey(request);
    throwIfAborted();
    if (typeof encoded !== 'string' || encoded.length !== 44) {
        throw new Error('Invalid native password key');
    }
    const key = decodeBase64(encoded);
    if (key.length !== 32 || encodeBase64(key) !== encoded) {
        key.fill(0);
        throw new Error('Invalid native password key');
    }
    return key;
}
