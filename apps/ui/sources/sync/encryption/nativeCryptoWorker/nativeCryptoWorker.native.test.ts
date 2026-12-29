import { beforeEach, describe, expect, it, vi } from 'vitest';
import xWingVectors from '../../../../../../packages/protocol/src/crypto/fixtures/xWingDraft11Vectors.json';

import {
    NATIVE_CRYPTO_WORKER_OPERATION,
    NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON,
} from './types';

const nativeModuleMock = vi.hoisted(() => ({
    requireNativeModule: vi.fn(),
}));

vi.mock('expo-modules-core', () => ({
    requireNativeModule: nativeModuleMock.requireNativeModule,
}));

describe('createNativeCryptoWorker native', () => {
    beforeEach(() => {
        vi.resetModules();
        nativeModuleMock.requireNativeModule.mockReset();
    });

    it('reports unavailable when the Expo module is missing', async () => {
        nativeModuleMock.requireNativeModule.mockImplementationOnce(() => {
            throw new Error('missing module');
        });
        const { createNativeCryptoWorker } = await import('./nativeCryptoWorker.native');

        expect(await createNativeCryptoWorker().probe()).toEqual({
            available: false,
            failureReason: NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.missing,
        });
    });

    it('maps diagnostic echo failures to numeric failure reasons', async () => {
        nativeModuleMock.requireNativeModule.mockReturnValueOnce({
            getCapabilities: async () => ({ moduleVersion: 1, supportedOperations: [], platform: 'android' }),
            echoBatchForDiagnostics: async () => ['wrong'],
        });
        const { createNativeCryptoWorker } = await import('./nativeCryptoWorker.native');

        expect(await createNativeCryptoWorker().probe()).toEqual({
            available: false,
            failureReason: NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.echoFailed,
        });
    });

    it('reports native availability with version and warmup fields', async () => {
        nativeModuleMock.requireNativeModule.mockReturnValueOnce({
            getCapabilities: async () => ({
                moduleVersion: 1,
                supportedOperations: [
                    'decryptDataKeyEnvelopeV1',
                    'decryptSecretboxJson',
                    'unknownOperation',
                ],
                platform: 'ios',
            }),
            echoBatchForDiagnostics: async (values: readonly string[]) => values,
        });
        const { createNativeCryptoWorker } = await import('./nativeCryptoWorker.native');

        expect(await createNativeCryptoWorker().probe()).toEqual({
            available: true,
            failureReason: NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.ok,
            nativeVersion: 1,
            warmupMs: expect.any(Number),
            supportedOperations: [
                NATIVE_CRYPTO_WORKER_OPERATION.decryptSecretboxJson,
            ],
        });
    });

    it('routes data-key envelope batches to the native module', async () => {
        const decryptDataKeyEnvelopeV1SharedMaterialBatch = vi.fn(async () => ['opened-key', null]);
        nativeModuleMock.requireNativeModule.mockReturnValueOnce({
            getCapabilities: async () => ({ moduleVersion: 2, supportedOperations: ['decryptDataKeyEnvelopeV1'], platform: 'android' }),
            echoBatchForDiagnostics: async (values: readonly string[]) => values,
            decryptDataKeyEnvelopeV1SharedMaterialBatch,
        });
        const { createNativeCryptoWorker } = await import('./nativeCryptoWorker.native');

        const request = {
            scope: { accountId: 'account', serverId: 'server', generation: 1 },
            items: [
                { envelopeBase64: 'envelope-1' },
                { envelopeBase64: 'envelope-2' },
            ],
            material: { recipientSecretKeyOrSeedBase64: 'legacy', selfWrappingKeyBase64: 'self' },
        };
        await expect(createNativeCryptoWorker().decryptDataKeyEnvelopeV1(request)).resolves.toEqual({
            status: 'ok',
            source: 'native',
            items: ['opened-key', null],
        });
        expect(decryptDataKeyEnvelopeV1SharedMaterialBatch).toHaveBeenCalledWith(['envelope-1', 'envelope-2'], request.material);
    });

    const perItemRequest = {
        scope: { accountId: 'account', serverId: 'server', generation: 1 },
        items: [
            { envelopeBase64: 'self-1', selfWrappingKeyBase64: 'item-key-1' },
            { envelopeBase64: 'legacy' },
            { envelopeBase64: 'self-2', selfWrappingKeyBase64: 'item-key-2' },
        ],
        material: { recipientSecretKeyOrSeedBase64: 'legacy-key' },
    };

    it('sends an item-key batch through one native bridge call with its shared legacy key', async () => {
        const decryptDataKeyEnvelopeV1PerItemMaterialBatch = vi.fn(async () => ['opened-1', null, 'opened-2']);
        const decryptDataKeyEnvelopeV1SharedMaterialBatch = vi.fn();
        nativeModuleMock.requireNativeModule.mockReturnValueOnce({
            decryptDataKeyEnvelopeV1PerItemMaterialBatch,
            decryptDataKeyEnvelopeV1SharedMaterialBatch,
        });
        const { createNativeCryptoWorker } = await import('./nativeCryptoWorker.native');

        await expect(createNativeCryptoWorker().decryptDataKeyEnvelopeV1(perItemRequest)).resolves.toEqual({
            status: 'ok', source: 'native', items: ['opened-1', null, 'opened-2'],
        });
        expect(decryptDataKeyEnvelopeV1PerItemMaterialBatch).toHaveBeenCalledExactlyOnceWith(perItemRequest.items, perItemRequest.material);
        expect(decryptDataKeyEnvelopeV1SharedMaterialBatch).not.toHaveBeenCalled();
    });

    it('reports the existing unavailable error on a native build with only the shared bridge', async () => {
        const decryptDataKeyEnvelopeV1SharedMaterialBatch = vi.fn();
        nativeModuleMock.requireNativeModule.mockReturnValueOnce({ decryptDataKeyEnvelopeV1SharedMaterialBatch });
        const { createNativeCryptoWorker } = await import('./nativeCryptoWorker.native');

        await expect(createNativeCryptoWorker().decryptDataKeyEnvelopeV1(perItemRequest)).rejects.toMatchObject({
            code: 'native_crypto_worker_unavailable',
            failureReason: NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.missing,
        });
        expect(decryptDataKeyEnvelopeV1SharedMaterialBatch).not.toHaveBeenCalled();
    });

    it('passes only Protocol-admitted OTHER bodies to the native batch', async () => {
        const { ct, seed } = xWingVectors.kem[0];
        const { secretbox, dataKey } = xWingVectors.fixedEnvelopes[0];
        const body = ct + secretbox;
        const toBase64 = (hex: string) => Buffer.from(hex, 'hex').toString('base64');
        const opened = toBase64(dataKey);
        const decryptOtherDataKeyEnvelopeV1Batch = vi.fn(async () => [opened, null, null]);
        nativeModuleMock.requireNativeModule.mockReturnValueOnce({ decryptOtherDataKeyEnvelopeV1Batch });
        const { createNativeCryptoWorker } = await import('./nativeCryptoWorker.native');
        const recipientSeedBase64 = toBase64(seed);

        const result = await createNativeCryptoWorker().decryptDataKeyEnvelopeV1({
            scope: { accountId: 'account', serverId: 'server', generation: 1 },
            items: [`02${body}`, `01${body}`, `02${body.slice(2)}`]
                .map(hex => ({ envelopeBase64: toBase64(hex) })),
            material: {},
            other: { recipientSeedBase64, purpose: 'machine' },
        });

        expect(result).toEqual({ status: 'ok', source: 'native', items: [opened, null, null] });
        expect(decryptOtherDataKeyEnvelopeV1Batch).toHaveBeenCalledWith(
            [toBase64(body), '', ''], { otherRecipientSeedBase64: recipientSeedBase64, otherPurpose: 'machine' },
        );
    });

    it('routes secretbox JSON batches to the native module and parses per-item results', async () => {
        const decryptSecretboxJsonBatch = vi.fn(async () => [
            '{"__happierSerializedJsonValueV1":true,"type":"json","value":{"ok":true}}',
            null,
            '{"__happierSerializedJsonValueV1":true,"type":"undefined"}',
            '{',
        ]);
        nativeModuleMock.requireNativeModule.mockReturnValueOnce({
            getCapabilities: async () => ({ moduleVersion: 1, supportedOperations: ['decryptSecretboxJson'], platform: 'ios' }),
            echoBatchForDiagnostics: async (values: readonly string[]) => values,
            decryptSecretboxJsonBatch,
        });
        const { createNativeCryptoWorker } = await import('./nativeCryptoWorker.native');

        const request = {
            scope: { accountId: 'account', serverId: 'server', generation: 1 },
            items: [
                { ciphertextBase64: 'ciphertext-1', keyBase64: 'key-1' },
                { ciphertextBase64: 'ciphertext-2', keyBase64: 'key-2' },
                { ciphertextBase64: 'ciphertext-3', keyBase64: 'key-3' },
                { ciphertextBase64: 'ciphertext-4', keyBase64: 'key-4' },
            ],
        };

        await expect(createNativeCryptoWorker().decryptSecretboxJson(request)).resolves.toEqual({
            status: 'ok',
            source: 'native',
            items: [{ ok: true }, null, undefined, null],
        });
        expect(decryptSecretboxJsonBatch).toHaveBeenCalledWith(request.items);
    });

    it('routes AES-GCM JSON batches to the native module and parses per-item results', async () => {
        const decryptAesGcmJsonBatch = vi.fn(async () => [
            '{"__happierSerializedJsonValueV1":true,"type":"json","value":["x",1]}',
            null,
            '{"__happierSerializedJsonValueV1":true,"type":"json","value":null}',
        ]);
        nativeModuleMock.requireNativeModule.mockReturnValueOnce({
            getCapabilities: async () => ({ moduleVersion: 1, supportedOperations: ['decryptAesGcmJson'], platform: 'android' }),
            echoBatchForDiagnostics: async (values: readonly string[]) => values,
            decryptAesGcmJsonBatch,
        });
        const { createNativeCryptoWorker } = await import('./nativeCryptoWorker.native');

        const request = {
            scope: { accountId: 'account', serverId: null, generation: 2 },
            items: [
                { encryptedPayloadBase64: 'payload-1', keyBase64: 'key-1' },
                { encryptedPayloadBase64: 'payload-2', keyBase64: 'key-2' },
                { encryptedPayloadBase64: 'payload-3', keyBase64: 'key-3' },
            ],
        };

        await expect(createNativeCryptoWorker().decryptAesGcmJson(request)).resolves.toEqual({
            status: 'ok',
            source: 'native',
            items: [['x', 1], null, null],
        });
        expect(decryptAesGcmJsonBatch).toHaveBeenCalledWith(request.items);
    });
});


describe('native password derivation', () => {
    beforeEach(() => { vi.resetModules(); nativeModuleMock.requireNativeModule.mockReset(); });
    const request = { passwordBase64: 'YWJjZGVmZ2hpamtsbW5v', saltBase64: 'AAAAAAAAAAAAAAAAAAAAAA==', opsLimit: 3, memLimitBytes: 67108864, outputBytes: 32 as const };
    it('fails closed when an older native build lacks password derivation', async () => {
        nativeModuleMock.requireNativeModule.mockReturnValue({});
        const { derivePasswordEnvelopeKey } = await import('./nativeCryptoWorker.native');
        await expect(derivePasswordEnvelopeKey(request)).rejects.toMatchObject({ code: 'native_crypto_worker_unavailable' });
    });
    it('decodes a fixed-length result and rejects malformed native key material', async () => {
        const derive = vi.fn().mockResolvedValueOnce('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=').mockResolvedValueOnce('AA==');
        nativeModuleMock.requireNativeModule.mockReturnValue({ derivePasswordEnvelopeKey: derive });
        const { derivePasswordEnvelopeKey } = await import('./nativeCryptoWorker.native');
        await expect(derivePasswordEnvelopeKey(request)).resolves.toEqual(new Uint8Array(32));
        await expect(derivePasswordEnvelopeKey(request)).rejects.toThrow();
    });
    it('fences a late native completion after cancellation', async () => {
        let complete!: (key: string) => void;
        nativeModuleMock.requireNativeModule.mockReturnValue({ derivePasswordEnvelopeKey: () => new Promise<string>((resolve) => { complete = resolve; }) });
        const { derivePasswordEnvelopeKey } = await import('./nativeCryptoWorker.native');
        const controller = new AbortController();
        const pending = derivePasswordEnvelopeKey(request, controller.signal);
        controller.abort();
        complete('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    });
});
