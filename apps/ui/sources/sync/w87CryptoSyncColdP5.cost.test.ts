import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    sealSavedSecretResourceStoredContentV1,
} from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import type {
    SavedSecretCatalogEntryV1,
    SavedSecretResourceMaterialV1,
} from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { buildProjectAccountRowPhysicalKeyV1, type ProjectAccountRowV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { encodeBase64 } from '@/encryption/base64';
import { storage } from './domains/state/storage';
import { materializeSavedSecretResources } from './engine/settings/materializeSavedSecretResources';
import { mapAsyncCryptoBatchWithYield } from './encryption/cryptoBatchYield';
import { AES256Encryption, SecretBoxEncryption } from './encryption/encryptor';
import { SessionEncryption } from './encryption/sessionEncryption';
import { EncryptionCache } from './encryption/encryptionCache';
import { createSessionListRenderableProjectionPatchCoalescer } from './engine/sessions/sessionListRenderableProjectionPatchCoalescer';
import { createSessionApplyCoalescer, type SessionApplyCoalescerSession } from './engine/sessions/sessionApplyCoalescer';
import { createProjectAccountRowsSync, type ProjectAccountRowsTransport } from './engine/projects/projectAccountRowsSync';
import { applyTodoSocketUpdates } from './engine/todos/syncTodos';
import { Encryption } from './encryption/encryption';
import { syncPerformanceTelemetry } from './runtime/syncPerformanceTelemetry';
import { resetRunnerCreatorMachineContentKeyTrustProjectionForTests } from './domains/ephemeralRunner/runnerCreatorMachineContentKeyTrust';

const baseSecretEntry = (idx: number): SavedSecretCatalogEntryV1 => ({
    ref: `happier:shared-secret:v1:res-${idx}`,
    source: 'shared_resource',
    relationship: 'recipient',
    name: `Secret ${idx}`,
    kind: 'apiKey',
    encryptionMode: 'e2ee',
    owner: {
        kind: 'account',
        accountId: 'owner-a',
        name: 'Ada',
        firstName: 'Ada',
        lastName: null,
        username: null,
        avatarUrl: null,
    },
    accessSources: [{ kind: 'account' }],
    audience: null,
    ownerAccountId: 'owner-a',
    revision: 1,
    materialStatus: 'ready',
    capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false },
});

describe('W87 P5 UI E2EE, Sync Engine & Real-Time Socket cost contracts', () => {
    beforeEach(() => {
        resetRunnerCreatorMachineContentKeyTrustProjectionForTests();
    });
    afterEach(() => {
        vi.restoreAllMocks();
        resetRunnerCreatorMachineContentKeyTrustProjectionForTests();
    });

    it('Win 1: materializeSavedSecretResources coalesces N E2EE envelope openings into 1 microtask batch and zeroes keys on retirement', async () => {
        const count = 12;
        const keys = Array.from({ length: count }, (_, i) => new Uint8Array(32).fill(i + 1));
        const resources: SavedSecretResourceMaterialV1[] = keys.map((key, i) => ({
            resourceId: `res-${i}`,
            encryptionMode: 'e2ee',
            entry: baseSecretEntry(i),
            recipientEnvelope: { encryptedDataKey: `env-${i}`, recipientContentPublicKeyFingerprint: 'fp' },
            storedContent: sealSavedSecretResourceStoredContentV1({
                resourceId: `res-${i}`,
                mode: 'e2ee',
                resourceDataKey: key,
                content: { v: 1, name: `Secret ${i}`, kind: 'apiKey', value: `val-${i}` },
                randomBytes: (len) => new Uint8Array(len).fill((i % 250) + 1),
            }),
        }));

        let pending: Array<{ env: string; resolve: (k: Uint8Array | null) => void }> = [];
        let batchDispatches = 0;
        const decryptDataKeyEnvelope = (env: string) => new Promise<Uint8Array | null>((resolve) => {
            if (pending.length === 0) {
                queueMicrotask(() => {
                    batchDispatches += 1;
                    const batch = pending;
                    pending = [];
                    for (const item of batch) {
                        const idx = Number(item.env.slice(4));
                        item.resolve(keys[idx]!.slice());
                    }
                });
            }
            pending.push({ env, resolve });
        });

        const result = await materializeSavedSecretResources({ resources, decryptDataKeyEnvelope });
        expect(batchDispatches).toBe(1);
        expect(result.materializedSecrets.map((s) => s.name)).toEqual(
            Array.from({ length: count }, (_, i) => `Secret ${i}`),
        );

        let current = true;
        const leasedKeys: Uint8Array[] = [];
        const retiredResult = await materializeSavedSecretResources({
            resources,
            isCurrent: () => current,
            decryptDataKeyEnvelope: async (env) => {
                const idx = Number(env.slice(4));
                const k = keys[idx]!.slice();
                leasedKeys.push(k);
                await Promise.resolve();
                current = false;
                return k;
            },
        });
        expect(retiredResult.materializedSecrets).toEqual([]);
        expect(leasedKeys.length).toBeGreaterThan(0);
        expect(leasedKeys.every((k) => k.every((b) => b === 0))).toBe(true);
    });

    it('Win 2: mapAsyncCryptoBatchWithYield overlaps work within each cooperative chunk while preserving yield boundaries & order', async () => {
        const items = Array.from({ length: 16 }, (_, i) => i);
        let inFlight = 0;
        let peakInFlight = 0;
        let yields = 0;
        const out = await mapAsyncCryptoBatchWithYield(
            items,
            async (item) => {
                inFlight += 1;
                peakInFlight = Math.max(peakInFlight, inFlight);
                await new Promise((r) => setTimeout(r, 10));
                inFlight -= 1;
                return item * 3;
            },
            {
                chunkSize: 8,
                isCurrent: () => true,
                yieldBetweenChunks: async () => { yields += 1; },
            },
        );
        expect(out).toEqual(items.map((x) => x * 3));
        expect(yields).toBe(1);
        expect(peakInFlight).toBeGreaterThanOrEqual(8);
    });

    it('Win 3a: SessionEncryption.decryptMessages parses deliveryResolution once per message and decrypts bodies + acceptedDelivery in 1 batch wave', async () => {
        const key = new Uint8Array(32).fill(9);
        const enc = new AES256Encryption(key);
        const bodyCipher = encodeBase64((await enc.encrypt([{ role: 'user', content: { type: 'text', text: 'hi' } }]))[0]!, 'base64');
        const deliveryCipher = encodeBase64((await enc.encrypt([{ acceptedAt: 100, text: 'ok' }]))[0]!, 'base64');

        let decryptBatchCalls = 0;
        const spyEncryptor = {
            encrypt: enc.encrypt.bind(enc),
            decrypt: async (data: Uint8Array[], opts?: any) => {
                decryptBatchCalls += 1;
                return enc.decrypt(data, opts);
            },
        };
        const sessionEnc = new SessionEncryption('sess-1', spyEncryptor, new EncryptionCache(), key);

        let deliveryResolutionReads = 0;
        const messages = Array.from({ length: 8 }, (_, i) => {
            const msg: any = {
                id: `m-${i}`,
                seq: i + 1,
                localId: null,
                messageRole: 'user',
                content: { t: 'encrypted', c: bodyCipher },
                createdAt: 1000 + i,
            };
            Object.defineProperty(msg, 'deliveryResolution', {
                enumerable: true,
                get() {
                    deliveryResolutionReads += 1;
                    return {
                        v: 1,
                        kind: 'provider_accepted',
                        content: { t: 'encrypted', c: deliveryCipher },
                    };
                },
            });
            return msg;
        });

        const decrypted = await sessionEnc.decryptMessages(messages);
        expect(decrypted.every((m) => m?.content != null)).toBe(true);
        expect(decryptBatchCalls).toBe(1);
        expect(deliveryResolutionReads).toBe(messages.length);
    });

    it('Win 3b: AES256Encryption.decryptBase64 keeps small payloads concurrent even when one large payload is in the batch', async () => {
        const key = new Uint8Array(32).fill(5);
        let inFlight = 0;
        let peakInFlight = 0;
        const fakeEnc = new AES256Encryption(key, {
            batchConcurrencyLimit: 4,
            decryptString: async () => {
                inFlight += 1;
                peakInFlight = Math.max(peakInFlight, inFlight);
                await new Promise((r) => setTimeout(r, 10));
                inFlight -= 1;
                return JSON.stringify({ ok: true });
            },
        });

        const smallBundle = encodeBase64(new Uint8Array([0, ...new Uint8Array(40).fill(1)]), 'base64');
        const largeBundle = encodeBase64(new Uint8Array([0, ...new Uint8Array(300 * 1024).fill(2)]), 'base64');
        const batch = [largeBundle, ...Array.from({ length: 12 }, () => smallBundle)];

        const results = await fakeEnc.decryptBase64!(batch);
        expect(results).toHaveLength(batch.length);
        expect(results.every((r) => r?.ok === true)).toBe(true);
        expect(peakInFlight).toBeGreaterThanOrEqual(4);

        const sb = new SecretBoxEncryption(key);
        const failedIndices: number[] = [];
        const sbRes = await sb.decrypt([new Uint8Array([1, 2, 3]), new Uint8Array(64).fill(0xaa)], {
            onAuthenticationFailure: (idx) => failedIndices.push(idx),
        });
        expect(sbRes).toEqual([null, null]);
        expect(failedIndices).toEqual([0, 1]);
    });

    it('Win 4: socket projection coalescer does 0 Array.from scans per enqueue and sessionApplyCoalescer flushes 1 sessionId in O(1)', () => {
        const coalescer = createSessionListRenderableProjectionPatchCoalescer<number>({
            getConfig: () => ({ enabled: true, windowMs: 100, maxBatchSize: 1000 }),
            buildPatch: ({ payload }) => ({ updatedAt: payload }),
            applyPatches: () => {},
        });
        const arrayFromSpy = vi.spyOn(Array, 'from');
        try {
            for (let i = 0; i < 200; i += 1) {
                coalescer.enqueue({ serverId: 's1', sessionId: `sess-${i}` }, i, { deferLeadingPatch: true });
            }
            expect(arrayFromSpy).toHaveBeenCalledTimes(0);
        } finally {
            arrayFromSpy.mockRestore();
            coalescer.flushAll();
        }

        const applied: string[][] = [];
        const sessionCoalescer = createSessionApplyCoalescer({
            getConfig: () => ({ enabled: true, windowMs: 100, maxBatchSize: 1000 }),
            applyBatch: (batch) => applied.push(batch.map((s) => s.id)),
        });
        const makeSession = (id: string): SessionApplyCoalescerSession => ({
            id, seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
            metadata: null, metadataVersion: 0, agentState: null, agentStateVersion: 0,
            thinking: false, thinkingAt: 0, presence: 'online',
        });
        for (let i = 0; i < 300; i += 1) {
            sessionCoalescer.enqueue([makeSession(`s-${i}`)]);
        }
        const mapEntriesSpy = vi.spyOn(Map.prototype, Symbol.iterator);
        try {
            sessionCoalescer.flushSessionIds(['s-250']);
            expect(applied).toEqual([['s-250']]);
            expect(mapEntriesSpy).toHaveBeenCalledTimes(0);
        } finally {
            mapEntriesSpy.mockRestore();
            sessionCoalescer.flushAll();
        }
    });

    it('Win 5a: projectAccountRowsSync assertAcknowledgement checks N mutations in O(N) instead of O(N^2)', async () => {
        const cipher = createProjectAccountRowCipherV1({
            mode: 'plain',
            writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
            material: null,
            randomBytes: (len) => new Uint8Array(len).fill(1),
        });
        const rows = new Map<string, ProjectAccountRowV1>();
        let ackRowKeyReads = 0;
        const transport: ProjectAccountRowsTransport = {
            read: async () => ({ status: 'absent' }),
            list: async () => ({ status: 'listed', rows: [...rows.values()], coverage: 'complete' }),
            mutate: async (input) => {
                const updated = input.mutations.map((item) => {
                    const baseRow: ProjectAccountRowV1 = {
                        key: item.key,
                        revision: (rows.get(buildProjectAccountRowPhysicalKeyV1(item.key))?.revision ?? -1) + 1,
                        content: item.content,
                    };
                    rows.set(buildProjectAccountRowPhysicalKeyV1(item.key), baseRow);
                    const trackedRow = { ...baseRow };
                    Object.defineProperty(trackedRow, 'key', {
                        enumerable: true,
                        get() {
                            ackRowKeyReads += 1;
                            return item.key;
                        },
                    });
                    return trackedRow;
                });
                return { status: 'updated', rows: updated, cursor: 1 };
            },
        };
        const N = 25;
        for (let i = 0; i < N; i += 1) {
            const ref = {
                v: 2 as const,
                kind: 'managed' as const,
                id: `managed-ref-${i}`,
                serverId: 'home',
                managedId: 'managed-host-1',
                controller: { machineId: 'ctrl-m1', installationId: 'ctrl-inst-1' },
                rootPath: `/repo-${i}`,
                createdAtMs: 1,
                projectKey: `proj-${i}`,
            };
            const k = { kind: 'workspace-ref' as const, serverId: 'home', id: ref.id };
            rows.set(buildProjectAccountRowPhysicalKeyV1(k), { key: k, revision: 0, content: cipher.seal({ key: k, value: ref }) });
        }
        const graphKey = { kind: 'relationship-graph' as const };
        rows.set(buildProjectAccountRowPhysicalKeyV1(graphKey), {
            key: graphKey, revision: 0, content: cipher.seal({ key: graphKey, value: { relationships: [] } }),
        });

        const owner = createProjectAccountRowsSync({
            scope: { serverId: 'home', accountId: 'acc' },
            transport,
            cipher,
            isCurrent: () => true,
            apply: () => {},
        });
        await owner.refresh();
        ackRowKeyReads = 0;
        const res = await owner.forgetManagedAttachment({ serverId: 'home', managedId: 'managed-host-1' });
        expect(res).toEqual({ ok: true });
        // 26 mutations: O(N^2) does ~351+ key reads in assertAcknowledgement; O(N) does <= 120 total (ack + observe + project)
        expect(ackRowKeyReads).toBeLessThan(150);
    });

    it('Win 5b: applyTodoSocketUpdates overlaps E2EE KV row opening (single cipher derivation) and filters tombstones in a single pass', async () => {
        const count = 20;
        const initialTodos: Record<string, any> = {};
        const undoneOrder: string[] = [];
        for (let i = 0; i < count; i += 1) {
            initialTodos[`t-${i}`] = { id: `t-${i}`, title: `Task ${i}`, done: false, createdAt: 1, updatedAt: 1 };
            undoneOrder.push(`t-${i}`);
        }
        storage.getState().applyTodos({ todos: initialTodos, undoneOrder, doneOrder: [], versions: {} });

        const secretBytes = new Uint8Array(32).fill(7);
        const credentials = {
            token: `e30.${btoa(JSON.stringify({ sub: 'todo-acc-w87' }))}.sig`,
            secret: encodeBase64(secretBytes, 'base64url'),
        };
        const enc = await Encryption.create(secretBytes);
        const changes = await Promise.all(Array.from({ length: count }, async (_, i) => ({
            key: `todo.t-${i}`,
            value: i < 10
                ? null
                : await enc.encryptRaw({ id: `t-${i}`, title: `Updated ${i}`, done: false, createdAt: 1, updatedAt: 2 }),
            version: 2,
        })));

        const subtleDecryptOrig = globalThis.crypto.subtle.decrypt.bind(globalThis.crypto.subtle);
        let inFlight = 0;
        let peakInFlight = 0;
        const decryptSpy = vi.spyOn(globalThis.crypto.subtle, 'decrypt').mockImplementation((async (...args: any[]) => {
            inFlight += 1;
            peakInFlight = Math.max(peakInFlight, inFlight);
            await new Promise((r) => setTimeout(r, 12));
            try {
                return await (subtleDecryptOrig as any)(...args);
            } finally {
                inFlight -= 1;
            }
        }) as any);
        let orderArrayFilterCalls = 0;
        const origFilter = Array.prototype.filter;
        const filterSpy = vi.spyOn(Array.prototype, 'filter').mockImplementation(function (this: any[], ...args: any[]) {
            if (this.length > 0 && typeof this[0] === 'string' && this[0].startsWith('t-')) {
                orderArrayFilterCalls += 1;
            }
            return origFilter.apply(this, args as any);
        });

        try {
            const { computeAccountEncryptionMigrateKeyFingerprintV1 } = await import('@happier-dev/protocol/account/encryptionKeyFingerprintV1');
            const { deriveAccountMachineKeyFromRecoverySecret } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
            const tweetnacl = (await import('tweetnacl')).default;
            const fp = computeAccountEncryptionMigrateKeyFingerprintV1(
                tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secretBytes)).publicKey,
            );
            const request = async () => new Response(JSON.stringify({
                mode: 'e2ee', version: 1, updatedAt: 1, signingKeyFingerprint: 'signing-w87', contentKeyFingerprint: fp,
                recipientEnvelopeReadiness: { status: 'available' },
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });

            orderArrayFilterCalls = 0;
            await applyTodoSocketUpdates({
                changes,
                credentials,
                encryption: enc,
                request,
                invalidateTodosSync: () => {},
            });

            const next = storage.getState().todoState!;
            expect(next.undoneOrder).toEqual(Array.from({ length: 10 }, (_, i) => `t-${i + 10}`));
            expect(next.todos['t-0']).toBeUndefined();
            expect(next.todos['t-19']?.title).toBe('Updated 19');
            // 10 tombstones: O(T*M) calls filter >= 20 times; single-pass Set calls <= 2 times
            expect(orderArrayFilterCalls).toBeLessThanOrEqual(2);
            // 10 encrypted updates must decrypt concurrently rather than sequentially
            expect(peakInFlight).toBeGreaterThanOrEqual(4);
        } finally {
            decryptSpy.mockRestore();
            filterSpy.mockRestore();
        }
    });

});
