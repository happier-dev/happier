import 'fake-indexeddb/auto';
import '@happier-dev/protocol/actions/actionApprovalPolicy';
import * as React from 'react';
import { projectWorkflowDiscussionResultContentV1 } from '@happier-dev/protocol/workflows/workflowDiscussionPublicationV1';
import { describeWorkflowRunState } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { DiscussionMessageV1Schema } from '@happier-dev/protocol/discussions/models';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { createDiscussionMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { readPresentationNotices } from '@/components/sessions/presentation/presentationNotices';
import { createUiApprovalRequest } from '@/dev/testkit/harness/approvalInbox';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import {
    captureServerCredentialAccountScopeLifetime,
    resolveServerCredentialAccountScope,
} from '@/sync/domains/scope/serverCredentialAccountScope';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { createWorkflowDefinitionFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const viewport = vi.hoisted(() => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ useWindowDimensions: () => viewport }));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const routerPush = vi.hoisted(() => vi.fn());
vi.mock('@/utils/web/radixCjs', async () =>
    (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routerPush } }).module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { ModalProvider, useModal } = await import('@/modal');
const { DiscussionWorkflowRoundRow, DiscussionWorkflowRunEndRow, DiscussionWorkflowRunRow } = await import('./DiscussionWorkflowRunRow');
const { projectWorkflowRunPublishedAnswerIds } = await import('./prepareDiscussionSelectionHandoff');
const { storage } = await import('@/sync/domains/state/storageStore');
const { workflowRunStoreKey } = await import('@/sync/store/domains/workflowRuns');

// The shared UI setup resets runtimeFetch after each case; reclaim the real HTTP boundary.
beforeEach(() => homes.reset());

it('folds a finished round to its digest and reports only presented rows to the existing read owner', async () => {
    const { Text } = await import('react-native');
    const { TranscriptContentDemandProvider } = await import('@/components/sessions/transcript/viewport/visibility/TranscriptRowContentDemand');
    const round = { runId: 'debate', index: 0, messageIds: ['reply', 'digest'], digestMessageId: 'digest',
        speakerCount: 2, sitOut: [], allPassed: false, finished: true };
    const rows = [{ message: { id: 'reply' } }, { message: { id: 'digest' } }];
    const presented = vi.fn();
    const renderRound = (visible: boolean) => <TranscriptContentDemandProvider enabled={visible}>
        <DiscussionWorkflowRoundRow round={round} rows={rows} resolveSessionLabel={() => null}
            onVisibleMessageIdsChange={presented} digest={<Text>Digest</Text>}>
            <Text>First reply</Text><Text>Digest</Text>
        </DiscussionWorkflowRoundRow>
    </TranscriptContentDemandProvider>;
    const screen = await renderScreen(renderRound(true));
    expect(presented.mock.lastCall?.[1]).toEqual(['digest']);
    await screen.pressByTestIdAsync('workflow-run-fold-toggle:debate:round:0');
    expect(presented.mock.lastCall?.[1]).toEqual(['reply', 'digest']);
    await act(async () => screen.update(renderRound(false)));
    expect(presented.mock.lastCall?.[1]).toEqual([]);
});

it('opens a folded round for each reply a link names, and keeps it as the person leaves it', async () => {
    const { TranscriptContentDemandProvider } = await import('@/components/sessions/transcript/viewport/visibility/TranscriptRowContentDemand');
    const round = { runId: 'debate', index: 0, messageIds: ['reply', 'answer', 'digest'], digestMessageId: 'digest',
        speakerCount: 2, sitOut: [], allPassed: false, finished: true };
    const rows = round.messageIds.map(id => ({ message: { id } }));
    const presented = vi.fn();
    const renderRound = (linkedMessageId: string, canPresent = true) => <TranscriptContentDemandProvider enabled={canPresent}>
        <DiscussionWorkflowRoundRow round={round} rows={rows} linkedMessageId={linkedMessageId} resolveSessionLabel={() => null}
            onVisibleMessageIdsChange={presented} digest={null}>{null}</DiscussionWorkflowRoundRow>
    </TranscriptContentDemandProvider>;
    // The digest already stands under the folded round.
    const screen = await renderScreen(renderRound('digest'));
    expect(presented.mock.lastCall?.[1]).toEqual(['digest']);
    await act(async () => screen.update(renderRound('reply')));
    expect(presented.mock.lastCall?.[1]).toEqual(round.messageIds);
    await screen.pressByTestIdAsync('workflow-run-fold-toggle:debate:round:0');
    await act(async () => screen.update(renderRound('reply', false)));
    await act(async () => screen.update(renderRound('reply')));
    expect(presented.mock.lastCall?.[1]).toEqual(['digest']);
    await act(async () => screen.update(renderRound('answer')));
    expect(presented.mock.lastCall?.[1]).toEqual(round.messageIds);
});

afterEach(async () => {
    viewport.width = 1440;
    viewport.height = 900;
    await standardCleanup();
    await homes.reset();
});

it.each([
    { state: 'running' as const, availability: { pause: true, cancel: true }, shown: ['pause', 'stop'] as const },
    { state: 'paused' as const, availability: { pause: false, cancel: true, resumeBoundary: true }, shown: ['resume', 'stop'] as const },
    { state: 'interrupted' as const, availability: { pause: false, cancel: true, resumeBoundary: true }, shown: ['resume', 'stop'] as const },
])('keeps a $state phone band to one line: its lifecycle controls are icons named for assistive technology (L2)', async ({ state, availability, shown }) => {
    viewport.width = 390;
    viewport.height = 844;
    const { t } = await import('@/text');
    const labels = { pause: t('workflows.run.pauseAtBoundary'),
        resume: state === 'interrupted' ? t('common.continue') : t('workflows.run.resume'), stop: t('workflows.run.stop') };
    const screen = await renderScreen(<DiscussionWorkflowRunRow
        run={createWorkflowRunSummaryFixture({ id: 'phone-run', state, attentionRequired: state === 'paused', availability })}
        metadata={null} supportsAnotherRound={false} canEdit={true}
        accountLifetime={{ scope: { serverId: 'home-a', accountId: 'alice' }, isCurrent: () => true,
            onRetire: () => ({ dispose: () => undefined }) }}
        onStarted={() => undefined} onSaveAsPattern={() => undefined} publishedMessageIds={[]} />);
    const text = screen.getTextContent();
    for (const control of shown) {
        const host = screen.findHostByTestId(`discussion-workflow-run-${control}:phone-run`);
        expect(host?.props.accessibilityLabel ?? host?.props['aria-label']).toBe(labels[control]);
        expect(text).not.toContain(labels[control]);
    }
});

it.each([true, false])('describes an open Workflow question according to the reader’s access (can edit: %s)', async canEdit => {
    const { t } = await import('@/text');
    const screen = await renderScreen(<DiscussionWorkflowRunRow
        run={createWorkflowRunSummaryFixture({ id: 'waiting-run', state: 'waiting_for_review', attentionRequired: true })}
        metadata={null} supportsAnotherRound={false} canEdit={canEdit}
        accountLifetime={{ scope: { serverId: 'home-a', accountId: 'reader' }, isCurrent: () => true,
            onRetire: () => ({ dispose: () => undefined }) }}
        onStarted={() => undefined} onSaveAsPattern={() => undefined} publishedMessageIds={[]} />);
    const word = t(canEdit ? 'workflows.runState.waiting_for_review' : 'workStatus.words.waiting');
    const header = screen.findHostByTestId('discussion-workflow-run:waiting-run');
    const text = screen.getTextContent(header!);
    expect(text).toContain(word);
    if (!canEdit) expect(text).not.toContain(t('workflows.runState.waiting_for_review'));
});

it('pauses and stops the running inline Pattern through the scoped Run Actions', async () => {
    const serverId = await homes.addHome({ name: 'Pattern Home', serverUrl: 'https://inline-pattern.test', accountId: 'alice' });
    const accountLifetime = { scope: { serverId, accountId: 'alice' }, isCurrent: () => true,
        onRetire: () => ({ dispose: () => undefined }) };
    const run = createWorkflowRunSummaryFixture({ id: 'run-inline', ownerAccountId: 'alice', revision: 7 });
    const paused = createWorkflowRunSummaryFixture({ ...run, state: 'pause_requested', revision: 8,
        availability: { ...run.availability, pause: false } });
    const route = '/v3/automations/runs/workflow-storage';
    homes.answer(serverId, route, { select: input => {
        expect(input).toMatchObject({ runId: run.id });
        if ((input as { operation: string }).operation === 'pause') {
            expect(input).toEqual({ operation: 'pause', runId: run.id, expectedRevision: 7 });
            return { body: { run: paused, intent: 'pause_requested' } };
        }
        expect(input).toEqual({ operation: 'cancel', runId: run.id, expectedRevision: 8 });
        return { body: { run: { ...paused, revision: 9 }, intent: 'cancel_requested' } };
    } });
    const screen = await renderScreen(<DiscussionWorkflowRunRow run={run} metadata={null}
        supportsAnotherRound={false} canEdit={true} accountLifetime={accountLifetime}
        onStarted={() => undefined} onSaveAsPattern={() => undefined} publishedMessageIds={[]} />);
    expect(screen.findHostByTestId('discussion-workflow-run-pause:run-inline')).not.toBeNull();
    expect(screen.findHostByTestId('discussion-workflow-run-stop:run-inline')).not.toBeNull();
    // Rendering reads only the supplied summary; controls must not fetch private Run history.
    expect(homes.requestsFor(route)).toHaveLength(0);
    await screen.pressByTestIdAsync('discussion-workflow-run-pause:run-inline');
    await waitForHomeGovernance(() => expect(storage.getState().workflowRunsById[workflowRunStoreKey(run.id, accountLifetime.scope)]?.summary)
        .toEqual(paused));
    await screen.pressByTestIdAsync('discussion-workflow-run-stop:run-inline');
    await waitForHomeGovernance(() => expect(storage.getState().workflowRunsById[workflowRunStoreKey(run.id, accountLifetime.scope)]?.summary?.revision).toBe(9));
    expect(homes.requestsFor(route)).toHaveLength(2);
    expect(screen.getTextContent()).toContain(describeWorkflowRunState(paused.state,
        { workflowCustodyState: paused.workflowCustodyState, cancelRequested: true }).label);
});

it.each(['paused', 'interrupted'] as const)('resumes a $state band through the same boundary Action as the Run page', async (state) => {
    const serverId = await homes.addHome({ name: 'Pattern Home', serverUrl: 'https://inline-resume.test', accountId: 'alice' });
    const accountLifetime = { scope: { serverId, accountId: 'alice' }, isCurrent: () => true,
        onRetire: () => ({ dispose: () => undefined }) };
    const run = createWorkflowRunSummaryFixture({ id: 'resume-run', ownerAccountId: 'alice', revision: 7,
        state, attentionRequired: true, availability: { pause: false, cancel: true, resumeBoundary: true } });
    const route = '/v3/automations/runs/workflow-storage';
    homes.answer(serverId, route, { select: input => {
        // The real Action consumes mode=boundary before forwarding the key-free storage control.
        expect(input).toEqual({ operation: 'resume', runId: run.id, expectedRevision: 7 });
        return { body: { run: { ...run, state: 'running', revision: 8 }, intent: 'resumed' } };
    } });
    const screen = await renderScreen(<DiscussionWorkflowRunRow run={run} metadata={null}
        supportsAnotherRound={false} canEdit={true} accountLifetime={accountLifetime}
        onStarted={() => undefined} onSaveAsPattern={() => undefined} publishedMessageIds={[]} />);
    const { t } = await import('@/text');
    expect(screen.getTextContent()).toContain(describeWorkflowRunState(state).label);
    expect(screen.getTextContent()).toContain(state === 'interrupted' ? t('common.continue') : t('workflows.run.resume'));
    expect(screen.findHostByTestId('discussion-workflow-run-pause:resume-run')).toBeNull();
    await screen.pressByTestIdAsync('discussion-workflow-run-resume:resume-run');
    await waitForHomeGovernance(() => expect(storage.getState().workflowRunsById[workflowRunStoreKey(run.id, accountLifetime.scope)]?.summary)
        .toMatchObject({ state: 'running', revision: 8 }));
    expect(homes.requestsFor(route)).toHaveLength(1);
});

it.each([
    { state: 'succeeded' as const, canEdit: true, pause: false, cancel: false },
    { state: 'running' as const, canEdit: false, pause: true, cancel: true },
    { state: 'running' as const, canEdit: true, pause: false, cancel: false },
])('omits inline lifecycle controls when the Run is $state with edit=$canEdit and pause=$pause', async ({ state, canEdit, pause, cancel }) => {
    const screen = await renderScreen(<DiscussionWorkflowRunRow
        run={createWorkflowRunSummaryFixture({ id: 'run-a', state, availability: { pause, cancel } })}
        metadata={null} supportsAnotherRound={false} canEdit={canEdit}
        accountLifetime={{ scope: { serverId: 'home-a', accountId: 'alice' }, isCurrent: () => true,
            onRetire: () => ({ dispose: () => undefined }) }}
        onStarted={() => undefined} onSaveAsPattern={() => undefined} publishedMessageIds={[]} />);
    expect(screen.findHostByTestId('discussion-workflow-run-pause:run-a')).toBeNull();
    expect(screen.findHostByTestId('discussion-workflow-run-resume:run-a')).toBeNull();
    expect(screen.findHostByTestId('discussion-workflow-run-stop:run-a')).toBeNull();
});

it.each([
    { state: 'cancelled' as const, canEdit: true, supportsAnotherRound: false, offered: true },
    { state: 'failed' as const, canEdit: true, supportsAnotherRound: false, offered: true },
    { state: 'succeeded' as const, canEdit: true, supportsAnotherRound: true, offered: true },
    { state: 'running' as const, canEdit: true, supportsAnotherRound: false, offered: false },
    { state: 'cancelled' as const, canEdit: true, supportsAnotherRound: false, offered: false, stopping: true },
    { state: 'cancelled' as const, canEdit: false, supportsAnotherRound: false, offered: false },
    { state: 'cancelled' as const, canEdit: true, supportsAnotherRound: undefined, offered: false },
])('uses the Run page replay eligibility for $state with edit=$canEdit, continuation=$supportsAnotherRound (RUN-BAND B3)', async ({ state, canEdit, supportsAnotherRound, offered, stopping }) => {
    const screen = await renderScreen(<DiscussionWorkflowRunRow
        run={createWorkflowRunSummaryFixture({ id: 'replay-run', state, workflowCustodyState: stopping ? 'pending' : 'settled',
            availability: { pause: false, cancel: false } })}
        metadata={null} supportsAnotherRound={supportsAnotherRound} canEdit={canEdit}
        accountLifetime={{ scope: { serverId: 'home-a', accountId: 'alice' }, isCurrent: () => true,
            onRetire: () => ({ dispose: () => undefined }) }}
        onStarted={() => undefined} onSaveAsPattern={() => undefined} publishedMessageIds={[]} />);
    expect(screen.findHostByTestId('discussion-workflow-run-again:replay-run') !== null).toBe(offered);
    expect(homes.requestsFor('/v3/automations/runs/workflow-storage')).toHaveLength(0);
});

it('offers replay only below the replies when a completed band has an end row (RUN-BAND B3)', async () => {
    const props = {
        run: createWorkflowRunSummaryFixture({ id: 'replay-run', state: 'succeeded' }),
        metadata: null, supportsAnotherRound: false, canEdit: true,
        accountLifetime: { scope: { serverId: 'home-a', accountId: 'alice' }, isCurrent: () => true,
            onRetire: () => ({ dispose: () => undefined }) },
        onStarted: () => undefined, onSaveAsPattern: () => undefined, publishedMessageIds: ['answer-a'],
    };
    const header = await renderScreen(<DiscussionWorkflowRunRow {...props} endRow />);
    expect(header.findHostByTestId('discussion-workflow-run-again:replay-run')).toBeNull();
    await standardCleanup();
    const end = await renderScreen(<DiscussionWorkflowRunEndRow {...props} replyTextInset={0} />);
    expect(end.findHostByTestId('discussion-workflow-run-again:replay-run')).not.toBeNull();
});

it('opens the source Run for repeat review from Discussion without starting', async () => {
    const run = createWorkflowRunSummaryFixture({ id: 'replay-run', state: 'succeeded' });
    const onStarted = vi.fn();
    const screen = await renderScreen(<DiscussionWorkflowRunRow run={run}
        metadata={null} supportsAnotherRound={false} canEdit={true}
        accountLifetime={{ scope: { serverId: 'home-a', accountId: 'alice' }, isCurrent: () => true,
            onRetire: () => ({ dispose: () => undefined }) }}
        onStarted={onStarted} onSaveAsPattern={() => undefined} publishedMessageIds={[]} />);
    await screen.pressByTestIdAsync('discussion-workflow-run-again:replay-run');
    expect(routerPush).toHaveBeenLastCalledWith('/workflows/runs/replay-run?serverId=home-a&runAgain=1');
    expect(homes.requestsFor('/v3/automations/runs/workflow-storage')).toHaveLength(0);
    expect(onStarted).not.toHaveBeenCalled();
});

it('reopens and withdraws a dismissed Another round approval from the Discussion', async () => {
    const serverUrl = 'https://discussion-start-approval.test';
    const serverIdentityId = 'srv_discussion_start_approval';
    const accountId = 'alice';
    const serverId = await homes.addHome({ name: 'Discussion Home', serverUrl, serverIdentityId, accountId, currentAccount: true });
    const binding = await resolveServerCredentialAccountScope(serverId);
    if (binding.kind !== 'bound') throw new Error('Expected the Discussion Home Account binding');
    const accountLifetime = captureServerCredentialAccountScopeLifetime(binding);
    const run = createWorkflowRunSummaryFixture({ id: '11111111-1111-4111-8111-111111111111',
        ownerAccountId: accountId, state: 'succeeded', workflowCustodyState: 'settled', origin: { kind: 'direct' },
        availability: { pause: false, cancel: false } });
    const definition = createWorkflowDefinitionFixture({
        inputs: [{ name: 'previousRoundContext', valueType: 'json', required: false, default: null }],
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
    });
    const stored = await createWorkflowRunListStorageFixture({ runs: [run], definition });
    const keyCensus = stored.keyCensusByRunId[run.id];
    homes.answer(serverId, '/v3/automations/runs/workflow-storage', { select: input => {
        expect(input).toMatchObject({ runId: run.id });
        if ((input as { operation?: unknown }).operation === 'invocations.list') {
            return { body: { invocations: [], parentRevision: run.revision, nextCursor: null,
                progressEnvelopesByInvocationId: {}, keyCensus } };
        }
        expect(input).toMatchObject({ operation: 'get' });
        return { body: { run, acceptedEnvelope: stored.acceptedEnvelopesByRunId[run.id],
            checkpointEnvelope: null, resultEnvelope: null, keyCensus } };
    } });
    const starts: Array<{ runId: string; artifactId: string }> = [];
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId, machineId: 'machine-1',
        actionId: 'workflow.run.start', tokenEpoch: 0, execute: async (input, { target }) => {
            const request = WorkflowRunStartRequestV1Schema.parse(input);
            const artifactId = await createUiApprovalRequest({ serverId, actionId: 'workflow.run.start',
                actionInput: request, actionRequestId: request.runId, externalActionTarget: target });
            starts.push({ runId: request.runId, artifactId });
            return { kind: 'approval_request_created', artifactId, actionId: 'workflow.run.start' };
        } });
    setRuntimeFetch(async (url, init) => await boundary.handle(new URL(String(url)), init) ?? homes.request(url, init));
    const previousMachines = storage.getState().machineListByServerId;
    const machine = createMachineFixture({ id: 'machine-1', activeAt: Date.now(),
        access: { custodian: { accountId, displayName: 'Alice' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } });
    storage.setState({ machineListByServerId: { ...previousMachines, [accountLifetime.scope.serverId]: [machine] } });
    onTestFinished(() => storage.setState({ machineListByServerId: previousMachines }));

    let modals: ReturnType<typeof useModal>['state']['modals'] = [];
    function ReadModals() {
        modals = useModal().state.modals;
        return null;
    }
    const review = () => modals.filter(modal => modal.type === 'custom').find(modal =>
        'visible' in modal && modal.visible === true && modal.chrome?.testID === 'approvals.in-place.modal');
    const onStarted = vi.fn();
    const screen = await renderScreen(<AppPaneProvider><ModalProvider><ReadModals />
        <DiscussionWorkflowRunRow run={run} metadata={null} supportsAnotherRound canEdit accountLifetime={accountLifetime}
            onStarted={onStarted} onSaveAsPattern={() => undefined} publishedMessageIds={[]} />
    </ModalProvider></AppPaneProvider>);
    const startButton = `discussion-workflow-run-another-round:${run.id}`;
    const waiting = `discussion-workflow-run-approval:${run.id}`;
    async function startAndReadApproval(attempt: number) {
        await screen.pressByTestIdAsync(startButton);
        await waitForHomeGovernance(() => expect(starts).toHaveLength(attempt));
        const start = starts[attempt - 1]!;
        await waitForHomeGovernance(() => expect(review()?.props).toMatchObject({ artifactId: start.artifactId }));
        return start;
    }
    const first = await startAndReadApproval(1);
    const firstModalId = review()?.id;
    await screen.pressByTestIdAsync('modal-card-close');
    await waitForHomeGovernance(() => expect(screen.findByTestId(`${waiting}.open`)).not.toBeNull());
    await screen.pressByTestIdAsync(`${waiting}.open`);
    await waitForHomeGovernance(() => expect(review()?.props).toMatchObject({ artifactId: first.artifactId }));
    expect(review()?.id).not.toBe(firstModalId);

    await screen.pressByTestIdAsync('modal-card-close');
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(waiting)).not.toBeNull());
    await screen.pressByTestIdAsync(`${waiting}-cancel`);
    const artifacts = homes.artifacts(serverId);
    await waitForHomeGovernance(() => expect(JSON.parse(artifacts.readPlainBody(first.artifactId) ?? 'null'))
        .toMatchObject({ status: 'canceled' }));
    await waitForHomeGovernance(() => {
        expect(screen.findHostByTestId(waiting)).toBeNull();
        expect(screen.findByTestId(`${waiting}-cancel`)).toBeNull();
    });
    expect(starts).toHaveLength(1);
    expect(onStarted).not.toHaveBeenCalled();
    expect(screen.findByTestId(`discussion-workflow-run-refusal:${run.id}`)).toBeNull();
    expect(readPresentationNotices().filter(notice => notice.severity === 'error')).toEqual([]);

    const second = await startAndReadApproval(2);
    expect(second.runId).not.toBe(first.runId);
    expect(second.artifactId).not.toBe(first.artifactId);
    expect(JSON.parse(artifacts.readPlainBody(second.artifactId) ?? 'null')).toMatchObject({ status: 'open' });
    expect(onStarted).not.toHaveBeenCalled();
});

it.each(['finished', 'run', 'account'] as const)('retires accepted Stop feedback when the %s changes', async change => {
    const serverId = await homes.addHome({ name: 'Pattern Home', serverUrl: 'https://inline-pattern-receipt.test', accountId: 'alice' });
    const accountLifetime = { scope: { serverId, accountId: 'alice' }, isCurrent: () => true,
        onRetire: () => ({ dispose: () => undefined }) };
    const run = createWorkflowRunSummaryFixture({ id: 'receipt-run', ownerAccountId: 'alice' });
    homes.answer(serverId, '/v3/automations/runs/workflow-storage', {
        body: { run: { ...run, revision: 2 }, intent: 'cancel_requested' },
    });
    const props = { run, accountLifetime, metadata: null, supportsAnotherRound: false, canEdit: true,
        onStarted: () => undefined, onSaveAsPattern: () => undefined, publishedMessageIds: [] };
    const screen = await renderScreen(<DiscussionWorkflowRunRow {...props} />);
    await screen.pressByTestIdAsync('discussion-workflow-run-stop:receipt-run');
    await waitForHomeGovernance(() => expect(storage.getState().workflowRunsById[workflowRunStoreKey(run.id, accountLifetime.scope)]?.summary?.revision,
        JSON.stringify({ text: screen.getTextContent(), requests: homes.requests.map(request => request.path) })).toBe(2));
    const stopping = describeWorkflowRunState(run.state, { cancelRequested: true, workflowCustodyState: run.workflowCustodyState }).label;
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(stopping));
    const nextRun = change === 'finished'
        ? createWorkflowRunSummaryFixture({ ...run, revision: 3, state: 'cancelled', workflowCustodyState: 'settled',
            availability: { pause: false, cancel: false } })
        : change === 'run' ? createWorkflowRunSummaryFixture({ ...run, id: 'different-run' }) : run;
    const nextLifetime = change === 'account'
        ? { ...accountLifetime, scope: { serverId: 'different-home', accountId: 'bob' } } : accountLifetime;
    await act(async () => screen.update(<DiscussionWorkflowRunRow {...props} run={nextRun} accountLifetime={nextLifetime} />));
    expect(screen.getTextContent()).not.toContain(stopping);
    expect(screen.getTextContent()).toContain(describeWorkflowRunState(nextRun.state,
        { workflowCustodyState: nextRun.workflowCustodyState }).label);
});

it('keeps a refused inline control recoverable without claiming Stop was accepted', async () => {
    const serverId = await homes.addHome({ name: 'Pattern Home', serverUrl: 'https://inline-pattern-error.test', accountId: 'alice' });
    const accountLifetime = { scope: { serverId, accountId: 'alice' }, isCurrent: () => true,
        onRetire: () => ({ dispose: () => undefined }) };
    const run = createWorkflowRunSummaryFixture({ id: 'refused-run', ownerAccountId: 'alice' });
    const route = '/v3/automations/runs/workflow-storage';
    homes.answer(serverId, route, { status: 409, body: { error: 'ineligible_state' } });
    const screen = await renderScreen(<DiscussionWorkflowRunRow run={run} metadata={null}
        supportsAnotherRound={false} canEdit={true} accountLifetime={accountLifetime}
        onStarted={() => undefined} onSaveAsPattern={() => undefined} publishedMessageIds={[]} />);
    await screen.pressByTestIdAsync('discussion-workflow-run-stop:refused-run');
    const refusal = resolveWorkflowProblemPresentation(new WorkflowActionError({ message: 'ineligible_state', rawCode: 'ineligible_state' }), 'run');
    await waitForHomeGovernance(() => expect(homes.requestsFor(route),
        JSON.stringify({ text: screen.getTextContent(), requests: homes.requests.map(request => request.path) })).toHaveLength(1));
    await waitForHomeGovernance(async () => {
        await act(async () => undefined);
        expect(screen.getTextContent(), JSON.stringify(homes.requests.map(request => request.path))).toContain(refusal.message);
    });
    expect(screen.getTextContent()).not.toContain(describeWorkflowRunState(run.state, { cancelRequested: true }).label);
    homes.answer(serverId, route, { body: { run: { ...run, revision: 2 }, intent: 'cancel_requested' } });
    await screen.pressByTestIdAsync('discussion-workflow-run-stop:refused-run');
    await waitForHomeGovernance(() => expect(storage.getState().workflowRunsById[workflowRunStoreKey(run.id, accountLifetime.scope)]?.summary?.revision).toBe(2));
    await waitForHomeGovernance(async () => {
        await act(async () => undefined);
        expect(screen.getTextContent()).not.toContain(refusal.message);
    });
    expect(screen.getTextContent()).toContain(describeWorkflowRunState(run.state, { cancelRequested: true }).label);
});

it.each(['cancelled', 'failed'] as const)('renders the %s Run state without a published outcome message', async state => {
    const content = projectWorkflowDiscussionResultContentV1({ runId: 'run-a', invocationRecordId: 'leaf',
        invocationAttempt: '0', lifecycle: state, result: { checked: true } });
    expect(content).toBeNull();
    const screen = await renderScreen(<DiscussionWorkflowRunRow
        run={createWorkflowRunSummaryFixture({ id: 'run-a', state, workflowCustodyState: 'settled' })}
        metadata={null} supportsAnotherRound={false} canEdit={true}
        accountLifetime={{ scope: { serverId: 'home-a', accountId: 'alice' }, isCurrent: () => true,
            onRetire: () => ({ dispose: () => undefined }) }}
        onStarted={() => undefined} onSaveAsPattern={() => undefined} publishedMessageIds={[]} />);
    expect(screen.getTextContent()).toContain(describeWorkflowRunState(state).label);
    expect(screen.findHostByTestId('discussion-workflow-run-save-pattern:run-a')).toBeNull();
});

it('offers end-row capture from committed Workflow and Agent answers, bound to the exact Run', async () => {
    const messages = (['agent', 'workflow', 'execution'] as const).map<DiscussionOpenedMessageV1>((kind, index) => {
        const committed = DiscussionMessageV1Schema.parse({
            id: `answer-${kind}`, discussionId: 'discussion-a', localId: `answer-${kind}`, seq: index + 1,
            authorAccountId: 'alice', accountActor: { v: 1, accountId: 'alice', profile: null },
            producerV1: kind === 'agent'
                ? { v: 1, kind, sessionId: 'external-plugin-session', runId: 'run-b',
                    replyReturn: { serverId: 'home-a', requestLocalId: 'request-a', outcome: 'answer',
                        workflow: { runId: 'run-a', invocationRecordId: 'invocation-agent', invocationAttempt: '0' } } }
                : kind === 'execution' ? { v: 1, kind: 'agent', sessionId: 'external-plugin-session', runId: 'run-b',
                    replyReturn: { serverId: 'home-a', requestLocalId: 'ordinary-request', outcome: 'answer' } }
                : { v: 1, kind, runId: 'run-a', invocationRecordId: 'invocation-workflow', invocationAttempt: '0',
                    execution: { kind: 'action', actionId: 'external-plugin.answer' }, outcome: 'answer' },
            content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Published answer' }] } },
            mentionedAccountIds: [], createdAt: 1,
        });
        return { ...committed, content: { v: 1, parts: [{ t: 'text', text: 'Published answer' }] }, reactions: [],
            messageRef: createDiscussionMessageRefV1({ serverId: 'home-a', discussionId: 'discussion-a' }, committed) };
    });
    const byRun = projectWorkflowRunPublishedAnswerIds(messages);
    const save = vi.fn<(ids: readonly string[]) => void>();
    const props = {
        metadata: null, supportsAnotherRound: false, canEdit: true,
        accountLifetime: { scope: { serverId: 'home-a', accountId: 'alice' }, isCurrent: () => true,
            onRetire: () => ({ dispose: () => undefined }) },
        onStarted: () => undefined, onSaveAsPattern: save,
    };
    // Wrong-Run binding must not borrow another Run's published answers.
    const screen = await renderScreen(<>
        <DiscussionWorkflowRunRow {...props} run={createWorkflowRunSummaryFixture({ id: 'run-a', state: 'failed' })}
            publishedMessageIds={byRun.get('run-a') ?? []} />
        <DiscussionWorkflowRunRow {...props} run={createWorkflowRunSummaryFixture({ id: 'run-b', state: 'failed' })}
            publishedMessageIds={byRun.get('run-b') ?? []} />
    </>);
    expect(screen.findHostByTestId('discussion-workflow-run-save-pattern:run-b')).toBeNull();
    await screen.pressByTestIdAsync('discussion-workflow-run-save-pattern:run-a');
    expect(save).toHaveBeenCalledWith(['answer-agent', 'answer-workflow']);
});

it('shows committed answer coverage in a completed Discussion run instead of internal step progress', async () => {
    const screen = await renderScreen(<DiscussionWorkflowRunRow
        run={createWorkflowRunSummaryFixture({ id: 'run-a', state: 'succeeded',
            stepProgress: { completed: 2, total: 4 } })}
        metadata={{ kind: 'available', value: { title: 'Fresh opinions' } }}
        supportsAnotherRound={false} canEdit={true}
        accountLifetime={{ scope: { serverId: 'home-a', accountId: 'alice' }, isCurrent: () => true,
            onRetire: () => ({ dispose: () => undefined }) }}
        onStarted={() => undefined} onSaveAsPattern={() => undefined}
        publishedMessageIds={['answer-a', 'answer-b']} />);
    expect(screen.getTextContent()).toContain('Fresh opinions');
    expect(screen.getTextContent()).toContain('2 answers');
    expect(screen.getTextContent()).not.toContain('2 of 4');
});

it.each(['running', 'failed'] as const)('keeps %s lifecycle truthful when no published answers are available', async state => {
    const screen = await renderScreen(<DiscussionWorkflowRunRow
        run={createWorkflowRunSummaryFixture({ id: 'run-a', state, stepProgress: { completed: 2, total: 4 } })}
        metadata={{ kind: 'available', value: { title: 'Fresh opinions' } }}
        supportsAnotherRound={false} canEdit={true}
        accountLifetime={{ scope: { serverId: 'home-a', accountId: 'alice' }, isCurrent: () => true,
            onRetire: () => ({ dispose: () => undefined }) }}
        onStarted={() => undefined} onSaveAsPattern={() => undefined} publishedMessageIds={[]} />);
    expect(screen.getTextContent()).not.toContain('0 answers');
    if (state === 'running') expect(screen.getTextContent()).toContain('2 of 4');
    else {
        expect(screen.getTextContent()).toContain('Failed');
        expect(screen.getTextContent()).not.toContain('2 of 4');
    }
});

it('keeps a finished run\'s header to its state and Open run, and closes it with Another round and Save as pattern below its replies', async () => {
    const save = vi.fn<(ids: readonly string[]) => void>();
    const props = {
        run: createWorkflowRunSummaryFixture({ id: 'run-a', state: 'succeeded' }),
        metadata: { kind: 'available' as const, value: { title: 'Fresh opinions' } },
        supportsAnotherRound: true, canEdit: true,
        accountLifetime: { scope: { serverId: 'home-a', accountId: 'alice' }, isCurrent: () => true,
            onRetire: () => ({ dispose: () => undefined }) },
        onStarted: () => undefined, onSaveAsPattern: save, publishedMessageIds: ['answer-a', 'answer-b'],
    };
    const header = await renderScreen(<DiscussionWorkflowRunRow {...props} endRow />);
    expect(header.findHostByTestId('workflow-run-fold-open:run-a')).not.toBeNull();
    expect(header.findHostByTestId('discussion-workflow-run-another-round:run-a')).toBeNull();
    expect(header.findHostByTestId('discussion-workflow-run-save-pattern:run-a')).toBeNull();
    await standardCleanup();

    const end = await renderScreen(<DiscussionWorkflowRunEndRow {...props} replyTextInset={0} />);
    expect(end.findHostByTestId('discussion-workflow-run-another-round:run-a')).not.toBeNull();
    expect(end.findHostByTestId('workflow-run-fold-open:run-a')).toBeNull();
    await end.pressByTestIdAsync('discussion-workflow-run-save-pattern:run-a');
    expect(save).toHaveBeenCalledWith(['answer-a', 'answer-b']);
    await standardCleanup();

    // A phone keeps Another round in reach and holds the rarer step in the row's ⋯, so nothing runs off the edge.
    viewport.width = 390;
    viewport.height = 844;
    const phone = await renderScreen(<DiscussionWorkflowRunEndRow {...props} replyTextInset={0} />);
    expect(phone.findHostByTestId('discussion-workflow-run-another-round:run-a')).not.toBeNull();
    expect(phone.findHostByTestId('discussion-workflow-run-save-pattern:run-a')).toBeNull();
    expect(phone.findHostByTestId('discussion-workflow-run-more:run-a')).not.toBeNull();
});
