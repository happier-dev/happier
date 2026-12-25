// Load the Account fixture before modules that depend on its platform boundaries.
import { ACCOUNT_ID, ACCOUNT_TOKEN, type SyncAccountChangeWakeSchedulingHarness, accountChangeWake, changesResponse, jsonResponse, restoreTestAccount } from './accountChangeCatchUpTestFixture';
import { describe, expect, it, vi } from 'vitest';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';

describe('sync AccountChange catch-up projection · Machine access and pending holds', () => {
    it('refreshes shared Machine access in the open store after an AccountChange wake', async () => {
        let role: 'use' | 'manage' = 'use';
        const machine = createPlainMachineRowFixture({ id: 'shared-machine', accountId: 'custodian' });
        const currentMachine = () => ({ ...machine, access: { ...machine.access!, role } });
        await restoreTestAccount({ runtimeRequest: (path, init) => {
            if (path === '/v1/machines') return jsonResponse([currentMachine()]);
            if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(
                init?.body, id => id === machine.id ? currentMachine() : null,
            );
            return undefined;
        } });
        const { sync } = await import('./syncEngine');
        const runtime = sync as unknown as SyncAccountChangeWakeSchedulingHarness;
        const { storage } = await import('./domains/state/storage');
        const refresh = sync as unknown as { refreshMachines(): Promise<void> };
        await refresh.refreshMachines();
        expect(storage.getState().machines['shared-machine']?.access?.role).toBe('use');
        role = 'manage';
        changesResponse.mockResolvedValueOnce({ changes: [{ kind: 'machineRecipientAccess', entityId: machine.id, cursor: 1, changedAt: 1 }], nextCursor: 1 });
        await runtime.handleUpdate(accountChangeWake('grant-changed'));
        await vi.waitFor(() => expect(storage.getState().machines['shared-machine']?.access?.role).toBe('manage'));
    });

    it('prepares only the Machine named by a remote recipient-access change and ignores a generic Machine content change', async () => {
        const { Encryption } = await import('./encryption/encryption');
        const { encodeBase64, decodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
        const { computeMachineOwnerEnvelopeFingerprintV1 } = await import('@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1');
        const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const { updateMachineOwnerShareStatementV1 } = await import('@happier-dev/protocol/machines/machineOwnerShareStatementV1');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const homeId = 'srv_00000000-0000-4000-8000-000000000073';
        const installationId = 'installation';
        const secret = new Uint8Array(32).fill(73);
        const author = await Encryption.create(secret);
        author.configureNativeCryptoWorker({ routing: { mode: 'off' } });
        const ids = ['remote-recipient-a', 'remote-recipient-b'];
        const keys = new Map(ids.map((id, index) => [id, new Uint8Array(32).fill(index + 81)]));
        await author.initializeMachines(keys);
        // Only the person whose computer it is prepares the keys of the people they let in.
        const access = { custodian: { accountId: ACCOUNT_ID, displayName: 'Custodian' }, role: 'manage' as const,
            resourceMode: 'e2ee' as const, accessState: 'ready' as const };
        // The computer's own record says whom its owner shared it with. Keys are only prepared under that record.
        const shareWithTeam = async (machineId: string, metadata: object) => {
            let shared: Record<string, unknown> = { ...metadata };
            expect(await updateMachineOwnerShareStatementV1({ contentRoot: deriveAccountContentRootV2(secret),
                randomBytes: length => crypto.getRandomValues(new Uint8Array(length)),
                identity: { homeId, accountId: ACCOUNT_ID, machineId, installationId },
                change: { principal: { kind: 'team', teamId: 'team' }, role: 'use' }, port: {
                    read: async () => ({ status: 'ready', metadata: shared, metadataVersion: 0 }),
                    compareAndSwap: async write => { shared = write.metadata; return { status: 'applied', metadata: shared, metadataVersion: 1 }; },
                } })).toBe('applied');
            return { ...metadata, ownerShareStatement: shared.ownerShareStatement };
        };
        const rows = await Promise.all(ids.map(async id => {
            const machine = createMachineFixture({ id, access, storageMode: 'e2ee' });
            const envelope = encodeBase64(await author.encryptEncryptionKey(keys.get(id)!, { suite: 'legacy', purpose: 'machine' }));
            return { id: machine.id, installationId, seq: machine.seq, createdAt: machine.createdAt, updatedAt: machine.updatedAt,
                active: machine.active, activeAt: machine.activeAt, metadataVersion: machine.metadataVersion,
                access, storageMode: 'e2ee' as const, kind: 'persistent' as const, revokedAt: null, replacedByMachineId: null,
                managedMachineRef: null,
                metadata: await author.getMachineEncryption(id)!.encryptMetadata({ ...machine.metadata!, ...await shareWithTeam(id, machine.metadata!) }),
                daemonState: null, daemonStateVersion: 1,
                keyBasis: { dataEncryptionKey: envelope, metadataVersion: 1, daemonStateVersion: 1 },
                dataEncryptionKey: envelope };
        }));
        const rowsById = new Map(rows.map(row => [row.id, row]));
        const envelopeReads: string[] = [];
        await restoreTestAccount({ credentials: { token: ACCOUNT_TOKEN, secret: encodeBase64(secret, 'base64url') },
            accountMode: 'e2ee', serverIdentityId: homeId, runtimeRequest: (path, init) => {
                if (path === '/v1/machines') return jsonResponse(rows);
                if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(
                    init?.body, id => rowsById.get(id) ?? null,
                );
                if (!path.endsWith('/data-key-envelopes')) return undefined;
                const machineId = path.split('/')[3]!;
                const machine = rowsById.get(machineId);
                if (!machine?.dataEncryptionKey) return jsonResponse({ kind: 'refused', code: 'machine_unavailable' });
                envelopeReads.push(machineId);
                return jsonResponse({ machineId, installationId, custodianAccountId: ACCOUNT_ID, encryptionMode: 'e2ee',
                    machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(machine.keyBasis!.dataEncryptionKey!)),
                    callerDataEncryptionKey: machine.dataEncryptionKey, nextCursor: null,
                    content: { metadata: machine.metadata, metadataVersion: machine.metadataVersion,
                        daemonState: machine.daemonState, daemonStateVersion: machine.daemonStateVersion }, recipients: [] });
            } });
        const { sync } = await import('./syncEngine');
        const runtime = sync as unknown as SyncAccountChangeWakeSchedulingHarness;
        const refresh = sync as unknown as { refreshMachines(): Promise<void> };
        await refresh.refreshMachines();
        // The empty action-required page completes automatic recipient preparation.
        await vi.waitFor(() => expect(envelopeReads.slice().sort()).toEqual(ids));
        envelopeReads.length = 0;

        changesResponse.mockResolvedValueOnce({ changes: [{ kind: 'machine', entityId: ids[1]!, cursor: 1, changedAt: 1 }], nextCursor: 1 });
        await runtime.handleUpdate(accountChangeWake('daemon-content-changed'));
        await runtime.resumeInFlight;
        expect(envelopeReads).toEqual([]);

        changesResponse.mockResolvedValueOnce({ changes: [{ kind: 'machineRecipientAccess', entityId: ids[0]!, cursor: 2, changedAt: 2 }], nextCursor: 2 });
        await runtime.handleUpdate(accountChangeWake('remote-grant-changed'));
        await vi.waitFor(() => expect(envelopeReads).toEqual([ids[0]]));
    });

    it('publishes a failed activation authorization into the open Session store without changing the queue version', async () => {
        await restoreTestAccount();
        const { sync } = await import('./syncEngine');
        const runtime = sync as unknown as SyncAccountChangeWakeSchedulingHarness;
        const { storage } = await import('./domains/state/storage');
        const scope = runtime.getChangesCursorScope();
        if (!scope || typeof scope === 'string' || !scope.serverScope) throw new Error('Expected the active Account cursor scope');
        const serverId = scope.serverScope;
        const waiting = { requestId: 'pending-one', requestedAt: 1, status: 'waiting' as const };
        storage.getState().applySessions([createSessionFixture({ id: 'activation-session', serverId,
            pendingCount: 1, pendingVersion: 4, pendingActivationAuthorization: waiting })]);
        await runtime.handleUpdate({ id: 'activation-failed', seq: 1, createdAt: 2, body: {
            t: 'pending-changed', sid: 'activation-session', sessionId: 'activation-session',
            pendingCount: 1, pendingVersion: 4,
            pendingActivationAuthorization: { ...waiting, status: 'failed', failureCode: 'runtime_start_failed' },
        } });
        expect(storage.getState().sessions['activation-session']?.pendingActivationAuthorization).toMatchObject({
            status: 'failed', failureCode: 'runtime_start_failed',
        });
    });

    it('refreshes the demanded pending hold on Machine access changes without a queue-version change', async () => {
        let hold = 'managed_power_required';
        const sessionId = 'grant-held-session';
        await restoreTestAccount({ runtimeRequest: path => path === `/v2/sessions/${sessionId}/pending`
            ? jsonResponse({ pending: [{ localId: 'held-input', messageRole: 'user', requestedAction: { v: 1, kind: 'enqueue' },
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'retained input' } } },
                status: 'queued', deliveryStatus: { status: 'queued' }, position: 0, createdAt: 1, updatedAt: 1,
                activationHoldReason: hold }], pendingVersion: 4 }) : undefined });
        const { sync } = await import('./syncEngine');
        const runtime = sync as unknown as SyncAccountChangeWakeSchedulingHarness;
        const { storage } = await import('./domains/state/storage');
        const scope = runtime.getChangesCursorScope();
        if (!scope || typeof scope === 'string' || !scope.serverScope) throw new Error('Expected the active Account cursor scope');
        const serverId = scope.serverScope;
        storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId, pendingCount: 1, pendingVersion: 4 })]);
        const { registerSessionRealtimeTranscriptConsumer } = await import('@/sync/runtime/sessionRealtimeTranscriptConsumers');
        const release = registerSessionRealtimeTranscriptConsumer(sessionId, serverId);
        const { resolveSessionLiveConsumption } = await import('@/sync/runtime/sessionLiveConsumption');
        const { subscribeHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const wakes: unknown[] = [];
        const unsubscribe = subscribeHomeAccountChange(event => wakes.push(event));
        try {
            await sync.fetchPendingMessages(sessionId);
            expect(storage.getState().sessionPending[sessionId]?.messages[0]?.pendingActivationHoldReason).toBe('managed_power_required');
            expect(resolveSessionLiveConsumption(sessionId, serverId).isFullContentConsumer).toBe(true);
            hold = 'resume_not_requested';
            changesResponse.mockResolvedValueOnce({ changes: [{ kind: 'machine', entityId: 'controller', cursor: 1, changedAt: 1 }], nextCursor: 1 });
            await runtime.handleUpdate(accountChangeWake('grant-pending-changed'));
            await vi.waitFor(() => expect(wakes).toContainEqual(expect.objectContaining({ serverId, changeKinds: ['machine'] })));
            expect(storage.getState().sessions[sessionId]).toMatchObject({ serverId, pendingCount: 1, pendingVersion: 4 });
            expect(resolveSessionLiveConsumption(sessionId, serverId).isFullContentConsumer).toBe(true);
            await vi.waitFor(() => expect(storage.getState().sessionPending[sessionId]?.messages[0]?.pendingActivationHoldReason).toBe('resume_not_requested'));
            expect(storage.getState().sessions[sessionId]?.pendingVersion).toBe(4);
        } finally { unsubscribe(); release(); }
    });
});
