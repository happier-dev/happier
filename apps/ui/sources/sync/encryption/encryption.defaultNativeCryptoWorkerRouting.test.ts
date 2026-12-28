import { Platform } from 'react-native';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { syncPerformanceTelemetry } from '@/sync/runtime/syncPerformanceTelemetry';

import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { decodeEncryptedDataKeyEnvelopeV1Base64, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createDeferred } from '@/dev/testkit';

import { Encryption } from './encryption';
import { DataKeyOpeningCancelledError } from './dataKeyOpenings';
import { openOtherDataKeyEnvelopeBatch } from './nativeCryptoWorker/openOtherDataKeyEnvelopeBatch';
import { createFakeCryptoWorker } from './nativeCryptoWorker/fakeCryptoWorker';
import { resetNativeCryptoWorkerCapabilityCacheForTests } from './nativeCryptoWorker/nativeCryptoWorkerRouting';
import { resetNativeCryptoWorkerQueueLifecycleForTests } from './nativeCryptoWorker/nativeCryptoWorkerQueue';
import { resetDefaultNativeCryptoWorkerRoutingForTests } from './nativeCryptoWorker/nativeCryptoWorkerRoutingConfig';
import { log } from '@/log';
import { NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON, NativeCryptoWorkerUnavailableError, type NativeCryptoWorker,
    type NativeCryptoWorkerDataKeyEnvelopeRequest,
} from './nativeCryptoWorker/types';

type RecordedBatch = Readonly<{
    accountId: string;
    serverId: string | null;
    items: NativeCryptoWorkerDataKeyEnvelopeRequest['items'];
    material: NativeCryptoWorkerDataKeyEnvelopeRequest['material'];
}>;

/**
 * Wraps the canonical fake worker so the real per-item decrypt still runs while the
 * batches that actually crossed the (fake) bridge are observable.
 */
function createRecordingCryptoWorker(): { worker: NativeCryptoWorker; batches: RecordedBatch[] } {
    const inner = createFakeCryptoWorker();
    const batches: RecordedBatch[] = [];
    return {
        batches,
        worker: {
            probe: () => inner.probe(),
            decryptDataKeyEnvelopeV1: (request) => {
                batches.push({
                    accountId: request.scope.accountId,
                    serverId: request.scope.serverId,
                    items: request.items,
                    material: request.material,
                });
                return inner.decryptDataKeyEnvelopeV1(request);
            },
            decryptSecretboxJson: (request) => inner.decryptSecretboxJson(request),
            decryptAesGcmJson: (request) => inner.decryptAesGcmJson(request),
        },
    };
}

async function sealDataKeys(encryption: Encryption, dataKeys: readonly Uint8Array[]): Promise<string[]> {
    const envelopes: string[] = [];
    for (const dataKey of dataKeys) {
        envelopes.push(encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' }), 'base64'));
    }
    return envelopes;
}

describe('Encryption native crypto worker routing default', () => {
    it.each([
        { platform: 'ios', mode: 'off', failure: 'missing', development: false },
        { platform: 'android', mode: 'auto', failure: 'bridge', development: false },
        { platform: 'ios', mode: 'auto', failure: 'missing', development: true },
    ] as const)('opens phone OTHER with native $failure ($platform, development=$development)', async ({ platform, mode, failure, development }) => {
        const root = new Uint8Array(32).fill(81);
        const dataKey = new Uint8Array(32).fill(83);
        const { publicKey } = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(root));
        const envelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
            suite: 'other', purpose: 'session', dataKey, recipientPublicKey: publicKey,
            kem: await loadXWingDraft11(), randomBytes: length => new Uint8Array(length).fill(84),
        }));
        const encryption = Encryption.createForRotatedAccount({
            readContentRoot: async () => root,
            readHistory: { readContent: async () => ({ legacyContentKey: new Uint8Array(32), predecessorContentRoots: [] }) },
        });
        const worker = createFakeCryptoWorker();
        encryption.configureNativeCryptoWorker({ worker: {
            ...worker,
            probe: failure === 'missing' ? async () => ({
                available: false, failureReason: NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.missing,
            }) : worker.probe,
            decryptDataKeyEnvelopeV1: async () => { throw new Error('bridge rejected'); },
        }, routing: { mode } });

        const originalPlatform = Platform.OS;
        Platform.OS = platform;
        vi.stubGlobal('__DEV__', development);
        const logged = vi.spyOn(log, 'log');
        try {
            const opening = encryption.decryptEncryptionKey(envelope, { dataKeyPurpose: 'session', workClass: 'interactive' });
            if (development) {
                await expect(opening).resolves.toEqual(dataKey);
            } else {
                await expect(opening).rejects.toBeInstanceOf(NativeCryptoWorkerUnavailableError);
            }
            expect(logged.mock.calls.some(([message]) => message.includes('native crypto worker required'))).toBe(!development);
        } finally {
            encryption.retireAccountMaterial();
            logged.mockRestore();
            vi.unstubAllGlobals();
            Platform.OS = originalPlatform;
        }
    });

    it('sends an exact-demand shared Session open to the worker with each admitted recipient', async () => {
        const currentRoot = new Uint8Array(32).fill(81);
        const predecessorRoot = new Uint8Array(32).fill(82);
        const dataKey = new Uint8Array(32).fill(83);
        const currentSeed = deriveAccountXWingSeedV1(currentRoot);
        const predecessorSeed = deriveAccountXWingSeedV1(predecessorRoot);
        const { publicKey } = await createXWingDraft11Recipient(predecessorSeed);
        const envelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
            suite: 'other', purpose: 'session', dataKey, recipientPublicKey: publicKey,
            kem: await loadXWingDraft11(), randomBytes: length => new Uint8Array(length).fill(84),
        }));
        const encryption = Encryption.createForRotatedAccount({
            readContentRoot: async () => currentRoot,
            readHistory: { readContent: async () => ({ legacyContentKey: new Uint8Array(32),
                predecessorContentRoots: [predecessorRoot] }) },
        });
        const worker = createFakeCryptoWorker();
        const observed: string[] = [];
        encryption.configureNativeCryptoWorker({ worker: { ...worker,
            decryptDataKeyEnvelopeV1: async (request) => {
                if (!request.other) return worker.decryptDataKeyEnvelopeV1(request);
                observed.push(request.other.recipientSeedBase64);
                const items = await openOtherDataKeyEnvelopeBatch(
                    request.items.map(item => decodeEncryptedDataKeyEnvelopeV1Base64(item.envelopeBase64)),
                    decodeBase64(request.other.recipientSeedBase64), request.other.purpose, { signal: request.signal });
                return { status: 'ok', source: 'reference', items: items.map(item => item ? encodeBase64(item) : null) };
            },
        }, routing: { mode: 'require', minPayloadBytes: 0 } });
        try {
            await expect(encryption.decryptEncryptionKey(envelope, { dataKeyPurpose: 'session', workClass: 'interactive' }))
                .resolves.toEqual(dataKey);
            expect(observed).toEqual([encodeBase64(currentSeed), encodeBase64(predecessorSeed)]);
        } finally {
            encryption.retireAccountMaterial();
        }
    });

    it('batches older Session envelopes and leaves a miss in its original slot', async () => {
        const original = await Encryption.create(new Uint8Array(32).fill(81));
        const other = await Encryption.create(new Uint8Array(32).fill(82));
        const keys = [new Uint8Array(32).fill(83), new Uint8Array(32).fill(85)];
        const [first, last] = await sealDataKeys(original, keys);
        const [unreadable] = await sealDataKeys(other, [new Uint8Array(32).fill(84)]);
        const readContent = vi.fn(async () => ({
            legacyContentKey: original.getContentPrivateKey().slice(),
            predecessorContentRoots: [],
        }));
        const encryption = Encryption.createForRotatedAccount({
            readContentRoot: async () => new Uint8Array(32).fill(86),
            readHistory: { readContent },
        });
        const { worker, batches } = createRecordingCryptoWorker();
        encryption.configureNativeCryptoWorker({ worker, routing: { mode: 'require', minPayloadBytes: 0 } });
        try {
            const envelopes = [first!, unreadable!, last!];
            await expect(encryption.decryptEncryptionKeys(envelopes, { dataKeyPurpose: 'session' }))
                .resolves.toEqual([keys[0], null, keys[1]]);
            expect(readContent).toHaveBeenCalledTimes(1);
            expect(batches).toHaveLength(1);
            expect(batches[0]?.items.map(item => envelopes.indexOf(item.envelopeBase64))).toEqual([0, 1, 2]);
        } finally {
            encryption.retireAccountMaterial();
            original.retireAccountMaterial();
            other.retireAccountMaterial();
        }
    });

    it('sends one recipient key with a batch of distinct data-key envelopes', async () => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(81));
        const worker = createFakeCryptoWorker();
        const bridgePayloads: string[] = [];
        encryption.configureNativeCryptoWorker({
            worker: { ...worker, decryptDataKeyEnvelopeV1: request => {
                bridgePayloads.push(JSON.stringify(request));
                return worker.decryptDataKeyEnvelopeV1(request);
            } },
            routing: { mode: 'require', minPayloadBytes: 0 },
        });
        try {
            const keys = [new Uint8Array(32).fill(83), new Uint8Array(32).fill(84), new Uint8Array(32).fill(85)];
            const envelopes = await sealDataKeys(encryption, keys);
            await expect(encryption.decryptEncryptionKeys(envelopes, { dataKeyPurpose: undefined })).resolves.toEqual(keys);
            expect(bridgePayloads).toHaveLength(1);
            expect(bridgePayloads[0]?.match(/"recipientSecretKeyOrSeedBase64":/g)).toHaveLength(1);
        } finally {
            encryption.retireAccountMaterial();
        }
    });

    it('joins signal-owned interactive openings and lets one borrower cancel without retiring its peer', async () => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(81));
        const { worker, batches } = createRecordingCryptoWorker();
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        encryption.configureNativeCryptoWorker({ worker: { ...worker,
            decryptDataKeyEnvelopeV1: async request => {
                entered.resolve();
                await release.promise;
                return worker.decryptDataKeyEnvelopeV1(request);
            },
        }, routing: { mode: 'require', minPayloadBytes: 0 } });
        const key = new Uint8Array(32).fill(82);
        const [envelope] = await sealDataKeys(encryption, [key]);
        const first = new AbortController(), second = new AbortController();
        const abandoned = encryption.decryptEncryptionKey(envelope!, { dataKeyPurpose: undefined, signal: first.signal, workClass: 'interactive' });
        await entered.promise;
        const survivor = encryption.decryptEncryptionKey(envelope!, { dataKeyPurpose: undefined, signal: second.signal, workClass: 'interactive' });
        try {
            first.abort();
            await expect(abandoned).rejects.toBeInstanceOf(DataKeyOpeningCancelledError);
            release.resolve();
            expect((await survivor)?.every((byte, index) => byte === key[index])).toBe(true);
            expect(batches.flatMap(batch => batch.items)).toHaveLength(1);
        } finally {
            release.resolve(); first.abort(); second.abort();
            await Promise.allSettled([abandoned, survivor]);
            encryption.retireAccountMaterial();
        }
    });
    beforeEach(() => {
        resetDefaultNativeCryptoWorkerRoutingForTests();
        resetNativeCryptoWorkerCapabilityCacheForTests();
        resetNativeCryptoWorkerQueueLifecycleForTests();
    });

    it.each(['bulk', 'interactive'] as const)('opens a current Session key queued behind a predecessor-only %s read', async (workClass) => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(81));
        const { worker } = createRecordingCryptoWorker();
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        encryption.configureNativeCryptoWorker({ worker: { ...worker,
            decryptDataKeyEnvelopeV1: async request => {
                entered.resolve();
                await release.promise;
                return worker.decryptDataKeyEnvelopeV1(request);
            },
        }, routing: { mode: 'require', minPayloadBytes: 0 } });
        const predecessorKey = new Uint8Array(32).fill(82);
        const currentKey = new Uint8Array(32).fill(83);
        const [predecessor] = await sealDataKeys(encryption, [predecessorKey]);
        const current = encodeBase64(await encryption.encryptEncryptionKey(currentKey, { suite: 'self', purpose: 'session' }), 'base64');
        const otherAccount = await Encryption.create(new Uint8Array(32).fill(91));
        const foreign = encodeBase64(await otherAccount.encryptEncryptionKey(currentKey, { suite: 'self', purpose: 'session' }), 'base64');
        const scope = { dataKeyPurpose: 'session', workClass } as const;
        const first = encryption.decryptEncryptionKeys([predecessor!], scope);
        try {
            await entered.promise;
            const second = encryption.decryptEncryptionKeys([current, foreign], scope);
            // The second read joins the shared queue while the first dispatch is still held.
            await new Promise(resolve => setTimeout(resolve, 0));
            release.resolve();
            await expect(first).resolves.toEqual([predecessorKey]);
            await expect(second).resolves.toEqual([currentKey, null]);
        } finally {
            release.resolve();
            await Promise.allSettled([first]);
            encryption.retireAccountMaterial();
            otherAccount.retireAccountMaterial();
        }
    });

    it('keeps later callers live after the first shared-owner dispatch is cancelled', async () => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(54));
        const { worker, batches } = createRecordingCryptoWorker();
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        let firstDispatch = true;
        encryption.configureNativeCryptoWorker({ worker: { ...worker,
            decryptDataKeyEnvelopeV1: async request => {
                const result = await worker.decryptDataKeyEnvelopeV1(request);
                if (firstDispatch) { firstDispatch = false; entered.resolve(); await release.promise; }
                return result;
            },
        }, routing: { mode: 'auto', minBatchSize: 1, minPayloadBytes: 0, telemetryEnabled: true } });
        const keys = [new Uint8Array(32).fill(61), new Uint8Array(32).fill(62), new Uint8Array(32).fill(63)];
        const envelopes = await sealDataKeys(encryption, keys);
        const first = new AbortController(), next = new AbortController();
        syncPerformanceTelemetry.configure({ enabled: true });
        syncPerformanceTelemetry.reset();
        const abandoned = encryption.decryptEncryptionKey(envelopes[0]!, { dataKeyPurpose: undefined, signal: first.signal, workClass: 'interactive' });
        const pending: Array<Promise<Uint8Array | null>> = [abandoned];
        try {
            await entered.promise;
            const second = encryption.decryptEncryptionKey(envelopes[1]!, { dataKeyPurpose: undefined, signal: next.signal, workClass: 'interactive' });
            const third = encryption.decryptEncryptionKey(envelopes[2]!, { dataKeyPurpose: undefined, signal: next.signal, workClass: 'interactive' });
            pending.push(second, third);
            await vi.waitFor(() => expect(syncPerformanceTelemetry.snapshot().events.find(event =>
                event.name === 'sync.crypto.worker.queueDepth')?.fieldStats?.queueDepth?.max).toBe(2));
            first.abort();
            await expect(abandoned).rejects.toBeInstanceOf(DataKeyOpeningCancelledError);
            release.resolve();
            expect(await Promise.all([second, third])).toEqual(keys.slice(1));
            expect(batches.flatMap(batch => batch.items)).toHaveLength(3);
        } finally {
            release.resolve();
            first.abort(); next.abort();
            await Promise.allSettled(pending);
            syncPerformanceTelemetry.configure({ enabled: false });
            syncPerformanceTelemetry.reset();
        }
    });

    it('scope retirement aborts physical key work after callers detach and permits a fresh attempt', async () => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(83));
        const { worker, batches } = createRecordingCryptoWorker();
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        let physicalSignal: AbortSignal | undefined;
        let hold = true;
        encryption.configureNativeCryptoWorker({ worker: { ...worker,
            decryptDataKeyEnvelopeV1: async request => {
                physicalSignal = request.signal;
                if (hold) { entered.resolve(); await release.promise; }
                return worker.decryptDataKeyEnvelopeV1(request);
            },
        }, routing: { mode: 'require', minPayloadBytes: 0 } });
        const key = new Uint8Array(32).fill(84);
        const [envelope] = await sealDataKeys(encryption, [key]);
        const first = new AbortController(), second = new AbortController();
        const abandoned = encryption.decryptEncryptionKey(envelope!, { dataKeyPurpose: undefined, signal: first.signal });
        await entered.promise;
        const peer = encryption.decryptEncryptionKey(envelope!, { dataKeyPurpose: undefined, signal: second.signal });
        try {
            first.abort();
            await expect(abandoned).rejects.toBeInstanceOf(DataKeyOpeningCancelledError);
            expect(physicalSignal?.aborted).toBe(false);
            second.abort();
            await expect(peer).rejects.toBeInstanceOf(DataKeyOpeningCancelledError);
            expect(physicalSignal?.aborted).toBe(false);
            const scope = encryption.getCurrentNativeCryptoWorkerScope();
            encryption.configureNativeCryptoWorker({ scope: { ...scope, generation: scope.generation + 1 } });
            expect(physicalSignal?.aborted).toBe(true);
            hold = false;
            release.resolve();
            const fresh = await encryption.decryptEncryptionKey(envelope!, { dataKeyPurpose: undefined });
            expect(fresh?.every((byte, index) => byte === key[index])).toBe(true);
            // The retired bridge cannot supply the fresh scope's opening.
            expect(batches.flatMap(batch => batch.items)).toHaveLength(2);
        } finally {
            release.resolve(); first.abort(); second.abort();
            await Promise.allSettled([abandoned, peer]);
            encryption.retireAccountMaterial();
        }
    });

    it('reuses a physical opening after all callers detach within the current scope', async () => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(85));
        const { worker, batches } = createRecordingCryptoWorker();
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        encryption.configureNativeCryptoWorker({ worker: { ...worker,
            decryptDataKeyEnvelopeV1: async request => {
                const result = await worker.decryptDataKeyEnvelopeV1(request);
                entered.resolve();
                await release.promise;
                return result;
            },
        }, routing: { mode: 'require', minPayloadBytes: 0 } });
        const key = new Uint8Array(32).fill(86);
        const [envelope] = await sealDataKeys(encryption, [key]);
        const caller = new AbortController();
        const abandoned = encryption.decryptEncryptionKey(envelope!, { dataKeyPurpose: undefined, signal: caller.signal });
        try {
            await entered.promise;
            caller.abort();
            await expect(abandoned).rejects.toBeInstanceOf(DataKeyOpeningCancelledError);
            release.resolve();
            const retained = await encryption.decryptEncryptionKey(envelope!, { dataKeyPurpose: undefined });
            expect(retained).toEqual(key);
            retained!.fill(0);
            expect(await encryption.decryptEncryptionKey(envelope!, { dataKeyPurpose: undefined })).toEqual(key);
            expect(batches.flatMap(batch => batch.items)).toHaveLength(1);
        } finally {
            release.resolve(); caller.abort();
            await Promise.allSettled([abandoned]);
            encryption.retireAccountMaterial();
        }
    });

    it('shares overlapping envelope opens while preserving ordering and independent key bytes', async () => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(14));
        const { worker, batches } = createRecordingCryptoWorker();
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        encryption.configureNativeCryptoWorker({
            worker: { ...worker, decryptDataKeyEnvelopeV1: async request => {
                const result = await worker.decryptDataKeyEnvelopeV1(request);
                entered.resolve();
                await release.promise;
                return result;
            } },
            routing: { mode: 'auto', minBatchSize: 1, minPayloadBytes: 0 },
        });
        const keys = [new Uint8Array(32).fill(25), new Uint8Array(32).fill(26)];
        const [a, b] = await sealDataKeys(encryption, keys);
        const first = encryption.decryptEncryptionKeys([a!, b!, a!], { dataKeyPurpose: undefined });
        await entered.promise;
        const second = encryption.decryptEncryptionKeys([b!, a!], { dataKeyPurpose: undefined });
        release.resolve();
        const [firstKeys, secondKeys] = await Promise.all([first, second]);
        expect(firstKeys).toEqual([keys[0], keys[1], keys[0]]);
        expect(secondKeys).toEqual([keys[1], keys[0]]);
        expect(batches.flatMap(batch => batch.items.map(item => item.envelopeBase64))).toEqual([a, b]);
        firstKeys[0]!.fill(0);
        expect(firstKeys[2]).toEqual(keys[0]);
        expect(secondKeys[1]).toEqual(keys[0]);
    });

    it('does not retain failed opens or reuse a flight across Home generations', async () => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(15));
        const { worker, batches } = createRecordingCryptoWorker();
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        let refuse = true;
        encryption.configureNativeCryptoWorker({ worker: { ...worker,
            decryptDataKeyEnvelopeV1: async request => {
                const result = await worker.decryptDataKeyEnvelopeV1(request);
                entered.resolve();
                await release.promise;
                return result.status === 'ok' && refuse ? { ...result, items: result.items.map(() => null) } : result;
            },
        }, routing: { mode: 'auto', minPayloadBytes: 0 },
        scope: { accountId: 'account', serverId: 'home-a', generation: 0 } });
        const key = new Uint8Array(32).fill(27);
        const [envelope] = await sealDataKeys(encryption, [key]);
        const first = encryption.decryptEncryptionKey(envelope!, { dataKeyPurpose: undefined });
        await entered.promise;
        encryption.configureNativeCryptoWorker({ scope: { accountId: 'account', serverId: 'home-a', generation: 1 } });
        const next = encryption.decryptEncryptionKey(envelope!, { dataKeyPurpose: undefined });
        release.resolve();
        // The retired generation's opening is cancelled; the current one is a real refusal.
        await expect(first).rejects.toBeInstanceOf(DataKeyOpeningCancelledError);
        expect(await next).toBeNull();
        refuse = false;
        expect(await encryption.decryptEncryptionKey(envelope!, { dataKeyPurpose: undefined })).toEqual(key);
        expect(batches).toHaveLength(3);
    });

    it('shares currentness-qualified opens without admitting a retired caller', async () => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(16));
        const { worker, batches } = createRecordingCryptoWorker();
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        encryption.configureNativeCryptoWorker({ worker: { ...worker,
            decryptDataKeyEnvelopeV1: async request => {
                const result = await worker.decryptDataKeyEnvelopeV1(request);
                entered.resolve();
                await release.promise;
                return result;
            },
        }, routing: { mode: 'auto', minPayloadBytes: 0 } });
        const key = new Uint8Array(32).fill(28);
        const [envelope] = await sealDataKeys(encryption, [key]);
        const first = encryption.decryptEncryptionKey(envelope!, { dataKeyPurpose: undefined });
        await entered.promise;
        const qualified = encryption.decryptEncryptionKey(envelope!, { dataKeyPurpose: undefined, shouldContinue: () => true });
        let current = true;
        const retired = encryption.decryptEncryptionKey(envelope!, { dataKeyPurpose: undefined, shouldContinue: () => current });
        current = false;
        release.resolve();
        expect(await first).toEqual(key);
        expect(await qualified).toEqual(key);
        await expect(retired).rejects.toBeInstanceOf(DataKeyOpeningCancelledError);
        expect(batches.flatMap(batch => batch.items)).toHaveLength(1);
    });

    it('routes a batch through the worker on an instance nobody configured routing on', async () => {
        // This is exactly the state every scoped/concurrent-server Encryption is in:
        // constructed outside sync.ts#configureEncryptionRuntime and therefore never
        // handed a routing. Only the worker is injected here — the routing must come
        // from construction.
        const encryption = await Encryption.create(new Uint8Array(32).fill(11));
        const { worker, batches } = createRecordingCryptoWorker();
        encryption.configureNativeCryptoWorker({ worker });

        const dataKeys = [
            new Uint8Array(32).fill(21),
            new Uint8Array(32).fill(22),
            new Uint8Array(32).fill(23),
        ];
        const envelopes = await sealDataKeys(encryption, dataKeys);

        const decrypted = await encryption.decryptEncryptionKeys(envelopes, { dataKeyPurpose: undefined });

        expect(decrypted).toEqual(dataKeys);
        expect(batches).toHaveLength(1);
        expect(batches[0]!.items).toHaveLength(3);
    });

    it('opens a single data-key envelope through the available worker by default', async () => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(12));
        const { worker, batches } = createRecordingCryptoWorker();
        encryption.configureNativeCryptoWorker({ worker });

        const dataKey = new Uint8Array(32).fill(24);
        const envelopes = await sealDataKeys(encryption, [dataKey]);

        expect(await encryption.decryptEncryptionKeys(envelopes, { dataKeyPurpose: undefined })).toEqual([dataKey]);
        expect(batches).toHaveLength(1);
    });

    it('never merges two instances into one batch, so account A key material cannot reach account B', async () => {
        // The cross-account fence is structural: each Encryption owns its own worker
        // object, and the queue registry is keyed by that object. Two accounts running
        // concurrently must therefore produce two disjoint batches, each carrying only
        // its own recipient secret.
        const accountA = await Encryption.create(new Uint8Array(32).fill(41));
        const accountB = await Encryption.create(new Uint8Array(32).fill(42));
        const recorderA = createRecordingCryptoWorker();
        const recorderB = createRecordingCryptoWorker();
        accountA.configureNativeCryptoWorker({
            worker: recorderA.worker,
            scope: { accountId: 'account-a', serverId: 'server-a', generation: 0 },
        });
        accountB.configureNativeCryptoWorker({
            worker: recorderB.worker,
            scope: { accountId: 'account-b', serverId: 'server-b', generation: 0 },
        });

        const keysA = [new Uint8Array(32).fill(51), new Uint8Array(32).fill(52)];
        const keysB = [new Uint8Array(32).fill(61), new Uint8Array(32).fill(62)];
        const envelopesA = await sealDataKeys(accountA, keysA);
        const envelopesB = await sealDataKeys(accountB, keysB);

        const [decryptedA, decryptedB] = await Promise.all([
            accountA.decryptEncryptionKeys(envelopesA, { dataKeyPurpose: undefined }),
            accountB.decryptEncryptionKeys(envelopesB, { dataKeyPurpose: undefined }),
        ]);

        expect(decryptedA).toEqual(keysA);
        expect(decryptedB).toEqual(keysB);

        const secretA = encodeBase64(accountA.getContentPrivateKey(), 'base64');
        const secretB = encodeBase64(accountB.getContentPrivateKey(), 'base64');
        expect(secretA).not.toEqual(secretB);

        expect(recorderA.batches).toHaveLength(1);
        expect(recorderB.batches).toHaveLength(1);
        expect(recorderA.batches[0]!.accountId).toBe('account-a');
        expect(recorderB.batches[0]!.accountId).toBe('account-b');
        // No item of A's batch carries B's secret, and neither batch carries the other's
        // ciphertext: a merged queue would show up here as a 4-item batch or a mixed key.
        expect(recorderA.batches[0]!.material.recipientSecretKeyOrSeedBase64).toBe(secretA);
        expect(recorderB.batches[0]!.material.recipientSecretKeyOrSeedBase64).toBe(secretB);
        expect(recorderA.batches[0]!.items.map((item) => item.envelopeBase64)).toEqual(envelopesA);
        expect(recorderB.batches[0]!.items.map((item) => item.envelopeBase64)).toEqual(envelopesB);
    });

    it('lets an explicit routing configuration still win over the construction default', async () => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(13));
        const { worker, batches } = createRecordingCryptoWorker();
        encryption.configureNativeCryptoWorker({ worker, routing: { mode: 'off' } });

        const dataKeys = [new Uint8Array(32).fill(31), new Uint8Array(32).fill(32)];
        const envelopes = await sealDataKeys(encryption, dataKeys);

        expect(await encryption.decryptEncryptionKeys(envelopes, { dataKeyPurpose: undefined })).toEqual(dataKeys);
        expect(batches).toHaveLength(0);
    });
});
