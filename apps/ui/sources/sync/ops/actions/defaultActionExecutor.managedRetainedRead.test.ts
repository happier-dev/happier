import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterEach, expect, it } from 'vitest';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { MANAGED_CANCEL_ACTION_ID_V1, MANAGED_GET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { createServedHomeAccountToken, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';
import { createDefaultActionExecutor } from './defaultActionExecutor';
import { bindPresentUserActionConfirmation } from './presentUserConfirmation';

installApprovalCommonModuleMocks();
afterEach(async () => { await standardCleanup(); });

it.each([
    { entry: 'execute', carrier: 'retained' }, { entry: 'prepare', carrier: 'retained' },
    { entry: 'execute', carrier: 'unavailable' }, { entry: 'prepare', carrier: 'unavailable' },
] as const)('keeps the reviewed Delete carrier $carrier through $entry without replacing it with a new read', async ({ entry, carrier }) => {
    const homeId = `srv_reviewed_delete_${entry}_${carrier}`;
    let gets = 0;
    let nativeAdmissions = 0;
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: `https://reviewed-delete-${entry}-${carrier}.test`,
        serverIdentityId: homeId, accountId: 'owner', currentAccount: true }], route: request => {
        if (request.path === '/v1/machines/managed/actions/get') { gets++; throw new Error('A review cannot be replaced'); }
        if (request.path === '/v1/actions/machines.managed.delete') {
            nativeAdmissions++;
            const requestId = request.body && typeof request.body === 'object' && 'requestId' in request.body ? request.body.requestId : undefined;
            return Response.json({ v: 1, requestId, actionId: 'machines.managed.delete',
                execution: { ok: false, errorCode: 'permission_denied', error: 'permission_denied' } });
        }
        return undefined;
    } });
    try {
        const { ManagedMachineReadV1Schema } = await import('@happier-dev/protocol/machines/managed/actionsV1');
        const { openManagedMachineReadSnapshots } = await import('@/sync/ops/machines/machinePresetCollectionClient');
        const read = ManagedMachineReadV1Schema.parse({ machine: {
            id: 'reviewed-managed', homeId, custodianAccountId: 'owner',
            controller: { machineId: 'controller', installationId: 'installation' },
            preset: { id: 'reviewed-preset', revision: 1, contentEncryptionMode: 'plain' },
            allocation: 'may-exist', creationState: 'active', desired: 'stop', desiredWhen: 'now', intentRevision: 4,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        }, presetContent: { content: { t: 'plain', v: { v: 1, name: 'Unavailable private launch' } }, recipientEnvelope: null } });
        const serverId = homes.homes.a!.id;
        const [snapshot] = await openManagedMachineReadSnapshots({ serverId, accountId: 'owner' }, [read]);
        if (!snapshot) throw new Error('Expected the reviewed row');
        const reviewedManagedMachine = carrier === 'retained' ? snapshot : { ...snapshot };
        const input = { homeId, managedId: 'reviewed-managed', expectedRevision: 4, when: 'now', intent: 'delete', reviewedDependencies: true };
        const context = { serverId, expectedAccountId: 'owner', surface: 'ui' as const, authority: 'present_user' as const,
            actionCaller: { kind: 'host' as const }, reviewedManagedMachine };
        const executor = createDefaultActionExecutor();
        const result = entry === 'execute' ? await executor.execute('machines.managed.delete', input, context)
            : await executor.prepare('machines.managed.delete', input, context).then(prepared =>
                prepared.kind === 'ready' ? prepared.invocation.run() : prepared.result);
        expect(result).toMatchObject({ ok: false, errorCode: carrier === 'retained' ? 'permission_denied' : 'content_unavailable' });
        expect(gets).toBe(0);
        expect(nativeAdmissions).toBe(carrier === 'retained' ? 1 : 0);
    } finally { await homes.dispose(); }
});

it.each([
    ['execute', 'answers'], ['prepare', 'answers'], ['execute', 'fails'], ['prepare', 'fails'],
] as const)('deletes a computer that somebody else\'s machine manages from its list row, whose details name no way to that machine (%s, the read %s)', async (entry, read) => {
    const homeId = `srv_member_delete_${entry}_${read}`;
    const installationMlDsa65PublicKey = Buffer.from(installationKeyPairFixture(new Uint8Array(32).fill(7)).publicKey).toString('base64url');
    let gets = 0;
    const admitted: unknown[] = [];
    // The computer runs under this person's Account; the Team owner's machine made and manages it.
    const listed = { machine: {
        id: 'member-computer', homeId, custodianAccountId: 'owner', enrollmentAccountId: 'member',
        controller: { machineId: 'controller', installationId: 'installation' },
        preset: { id: 'team-preset', revision: 1, contentEncryptionMode: 'plain' },
        allocation: 'may-exist', creationState: 'active', desired: 'stop', desiredWhen: 'now', intentRevision: 4,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
    }, presetContent: { content: { t: 'plain', v: { v: 1, name: 'Unavailable private launch' } }, recipientEnvelope: null } };
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: `https://member-delete-${entry}-${read}.test`,
        serverIdentityId: homeId, accountId: 'member', currentAccount: true }], route: request => {
        if (request.path === '/v1/machines/managed/actions/get') {
            gets++;
            if (read === 'fails') throw new TypeError('Managed row temporarily unavailable');
            return Response.json({ ...listed, machine: { ...listed.machine, controllerAccess: {
                custodian: { accountId: 'owner' }, installationMlDsa65PublicKey } } });
        }
        if (request.path.startsWith('/v1/actions/machines.managed.delete')) {
            admitted.push(request.body);
            // Any refusal by the Home itself shows that the request reached it.
            return Response.json({ error: 'present_user_required' }, { status: 403 });
        }
        return undefined;
    } });
    try {
        const { ManagedMachineReadV1Schema } = await import('@happier-dev/protocol/machines/managed/actionsV1');
        const { openManagedMachineReadSnapshots } = await import('@/sync/ops/machines/machinePresetCollectionClient');
        const serverId = homes.homes.a!.id;
        const [reviewedManagedMachine] = await openManagedMachineReadSnapshots({ serverId, accountId: 'member' }, [ManagedMachineReadV1Schema.parse(listed)]);
        if (!reviewedManagedMachine) throw new Error('Expected the reviewed row');
        const input = { homeId, managedId: 'member-computer', expectedRevision: 4, when: 'now', intent: 'delete', reviewedDependencies: true };
        const context = { serverId, expectedAccountId: 'member', surface: 'ui' as const, authority: 'present_user' as const,
            actionCaller: { kind: 'host' as const }, reviewedManagedMachine };
        const executor = createDefaultActionExecutor();
        const result = entry === 'execute' ? await executor.execute('machines.managed.delete', input, context)
            : await executor.prepare('machines.managed.delete', input, context).then(prepared =>
                prepared.kind === 'ready' ? prepared.invocation.run() : prepared.result);
        expect(gets).toBe(1);
        if (read === 'fails') {
            // The reviewed row goes on; what stops it is that this person has no way to the managing machine.
            expect(result).toMatchObject({ ok: false, errorCode: 'controller_unavailable' });
            expect(admitted).toEqual([]);
            return;
        }
        expect(result).toMatchObject({ ok: false, errorCode: 'present_user_required' });
        // The Home still checks the revision the person reviewed.
        expect(admitted).toHaveLength(1);
        expect(JSON.stringify(admitted[0])).toContain('"expectedRevision":4');
    } finally { await homes.dispose(); }
});

it.each([
    { read: 'transport', entry: 'execute' },
    { read: 'cancelled', entry: 'execute' },
    { read: 'transport', entry: 'prepare' },
    { read: 'cancelled', entry: 'prepare' },
] as const)('settles retained Delete $entry before native effects when the review read is $read', async ({ read, entry }) => {
    const homeId = `srv_delete_${entry}_read_${read}`;
    const cancellation = new AbortController();
    const nativeRequests: string[] = [];
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: `https://delete-${entry}-read-${read}.test`,
        serverIdentityId: homeId, accountId: 'requester', currentAccount: true }], route: request => {
        if (request.path === '/v1/machines/managed/actions/get') {
            if (read === 'transport') throw new TypeError('Review transport unavailable');
            cancellation.abort();
            throw new DOMException('Review cancelled', 'AbortError');
        }
        if (request.path.includes('/machines/managed/')) nativeRequests.push(request.path);
        return undefined;
    } });
    try {
        const state = storage.getState();
        state.applySettings({ ...state.settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1 }) },
            (state.settingsVersion ?? 0) + 1);
        const actionId = 'machines.managed.delete';
        const input = { homeId, managedId: 'foreign-managed', expectedRevision: 4, when: 'now' as const,
            intent: 'delete' as const, reviewedDependencies: true as const };
        const context = bindPresentUserActionConfirmation(actionId, input, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: homes.homes.a!.id, serverIdentityId: homeId, runtimeAccountId: 'requester',
            actionRequestId: `delete-${entry}-read-${read}`, signal: cancellation.signal,
        });
        const executor = createDefaultActionExecutor();
        const result = entry === 'prepare' ? await executor.prepare(actionId, input, context).then(prepared => {
            expect(prepared.kind).toBe('settled');
            if (prepared.kind !== 'settled') throw new Error('A failed retained read must settle before native preparation');
            return prepared.result;
        }) : await executor.execute(actionId, input, context);
        expect(result).toMatchObject({ ok: false, errorCode: read === 'transport' ? 'managed_request_failed' : 'cancelled' });
        expect(nativeRequests).toEqual([]);
    } finally { await homes.dispose(); }
});

it.each([
    { scenario: 'before-submit', allocation: 'unsubmitted', entry: 'confirmed' },
    { scenario: 'possible-allocation', allocation: 'may-exist', entry: 'confirmed' },
    { scenario: 'encrypted-account', allocation: 'may-exist', entry: 'prepare' },
    { scenario: 'with-controller', allocation: 'may-exist', entry: 'confirmed' },
    { scenario: 'home-refusal', allocation: 'may-exist', entry: 'confirmed' },
] as const)('sends Cancel to Home using the placement read for $scenario', async ({ scenario, allocation, entry }) => {
    const homeId = `srv_cancel_${scenario}`;
    const accountId = 'owner';
    const actionId = MANAGED_CANCEL_ACTION_ID_V1;
    const target = { homeId, managedId: 'creating-computer' };
    const input = { ...target, expectedIntentRevision: 4 };
    const accountMode = scenario === 'encrypted-account' ? 'e2ee' : 'plain';
    const controller = scenario === 'with-controller' ? { machineId: 'manager', installationId: 'installation' } : undefined;
    const machine = {
        id: target.managedId, homeId, custodianAccountId: accountId, allocation, controller,
        ...(controller ? {} : { homeStop: true, homeCreation: { pending: true } }),
        creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 4,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        preset: { id: 'creating-preset', revision: 1, contentEncryptionMode: accountMode },
    };
    const presetContent = {
        content: accountMode === 'e2ee' ? { t: 'encrypted', c: Buffer.alloc(64).toString('base64') }
            : { t: 'plain', v: { v: 1, name: 'Rented computer' } },
        recipientEnvelope: null,
    };
    const canceled = {
        ...machine, creationState: 'canceled', intentRevision: 5, desired: 'delete',
        ...(allocation === 'may-exist' ? { cleanup: { disposition: 'pending', reason: 'creation_canceled' } }
            : { allocation: 'confirmed-absent' }),
    };
    let reads = 0;
    const homes = await serveAccountHomes({
        homes: [{ key: 'home', serverUrl: `https://cancel-${scenario}.test`, serverIdentityId: homeId,
            accountId, accountMode, currentAccount: true, ...(accountMode === 'e2ee' ? {
                credentials: { token: createServedHomeAccountToken(accountId, true), secret: Buffer.alloc(32, 7).toString('base64') },
            } : {}) }],
        route: request => {
            if (request.path === managedMachineActionEndpointPathV1(MANAGED_GET_ACTION_ID_V1)) {
                if (reads++ === 1) return Response.json({ error: 'managed_request_failed' }, { status: 503 });
                return Response.json({ machine, presetContent });
            }
            if (request.path === managedMachineActionEndpointPathV1(actionId)) {
                return scenario === 'home-refusal' ? Response.json({ code: 'intent_changed' }, { status: 409 })
                    : Response.json({ machine: canceled });
            }
            return undefined;
        },
    });
    try {
        const executor = createDefaultActionExecutor();
        const context = {
            surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
            serverId: homes.homes.home!.id, serverIdentityId: homeId, expectedAccountId: accountId,
            actionRequestId: `cancel-${scenario}`,
        };
        const result = entry === 'confirmed' ? await executor.executeConfirmed(actionId, input, context)
            : await executor.prepare(actionId, input, bindPresentUserActionConfirmation(actionId, input, { ...context, runtimeAccountId: accountId }))
                .then(prepared => {
                    expect(prepared.kind, JSON.stringify(prepared.kind === 'settled' ? prepared.result : null)).toBe('ready');
                    expect(reads).toBe(1);
                    return prepared.kind === 'ready' ? prepared.invocation.run() : prepared.result;
                });
        const requests = homes.httpRequests.filter(request => request.path.startsWith('/v1/machines/managed/'));
        expect(requests.map(({ path, accountId, body }) => ({ path, accountId, body })), JSON.stringify(result)).toEqual([
            { path: managedMachineActionEndpointPathV1(MANAGED_GET_ACTION_ID_V1), accountId, body: target },
            { path: managedMachineActionEndpointPathV1(actionId), accountId, body: input },
        ]);
        if (scenario === 'home-refusal') {
            expect(result).toMatchObject({ ok: false, errorCode: 'intent_changed' });
        } else {
            expect(result).toMatchObject({ ok: true, result: { machine: {
                creationState: 'canceled', desired: 'delete', intentRevision: 5, allocation: canceled.allocation,
                ...('cleanup' in canceled ? { cleanup: canceled.cleanup } : {}),
            } } });
        }
    } finally { await homes.dispose(); }
});
