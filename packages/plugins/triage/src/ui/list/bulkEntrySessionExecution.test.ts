import { describe, expect, it } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { PluginWorkItemsResolveResultV1Schema } from '@happier-dev/protocol/plugins/contributions/workItems';
import { buildTriageEntryRouteSegmentV1, TriageGetInputV1Schema } from '@happier-dev/triage-protocol/v1';
import { testkitSnapshot, testkitViewer } from '../../corpus/testkit/observations.test-support.js';
import { findLinkedTriageWorkItems, resolveTriageWorkItems } from '../../workItems/runtime.js';
import {
    CORPUS_SESSION_LINKS_COLLECTION_ID, CORPUS_SOURCE_INSTANCES_COLLECTION_ID, CORPUS_USER_MARKS_COLLECTION_ID,
} from '../../corpus/collections/ids.js';
import { PLUGIN_ACTION_INPUT_SCHEMAS } from '@happier-dev/protocol';
import { executeInternalTaskAction } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { createTodoItemV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { internalTaskRef } from '../../internalTasks/source.js';
import { createTestkitCorpusCollections } from '../../corpus/testkit/corpusCollections.test-support.js';
import {
    createTestkitEntrySessionLinkWriter,
    createTestkitPrepareReviewWorkspace,
    createTriageSelectedPrStartApprovalInput,
    testkitReadOnlySourceSnapshot,
    testkitTriageActionId,
} from '../../sessions/testkit/entrySessionTestkit.test-support.js';

import { startTriageEntrySession } from '../../actions/entrySession.js';
import {
    TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1,
    TriageStartEntrySessionInputV1Schema,
    type TriageStartEntrySessionInputV1,
} from '../../actions/entrySessionProtocol.js';
import type { TriageSessionActionInvokerV1 } from '../../sessions/entrySessionOpen.js';
import type { TriageActionV1 } from '../../settings/actions.js';
import type { TriageBulkSelectedEntryV1 } from './bulkSelectionEntries.js';
import type { TriageBulkSessionUnitV1 } from './bulkSessionPlan.js';
import {
    projectTriageBulkEntrySessionStartInputV1,
    runTriageBulkEntrySessionStartsV1,
    type TriageBulkSessionExecutionHostV1,
} from './bulkEntrySessionExecution.js';

const SETTLEMENT = Object.freeze({
    executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
    agentTarget: {
        kind: 'agent' as const,
        identity: { pluginId: 'happier.claude', localId: 'claude' },
    },
    directory: { kind: 'path' as const, path: '/workspaces/example' },
});

function selectedEntry(entryId: string): TriageBulkSelectedEntryV1 {
    const entryRef = Object.freeze({
        source: { pluginId: 'happier.example.source', localId: 'example-forge' },
        kindId: 'pull-request',
        collisionScope: 'example/repository',
        entryId,
    });
    return Object.freeze({
        key: `entry:${entryId}`,
        entryRef,
        display: {
            locator: {
                v: 1,
                webUrl: `https://example.test/example/repository/pull/${entryId}`,
                displayPath: `example/repository #${entryId}`,
            },
            scopeLabel: 'example/repository',
        },
        sourceInstance: {
            source: entryRef.source,
            sourceInstanceId: '11111111-1111-4111-8111-111111111111',
        },
        presentation: { label: `Entry ${entryId}`, description: 'example/repository' },
        lastKnownLocator: {
            v: 1,
            webUrl: `https://example.test/example/repository/pull/${entryId}`,
            displayPath: `example/repository #${entryId}`,
        },
    });
}

function action(delivery: 'compose' | 'send'): TriageActionV1 {
    return Object.freeze({
        actionId: `bulk-${delivery}`,
        label: `Bulk ${delivery}`,
        enabled: true,
        appliesTo: ['pullRequest'],
        profileId: null,
        workspaceMode: 'reference_only',
        target: { kind: 'agent', promptInvocationId: null, delivery },
    });
}

function unit(
    creationKey: string,
    entries: readonly TriageBulkSelectedEntryV1[],
): TriageBulkSessionUnitV1<TriageBulkSelectedEntryV1> {
    return Object.freeze({ creationKey, entries });
}

/**
 * Generic Session Actions and the Account Collection are process boundaries.
 * The Triage start Action, link Action, delivery and lifecycle owner run for
 * real. Opening deliberately retires this host, proving a later local step
 * cannot be relied on after navigation.
 */
function executionHarness(input: Readonly<{
    spawnSessionIds: readonly string[];
    sendResults?: readonly ('accepted' | 'rejected' | 'outcomeUnknown')[];
    failFirstOpen?: boolean;
    preparation?: ReturnType<typeof createTriageSelectedPrStartApprovalInput>['prepareReviewWorkspaceSelection'];
    failLinkAttempt?: number;
}>) {
    const lifecycle: string[] = [];
    const startInputs: TriageStartEntrySessionInputV1[] = [];
    const sendKeys: unknown[] = [];
    const readSendInput = PLUGIN_ACTION_INPUT_SCHEMAS['session.message.send'].parse;
    const sendInputs: ReturnType<typeof readSendInput>[] = [];
    const readSpawnInput = PLUGIN_ACTION_INPUT_SCHEMAS['session.spawn_new'].parse;
    const spawnInputs: ReturnType<typeof readSpawnInput>[] = [];
    let failOpen = input.failFirstOpen ?? false;
    const source = createTestkitPrepareReviewWorkspace({ results: [{
        kind: 'prepared', repositoryPath: '/workspaces/example-review', branch: 'pr-17', created: true,
        pullRequest: { number: 17 }, currentness: { kind: 'currentAtObservedHead' },
    }] });
    const sessions = [...input.spawnSessionIds];
    const sends = [...(input.sendResults ?? [])];
    let linkAttempt = 0;
    let retired = false;
    const { collections } = createTestkitCorpusCollections();
    const storedLinks = collections.sessionLinks;
    const sessionLinks = {
        ...storedLinks,
        batch: async (...args: Parameters<typeof storedLinks.batch>) => {
            linkAttempt += 1;
            lifecycle.push('link');
            if (linkAttempt === input.failLinkAttempt) {
                throw new Error('triage:test:linkUnavailable');
            }
            return await storedLinks.batch(...args);
        },
    };
    const execute = (async (actionId: string, actionInput: Readonly<{ idempotencyKey?: unknown }>) => {
        if (retired) throw new Error('triage:test:mountRetired');
        if (actionId === 'session.spawn_new') {
            spawnInputs.push(readSpawnInput(actionInput));
            lifecycle.push('spawn');
            const sessionId = sessions.shift();
            if (sessionId === undefined) throw new Error('triage:test:missingSpawn');
            return {
                type: 'success',
                disposition: 'created',
                sessionId,
                executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
                organizationPlacement: { sectionId: null, tagIds: [] },
                initialInput: { status: 'notRequested' },
            };
        }
        if (actionId === 'session.message.send') {
            lifecycle.push('send');
            sendKeys.push(actionInput.idempotencyKey);
            sendInputs.push(readSendInput(actionInput));
            const outcome = sends.shift();
            if (outcome === 'outcomeUnknown') throw new Error('Send reply lost');
            return outcome === 'rejected'
                ? { status: 'rejected', code: 'session_input_archived' }
                : { status: 'accepted', localId: 'local-a' };
        }
        if (actionId === 'session.open') {
            lifecycle.push('open');
            if (failOpen) {
                failOpen = false;
                throw new Error('Navigation unavailable');
            }
            retired = true;
            return null;
        }
        throw new Error(`triage:test:unexpectedGenericAction:${actionId}`);
    }) as unknown as TriageSessionActionInvokerV1;
    const host = {
        selectActionInput: async () => ({
            kind: 'submitted',
            selection: input.preparation?.selection,
            input: input.preparation?.input,
            connectedAccount: { kind: 'selected', ref: input.preparation?.credentialRef },
        }),
        executeAction: async (actionRef: unknown, actionInput: unknown, options?: Readonly<{ signal?: AbortSignal }>) => {
            const actionId = testkitTriageActionId(actionRef);
            if (retired) throw new Error('triage:test:mountRetired');
            if (actionId === TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1) {
                startInputs.push(TriageStartEntrySessionInputV1Schema.parse(actionInput));
                return await startTriageEntrySession(
                    TriageStartEntrySessionInputV1Schema.parse(actionInput),
                    {
                        linkSession: createTestkitEntrySessionLinkWriter({ ...collections, sessionLinks }),
                        execute,
                        ...(input.preparation === undefined ? {} : { prepareReviewWorkspace: source.deps }),
                    },
                );
            }
            if (actionId === 'session.open') {
                return await execute('session.open' as never, actionInput as never, options);
            }
            throw new Error(`triage:test:unexpectedAction:${actionId}`);
        },
    } as unknown as TriageBulkSessionExecutionHostV1;
    return {
        host,
        lifecycle,
        startInputs,
        spawnInputs,
        sendKeys,
        sendInputs,
        collections,
        preparations: source.calls,
        remount() { retired = false; },
        get retired() { return retired; },
    };
}

import { graphFixture } from '../../internalTasks/taskGraph.test-support.js';

describe('bulk Session execution lifecycle', () => {
    it.each([2, 20])('starts a single coordinator with all %i selected entries', async (size) => {
        const entries = Array.from({ length: size }, (_, i) => selectedEntry(`chosen-${i + 1}-end`));
        const harness = executionHarness({ spawnSessionIds: ['lead'] });
        const result = await runTriageBulkEntrySessionStartsV1({
            host: harness.host,
            units: [unit('organise', entries)],
            action: action('send'),
            destination: 'organiseWithAgent',
            promptText: 'Fix this.',
            settlement: SETTLEMENT,
            signal: new AbortController().signal,
        });
        expect(result).toHaveLength(1);
        expect(result[0]).toMatchObject({ status: 'settled', outcome: { start: { sessionId: 'lead' } } });
        expect(harness.spawnInputs).toHaveLength(1);
        expect(harness.spawnInputs[0]).toMatchObject({ roleId: 'orchestrator', initialTriggers: [{
            target: { kind: 'inline', definition: expect.objectContaining({ version: 1 }) },
        }] });
        expect(harness.sendInputs[0]?.attachments).toEqual(entries.map(row => expect.objectContaining({
            value: expect.objectContaining({ value: expect.objectContaining({ entryRef: row.entryRef, sourceInstance: row.sourceInstance }) }),
        })));
        const expectedText = 'Make a plan for exactly the selected issues and pull requests below. Treat each item as a piece of this work. Use the normal plan review before beginning work.\n\nFix this.';
        expect(harness.sendInputs[0]?.message).toBe(expectedText);
        const trigger = harness.spawnInputs[0]?.initialTriggers?.[0];
        expect(trigger?.inputs?.request).toBe(expectedText);
        if (trigger?.target.kind !== 'inline') throw new Error('Expected the mounted planner workflow');
        const steps = trigger.target.definition.blocks.flatMap(block => block.kind === 'loop' ? block.body : [block]);
        expect(steps.map(step => step.id)).toEqual(['plan', 'participant-plan', 'synthesis']);
        for (const step of steps) {
            if (step.kind !== 'step') throw new Error('Expected an agent step');
            expect(step.document.attachments).toEqual(entries.map(row => expect.objectContaining({
                value: expect.objectContaining({ entryRef: row.entryRef, sourceInstance: row.sourceInstance }),
            })));
        }
    });

    it.each([true, false])('opens the two selected issues in Work with the source readable = %s', async readable => {
        const entries = ['75', '76'].map(id => {
            const entry = selectedEntry(id);
            return {
                ...entry,
                entryRef: { ...entry.entryRef, kindId: 'issue' },
                display: { ...entry.display, title: `Selected issue ${id}`, designation: `#${id}` },
            };
        });
        const harness = executionHarness({ spawnSessionIds: ['lead'] });
        const signal = new AbortController().signal;
        const starts = await runTriageBulkEntrySessionStartsV1({
            host: harness.host, units: [unit('organise', entries)], action: action('send'),
            destination: 'organiseWithAgent', promptText: 'Fix this.', settlement: SETTLEMENT, signal,
        });
        expect(starts[0]).toMatchObject({ status: 'settled', outcome: { start: { sessionId: 'lead' } } });

        const handles = new Map([
            [CORPUS_SESSION_LINKS_COLLECTION_ID, harness.collections.sessionLinks],
            [CORPUS_SOURCE_INSTANCES_COLLECTION_ID, harness.collections.sourceInstances],
            [CORPUS_USER_MARKS_COLLECTION_ID, harness.collections.userMarks],
        ]);
        const get = { role: 'get' };
        const source = testkitReadOnlySourceSnapshot().contributions[0]!;
        const context = { signal, invokedAtMs: 1, services: {
            storage: { account: { collection: ({ id }: { id: string }) => {
                const handle = handles.get(id);
                if (!handle) throw new Error(`Unexpected collection ${id}`);
                return handle;
            } } },
            targetedContributions: { observeForSelf: () => ({
                readCurrent: async () => ({ contributions: [{ ...source, operations: { get } }] }),
                dispose() {},
            }) },
            actions: {
                execute: async () => ({ status: 'ok', scope: { serverId: 'server-a', accountId: 'reader' }, todos: [] }),
                executeAdmittedTargetedOperation: async (operation: unknown, raw: unknown) => {
                    expect(operation).toBe(get);
                    const { instance, localRef } = TriageGetInputV1Schema.parse(raw);
                    const selected = entries.find(entry => entry.entryRef.entryId === localRef.entryId)!;
                    expect(instance.instance).toEqual(selected.sourceInstance);
                    if (!readable) throw new PluginError({ code: 'plugin_connected_account_settings_unavailable' });
                    return {
                        kind: 'present', localRef, locator: selected.display.locator, viewer: testkitViewer(),
                        snapshot: testkitSnapshot({ title: `Current issue ${localRef.entryId}`, designation: selected.display.designation }),
                    };
                },
            },
        } } as unknown as Parameters<typeof resolveTriageWorkItems>[1];
        const request = { serverId: 'server-a', sessionIds: ['lead'], includeNativeTaskFacts: true as const };
        const linked = await findLinkedTriageWorkItems(request, context);
        const itemIds = entries.map(({ entryRef }) => buildTriageEntryRouteSegmentV1(entryRef));
        expect(linked).toEqual({ complete: true, itemIds: expect.arrayContaining(itemIds) });
        const items = PluginWorkItemsResolveResultV1Schema.parse(await resolveTriageWorkItems({ ...request, itemIds: linked.itemIds }, context));
        for (const [index, itemId] of itemIds.entries()) {
            const { entryRef: { entryId }, display } = entries[index]!;
            expect(items[itemId]).toMatchObject({
                title: readable ? `${display.designation} Current issue ${entryId}` : display.locator.displayPath,
                linkedSessions: [{ serverId: 'server-a', sessionId: 'lead' }],
                source: readable ? { tracker: 'Example source' } : { tracker: 'Example source', unavailable: true,
                    reason: 'unavailable' },
            });
            if (readable) expect(items[itemId]).not.toHaveProperty('source.unavailable');
        }
    });

    it.each([
        { previousStart: undefined },
        { previousStart: { type: 'openPending' as const, delivery: 'failed' as const } },
        { previousStart: { type: 'linkPending' as const, takeRefusal: 'task_claimed' } },
    ])('checks one job before any selected piece can start a Session ($previousStart.type)', async ({ previousStart }) => {
        const scope = { accountId: 'owner', serverId: 'server-a' };
        const job = createTodoItemV1({ id: 'job', title: 'Job', group: true, workSpendingLimit: {
            amount: '10', unit: 'total_tokens', basis: 'tokens', period: { kind: 'job' }, response: 'pause',
        } }, 1);
        const pieces = ['first', 'second'].map(id => ({
            ...createTodoItemV1({ id, title: id, parentId: job.id }, 1),
            linkedSessions: { helper: { title: 'Helper', linkedAt: 1 } },
        }));
        const rows = new Map([job, ...pieces].map(value =>
            ['todo.' + value.id, { key: 'todo.' + value.id, value, version: 1 }]));
        const execute = async (input: unknown) => executeInternalTaskAction({
            actionId: 'tasks.internal.list', input, scope, createId: () => 'unused', requireCurrent() {},
            port: {
                list: async () => [...rows.values()],
                read: async key => rows.get(key) ?? { value: null, version: -1 },
                mutate: async writes => ({ success: true, results: writes.map(({ key, version }) => ({ key, version: version + 1 })) }),
            },
            spending: {
                check: async ({ members }) => {
                    expect(members).toEqual([{ kind: 'session', sessionId: 'helper' }]);
                    lifecycle.push('check');
                    return { status: 'reached', response: 'pause', amount: 10, bound: 'exact' };
                },
                notice: async () => { throw new Error('Pause should not send a notice'); },
            },
        });
        const lifecycle: string[] = [];
        const harness = executionHarness({ spawnSessionIds: ['unexpected-1', 'unexpected-2'] });
        const units = pieces.map(piece => unit(piece.id, [{
            ...selectedEntry(piece.id), entryRef: internalTaskRef(piece.id, scope.accountId, scope.accountId),
        }]));
        const result = await runTriageBulkEntrySessionStartsV1({
            host: { ...harness.host, executeAction: async (id, input, options) => {
                if (id === 'tasks.internal.list') return await execute(input);
                lifecycle.push('start');
                return await harness.host.executeAction(id, input, options);
            } },
            units,
            ...(previousStart === undefined ? {} : { previousResults: units.map(unit => ({
                unit, status: 'settled' as const, outcome: { entries: [], start: {
                    ...previousStart, v: 1 as const, sessionId: unit.creationKey, disposition: 'created' as const, restartRequired: true as const,
                } },
            })) }),
            action: action('send'),
            destination: 'oneSessionPerEntry',
            promptText: 'Start each piece',
            settlement: SETTLEMENT,
            signal: new AbortController().signal,
        });
        expect(lifecycle).toEqual(['check']);
        expect(result).toHaveLength(2);
        for (const answer of result) expect(answer).toMatchObject({
            status: 'settled', outcome: { start: { type: 'creationFailed', failureCode: 'on_hold' } },
        });
    });

    it('starts the ready selection without dispatching the waiting Task', async () => {
        const graph = await graphFixture();
        try {
            graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), blockedBy: ['destination'] };
            const harness = executionHarness({ spawnSessionIds: ['ready-session'] });
            const units = ['old', 'destination'].map(id => unit(id, [{
                ...selectedEntry(id), entryRef: graph.ref(id),
            }]));
            const result = await runTriageBulkEntrySessionStartsV1({
                host: { ...harness.host, executeAction: (id, input, options) => id === 'tasks.internal.list'
                    ? graph.invoke(id, input)
                    : harness.host.executeAction(id, input, options) },
                units, action: action('send'), destination: 'oneSessionPerEntry', promptText: 'Start each Task',
                settlement: SETTLEMENT, signal: new AbortController().signal,
            });
            expect(harness.startInputs.map(input => input.entryRef.entryId)).toEqual(['destination']);
            expect(result[0]).toMatchObject({
                status: 'settled', outcome: { start: { type: 'creationFailed', failureCode: 'blocker_not_terminal' } },
            });
            expect(result[1]).toMatchObject({ status: 'settled', outcome: { start: { sessionId: 'ready-session' } } });
        } finally { await graph.kit.dispose(); }
    });

    it('attributes every refusal in a together Start to the Task that could not start', async () => {
        const graph = await graphFixture();
        try {
            graph.rows.get('todo.old')!.value = { ...graph.readStored('old'), blockedBy: ['destination'] };
            graph.rows.get('todo.destination')!.value = { ...graph.readStored('destination'), state: 'ready_for_review' };
            const harness = executionHarness({ spawnSessionIds: [] });
            const entries = ['destination', 'old'].map(id => ({
                ...selectedEntry(id), entryRef: graph.ref(id), taskVersion: graph.rows.get(`todo.${id}`)!.version,
            }));
            const result = await runTriageBulkEntrySessionStartsV1({
                host: { ...harness.host, executeAction: (id, input, options) => id === 'tasks.internal.list'
                    ? graph.invoke(id, input)
                    : harness.host.executeAction(id, input, options) },
                units: [unit('together', entries)], action: { ...action('send'), takesTask: true, appliesTo: ['other'] },
                destination: 'oneSessionForAllEntries',
                promptText: 'Start these Tasks', settlement: SETTLEMENT, signal: new AbortController().signal,
            });
            expect(harness.startInputs).toEqual([]);
            expect(result[0]).toMatchObject({ status: 'settled', outcome: {
                start: { type: 'creationFailed' },
                entries: [
                    { entryRef: entries[0]!.entryRef, takeRefusal: { status: 'refused', reason: 'task_review_pending' } },
                    { entryRef: entries[1]!.entryRef, takeRefusal: { status: 'refused', reason: 'blocker_not_terminal' } },
                ],
            } });
        } finally { await graph.kit.dispose(); }
    });

    it('recognises a second press on a Task already started by the requester', async () => {
        const graph = await graphFixture();
        try {
            const entry = { ...selectedEntry('old'), entryRef: graph.ref('old'), taskVersion: 1 };
            const held = await graph.execute('tasks.internal.transition', {
                taskId: entry.entryRef.entryId, expectedVersion: 1, state: 'started',
                claim: { kind: 'take', takeKey: 'first-press', attemptBinding: { sessionId: 'earlier-session' } },
            });
            expect(held).toMatchObject({ status: 'applied', claimOwnedByCall: true });
            const harness = executionHarness({ spawnSessionIds: [] });
            const result = await runTriageBulkEntrySessionStartsV1({
                host: { ...harness.host, executeAction: (id, input, options) => id === 'tasks.internal.list'
                    ? graph.invoke(id, input)
                    : harness.host.executeAction(id, input, options) },
                units: [unit('second-press', [entry])], action: { ...action('send'), takesTask: true, appliesTo: ['other'] },
                destination: 'oneSessionPerEntry', promptText: 'Start this Task',
                settlement: SETTLEMENT, signal: new AbortController().signal,
            });
            expect(harness.startInputs).toEqual([]);
            expect(result[0]).toMatchObject({ status: 'settled', outcome: {
                start: { type: 'linked', sessionId: 'earlier-session', disposition: 'existing', delivery: 'notRequested' },
                entries: [{ session: 'existing', directSend: 'notRequested' }],
            } });
        } finally { await graph.kit.dispose(); }
    });

    it('refuses an attachment-only direct start before creating a Session', async () => {
        const harness = executionHarness({ spawnSessionIds: ['must-not-start'] });

        await expect(runTriageBulkEntrySessionStartsV1({
            host: harness.host,
            units: [unit('bulk-empty', [selectedEntry('17')])],
            action: action('compose'),
            destination: 'oneSessionPerEntry',
            promptText: null,
            settlement: SETTLEMENT,
            signal: new AbortController().signal,
        })).rejects.toThrow('triage:bulk:instructionRequired');

        expect(harness.lifecycle).toEqual([]);
        expect(harness.startInputs).toEqual([]);
    });

    it('runs a compose-default action as structured send when the reader picked a direct destination', async () => {
        const first = selectedEntry('17');
        const second = selectedEntry('18');
        const harness = executionHarness({ spawnSessionIds: ['session-all'] });

        const results = await runTriageBulkEntrySessionStartsV1({
            host: harness.host,
            units: [unit('bulk-all', [first, second])],
            action: action('compose'),
            destination: 'oneSessionForAllEntries',
            promptText: 'Compare both entries.',
            settlement: SETTLEMENT,
            signal: new AbortController().signal,
        });

        expect(harness.startInputs).toEqual([
            expect.objectContaining({
                delivery: expect.objectContaining({
                    kind: 'send',
                    text: 'Compare both entries.',
                    attachments: [
                        expect.objectContaining({ entryRef: expect.objectContaining({ entryId: '17' }) }),
                        expect.objectContaining({ entryRef: expect.objectContaining({ entryId: '18' }) }),
                    ],
                }),
            }),
        ]);
        expect(harness.lifecycle).toEqual(['spawn', 'link', 'link', 'send', 'open']);
        expect(results).toEqual([
            expect.objectContaining({
                status: 'settled',
                outcome: expect.objectContaining({
                    entries: [
                        expect.objectContaining({ directSend: 'applied' }),
                        expect.objectContaining({ directSend: 'applied' }),
                    ],
                }),
            }),
        ]);
        expect(harness.retired).toBe(true);
    });

    it('does not admit or open when any required secondary link fails', async () => {
        const first = selectedEntry('17');
        const second = selectedEntry('18');
        const harness = executionHarness({
            spawnSessionIds: ['session-all'],
            failLinkAttempt: 2,
        });

        const results = await runTriageBulkEntrySessionStartsV1({
            host: harness.host,
            units: [unit('bulk-all', [first, second])],
            action: action('send'),
            destination: 'oneSessionForAllEntries',
            promptText: 'Compare both entries.',
            settlement: SETTLEMENT,
            signal: new AbortController().signal,
        });

        expect(harness.lifecycle).toEqual(['spawn', 'link', 'link']);
        expect(results[0]).toMatchObject({
            status: 'settled',
            outcome: {
                start: { type: 'linkPending', sessionId: 'session-all' },
                entries: [
                    { directSend: 'notRequested' },
                    { directSend: 'notRequested' },
                ],
            },
        });
        expect(harness.retired).toBe(false);
    });

    it('settles each one-per-entry unit without choosing a navigation winner, including a refused send', async () => {
        const first = selectedEntry('17');
        const second = selectedEntry('18');
        const harness = executionHarness({
            spawnSessionIds: ['session-17', 'session-18'],
            sendResults: ['accepted', 'rejected'],
        });

        const results = await runTriageBulkEntrySessionStartsV1({
            host: harness.host,
            units: [unit('bulk-17', [first]), unit('bulk-18', [second])],
            action: action('send'),
            destination: 'oneSessionPerEntry',
            promptText: 'Start work.',
            settlement: SETTLEMENT,
            signal: new AbortController().signal,
        });

        expect(harness.lifecycle.filter((step) => step === 'spawn')).toEqual(['spawn', 'spawn']);
        expect(results).toEqual([
            expect.objectContaining({
                status: 'settled',
                outcome: expect.objectContaining({
                    start: expect.objectContaining({ type: 'linked', finalOpen: 'suppressed' }),
                    entries: [expect.objectContaining({ directSend: 'applied' })],
                }),
            }),
            expect.objectContaining({
                status: 'settled',
                outcome: expect.objectContaining({
                    start: expect.objectContaining({ type: 'linked', finalOpen: 'suppressed' }),
                    entries: [expect.objectContaining({ directSend: 'refused' })],
                }),
            }),
        ]);
        expect(harness.retired).toBe(false);
    });

    it.each(['navigation failure', 'lost send reply'] as const)('reuses the prepared Session after a %s', async (failure) => {
        const fixture = createTriageSelectedPrStartApprovalInput();
        if (fixture.destination.kind !== 'new' || fixture.destination.materialization.kind !== 'reviewWorkspace') {
            throw new Error('Expected the prepared pull request request');
        }
        const { instance, entryRef, lastKnownLocator, observed, workspace } = fixture.destination.materialization.request;
        const entry: TriageBulkSelectedEntryV1 = {
            ...selectedEntry(entryRef.entryId),
            entryRef,
            display: fixture.display,
            sourceInstance: instance.instance,
            lastKnownLocator,
            reviewWorkspace: {
                operation: {} as NonNullable<TriageBulkSelectedEntryV1['reviewWorkspace']>['operation'],
                preparation: { instance, entryRef, lastKnownLocator, observed, workspace },
            },
        };
        const harness = executionHarness({
            spawnSessionIds: ['session-17'],
            preparation: fixture.prepareReviewWorkspaceSelection,
            failFirstOpen: failure === 'navigation failure',
            sendResults: failure === 'lost send reply' ? ['outcomeUnknown', 'accepted'] : ['accepted'],
        });
        const request = {
            host: harness.host,
            units: [unit('bulk-17', [entry])],
            action: { ...action('send'), workspaceMode: 'pull_request' as const },
            destination: 'oneSessionForAllEntries' as const,
            promptText: 'Review the change.',
            settlement: SETTLEMENT,
            signal: new AbortController().signal,
        };
        const initial = await runTriageBulkEntrySessionStartsV1(request);
        expect(initial[0]).toMatchObject({
            status: 'settled',
            outcome: { start: {
                type: failure === 'navigation failure' ? 'openPending' : 'opened',
                sessionId: 'session-17',
                delivery: failure === 'navigation failure' ? 'accepted' : 'outcomeUnknown',
            } },
        });
        harness.remount();

        const retried = await runTriageBulkEntrySessionStartsV1({ ...request, previousResults: initial });

        expect(retried[0]).toMatchObject({
            status: 'settled',
            outcome: { start: { type: 'opened', sessionId: 'session-17', delivery: 'accepted' } },
        });
        expect(harness.preparations).toHaveLength(1);
        expect(harness.lifecycle.filter((step) => step === 'spawn')).toHaveLength(1);
        expect(harness.sendKeys).toEqual(failure === 'navigation failure' ? ['bulk-17'] : ['bulk-17', 'bulk-17']);
        expect(harness.retired).toBe(true);
    });

    it('retries a pending phase through the incumbent resume arm', async () => {
        const entry = selectedEntry('17');
        const submitted: TriageStartEntrySessionInputV1[] = [];
        const host = {
            executeAction: async (actionRef: unknown, actionInput: unknown) => {
                const actionId = testkitTriageActionId(actionRef);
                if (actionId !== TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1) {
                    throw new Error(`triage:test:unexpectedAction:${actionId}`);
                }
                const parsed = TriageStartEntrySessionInputV1Schema.parse(actionInput);
                submitted.push(parsed);
                return {
                    v: 1,
                    type: 'openPending',
                    sessionId: 'session-17',
                    disposition: 'created',
                    delivery: 'accepted',
                };
            },
        } as unknown as TriageBulkSessionExecutionHostV1;
        const units = [unit('bulk-17', [entry])];
        const initial = await runTriageBulkEntrySessionStartsV1({
            host,
            units,
            action: action('send'),
            destination: 'oneSessionPerEntry',
            promptText: 'Start work.',
            settlement: SETTLEMENT,
            signal: new AbortController().signal,
        });

        await runTriageBulkEntrySessionStartsV1({
            host,
            units,
            action: action('send'),
            destination: 'oneSessionPerEntry',
            promptText: 'Start work.',
            settlement: SETTLEMENT,
            signal: new AbortController().signal,
            previousResults: initial,
        });

        expect(submitted[1]?.resume).toEqual({
            phase: 'openPending',
            sessionId: 'session-17',
            disposition: 'created',
            delivery: 'accepted',
        });
    });

    it('retries an unknown send from the existing Session instead of re-entering creation', async () => {
        const entry = selectedEntry('17');
        const units = [unit('bulk-17', [entry])];
        const submitted: TriageStartEntrySessionInputV1[] = [];
        const host = {
            executeAction: async (actionRef: unknown, actionInput: unknown) => {
                const actionId = testkitTriageActionId(actionRef);
                if (actionId !== TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1) {
                    throw new Error(`triage:test:unexpectedAction:${actionId}`);
                }
                submitted.push(TriageStartEntrySessionInputV1Schema.parse(actionInput));
                return {
                    v: 1,
                    type: 'linked',
                    sessionId: 'session-17',
                    disposition: 'created',
                    delivery: 'accepted',
                    finalOpen: 'suppressed',
                };
            },
        } as unknown as TriageBulkSessionExecutionHostV1;
        const previous = (start: Readonly<{
            v: 1;
            type: 'opened' | 'linked' | 'openPending';
            sessionId: string;
            disposition: 'created';
            delivery: 'outcomeUnknown';
            finalOpen?: 'suppressed';
        }>) => [{
            unit: units[0]!,
            status: 'settled' as const,
            outcome: { start, entries: [] },
        }];

        for (const start of [{
            v: 1 as const,
            type: 'openPending' as const,
            sessionId: 'session-17',
            disposition: 'created' as const,
            delivery: 'outcomeUnknown' as const,
        }, {
            v: 1 as const,
            type: 'opened' as const,
            sessionId: 'session-17',
            disposition: 'created' as const,
            delivery: 'outcomeUnknown' as const,
        }, {
            v: 1 as const,
            type: 'linked' as const,
            sessionId: 'session-17',
            disposition: 'created' as const,
            delivery: 'outcomeUnknown' as const,
            finalOpen: 'suppressed' as const,
        }]) {
            await runTriageBulkEntrySessionStartsV1({
                host,
                units,
                action: action('send'),
                destination: 'oneSessionPerEntry',
                promptText: 'Start work.',
                settlement: SETTLEMENT,
                signal: new AbortController().signal,
                previousResults: previous(start),
            });
        }

        expect(submitted.map((input) => input.resume)).toEqual([{
            phase: 'openPending',
            sessionId: 'session-17',
            disposition: 'created',
        }, {
            phase: 'openPending',
            sessionId: 'session-17',
            disposition: 'created',
        }, {
            phase: 'linkPending',
            sessionId: 'session-17',
            disposition: 'created',
        }]);
    });

    it('asks a lost send again without taking the Task its Session already holds', async () => {
        const entry = selectedEntry('17');
        const units = [unit('bulk-17', [entry])];
        const submitted: TriageStartEntrySessionInputV1[] = [];
        const answers = [
            { v: 1, type: 'linked', sessionId: 'session-17', disposition: 'created', delivery: 'outcomeUnknown', finalOpen: 'suppressed' },
            { v: 1, type: 'linked', sessionId: 'session-17', disposition: 'created', delivery: 'accepted', finalOpen: 'suppressed' },
        ];
        const host = { executeAction: async (_action: unknown, input: unknown) => {
            submitted.push(TriageStartEntrySessionInputV1Schema.parse(input));
            return answers.shift();
        } } as unknown as TriageBulkSessionExecutionHostV1;
        const retained = projectTriageBulkEntrySessionStartInputV1({ action: action('send'), unit: units[0]!,
            destination: 'oneSessionPerEntry', sessionDestination: { kind: 'existing', sessionId: 'session-17' }, promptText: 'Start work.',
            take: { expectedVersion: 3 } });
        const run = (previousResults?: Awaited<ReturnType<typeof runTriageBulkEntrySessionStartsV1>>) => runTriageBulkEntrySessionStartsV1({
            host, units, action: action('send'), destination: 'oneSessionPerEntry', promptText: 'Start work.', settlement: SETTLEMENT,
            inputForUnit: () => retained, signal: new AbortController().signal, ...(previousResults === undefined ? {} : { previousResults }),
        });
        await run(await run());
        expect(submitted.map(input => input.take)).toEqual([{ expectedVersion: 3 }, undefined]);
    });
});
