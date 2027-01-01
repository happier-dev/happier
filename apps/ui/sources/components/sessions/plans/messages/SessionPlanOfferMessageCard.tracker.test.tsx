import * as React from 'react';
import { buildWorkBoardItemKeyV1, type BoardItemRefV1 } from '@happier-dev/protocol/boards/workBoardV1';
import type { PluginWorkItemV1 } from '@happier-dev/protocol/plugins/contributions/workItems';
import { TodoItemV1StoredSchema } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { executeInternalTaskAction } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import type { PluginAccountApi, PluginServices } from '@happier-dev/plugin-sdk';
import { createPluginTestkit, type PluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { buildTriageEntryRouteSegmentV1, TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, TRIAGE_TASKS_COPY_JOB_ACTION_REF_V1 as copyAction, TriageSourceDescriptorV1Schema } from '@happier-dev/triage-protocol/v1';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import { createTestSessionTranscriptSource, renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { PresentedSessionTaskItemsContext, type PresentedSessionTaskItems } from '@/components/sessions/work/sessionWorkTaskItems';
import { readCurrentAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { t } from '@/text';

import { CORPUS_SESSION_LINKS_COLLECTION_ID, CORPUS_SOURCE_INSTANCES_COLLECTION_ID, CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../../../../../../../packages/plugins/triage/src/corpus/collections/ids';
import { toCorpusStoredValue } from '../../../../../../../packages/plugins/triage/src/corpus/collections/rowCodec';
import { createTestkitCorpusCollections } from '../../../../../../../packages/plugins/triage/src/corpus/testkit/corpusCollections.test-support';
import { createExternalTaskSource, externalTaskSourceFixture } from '../../../../../../../packages/plugins/triage/src/corpus/testkit/externalTaskSource.test-support';
import { PLUGIN_MANIFEST, TRIAGE_PLUGIN, TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1 } from '../../../../../../../packages/plugins/triage/src/manifest';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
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
    { press: 'start', loseReply: false, scenario: 'Start and retry chat delivery' },
    { press: 'save', loseReply: true, scenario: 'Save Tasks and lose a tracker reply' },
])('makes one issue per saved part on the mounted card during $scenario', async ({ press, loseReply }) => {
    const { source, instanceId } = externalTaskSourceFixture;
    const copyErrors: unknown[] = [];
    let created = 0;
    let trackerCreates = 0;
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
    const transcript = createTestSessionTranscriptSource({
        serverId, sessionId: 'lead', agentState, navigate: vi.fn(), interaction: deriveTranscriptInteractionFromSession(session),
        actions: { respondToPermission: async () => {}, answerUserAction: async () => {}, abort: async () => {}, submitMessage: async () => {} },
    });
    const card = (work: PresentedSessionTaskItems | null) => <ModalProvider>
        <PresentedSessionTaskItemsContext.Provider value={work}>
            <SessionPlanOfferMessageCard offer={{ ...offer, plan }} sessionId="lead" serverId={serverId} canSendMessages />
        </PresentedSessionTaskItemsContext.Provider>
    </ModalProvider>;
    const screen = await renderWithSessionTranscriptSource(card(null), { ...transcript, kind: 'app' });
    await vi.waitFor(() => expect(screen.findByTestId('plan-card-tracker')).toBeTruthy());
    expect(writes).toEqual([]);

    await screen.pressByTestIdAsync(`plan-card-${press}`);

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
        // Publish the Work read from the Home's actual saved rows while keeping this card mounted.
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
        await screen.update(card({ scope, sessionId: 'lead', links: [], items: { refs, linkedRefs: refs, items, complete: true, settled: true } }));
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
    const screen = await renderWaitingOffer(home);
    await screen.pressByTestIdAsync('plan-card-start');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(expected));
    expect(screen.getTextContent()).not.toContain(errorCode);
});

async function renderWaitingOffer(home: Awaited<ReturnType<typeof mountPlanSaveHome>>) {
    const serverId = home.offer.serverId!;
    const plan = { summary: 'Open the shop', sections: [], tasks: [{ id: 'build', title: 'Build the shop page' }] };
    const offer = { offerId: 'shop-work', mode: 'wait', held: true, status: 'waiting', plan } as const;
    const agentState = AgentStateSchema.parse({ controlledByUser: false, waitingSessionPlanOfferV1: { createdAt: 2, offer } });
    const session = createSessionFixture({ id: 'lead', serverId, active: true, agentState });
    storage.getState().applySessions([session]);
    const transcript = createTestSessionTranscriptSource({
        serverId, sessionId: 'lead', agentState, navigate: vi.fn(), interaction: deriveTranscriptInteractionFromSession(session),
    });
    const screen = await renderWithSessionTranscriptSource(<ModalProvider>
        <SessionPlanOfferMessageCard offer={offer} sessionId="lead" serverId={serverId} canSendMessages />
    </ModalProvider>, { ...transcript, kind: 'app' });
    await vi.waitFor(() => expect(screen.findByTestId('plan-card-start')).toBeTruthy());
    return screen;
}

it('explains an unconfirmed save once when Start cannot save the Tasks', async () => {
    replies.set(SESSION_RPC_METHODS.SESSION_PLAN_OFFER_RESPOND_V1, () => ({ ok: true }));
    const home = await mountPlanSaveHome({ versioned: true });
    home.onNextWrite(() => { throw new TypeError('Connection lost before the save receipt'); });
    const screen = await renderWaitingOffer(home);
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
    const screen = await renderWaitingOffer(home);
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
