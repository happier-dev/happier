import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it } from 'vitest';
import { INTERNAL_TASK_READ_ACTION_ID_V1, INTERNAL_TASK_TRANSITION_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { TaskResourcesListResponseV1Schema, type InternalTaskStartAdmissionV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { SessionSpawnNewMachineActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { executeInternalTaskAction, type AccountJsonKvRow } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { TRIAGE_DEFAULT_FIX_ACTION_ID_V1 } from '@happier-dev/triage-protocol/v1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { describeManagerRefusal } from './putUnderPresentation';
import { TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1 } from '../../../../../../packages/plugins/triage/src/actions/actionsCatalogProtocol';
import { TriageStartEntrySessionInputV1Schema, TriageStartEntrySessionResultV1Schema } from '../../../../../../packages/plugins/triage/src/actions/entrySessionProtocol';
import { CORPUS_SESSION_LINKS_COLLECTION_ID, CORPUS_SOURCE_INSTANCES_COLLECTION_ID } from '../../../../../../packages/plugins/triage/src/corpus/collections/ids';
import { createTestkitCorpusCollections } from '../../../../../../packages/plugins/triage/src/corpus/testkit/corpusCollections.test-support';
import { registeredTriageActionHandler, spawnSuccess, testkitTriageActionId } from '../../../../../../packages/plugins/triage/src/sessions/testkit/entrySessionTestkit.test-support';
import { TRIAGE_DEFAULT_ACTIONS_V1 } from '../../../../../../packages/plugins/triage/src/settings/actions';
import { PLUGIN_MANIFEST } from '../../../../../../packages/plugins/triage/src/manifest';

// The Home's HTTP and the two computers are the boundary. Everything the App decides in between is real.
const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
const { registerCurrentUiContextActionPort } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
const { createCurrentUiContextVoiceToolPort } = await import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort');
const { SessionWorkSourcesProvider } = await import('./sessionWorkSources');
const { readWorkPieceKey } = await import('./workPieces');
const { useWorkPieceVerbs } = await import('./useWorkPieceVerbs');
const { useMountedActionExecution } = await import('@/components/approvals/useMountedActionExecution');
const { planOwnTaskStart, startOwnTasks } = await import('./giveOwnTasks');

import type { SessionWorkSources } from './sessionWorkSources';
import type { WorkPieceOutcome, WorkPieceVerbs } from './useWorkPieceVerbs';
import type { WorkPiece } from './workPieces';

const start = { pluginId: 'happier.triage', localId: 'sessions/start-entry-v1' };

afterEach(async () => {
    rpc.state.interceptors.delete(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
    await standardCleanup();
    await account.reset();
});

it.each(['managed', 'without a lead', 'refused', 'retry'] as const)('starts a Task through the registered Triage Action (%s)', async scenario => {
    await account.restore({ accountId: 'nora', machines: [], currentAccount: true, serverIdentityId: 'srv_give_own_tasks' });
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const { serverId } = lifetime.scope;
    account.home.answer(serverId, 'GET /v1/tasks', { body: { selectionApplied: true, ...TaskResourcesListResponseV1Schema.parse({ tasks: [{
        ownerAccountId: 'nora', taskId: 'codes', access: 'owner', encryptionMode: 'plain', encryptedDataKey: null, version: 3,
        content: { t: 'plain', v: { id: 'codes', title: 'Codes that run out', done: false, state: 'unstarted', createdAt: 1, updatedAt: 1 } } }] }) } });
    const asked: { target: unknown; input: unknown }[] = [];
    const { collections } = createTestkitCorpusCollections();
    const handler = registeredTriageActionHandler(start.localId);
    const fix = TRIAGE_DEFAULT_ACTIONS_V1.find(({ actionId }) => actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1)!;
    let task: AccountJsonKvRow = { key: 'todo.codes', version: 3, value: {
        id: 'codes', title: 'Codes that run out', done: false, state: 'unstarted', createdAt: 1, updatedAt: 1,
    } };
    const storage = {
        read: async (key: string) => key === task.key ? task : { value: null, version: -1 },
        list: async () => [task],
        mutate: async ([next]: readonly AccountJsonKvRow[]) => {
            task = { ...next!, version: next!.version + 1 };
            return { success: true as const, results: [task] };
        },
    };
    const manager = scenario === 'without a lead' ? undefined : { sessionId: 'lead' };
    const refusal = { ok: false, error: 'manager_forbidden', reason: 'input' } as const;
    const births = new Map<string, { sessionId: string; manager: unknown }>();
    const requests: { creationKey: string; manager?: unknown }[] = [];
    const results: ReturnType<typeof TriageStartEntrySessionResultV1Schema.parse>[] = [];
    const deliveries: unknown[] = [];
    const services = {
        storage: { account: { collection: ({ id }: { id: string }) =>
            id === CORPUS_SESSION_LINKS_COLLECTION_ID ? collections.sessionLinks
                : id === CORPUS_SOURCE_INSTANCES_COLLECTION_ID ? collections.sourceInstances : collections.userMarks } },
        actions: { async execute(id: unknown, input: unknown, options?: { admittedTaskStart?: InternalTaskStartAdmissionV1 }) {
            const actionId = testkitTriageActionId(id);
            switch (actionId) {
                case TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1:
                    return { v: 1, availability: 'parsed', revision: 'r1', actions: [{ ...fix, target: {
                        kind: 'agent', promptInvocationId: null, seededFallbackInstruction: 'Work on it and commit.', delivery: 'compose',
                    } }] };
                case INTERNAL_TASK_READ_ACTION_ID_V1:
                case INTERNAL_TASK_TRANSITION_ACTION_ID_V1:
                    return executeInternalTaskAction({ actionId, input, scope: lifetime.scope,
                        port: storage, requireCurrent() {}, createId: () => 'unused', admittedTaskStart: options?.admittedTaskStart });
                case 'session.spawn_new': {
                    const request = SessionSpawnNewMachineActionInputV2Schema.parse(input);
                    if (!request.creationKey) throw new Error('Expected the birth key');
                    requests.push(request);
                    if (scenario === 'refused') return SessionSpawnNewActionResultV1Schema.parse({
                        type: 'error', code: refusal.error, details: refusal, retryable: false, effectAttempted: false,
                    });
                    const existing = births.get(request.creationKey);
                    const birth = existing ?? { sessionId: 'new-session', manager: request.manager };
                    births.set(request.creationKey, birth);
                    if (scenario === 'retry' && !existing) {
                        return { type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' };
                    }
                    return spawnSuccess({ sessionId: birth.sessionId, disposition: existing ? 'rejoined' : 'created' });
                }
                case 'session.message.send':
                    deliveries.push(input);
                    return { status: 'accepted', localId: 'first-message' };
                default: throw new Error(`Unexpected Triage Action ${JSON.stringify(id)}`);
            }
        } },
    };
    const boundary = await answerExternalActionAccountForHome(account.home, serverId, { actionId: 'action.invoke', tokenEpoch: 0,
        machineId: 'laptop', installationId: 'laptop-installation', additionalMachines: [{ machineId: 'studio', installationId: 'studio-installation' }],
        async execute(input, context) {
            asked.push({ target: context.target, input });
            const invoked = input as { input: unknown };
            const request = TriageStartEntrySessionInputV1Schema.parse(invoked.input);
            const result = TriageStartEntrySessionResultV1Schema.parse(await handler(
                request, { services, signal: new AbortController().signal } as unknown as Parameters<typeof handler>[1],
            ));
            results.push(result);
            return result;
        } });
    const ingested = ingestPluginManifestV2(PLUGIN_MANIFEST);
    if (!ingested.ok) throw new Error('Triage manifest must ingest');
    const declared = ingested.manifest.contributes.actions.find(({ id }) => id === start.localId)!;
    const declaration = PluginProjectedActionV2Schema.parse({ id: start.localId, pluginId: start.pluginId, title: 'Start', scopes: declared.scopes,
        surfaces: declared.surfaces, execution: { target: 'daemon' }, dangerLevel: declared.dangerLevel, confirmation: declared.confirmation,
        confirmationWhen: declared.confirmationWhen, occurrenceId: 'triage:current', available: true });
    rpc.intercept(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, () => ({ protocolVersion: 1, projection: {
        v: 2, generation: 1, actionsById: { [buildQualifiedPluginContributionKey(start)]: declaration } } }));
    await account.publishMachines(serverId, ['laptop', 'studio'].map(id => createMachineFixture({ id, activeAt: Date.now(), access: boundary.machine.access,
        installationId: `${id}-installation`, installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey })));
    const unregister = registerCurrentUiContextActionPort((invocationSurface, hostAction) =>
        createCurrentUiContextVoiceToolPort({ invocationSurface, hostAction, readProjection: () => null, readNavigationBinding: () => null,
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} } }));

    const address = { ownerAccountId: 'nora', taskId: 'codes' };
    const key = readWorkPieceKey({ kind: 'task', ...address });
    const piece = { key, title: 'Codes that run out', group: 'can_start', workerKeys: [] } as unknown as WorkPiece;
    const sources = { sessionId: 'lead', serverId, operationBinding: lifetime,
        taskItems: { sessionId: 'lead', scope: lifetime.scope, items: { linkedRefs: [], complete: true,
            items: new Map([['codes', { title: piece.title, task: { address, state: 'unstarted', version: 3, readiness: { ready: true } } }]]) } } } as unknown as SessionWorkSources;
    const to = {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        machineId: 'studio', directory: '/work/shop',
    } as const;
    let verbs!: WorkPieceVerbs;
    let outcome: WorkPieceOutcome | undefined;
    let unmanagedExecution!: ReturnType<typeof useMountedActionExecution>;
    function UnmanagedStart() {
        unmanagedExecution = useMountedActionExecution(lifetime.scope);
        return null;
    }
    function Bar() {
        verbs = useWorkPieceVerbs({ pieces: [piece], selection: new Set([key]), workers: [], onOutcome: value => { outcome = value; } });
        return null;
    }
    try {
        if (manager) {
            await renderScreen(<SessionWorkSourcesProvider value={sources}><Bar /></SessionWorkSourcesProvider>);
            await act(async () => { await verbs.give(to); });
        } else {
            // The Work screen requires its lead's binding. A generic Task start supplies its own Account scope.
            await renderScreen(<UnmanagedStart />);
            const planned = planOwnTaskStart({
                basis: { address, version: 3, state: 'unstarted', claimed: false }, title: piece.title, to, holders: [],
            });
            await act(async () => {
                const answers = await startOwnTasks(
                    (actionId, value, target) => unmanagedExecution.execute(actionId, value, { retainEffectResult: true, ...target }),
                    lifetime.scope, new Map([[key, planned]]),
                );
                expect(answers.get(key)).toEqual({ status: 'ok' });
            });
        }
        if (scenario === 'retry') {
            expect(outcome?.rows).toEqual([expect.objectContaining({ key, status: 'unknown' })]);
            expect(task.version).toBe(3);
            expect(deliveries).toEqual([]);
            await act(async () => { await verbs.retry(outcome!); });
            expect(requests[1]).toEqual(requests[0]);
            expect(results[1]).toMatchObject({ type: 'linked', sessionId: 'new-session', disposition: 'rejoined' });
        }
        expect(asked).toHaveLength(scenario === 'retry' ? 2 : 1);
        for (const request of asked) {
            expect(request).toMatchObject({ target: { kind: 'machine', machineId: 'studio' },
                input: { action: start, input: { take: { expectedVersion: 3 } } } });
        }
        for (const request of requests) {
            if (manager) expect(request.manager).toEqual(manager);
            else expect(request).not.toHaveProperty('manager');
        }
        if (scenario === 'refused') {
            expect(results).toEqual([expect.objectContaining({ type: 'creationFailed', failureCode: refusal.error,
                spawnFailure: expect.objectContaining({ details: refusal }) })]);
            expect(outcome?.rows).toEqual([expect.objectContaining({ key, status: 'failed', why: describeManagerRefusal(refusal.error) })]);
            expect(task.version).toBe(3);
            expect(births.size).toBe(0);
            expect(deliveries).toEqual([]);
        } else {
            if (manager) expect(outcome?.rows).toEqual([expect.objectContaining({ key, status: 'ok' })]);
            expect([...births.values()]).toEqual([{ sessionId: 'new-session', manager }]);
            expect(task).toMatchObject({ version: 4, value: { state: 'started', attemptBinding: { sessionId: 'new-session' } } });
            expect(deliveries).toHaveLength(1);
        }
    } finally { unregister(); }
});
