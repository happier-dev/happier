import * as React from 'react';
import { buildWorkBoardItemKeyV1, type BoardItemRefV1 } from '@happier-dev/protocol/boards/workBoardV1';
import type { PluginWorkItemV1 } from '@happier-dev/protocol/plugins/contributions/workItems';
import { TodoItemV1StoredSchema } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { act } from 'react-test-renderer';
import { normalizePluginUiDestinationBindingV1 } from '@happier-dev/protocol/plugins/ui';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { SessionPlanOfferInputV1Schema, SessionPlanOfferResponseV1Schema, type SessionPlanOfferV1 } from '@happier-dev/protocol/messages/structured/sessionPlanOfferV1';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { setWorkflowBlockName } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { executeInternalTaskAction } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import type { PluginAccountApi, PluginServices } from '@happier-dev/plugin-sdk';
import { createPluginTestkit, type PluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { buildTriageEntryRouteSegmentV1, TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, TRIAGE_TASKS_COPY_JOB_ACTION_REF_V1 as copyAction, TriageSourceDescriptorV1Schema } from '@happier-dev/triage-protocol/v1';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import { createDeferred, createTestSessionTranscriptSource, renderScreen, renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { PluginPageLaunchInputScope, usePluginPageLaunch } from '@/components/plugins/pages/pluginPageNavigation';
import { parsePluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import { resolvePluginPages } from '@/components/plugins/pages/pluginPages';
import { PlanCard } from '@/components/sessions/plans/PlanCard';
import { WorkflowEditorBody } from '@/components/workflows/screens/WorkflowEditorBody';
import { WorkflowEditorHostScreen } from '@/components/workflows/screens/WorkflowEditorHostScreen';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createWorkflowDefinitionFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { getActiveUnsavedChangesGuard } from '@/utils/navigation/runGuardedNavigation';
import { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { PresentedSessionTaskItemsContext, type PresentedSessionTaskItems } from '@/components/sessions/work/sessionWorkTaskItems';
import { readCurrentAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { t } from '@/text';

import { CORPUS_SESSION_LINKS_COLLECTION_ID, CORPUS_SOURCE_INSTANCES_COLLECTION_ID, CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../../../../../../../packages/plugins/triage/src/corpus/collections/ids';
import { toCorpusStoredValue } from '../../../../../../../packages/plugins/triage/src/corpus/collections/rowCodec';
import { createTestkitCorpusCollections } from '../../../../../../../packages/plugins/triage/src/corpus/testkit/corpusCollections.test-support';
import { createExternalTaskSource, externalTaskSourceFixture } from '../../../../../../../packages/plugins/triage/src/corpus/testkit/externalTaskSource.test-support';
import { PLUGIN_MANIFEST, TRIAGE_PLUGIN, TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1 } from '../../../../../../../packages/plugins/triage/src/manifest';

import { BasePermissionHandler } from '../../../../../../../apps/cli/src/agent/permissions/BasePermissionHandler';
import { createRpcHandlerManager } from '../../../../../../../apps/cli/src/api/rpc/RpcHandlerManager';
import type { ACPMessageData } from '../../../../../../../apps/cli/src/api/session/sessionMessageTypes';
import type { CommittedTranscriptMessageOptions } from '@happier-dev/agent-session-host/transcriptPort';
import { createMutableApiSessionClientFixture } from '../../../../../../../apps/cli/src/testkit/backends/sessionFixtures';
import { derivePlanOfferRunId } from '../derivePlanOfferRunId';

class PlanOfferOwner extends BasePermissionHandler {
    protected getLogPrefix() { return '[plan offer card test]'; }
}

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push } }).module);
vi.mock('@/components/ui/popover/Popover', async importOriginal =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

/** What the computer answers, by RPC method. */
const replies = new Map<string, (params: unknown) => unknown>();
installSessionActionRpcBoundary(({ method, params }) => {
    const reply = replies.get(method.slice(method.indexOf(':') + 1));
    if (!reply) throw new Error(`Unexpected RPC ${method}`);
    return reply(params);
});
const { registerCurrentUiContextActionPort } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
const { createCurrentUiContextVoiceToolPort } = await import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort');
const { storage } = await import('@/sync/domains/state/storage');
const { installShippedTriage, mountPlanSaveHome } = await import('../planSaveHomeTestHelpers');
const { SessionPlanOfferMessageCard } = await import('./SessionPlanOfferMessageCard');
const { ModalProvider } = await import('@/modal/ModalProvider');
const { deriveTranscriptInteractionFromSession } = await import('@/utils/sessions/deriveTranscriptInteraction');

afterEach(async () => { replies.clear(); await standardCleanup(); });

type TaskActionInput = Parameters<typeof executeInternalTaskAction>[0];

/** The Triage plugin with its real copy Action, its Tasks on the given Home, and one stand-in tracker connected to it. */
async function connectTracker(
    taskAction: (actionId: string, input: unknown) => Promise<unknown>,
    createOutcome: NonNullable<Parameters<typeof createExternalTaskSource>[0]>['createOutcome'] = () => undefined,
) {
    const tracker = createExternalTaskSource({ createOutcome });
    const contributor = await createPluginTestkit({ manifest: tracker.definition.manifest, module: tracker.definition });
    const { collections, control } = createTestkitCorpusCollections();
    const { source } = externalTaskSourceFixture;
    control.sourceInstances.seed(toCorpusStoredValue({
        instanceTag: 'a'.repeat(43), sourceQualifiedId: `${source.pluginId}/${source.localId}`,
        lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 1, configured: tracker.configured,
    }));
    let triage!: PluginTestkit;
    // The host's plugin registry: real opaque operations, with the descriptors that the testkit leaves out.
    const targetedContributions = { observeForSelf: () => ({
        readCurrent: async () => {
            const snapshot = triage.readTargetedContributionFixture(TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1);
            return { ...snapshot, contributions: snapshot.contributions.map(entry => {
                const declaration = [tracker.definition.manifest, PLUGIN_MANIFEST].find(({ id }) => id === entry.contributor.pluginId)
                    ?.contributes?.targetedPluginContributions?.find(({ id }) => id === entry.contributor.contributionId);
                return { ...entry, descriptor: TriageSourceDescriptorV1Schema.parse(declaration?.descriptor), surfaces: {} };
            }) };
        },
        dispose: () => {},
    }) } as unknown as PluginServices['targetedContributions'];
    triage = await createPluginTestkit({
        manifest: PLUGIN_MANIFEST,
        module: { ...TRIAGE_PLUGIN, activateAccount(api: PluginAccountApi) {
            TRIAGE_PLUGIN.activateAccount({ ...api, actions: { register: (id, handler, options) => api.actions.register(id,
                (input, context) => handler(input, { ...context, services: { ...context.services, targetedContributions } }), options) } });
        } },
        targetedContributionContributors: [contributor],
        services: {
            storage: { account: { collection: ({ id }: { id: string }) => id === CORPUS_SESSION_LINKS_COLLECTION_ID ? collections.sessionLinks
                : id === CORPUS_SOURCE_INSTANCES_COLLECTION_ID ? collections.sourceInstances : collections.userMarks } } as unknown as PluginServices['storage'],
            actions: { execute: taskAction } as unknown as PluginServices['actions'],
        },
    });
    onTestFinished(async () => { await triage.dispose(); await contributor.dispose(); });
    return { triage, writes: tracker.writes };
}

it.each([
    { press: 'save', afterCheck: 'copy', loseReply: false, scenario: 'Check a lost Save reply and explicitly send the copy' },
    { press: 'save', afterCheck: 'start', loseReply: false, scenario: 'Check a lost Save reply and explicitly Start' },
    { press: 'start', loseReply: false, scenario: 'Start and retry chat delivery' },
    { press: 'save', loseReply: true, scenario: 'Save Tasks and lose a tracker reply' },
])('makes one issue per saved part on the mounted card during $scenario', async ({ press, afterCheck, loseReply }) => {
    const { source, instanceId } = externalTaskSourceFixture;
    const copyErrors: unknown[] = [];
    let created = 0;
    let trackerCreates = 0;
    const copyRequests: unknown[] = [];
    const { triage, writes } = await connectTracker(async (actionId, input) => executeInternalTaskAction({
        actionId: actionId as TaskActionInput['actionId'], input, scope: { serverId, accountId: 'owner' },
        port: home.taskStore, requireCurrent() {}, createId: () => `created-${created++}`,
    }), () => ++trackerCreates >= 2 && loseReply ? 'uncertain' : undefined);
    const answers: unknown[] = [];
    replies.set(SESSION_RPC_METHODS.SESSION_PLAN_OFFER_RESPOND_V1, params => {
        if ((params as { decision: string }).decision === 'start') expect(writes).toEqual([]);
        answers.push(params);
        return { ok: true };
    });
    const home = await mountPlanSaveHome({ versioned: true });
    const serverId = home.offer.serverId!;
    await installShippedTriage(async input => {
        copyRequests.push(input);
        try {
            return await triage.invokeAction(copyAction.localId, input as Parameters<PluginTestkit['invokeAction']>[1], { surface: 'ui', agentCaller: false, authority: 'present_user' });
        } catch (error) {
            copyErrors.push(error);
            throw error;
        }
    });
    onTestFinished(registerCurrentUiContextActionPort((invocationSurface, hostAction) =>
        createCurrentUiContextVoiceToolPort({ invocationSurface, hostAction, readProjection: readCurrentAppShellPluginUiProjection, readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} } })));

    const plan = { summary: 'Open the shop', sections: [], tasks: [{ id: 'build', title: 'Build the shop page' }] };
    const offer = { offerId: 'shop-offer', mode: 'wait', held: true, status: 'waiting' } as const;
    const agentState = AgentStateSchema.parse({ controlledByUser: false, waitingSessionPlanOfferV1: { createdAt: 2, offer: { ...offer,
        plan: { ...plan, trackerDestination: { source, sourceInstanceId: instanceId, kindId: 'issue' } } } } });
    const session = createSessionFixture({ id: 'lead', serverId, active: true, agentState });
    storage.getState().applySessions([session]);
    const navigate = vi.fn<(href: string) => void>();
    const transcript = createTestSessionTranscriptSource({
        serverId, sessionId: 'lead', agentState, navigate, interaction: deriveTranscriptInteractionFromSession(session),
        actions: { respondToPermission: async () => {}, answerUserAction: async () => {}, abort: async () => {}, submitMessage: async () => {} },
    });
    const target = { kind: 'app' } as const;
    const pluginId = TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1;
    const localId = 'tasks';
    const rendererId = 'tasks';
    const binding = normalizePluginUiDestinationBindingV1({ pluginId, destinationId: localId, rendererId, container: 'appPage', target });
    if (!binding) throw new Error('Expected the Tasks app page');
    const pages = resolvePluginPages({ target, placements: [{
        id: `surfacePlacement:${pluginId}:${localId}`, pluginId, occurrenceId: 'tasks-occurrence',
        contributionKind: 'surfacePlacement', descriptorId: localId, binding, target: binding.target,
        renderer: { kind: 'reactNative', contributionId: rendererId },
        display: { developerFallback: 'Tasks' }, headerActions: [],
        availability: { state: 'available', reason: 'available', diagnostics: [] },
        hostOrigin: { serverId, machineId: 'machine-1', phase: 'current', interactionEnabled: true, executionOrigin: null },
    }] });
    let launched: ReturnType<typeof usePluginPageLaunch> = null;
    function JobPage({ subPath }: { subPath: string }) {
        launched = usePluginPageLaunch({ pluginId, localId, subPath });
        return null;
    }
    const card = (work: PresentedSessionTaskItems | null, jobPath?: string) =>
        <PluginPageLaunchInputScope target={target} pages={pages} pluginUiProjection={null}><ModalProvider>
        <PresentedSessionTaskItemsContext.Provider value={work}>
            <SessionPlanOfferMessageCard offer={{ ...offer, plan }} sessionId="lead" serverId={serverId} canSendMessages />
        </PresentedSessionTaskItemsContext.Provider>
        {jobPath && <JobPage subPath={jobPath} />}
    </ModalProvider></PluginPageLaunchInputScope>;
    const readWork = async (): Promise<PresentedSessionTaskItems> => {
        const scope = { accountId: 'owner', serverId };
        const items = new Map<string, PluginWorkItemV1>();
        const refs: BoardItemRefV1[] = [];
        const ref = (id: string): BoardItemRefV1 => ({ kind: 'task', pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, qualifiedId: { id, serverId } });
        for (const { key, value, version } of await home.taskStore.list()) {
            if (key === 'todo.index') continue;
            const task = TodoItemV1StoredSchema.parse(value);
            const taskRef = ref(task.id);
            refs.push(taskRef);
            const sourceItemId = task.about && buildTriageEntryRouteSegmentV1(task.about);
            const { initialTask } = externalTaskSourceFixture;
            if (sourceItemId !== undefined) items.set(buildWorkBoardItemKeyV1(ref(sourceItemId)), {
                title: initialTask.snapshot.title, category: null, linkedSessions: [],
                source: { tracker: 'Example source', url: initialTask.locator.webUrl },
            });
            items.set(buildWorkBoardItemKeyV1(taskRef), {
                title: task.title, category: null, linkedSessions: [],
                task: { address: { ownerAccountId: scope.accountId, taskId: task.id }, version,
                    group: task.group, parent: task.parentId ? { itemId: task.parentId, title: 'Build the shop page' } : undefined,
                    sourceItemId, trackerCopyAttempt: task.trackerCopyAttempt, creationIntent: task.creationIntent },
            });
        }
        return { scope, sessionId: 'lead', links: [], items: { refs, linkedRefs: refs, items, complete: true, settled: true } };
    };
    const screen = await renderWithSessionTranscriptSource(card(null), { ...transcript, kind: 'app' });
    await vi.waitFor(() => expect(screen.findByTestId('plan-card-tracker')).toBeTruthy());
    expect(writes).toEqual([]);

    if (afterCheck) home.onNextWrite(() => { throw new TypeError('Save reply lost after commit'); });
    await screen.pressByTestIdAsync(`plan-card-${press}`);

    if (afterCheck) {
        await vi.waitFor(() => expect(screen.findByTestId('plan-task-save-check')).toBeTruthy());
        const committed = await home.taskStore.list();
        expect(committed.filter(({ key }) => key !== 'todo.index').map(({ value }) => value.creationIntent))
            .toEqual(['tracker_copy', 'tracker_copy']);
        const writesBeforeCheck = home.writes;
        expect(writesBeforeCheck).toBe(1);

        await screen.pressByTestIdAsync('plan-task-save-check');
        await vi.waitFor(() => expect(screen.findByTestId('plan-task-save-open')).toBeTruthy());
        expect(copyRequests).toEqual([]);
        expect(writes).toEqual([]);
        expect(answers).toEqual([]);
        expect(home.chatWrites).toHaveLength(0);
        expect(home.writes).toBe(writesBeforeCheck);
        expect(await home.taskStore.list()).toEqual(committed);

        const work = await readWork();
        if (afterCheck === 'copy') {
            await screen.pressByTestIdAsync('plan-task-save-open');
            const href = navigate.mock.calls[0]?.[0];
            const route = href && parsePluginAppPageRoutePath(href);
            if (!route) throw new Error('Expected Open Saved Tasks to go to its job page');
            const jobTaskId = committed.find(({ value }) => value.group === true)?.value.id;
            expect(typeof jobTaskId).toBe('string');
            await screen.update(card(work, route.subPath));
            expect(launched).toMatchObject({ input: { savedPlanTrackerCopy: { jobTaskId, destination: {
                source, sourceInstanceId: instanceId, kindId: 'issue',
            } } } });
        } else await screen.update(card(work));
        await vi.waitFor(() => expect(screen.findByTestId('plan-card-tracker-unsent-send')).toBeTruthy());
        await screen.pressByTestIdAsync(afterCheck === 'copy' ? 'plan-card-tracker-unsent-send' : 'plan-card-start');
    }

    await vi.waitFor(async () => {
        expect(copyErrors).toEqual([]);
        const saved = (await home.taskStore.list()).filter(({ key }) => key !== 'todo.index');
        expect(saved).toHaveLength(2);
        if (loseReply) {
            expect(saved.map(({ value }) => value)).toEqual(expect.arrayContaining([
                expect.objectContaining({ about: expect.objectContaining({ source, kindId: 'issue' }) }),
                expect.objectContaining({ title: 'Build the shop page', trackerCopyAttempt: expect.objectContaining({ source, kindId: 'issue' }) }),
            ]));
        } else {
            for (const { value } of saved) expect(value).toMatchObject({ about: { source, kindId: 'issue' } });
            expect(new Set(saved.map(({ value }) => JSON.stringify(value.about))).size).toBe(2);
        }
    });
    // The stand-in tracker got exactly one Create for the job and one for its part.
    expect(writes.map(({ role }) => role)).toEqual(['create', 'create']);
    expect(writes.map(({ input }) => input)).toEqual(expect.arrayContaining([
        expect.objectContaining({ fields: expect.objectContaining({ title: 'Build the shop page' }) }),
    ]));
    if (loseReply) {
        await screen.update(card(await readWork()));
        const notice = 'plan-card-tracker-unknown';
        await vi.waitFor(() => expect(screen.findByTestId(notice)).toBeTruthy());
        const send = screen.findByTestId(`${notice}-send`);
        if (send) {
            await screen.pressByTestIdAsync(`${notice}-send`);
            await vi.waitFor(() => expect(writes.length).toBeGreaterThan(2));
        }
        expect(writes).toHaveLength(2);
        expect(send === null).toBe(true);
        expect(screen.findByTestId(notice)).toBeTruthy();
        expect(screen.findByTestId(`${notice}-open`)).toBeTruthy();
        return;
    }
    if (afterCheck === 'copy') {
        expect(copyRequests).toHaveLength(1);
        expect(answers).toEqual([]);
        await screen.unmount();
        const reopened = await renderWithSessionTranscriptSource(card(await readWork()), { ...transcript, kind: 'app' });
        await vi.waitFor(() => expect(reopened.getTextContent()).toContain(t('session.planOutput.trackerMade', {
            made: 2, total: 2, place: source.pluginId,
        })));
        expect(reopened.findByTestId('plan-card-tracker-unsent-send')).toBeNull();
        expect(writes).toHaveLength(2);
        return;
    }
    expect(answers).toEqual([
        { offerId: 'shop-offer', decision: 'check_start', responseId: expect.any(String) },
        { ...answers[0] as object, decision: 'start' },
    ]);

    // This Home takes no message for the chat, so the card offers Retry. That sends the message again, not the issues.
    await vi.waitFor(() => expect(screen.findByTestId('plan-card-retry')).toBeTruthy());
    await screen.pressByTestIdAsync('plan-card-retry');
    await vi.waitFor(() => expect(screen.findByTestId('plan-card-retry')).toBeTruthy());
    expect(writes).toHaveLength(2);
});

it.each([
    { errorCode: 'plan_offer_response_invalid', error: 'plan_offer_response_invalid', expected: t('session.planOutput.failedToAdopt') },
    { errorCode: 'plan_offer_response_invalid', error: 'The plan is missing its start instructions.', expected: 'The plan is missing its start instructions.' },
    { errorCode: 'held_by_person', error: 'held_by_person', expected: t('session.planOutput.failedToAdopt') },
    { errorCode: 'held_by_person', error: 'The lead is editing the plan.', expected: 'The lead is editing the plan.' },
])('shows a person-facing sentence when the source refuses Start ($error)', async ({ errorCode, error, expected }) => {
    replies.set(SESSION_RPC_METHODS.SESSION_PLAN_OFFER_RESPOND_V1, () => ({ errorCode, error }));
    const home = await mountPlanSaveHome({ versioned: true });
    const screen = await renderOffer(home);
    await screen.pressByTestIdAsync('plan-card-start');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(expected));
    expect(screen.getTextContent()).not.toContain(errorCode);
});

async function renderOffer(
    home: Awaited<ReturnType<typeof mountPlanSaveHome>>,
    plan: ReturnType<typeof SessionPlanOfferInputV1Schema.parse>['plan'] = {
        summary: 'Open the shop', sections: [], tasks: [{ id: 'build', title: 'Build the shop page' }],
    },
    answer: Pick<SessionPlanOfferV1, 'status' | 'responseId' | 'revisesOfferId'> = { status: 'waiting' },
    access = createSessionAccessFixture(),
    { waitForStart = true, offerId = 'shop-work' } = {},
) {
    const canSendMessages = access.capabilities.submitAgentInput;
    const serverId = home.offer.serverId!;
    const offer: SessionPlanOfferV1 = { offerId, mode: 'wait', held: true, plan, ...answer };
    const agentState = AgentStateSchema.parse({ controlledByUser: false, waitingSessionPlanOfferV1: { createdAt: 2, offer } });
    const session = createSessionFixture({ id: 'lead', serverId, active: true, agentState, access });
    storage.getState().applySessions([session]);
    const transcript = createTestSessionTranscriptSource({
        serverId, sessionId: 'lead', agentState, navigate: vi.fn(), interaction: deriveTranscriptInteractionFromSession(session),
    });
    const screen = await renderWithSessionTranscriptSource(<ModalProvider>
        <SessionPlanOfferMessageCard offer={offer} sessionId="lead" serverId={serverId} canSendMessages={canSendMessages} />
    </ModalProvider>, { ...transcript, kind: 'app' });
    if (waitForStart && answer.status === 'waiting' && canSendMessages && (!plan.sharedWorkflow || access.level === 'owner')) await vi.waitFor(() => expect(screen.findByTestId('plan-card-start')).toBeTruthy());
    return screen;
}

it('explains an unconfirmed save once when Start cannot save the Tasks', async () => {
    replies.set(SESSION_RPC_METHODS.SESSION_PLAN_OFFER_RESPOND_V1, () => ({ ok: true }));
    const home = await mountPlanSaveHome({ versioned: true });
    home.onNextWrite(() => { throw new TypeError('Connection lost before the save receipt'); });
    const screen = await renderOffer(home);
    await screen.pressByTestIdAsync('plan-card-start');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('session.planOutput.saveUnsureDetail')));
    const heading = t('session.planOutput.saveUnsure');
    expect(screen.getTextContent().split(heading)).toHaveLength(2);
    expect(home.writes).toBe(1);
});

it('says the Tasks are saved when Start cannot confirm the lead Take', async () => {
    const responses: unknown[] = [];
    replies.set(SESSION_RPC_METHODS.SESSION_PLAN_OFFER_RESPOND_V1, params => {
        responses.push(params);
        return { ok: true };
    });
    const home = await mountPlanSaveHome({ versioned: true });
    home.loseNextTakeReply();
    const screen = await renderOffer(home);
    await screen.pressByTestIdAsync('plan-card-start');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('session.planOutput.tasksSavedSentence', { count: 1 })));
    expect(screen.getTextContent()).toContain(t('session.planOutput.tasksUnavailable'));
    expect(screen.getTextContent()).not.toContain(t('session.planOutput.saveUnsureDetail'));
    expect(home.writes).toBe(1);
    expect(responses).toEqual([expect.objectContaining({ decision: 'check_start' })]);

    await screen.pressByTestIdAsync('plan-task-save-check');
    expect(screen.getTextContent()).toContain(t('session.planOutput.tasksSavedSentence', { count: 1 }));
    expect(screen.getTextContent()).not.toContain(t('session.planOutput.saveUnsureDetail'));

    home.restoreTakeRead();
    await screen.pressByTestIdAsync('plan-task-save-check');
    await vi.waitFor(() => expect(screen.findByTestId('plan-task-save-check')).toBeNull());
    expect(home.writes).toBe(1);
    expect(responses).toEqual([expect.objectContaining({ decision: 'check_start' })]);
});

it('starts the card and full-editor edits with the offered conditions, plugin options and saved Tasks', async () => {
    const starts: ReturnType<typeof WorkflowRunStartRequestV1Schema.parse>[] = [];
    let removed = false;
    let admittedRun: ReturnType<typeof createWorkflowRunSummaryFixture> | undefined;
    const runReads: { accountId: string | null; runId: unknown }[] = [];
    const execution = await createExternalActionAccountHttpBoundary({
        serverUrl: 'https://plan-save.test', serverIdentityId: 'srv_plan_save', accountId: 'owner',
        machineId: 'origin-computer', sessionId: 'lead', actionId: 'workflow.run.start', tokenEpoch: 0,
        execute: (input, { target }) => {
            expect(target).toMatchObject({ machineId: 'origin-computer',
                project: { machineId: 'origin-computer', directory: '/origin/project' } });
            const start = WorkflowRunStartRequestV1Schema.parse(input);
            starts.push(start);
            admittedRun = createWorkflowRunSummaryFixture({
                id: start.runId, ownerAccountId: 'owner', origin: { kind: 'direct', originSessionId: 'lead' },
            });
            return { admission: 'created', run: admittedRun };
        },
    });
    const origin = createSessionFixture({ id: 'lead' });
    const home = await mountPlanSaveHome({ versioned: true, readSession: async () => Response.json(createPlainSessionByIdResponseFixture({
        ...origin, metadata: { ...origin.metadata!, machineId: 'origin-computer', path: '/origin/project' },
    })), route: async ({ url, method, headers, body, accountId }) => {
        if (url.pathname === '/v1/features') {
            return Response.json(createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true } } }));
        }
        if (url.pathname === '/v1/machines/read-batch') {
            return createMachineReadBatchResponseFixture(body,
                id => id === execution.machine.id ? execution.projectMachineRow({ headers }) : null);
        }
        if (url.pathname === '/v3/automations/runs/workflow-storage'
            && body && typeof body === 'object' && 'operation' in body && body.operation === 'get' && 'runId' in body) {
            runReads.push({ accountId, runId: body.runId });
            if (accountId === 'owner' && !removed && admittedRun && admittedRun.id === body.runId) {
                const run = admittedRun;
                const fixture = await createWorkflowRunListStorageFixture({
                    runs: [run],
                    definition: createWorkflowDefinitionFixture({
                        blocks: [{ kind: 'wait', id: 'open', document: { text: 'Open the shop', references: [], attachments: [] } }],
                    }),
                });
                return Response.json({ run, acceptedEnvelope: fixture.acceptedEnvelopesByRunId[run.id],
                    keyCensus: fixture.keyCensusByRunId[run.id], checkpointEnvelope: null, resultEnvelope: null });
            }
            return Response.json({ error: 'run_not_found' }, { status: 404 });
        }
        return await execution.handle(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }) ?? undefined;
    } });
    const machine = execution.machineProjection;
    storage.setState({ machines: { [machine.id]: machine }, machineListByServerId: { [home.offer.serverId!]: [machine] } });
    const answers: unknown[] = [];
    replies.set(SESSION_RPC_METHODS.SESSION_PLAN_OFFER_RESPOND_V1, params => {
        answers.push(params);
        return { ok: true };
    });

    const pieces = Array.from({ length: 8 }, (_, index) => ({ id: `part-${index + 1}`, title: `Part ${index + 1}` }));
    const plugin = { kind: 'action', id: 'plugin', actionId: 'plugin:example/check', input: {
        options: { kind: 'literal', value: { checks: { strict: true, exclude: ['fixtures'] } } },
    } };
    const plan = SessionPlanOfferInputV1Schema.parse({ mode: 'wait', plan: {
        summary: 'Repair the parts', sections: [], tasks: pieces, sharedWorkflow: {
            version: 1, inputs: [{ name: 'pieces', valueType: 'json', required: false, default: pieces }], defaults: {},
            blocks: [{ kind: 'loop', id: 'pieces', repetition: {
                kind: 'items', items: { kind: 'input', name: 'pieces' }, execution: 'sequential', failurePolicy: 'fail_stop',
            }, body: [
                { kind: 'group', id: 'test', name: 'Test', body: [plugin] },
                { kind: 'step', id: 'review', name: 'Second look', document: { text: 'Review the patch', references: [], attachments: [] },
                    input: [], result: { kind: 'text' }, onlyWhen: { kind: 'any', conditions: ['part-2', 'part-7'].map(value => ({
                        kind: 'compare', operator: 'eq', left: { kind: 'item', field: 'value', path: ['id'] }, right: { kind: 'literal', value },
                    })) } },
            ] }, { kind: 'group', id: 'publish', name: 'Publish', body: [{ ...plugin, id: 'publish-action' }] }],
        },
    } }).plan;
    const screen = await renderOffer(home, plan);
    const card = () => (screen.findByType(PlanCard).props as React.ComponentProps<typeof PlanCard>).model.sharedWorkflow!;
    expect.soft((screen.findByType(PlanCard).props as React.ComponentProps<typeof PlanCard>).model.renderStepAgentPicker).toBeUndefined();
    expect(card().rows[1]?.when).toEqual({ kind: 'pieces', pieces: [pieces[1], pieces[6]] });
    await act(async () => card().onEdit?.({ kind: 'rename', blockId: 'test', name: 'Test fixtures' }));
    push.mockClear();
    await act(async () => card().onOpenAsWorkflow?.());
    const route = push.mock.lastCall?.[0];
    const definitionDraftSeedId: string = route.params.definitionDraftSeedId;
    const editor = await renderScreen(<AppPaneProvider><ModalProvider>
        <WorkflowEditorHostScreen source={{ kind: 'new', definitionDraftSeedId }} />
    </ModalProvider></AppPaneProvider>);
    const body = () => editor.findByType(WorkflowEditorBody).props as React.ComponentProps<typeof WorkflowEditorBody>;
    await vi.waitFor(() => expect(body().draftStore.get().blocks[0]).toMatchObject({ body: [{ name: 'Test fixtures' }, { name: 'Second look' }] }));
    await act(async () => body().onChange(setWorkflowBlockName(body().draftStore.get(), 'review', 'Check again')));
    await act(async () => body().onChange(setWorkflowBlockName(body().draftStore.get(), 'publish', 'Publish the result')));
    expect(getActiveUnsavedChangesGuard()?.isDirtyRef.current ?? false).toBe(false);
    await editor.unmount();
    expect(card().rows.map(({ name }) => name)).toEqual(['Test fixtures', 'Check again']);
    expect(card().after.map(({ name }) => name)).toEqual(['Publish the result']);
    expect(starts).toHaveLength(0);

    await screen.unmount();
    const revision = await renderOffer(home, plan, { status: 'waiting', revisesOfferId: 'shop-work' }, undefined, { offerId: 'shop-work-next' });
    const revisedWorkflow = (revision.findByType(PlanCard).props as React.ComponentProps<typeof PlanCard>).model.sharedWorkflow!;
    expect.soft(revisedWorkflow.rows.map(({ name }) => name)).toEqual(['Test', 'Second look']);
    await revision.unmount();
    const reopened = await renderOffer(home, plan);
    const reopenedWorkflow = (reopened.findByType(PlanCard).props as React.ComponentProps<typeof PlanCard>).model.sharedWorkflow!;
    expect.soft(reopenedWorkflow.rows.map(({ name }) => name)).toEqual(['Test fixtures', 'Check again']);
    expect.soft(reopenedWorkflow.after.map(({ name }) => name)).toEqual(['Publish the result']);
    await reopened.pressByTestIdAsync('plan-card-start');
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    expect.soft(starts[0]?.metadata).toEqual({ title: 'Repair the parts' });
    expect(starts[0]?.onComplete).toEqual({ kind: 'originating_session' });
    expect(starts[0]?.source).toMatchObject({ kind: 'inline', definition: { blocks: [{ body: [
        { name: 'Test fixtures', body: [plugin] },
        { name: 'Check again', onlyWhen: { kind: 'any', conditions: [
            { right: { value: 'part-2' } }, { right: { value: 'part-7' } },
        ] } },
    ] }, { id: 'publish', name: 'Publish the result' }] } });
    const runPieces = starts[0]?.inputs?.pieces;
    expect(runPieces).toEqual(pieces.map(piece => ({ ...piece, task: { taskId: expect.any(String) } })));
    if (!Array.isArray(runPieces)) throw new Error('Expected the offered pieces as Run inputs');
    for (const piece of runPieces) {
        if (!isJsonObject(piece) || !isJsonObject(piece.task) || typeof piece.task.taskId !== 'string') {
            throw new Error('Expected a saved Task link for each piece');
        }
        expect(home.task(piece.task.taskId).title).toEqual(piece.title);
    }

    const run = admittedRun;
    if (!run) throw new Error('Expected the Home to create the Run');
    expect(run.ownerAccountId).toBe('owner');
    await vi.waitFor(() => expect(answers).toContainEqual(expect.objectContaining({ decision: 'start', responseId: run.id })));
    const settled = { status: 'started', responseId: run.id } as const;
    await reopened.unmount();
    const ownerCard = await renderOffer(home, plan, settled);
    await vi.waitFor(() => expect(ownerCard.findByTestId('plan-card-shared-open-run')).toBeTruthy());
    await ownerCard.unmount();

    await home.switchAccount('another-account');
    const guestWaiting = await renderOffer(home, plan, { status: 'waiting' }, createSessionAccessFixture('edit'));
    await vi.waitFor(() => expect(guestWaiting.findByTestId('plan-card-shared-open-workflow')).toBeTruthy());
    expect.soft(Boolean(guestWaiting.findByTestId('plan-card-start'))).toBe(false);
    await guestWaiting.unmount();
    for (const [index, access] of (['edit', 'view'] as const).entries()) {
        const recipient = await renderOffer(home, plan, settled, createSessionAccessFixture(access));
        await vi.waitFor(() => expect(runReads.filter(read => read.accountId === 'another-account')).toEqual(
            Array.from({ length: index + 1 }, () => ({ accountId: 'another-account', runId: run.id })),
        ));
        await expectMissingRun(recipient, access === 'edit');
        await recipient.unmount();
    }

    removed = true;
    await home.switchAccount('owner');
    const afterRemoval = await renderOffer(home, plan, settled);
    await expectMissingRun(afterRemoval, true);
    expect(starts).toHaveLength(1);
    expect(answers).toHaveLength(2);
});

const missingRunMessage = "Its Run can't be found here. It may have been deleted, or it never started.";

async function expectMissingRun(screen: Awaited<ReturnType<typeof renderOffer>>, canUseAgain: boolean) {
    await vi.waitFor(() => {
        expect(screen.getTextContent()).toContain(missingRunMessage);
        expect(screen.findByTestId('plan-card-retry')).toBeNull();
        expect(screen.findByTestId('plan-card-shared-open-run')).toBeNull();
        expect(Boolean(screen.findByTestId('plan-card-shared-use-again'))).toBe(canUseAgain);
    });
}

const responseId = '874dd532-c185-4832-87a2-184988343ca2';
const answeredWorkflow = SessionPlanOfferInputV1Schema.parse({ mode: 'wait', plan: {
    summary: 'Open the shop', sections: [], sharedWorkflow: { version: 1, inputs: [], defaults: {}, blocks: [
        { kind: 'step', id: 'open', name: 'Open up', document: { text: 'Open the shop', references: [], attachments: [] },
            input: [], result: { kind: 'text' } },
    ] },
} }).plan;

it.each([
    { answer: 'found', status: 200, canSend: false, state: 'started', open: true },
    { answer: 'run_access_denied', status: 403, canSend: false, state: 'started', open: false },
    { answer: 'history_not_readable', status: 503, canSend: false, state: 'started', open: false },
    { answer: 'encryption_setup_required', status: 503, canSend: false, state: 'started', open: false },
    { answer: 'storage_unavailable', status: 503, canSend: true, state: 'notSent', open: false, words: 'session.askRecord.unsure' },
] as const)('reads $answer for an already answered Workflow offer on a fresh card', async ({ answer, status, canSend, state, open, ...expected }) => {
    const run = createWorkflowRunSummaryFixture({ id: responseId, ownerAccountId: 'owner', machineId: 'machine-1',
        origin: { kind: 'direct', originSessionId: 'lead' } });
    const fixture = answer === 'found' ? await createWorkflowRunListStorageFixture({
        runs: [run],
        definition: createWorkflowDefinitionFixture({
            blocks: [{ kind: 'wait', id: 'open', document: { text: 'Open the shop', references: [], attachments: [] } }],
        }),
    }) : undefined;
    const runReads: unknown[] = [];
    const home = await mountPlanSaveHome({ route: async ({ url, body }) => {
        if (url.pathname === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true } } }));
        if (url.pathname !== '/v3/automations/runs/workflow-storage' || !body || typeof body !== 'object' || !('operation' in body) || body.operation !== 'get' || !('runId' in body)) return;
        runReads.push(body.runId);
        return fixture ? Response.json({ run, acceptedEnvelope: fixture.acceptedEnvelopesByRunId[responseId],
            keyCensus: fixture.keyCensusByRunId[responseId], checkpointEnvelope: null, resultEnvelope: null })
            : Response.json({ error: answer }, { status });
    } });
    const screen = await renderOffer(home, answeredWorkflow, {
        status: 'started', responseId,
    }, createSessionAccessFixture(canSend ? 'owner' : 'view'));
    await vi.waitFor(() => expect(runReads).toEqual([responseId]));
    const card = () => (screen.findByType(PlanCard).props as React.ComponentProps<typeof PlanCard>).model;
    await vi.waitFor(() => expect(card().state.kind).toBe(state));
    if (expected.words !== undefined) expect(screen.getTextContent()).toContain(t(expected.words));
    expect(Boolean(screen.findByTestId('plan-card-shared-open-run'))).toBe(open);
    if (open) {
        push.mockClear();
        await screen.pressByTestIdAsync('plan-card-shared-open-run');
        expect(push).toHaveBeenLastCalledWith(`/workflows/runs/${responseId}?serverId=${home.offer.serverId}`);
    }
});

it('shows a missing Run for a historical answered offer', async () => {
    const runReads: unknown[] = [];
    const home = await mountPlanSaveHome({ route: async ({ url, body }) => {
        if (url.pathname === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true } } }));
        if (url.pathname === '/v3/automations/runs/workflow-storage' && body && typeof body === 'object'
            && 'operation' in body && body.operation === 'get' && 'runId' in body) {
            runReads.push(body.runId);
            return Response.json({ error: 'run_not_found' }, { status: 404 });
        }
    } });
    const fresh = await renderOffer(home, answeredWorkflow, {
        status: 'started', responseId,
    });
    await expectMissingRun(fresh, true);
    expect(runReads).toEqual([responseId]);
});

async function mountSharedStartHome() {
    const attempts: ReturnType<typeof WorkflowRunStartRequestV1Schema.parse>[] = [];
    const readIds: unknown[] = [];
    const breaks = { beforeAdmission: false, beforeAnswer: false, refuse: false, hideRun: false };
    const stopIds: unknown[] = [];
    let beforeAnswer: (() => Promise<void>) | undefined;
    let beforeAdmission: (() => Promise<void>) | undefined;
    const accepted = new Map<string, {
        request: ReturnType<typeof WorkflowRunStartRequestV1Schema.parse>;
        run: ReturnType<typeof createWorkflowRunSummaryFixture>;
    }>();
    const conflict = Symbol('admission conflict');
    const refused = Symbol('admission refusal');
    const actions = await createExternalActionAccountHttpBoundary({
        serverUrl: 'https://plan-save.test', serverIdentityId: 'srv_plan_save', accountId: 'owner',
        machineId: 'machine-1', sessionId: 'lead', actionId: 'workflow.run.start', tokenEpoch: 0,
        failure: result => result === conflict
            ? { errorCode: 'currentness_conflict', error: 'currentness_conflict', effectAttempted: false }
            : result === refused ? { errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false } : null,
        execute: async input => {
            const request = WorkflowRunStartRequestV1Schema.parse(input);
            attempts.push(request);
            await beforeAdmission?.();
            if (breaks.refuse) return refused;
            const first = accepted.get(request.runId);
            if (first) {
                breaks.hideRun = false;
                return JSON.stringify(first.request) === JSON.stringify(request)
                    ? { admission: 'existing', run: first.run } : conflict;
            }
            const run = createWorkflowRunSummaryFixture({
                id: request.runId, ownerAccountId: 'owner', origin: { kind: 'direct', originSessionId: 'lead' },
            });
            accepted.set(run.id, { request, run });
            return { admission: 'created', run };
        },
    });
    let cutStarts = 0;
    const home = await mountPlanSaveHome({ versioned: true, route: async ({ url, method, headers, body }) => {
        if (url.pathname === '/v1/features') {
            return Response.json(createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true } } }));
        }
        if (url.pathname === '/v1/machines/read-batch') {
            return createMachineReadBatchResponseFixture(body,
                id => id === actions.machine.id ? actions.projectMachineRow({ headers }) : null);
        }
        if (url.pathname === '/v1/actions/workflow.run.start' && breaks.beforeAdmission) {
            cutStarts += 1;
            throw new TypeError('Connection closed');
        }
        if (url.pathname === '/v3/automations/runs/workflow-storage' && body && typeof body === 'object' && 'operation' in body && 'runId' in body) {
            const found = typeof body.runId === 'string' ? accepted.get(body.runId) : undefined;
            if (body.operation === 'cancel') {
                stopIds.push(body.runId);
                if (!found) return Response.json({ error: 'run_not_found' }, { status: 404 });
                expect(body).toMatchObject({ expectedRevision: found.run.revision });
                return Response.json({ run: { ...found.run, state: 'cancelled', revision: found.run.revision + 1 },
                    intent: 'cancel_requested' });
            }
            if (body.operation !== 'get') return;
            readIds.push(body.runId);
            if (!found || breaks.hideRun) return Response.json({ error: 'run_not_found' }, { status: 404 });
            const { run } = found;
            const fixture = await createWorkflowRunListStorageFixture({
                runs: [run],
                definition: createWorkflowDefinitionFixture({
                    blocks: [{ kind: 'wait', id: 'open', document: { text: 'Open the shop', references: [], attachments: [] } }],
                }),
            });
            return Response.json({ run, acceptedEnvelope: fixture.acceptedEnvelopesByRunId[run.id],
                keyCensus: fixture.keyCensusByRunId[run.id], checkpointEnvelope: null, resultEnvelope: null });
        }
        return await actions.handle(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }) ?? undefined;
    } });
    const machine = actions.machineProjection;
    storage.setState({ machines: { [machine.id]: machine }, machineListByServerId: { [home.offer.serverId!]: [machine] } });
    const answers: unknown[] = [];
    const plan = SessionPlanOfferInputV1Schema.parse({ mode: 'wait', plan: {
        ...answeredWorkflow, tasks: [{ id: 'open', title: 'Open' }],
        sharedWorkflow: { ...answeredWorkflow.sharedWorkflow,
            inputs: [{ name: 'pieces', valueType: 'json', required: false, default: [{ id: 'open', title: 'Open' }] }],
        },
    } }).plan;
    const sessionId = 'lead';
    const offerId = 'shop-work';
    let transcriptAnswer: unknown;
    const owner = createMutableApiSessionClientFixture({
        sessionId, serverBinding: { serverId: home.offer.serverId!, serverUrl: 'https://plan-save.test' },
        agentState: AgentStateSchema.parse({ controlledByUser: false, waitingSessionPlanOfferV1: {
            createdAt: 2, offer: { offerId, mode: 'wait', held: true, plan, status: 'waiting' },
        } }),
        overrides: {
            rpcHandlerManager: createRpcHandlerManager({ scopeKind: 'session', scopePrefix: sessionId, encryptionMode: 'plain' }),
            enqueueAgentMessageCommitted: async (_provider: string, _body: ACPMessageData, options: CommittedTranscriptMessageOptions) => {
                const meta = options?.meta?.happier;
                transcriptAnswer = meta && typeof meta === 'object' && 'payload' in meta ? meta.payload : undefined;
                return { persisted: true, delivered: true };
            },
        },
    });
    const handler = new PlanOfferOwner(owner);
    onTestFinished(async () => { await handler.reset(); await owner.close(); });
    const method = SESSION_RPC_METHODS.SESSION_PLAN_OFFER_RESPOND_V1;
    const respond = (params: ReturnType<typeof SessionPlanOfferResponseV1Schema.parse>) => owner.rpcHandlerManager.handleRequest({
        method: `${sessionId}:${method}`, params, actingAccountId: 'owner', callerAuthority: 'present_user',
        authorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' },
    }, undefined, 'authenticated_home_socket');
    replies.set(method, async input => {
        const response = SessionPlanOfferResponseV1Schema.parse(input);
        if (response.decision === 'start') {
            answers.push(response);
            await beforeAnswer?.();
            if (breaks.beforeAnswer) throw new Error('Connection closed');
        }
        return await respond(response);
    });
    const answer = () => {
        const stored = owner.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer;
        if (!stored) throw new Error('Expected the offer at its owner');
        return { status: stored.status, ...(stored.responseId ? { responseId: stored.responseId } : {}) };
    };
    const reopen = async (restart = true) => {
        if (restart) {
            await home.switchAccount('another-account');
            await home.switchAccount('owner');
            storage.setState({ workflowRunsById: {}, workflowRunDetailsById: {} });
        }
        return await renderOffer(home, plan, answer(), undefined, { waitForStart: false });
    };
    return {
        accepted, answers, attempts, breaks, home, plan, readIds, reopen, answer, stopIds,
        transcriptAnswer: () => transcriptAnswer, cutStarts: () => cutStarts,
        interceptAnswer: (intercept: () => Promise<void>) => { beforeAnswer = intercept; },
        interceptAdmission: (intercept: () => Promise<void>) => { beforeAdmission = intercept; },
        compete: (decision: 'decline' | 'change') => respond({ offerId, decision }),
    };
}

it('keeps the offer waiting when the connection cuts before Run admission', async () => {
    const test = await mountSharedStartHome();
    test.breaks.beforeAdmission = true;
    const original = await renderOffer(test.home, test.plan);
    await original.pressByTestIdAsync('plan-card-start');
    await vi.waitFor(() => expect(test.cutStarts()).toBeGreaterThan(0));
    expect(test.accepted.size).toBe(0);
    expect(test.answer()).toEqual({ status: 'waiting' });
    expect(test.answers).toEqual([]);
    await original.unmount();

    const fresh = await test.reopen();
    await vi.waitFor(() => expect(fresh.findByTestId('plan-card-start')).toBeTruthy());
    expect(fresh.findByTestId('plan-card-shared-open-run')).toBeNull();
});

it.each([true, false])('answers a waiting offer after reopening the admitted Run (cold Account: %s)', async restart => {
    const test = await mountSharedStartHome();
    test.breaks.beforeAnswer = true;
    const original = await renderOffer(test.home, test.plan);
    await original.pressByTestIdAsync('plan-card-start');
    await vi.waitFor(() => expect(test.answers).toHaveLength(1));
    expect(test.answer()).toEqual({ status: 'waiting' });
    expect(test.accepted.size).toBe(1);
    const [runId] = test.accepted.keys();
    await original.unmount();

    test.breaks.beforeAnswer = false;
    const fresh = await test.reopen(restart);
    await vi.waitFor(() => {
        expect(fresh.findByTestId('plan-card-shared-open-run')).toBeTruthy();
        expect(test.answer()).toEqual({ status: 'started', responseId: runId });
    });
    if (restart) expect(test.readIds).toContain(runId);
    expect(test.stopIds).toEqual([]);
    expect(test.transcriptAnswer()).toMatchObject({ status: 'started', responseId: runId });
    expect(test.attempts).toHaveLength(1);
    expect(test.answers).toEqual([
        { offerId: 'shop-work', decision: 'start', responseId: runId },
        { offerId: 'shop-work', decision: 'start', responseId: runId },
    ]);
});


it('rejoins the already admitted Run when another window presses Start', async () => {
    const test = await mountSharedStartHome();
    const admitted = createDeferred<void>();
    test.interceptAdmission(() => admitted.promise);
    const first = await renderOffer(test.home, test.plan);
    const second = await renderOffer(test.home, test.plan);
    const pressing = first.pressByTestIdAsync('plan-card-start');
    await vi.waitFor(() => expect(test.attempts).toHaveLength(1));
    const pressingAgain = second.pressByTestIdAsync('plan-card-start');
    admitted.resolve();
    await Promise.all([pressing, pressingAgain]);
    const id = derivePlanOfferRunId({ serverId: test.home.offer.serverId!, accountId: 'owner' }, 'lead', 'shop-work');
    await vi.waitFor(() => {
        expect(test.answer()).toEqual({ status: 'started', responseId: id });
        expect(first.findByTestId('plan-card-shared-open-run')).toBeTruthy();
        expect(second.findByTestId('plan-card-shared-open-run')).toBeTruthy();
    });
    expect([...test.accepted.keys()]).toEqual([id]);
    expect(new Set(test.attempts.map(attempt => attempt.runId))).toEqual(new Set([id]));
});

it('settles with the admitted Run when a changed row conflicts after a cut', async () => {
    const test = await mountSharedStartHome();
    test.breaks.beforeAnswer = true;
    const first = await renderOffer(test.home, test.plan);
    await first.pressByTestIdAsync('plan-card-start');
    await vi.waitFor(() => expect(test.answers).toHaveLength(1));
    const [runId] = test.accepted.keys();
    await first.unmount();

    test.breaks.hideRun = true;
    test.breaks.beforeAnswer = false;
    const second = await test.reopen();
    await vi.waitFor(() => expect(second.findByTestId('plan-card-start')).toBeTruthy());
    const card = () => (second.findByType(PlanCard).props as React.ComponentProps<typeof PlanCard>).model.sharedWorkflow!;
    await act(async () => card().onEdit?.({ kind: 'rename', blockId: 'open', name: 'Open later' }));
    await second.pressByTestIdAsync('plan-card-start');
    await vi.waitFor(() => {
        expect(test.answer()).toEqual({ status: 'started', responseId: runId });
        expect(second.findByTestId('plan-card-shared-open-run')).toBeTruthy();
    });
    expect(test.attempts.map(request => request.runId)).toEqual([runId, runId]);
    expect(test.attempts[1]?.source).not.toEqual(test.attempts[0]?.source);
    expect([...test.accepted.keys()]).toEqual([runId]);
});

it.each([{ decision: 'decline', status: 'declined', cardState: 'closed' },
    { decision: 'change', status: 'changed', cardState: 'changed' }] as const)(
    'stops the exact Run after a competing $decision', async ({ decision, status, cardState }) => {
        const test = await mountSharedStartHome();
        test.interceptAnswer(async () => { expect(await test.compete(decision)).toEqual({ ok: true }); });
        const screen = await renderOffer(test.home, test.plan);
        await screen.pressByTestIdAsync('plan-card-start');
        await vi.waitFor(() => expect((screen.findByType(PlanCard).props as React.ComponentProps<typeof PlanCard>).model.state.kind).toBe(cardState));
        const [runId] = test.accepted.keys();
        expect(test.answer()).toEqual({ status });
        expect(test.stopIds).toEqual([runId]);
        expect(screen.findByTestId('plan-card-shared-open-run')).toBeNull();
    },
);

it('shows a typed admission refusal and keeps Start on the waiting offer', async () => {
    const test = await mountSharedStartHome();
    test.breaks.refuse = true;
    const screen = await renderOffer(test.home, test.plan);
    await screen.pressByTestIdAsync('plan-card-start');
    await vi.waitFor(() => {
        expect(screen.getTextContent()).toContain(t('workflows.problem.targetUnavailable'));
        expect(screen.findByTestId('plan-card-start')).toBeTruthy();
    });
    const [first] = test.attempts;
    expect(test.answer()).toEqual({ status: 'waiting' });
    expect(test.answers).toEqual([]);
    expect(test.accepted.size).toBe(0);
    const taskWrites = test.home.writes;

    test.breaks.refuse = false;
    await screen.pressByTestIdAsync('plan-card-start');
    await vi.waitFor(() => expect(test.answer()).toEqual({ status: 'started', responseId: first?.runId }));
    expect(test.attempts).toEqual([first, first]);
    expect(test.home.writes).toBe(taskWrites);
});
