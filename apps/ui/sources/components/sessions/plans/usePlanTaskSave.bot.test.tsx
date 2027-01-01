import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { executeInternalTaskAction } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { TRIAGE_DEFAULT_FIX_ACTION_ID_V1 } from '@happier-dev/triage-protocol/v1';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';

import { act, standardCleanup } from '@/dev/testkit';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { publishCommittedAppShellPluginUiProjection, readCurrentAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY } from '@/sync/domains/plugins/ui/projectionUnion';

import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createProviderSettingsHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';

import { TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1 } from '../../../../../../packages/plugins/triage/src/actions/actionsCatalogProtocol';
import { TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1, TriageStartEntrySessionInputV1Schema } from '../../../../../../packages/plugins/triage/src/actions/entrySessionProtocol';
import { CORPUS_SESSION_LINKS_COLLECTION_ID, CORPUS_SOURCE_INSTANCES_COLLECTION_ID } from '../../../../../../packages/plugins/triage/src/corpus/collections/ids';
import { createTestkitCorpusCollections } from '../../../../../../packages/plugins/triage/src/corpus/testkit/corpusCollections.test-support';
import { PLUGIN_MANIFEST } from '../../../../../../packages/plugins/triage/src/manifest';
import { registeredTriageActionHandler, testkitTriageActionId } from '../../../../../../packages/plugins/triage/src/sessions/testkit/entrySessionTestkit.test-support';
import { TRIAGE_DEFAULT_ACTIONS_V1 } from '../../../../../../packages/plugins/triage/src/settings/actions';

const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const { registerCurrentUiContextActionPort } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
const { createCurrentUiContextVoiceToolPort } = await import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort');
const { storage } = await import('@/sync/domains/state/storage');
const { mountPlanSaveHome } = await import('./planSaveHomeTestHelpers');
beforeEach(() => rpc.reset());
afterEach(async () => {
    rpc.state.interceptors.delete(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
    rpc.state.interceptors.delete(RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ);
    await standardCleanup();
});

const botId = 'shop-bot';
const startAction = { pluginId: 'happier.triage', localId: TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1 };
const giveBuild = new Map([['build', { kind: 'bot' as const, id: botId, name: 'Shop Bot' }]]);

it.each(['ready', 'refused', 'two presses', 'mixed', 'shared writable', 'read-only', 'Bot reply lost', 'all Bot work returned'] as const)('starts saved Bot work through the existing Task Start (%s)', async scenario => {
    const { collections } = createTestkitCorpusCollections();
    const handler = registeredTriageActionHandler(startAction.localId);
    const fix = TRIAGE_DEFAULT_ACTIONS_V1.find(({ actionId }) => actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1)!;
    const sends: unknown[] = [];
    const boundaryErrors: string[] = [];
    const deliveryAttempts: string[] = [];
    let loseBotReply = scenario === 'Bot reply lost';
    let refuse = scenario === 'refused';
    let leadOwned = true;
    const shared = scenario === 'shared writable' || scenario === 'read-only';
    const botMachine = shared ? 'bot-owner-workstation' : 'workstation';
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
                return executeInternalTaskAction({ actionId, input, scope: { serverId: home.offer.serverId, accountId: 'owner' },
                    port: home.taskStore, requireCurrent() {}, createId: () => 'unused', admittedTaskStart: options?.admittedTaskStart });
            }
            if (actionId === 'session.message.send') {
                const taskId = (await home.taskStore.list()).find(row => row.key.startsWith('todo.')
                    && typeof row.value === 'object' && row.value && 'title' in row.value && row.value.title === 'Build')!.key.slice('todo.'.length);
                expect(home.task(taskId)).toMatchObject({ state: 'started', attemptBinding: { sessionId: botId } });
                if (typeof input !== 'object' || input === null || !('idempotencyKey' in input)
                    || typeof input.idempotencyKey !== 'string') throw new Error('Expected the Session delivery key');
                const key = input.idempotencyKey;
                const delivered = deliveryAttempts.includes(key);
                deliveryAttempts.push(key);
                if (!delivered) sends.push(input);
                if (loseBotReply) {
                    loseBotReply = false;
                    // The input reached the Session, but its caller only saw a failure without a refusal.
                    return { status: 'failed', localId: 'first-message', code: 'session_input_turn_failed' };
                }
                return { status: delivered ? 'alreadyAccepted' : 'accepted', localId: 'first-message' };
            }
            throw new Error(`Unexpected Task Start Action ${JSON.stringify(id)}`);
        } },
    };
    const boundary = await createExternalActionAccountHttpBoundary({
        serverUrl: 'https://plan-save.test', serverIdentityId: 'srv_plan_save', accountId: 'owner',
        actionId: 'action.invoke', tokenEpoch: 0, machineId: 'workstation', installationId: 'workstation-installation', sessionId: botId,
        async execute(value, context) {
            try {
                expect(context.target).toEqual({ kind: 'machine', machineId: 'workstation' });
                const invocation = value as { input: unknown };
                const input = TriageStartEntrySessionInputV1Schema.parse(invocation.input);
                expect(input.destination).toMatchObject({ kind: 'existing', sessionId: botId });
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
        ok: true, inputSchema: declared.inputSchema, outputSchema: declared.outputSchema,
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
    const home = await mountPlanSaveHome({ versioned: true,
        readSession: async () => Response.json(createPlainSessionByIdResponseFixture(
            createSessionFixture({ id: 'lead', accessLevel: leadOwned ? undefined : 'edit' }),
        )),
        async route(request) {
            if (request.path === `/v2/sessions/${botId}`) {
                if (!leadOwned) return Response.json({}, { status: 404 });
                const response = createPlainSessionByIdResponseFixture(createSessionFixture({ id: botId,
                    accessLevel: scenario === 'read-only' ? 'view' : shared ? 'edit' : undefined,
                    metadata: { path: '/shop', host: botMachine, homeDir: '/home/bot-owner', machineId: botMachine, bot: { kind: 'bot' } } }));
                return Response.json({ session: { ...response.session, ...(shared ? {
                    ownerAccountId: 'bot-owner', computerMachineBinding: { homeId: home.offer.serverId, machineId: botMachine },
                } : {}) } });
            }
            return await boundary.handle(request.url, { method: request.method, headers: request.headers,
                body: request.body === undefined ? undefined : JSON.stringify(request.body) }) ?? undefined;
        },
    });
    const ownMachine = createHydratedPlainMachineFixture({
        id: 'workstation', accountId: 'owner', machine: boundary.machineProjection,
    });
    storage.getState().applyMachines([ownMachine], true, { sourceServerId: home.offer.serverId, sourceAccountId: 'owner' });
    storage.getState().markMachineListSettled(home.offer.serverId);
    onTestFinished(publishCommittedAppShellPluginUiProjection(() => ({
        ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1, actionsById: { [actionKey]: {
            ...projectedAction, [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: {
                machineId: 'workstation', serverId: home.offer.serverId, interactionEnabled: true, phase: 'current',
                executionOrigin: { serverIdentityId: 'srv_plan_save', materializationRef: {
                    pluginId: startAction.pluginId, machineId: 'workstation', materializationId: 'triage-current',
                } },
            },
        } },
    })));
    onTestFinished(registerCurrentUiContextActionPort((invocationSurface, hostAction) =>
        createCurrentUiContextVoiceToolPort({ invocationSurface, hostAction, readProjection: readCurrentAppShellPluginUiProjection, readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} } })));
    const tasks = scenario === 'mixed' ? [{ id: 'build', title: 'Build' }, { id: 'lead-task', title: 'Lead Task' }]
        : [{ id: 'build', title: 'Build' }];
    const card = await home.mount({ ...home.offer, visible: false, tasks });

    await act(async () => {
        const first = card.getCurrent().prepareStart(undefined, undefined, giveBuild);
        const second = scenario === 'two presses' ? card.getCurrent().prepareStart(undefined, undefined, giveBuild) : null;
        const start = await first;
        if (scenario === 'mixed') expect(start?.forAgent?.tasks.map(row => row.planTaskId)).toEqual(['lead-task']);
        else expect(start).toBeNull();
        if (second) expect(await second).toBeNull();
    });
    expect(boundaryErrors).toEqual([]);
    const saved = card.getCurrent().saved!.tasks;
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
    expect(sends).toHaveLength(1);
    expect(JSON.stringify(sends[0])).toContain('Use the configured Task instructions.');
    if (scenario === 'all Bot work returned') {
        const taskId = saved[0]!.taskId;
        await card.unmount();
        const started = await home.mount({ ...home.offer, visible: true, tasks });
        await vi.waitFor(() => expect(started.getCurrent().savedAssignments?.get('build')).toEqual({ kind: 'session', sessionId: botId }));
        await started.unmount();
        const taken = await home.taskStore.read(`todo.${taskId}`);
        const returned = await executeInternalTaskAction({ actionId: 'tasks.internal.transition',
            input: { taskId, expectedVersion: taken.version, state: 'ready_for_review', claim: { kind: 'result', report: 'Done' } },
            claimant: { sessionId: botId }, scope: { serverId: home.offer.serverId, accountId: 'owner' },
            port: home.taskStore, requireCurrent() {}, createId: () => 'unused' });
        expect(returned).toMatchObject({ status: 'applied', todo: { lastReturned: { by: { sessionId: botId } } } });
        const reopened = await home.mount({ ...home.offer, visible: true, tasks });
        await vi.waitFor(() => expect(reopened.getCurrent().hasWorkToStart).toBe(false));
        expect(reopened.getCurrent().savedAssignments?.get('build')).toEqual({ kind: 'returned', sessionId: botId });
        await act(async () => {
            expect(await reopened.getCurrent().prepareStart()).toBeNull();
            expect(await reopened.getCurrent().prepareStart(undefined, undefined, undefined, true)).toBeNull();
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
            await expect(editor.getCurrent().prepareStart(undefined, undefined, undefined, true))
                .resolves.toMatchObject({ forAgent: null, included: new Set(['lead-task']) });
        });
        expect(sends).toHaveLength(1);
    }
});
