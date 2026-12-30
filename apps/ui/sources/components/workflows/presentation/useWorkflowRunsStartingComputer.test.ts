import { createElement, type ReactElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { ManagedMachineV1Schema, type ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { DestinationInstanceContext } from '@/components/appShell/workspace/destinationInstanceContext';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { readWorkflowRunWorkStatusFacts } from '@/components/work/status/workflowWorkStatusFacts';
import { act, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { getStorage } from '@/sync/domains/state/storageStore';
import { createWorkflowRunListRowRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { workflowRunRowFromSummary, workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { t } from '@/text';
import { WorkflowRunsNowForCollection } from '../library/WorkflowRunsNowSections';
import type { WorkflowRunCollection, WorkflowRunCollectionRow } from '../library/useWorkflowRunCollection';
import { WorkflowStartingComputerNotice } from '../run/WorkflowStartingComputerNotice';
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
        homes: [
            { key: 'b', serverUrl: 'https://run-starting.test', serverIdentityId: homeId, accountId: 'owner', currentAccount: true },
            { key: 'a', serverUrl: 'https://active-starting.test', accountId: 'active-owner', currentAccount: true },
        ],
        route: request => request.path === '/v1/machines/managed/actions/list' ? Response.json({ machines: [current] })
            : request.path === '/v1/machines/managed/actions/get' ? Response.json('managedIds' in (request.body as object)
                ? { items: [{ managedId: current.id, read: current }] } : current)
                : request.path === '/v1/machines/managed/controller/admit-control' ? (stopped.push(request.body), Response.json({ machine: current, replayed: false }))
                : request.path === '/v1/machines/managed/actions/cancel' ? (cancelled.push(request.body), Response.json({ machine: current }))
                : undefined,
    });
    const serverId = homes.homes.b!.id;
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
        const stopRun = { managedId: 'managed-one', expectedIntentRevision: 1, runId: RUN_ID };
        await waitForHomeGovernance(() => expect(cancelled).toMatchObject([stopRun]));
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

        // The same Run can be stopped while its enrolled computer wakes.
        const known = { enrolledMachineId: 'guest', allocation: 'bound' as const, observation: { availability: 'present' as const, power: 'stopped' as const, storage: 'retained' as const, observedAt: 1 },
            resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'vm-one' } }, preset: { id: 'preset', revision: 1, contentEncryptionMode: 'plain' as const } };
        await push(row(known));
        await waitForHomeGovernance(() => expect(all.getCurrent()).toMatchObject([{ state: 'queued', line: t('managedWake.starting', { machine: 'Always on' }) }]));
        await act(async () => { all.getCurrent()[0]!.cancel!(); });
        await waitForHomeGovernance(() => expect(cancelled).toMatchObject([stopRun, stopRun]));
        expect(stopped).toEqual([]);
        // Whoever stopped it knows that, so nothing is left to say.
        await push(row({ ...known, homeCreation: { errorCode: 'creation_canceled', run } }));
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
        const received = workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: RUN_ID, ownerAccountId: 'owner' }));
        await act(async () => { getStorage().setState({ workflowRunsById: {
            [workflowRunStoreKey(RUN_ID, { serverId: homes.homes.a!.id, accountId: 'active-owner' })]: received,
        } }); });
        expect(all.getCurrent()[0]?.cancel).toBeTypeOf('function');
        await act(async () => { getStorage().setState({ workflowRunsById: {
            [workflowRunStoreKey(RUN_ID, { serverId, accountId: 'owner' })]: received,
        } }); });
        expect(all.getCurrent()).toEqual([]);
        // Cancelled by the person: nothing is left to say.
        await act(async () => { getStorage().setState({ workflowRunsById: {} }); });
        await push(row({ creationState: 'canceled' }));
        await waitForHomeGovernance(() => expect(all.getCurrent()).toEqual([]));
    } finally { await homes.dispose(); }
});

async function serveAskingRun() {
    const homeId = 'srv_run_asks';
    const asks = { errorCode: 'approval_required', run: { runId: RUN_ID, title: 'Nightly checks', workflow: 'workflow-1' } };
    const row = (homeCreation: object) => ManagedMachineV1Schema.parse({
        id: 'managed-one', homeId, custodianAccountId: 'owner', creationRequestId: 'press-1', homePower: true, homeCreation,
        launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Always on', choices: {} },
        enrolledMachineId: 'guest', allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
        resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'vm-one' } },
        preset: { id: 'preset', revision: 1, contentEncryptionMode: 'plain' },
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
    let current = row(asks);
    const homes = await serveAccountHomes({
        homes: [{ key: 'a', serverUrl: 'https://run-asks.test', serverIdentityId: homeId, accountId: 'owner', currentAccount: true }],
        route: request => request.path === '/v1/machines/managed/actions/list' ? Response.json({ machines: [current] })
            : request.path === '/v1/machines/managed/actions/get' ? Response.json('managedIds' in (request.body as object)
                ? { items: [{ managedId: current.id, read: current }] } : current) : undefined,
    });
    const serverId = homes.homes.a!.id;
    const push = (homeCreation: object) => act(async () => {
        current = row(homeCreation);
        publishHomeAccountChange(serverId, [current.id], { changeKinds: ['account'], managedMachineChangedIds: [current.id], managedMachineInventoryAffect: true });
    });
    const question = (id: string, runId: string, machineId: string, read: boolean): DecryptedArtifact => {
        const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'cli' }, requestedSurface: 'cli',
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' }, serverId: homeId, serverIdentityId: homeId, accountId: 'owner',
                machineId, actionId: 'workflow.run.start', requestId: `ask-${id}`, target: { kind: 'machine', machineId } },
            actionId: 'workflow.run.start', actionArgs: { runId }, summary: 'Start Nightly checks' });
        return { id, title: 'Start Nightly checks', header: buildApprovalRequestArtifactHeaderV1(request), ...(read ? { body: JSON.stringify(request) } : {}),
            headerVersion: 1, ...(read ? { bodyVersion: 1 } : {}), seq: 1, createdAt: 1, updatedAt: 1, isDecrypted: true, sourceServerId: serverId } as DecryptedArtifact;
    };
    const inbox = (facts: Readonly<{ loaded?: boolean; partial?: boolean; serverId?: string }>, ...questions: DecryptedArtifact[]) => act(async () => {
        const state = getStorage().getState();
        for (const id of Object.keys(state.artifacts)) state.deleteArtifact(id);
        getStorage().setState({ profileScope: { serverId: facts.serverId ?? serverId, accountId: 'owner' },
            isDataReady: true, artifactsLoaded: false, artifactInboxLoaded: facts.loaded === true, artifactInboxPartial: facts.partial === true });
        getStorage().getState().applyArtifacts(questions);
    });
    return { homes, serverId, asks, push, question, inbox };
}

it('says that a Run waits for an answer only while its question is open, and never guesses that from an Inbox it could not read', async () => {
    const { homes, serverId, asks, push, question, inbox } = await serveAskingRun();
    const waiting = [{ runId: RUN_ID, state: 'asks' }];
    try {
        await inbox({});
        const all = await renderHook(() => useWorkflowRunsStartingComputer(serverId));
        // Not read yet, then read with a part that could not be opened.
        await waitForHomeGovernance(() => expect(all.getCurrent()).toMatchObject(waiting));
        await inbox({ partial: true });
        expect(all.getCurrent()).toMatchObject(waiting);
        await inbox({ loaded: true, serverId: 'another-home' });
        expect(all.getCurrent()).toMatchObject(waiting);
        // Its question is there, before and after its content was read.
        await inbox({ loaded: true }, question('ours', RUN_ID, 'guest', false));
        expect(all.getCurrent()).toMatchObject(waiting);
        await inbox({ loaded: true }, question('ours', RUN_ID, 'guest', true));
        expect(all.getCurrent()).toMatchObject(waiting);
        // Answered with no: another Run's question, on that computer or elsewhere, doesn't keep the row.
        await inbox({ loaded: true }, question('other', '22222222-2222-4222-8222-222222222222', 'guest', true), question('elsewhere', '33333333-3333-4333-8333-333333333333', 'laptop', false));
        expect(all.getCurrent()).toEqual([]);

        // The computer reports that it asks a moment before the question reaches this App: the row stays all the way.
        await push({ pending: true, run: asks.run });
        await waitForHomeGovernance(() => expect(all.getCurrent()).toMatchObject([{ state: 'queued' }]));
        await inbox({ loaded: true });
        await push(asks);
        await waitForHomeGovernance(() => expect(all.getCurrent()).toMatchObject(waiting));
        await inbox({ loaded: true }, question('ours', RUN_ID, 'guest', false));
        expect(all.getCurrent()).toMatchObject(waiting);
        await inbox({ loaded: true });
        expect(all.getCurrent()).toEqual([]);
    } finally { await homes.dispose(); }
});

async function renderWorkflowDestination(children: ReactElement) {
    const push = vi.fn();
    const screen = await renderScreen(createElement(DestinationInstanceContext.Provider, {
        value: { tabId: 'workflows', pathname: '/workflows', ref: { kind: 'workflows', params: {} },
            focused: true, visible: true, isFocused: () => true, navigation: { push, replace: vi.fn(), back: vi.fn() } },
        children,
    }));
    return { screen, push };
}

it('puts Needs you before waiting computers and opens the Inbox from the Runs row', async () => {
    const { homes, serverId, question, inbox } = await serveAskingRun();
    try {
        await inbox({ loaded: true }, question('ours', RUN_ID, 'guest', true));
        const summary = createWorkflowRunSummaryFixture({
            id: '22222222-2222-4222-8222-222222222222', attentionRequired: true, invocationAttentionRequired: true,
        });
        const group = { key: 'checks', title: 'Checks' };
        const run = workflowRunRowFromSummary(summary);
        const row: WorkflowRunCollectionRow = {
            key: summary.id, title: 'Review checks', run,
            route: createWorkflowRunListRowRoute(run, serverId, 'guest'),
            facts: { workflows: undefined, results: summary.state, startedBy: summary.startedBy, projects: undefined, machineId: undefined },
            date: group, workflow: group, project: group, result: null, quietOutcome: null,
            status: resolveWorkStatusTone({ kind: 'workflow_run', facts: readWorkflowRunWorkStatusFacts(summary) }),
            startedBy: null, setUpBy: null, subject: null, createdAt: Date.parse(summary.createdAt),
        };
        // The Now section reads only the visible rows and the window's Home and completeness.
        const model = { rows: [row], runs: { serverId, status: 'loaded', hasMore: false } } as unknown as WorkflowRunCollection;
        const { screen, push } = await renderWorkflowDestination(createElement(ListPresentationProvider, {
            value: 'page', children: createElement(WorkflowRunsNowForCollection, { model }),
        }));
        const button = `workflow-runs:now:starting-computer:${RUN_ID}:inbox`;
        await waitForHomeGovernance(() => expect(screen.findByTestId(button)).not.toBeNull());
        const text = screen.getTextContent();
        const needsYou = text.indexOf(t('workflows.destination.sections.needsYou'));
        expect(needsYou).toBeGreaterThanOrEqual(0);
        expect(needsYou).toBeLessThan(text.indexOf(t('workflows.destination.now.newComputerTitle')));
        await screen.pressByTestIdAsync(button);
        expect(push).toHaveBeenLastCalledWith('/inbox?view=needs_you');
        await inbox({ loaded: true });
        expect(screen.findByTestId(button)).toBeNull();
    } finally { await homes.dispose(); }
});

it('opens the Inbox from the Workflow page notice and clears it after the answer', async () => {
    const { homes, serverId, question, inbox } = await serveAskingRun();
    try {
        await inbox({ loaded: true }, question('ours', RUN_ID, 'guest', true));
        const { screen, push } = await renderWorkflowDestination(createElement(WorkflowStartingComputerNotice, { serverId, workflow: 'workflow-1' }));
        const button = `workflow-starting-computer:${RUN_ID}:open`;
        await waitForHomeGovernance(() => expect(screen.findByTestId(button)).not.toBeNull());
        await screen.pressByTestIdAsync(button);
        expect(push).toHaveBeenLastCalledWith('/inbox?view=needs_you');
        await inbox({ loaded: true });
        expect(screen.findByTestId(button)).toBeNull();
    } finally { await homes.dispose(); }
});
