import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof, verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { describe, expect, it } from 'vitest';
import type { RpcHandler, RpcHandlerContext } from '../rpc/types';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createManagedActivityInventory, type LiveWorkItemV1 } from '@/daemon/lifecycle/managedActivity';
import { registerManagedActivityRpcHandlers } from './rpcHandlers.managedActivity';
import { MANAGED_ACTIVITY_READ_RPC_METHOD, MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, ManagedActivityBridgeResultV1Schema } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import type { ManagedActivityRpcOwner } from './rpcHandlers.managedActivity';
import { ManagedCommittedIdleEvidenceV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from './machineRpcAuthorization';
import { createActionOperationStore } from '@/daemon/actionOperations/actionOperationStore';

const target = { homeId: 'home', managedId: 'managed', expectedRevision: 3,
    controller: { machineId: 'controller', installationId: 'controller-installation' } };
function setup(commitIdleEvidence?: ManagedActivityRpcOwner['commitIdleEvidence']) {
    let items: readonly LiveWorkItemV1[] = [];
    let targetCurrent = true;
    let accessCurrent = true;
    let admissionReads = 0;
    let duringRead: (() => void) | undefined;
    let changed: (() => void) | undefined;
    const drain = createDaemonAdmissionDrain();
    const inventory = createManagedActivityInventory({ producers: [{
        read: () => { duringRead?.(); return { items, coverage: 'complete' }; },
        subscribe: listener => { changed = listener; return () => {}; },
    }], now: () => 100 });
    const handlers = new Map<string, RpcHandler<unknown, unknown>>();
    registerManagedActivityRpcHandlers({ rpcHandlerManager: {
        registerHandler<TRequest, TResponse>(method: string, handler: RpcHandler<TRequest, TResponse>) {
            // Raw RPC delivery; the real handler owns request-schema validation.
            handlers.set(method, (raw, context) => handler(raw as TRequest, context));
        },
    }, activity: inventory, admissionDrain: drain, ...(commitIdleEvidence ? { commitIdleEvidence } : {}) });
    const context: RpcHandlerContext = { signal: new AbortController().signal,
        machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'guest',
            installationId: 'guest-installation', role: 'manage', encryptionMode: 'plain' },
        // The actual Home target admission is the network boundary. Resume
        // releases only its captured drain, even after the target policy changes.
        verifyMachineAdmissionCurrent: async () => { admissionReads++; return accessCurrent && targetCurrent; } };
    return { drain, inventory, context,
        reads: () => admissionReads,
        call: (method: string, input: unknown, ctx: RpcHandlerContext | undefined = context) => {
            const resuming = method === MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD
                && input !== null && typeof input === 'object' && 'action' in input && input.action === 'resume';
            const ingress = resuming && ctx === context ? { ...context,
                verifyMachineAdmissionCurrent: async () => { admissionReads++; return accessCurrent; } } : ctx;
            return handlers.get(method)!(input, ingress);
        },
        setItems: (next: typeof items) => { items = next; },
        startWork: (next: typeof items) => { items = next; changed?.(); },
        setAccess: (next: boolean) => { accessCurrent = next; },
        setTarget: (next: boolean) => { targetCurrent = next; },
        duringRead: (callback: () => void) => { duringRead = callback; },
    };
}

describe('managed guest activity bridge', () => {
    it('releases controller-free read probes, busy confirmations and only the exact retained drain through authenticated RPC', async () => {
        const operations = createActionOperationStore();
        const inventoryStarted = Promise.withResolvers<'inventory requested'>();
        const releaseInventory = Promise.withResolvers<void>();
        let inventoryStalled = false;
        const activity = createManagedActivityInventory({ producers: [{
            read: () => {
                if (!inventoryStalled) return operations.readLiveWork();
                inventoryStarted.resolve('inventory requested');
                return releaseInventory.promise.then(() => operations.readLiveWork());
            },
            subscribe: operations.subscribe,
        }] });
        const drain = createDaemonAdmissionDrain();
        const guestTarget = { homeId: target.homeId, managedId: target.managedId, expectedRevision: target.expectedRevision };
        const machineAdmission = { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'guest',
            installationId: 'guest-installation', role: 'manage' as const, encryptionMode: 'plain' as const };
        const rpc = new RpcHandlerManager({ scopePrefix: 'guest', encryptionMode: 'plain', logger: () => {},
            authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, {
                machineId: 'guest', resolveCustodianAccountId: async () => 'owner', resolveInstallationId: () => 'guest-installation',
                // Home is the network boundary. RPC admission, material inventory and drain stay real.
                verifyMachineAdmission: async input => input.context.actorAccountId === 'owner',
            }, source) });
        registerManagedActivityRpcHandlers({ rpcHandlerManager: rpc, activity, admissionDrain: drain });
        const call = (method: string, params: unknown) => rpc.handleRequest({ method: `guest:${method}`, params, machineAdmission },
            undefined, 'authenticated_home_socket');
        try {
            expect(await call(MANAGED_ACTIVITY_READ_RPC_METHOD, guestTarget)).toMatchObject({ kind: 'idle' });
            expect(drain.isQuiescing()).toBe(false);
            operations.create({ operationId: 'work', actionId: 'projects.compute.exec', title: 'Work',
                scope: { accountId: 'owner', machineId: 'guest' }, cancellation: 'supported', inputIdentity: '{}' });
            expect(await call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...guestTarget, action: 'begin' })).toMatchObject({ kind: 'busy' });
            expect(drain.isQuiescing()).toBe(false);
            operations.succeed('work', {});
            expect(await call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...guestTarget, action: 'begin' })).toMatchObject({ kind: 'idle' });
            expect(drain.isQuiescing()).toBe(true);
            await call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...target, action: 'resume' });
            expect(drain.isQuiescing()).toBe(true);
            const releaseOtherDrain = drain.beginTemporaryDrain();
            inventoryStalled = true;
            const reopen = call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...guestTarget, action: 'resume' });
            try {
                const first = await Promise.race([reopen, inventoryStarted.promise]);
                expect(first).not.toBe('inventory requested');
                expect(ManagedActivityBridgeResultV1Schema.parse(first)).toMatchObject({ kind: 'idle' });
                expect(drain.readSessionSpawnAdmission()).toBe('wait');
                releaseOtherDrain();
                expect(drain.readSessionSpawnAdmission()).toBeUndefined();
            } finally {
                releaseOtherDrain();
                releaseInventory.resolve();
                await reopen;
            }
        } finally { activity.dispose(); }
    });
    it('signs the guest-clock evidence of a question with admission open, and of a close only with it closed', async () => {
        const key = installationKeyPairFixture(new Uint8Array(32).fill(7));
        const closed: [string, boolean][] = [];
        const owner = setup((managedTarget, idle, context, call) => {
            closed.push([call, owner.drain.isQuiescing()]);
            if (!context.machineAdmission) return null;
            const method = `guest:${MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD}`;
            const decision = { ...idle, confirmedAt: 200 };
            return { context: context.machineAdmission, method, managedTarget, decision,
                proof: signMachineInstallationProof({ privateKey: key.secretKey, payload: {
                    version: 1, machineId: 'guest', installationId: 'guest-installation', accountId: 'owner',
                    rpcAdmission: { context: context.machineAdmission, method, managedTarget, managedIdleDecision: decision },
                } }) };
        });
        expect(await owner.call(MANAGED_ACTIVITY_READ_RPC_METHOD, target)).toMatchObject({ kind: 'idle', since: 100,
            evidence: { decision: { kind: 'idle', since: 100, confirmedAt: 200 } } });
        expect(owner.drain.isQuiescing()).toBe(false);
        const result = await owner.call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...target, action: 'begin' });
        expect(closed).toEqual([['question', false], ['close', true]]);
        expect(result).toMatchObject({ kind: 'idle', since: 100, evidence: { decision: { kind: 'idle', since: 100, confirmedAt: 200 } } });
        const evidence = ManagedCommittedIdleEvidenceV1Schema.parse((result as { evidence?: unknown }).evidence);
        expect(verifyMachineInstallationProof({ publicKey: key.publicKey, proof: evidence.proof, payload: {
            version: 1, machineId: 'guest', installationId: 'guest-installation', accountId: 'owner',
            rpcAdmission: { context: evidence.context, method: evidence.method, managedTarget: evidence.managedTarget, managedIdleDecision: evidence.decision },
        } })).toBe(true);
        owner.inventory.dispose();
    });
    it('leaves admission open while a question is answered, and closes it for a confirmation', async () => {
        const owner = setup();
        const admission: unknown[] = [];
        owner.duringRead(() => { admission.push(owner.drain.readSessionSpawnAdmission() ?? 'open'); });
        try {
            expect(await owner.call(MANAGED_ACTIVITY_READ_RPC_METHOD, target)).toMatchObject({ kind: 'idle' });
            expect(await owner.call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...target, action: 'begin' })).toMatchObject({ kind: 'idle' });
            expect(admission).toEqual(['open', 'wait']);
        } finally { owner.inventory.dispose(); }
    });
    it('never answers idle when work starts while the question is read', async () => {
        const owner = setup();
        const work = [{ category: 'service', ownerRef: 'private-service', attribution: { kind: 'unknown' }, state: 'active' }] as const;
        let started = false;
        // The owner has answered "nothing" already when the work begins.
        owner.duringRead(() => { if (!started) { started = true; queueMicrotask(() => owner.startWork(work)); } });
        try {
            expect(await owner.call(MANAGED_ACTIVITY_READ_RPC_METHOD, target)).toMatchObject({ kind: 'unknown' });
            expect(await owner.call(MANAGED_ACTIVITY_READ_RPC_METHOD, target)).toEqual({ kind: 'busy', reasons: ['service'] });
        } finally { owner.inventory.dispose(); }
    });
    it('fresh drain confirmation sees work arriving after idle read and reopens admission', async () => {
        const owner = setup();
        expect(await owner.call(MANAGED_ACTIVITY_READ_RPC_METHOD, target)).toEqual({ kind: 'idle', since: 100 });
        owner.setItems([{ category: 'service', ownerRef: 'private-service', attribution: { kind: 'unknown' }, state: 'active' }]);
        expect(await owner.call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...target, action: 'begin' }))
            .toEqual({ kind: 'busy', reasons: ['service'] });
        expect(owner.drain.isQuiescing()).toBe(false);
        owner.inventory.dispose();
    });

    it('admits the exact activity request once and observes withdrawal at the next request', async () => {
        const owner = setup();
        expect(await owner.call(MANAGED_ACTIVITY_READ_RPC_METHOD, target, { signal: new AbortController().signal }))
            .toMatchObject({ kind: 'refused' });
        owner.setAccess(false);
        expect(await owner.call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...target, action: 'begin' }))
            .toMatchObject({ kind: 'refused' });
        owner.setAccess(true);
        owner.setTarget(false);
        expect(await owner.call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...target, action: 'begin' }))
            .toMatchObject({ kind: 'refused' });
        expect(owner.drain.isQuiescing()).toBe(false);
        owner.setTarget(true);
        owner.duringRead(() => owner.setTarget(false));
        const before = owner.reads();
        const admitted = await owner.call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...target, action: 'begin' });
        const after = owner.reads();
        console.info('managed activity admission shape', { admission: after - before });
        expect(admitted).toMatchObject({ kind: 'idle' });
        expect(owner.reads()).toBe(before + 1);
        expect(owner.drain.isQuiescing()).toBe(true);
        expect(await owner.call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...target, action: 'begin' }))
            .toMatchObject({ kind: 'refused' });
        await owner.call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...target, action: 'resume' });
        expect(owner.drain.isQuiescing()).toBe(false);
        owner.inventory.dispose();
    });

    it('allows the exact drain custodian to reopen after a policy edit without clearing another cause', async () => {
        const owner = setup();
        expect(await owner.call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...target, action: 'begin' }))
            .toEqual({ kind: 'idle', since: 100 });
        const releaseDrain = owner.drain.beginTemporaryDrain();
        owner.setTarget(false);
        await owner.call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...target, action: 'resume' });
        expect(owner.drain.isQuiescing()).toBe(true);
        releaseDrain();
        expect(owner.drain.isQuiescing()).toBe(false);
        owner.inventory.dispose();
    });

    it('does not let a read probe reopen a retained native-effect confirmation', async () => {
        const owner = setup();
        try {
            await owner.call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...target, action: 'begin' });
            expect(owner.drain.isQuiescing()).toBe(true);
            expect(await owner.call(MANAGED_ACTIVITY_READ_RPC_METHOD, target)).toMatchObject({ kind: 'idle' });
            expect(owner.drain.isQuiescing()).toBe(true);
            await owner.call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...target, action: 'resume' });
            expect(owner.drain.isQuiescing()).toBe(false);
        } finally { owner.inventory.dispose(); }
    });

    it.each([
        ['question', MANAGED_ACTIVITY_READ_RPC_METHOD, target],
        ['close', MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...target, action: 'begin' }],
    ] as const)('leaves admission open after a %s whose transport is aborted during the actual inventory read', async (_call, method, input) => {
        const owner = setup();
        const request = new AbortController();
        owner.duringRead(() => request.abort());
        try {
            expect(await owner.call(method, input, { ...owner.context, signal: request.signal }))
                .toMatchObject({ kind: 'refused' });
            expect(owner.drain.isQuiescing()).toBe(false);
        } finally { owner.inventory.dispose(); }
    });
});
