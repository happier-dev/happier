import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { executeInternalTaskAction } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { TRIAGE_DEFAULT_FIX_ACTION_ID_V1, TriageCopyJobInputV1Schema, type TriageCopyJobResultV1 } from '@happier-dev/triage-protocol/v1';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';

import { act, standardCleanup } from '@/dev/testkit';
import { createAnsweredMachineFixture, createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { readCurrentAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { resolveMachineTargetUnavailableReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { readPlanStepAssignment } from './planStepPresentation';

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
const { installShippedTriage, mountPlanSaveHome } = await import('./planSaveHomeTestHelpers');
beforeEach(() => rpc.reset());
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

it.each(['ready', 'refused', 'two presses', 'mixed', 'shared writable', 'read-only', 'Bot reply lost', 'all Bot work returned', 'own computer comes back', 'with a tracker', 'restored offer'] as const)('starts saved Bot work through the existing Task Start (%s)', async scenario => {
    const { collections } = createTestkitCorpusCollections();
    const handler = registeredTriageActionHandler(startAction.localId);
    const fix = TRIAGE_DEFAULT_ACTIONS_V1.find(({ actionId }) => actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1)!;
    const sends: unknown[] = [];
    const requests: unknown[] = [];
    const boundaryErrors: string[] = [];
    const copies: (readonly string[])[] = [];
    const deliveryAttempts: string[] = [];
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
                return executeInternalTaskAction({ actionId, input, scope,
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
    const home = await mountPlanSaveHome({ versioned: true,
        readSession: async () => {
            const response = createPlainSessionByIdResponseFixture(createSessionFixture({ id: 'lead',
                accessLevel: leadOwned && !shared ? undefined : 'edit',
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
                    metadata: { path: '/shop', host: botMachine, homeDir: '/home/bot-owner', machineId: botMachine, bot: { kind: 'bot' } } }));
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
