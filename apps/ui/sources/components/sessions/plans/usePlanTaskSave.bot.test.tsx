import * as React from 'react';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { SessionMessageSendActionResultV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { executeInternalTaskAction } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { createTodoItemV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { TRIAGE_DEFAULT_FIX_ACTION_ID_V1, TriageCopyJobInputV1Schema, type TriageCopyJobResultV1 } from '@happier-dev/triage-protocol/v1';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';

import { act, createTestSessionTranscriptSource, renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { createAnsweredMachineFixture, createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { readCurrentAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { resolveMachineTargetUnavailableReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { readPlanStepAssignment } from './planStepPresentation';

import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createProviderSettingsHarness } from '@/dev/testkit/harness/providerSettingsHarness';

import { TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1 } from '../../../../../../packages/plugins/triage/src/actions/actionsCatalogProtocol';
import { TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1, TriageStartEntrySessionInputV1Schema } from '../../../../../../packages/plugins/triage/src/actions/entrySessionProtocol';
import { CORPUS_SESSION_LINKS_COLLECTION_ID, CORPUS_SOURCE_INSTANCES_COLLECTION_ID } from '../../../../../../packages/plugins/triage/src/corpus/collections/ids';
import { createTestkitCorpusCollections } from '../../../../../../packages/plugins/triage/src/corpus/testkit/corpusCollections.test-support';
import { PLUGIN_MANIFEST } from '../../../../../../packages/plugins/triage/src/manifest';
import { registeredTriageActionHandler, testkitTriageActionId } from '../../../../../../packages/plugins/triage/src/sessions/testkit/entrySessionTestkit.test-support';
import { TRIAGE_DEFAULT_ACTIONS_V1 } from '../../../../../../packages/plugins/triage/src/settings/actions';

import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { t } from '@/text';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/components/ui/popover/Popover', async importOriginal =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

const rpc = createProviderSettingsHarness({ machines: [] });
const offerResponses: unknown[] = [];
let fixtureServerId = 'srv_plan_save';
installSessionActionRpcBoundary(({ method, params }, context) => {
    const separator = method.indexOf(':');
    const rpcMethod = method.slice(separator + 1);
    if (rpcMethod === SESSION_RPC_METHODS.SESSION_PLAN_OFFER_RESPOND_V1) {
        offerResponses.push(params);
        return { ok: true };
    }
    return rpc.machineRpc({ machineId: method.slice(0, separator), serverId: fixtureServerId,
        accountId: 'owner', method: rpcMethod, payload: params,
        async notifyContinuation(value) { await context.continueRpc?.(value); } });
});
const { registerCurrentUiContextActionPort } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
const { createCurrentUiContextVoiceToolPort } = await import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort');
const { storage } = await import('@/sync/domains/state/storage');
const { installShippedTriage, mountPlanSaveHome } = await import('./planSaveHomeTestHelpers');
const { SessionPlanOfferMessageCard } = await import('./messages/SessionPlanOfferMessageCard');
const { ModalProvider } = await import('@/modal/ModalProvider');
const { deriveTranscriptInteractionFromSession } = await import('@/utils/sessions/deriveTranscriptInteraction');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
beforeEach(() => { rpc.reset(); offerResponses.length = 0; });
afterEach(async () => {
    rpc.state.interceptors.delete(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
    rpc.state.interceptors.delete(RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ);
    await standardCleanup();
});

const botId = 'shop-bot';
const startAction = { pluginId: 'happier.triage', localId: TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1 };
const tracker = { source: { pluginId: 'happier.linear', localId: 'issues' }, sourceInstanceId: '199bcf49-ad27-419a-9954-7a2c661b313d', kindId: 'issue' };
// A tracker makes its issue on a computer. This daemon Action stands in for it.
const trackerEntry = { entryRef: { source: tracker.source, kindId: 'issue', collisionScope: 'owner', entryId: 'issue' }, sourceInstanceId: tracker.sourceInstanceId,
    display: { locator: { v: 1, displayPath: 'Issue', routingToken: 'issue' }, scopeLabel: 'Shop', title: 'Issue' } };
const trackerWrite = { v: 1, workspaceMode: 'reference_only', ...trackerEntry, destination: { kind: 'existing', serverId: 'srv_plan_save', sessionId: botId },
    delivery: { kind: 'send', configuredText: true, idempotencyKey: 'tracker-write', returnResult: true, attachments: [{ ...trackerEntry, title: 'Issue' }] }, finalOpen: 'suppressed' };
const giveBuild = new Map([['build', { kind: 'bot' as const, id: botId, name: 'Shop Bot' }]]);

it.each(['ready', 'refused', 'two presses', 'mixed', 'shared writable', 'read-only', 'Bot reply lost', 'all Bot work returned', 'own computer comes back', 'with a tracker', 'restored offer', 'card refusal and reload', 'card retry refused during delivery', 'card saved Bot choice', 'card changes a saved Bot to this chat', 'card changes a just-saved Bot to this chat', 'card unknown acknowledgement', 'card success', 'card reopened finished', 'card reopened returned'] as const)('starts saved Bot work through the existing Task Start (%s)', async scenario => {
    const cardScenario = scenario.startsWith('card ');
    const reopenedTaskId = scenario.startsWith('card reopened ') ? 'reopened-build' : undefined;
    const offerId = scenario.replaceAll(' ', '-');
    const serverUrl = cardScenario ? `https://${offerId}.plan-save.test` : 'https://plan-save.test';
    fixtureServerId = cardScenario ? `srv_${offerId.replaceAll('-', '_')}` : 'srv_plan_save';
    const { collections } = createTestkitCorpusCollections();
    const handler = registeredTriageActionHandler(startAction.localId);
    const fix = TRIAGE_DEFAULT_ACTIONS_V1.find(({ actionId }) => actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1)!;
    const sends: unknown[] = [];
    const requests: unknown[] = [];
    const boundaryErrors: string[] = [];
    const copies: (readonly string[])[] = [];
    const deliveryAttempts: string[] = [];
    const retryRefusal = scenario === 'card retry refused during delivery';
    let refuseDaemon = scenario === 'card refusal and reload' || retryRefusal;
    const refuseDelivery = retryRefusal;
    let deliveryReady = false;
    let finishDelivery: () => void = () => {};
    const deliveryPending = new Promise<void>(resolve => { finishDelivery = resolve; });
    const daemonRefusal = { errorCode: 'plugin_daemon_module_load_failed', error: 'plugin_daemon_module_load_failed', effectAttempted: false };
    const daemonInvocations: unknown[] = [];
    let releaseDaemon: () => void = () => {};
    const daemonPending = new Promise<void>(resolve => { releaseDaemon = resolve; });
    const takes: unknown[] = [];
    let loseBotReply = scenario === 'Bot reply lost';
    let refuse = scenario === 'refused';
    let leadOwned = true;
    let computerAvailable = scenario !== 'own computer comes back';
    const shared = scenario === 'shared writable' || scenario === 'read-only';
    const planMachine = shared ? 'bot-owner-workstation' : 'workstation';
    const botMachine = shared ? planMachine : 'alternate-workstation';
    const services = {
        storage: { account: { collection: ({ id }: { id: string }) =>
            id === CORPUS_SESSION_LINKS_COLLECTION_ID ? collections.sessionLinks
                : id === CORPUS_SOURCE_INSTANCES_COLLECTION_ID ? collections.sourceInstances : collections.userMarks } },
        actions: { async execute(id: unknown, input: unknown, options?: Pick<Parameters<typeof executeInternalTaskAction>[0], 'admittedTaskStart'>) {
            const actionId = testkitTriageActionId(id);
            if (actionId === TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1) {
                return { v: 1, availability: 'parsed', revision: 'r1', actions: [{ ...fix, target: {
                    kind: 'agent', promptInvocationId: null, seededFallbackInstruction: 'Use the configured Task instructions.', delivery: 'compose',
                } }] };
            }
            if (actionId === 'tasks.internal.read' || actionId === 'tasks.internal.transition') {
                if (actionId === 'tasks.internal.transition' && refuse) return { status: 'refused', reason: 'task_version_conflict' };
                const result = await executeInternalTaskAction({ actionId, input, scope,
                    port: home.taskStore, requireCurrent() {}, createId: () => 'unused', admittedTaskStart: options?.admittedTaskStart });
                if (actionId === 'tasks.internal.transition') {
                    takes.push(result);
                    if (retryRefusal && 'todo' in result && result.todo.state === 'unstarted') {
                        home.pushTaskChange(2, result.todo.id);
                    }
                }
                return result;
            }
            if (actionId === 'session.message.send') {
                const taskId = (await home.taskStore.list()).find(row => row.key.startsWith('todo.')
                    && typeof row.value === 'object' && row.value && 'title' in row.value && row.value.title === 'Build')!.key.slice('todo.'.length);
                expect(home.task(taskId)).toMatchObject({ state: 'started', attemptBinding: { sessionId: botId } });
                if (typeof input !== 'object' || input === null || !('idempotencyKey' in input)
                    || typeof input.idempotencyKey !== 'string') throw new Error('Expected the Session delivery key');
                if (refuseDelivery) {
                    home.pushTaskChange(1, taskId);
                    deliveryReady = true;
                    await deliveryPending;
                    return { status: 'rejected', code: 'session_input_target_unavailable', effectAttempted: false } satisfies SessionMessageSendActionResultV1;
                }
                const key = input.idempotencyKey;
                const delivered = deliveryAttempts.includes(key);
                deliveryAttempts.push(key);
                if (!delivered) sends.push(input);
                if (loseBotReply) {
                    loseBotReply = false;
                    // The input reached the Session, but its caller only saw a failure without a refusal.
                    return { status: 'failed', localId: 'first-message', code: 'session_input_turn_failed' };
                }
                if (scenario === 'card unknown acknowledgement') {
                    return { status: 'outcomeUnknown', localId: 'first-message', code: 'receipt_unavailable' } satisfies SessionMessageSendActionResultV1;
                }
                return { status: delivered ? 'alreadyAccepted' : 'accepted', localId: 'first-message' };
            }
            throw new Error(`Unexpected Task Start Action ${JSON.stringify(id)}`);
        } },
    };
    const boundary = await createExternalActionAccountHttpBoundary({
        serverUrl, serverIdentityId: fixtureServerId, accountId: 'owner',
        actionId: 'action.invoke', tokenEpoch: 0, machineId: 'workstation', installationId: 'workstation-installation', sessionId: botId,
        failure: result => result === daemonRefusal ? daemonRefusal : null,
        async execute(value, context) {
            try {
                expect(context.target).toEqual({ kind: 'machine', machineId: 'workstation' });
                const invocation = value as { input: unknown };
                const input = TriageStartEntrySessionInputV1Schema.parse(invocation.input);
                daemonInvocations.push(input);
                if (refuseDaemon) {
                    await daemonPending;
                    return daemonRefusal;
                }
                if (reopenedTaskId) await daemonPending;
                requests.push(input);
                return await handler(input,
                    { services, signal: new AbortController().signal } as unknown as Parameters<typeof handler>[1]);
            } catch (error) {
                boundaryErrors.push(String(error));
                throw error;
            }
        },
    });
    const manifest = ingestPluginManifestV2(PLUGIN_MANIFEST);
    if (!manifest.ok) throw new Error('Expected the Triage manifest');
    const declared = manifest.manifest.contributes.actions.find(({ id }) => id === startAction.localId)!;
    rpc.intercept(RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ, () => ({
        ok: true, inputSchema: declared.inputSchema, outputSchema: declared.resultSchema,
    }));
    const projectedAction = PluginProjectedActionV2Schema.parse({
        id: startAction.localId, pluginId: startAction.pluginId, title: 'Start', scopes: declared.scopes,
        surfaces: declared.surfaces, execution: { target: 'daemon' }, dangerLevel: declared.dangerLevel,
        confirmation: declared.confirmation, confirmationWhen: declared.confirmationWhen, occurrenceId: 'triage:current', available: true,
    });
    const actionKey = buildQualifiedPluginContributionKey(startAction);
    rpc.intercept(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, () => ({ protocolVersion: 1, projection: {
        v: 2, generation: 1, actionsById: { [actionKey]: projectedAction },
    } }));
    const home = await mountPlanSaveHome({ versioned: true, serverUrl, serverIdentityId: fixtureServerId,
        readSession: async () => {
            const response = createPlainSessionByIdResponseFixture(createSessionFixture({ id: 'lead',
                active: cardScenario, accessLevel: leadOwned && !shared ? undefined : 'edit',
                metadata: { path: '/shop', host: planMachine, homeDir: '/home/lead', machineId: planMachine },
            }));
            return Response.json({ session: { ...response.session, ...(shared ? {
                ownerAccountId: 'bot-owner', computerMachineBinding: { homeId: serverId, machineId: botMachine },
            } : {}) } });
        },
        async route(request) {
            if (request.path === `/v2/sessions/${botId}`) {
                if (!leadOwned) return Response.json({}, { status: 404 });
                const response = createPlainSessionByIdResponseFixture(createSessionFixture({ id: botId,
                    accessLevel: scenario === 'read-only' ? 'view' : shared ? 'edit' : undefined,
                    metadata: { path: '/shop', host: botMachine, homeDir: '/home/bot-owner', machineId: botMachine, bot: { kind: 'bot' }, name: 'Shop Bot' } }));
                return Response.json({ session: { ...response.session, ...(shared ? {
                    ownerAccountId: 'bot-owner', computerMachineBinding: { homeId: serverId, machineId: botMachine },
                } : {}) } });
            }
            if (!computerAvailable && (request.path === '/v1/machines' || request.path.startsWith('/v1/machines/'))) return undefined;
            return await boundary.handle(request.url, { method: request.method, headers: request.headers,
                body: request.body === undefined ? undefined : JSON.stringify(request.body) }) ?? undefined;
        },
    });
    const { serverId } = home.offer;
    if (!serverId) throw new Error('Expected the Plan test Home ID');
    const scope = { serverId, accountId: 'owner' };
    const ownMachine = createAnsweredMachineFixture(createHydratedPlainMachineFixture({
        id: 'workstation', accountId: 'owner',
        machine: { ...boundary.machineProjection, presenceProtocolVersion: 1, active: true, activeAt: Date.now() },
    }));
    const foreign = createHydratedPlainMachineFixture({
        id: 'bot-owner-workstation', accountId: 'bot-owner', machine: { presenceProtocolVersion: 1, active: true, activeAt: Date.now() },
    });
    const foreignMachine = createAnsweredMachineFixture({ ...foreign, access: { ...foreign.access!, role: 'use' } });
    const alternative = createAnsweredMachineFixture(createHydratedPlainMachineFixture({
        id: 'alternate-workstation', accountId: 'owner', machine: { presenceProtocolVersion: 1, active: true, activeAt: Date.now() },
    }));
    const publishMachines = (machines: typeof ownMachine[]) =>
        storage.getState().applyMachines(machines, true, { sourceServerId: serverId, sourceAccountId: 'owner' });
    publishMachines(scenario === 'own computer comes back' ? [] : shared ? [foreignMachine, ownMachine] : [alternative, ownMachine]);
    storage.getState().markMachineListSettled(serverId);
    await installShippedTriage(async (input, context) => {
        const copy = TriageCopyJobInputV1Schema.parse(input);
        if (!('jobTaskId' in copy)) throw new Error('Expected the saved job');
        // A tracker writes on a computer, as this daemon Action does.
        // Nothing answers it here; what counts is which computer was asked.
        await context.services.actions.execute(startAction, trackerWrite).catch(() => {});
        copies.push(copy.automaticTasks?.map(({ title }) => title) ?? []);
        return { kind: 'copied', jobTaskId: copy.jobTaskId, items: (copy.automaticTasks ?? []).map(({ taskId }) => ({ taskId, outcome: {
            kind: 'made', entryRef: { source: tracker.source, kindId: 'issue', collisionScope: 'shop', entryId: taskId },
        } })) } satisfies TriageCopyJobResultV1;
    });
    onTestFinished(registerCurrentUiContextActionPort((invocationSurface, hostAction) =>
        createCurrentUiContextVoiceToolPort({ invocationSurface, hostAction, readProjection: readCurrentAppShellPluginUiProjection, readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} } })));
    if (cardScenario) {
        const about = reopenedTaskId ? trackerEntry.entryRef : undefined;
        if (reopenedTaskId) {
            const previousWorker = { sessionId: 'previous-worker' };
            const task = createTodoItemV1({ id: reopenedTaskId, title: 'Build', about }, 1);
            const key = `todo.${task.id}`;
            await home.taskStore.mutate([{ key, value: task, version: -1 }]);
            const transition = async (
                state: 'started' | 'completed' | 'ready_for_review' | 'unstarted',
                claim?: { kind: 'take' } | { kind: 'result'; report: string },
            ) => {
                const { version } = await home.taskStore.read(key);
                const result = await executeInternalTaskAction({
                    actionId: 'tasks.internal.transition', input: { taskId: task.id, expectedVersion: version, state, claim },
                    claimant: claim ? previousWorker : undefined, scope, port: home.taskStore, requireCurrent() {}, createId: () => 'unused',
                });
                expect(result).toMatchObject({ status: 'applied', todo: { state } });
            };
            await transition('started', { kind: 'take' });
            if (scenario === 'card reopened finished') await transition('completed');
            else await transition('ready_for_review', { kind: 'result', report: 'Done' });
            await transition('unstarted');
            expect(home.task(task.id)).toMatchObject({ state: 'unstarted', assignee: { kind: 'session', ...previousWorker } });
            expect(home.task(task.id)).not.toHaveProperty('attemptBinding');
        }
        const plan = {
            summary: 'Open the shop', sections: [],
            ...(about ? { milestones: [{ id: 'opening', title: 'Opening' }] } : {}),
            tasks: [{ id: 'build', title: 'Build', ...(about ? { about, milestoneId: 'opening' } : {}) }],
        };
        const offer = { offerId, mode: 'wait', held: true, plan } as const;
        const renderCard = async (status: 'waiting' | 'started') => {
            const offered = { ...offer, status };
            const agentState = AgentStateSchema.parse({ controlledByUser: false, waitingSessionPlanOfferV1: { createdAt: 2, offer: offered } });
            const lead = createSessionFixture({ id: 'lead', serverId, active: true, agentState });
            storage.getState().applySessions([lead, createSessionFixture({ id: botId, serverId, active: true,
                metadata: { path: '/shop', host: botMachine, homeDir: '/home/bot-owner', machineId: botMachine,
                    bot: { kind: 'bot' }, name: 'Shop Bot' } })]);
            const transcript = createTestSessionTranscriptSource({
                serverId, sessionId: 'lead', agentState, navigate: vi.fn(), interaction: deriveTranscriptInteractionFromSession(lead),
            });
            return renderWithSessionTranscriptSource(<ModalProvider>
                <SessionPlanOfferMessageCard offer={offered} sessionId="lead" serverId={serverId} canSendMessages />
            </ModalProvider>, { ...transcript, kind: 'app' });
        };
        let screen = await renderCard('waiting');
        const reloadCard = async (status: 'waiting' | 'started' = 'started') => {
            await screen.unmount();
            // Drop this Home's in-memory projections while keeping its persisted Task rows.
            const credentialScope = { serverId };
            const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, credentialScope);
            if (!credentials) throw new Error('The saved plan Home has no credential');
            expect(await TokenStorage.removeCredentialsForServerUrl(serverUrl, credentialScope)).toBe(true);
            expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, credentialScope, credentials)).toBe(true);
            screen = await renderCard(status);
        };
        await screen.pressByTestIdAsync('plan-step-agent:build');
        await vi.waitFor(() => expect(screen.findByTestId('plan-step-agent-option:bot:shop-bot')).toBeTruthy());
        await screen.pressByTestIdAsync('plan-step-agent-option:bot:shop-bot');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Shop Bot'));
        const changesJustSavedBot = scenario === 'card changes a just-saved Bot to this chat';
        const changesSavedBot = changesJustSavedBot || scenario === 'card changes a saved Bot to this chat';
        if (scenario === 'card saved Bot choice' || changesSavedBot) {
            await screen.pressByTestIdAsync('plan-card-save');
            await vi.waitFor(() => expect(screen.findByTestId('plan-task-save-open')).toBeTruthy());
            const stored = home.taskIds().find(id => home.task(id).title === 'Build')!;
            expect.soft(home.task(stored)).toMatchObject({ assignee: { kind: 'bot', botId }, state: 'unstarted' });
            expect(daemonInvocations).toEqual([]);

            if (!changesJustSavedBot) await reloadCard('waiting');
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Shop Bot'));
            expect(screen.findByTestId('plan-step-agent:build')).toBeTruthy();
            if (changesSavedBot) {
                await screen.pressByTestIdAsync('plan-step-agent:build');
                await vi.waitFor(() => expect(screen.findByTestId('plan-step-agent-option:lead')).toBeTruthy());
                await screen.pressByTestIdAsync('plan-step-agent-option:lead');
                await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('session.planOutput.thisChat')));
                expect(home.task(stored)).toMatchObject({ state: 'unstarted', planWorker: { agent: 'lead' } });
                expect(home.task(stored).assignee).toBeUndefined();
                if (!changesJustSavedBot) await reloadCard('waiting');
                await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('session.planOutput.thisChat')));
                await screen.pressByTestIdAsync('plan-card-start');
                await vi.waitFor(() => expect(home.task(stored)).toMatchObject({ state: 'started', attemptBinding: { sessionId: 'lead' } }));
                expect(sends).toEqual([]);
                return;
            }
            await screen.pressByTestIdAsync('plan-card-start');
            await vi.waitFor(() => expect(sends).toHaveLength(1));
            expect(home.task(stored)).toMatchObject({ state: 'started', attemptBinding: { sessionId: botId } });
            return;
        }
        await screen.pressByTestIdAsync('plan-card-start');
        if (reopenedTaskId) {
            await vi.waitFor(() => expect(home.task(reopenedTaskId)).toMatchObject({ parentId: expect.any(String) }));
            await vi.waitFor(() => expect(home.task(reopenedTaskId), screen.getTextContent()).toMatchObject({
                assignee: { kind: 'bot', botId }, state: 'unstarted',
            }));
            expect(takes).toEqual([]);
            releaseDaemon();
        }
        await vi.waitFor(() => expect(daemonInvocations, JSON.stringify({ text: screen.getTextContent(), offerResponses, boundaryErrors })).toHaveLength(1));
        const failed = t('session.planOutput.stepNotBegun', { name: 'Shop Bot' });
        const retry = 'plan-step-assignment-retry:task:build:title';
        if (refuseDaemon) {
            const stored = (await home.taskStore.list()).find(({ value }) => value && typeof value === 'object'
                && 'title' in value && value.title === 'Build');
            expect.soft(stored?.value).toMatchObject({ assignee: { kind: 'bot', botId }, state: 'unstarted' });
            expect(screen.getTextContent()).not.toContain(failed);
            expect(takes).toEqual([]);
            releaseDaemon();
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(failed));
            expect.soft(screen.getTextContent()).toContain(t('errors.nativePluginStartFailed'));
            expect(screen.findByTestId(retry)).toBeTruthy();
            await reloadCard();
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Shop Bot'));
            expect(screen.getTextContent()).not.toContain(failed);
            expect(daemonInvocations).toHaveLength(1);
            expect(screen.findByTestId(retry)).toBeTruthy();
            refuseDaemon = false;
            if (retryRefusal) {
                try {
                    const press = screen.pressByTestIdAsync(retry);
                    await vi.waitFor(() => expect(deliveryReady).toBe(true));
                    await act(async () => finishDelivery());
                    await press;
                    await vi.waitFor(() => expect(screen.getTextContent()).toContain(failed));
                    expect(screen.getTextContent()).toContain(t('session.pendingMessages.admissionRejected.targetUnavailable'));
                    expect(screen.findByTestId(retry)).toBeTruthy();
                    expect(home.task(stored!.key.slice('todo.'.length))).toMatchObject({ state: 'unstarted' });
                    expect(sends).toEqual([]);
                    return;
                } finally {
                    finishDelivery();
                }
            }
            await screen.pressByTestIdAsync(retry);
            await vi.waitFor(() => expect(screen.findByTestId(retry)).toBeNull());
            expect(daemonInvocations).toHaveLength(2);
        } else if (scenario === 'card unknown acknowledgement') {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('session.planOutput.stepHasItUnsure', { name: 'Shop Bot' })));
            expect(screen.getTextContent()).not.toContain(failed);
            expect.soft(screen.findByTestId(retry)).toBeNull();
            expect(daemonInvocations).toHaveLength(1);
        } else {
            await vi.waitFor(() => expect(sends).toHaveLength(1));
            await vi.waitFor(() => expect(screen.findByTestId(retry)).toBeNull());
            if (reopenedTaskId) {
                await reloadCard();
                const open = screen.find(node => node.props.expanded === false && typeof node.props.onPress === 'function');
                await act(async () => open.props.onPress());
                await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('session.planOutput.stepHasIt', { name: 'Shop Bot' })));
                expect(screen.findByTestId(retry)).toBeNull();
                expect(daemonInvocations).toHaveLength(1);
            }
        }
        expect(offerResponses).toEqual([
            expect.objectContaining({ decision: 'check_start' }), expect.objectContaining({ decision: 'start' }),
        ]);
        expect(boundaryErrors).toEqual([]);
        expect(takes).toEqual([expect.objectContaining({ status: 'applied', todo: expect.objectContaining({
            ...(reopenedTaskId ? { id: reopenedTaskId } : {}),
            state: 'started', attemptBinding: expect.objectContaining({ sessionId: botId }),
        }) })]);
        expect(requests).toEqual([expect.objectContaining({ destination: { kind: 'existing', serverId, sessionId: botId } })]);
        expect(sends).toHaveLength(1);
        return;
    }
    const leadWork = scenario === 'mixed' || scenario === 'with a tracker' || scenario === 'restored offer';
    const tasks = leadWork ? [{ id: 'build', title: 'Build' }, { id: 'lead-task', title: 'Lead Task' }]
        : [{ id: 'build', title: 'Build' }];
    if (scenario === 'with a tracker') storage.getState().applySessions([createSessionFixture({ id: home.offer.sessionId, serverId,
        metadata: { path: '/shop', host: 'workstation', homeDir: '/home/lead', machineId: 'workstation' } })]);
    const card = await home.mount({ ...home.offer, visible: false, tasks,
        ...(scenario === 'with a tracker' ? { trackerDestination: tracker } : {}) });

    await act(async () => {
        const first = card.getCurrent().prepareStart(undefined, undefined, giveBuild,
            scenario === 'restored offer' ? 'offer' : undefined, card.getCurrent().trackerDestination);
        const second = scenario === 'two presses' ? card.getCurrent().prepareStart(undefined, undefined, giveBuild) : null;
        const start = await first;
        if (leadWork) expect(start?.forAgent?.tasks.map(row => row.planTaskId)).toEqual(['lead-task']);
        else expect(start).toBeNull();
        if (second) expect(await second).toBeNull();
        if (scenario === 'restored offer') {
            expect(sends).toEqual([]);
            expect(requests).toEqual([]);
            await start?.afterRelease?.();
        }
    });
    expect(boundaryErrors).toEqual([]);
    const saved = card.getCurrent().saved!.tasks;
    if (scenario === 'own computer comes back') {
        expect(requests).toEqual([]);
        const assignment = card.getCurrent().stepAssignments?.get('build');
        const failure = { code: 'target_unavailable', diagnostic: { reason: 'own_reachable_machine_absent' } };
        expect(assignment).toMatchObject({ kind: 'refused', reason: failure.code, failure: { details: failure } });
        const retryAssignment = () => card.getCurrent().retryStepAssignment('build');
        expect(card.getCurrent().canRetryStepAssignment('build')).toBe(true);
        const reasonCopy = resolveMachineTargetUnavailableReasonCopy(failure);
        expect(reasonCopy).toBeTruthy();
        expect(readPlanStepAssignment({ id: 'build', title: 'Build', who: giveBuild.get('build')!,
            assignment, retryAssignment })?.words).toContain(reasonCopy);
        computerAvailable = true;
        publishMachines([ownMachine]);
        await act(retryAssignment);
    }
    if (scenario === 'refused') {
        expect(sends).toEqual([]);
        expect(home.task(saved[0]!.taskId)).toMatchObject({ state: 'unstarted' });
        expect(card.getCurrent().stepAssignments?.get('build')).toMatchObject({ kind: 'refused', reason: 'task_version_conflict' });
        refuse = false;
        await act(async () => { await card.getCurrent().retryStepAssignment?.('build'); });
    }
    if (scenario === 'Bot reply lost') {
        expect(card.getCurrent().stepAssignments?.get('build')).toMatchObject({ kind: 'refused', reason: 'session_input_turn_failed' });
        const taken = await home.taskStore.read(`todo.${saved[0]!.taskId}`);
        expect(taken.value).toMatchObject({ state: 'started', attemptBinding: { sessionId: botId } });
        await act(async () => { await card.getCurrent().retryStepAssignment?.('build'); });
        expect(card.getCurrent().stepAssignments?.get('build')).toMatchObject({ kind: 'given' });
        expect(deliveryAttempts).toEqual([deliveryAttempts[0], deliveryAttempts[0]]);
        expect(await home.taskStore.read(`todo.${saved[0]!.taskId}`)).toEqual(taken);
    }
    if (scenario === 'read-only') {
        expect(sends).toEqual([]);
        expect(home.task(saved[0]!.taskId)).toMatchObject({ state: 'unstarted' });
        expect(card.getCurrent().stepAssignments?.get('build')).toMatchObject({ kind: 'refused', reason: 'session_input_unauthorized' });
        return;
    }
    expect(boundaryErrors).toEqual([]);
    expect(card.getCurrent().stepAssignments?.get('build')).toEqual({ kind: 'given' });
    expect(requests).toHaveLength(scenario === 'refused' || scenario === 'Bot reply lost' ? 2 : 1);
    expect(requests[0]).toMatchObject({
        destination: { kind: 'existing', serverId, sessionId: botId },
        take: { expectedVersion: expect.any(Number) },
        delivery: { kind: 'send', configuredText: true, attachments: [{ title: 'Build' }] },
    });
    expect(sends).toHaveLength(1);
    expect(JSON.stringify(sends[0])).toContain('Use the configured Task instructions.');
    // The tracker gets the job and every part, also the one that a Bot works on.
    if (scenario === 'with a tracker') {
        await vi.waitFor(() => expect(copies).toHaveLength(1));
        expect(copies[0]).toEqual(expect.arrayContaining(['Build', 'Lead Task']));
        expect(copies[0]).toHaveLength(3);
        await vi.waitFor(() => expect(rpc.state.requests.filter(request => JSON.stringify(request).includes('tracker-write'))
            .map(({ machineId }) => machineId)).toEqual(['workstation']));
    } else expect(copies).toEqual([]);
    if (scenario === 'all Bot work returned') {
        const taskId = saved[0]!.taskId;
        await card.unmount();
        const started = await home.mount({ ...home.offer, visible: true, tasks });
        await vi.waitFor(() => expect(started.getCurrent().savedAssignments?.get('build')).toEqual({ kind: 'session', sessionId: botId }));
        await started.unmount();
        const taken = await home.taskStore.read(`todo.${taskId}`);
        const returned = await executeInternalTaskAction({ actionId: 'tasks.internal.transition',
            input: { taskId, expectedVersion: taken.version, state: 'ready_for_review', claim: { kind: 'result', report: 'Done' } },
            claimant: { sessionId: botId }, scope,
            port: home.taskStore, requireCurrent() {}, createId: () => 'unused' });
        expect(returned).toMatchObject({ status: 'applied', todo: { lastReturned: { by: { sessionId: botId } } } });
        const reopened = await home.mount({ ...home.offer, visible: true, tasks });
        await vi.waitFor(() => expect(reopened.getCurrent().hasWorkToStart).toBe(false));
        expect(reopened.getCurrent().savedAssignments?.get('build')).toEqual({ kind: 'returned', sessionId: botId });
        await act(async () => {
            expect(await reopened.getCurrent().prepareStart()).toBeNull();
            expect(await reopened.getCurrent().prepareStart(undefined, undefined, undefined, 'native')).toBeNull();
        });
        expect(await home.taskStore.read(`todo.${taskId}`)).toMatchObject({ value: { state: 'ready_for_review' } });
        expect(sends).toHaveLength(1);
    }
    if (scenario === 'mixed') {
        expect(home.task(saved[1]!.taskId)).toMatchObject({ state: 'started', attemptBinding: { sessionId: 'lead' } });
        const reopened = await home.mount({ ...home.offer, visible: false, tasks });
        await act(async () => {
            const start = await reopened.getCurrent().prepareStart();
            expect([...start?.included ?? []]).toEqual(['lead-task']);
        });
        expect(sends).toHaveLength(1);
        leadOwned = false;
        const editor = await home.mount({ ...home.offer, visible: false, tasks });
        await act(async () => {
            const start = await editor.getCurrent().prepareStart();
            expect(start).toMatchObject({ forAgent: null, included: new Set(['lead-task']) });
            await expect(editor.getCurrent().prepareStart(undefined, undefined, undefined, 'native'))
                .resolves.toMatchObject({ forAgent: null, included: new Set(['lead-task']) });
        });
        expect(sends).toHaveLength(1);
    }
});
