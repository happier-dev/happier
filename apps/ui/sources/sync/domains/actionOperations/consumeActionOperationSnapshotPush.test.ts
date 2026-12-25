import { describe, expect, it, vi } from 'vitest';

import { ActionOperationSnapshotV1Schema, type ActionOperationGetV1Response, type ActionOperationListV1Response, type ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { Encryption } from '@/sync/encryption/encryption';
import { getActionOperation, type ActionOperationRpc } from '@/sync/ops/actionOperations';

import { readSessionsWithHeldReview } from '@/sync/domains/session/listing/sessionOpenApprovalRows';
import { reconcileActionOperationsOnce } from './actionOperationRuntime';
import { actionOperationStore, createActionOperationStore } from './actionOperationStore';
import { actionOperationSelectors } from './actionOperationSelectors';
import { consumeActionOperationSnapshotPush } from './consumeActionOperationSnapshotPush';

const snapshot: ActionOperationSnapshotV1 = {
    version: 1,
    operationId: 'operation-1',
    revision: 2,
    actionId: 'session.spawn_new',
    state: 'running',
    scope: { accountId: 'account-1', machineId: 'machine-1' },
    title: 'Create session',
    requestId: 'request-1',
    createdAt: 1,
    startedAt: 2,
    progress: { kind: 'phase', phase: 'creating', label: 'Creating session' },
    cancellation: 'supported',
};

// External Machine RPC only; use the real qualified current-reader response parser.
const rpc = (async () => ({ kind: 'found', operation: snapshot })) as ActionOperationRpc;
const readSnapshot = (operationId: string) => getActionOperation({
    machineId: 'machine-1', serverId: 'home-1', accountId: 'account-1',
    requireCurrentDomainFacts: true, operationId, rpc,
});

describe("a guest's wake from another person's computer", () => {
    const setupReview = { kind: 'pendingApproval', code: 'project_setup_consent_required', reviewedEffectDigest: 'digest',
        reviewedEffect: { commands: ['pnpm install'] } } as const;
    const held: ActionOperationSnapshotV1 = { ...snapshot, revision: 4, setupReview,
        domainRef: { kind: 'projectCommand', purpose: 'setup', serverId: 'home-1', machineId: 'machine-1',
            workspaceRefId: 'workspace-1', cwd: '/project', destinationSessionId: 'session-1' } };
    const address = { serverId: 'home-1', operationId: snapshot.operationId };

    /** The computer is the boundary: what it answers now decides what the guest's App shows. */
    function guest(mode: 'plain' | 'e2ee') {
        actionOperationStore.reset();
        let answer: ActionOperationGetV1Response = { kind: 'found', operation: held };
        const reads: string[] = [];
        const rpc = (async () => answer) as ActionOperationRpc;
        return {
            reads,
            answers(next: ActionOperationGetV1Response) { answer = next; },
            wake: (accountId = 'account-1', operationId = snapshot.operationId) => consumeActionOperationSnapshotPush({
                update: { type: 'action-operation-updated', machineId: 'machine-1', content: { t: 'waiting_changed', accountId, operationId } },
                accountId: 'account-1', accountEncryptionMode: mode, sourceServerId: 'home-1',
                readSnapshot: id => { reads.push(id); return getActionOperation({ machineId: 'machine-1', serverId: 'home-1',
                    accountId: 'account-1', requireCurrentDomainFacts: true, operationId: id, rpc }); },
            }),
        };
    }
    const rows = () => readSessionsWithHeldReview().map(row => row.sessionId);
    const inbox = () => actionOperationSelectors.selectInbox(actionOperationStore.getSnapshot()).map(entry => entry.reason);

    it.each(['plain', 'e2ee'] as const)('marks the Session and fills the Inbox before he opens anything, until it is answered elsewhere (%s)', async mode => {
        const app = guest(mode);
        await app.wake();
        expect([rows(), inbox()]).toEqual([['session-1'], ['review_required']]);
        app.answers({ kind: 'found', operation: { ...held, revision: 5, setupReview: undefined } });
        await app.wake();
        expect([rows(), inbox()]).toEqual([[], []]);
        expect(app.reads).toEqual([snapshot.operationId, snapshot.operationId]);
    });

    it('takes the mark away when the operation ended with its Session, or is no longer there', async () => {
        for (const end of [{ kind: 'found', operation: { ...held, revision: 5, state: 'cancelled', settledAt: 9, setupReview: undefined } },
            { kind: 'not_found' }] as ActionOperationGetV1Response[]) {
            const app = guest('plain');
            await app.wake();
            expect(rows()).toEqual(['session-1']);
            app.answers(end);
            await app.wake();
            expect(rows()).toEqual([]);
            expect(inbox()).not.toContain('review_required');
        }
    });

    it('leaves no question to answer about a change of the computer it no longer has', async () => {
        const app = guest('plain');
        app.answers({ kind: 'found', operation: ActionOperationSnapshotV1Schema.parse({ ...snapshot, revision: 4, actionId: 'machines.agentIsolation.set',
            observation: { kind: 'review_required', code: 'agent_isolation_effect_changed', machineId: 'machine-1', enabled: true, current: {
                kind: 'ready', plan: { roots: [], ancestorAcls: [], sessionsToReplace: 0, requiresAdmin: false, planDigest: 'digest' },
                policy: { enabled: false }, metadataVersion: 1, status: { kind: 'disabled' } } } }) });
        await app.wake();
        expect(inbox()).toEqual(['review_required']);
        app.answers({ kind: 'not_found' });
        await app.wake();
        expect(inbox()).toEqual(['status_unavailable']);
    });

    it('shows a question whose wake was lost while his App was away, from the listing at the next connection', async () => {
        guest('plain');
        expect(rows()).toEqual([]);
        await reconcileActionOperationsOnce({ scope: { serverId: 'home-1', accountId: 'account-1', machineId: 'machine-1' },
            list: async () => ({ items: [held] }) as ActionOperationListV1Response });
        expect([rows(), inbox()]).toEqual([['session-1'], ['review_required']]);
        await reconcileActionOperationsOnce({ scope: { serverId: 'home-1', accountId: 'account-1', machineId: 'machine-1' },
            list: async () => ({ items: [] }) as unknown as ActionOperationListV1Response });
        expect(rows()).toEqual([]);
    });

    it("reads nothing for another person's wake and shows nothing the computer does not give him", async () => {
        const app = guest('plain');
        await app.wake('account-2');
        expect(app.reads).toEqual([]);
        app.answers({ kind: 'found', operation: { ...held, scope: { ...held.scope, accountId: 'account-2' } } });
        await app.wake().catch(() => undefined);
        app.answers({ kind: 'not_found' });
        await app.wake();
        expect(actionOperationSelectors.selectById(actionOperationStore.getSnapshot(), address)).toBeNull();
    });
});

describe('consumeActionOperationSnapshotPush', () => {
    it('authenticates current and predecessor Account snapshots after rotation', async () => {
        const contentRoot = new Uint8Array(32).fill(17);
        const predecessorRoot = new Uint8Array(32).fill(7);
        const legacyContentKey = new Uint8Array(32).fill(9);
        const encryption = Encryption.createForRotatedAccount({
            readContentRoot: async () => contentRoot.slice(),
            contentKeyFingerprint: 'rotated-recipient',
            readHistory: { readContent: async () => ({ legacyContentKey: legacyContentKey.slice(),
                predecessorContentRoots: [predecessorRoot.slice()] }) },
        });
        try {
            const store = createActionOperationStore();
            const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 12 });
            for (const [revision, root] of [[2, predecessorRoot], [3, contentRoot]] as const) {
                const operation = { ...snapshot, revision };
                const ciphertext = sealAccountScopedBlobCiphertext({ kind: 'action_operation_snapshot',
                    material: { type: 'contentRoot', contentRoot: root }, payload: operation,
                    randomBytes: length => new Uint8Array(length), writePolicy });
                await consumeActionOperationSnapshotPush({
                    update: { type: 'action-operation-updated', machineId: 'machine-1', content: { t: 'encrypted', c: ciphertext } },
                    accountEncryptionMode: 'e2ee', accountId: 'account-1', sourceServerId: 'home-1',
                    openSnapshot: value => encryption.openActionOperationSnapshotRaw(value), store,
                    readSnapshot: async () => ({ kind: 'found', operation }),
                });
                expect(actionOperationSelectors.selectById(store.getSnapshot(), { serverId: 'home-1', operationId: snapshot.operationId })?.snapshot)
                    .toEqual(operation);
            }
        } finally { encryption.retireAccountMaterial(); }
    });

    it.each(['succeeded', 'failed'] as const)('updates an acknowledged uncertain Setup to %s without returning it to Inbox', async state => {
        const store = createActionOperationStore();
        const address = { serverId: 'home-1', operationId: snapshot.operationId };
        const error = { errorCode: 'action_outcome_unknown', error: 'Outcome unknown' };
        const unknown = ActionOperationSnapshotV1Schema.parse({ ...snapshot, actionId: 'machines.setup.apply',
            revision: 3, state: 'failed', settledAt: 3, error, result: { operationId: snapshot.operationId, runId: 'setup-run' } });
        const advanced = ActionOperationSnapshotV1Schema.parse({ ...unknown, revision: 4, state,
            error: state === 'failed' ? { errorCode: 'platform_unsupported', error: 'Platform unsupported' } : undefined });
        store.mergeSnapshots({ serverId: address.serverId, snapshots: [unknown], snapshotComplete: true });
        expect(store.markTerminalSeen(address)).toBe(true);
        const readSnapshot = vi.fn(async () => ({ kind: 'found' as const, operation: advanced }));
        const push = async (operation: ActionOperationSnapshotV1) => await consumeActionOperationSnapshotPush({
            update: { type: 'action-operation-updated', machineId: operation.scope.machineId, content: { t: 'plain', v: operation } },
            accountEncryptionMode: 'plain', accountId: 'account-1', sourceServerId: address.serverId, store, readSnapshot,
        });

        await push({ ...advanced, scope: { ...advanced.scope, machineId: 'another-machine' } });
        expect(readSnapshot).not.toHaveBeenCalled();
        expect(actionOperationSelectors.selectById(store.getSnapshot(), address)?.snapshot).toEqual(unknown);
        await push(advanced);
        await push(advanced);
        expect(readSnapshot).toHaveBeenCalledTimes(1);
        expect(actionOperationSelectors.selectById(store.getSnapshot(), address)?.snapshot).toMatchObject({
            state, revision: 4, result: unknown.result, ...(advanced.error ? { error: advanced.error } : {}),
        });
        expect(actionOperationSelectors.selectInbox(store.getSnapshot())).toEqual([]);
    });
    it.each(['running', 'succeeded'] as const)('retains historical state and scopes a definitive missing read to its live operation (%s)', async state => {
        const store = createActionOperationStore();
        const other = { ...snapshot, operationId: 'other-operation' };
        const reported = state === 'running' ? snapshot : { ...snapshot, state, settledAt: 3 };
        store.mergeSnapshots({ serverId: 'home-1', snapshots: [reported, other] });
        const missing = (async () => ({ kind: 'not_found' })) as ActionOperationRpc;
        await consumeActionOperationSnapshotPush({
            update: { type: 'action-operation-updated', machineId: 'machine-1', content: { t: 'plain', v: reported } },
            accountEncryptionMode: 'plain', accountId: 'account-1', sourceServerId: 'home-1', store,
            readSnapshot: operationId => getActionOperation({ machineId: 'machine-1', serverId: 'home-1',
                accountId: 'account-1', requireCurrentDomainFacts: true, operationId, rpc: missing }),
        });
        expect(actionOperationSelectors.selectById(store.getSnapshot(), { serverId: 'home-1', operationId: snapshot.operationId }))
            .toMatchObject({ snapshot: reported, isUnavailableProjection: state === 'running' });
        expect(actionOperationSelectors.selectById(store.getSnapshot(), { serverId: 'home-1', operationId: other.operationId }))
            .toMatchObject({ snapshot: other, observation: 'available', isUnavailableProjection: false });
    });
    it.each(['plain', 'e2ee'] as const)('retains the admitted pre-dispatch reboot basis when the target disappears (%s)', async mode => {
        const store = createActionOperationStore();
        const reboot = ActionOperationSnapshotV1Schema.parse({ ...snapshot, actionId: 'machines.reboot',
            domainRef: { kind: 'machineReboot', serverId: 'home-1', machineId: 'machine-1', installationId: 'installation',
                task: { id: 'task', taskKind: 'machine.reboot.v1' }, basis: { bootedAt: 1000,
                    expectedRunningServiceIds: ['worker'], expectedRunningServicesKnown: true, dispatchStarted: true } } });
        // Only the Machine network transport disappears; parsing, admission scope,
        // revision checks and the actual surviving client store remain real.
        const unavailable = vi.fn(async () => { throw new Error('Target disconnected'); }) as unknown as ActionOperationRpc;
        await consumeActionOperationSnapshotPush({
            update: { type: 'action-operation-updated', machineId: 'machine-1', content: mode === 'plain'
                ? { t: 'plain', v: reboot } : { t: 'encrypted', c: 'sealed' } },
            accountEncryptionMode: mode, accountId: 'account-1', sourceServerId: 'home-1',
            openSnapshot: () => reboot, store,
            readSnapshot: operationId => getActionOperation({ machineId: 'machine-1', serverId: 'home-1',
                accountId: 'account-1', requireCurrentDomainFacts: true, operationId, rpc: unavailable }),
        });
        expect(unavailable).not.toHaveBeenCalled();
        expect([...store.getSnapshot().operationsByKey.values()]).toEqual([{ serverId: 'home-1', snapshot: reboot, snapshotComplete: true }]);
        expect([...store.getSnapshot().machineObservationByKey.values()]).toEqual(['available']);
    });
    it('does not let abandoned read cleanup discard a replacement observer\'s pending revision', async () => {
        const store = createActionOperationStore();
        let oldCurrent = true;
        let reads = 0;
        const pending: Array<(response: Awaited<ReturnType<typeof readSnapshot>>) => void> = [];
        // Genuine Machine transport only; retain the qualified response parser.
        const rpc = (async () => { reads++; return await new Promise<Awaited<ReturnType<typeof readSnapshot>>>(resolve => pending.push(resolve)); }) as ActionOperationRpc;
        const consume = (shouldContinue: () => boolean) => consumeActionOperationSnapshotPush({
            update: { type: 'action-operation-updated', machineId: 'machine-1', content: { t: 'plain', v: snapshot } },
            accountEncryptionMode: 'plain', accountId: 'account-1', sourceServerId: 'home-1', store, shouldContinue,
            readSnapshot: operationId => getActionOperation({ machineId: 'machine-1', serverId: 'home-1',
                accountId: 'account-1', requireCurrentDomainFacts: true, operationId, rpc }),
        });
        const abandoned = consume(() => oldCurrent);
        oldCurrent = false;
        const replacement = consume(() => true);
        pending[1]!({ kind: 'not_found' });
        await replacement;
        const current = consume(() => true);
        pending[0]!({ kind: 'found', operation: snapshot });
        await abandoned;
        const joined = consume(() => true);
        const beforeReplies = reads;
        pending[2]!({ kind: 'found', operation: snapshot });
        pending[3]?.({ kind: 'found', operation: snapshot });
        await Promise.all([current, joined]);
        expect(beforeReplies).toBe(3);
        expect([...store.getSnapshot().operationsByKey.values()]).toEqual([{ serverId: 'home-1', snapshot, snapshotComplete: true }]);
    });
    it('coalesces concurrent notifications per operation address while queueing a fresh read for a newer revision', async () => {
        const store = createActionOperationStore();
        const pending: Array<(response: Awaited<ReturnType<typeof readSnapshot>>) => void> = [];
        const read = vi.fn(() => new Promise<Awaited<ReturnType<typeof readSnapshot>>>(resolve => pending.push(resolve)));
        const consume = (pushed: ActionOperationSnapshotV1) => consumeActionOperationSnapshotPush({
            update: { type: 'action-operation-updated', machineId: 'machine-1', content: { t: 'plain', v: pushed } },
            accountEncryptionMode: 'plain', accountId: 'account-1', sourceServerId: 'home-1', store, readSnapshot: read,
        });
        const requests = Array.from({ length: 20 }, () => consume(snapshot));
        expect(read).toHaveBeenCalledTimes(1);
        const newer: ActionOperationSnapshotV1 = { ...snapshot, revision: 3, state: 'succeeded', settledAt: 4, result: { sessionId: 'created' } };
        requests.push(consume(newer));
        expect(read).toHaveBeenCalledTimes(1);
        pending[0]!({ kind: 'found', operation: snapshot });
        await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
        pending[1]!({ kind: 'found', operation: newer });
        await Promise.all(requests);
        expect([...store.getSnapshot().operationsByKey.values()]).toEqual([{ serverId: 'home-1', snapshot: newer, snapshotComplete: true }]);
    });
    it('does not re-admit unchanged pushed revisions and admits one changed revision exactly once', async () => {
        const store = createActionOperationStore();
        store.mergeSnapshots({ serverId: 'home-1', snapshots: [snapshot], snapshotComplete: true });
        let current = snapshot;
        let reads = 0;
        // The external generic RPC transport returns this owner's parsed response.
        const rpc = (async () => { reads++; return { kind: 'found', operation: current }; }) as ActionOperationRpc;
        const onSnapshot = vi.fn();
        const consume = (pushed: ActionOperationSnapshotV1) => consumeActionOperationSnapshotPush({
            update: { type: 'action-operation-updated', machineId: 'machine-1', content: { t: 'plain', v: pushed } },
            accountEncryptionMode: 'plain', accountId: 'account-1', sourceServerId: 'home-1', store, onSnapshot,
            readSnapshot: operationId => getActionOperation({ machineId: 'machine-1', serverId: 'home-1',
                accountId: 'account-1', requireCurrentDomainFacts: true, operationId, rpc }),
        });
        for (let i = 0; i < 100; i++) await consume({ ...snapshot });
        expect(reads).toBe(0);
        current = { ...snapshot, revision: 3, state: 'succeeded', settledAt: 4, result: { sessionId: 'created' } };
        await consume(current);
        expect(reads).toBe(1);
        expect([...store.getSnapshot().operationsByKey.values()]).toEqual([{ serverId: 'home-1', snapshot: current, snapshotComplete: true }]);
        expect(onSnapshot).toHaveBeenCalledWith({ serverId: 'home-1', snapshot: current, snapshotComplete: true });
    });
    it('does not present an older recovery result after a newer owner observation has arrived', async () => {
        const store = createActionOperationStore();
        const newer: ActionOperationSnapshotV1 = { ...snapshot, revision: 3, state: 'succeeded', settledAt: 4,
            result: { sessionId: 'created-session' } };
        let finish: ((response: Awaited<ReturnType<typeof readSnapshot>>) => void) | undefined;
        let started: (() => void) | undefined;
        const reading = new Promise<void>(resolve => { started = resolve; });
        const onSnapshot = vi.fn();
        const consuming = consumeActionOperationSnapshotPush({
            update: { type: 'action-operation-updated', machineId: 'machine-1', content: { t: 'plain', v: snapshot } },
            accountEncryptionMode: 'plain', accountId: 'account-1', sourceServerId: 'home-1', store, onSnapshot,
            readSnapshot: () => { started?.(); return new Promise(resolve => { finish = resolve; }); },
        });
        await reading;
        store.mergeSnapshots({ serverId: 'home-1', snapshots: [newer] });
        finish?.({ kind: 'found', operation: snapshot });
        await consuming;
        expect([...store.getSnapshot().operationsByKey.values()]).toStrictEqual([{ serverId: 'home-1', snapshot: newer }]);
        expect(onSnapshot).not.toHaveBeenCalled();
    });
    it('opens, validates, scope-fences, and merges one pushed revision', async () => {
        const store = createActionOperationStore();
        const onSnapshot = vi.fn();

        await consumeActionOperationSnapshotPush({
            update: {
                type: 'action-operation-updated',
                machineId: 'machine-1',
                content: { t: 'encrypted', c: 'sealed' },
            },
            accountEncryptionMode: 'e2ee',
            accountId: 'account-1',
            sourceServerId: 'home-1',
            openSnapshot: vi.fn(() => snapshot),
            readSnapshot,
            store,
            onSnapshot,
        });

        expect([...store.getSnapshot().operationsByKey.values()]).toStrictEqual([{ serverId: 'home-1', snapshot, snapshotComplete: true }]);
        expect([...store.getSnapshot().machineObservationByKey.values()]).toEqual(['available']);
        expect(onSnapshot).toHaveBeenCalledWith({ serverId: 'home-1', snapshot, snapshotComplete: true });
    });

    it.each([
        ['invalid payload', { nope: true }],
        ['wrong Account', { ...snapshot, scope: { ...snapshot.scope, accountId: 'account-2' } }],
        ['wrong machine', { ...snapshot, scope: { ...snapshot.scope, machineId: 'machine-2' } }],
    ])('drops %s without changing shared state', async (_name, opened) => {
        const store = createActionOperationStore();
        const onSnapshot = vi.fn();

        await consumeActionOperationSnapshotPush({
            update: {
                type: 'action-operation-updated',
                machineId: 'machine-1',
                content: { t: 'encrypted', c: 'sealed' },
            },
            accountEncryptionMode: 'e2ee',
            accountId: 'account-1',
            sourceServerId: 'home-1',
            openSnapshot: () => opened,
            readSnapshot,
            store,
            onSnapshot,
        });

        expect(store.getSnapshot().operationsByKey.size).toBe(0);
        expect(onSnapshot).not.toHaveBeenCalled();
    });

    it('drops a pushed snapshot when its transport Home is missing or blank', async () => {
        const store = createActionOperationStore();

        await consumeActionOperationSnapshotPush({
            update: { type: 'action-operation-updated', machineId: 'machine-1', content: { t: 'encrypted', c: 'sealed' } },
            accountEncryptionMode: 'e2ee',
            accountId: 'account-1',
            sourceServerId: '   ',
            openSnapshot: () => snapshot,
            readSnapshot,
            store,
        });

        expect(store.getSnapshot().operationsByKey.size).toBe(0);
    });
});
