import { afterEach, expect, it } from 'vitest';
import { ManagedMachineV1Schema, type ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { getStorage } from '@/sync/domains/state/storageStore';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { workflowRunRowFromSummary, workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { t } from '@/text';
import { useWorkflowRunsStartingComputer } from './useWorkflowRunsStartingComputer';

installApprovalCommonModuleMocks();

afterEach(async () => {
    await standardCleanup();
    retireActiveServerAccountScopeLifetime();
    resetRuntimeFetch();
    invalidateAccountEncryptionModeCache();
});

const RUN_ID = '11111111-1111-4111-8111-111111111111';

it('shows a Run from the press until it exists, with its reason when its computer could not be made', async () => {
    const homeId = 'srv_run_starting';
    const run = { runId: RUN_ID, title: 'Nightly checks', workflow: 'workflow-1' };
    const row = (over: Partial<ManagedMachineV1>) => ManagedMachineV1Schema.parse({
        id: 'managed-one', homeId, custodianAccountId: 'owner', creationRequestId: 'press-1', homePower: true, homeCreation: { pending: true, run },
        launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Always on', choices: {} },
        allocation: 'may-exist', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false, ...over });
    let current = row({});
    const cancelled: unknown[] = [];
    const stopped: unknown[] = [];
    const homes = await serveAccountHomes({
        homes: [{ key: 'a', serverUrl: 'https://run-starting.test', serverIdentityId: homeId, accountId: 'owner', currentAccount: true }],
        route: request => request.path === '/v1/machines/managed/actions/list' ? Response.json({ machines: [current] })
            : request.path === '/v1/machines/managed/actions/get' ? Response.json('managedIds' in (request.body as object)
                ? { items: [{ managedId: current.id, read: current }] } : current)
                : request.path === '/v1/machines/managed/controller/admit-control' ? (stopped.push(request.body), Response.json({ machine: current, replayed: false }))
                : request.path === '/v1/machines/managed/actions/cancel' ? (cancelled.push(request.body), Response.json({ machine: current }))
                : undefined,
    });
    const serverId = homes.homes.a!.id;
    const push = (next: ManagedMachineV1) => act(async () => {
        current = next;
        publishHomeAccountChange(serverId, [current.id], { changeKinds: ['account'], managedMachineChangedIds: [current.id], managedMachineInventoryAffect: true });
    });
    try {
        const all = await renderHook(() => useWorkflowRunsStartingComputer(serverId));
        const itsPage = await renderHook(() => useWorkflowRunsStartingComputer(serverId, 'workflow-1'));
        const otherPage = await renderHook(() => useWorkflowRunsStartingComputer(serverId, 'workflow-2'));
        const waiting = { runId: RUN_ID, title: 'Nightly checks', state: 'queued', cancel: expect.any(Function),
            line: t('managedMachines.creation.starting', { name: 'Always on' }),
            route: `/settings/machines/managed/managed-one?serverId=${encodeURIComponent(serverId)}` };
        await waitForHomeGovernance(() => expect(all.getCurrent()).toMatchObject([waiting]));
        expect(itsPage.getCurrent()).toMatchObject([waiting]);
        expect(otherPage.getCurrent()).toEqual([]);
        await act(async () => { all.getCurrent()[0]!.cancel!(); });
        await waitForHomeGovernance(() => expect(cancelled).toMatchObject([{ managedId: 'managed-one', expectedIntentRevision: 1 }]));
        await waitForHomeGovernance(() => expect(all.getCurrent()[0]!.cancelling).toBe(false));

        // The Home gives up what it started of a computer that it could not make. The reason stays while it does that and afterwards.
        const givenUp = { homeCreation: { errorCode: 'provider_quota_exceeded', run }, creationState: 'canceled' as const, desired: 'delete' as const };
        await push(row({ ...givenUp, cleanup: { disposition: 'pending', reason: 'creation_canceled' } }));
        await waitForHomeGovernance(() => expect(all.getCurrent()).toMatchObject([{ runId: RUN_ID, state: 'failed' }]));
        await push(row({ ...givenUp, allocation: 'confirmed-absent' }));
        await waitForHomeGovernance(() => expect(all.getCurrent()).toMatchObject([{ runId: RUN_ID, state: 'failed' }]));
        const [failed] = all.getCurrent();
        expect(failed!.line).not.toBe('');
        expect(failed!.line).not.toContain('provider_quota_exceeded');
        expect(failed!.cancel).toBeUndefined();

        // The person's settings ask first. That is no failure, and the row leads to where the question is answered.
        await push(row({ homeCreation: { errorCode: 'approval_required', run } }));
        await waitForHomeGovernance(() => expect(all.getCurrent()).toMatchObject([{ state: 'asks',
            line: t('workflows.destination.now.newComputerAsks'), detail: t('workflows.destination.now.newComputerAsksWhere'), route: '/inbox?view=needs_you' }]));
        expect(all.getCurrent()[0]!.mark.variant).toBe('attention');

        // Somebody saved the Workflow between the press and its computer: neither version runs, and the person starts it again.
        await push(row({ homeCreation: { errorCode: 'currentness_conflict', run } }));
        await waitForHomeGovernance(() => expect(all.getCurrent()).toMatchObject([{ state: 'failed', line: t('workflows.problem.changedAfterStart') }]));

        // Its sleeping computer is woken: Stop turns that computer off again, and never removes it.
        const known = { enrolledMachineId: 'guest', allocation: 'bound' as const, observation: { availability: 'present' as const, power: 'stopped' as const, storage: 'retained' as const, observedAt: 1 },
            resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'vm-one' } }, preset: { id: 'preset', revision: 1, contentEncryptionMode: 'plain' as const } };
        await push(row(known));
        await waitForHomeGovernance(() => expect(all.getCurrent()).toMatchObject([{ state: 'queued', line: t('managedWake.starting', { machine: 'Always on' }) }]));
        await act(async () => { all.getCurrent()[0]!.cancel!(); });
        await waitForHomeGovernance(() => expect(stopped).toMatchObject([{ input: { managedId: 'managed-one', intent: 'stop', when: 'now', expectedRevision: 1 } }]));
        expect(cancelled).toHaveLength(1);
        // Whoever stopped it knows that, so nothing is left to say.
        await push(row({ ...known, desired: 'stop', homeCreation: { errorCode: 'creation_canceled', run } }));
        await waitForHomeGovernance(() => expect(all.getCurrent()).toEqual([]));

        // The Home found out that it was deleted at the provider and recorded that. Nobody may have had the page open, so it stays until the person removes it.
        const gone = { ...known, desired: 'delete' as const, allocation: 'confirmed-absent' as const, homeCreation: { errorCode: 'resource_absent', run },
            observation: { availability: 'absent' as const, observedAt: 2 } };
        await push(row(gone));
        await waitForHomeGovernance(() => expect(all.getCurrent()).toMatchObject([{ runId: RUN_ID, state: 'failed', line: t('managedPower.resourceAbsent'), route: waiting.route }]));
        expect(all.getCurrent()[0]!.cancel).toBeUndefined();
        await push(row({ ...gone, archivedAt: 3 }));
        await waitForHomeGovernance(() => expect(all.getCurrent()).toEqual([]));
        // One the person deletes needs no word.
        await push(row({ ...known, desired: 'delete' }));
        await waitForHomeGovernance(() => expect(all.getCurrent()).toEqual([]));

        // Its computer has not reported yet that it is done, but the Run is there and speaks for itself.
        await push(row({ enrolledMachineId: 'guest', allocation: 'bound',
            resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'vm-one' } }, preset: { id: 'preset', revision: 1, contentEncryptionMode: 'plain' } }));
        await waitForHomeGovernance(() => expect(all.getCurrent()).toMatchObject([{ state: 'queued' }]));
        await act(async () => { getStorage().setState({ workflowRunsById: { [workflowRunStoreKey(RUN_ID)]:
            workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: RUN_ID, ownerAccountId: 'owner' })) } }); });
        expect(all.getCurrent()).toEqual([]);
        // Cancelled by the person: nothing is left to say.
        await act(async () => { getStorage().setState({ workflowRunsById: {} }); });
        await push(row({ creationState: 'canceled' }));
        await waitForHomeGovernance(() => expect(all.getCurrent()).toEqual([]));
    } finally { await homes.dispose(); }
});
