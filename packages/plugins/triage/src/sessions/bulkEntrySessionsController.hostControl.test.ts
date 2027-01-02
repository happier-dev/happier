import { PLUGIN_ACTION_INPUT_SCHEMAS } from '@happier-dev/protocol';
import { projectSessionSpawnStartV1 } from '@happier-dev/protocol/sessions/creation/projectSessionSpawnStartV1';
import { TRIAGE_DEFAULT_FIX_ACTION_ID_V1 } from '@happier-dev/triage-protocol/v1';
import { startTriageEntrySession } from '../actions/entrySession.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import { buildAgentTargetKeyV2, type AgentExecutionTargetV1 } from '@happier-dev/plugin-sdk/agents';
import { checkoutProject, readTestCheckoutDefaults, readTestCheckoutSetting } from './testkit/projectCheckout.test-support.js';
import { describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createPluginActionHandlerUnavailableFixture } from '@happier-dev/plugin-sdk/testing';
import { createTestkitActionInvoker, createTestkitEntrySessionLinkWriter, spawnSuccess, testkitTriageActionId } from './testkit/entrySessionTestkit.test-support.js';
import { createTriageBulkEntrySessionsController, type TriageBulkHostV1, type TriageBulkSessionsRequestV1 } from './bulkEntrySessionsController.js';
import { TriageRunConfiguredActionInputV1Schema } from '../actions/configuredActionRunProtocol.js';
import { TriageStartEntrySessionInputV1Schema } from '../actions/entrySessionProtocol.js';
import { TRIAGE_DEFAULT_ACTIONS_V1 } from '../settings/actions.js';
import { testkitEntryRef } from '../corpus/testkit/observations.test-support.js';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { graphFixture, makeTaskStartRefuse } from '../internalTasks/taskGraph.test-support.js';
import { internalTaskRef } from '../internalTasks/source.js';
const entryRef = testkitEntryRef();
const request: TriageBulkSessionsRequestV1 = { action: TRIAGE_DEFAULT_ACTIONS_V1.find(action => action.actionId === 'fix')!,
    destination: 'oneSessionPerEntry', entries: [{ key: 'entry-one', entryRef, workflowSubject: 'issue',
        display: { scopeLabel: 'example/repository', locator: { v: 1 } },
        sourceInstance: { source: entryRef.source, sourceInstanceId: '11111111-1111-4111-8111-111111111111' }, presentation: { label: 'One issue' } }], unavailableKeys: ['missing-row'] };
const TASKS_MAY_START = { status: 'ok', scope: { serverId: 'server-a', accountId: 'account-one' }, todos: [], undoneOrder: [], completedOrder: [] };
describe('bulk host Action control preparation', () => {
    it.each([
        { name: 'one folder, a session each', destination: 'oneSessionPerEntry', placement: 'one', defaultAvailable: true },
        { name: 'one folder, one session for all', destination: 'oneSessionForAllEntries', placement: 'one', defaultAvailable: true },
        { name: 'two folders, a session each', destination: 'oneSessionPerEntry', placement: 'two', defaultAvailable: true },
        { name: 'two folders, one session for all', destination: 'oneSessionForAllEntries', placement: 'two', defaultAvailable: true },
        { name: 'the default is a Pool', destination: 'oneSessionPerEntry', placement: 'one', defaultAvailable: false },
    ] as const)('uses the saved Fix checkout with $name', async ({ destination, placement, defaultAvailable }) => {
        const repository = { kind: 'github', deployment: 'https://example.test', repository: 'example/repository' } as const;
        const agentTarget: AgentExecutionTargetV1 = { kind: 'agent', identity: { pluginId: 'happier.example.agent', localId: 'example' } };
        const targetKey = buildAgentTargetKeyV2(agentTarget);
        const entries = ['one', 'two'].map(key => ({ ...request.entries[0]!, key, repository,
            entryRef: testkitEntryRef({ kindId: 'issue', entryId: key }) }));
        const projects = (placement === 'one' ? [checkoutProject] : [checkoutProject, { ...checkoutProject, projectKey: 'other-project' }])
            .map((project, index) => ({ projectKey: { id: project.projectKey }, project, serverId: 'server-a',
                machineId: 'machine-a', rootPath: `/workspaces/${index}`, reachable: true, worktrees: [], forge: repository }));
        const chosen = projects.at(-1)!;
        const draft = { agentTarget, executionTarget: { serverId: chosen.serverId, machineId: chosen.machineId },
            directory: { kind: 'path', path: chosen.rootPath } };
        const selectActionInput = vi.fn(async (input: Parameters<TriageBulkHostV1['selectActionInput']>[0]) =>
            'projectQuery' in input
                ? { kind: 'sessionPlacement', candidate: chosen }
                : { kind: 'serverStartDraft', draft });
        const starts: ReturnType<typeof TriageStartEntrySessionInputV1Schema.parse>[] = [];
        const executeAction = async (ref: unknown, input: unknown) => {
            const actionId = testkitTriageActionId(ref);
            if (actionId === 'projects.list') return { items: projects, truncated: false };
            if (actionId === 'agents.backends.list') return {
                items: [{ targetKey, agentTarget, enabled: true }],
                // A Pool has no enabled default Agent key in this inventory.
                ...(defaultAvailable ? { defaultTargetKey: targetKey } : {}),
            };
            if (actionId !== 'sessions/start-entry-v1') throw new Error('Unexpected host Action: ' + actionId);
            starts.push(TriageStartEntrySessionInputV1Schema.parse(input));
            return { v: 1, type: 'linked', sessionId: `session-${starts.length}`, disposition: 'created',
                delivery: 'accepted', finalOpen: 'suppressed' };
        };
        const owner = createTriageBulkEntrySessionsController({
            executeAction, selectActionInput, version: () => ({ methods: ['selectActionInput'] }),
        } as unknown as TriageBulkHostV1);
        try {
            owner.getSnapshot().run({ ...request, destination, entries, unavailableKeys: [], action: {
                ...request.action, actionId: TRIAGE_DEFAULT_FIX_ACTION_ID_V1, profileId: null, workspaceMode: 'repository',
            } });
            expect((await owner.waitForSettled()).phase).toMatchObject({ kind: 'settled' });
            expect(selectActionInput.mock.calls.filter(([input]) => !('projectQuery' in input)))
                .toHaveLength(placement === 'two' || !defaultAvailable ? 1 : 0);
            expect(starts).toHaveLength(destination === 'oneSessionPerEntry' ? entries.length : 1);
            for (const { destination: started } of starts) expect(started).toMatchObject({
                materialization: { kind: 'selectedProject', directory: chosen.rootPath },
                spawn: { fixCheckout: 'pressed', agentTarget },
            });
        } finally {
            owner.dispose();
        }
    });
    it('asks once when the Preset of a Fix asks, and starts every issue where the person said', async () => {
        const repository = { kind: 'github', deployment: 'https://example.test', repository: 'example/repository' } as const;
        const agentTarget: AgentExecutionTargetV1 = { kind: 'agent', identity: { pluginId: 'happier.example.agent', localId: 'example' } };
        const targetKey = buildAgentTargetKeyV2(agentTarget);
        const entries = ['one', 'two'].map(key => ({ ...request.entries[0]!, key, repository,
            entryRef: testkitEntryRef({ kindId: 'issue', entryId: key }) }));
        const starts: ReturnType<typeof TriageStartEntrySessionInputV1Schema.parse>[] = [];
        const selectActionInput = vi.fn(async () => ({ kind: 'serverStartDraft', draft: { agentTarget,
            executionTarget: { serverId: 'server-a', machineId: 'machine-a' }, directory: { kind: 'path', path: '/chosen' } } }));
        const executeAction = async (ref: unknown, input: unknown) => {
            const actionId = testkitTriageActionId(ref);
            if (actionId === 'projects.list') return { items: [{ projectKey: { id: 'workspace' }, project: checkoutProject, serverId: 'server-a',
                machineId: 'machine-a', rootPath: '/workspaces/0', reachable: true, worktrees: [], forge: repository }], truncated: false };
            if (actionId === 'sessions.spawn.profiles.list') return { items: [{ id: 'profile-a', name: 'Fix',
                preferredAgentTargetKey: targetKey, checkout: 'ask' }] };
            if (actionId === 'agents.backends.list') return { items: [{ targetKey, agentTarget, enabled: true }] };
            if (actionId !== 'sessions/start-entry-v1') throw new Error('Unexpected host Action: ' + actionId);
            starts.push(TriageStartEntrySessionInputV1Schema.parse(input));
            return { v: 1, type: 'linked', sessionId: `session-${starts.length}`, disposition: 'created',
                delivery: 'accepted', finalOpen: 'suppressed' };
        };
        const owner = createTriageBulkEntrySessionsController({
            executeAction, selectActionInput, version: () => ({ methods: ['selectActionInput'] }),
        } as unknown as TriageBulkHostV1);
        try {
            owner.getSnapshot().run({ ...request, entries, unavailableKeys: [], action: {
                ...request.action, actionId: TRIAGE_DEFAULT_FIX_ACTION_ID_V1, profileId: 'profile-a', workspaceMode: 'repository',
            } });
            expect((await owner.waitForSettled()).phase).toMatchObject({ kind: 'settled' });
            expect(selectActionInput).toHaveBeenCalledTimes(1);
            expect(selectActionInput).toHaveBeenCalledWith(expect.objectContaining({
                draft: expect.objectContaining({ directory: '/workspaces/0' }) }), expect.anything());
            expect(starts.map(start => start.destination)).toMatchObject(entries.map(() => ({
                materialization: { kind: 'selectedProject', directory: '/chosen' } })));
            // The answer stands: no saved choice may move or refuse it afterwards.
            for (const { destination } of starts) expect(destination).not.toMatchObject({ spawn: { fixCheckout: expect.anything() } });
        } finally {
            owner.dispose();
        }
    });
    it.each(['available', 'unavailable'] as const)('starts selected issues when the first Project checkout choice is %s', async availability => {
        const fix = availability === 'unavailable';
        const repository = { kind: 'github', deployment: 'https://example.test', repository: 'example/repository' } as const;
        const agentTarget: AgentExecutionTargetV1 = { kind: 'agent', identity: { pluginId: 'happier.example.agent', localId: 'example' } };
        const targetKey = buildAgentTargetKeyV2(agentTarget);
        const otherRepository = { ...repository, repository: 'example/other' };
        const destinations = fix ? [repository, otherRepository] : [repository, repository, otherRepository];
        const entries = destinations.map((selectedRepository, index) => {
            const key = `issue-${index}`;
            const entry = request.entries[0]!;
            return { ...entry, key, entryRef: testkitEntryRef({ kindId: 'issue', entryId: key }), repository: selectedRepository };
        });
        const otherProject = { ...checkoutProject, projectKey: 'other-project' };
        const projectReads: string[] = [];
        let accountReads = 0;
        const starts: ReturnType<typeof TriageStartEntrySessionInputV1Schema.parse>[] = [];
        const invoker = createTestkitActionInvoker({ spawn: [spawnSuccess({ sessionId: 'healthy-session' })] });
        const linkSession = createTestkitEntrySessionLinkWriter(createTestkitCorpusCollections().collections);
        const selectActionInput = vi.fn(async () => ({ kind: 'cancelled' }));
        const executeAction = async (ref: unknown, input: unknown) => {
            const actionId = testkitTriageActionId(ref);
            if (actionId === 'projects.list') return { items: [checkoutProject, otherProject].map((project, index) => ({
                projectKey: { id: `workspace-${index}` }, project, serverId: 'server-a',
                machineId: 'machine-a', rootPath: `/workspaces/${index}`, reachable: true, worktrees: [], forge: index ? otherRepository : repository,
            })), truncated: false };
            if (actionId === 'projects.sessionDefaults.get') {
                const expected = projectReads.length === 0 ? checkoutProject : otherProject;
                projectReads.push(expected.projectKey);
                return readTestCheckoutDefaults(input, { unavailable: fix && expected === checkoutProject }, expected);
            }
            if (actionId === 'settings.get') {
                accountReads++;
                return readTestCheckoutSetting(input);
            }
            if (actionId === 'sessions.spawn.profiles.list') return { items: [{ id: 'profile-a', name: 'Fix',
                preferredAgentTargetKey: targetKey }] };
            if (actionId === 'agents.backends.list') return { items: [{ targetKey, agentTarget, enabled: true }] };
            if (actionId !== 'sessions/start-entry-v1') throw new Error('Unexpected host Action: ' + actionId);
            const start = TriageStartEntrySessionInputV1Schema.parse(input);
            starts.push(start);
            if (fix) return await startTriageEntrySession(start, {
                linkSession,
                execute: async (id, value, options) => {
                    if (id === 'session.spawn_new') {
                        const decision = projectSessionSpawnStartV1(PLUGIN_ACTION_INPUT_SCHEMAS['session.spawn_new'].parse(value), {
                            documents: { projectCheckout: start.entryRef?.entryId === entries[0]!.entryRef.entryId ? null : undefined },
                            managed: {}, routingFor: key => key === targetKey ? { key, target: agentTarget } : undefined,
                        });
                        if (!decision.ok) {
                            const refused = createTestkitActionInvoker({
                                spawn: [{ type: 'error', code: decision.refusal.code, retryable: false }],
                            });
                            return refused.execute(id, value, options);
                        }
                    }
                    return invoker.execute(id, value, options);
                },
            });
            return { v: 1, type: 'linked', sessionId: `session-${starts.length}`, disposition: 'created',
                delivery: 'accepted', finalOpen: 'suppressed' };
        };
        const owner = createTriageBulkEntrySessionsController({
            executeAction, selectActionInput, version: () => ({ methods: ['selectActionInput'] }),
        } as unknown as TriageBulkHostV1);
        try {
            owner.getSnapshot().run({ ...request, entries, unavailableKeys: [], action: {
                ...request.action, actionId: fix ? TRIAGE_DEFAULT_FIX_ACTION_ID_V1 : 'custom-fix',
                profileId: 'profile-a', workspaceMode: 'repository',
            } });
            const { phase } = await owner.waitForSettled();
            expect(starts.map(start => start.entryRef)).toEqual(entries.map(entry => entry.entryRef));
            if (fix) {
                expect(phase).toMatchObject({ kind: 'settled', results: [
                    { status: 'settled', outcome: { start: { type: 'creationFailed', failureCode: 'session_checkout_choice_unavailable' },
                        entries: [{ entryRef: entries[0]!.entryRef, session: 'notCreated' }] } },
                    { status: 'settled', outcome: { start: { type: 'linked', sessionId: 'healthy-session' } } },
                ] });
                expect(starts.map(start => start.destination)).toMatchObject(['/workspaces/0', '/workspaces/1'].map(directory => ({
                    spawn: { fixCheckout: 'pressed' }, materialization: { kind: 'selectedProject', directory },
                })));
                expect(invoker.callsFor('session.spawn_new').map(call => call.input)).toEqual([
                    expect.objectContaining({ directory: { kind: 'path', path: '/workspaces/1' }, fixCheckout: 'pressed' }),
                ]);
                expect(projectReads).toEqual([]);
                expect(accountReads).toBe(0);
                expect(selectActionInput).not.toHaveBeenCalled();
                return;
            }
            expect(starts.map(start => start.destination.materialization)).toMatchObject(
                ['/workspaces/0', '/workspaces/0', '/workspaces/1'].map(directory => ({ kind: 'selectedProject', directory })),
            );
            expect(projectReads).toEqual([checkoutProject.projectKey, otherProject.projectKey]);
            expect(accountReads).toBe(1);
            expect(selectActionInput).not.toHaveBeenCalled();
        } finally { owner.dispose(); }
    });

    it('starts one Session for three issues when Fix is sent together, without taking them', async () => {
        const entries = Array.from({ length: 3 }, (_, index) => {
            const entry = request.entries[0]!;
            return { ...entry, key: `issue-${index}`, entryRef: { ...entry.entryRef, entryId: `${index}` } };
        });
        const starts: ReturnType<typeof TriageStartEntrySessionInputV1Schema.parse>[] = [];
        const executeAction = async (ref: unknown, input: unknown) => {
            const actionId = testkitTriageActionId(ref);
            if (actionId === 'projects.list') return { items: [], truncated: false };
            if (actionId === 'sessions/link-entry-v1') return { v: 1, status: 'linked' };
            if (actionId !== 'sessions/start-entry-v1') throw new Error('Unexpected host Action: ' + actionId);
            starts.push(TriageStartEntrySessionInputV1Schema.parse(input));
            return { v: 1, type: 'linked', sessionId: 'session-one', disposition: 'created',
                delivery: 'accepted', finalOpen: 'suppressed' };
        };
        const owner = createTriageBulkEntrySessionsController({ executeAction } as unknown as TriageBulkHostV1);
        try {
            owner.getSnapshot().run({ ...request, entries, destination: 'oneSessionForAllEntries', unavailableKeys: [],
                settlementForEntries: () => ({
                    executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.example.agent', localId: 'example' } },
                    directory: { kind: 'path', path: '/workspaces/example' },
                }) });
            expect((await owner.waitForSettled()).phase).toMatchObject({ kind: 'settled', results: [
                { status: 'settled', outcome: { start: { type: 'linked', sessionId: 'session-one' } } },
            ] });
            expect(starts).toHaveLength(1);
            expect(starts[0]?.take).toBeUndefined();
            expect(starts[0]?.delivery?.attachments.map(attachment => attachment.entryRef)).toEqual(entries.map(entry => entry.entryRef));
        } finally { owner.dispose(); }
    });
    it('sends each Task version to Take and continues the rest of a batch after a concurrent claim', async () => {
        const graph = await graphFixture();
        graph.rows.set('todo.task-1', { value: { ...graph.readStored('old'), id: 'task-1' }, version: 11 });
        makeTaskStartRefuse(graph, 'task-1', 'claimed');
        const entries = Array.from({ length: 21 }, (_, index) => {
            const entryRef = internalTaskRef(`task-${index}`, 'account-one', 'account-one');
            return { ...request.entries[0]!, entryRef, key: entryRef.entryId,
                take: { expectedVersion: index + 10 } };
        });
        const takes: unknown[] = [];
        const executeAction = async (ref: unknown, input: unknown) => {
            const actionId = testkitTriageActionId(ref);
            if (actionId === 'projects.list') return { items: [], truncated: false };
            if (actionId === 'tasks.internal.list') return TASKS_MAY_START;
            if (actionId !== 'sessions/start-entry-v1') throw new Error('Unexpected host Action: ' + actionId);
            const start = TriageStartEntrySessionInputV1Schema.parse(input);
            takes.push([start.entryRef.entryId, start.take]);
            if (start.entryRef.entryId === entries[1]!.key) {
                return projectNativeJsonValueForTransport(await graph.kit.invokeAction(actionId, projectNativeJsonValueForTransport(start)));
            }
            return { v: 1, type: 'linked', sessionId: `session-${start.entryRef.entryId}`, disposition: 'created',
                delivery: 'accepted', finalOpen: 'suppressed' };
        };
        const owner = createTriageBulkEntrySessionsController({ executeAction } as unknown as TriageBulkHostV1);
        try {
            owner.getSnapshot().run({ ...request, entries, unavailableKeys: [], settlementForEntries: () => ({
                executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.example.agent', localId: 'example' } },
                directory: { kind: 'path', path: '/workspaces/example' },
            }) });
            const snapshot = await owner.waitForSettled();
            expect(takes).toEqual(entries.map(entry => [entry.key, entry.take]));
            expect(snapshot.phase).toMatchObject({ kind: 'settled', results: [
                { outcome: { start: { type: 'linked' } } },
                { outcome: { start: { type: 'creationFailed', failureCode: 'task_claimed' } } },
                ...entries.slice(2).map(() => ({ outcome: { start: { type: 'linked' } } })),
            ] });
            expect(snapshot.retryable).toBe(false);
        } finally { owner.dispose(); await graph.kit.dispose(); }
    });
    it('says why the Home could not check the Tasks, starts none, and starts them on the next press', async () => {
        const entryRef = internalTaskRef('task-one', 'account-one', 'account-one');
        const started: string[] = [];
        let answer: unknown = { status: 'failed', reason: 'spending_unavailable' };
        const executeAction = async (ref: unknown, input: unknown) => {
            const actionId = testkitTriageActionId(ref);
            if (actionId === 'projects.list') return { items: [], truncated: false };
            if (actionId === 'tasks.internal.list') return answer;
            if (actionId !== 'sessions/start-entry-v1') throw new Error('Unexpected host Action: ' + actionId);
            started.push(TriageStartEntrySessionInputV1Schema.parse(input).entryRef.entryId);
            return { v: 1, type: 'linked', sessionId: 'session-one', disposition: 'created',
                delivery: 'accepted', finalOpen: 'suppressed' };
        };
        const owner = createTriageBulkEntrySessionsController({ executeAction } as unknown as TriageBulkHostV1);
        const press = async () => {
            owner.getSnapshot().run({ ...request, unavailableKeys: [],
                entries: [{ ...request.entries[0]!, entryRef, key: entryRef.entryId, take: { expectedVersion: 10 } }],
                settlementForEntries: () => ({
                    executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.example.agent', localId: 'example' } },
                    directory: { kind: 'path', path: '/workspaces/example' },
                }) });
            return (await owner.waitForSettled()).phase;
        };
        try {
            expect(await press()).toMatchObject({ kind: 'unavailable', reason: 'dispatch', failure: { codes: ['spending_unavailable'] } });
            expect(started).toEqual([]);
            answer = TASKS_MAY_START;
            expect(await press()).toMatchObject({ kind: 'settled', results: [{ outcome: { start: { type: 'linked' } } }] });
            expect(started).toEqual([entryRef.entryId]);
        } finally { owner.dispose(); }
    });
    it('keeps pre-handler admission refusal and the original key available for explicit recovery', async () => {
        const creationKeys: string[] = [];
        let admissionRefused = true;
        const executeAction = async (ref: unknown, input: unknown) => {
            const actionId = testkitTriageActionId(ref);
            if (actionId === 'projects.list') return { items: [], truncated: false };
            if (actionId === 'actions/read-v1') return { v: 1, availability: 'parsed', revision: '1', actions: [request.action] };
            if (actionId === 'sessions/start-entry-v1') {
                const start = TriageStartEntrySessionInputV1Schema.parse(input);
                if (start.destination.kind !== 'new') throw new Error('Expected a new Session');
                creationKeys.push(start.destination.creationKey);
                if (admissionRefused) throw createPluginActionHandlerUnavailableFixture();
                throw new Error('An actually dispatched request lost its answer');
            }
            throw new Error('Unexpected host Action: ' + actionId);
        };
        const owner = createTriageBulkEntrySessionsController({ executeAction } as unknown as TriageBulkHostV1);
        try {
            owner.getSnapshot().run({ ...request, settlementForEntries: () => ({
                executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.example.agent', localId: 'example' } },
                directory: { kind: 'path', path: '/workspaces/example' },
            }) });
            await owner.waitForSettled();
            expect(owner.getSnapshot().phase).toMatchObject({ kind: 'settled', results: [{ status: 'notStarted' }],
                failure: { codes: ['plugin_action_handler_missing'] } });
            expect(owner.getRecovery()?.units[0]?.result).toMatchObject({ status: 'notStarted', creationKey: creationKeys[0] });
            admissionRefused = false;
            owner.getSnapshot().retry();
            await owner.waitForSettled();
            expect(creationKeys).toHaveLength(2);
            expect(creationKeys[1]).toBe(creationKeys[0]);
            expect(owner.getSnapshot().phase).toMatchObject({ kind: 'settled', results: [{ status: 'unknownOutcome' }] });
            const phase = owner.getSnapshot().phase;
            expect(phase.kind === 'settled' ? phase.failure : 'not settled').toBeUndefined();
        } finally { owner.dispose(); }
    });
    it('reports the retry refusal without claiming the earlier start was resolved', async () => {
        let first = true;
        const creationKeys: string[] = [];
        const executeAction = async (ref: unknown, input: unknown) => {
            const actionId = testkitTriageActionId(ref);
            if (actionId === 'projects.list') return { items: [], truncated: false };
            if (actionId === 'actions/read-v1') return { v: 1, availability: 'parsed', revision: '1', actions: [request.action] };
            if (actionId !== 'sessions/start-entry-v1') throw new Error('Unexpected host Action: ' + actionId);
            const { destination } = TriageStartEntrySessionInputV1Schema.parse(input);
            if (destination.kind !== 'new') throw new Error('Expected a new Session');
            creationKeys.push(destination.creationKey);
            if (first) {
                first = false;
                throw new Error('The reply was lost');
            }
            return { v: 1, type: 'workspacePreparationFailed', reason: 'refused', retryable: false,
                failure: { codes: ['permission_denied'], requestId: 'refused-retry' } };
        };
        const owner = createTriageBulkEntrySessionsController({ executeAction } as unknown as TriageBulkHostV1);
        try {
            owner.getSnapshot().run({ ...request, settlementForEntries: () => ({
                executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.example.agent', localId: 'example' } },
                directory: { kind: 'path', path: '/workspaces/example' },
            }) });
            expect((await owner.waitForSettled()).phase).toMatchObject({ kind: 'settled', results: [{ status: 'unknownOutcome' }] });
            owner.getSnapshot().retry();
            expect((await owner.waitForSettled()).phase).toMatchObject({
                kind: 'settled', results: [{ status: 'unknownOutcome' }], failure: { codes: ['permission_denied'], requestId: 'refused-retry' },
            });
            expect(creationKeys).toEqual([creationKeys[0], creationKeys[0]]);
        } finally { owner.dispose(); }
    });
    it('says why every unit of a bulk start was refused', async () => {
        const executeAction = async (ref: unknown) => {
            const actionId = testkitTriageActionId(ref);
            if (actionId === 'projects.list') return { items: [], truncated: false };
            if (actionId === 'sessions/start-entry-v1') throw new PluginError({ code: 'action_not_admitted', details: { requestId: 'refused-17' } });
            throw new Error('Unexpected host Action: ' + actionId);
        };
        const owner = createTriageBulkEntrySessionsController({ executeAction } as unknown as TriageBulkHostV1);
        try {
            owner.getSnapshot().run({ ...request, entries: [request.entries[0]!, { ...request.entries[0]!, key: 'entry-two', entryRef: testkitEntryRef({ entryId: '18' }) }],
                settlementForEntries: () => ({
                    executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.example.agent', localId: 'example' } },
                    directory: { kind: 'path', path: '/workspaces/example' },
                }) });
            expect((await owner.waitForSettled()).phase).toMatchObject({ kind: 'settled', results: [{ status: 'unknownOutcome' }, { status: 'unknownOutcome' }],
                failure: { codes: ['action_not_admitted'], requestId: 'refused-17' } });
        } finally { owner.dispose(); }
    });
    it('retains a typed partial bulk failure at physical Action settlement', async () => {
        const owner = createTriageBulkEntrySessionsController({} as TriageBulkHostV1);
        try {
            await owner.getSnapshot().prepareAction(request, { signal: new AbortController().signal });
            owner.getSnapshot().settleAction({ status: 'success', result: {
                v: 1, handoff: { kind: 'entryExecution', status: 'bulk' }, status: 'bulk', results: [],
                failure: { codes: ['catalog_busy'], requestId: 'bulk-partial-17' },
            } });
            expect(owner.getSnapshot().phase).toMatchObject({ kind: 'settled',
                failure: { codes: ['catalog_busy'], requestId: 'bulk-partial-17' } });
        } finally { owner.dispose(); }
    });
    it('keeps partial results and exposes the refusal when the configured Action was disabled', async () => {
        let enabled = true;
        const starts: string[] = [];
        const entries = [request.entries[0]!, { ...request.entries[0]!, key: 'entry-two', entryRef: testkitEntryRef({ entryId: '18' }) }];
        const executeAction = async (ref: unknown, input: unknown) => {
            const actionId = testkitTriageActionId(ref);
            if (actionId === 'projects.list') return { items: [], truncated: false };
            if (actionId === 'actions/read-v1') return { v: 1, availability: 'parsed', revision: '1', actions: [{ ...request.action, enabled }] };
            if (actionId === 'sessions/start-entry-v1') {
                const { entryRef } = TriageStartEntrySessionInputV1Schema.parse(input);
                starts.push(entryRef.entryId);
                if (entryRef.entryId === '18') throw createPluginActionHandlerUnavailableFixture();
                return { v: 1, type: 'linked', sessionId: 'session-one', disposition: 'created',
                    delivery: 'accepted', finalOpen: 'suppressed' };
            }
            throw new Error('Unexpected host Action: ' + actionId);
        };
        const owner = createTriageBulkEntrySessionsController({ executeAction } as unknown as TriageBulkHostV1);
        try {
            owner.getSnapshot().run({ ...request, entries, settlementForEntries: () => ({
                executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.example.agent', localId: 'example' } },
                directory: { kind: 'path', path: '/workspaces/example' },
            }) });
            const { phase: initial } = await owner.waitForSettled();
            expect(initial).toMatchObject({ kind: 'settled', results: [
                { status: 'settled', outcome: { start: { sessionId: 'session-one' } } }, { status: 'notStarted' },
            ] });
            enabled = false;
            owner.getSnapshot().retry();
            const { phase: refused } = await owner.waitForSettled();
            expect(refused).toEqual({ ...initial, retryRefusal: 'actionInapplicable' });
            expect(starts).toEqual(['17', '18']);
        } finally { owner.dispose(); }
    });
    it('clears a prior typed retry failure after the next retry completes', async () => {
        let catalogAvailable = false;
        const executeAction = vi.fn(async (ref: unknown) => {
            const actionId = testkitTriageActionId(ref);
            if (actionId === 'projects.list') return { items: [], truncated: false };
            if (actionId === 'actions/read-v1') {
                if (!catalogAvailable) throw new PluginError({ code: 'catalog_busy', details: { requestId: 'bulk-retry-17' } });
                return { v: 1, availability: 'parsed', revision: '1', actions: [request.action] };
            }
            if (actionId === 'sessions/start-entry-v1') throw new Error('The dispatched unit has an unknown outcome');
            throw new Error('Unexpected Action: ' + actionId);
        });
        // The host Action transport is the system boundary; the real controller owns retry and settlement.
        const owner = createTriageBulkEntrySessionsController({ executeAction } as unknown as TriageBulkHostV1);
        try {
            owner.getSnapshot().run({ ...request, settlementForEntries: () => ({
                executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.example.agent', localId: 'example' } },
                directory: { kind: 'path', path: '/workspaces/example' },
            }) });
            await owner.waitForSettled();
            expect(owner.getSnapshot().phase).toMatchObject({ kind: 'settled', results: [{ status: 'unknownOutcome' }] });
            owner.getSnapshot().retry();
            await owner.waitForSettled();
            expect(owner.getSnapshot().phase).toMatchObject({ kind: 'settled',
                failure: { codes: ['catalog_busy'], requestId: 'bulk-retry-17' } });
            catalogAvailable = true;
            owner.getSnapshot().retry();
            await owner.waitForSettled();
            expect(owner.getSnapshot().phase).toMatchObject({ kind: 'settled', results: [{ status: 'unknownOutcome' }] });
            const phase = owner.getSnapshot().phase;
            expect(phase.kind === 'settled' ? phase.failure : 'not settled').toBeUndefined();
        } finally { owner.dispose(); }
    });
    it('replaces physical outcomes when automation starts a different bulk run', async () => {
        const owner = createTriageBulkEntrySessionsController({} as TriageBulkHostV1);
        try {
            await owner.getSnapshot().prepareAction(request, { signal: new AbortController().signal });
            owner.getSnapshot().settleAction({ status: 'success', result: { v: 1, handoff: { kind: 'entryExecution', status: 'bulk' }, status: 'bulk', results: [] } });
            owner.getSnapshot().run({ ...request, entries: [] });
            expect(owner.getSnapshot().phase).toMatchObject({ kind: 'unavailable', reason: 'noEntriesAvailable' });
            expect(owner.getSnapshot().configuredResult).toBeNull();
        } finally { owner.dispose(); }
    });
    it('does not silently clear an admitted run when its gesture lifetime is aborted', async () => {
        const owner = createTriageBulkEntrySessionsController({} as TriageBulkHostV1);
        const lifetime = new AbortController();
        try {
            await owner.getSnapshot().prepareAction(request, { signal: lifetime.signal });
            lifetime.abort();
            expect(owner.getSnapshot().phase).toMatchObject({ kind: 'unavailable', reason: 'handoffOutcomeUnknown' });
            expect(owner.getSnapshot().retryable).toBe(false);
            expect(await owner.getSnapshot().prepareAction(request, { signal: new AbortController().signal })).toBeNull();
        } finally { owner.dispose(); }
    });
    it('prepares the entire selected run without invoking units and preserves skipped selected keys on settlement', async () => {
        const executeAction = vi.fn(async () => { throw Error('Only a physical host press invokes'); });
        const owner = createTriageBulkEntrySessionsController({ executeAction } as unknown as TriageBulkHostV1);
        try {
            const prepared = await owner.getSnapshot().prepareAction(request, { signal: new AbortController().signal });
            const input = TriageRunConfiguredActionInputV1Schema.parse(prepared?.input);
            expect(input.handoff.context).toEqual({ kind: 'entries', destination: 'oneSessionPerEntry',
                entries: [{ entryRef, sourceInstanceId: request.entries[0]!.sourceInstance.sourceInstanceId }] });
            expect(executeAction).not.toHaveBeenCalled();
            owner.getSnapshot().settleAction({ status: 'success', result: { v: 1, handoff: { kind: 'entryExecution', status: 'bulk' }, status: 'bulk',
                results: [{ creationKey: 'creation-one', entryRefs: [entryRef], status: 'notStarted' }] } });
            expect(owner.getSnapshot().phase).toMatchObject({ kind: 'settled', selectionKeys: ['entry-one', 'missing-row'], unavailableKeys: ['missing-row'],
                results: [{ status: 'notStarted', unit: { creationKey: 'creation-one', entries: [request.entries[0]] } }] });
            const lastSettlement = owner.getSnapshot().phase;
            await owner.getSnapshot().prepareAction(request, { signal: new AbortController().signal });
            owner.getSnapshot().settleAction({ status: 'outcomeUnknown', code: 'timeout', message: 'Lost response' });
            expect(owner.getSnapshot().phase).toMatchObject({ kind: 'unavailable', reason: 'handoffOutcomeUnknown', lastSettlement });
            expect(owner.getSnapshot().retryable).toBe(false);
        } finally { owner.dispose(); }
    });
});
