import * as React from 'react';
import { StyleSheet } from 'react-native';
import { act } from 'react-test-renderer';
import { useUnistyles } from 'react-native-unistyles';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { storage } from '@/sync/domains/state/storage';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { workflowRunRowFromSummary, workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { formatShortRelativeTimeAt } from '@/utils/time/formatShortRelativeTime';
import { t } from '@/text';
import { Typography } from '@/constants/Typography';
import { resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { readWorkflowRunWorkStatusFacts } from '@/components/work/status/workflowWorkStatusFacts';

import { WorkflowRunItemBody } from './WorkflowRunItemBody';
import { WORKER_KIND_GLYPHS } from '@/components/sessions/work/workerKindGlyphs';
import { SessionListHeaderItem } from '../sessionListHeaderItem';
import { buildSessionListProjectHeaderViewModels } from '../sessionListProjectHeaderViewModels';
import { useSessionListGroupMachineFacts } from '../useSessionListGroupMachineFacts';
import { computeVisibleSessionListIndex } from '@/sync/domains/session/listing/computeVisibleSessionListIndex';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import { resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';

afterEach(() => { standardCleanup(); storage.setState(storage.getInitialState(), true); });

// Render the platform drawing boundary with its web implementation; Bot identity stays real.
vi.mock('@/components/sessions/bots/face/BotFaceRasterView', async () => import('@/components/sessions/bots/face/BotFaceRasterView.web'));

const RUN_SCOPE = { serverId: 'home', accountId: 'account' };

it('renders distinct machine lines for Run-derived headers sharing the same project path', async () => {
    const machines = ['laptop-a', 'laptop-b'].map(id => createMachineFixture({ id,
        metadata: { ...createMachineFixture().metadata!, displayName: 'Laptop', host: 'laptop.local' },
    }));
    const listItems = computeVisibleSessionListIndex({ source: [], resolveSessionRow: () => null,
        hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
        sessionListLayoutChoice: 'projects', presentation: { enabled: false, presentation: 'grouped' },
        workFilter: normalizeSessionListFilterV1({ show: ['runs'], homeServerIds: ['home'] }),
        viewerAccountIdByServerId: new Map([['home', 'run-viewer']]),
        workflowRuns: machines.map(machine => ({ serverId: 'home', summary: createWorkflowRunSummaryFixture({
            id: machine.id, ownerAccountId: 'run-viewer', startedBy: 'user', where: { machineId: machine.id, directory: '/home/happier' },
        }) })),
    })!;
    const machinesById = new Map(machines.map(machine => [machine.id, machine]));
    const headerState = buildSessionListProjectHeaderViewModels({
        listItems, machinesById, workspaceLabels: undefined, workspaceRefs: [],
    });
    storage.setState({ machineDisplayById: Object.fromEntries(machines.map(machine => [machine.id, machine])) });
    const headers = listItems.filter(item => item.type === 'header');
    expect(headers).toHaveLength(2);
    function Headers() {
        const { projectHeaderViewModelByGroupKey } = useSessionListGroupMachineFacts({
            listItems, headerState,
        });
        return <>{headers.map(item => <SessionListHeaderItem key={item.groupKey} item={item}
            collapsedKeys={{}} projectHeaderViewModelByGroupKey={projectHeaderViewModelByGroupKey}
            newSessionEnabled={false}
            onOpenProject={() => {}} onCreateSessionFromWorkspaceScope={() => {}}
            onAddFolderToWorkspace={() => {}} onRenameWorkspace={() => {}}
            onResetWorkspaceName={() => {}} onToggleCollapse={() => {}} />)}</>;
    }
    const screen = await renderScreen(<Headers />);
    const names = [...resolveMachineDisplayNames(machines).values()];
    expect(new Set(names).size).toBe(2);
    for (const name of names) expect(screen.getTextContent()).toContain(name);
});

it.each([
    { attentionRequired: true, says: 'workflows.runState.waiting_for_review' },
    // The Home reads both facts together: a Run that waits and asks nobody waits for a date.
    { attentionRequired: false, says: 'workStatus.words.waiting' },
] as const)('says a parked Run waits for a review only while it asks somebody ($attentionRequired)', async ({ attentionRequired, says }) => {
    const run = createWorkflowRunSummaryFixture({ id: 'held-run', state: 'waiting_for_review', attentionRequired });
    storage.setState({ profileScope: RUN_SCOPE });
    storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(run,
        { kind: 'available', value: { title: 'Prepare the 0.3 release' } })], RUN_SCOPE);
    const screen = await renderScreen(<WorkflowRunItemBody kind="workflow_run" runId={run.id} serverId="home" />);
    expect(screen.getTextContent()).toContain(t(says));
    expect(screen.getTextContent()).toContain('Prepare the 0.3 release');
    expect(storage.getState().workflowRunDetailsById[workflowRunStoreKey(run.id, RUN_SCOPE)]).toBeUndefined();
});

it('identifies a finished history Run by its frozen workflow name and visible age without opening a body', async () => {
    const run = createWorkflowRunSummaryFixture({ id: 'history-run', state: 'succeeded' });
    storage.setState({ profileScope: RUN_SCOPE });
    storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(run,
        { kind: 'available', value: { title: 'Release review' } })], RUN_SCOPE);
    const screen = await renderScreen(<WorkflowRunItemBody kind="workflow_run" runId={run.id} serverId="home" />);
    expect(screen.getTextContent()).toContain('Release review');
    expect(screen.findByTestId(`workflow-run-row:${run.id}:age`)).toBeTruthy();
    expect(screen.getTextContent()).toContain(formatShortRelativeTimeAt(Date.parse(run.updatedAt), Date.now()));
    expect(storage.getState().workflowRunDetailsById[workflowRunStoreKey(run.id, RUN_SCOPE)]).toBeUndefined();
});

it('says on the row of a succeeded Run that its answer never reached the chat, until a newer read no longer says so', async () => {
    const run = createWorkflowRunSummaryFixture({ id: 'chat-run', state: 'succeeded', revision: 4, answerUndelivered: true });
    storage.setState({ profileScope: RUN_SCOPE });
    storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(run, { kind: 'available', value: { title: 'Answer the question' } })], RUN_SCOPE);
    const screen = await renderScreen(<WorkflowRunItemBody kind="workflow_run" runId={run.id} serverId="home" includeResult />);
    expect(screen.getTextContent()).toContain(t('workflows.list.answerUndelivered'));
    expect(screen.findByTestId(`workflow-run-row:${run.id}`)?.props.accessibilityLabel).toContain(t('workflows.list.answerUndelivered'));
    // The work itself succeeded: the row keeps its age, not a failure's mark.
    expect(screen.findByTestId(`workflow-run-row:${run.id}:age`)).toBeTruthy();

    const { answerUndelivered: _delivered, ...sentAgain } = { ...run, revision: 5 };
    act(() => storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(sentAgain, { kind: 'available', value: { title: 'Answer the question' } })], RUN_SCOPE));
    expect(screen.getTextContent()).not.toContain(t('workflows.list.answerUndelivered'));
});

it('names a Run that failed before it started from its Workflow with one Run reader', async () => {
    const definitionId = '10000000-0000-4000-8000-000000000009';
    const failed = createWorkflowRunSummaryFixture({ id: 'failed-before-start', state: 'failed', errorCode: 'pool_no_available_machine',
        sourceArtifactId: definitionId, availability: { inspectExecution: false } });
    const started = createWorkflowRunSummaryFixture({ id: 'started-unread', state: 'running', sourceArtifactId: definitionId,
        availability: { inspectExecution: true } });
    const applied = getAppliedActiveServerSnapshot();
    const available = isAppliedActiveServerRuntimeAvailable();
    publishAppliedActiveServerSnapshot({ ...applied, serverId: RUN_SCOPE.serverId });
    storage.getState().activateProfileScope(RUN_SCOPE);
    storage.setState({ settingsScope: RUN_SCOPE, artifacts: { [definitionId]: {
        id: definitionId, title: 'Nightly check', isDecrypted: true, seq: 1, headerVersion: 1, bodyVersion: 1, createdAt: 1, updatedAt: 1,
        ownerAccountId: RUN_SCOPE.accountId, access: 'owner',
        rawHeader: { kind: 'workflow-definition.v1', definitionId, metadata: { title: 'Nightly check' },
            revision: { headerVersion: 1, bodyVersion: 1 }, previewSteps: [] },
    } as never } });
    storage.getState().upsertWorkflowRuns([failed, started].map(run => workflowRunRowFromSummary(run, null)), RUN_SCOPE);
    const subscriptions = await import('@/sync/domains/state/storageSubscriptions');
    const key = workflowRunStoreKey(failed.id, RUN_SCOPE);
    const subscribe = subscriptions.subscribeStoragePaths;
    let deliveries = 0;
    const spy = vi.spyOn(subscriptions, 'subscribeStoragePaths').mockImplementation((paths, listener) => {
        const readsRun = paths.some(path => path[1] === 'workflowRunsById' && path[2] === key);
        return subscribe(paths, event => {
            if (readsRun && event.kind === 'state') deliveries += 1;
            listener(event);
        });
    });
    try {
        const named = await renderScreen(<WorkflowRunItemBody kind="workflow_run" runId={failed.id} serverId="home" />);
        expect(named.getTextContent()).toContain('Nightly check');
        expect(named.getTextContent()).not.toContain(t('workflows.run.untitled'));
        const unnamed = await renderScreen(<WorkflowRunItemBody kind="workflow_run" runId={started.id} serverId="home" />);
        expect(unnamed.getTextContent()).toContain(t('workflows.run.untitled'));

        deliveries = 0;
        await act(async () => {
            storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary({ ...failed, revision: failed.revision + 1 }, null)], RUN_SCOPE);
        });
        expect(deliveries).toBe(1);

        await act(async () => {
            storage.setState(state => {
                const artifact = state.artifacts[definitionId];
                if (!artifact?.rawHeader) throw new Error('Expected the active Workflow header');
                const title = 'Nightly checklist';
                return { artifacts: { ...state.artifacts, [definitionId]: { ...artifact, title, headerVersion: 2,
                    rawHeader: { ...artifact.rawHeader, metadata: { title } } } } };
            });
        });
        expect(named.getTextContent()).toContain('Nightly checklist');
    } finally {
        spy.mockRestore();
        publishAppliedActiveServerSnapshot(applied, available);
    }
});

it('shows observed authored-step progress and trigger origin together on the Run context line', async () => {
    const run = createWorkflowRunSummaryFixture({ id: 'triggered-run', state: 'running', startedBy: 'trigger',
        stepProgress: { completed: 3, total: 5 } });
    storage.setState({ profileScope: RUN_SCOPE });
    storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(run,
        { kind: 'available', value: { title: 'Prepare the release' } })], RUN_SCOPE);
    const screen = await renderScreen(<WorkflowRunItemBody kind="workflow_run" runId={run.id} serverId="home" />);
    expect(screen.getTextContent()).toContain(`${t('workflows.list.stepsProgress', run.stepProgress!)} · ${t('workflows.list.startedByTrigger')}`);
    expect(storage.getState().workflowRunDetailsById[workflowRunStoreKey(run.id, RUN_SCOPE)]).toBeUndefined();
});

it('says an interrupted Run in its word alone, with no tinted row, as a Session row says it (lab convo-N4)', async () => {
    const run = createWorkflowRunSummaryFixture({ id: 'interrupted-run', state: 'interrupted' });
    storage.setState({ profileScope: RUN_SCOPE });
    storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(run,
        { kind: 'available', value: { title: 'Nightly dependency check' } })], RUN_SCOPE);
    const screen = await renderScreen(<WorkflowRunItemBody kind="workflow_run" runId={run.id} serverId="home" />);
    const { theme } = useUnistyles();
    const tinted = screen.findAllByType('View').map((node) => StyleSheet.flatten(node.props.style))
        .filter((style) => style?.backgroundColor === theme.colors.state.warning.background);
    expect(screen.findByTestId(`workflow-run-row:${run.id}:status`)).toBeTruthy();
    expect(tinted).toHaveLength(0);
});

it('draws a Run as one line at the list\'s one-line density: glyph alone, its word only with status words (lab clicon:icon)', async () => {
    const run = createWorkflowRunSummaryFixture({ id: 'stopped-run', state: 'cancelled', startedBy: 'trigger',
        stepProgress: { completed: 0, total: 4 } });
    storage.setState({ profileScope: RUN_SCOPE });
    storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(run,
        { kind: 'available', value: { title: 'Nightly dependency check' } })], RUN_SCOPE);
    const word = resolveWorkStatusTone({ kind: 'workflow_run', facts: readWorkflowRunWorkStatusFacts(run, {}) }).word!;
    const progress = t('workflows.list.stepsProgress', run.stepProgress!);
    const quiet = await renderScreen(<WorkflowRunItemBody kind="workflow_run" runId={run.id} serverId="home" density="minimal" />);
    expect(quiet.getTextContent()).toContain('Nightly dependency check');
    expect(quiet.getTextContent()).not.toContain(progress);
    expect(quiet.getTextContent()).not.toContain(word);
    expect(quiet.findByTestId(`workflow-run-row:${run.id}:status`)).toBeTruthy();
    // What the line no longer draws is still spoken.
    const label = String(quiet.findHostByTestId(`workflow-run-row:${run.id}`)?.props.accessibilityLabel);
    expect(label).toContain(word);
    expect(label).toContain(progress);
    standardCleanup();
    const worded = await renderScreen(<WorkflowRunItemBody kind="workflow_run" runId={run.id} serverId="home" density="minimal" statusWords />);
    expect(worded.getTextContent()).toContain(word);
    expect(worded.getTextContent()).not.toContain(progress);
});

it('shows the amber dot and the age together while a Run waits for the person, as a Session row does (lab first-open-1118)', async () => {
    const run = createWorkflowRunSummaryFixture({ id: 'review-run', state: 'waiting_for_review', attentionRequired: true });
    storage.setState({ profileScope: RUN_SCOPE });
    storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(run,
        { kind: 'available', value: { title: 'Release review' } })], RUN_SCOPE);
    const screen = await renderScreen(<WorkflowRunItemBody kind="workflow_run" runId={run.id} serverId="home" density="minimal" />);
    expect(screen.findHostByTestId(`session-row-attention-indicator-dot-workflow-run-${run.id}`)).not.toBeNull();
    expect(screen.findByTestId(`workflow-run-row:${run.id}:age`)).toBeTruthy();
});

it('follows status words like a Session row: a failed Run is the rose dot, its word spoken, and drawn only with status words (ruling 2026-11-01)', async () => {
    const run = createWorkflowRunSummaryFixture({ id: 'failed-run', state: 'failed', failureUnseen: true });
    storage.setState({ profileScope: RUN_SCOPE });
    storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(run,
        { kind: 'available', value: { title: 'Nightly dependency check' } })], RUN_SCOPE);
    const status = resolveWorkStatusTone({ kind: 'workflow_run', facts: readWorkflowRunWorkStatusFacts(run, {}) });
    expect(status.tone).toBe('danger');
    const screen = await renderScreen(<WorkflowRunItemBody kind="workflow_run" runId={run.id} serverId="home" density="minimal" />);
    expect(screen.getTextContent()).not.toContain(status.word!);
    expect(screen.findHostByTestId(`session-row-attention-indicator-dot-workflow-run-${run.id}`)).not.toBeNull();
    expect(String(screen.findHostByTestId(`workflow-run-row:${run.id}`)?.props.accessibilityLabel)).toContain(status.word!);
    standardCleanup();
    const worded = await renderScreen(<WorkflowRunItemBody kind="workflow_run" runId={run.id} serverId="home" density="minimal" statusWords />);
    expect(worded.getTextContent()).toContain(status.word!);
});

it('reads an unseen Run as a Session reads unread: semibold title, regular once seen (owner 2026-12-10)', async () => {
    const titleWeight = async (failureUnseen: boolean) => {
        const run = createWorkflowRunSummaryFixture({ id: `failed-${failureUnseen}`, state: 'failed', failureUnseen });
        storage.setState({ profileScope: RUN_SCOPE });
        storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(run,
            { kind: 'available', value: { title: 'Nightly dependency check' } })], RUN_SCOPE);
        const screen = await renderScreen(<WorkflowRunItemBody kind="workflow_run" runId={run.id} serverId="home" density="minimal" />);
        const title = screen.findAllByType('Text').find((node) => node.props.children === 'Nightly dependency check');
        expect(title).toBeDefined();
        const style = StyleSheet.flatten(title?.props.style) as Record<string, unknown>;
        standardCleanup();
        return style;
    };
    expect(await titleWeight(true)).toMatchObject(Typography.default('semiBold'));
    expect(await titleWeight(false)).not.toMatchObject(Typography.default('semiBold'));
});

it.each(['default', 'minimal', 'compact'] as const)('leads every %s Run row with the workflow glyph (owner 2026-12-12 item 5)', async (density) => {
    const run = createWorkflowRunSummaryFixture({ id: 'kind-mark-run', state: 'succeeded' });
    storage.setState({ profileScope: RUN_SCOPE });
    storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(run,
        { kind: 'available', value: { title: 'Release review' } })], RUN_SCOPE);
    const glyphs = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.findAll(node => node.props.testID === `workflow-run-sheet:${run.id}`)[0]!
        .findAll(node => node.props.name === WORKER_KIND_GLYPHS.workflow_run);
    const alone = await renderScreen(<WorkflowRunItemBody kind="workflow_run" runId={run.id} serverId="home" density={density} />);
    expect(alone.getTextContent()).toContain('Release review');
    expect(glyphs(alone).length).toBeGreaterThan(0);
});

it.each(['list', 'work'] as const)('uses the originating Bot face for a %s Run row and keeps an ordinary Session as a workflow glyph', async (presentation) => {
    const botFace = { seed: 'release-bot-face', style: 'planet', body: 'crab', palette: 'moss' };
    const bot = createSessionFixture({ id: 'release-bot', serverId: 'home', metadata: {
        path: '/repo', host: 'release-machine', bot: { kind: 'bot' }, botFace,
    } });
    const session = createSessionFixture({ id: 'ordinary-session', serverId: 'home' });
    storage.setState({ profileScope: RUN_SCOPE, sessions: { [bot.id]: bot, [session.id]: session } });
    const botRun = createWorkflowRunSummaryFixture({ id: 'bot-run', startedBy: 'agent', origin: { kind: 'direct', originSessionId: bot.id } });
    const sessionRun = createWorkflowRunSummaryFixture({ id: 'session-run', origin: { kind: 'direct', originSessionId: session.id } });
    storage.getState().upsertWorkflowRuns([botRun, sessionRun].map(run => workflowRunRowFromSummary(run,
        { kind: 'available', value: { title: run.id } })), RUN_SCOPE);
    let commits = 0;
    const rows = (dataActive = true) => <React.Profiler id="run-marks" onRender={() => { commits += 1; }}>
        <WorkflowRunItemBody kind="workflow_run" runId={botRun.id} serverId="home" presentation={presentation} dataActive={dataActive} />
        <WorkflowRunItemBody kind="workflow_run" runId={sessionRun.id} serverId="home" presentation={presentation} dataActive={dataActive} />
    </React.Profiler>;
    const screen = await renderScreen(rows());
    const faces = screen.findAllByType(SessionBotFace);
    expect(faces).toHaveLength(1);
    expect(faces[0]?.props.facts.face?.seed).toBe('release-bot-face');
    expect(screen.findAll(node => node.props?.name === WORKER_KIND_GLYPHS.workflow_run).length).toBeGreaterThan(0);
    commits = 0;
    await act(async () => { storage.setState({ sessions: { ...storage.getState().sessions,
        [session.id]: { ...session, updatedAt: session.updatedAt + 1 },
    } }); });
    expect(commits).toBe(0);

    await screen.update(rows(false));
    commits = 0;
    await act(async () => { storage.setState({ sessions: { ...storage.getState().sessions,
        [bot.id]: { ...bot, metadata: { ...bot.metadata!, botFace: { ...botFace, seed: 'updated-bot-face' } } },
    } }); });
    expect(commits).toBe(0);
    expect(screen.findAllByType(SessionBotFace)[0]?.props.facts.face?.seed).toBe('release-bot-face');
    await screen.update(rows());
    expect(screen.findAllByType(SessionBotFace)[0]?.props.facts.face?.seed).toBe('updated-bot-face');
});


it('keeps quiet placement unnamed without exposing a Machine id or opening a body', async () => {
    const run = createWorkflowRunSummaryFixture({ id: 'quiet-unnamed', state: 'skipped', skippedReason: 'no_work',
        machineId: 'unknown-quiet-machine', where: { machineId: 'unknown-quiet-machine', directory: '/repo',
            sessionPlacement: { kind: 'machine', target: { serverId: 'home', machineId: 'unknown-quiet-machine' } } } });
    storage.setState({ profileScope: RUN_SCOPE });
    storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(run,
        { kind: 'available', value: { title: 'Quiet check' } })], RUN_SCOPE);
    const screen = await renderScreen(<WorkflowRunItemBody kind="workflow_run" runId={run.id} serverId="home" />);
    expect(screen.getTextContent()).toContain('Nothing to do');
    expect(screen.getTextContent()).not.toContain('unknown-quiet-machine');
    expect(storage.getState().workflowRunDetailsById[workflowRunStoreKey(run.id, RUN_SCOPE)]).toBeUndefined();
});
