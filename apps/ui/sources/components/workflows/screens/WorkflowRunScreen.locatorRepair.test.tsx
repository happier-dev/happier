import 'fake-indexeddb/auto';
import { AuthTokenProvenanceSchema } from '@happier-dev/protocol/auth/authToken';
import { actionSpecToActionDefinitionV1, getActionSpec } from '@happier-dev/protocol/actions';
import { freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { deriveArtifactKindV1, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { storeWorkflowStepResult } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { workflowDefinitionPreviewStepsV1 } from '@happier-dev/protocol/workflows';
import { readWorkflowLocatorRepairSearchStepV1, workflowLocatorRepairDefinitionV1, workflowLocatorRepairAcceptedRunIdV1, workflowLocatorRepairSearchRunIdV1 } from '@happier-dev/protocol/workflows/workflowLocatorRepairV1';
import { WorkflowProgressEnvelopeV1Schema, type WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { sealWorkflowCheckpointStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, sealWorkflowRunAcceptedEnvelopesV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { WorkflowDefinitionV1Schema, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createWorkflowActionHttpTransport } from '@/dev/testkit/fixtures/workflowActionHttpTransport';
import { createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { AccountNoticeInvestigationBoundary } from '@/hooks/inbox/AccountNoticeInvestigationProvider';
import { ModalProvider } from '@/modal';
import { getStorage } from '@/sync/domains/state/storageStore';
import { refreshWorkflowRunsByIds } from '@/sync/engine/workflows/refreshWorkflowRun';
import { recordMachineRequestFailed } from '@/sync/domains/machines/reachability/machineReachability';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { describeAgentReadinessCause } from '@/components/sessions/model/sessionReadinessPresentation';
import { readWorkflowLocatorRepairScope, readWorkflowMissingControl } from '../run/workflowLocatorRepair';
import { WorkflowRunScreen } from './WorkflowRunScreen';
import { workflowLocatorRepair as english } from '@/text/translations/features/workflowLocatorRepair.en';
import { workflowLocatorRepair as polish } from '@/text/translations/features/workflowLocatorRepair.pl';
import { workflowLocatorRepair as russian } from '@/text/translations/features/workflowLocatorRepair.ru';

const routerSpy = vi.hoisted(() => ({ push: vi.fn(), back: vi.fn() }));
/** A phone opens a step as its own page, by its address. */
const address = vi.hoisted((): { invocationId?: string } => ({}));
const viewport = vi.hoisted(() => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }));
const RED = '11111111-1111-4111-8111-111111111111';
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ Dimensions: { get: () => viewport } }));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key, params) => params && Object.keys(params).length > 0 ? `${key} ${Object.values(params).join(' ')}` : key }));
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    router: routerSpy, pathname: () => '/', params: () => ({ runId: RED, ...address }) }).module);
vi.mock('expo-crypto', async () => ({ randomUUID: (await import('node:crypto')).randomUUID }));
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

const HOME = 'https://server-a';
const SUITE = '3ea4ae13-d39e-4d38-a295-9e35408883c0';
const TESTS = ['3ea4ae13-d39e-4d38-a295-9e35408883c1', '3ea4ae13-d39e-4d38-a295-9e35408883c2'] as const;
const STOPS = ['44444444-4444-4444-8444-444444444441', '44444444-4444-4444-8444-444444444442'] as const;
/** A third test for a suite that has one. */
const THIRD = { test: '3ea4ae13-d39e-4d38-a295-9e35408883c3', stop: '44444444-4444-4444-8444-444444444443' };
const ALL_STOPS = [...STOPS, THIRD.stop];
const ROOT = '77777777-7777-4777-8777-777777777777';
const CALLS = ['88888888-8888-4888-8888-888888888881', '88888888-8888-4888-8888-888888888882', '88888888-8888-4888-8888-888888888883'] as const;
const OLD = 'role=button[name="Save filter"]';
const AGENT = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
const NEW = 'role=button[name="Save view"]';
type Repair = 'verified' | Readonly<{ reason: 'no_answer' | 'no_replacement' | 'browser_proof_unavailable' | 'browser_proof_stale'; explanation?: string }>;
type StoredRun = Readonly<{ run: WorkflowRunSummaryV1; acceptedEnvelope: string; displayEnvelope: string; rows: ReturnType<typeof storedRow>[] }>;

const clickTest = (locator: string): WorkflowDefinitionV1 => WorkflowDefinitionV1Schema.parse({ version: 1, purpose: 'test', blocks: [{
    kind: 'action', id: 'save-filter', name: 'Click Save filter', actionId: 'browser.automation.click',
    input: { ...Object.fromEntries(Object.entries({ v: 1, automationRequestId: 'click', browserSessionId: 'ledger', viewId: 'ledger', navigationGeneration: 0,
        requestedBy: 'user', requesterRef: { kind: 'user', id: 'account-a' }, actionKind: 'click' }).map(([name, value]) => [name, { kind: 'literal', value }])),
    payload: { kind: 'literal', value: { locator, button: 'left' } } },
}] });
const NAMES = ['Save a filter', 'Rename a filter', 'Export the list'];
const suiteOf = (tests: readonly string[]) => WorkflowDefinitionV1Schema.parse({ version: 1, purpose: 'suite', blocks: tests.map((workflowRef, index) => (
    { kind: 'workflow', id: `test-${index}`, name: NAMES[index], workflowRef, input: {} })) });

const census = (runId: string, ownerAccountId: string) => WorkflowRunRecipientCensusResponseV1Schema.parse({ runId, ownerAccountId,
    access: ownerAccountId === 'account-a' ? 'owner' : 'view', encryptionMode: 'plain', visibleTeamId: null, dataEncryptionKey: null, callerDataEncryptionKey: null,
    recipients: [], ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } });

it('names the test of each loaded stop with the same missing control', () => {
    const invocations = STOPS.map((id, index) => createWorkflowInvocationIndexFixture({ id, runId: RED,
        lifecycle: 'failed', sequence: String(index + 1) }));
    const progressById = new Map(invocations.map((row, index) => [row.id, WorkflowProgressEnvelopeV1Schema.parse({
        kind: 'happier.workflow-progress.v1', logicalInvocationRecordId: row.id, blockKind: 'action', attempt: row.attempt,
        invocationPath: { blockId: 'save-filter', scope: [{ kind: 'workflow', blockId: `test-${index}` }] },
        reason: { code: 'selector_not_found' },
    })]));
    const children = Object.fromEntries(TESTS.map(id => [id, clickTest(OLD)]));
    const names = { run: 'Ledger', nodesById: new Map(TESTS.map((_, index) => [`test-${index}`, { label: NAMES[index]! }])) };
    const input = { definition: suiteOf(TESTS), children, progressById, selectedInvocationId: STOPS[0], names };
    const partly = readWorkflowMissingControl({ ...input, invocations: invocations.slice(0, 1), read: 'more' })!;
    expect(partly).toMatchObject({ occurrences: [STOPS[0]], read: 'more' });
    const control = readWorkflowMissingControl({ ...input, invocations, read: 'all' })!;
    expect(control).toMatchObject({ occurrences: [...STOPS], read: 'all' });
    expect([...control.tests].map(([occurrence, test]) => [occurrence, test.name])).toEqual(STOPS.map((stop, index) => [stop, NAMES[index]]));
});

describe('the tests a new Run runs again', () => {
    const SHARED = '3ea4ae13-d39e-4d38-a295-9e35408883c9';
    const call = (id: string, workflowRef: string) => ({ kind: 'workflow', id, name: id, workflowRef, input: {} });
    const into = (blockId: string) => ({ kind: 'workflow', blockId });
    /** Every scope is one stop at the same control; `accepted` are the ones a repair was found for. */
    const scopeOf = (blocks: readonly unknown[], stops: readonly (readonly object[])[], accepted: readonly number[], purpose: 'suite' | 'test' = 'suite') => {
        const id = (index: number) => `44444444-4444-4444-8444-44444444445${index}`;
        const invocations = stops.map((_, index) => createWorkflowInvocationIndexFixture({ id: id(index), runId: RED, lifecycle: 'failed', sequence: String(index + 1) }));
        const nests = WorkflowDefinitionV1Schema.parse({ version: 1, purpose: 'test', blocks: [call('first', SHARED), call('second', SHARED)] });
        const control = readWorkflowMissingControl({
            definition: WorkflowDefinitionV1Schema.parse({ version: 1, purpose, blocks }), children: { [TESTS[0]]: clickTest(OLD), [TESTS[1]]: nests, [SHARED]: clickTest(OLD) },
            invocations, read: 'all', selectedInvocationId: id(0), names: { run: 'Ledger',
                nodesById: new Map(['plain', 'nested', 'other', 'prepare'].map((label) => [label, { label }])) },
            progressById: new Map(stops.map((scope, index) => [id(index), WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
                logicalInvocationRecordId: id(index), blockKind: 'action', attempt: '0', invocationPath: { blockId: 'save-filter', scope }, reason: { code: 'selector_not_found' } })])) })!;
        const scope = readWorkflowLocatorRepairScope(control, { proposals: [], accepted: accepted.map(id), unresolved: [] });
        return { stopped: control.testCount, changed: scope.changed.map((test) => test.name), leftOut: scope.leftOut.flatMap((group) => group.tests.map((test) => test.name)), runsAgain: scope.runsAgain };
    };

    it('counts and names the suite’s own test, however often it calls the workflow that stopped', () => {
        expect(scopeOf([call('nested', TESTS[1]), call('other', TESTS[1]), call('plain', TESTS[0])],
            [[into('nested'), into('first')], [into('nested'), into('second')], [into('other'), into('first')], [into('plain')]], [0, 1, 2]))
            .toEqual({ stopped: 3, changed: ['nested', 'other'], leftOut: ['plain'], runsAgain: 2 });
    });

    it('names another test changed by a shared step and counts only the accepted test for the rerun', () => {
        expect(scopeOf([call('nested', TESTS[1]), call('other', TESTS[1]), call('plain', TESTS[0])],
            [[into('nested'), into('first')], [into('nested'), into('second')], [into('other'), into('first')], [into('plain')]], [0]))
            .toEqual({ stopped: 3, changed: ['nested', 'other'], leftOut: ['plain'], runsAgain: 1 });
    });

    it('counts each data row of a repeated test and says which row it is', () => {
        const repeat = { kind: 'loop', id: 'repeat', repetition: { kind: 'items', items: { kind: 'literal', value: ['a', 'b', 'c'] }, execution: 'sequential', failurePolicy: 'collect_outcomes' },
            body: [call('plain', TESTS[0])] };
        const row = (index: number) => [{ kind: 'iteration', blockId: 'repeat', index }, into('plain')];
        const { changed, ...rest } = scopeOf([repeat], [row(0), row(2)], [0, 1]);
        expect(rest).toEqual({ stopped: 2, leftOut: [], runsAgain: 2 });
        expect(changed).toEqual(['plain · workflowSuites.row 1', 'plain · workflowSuites.row 3']);
    });

    it('names each stopped browser size without its loaded occurrence structure', () => {
        const repeat = { kind: 'loop', id: 'sizes', repetition: { kind: 'items', execution: 'parallel', failurePolicy: 'collect_outcomes',
            items: { kind: 'literal', value: [
                { name: 'Phone', emulation: { kind: 'custom', width: 390, height: 844 } },
                { name: 'Desktop', emulation: { kind: 'custom', width: 900, height: 700 } },
            ] } },
            body: [{ ...call('plain', TESTS[0]), input: { browser_size: { kind: 'item', field: 'value', path: ['emulation'] } } }] };
        const row = (index: number) => [{ kind: 'iteration', blockId: 'sizes', index }, into('plain')];
        expect(scopeOf([repeat], [row(0), row(1)], [0, 1])).toEqual({
            stopped: 2, changed: ['plain · Phone', 'plain · Desktop'], leftOut: [], runsAgain: 2,
        });
    });

    it('promises no number once a repair is in the shared setup, or the Run is one test of its own', () => {
        const setup = { kind: 'group', id: 'setup', purpose: 'setup', body: [call('prepare', TESTS[0])] };
        expect(scopeOf([setup, call('plain', TESTS[0])], [[into('prepare')], [into('plain')]], [0, 1]))
            .toMatchObject({ changed: ['prepare', 'plain'], runsAgain: null });
        expect(scopeOf([call('nested', SHARED)], [[into('nested')]], [0], 'test')).toMatchObject({ changed: ['nested'], runsAgain: null });
    });
});

function storedRow(runId: string, owner: string, id: string, lifecycle: 'failed' | 'completed', sequence: number,
    progress: Record<string, unknown>, parentRecordId: string | null = null, memberOrdinal = 0) {
    const index = createWorkflowInvocationIndexFixture({ id, runId, lifecycle, parentRecordId, sequence: String(sequence), memberOrdinal: String(memberOrdinal) });
    return { index, parentRevision: 1, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId: owner, runId, recordId: id, sequence: index.sequence, parentRecordId,
            memberOrdinal: index.memberOrdinal, attempt: index.attempt },
        progress: WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', logicalInvocationRecordId: id, attempt: index.attempt, ...progress }) })) };
}

/** The Home's stored Runs and saved tests: the external system. Every parser and decision above it is the shipped one. */
function createHome(options: Readonly<{ owner?: string; stops?: number; savedInline?: boolean; thirdTest?: boolean;
    /** What the saved tests look for, and what the search finds. */ locators?: readonly [saved: string, found: string];
    /** So many records on the Run's first page; the rest need another one. */ firstPage?: number }> = {}) {
    const owner = options.owner ?? 'account-a';
    const tests = options.thirdTest ? [...TESTS, THIRD.test] : [...TESTS];
    const suite = suiteOf(tests);
    const [saved, found] = options.locators ?? [OLD, NEW];
    let refusesPages = false;
    const definitions = new Map<string, WorkflowDefinitionV1>();
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
    const saveDefinition = (id: string, definition: WorkflowDefinitionV1, bodyVersion = 1) => artifacts.replaceStoredRow({
        ...deriveArtifactKindV1({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 }), id, ownerAccountId: 'account-a', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion, seq: 1, createdAt: 1, updatedAt: bodyVersion,
        header: encodePlainArtifactStoredContent({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1, definitionId: id, revision: { headerVersion: 1, bodyVersion }, metadata: { title: 'Ledger' },
            previewSteps: workflowDefinitionPreviewStepsV1(definition.blocks) }),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1, definition }) }),
    });
    const readDefinition = (id: string) => WorkflowDefinitionV1Schema.parse(JSON.parse(artifacts.readPlainBody(id)!).definition);
    saveDefinition(SUITE, suite);
    for (const test of tests) saveDefinition(test, clickTest(saved));
    const runs = new Map<string, StoredRun>();
    const starts: Record<string, any>[] = [];
    const writes: string[] = [];
    let refusedWrite: string | null = null;
    const reads: string[] = [];
    let asks = false;
    let lacksAgent = false;
    let searchRefusal: string | null = null;
    const store = async (id: string, definition: WorkflowDefinitionV1, source: unknown, inputs: Record<string, unknown>, state: WorkflowRunSummaryV1['state'], rows: ReturnType<typeof storedRow>[]) => {
        const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition, admission: { kind: 'user' }, context: {
            source, inputs, machineId: 'machine-1', executionTarget: { kind: 'detached_run' }, origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } },
            workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
        } as never, effects: { resolveTargetAvailability: async () => true,
            // Without an Agent of its own the search takes the person's default, which their computer knows.
            readDefaultSessionAgentTarget: async () => AGENT, readScheduledRoleAgentInventory: async () => [{ target: AGENT, title: 'Codex' }],
            readWorkflowDefinition: async (ref) => ref.kind === 'artifact'
                ? { definition: readDefinition(ref.artifactId), sourceKey: ref.artifactId } : null,
            readActionContract: async (actionId) => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))) } });
        if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
        const over = ['succeeded', 'failed', 'cancelled'].includes(state);
        const run = createWorkflowRunSummaryFixture({ id, ownerAccountId: owner, state, workflowCustodyState: over ? 'settled' : 'pending', origin: { kind: 'direct' },
            sourceArtifactId: definition.purpose === 'suite' ? SUITE : null, ...(state === 'failed' ? { errorCode: 'workflow_tests_failed' } : {}),
            finishedAt: over ? '2026-09-08T10:01:00.000Z' : null } as never);
        definitions.set(id, definition);
        runs.set(id, { run, rows, ...sealWorkflowRunAcceptedEnvelopesV1({ mode: 'plain', accountId: owner, runId: id, acceptedSnapshot: accepted.snapshot }) });
        return run;
    };
    const savedSource = () => ({ kind: 'saved', definitionId: SUITE, revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: null });
    const update = (id: string, change: Partial<WorkflowRunSummaryV1>) => {
        const stored = runs.get(id)!;
        runs.set(id, { ...stored, run: createWorkflowRunSummaryFixture({ ...stored.run, revision: stored.run.revision + 1, ...change } as never) });
    };
    return {
        starts, writes, reads, runs, saveDefinition, readDefinition, update,
        /** The Home can't be written to for this one test. */
        set refusesWriteTo(id: string | null) { refusedWrite = id; },
        async artifactRequest(target: URL, init?: RequestInit) {
            const write = init?.method === 'POST' ? /^\/v1\/artifacts\/([^/]+)$/.exec(target.pathname)?.[1] : undefined;
            if (write !== undefined && write !== 'read' && write === refusedWrite) return Response.json({ error: 'artifact_write_unavailable' }, { status: 409 });
            const answer = await artifacts.handle(target.pathname + target.search, init);
            if (write !== undefined && write !== 'read' && answer?.ok) writes.push(write);
            return answer;
        },
        /** The first page still answers; the ones after it don't. */
        set refusesFurtherPages(value: boolean) { refusesPages = value; },
        /** The computer asks a person before it starts anything. */
        set asksFirst(value: boolean) { asks = value; },
        /** The Agent the search would use isn't on the computer. */
        set hasNoAgent(value: boolean) { lacksAgent = value; },
        /** Why the red Run's computer started no search, as it stores it when the Run ends. */
        set startedNoSearchBecause(code: string) { searchRefusal = code; },
        checkpoint: (id: string) => id !== RED || searchRefusal === null ? null : serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId: owner, runId: id }, checkpoint: { kind: 'happier.workflow-checkpoint.v1',
                locatorRepairSearch: { code: searchRefusal }, rootRecordId: ROOT, nextSequence: '9', frontier: { nextBlockOrdinal: 0, paused: false } } })),
        openRedRun: () => store(RED, suite, options.savedInline ? { kind: 'inline', sourceArtifactId: SUITE } : savedSource(), {}, 'failed', [
            storedRow(RED, owner, ROOT, 'failed', 0, { blockKind: 'root', invocationPath: { blockId: '$root', scope: [] } }),
            ...ALL_STOPS.slice(0, options.stops ?? tests.length).flatMap((id, index) => {
                const call = CALLS[index]!;
                const blockId = `test-${index}`;
                return [
                    storedRow(RED, owner, call, 'failed', 2 * index + 1,
                        { blockKind: 'workflow', invocationPath: { blockId, scope: [] } }, ROOT, index),
                    storedRow(RED, owner, id, 'failed', 2 * index + 2, {
                        blockKind: 'action', invocationPath: { blockId: 'save-filter', scope: [{ kind: 'workflow', blockId }] },
                        reason: { code: 'selector_not_found', message: 'No element matches the locator.' },
                    }, call),
                ];
            }),
        ]),
        /** `refused`: the stops whose test its computer couldn't take up, each with the owner's code. */
        storeAutomaticSearch(occurrences: readonly string[] = [STOPS[0]], refused: Readonly<Record<string, string>> = {}) {
            const repair = { runId: RED, occurrences: [...occurrences] };
            const taken = occurrences.filter((occurrence) => refused[occurrence] === undefined);
            const definition = workflowLocatorRepairDefinitionV1(repair, taken.map((occurrence) => ({ occurrence, definitionRef: tests[ALL_STOPS.indexOf(occurrence)]!,
                leafId: 'save-filter', oldLocator: OLD, revision: { headerVersion: 1, bodyVersion: 1 } })), taken.map(() => clickTest(OLD)), { agentTarget: AGENT },
                Object.entries(refused).map(([occurrence, errorCode]) => ({ kind: 'no_repair', occurrence, oldLocator: OLD, reason: 'source_refused', errorCode })));
            return store(workflowLocatorRepairSearchRunIdV1(RED), definition, { kind: 'inline' }, { repair }, 'running', []);
        },
        /** The finished work of a Run, as its computer stores it before the Account's Run wake reaches the App. */
        settle: (id: string, state: 'succeeded' | 'failed', errorCode = 'workflow_tests_failed') => update(id, { state, workflowCustodyState: 'settled', finishedAt: '2026-09-08T10:05:00.000Z',
            ...(state === 'failed' ? { errorCode } : {}) }),
        answerSearch(id: string, repairs: readonly Repair[]) {
            const search = readWorkflowLocatorRepairSearchStepV1(definitions.get(id)!)!;
            const row = storedRow(id, owner, '55555555-5555-4555-8555-555555555555', 'completed', 1, { blockKind: 'step', invocationPath: { blockId: search.step.id, scope: [] },
                execution: { kind: 'session', sessionId: 'search-session', localInputId: 'search-input' },
                result: storeWorkflowStepResult(search.step, { kind: 'locator_repair.v1', repairs: [...search.marker.targets.map((source, index) => {
                    const answer = repairs[index] ?? repairs[0]!;
                    return answer === 'verified' ? { kind: 'verified', occurrence: source.occurrence, source, locator: found, reason: 'Same place, same dialog.' }
                        : { kind: 'no_repair', occurrence: source.occurrence, ...answer };
                }), ...search.marker.refusals ?? []] } as never) });
            runs.set(id, { ...runs.get(id)!, rows: [row] });
            this.settle(id, 'succeeded');
        },
        async start(input: unknown) {
            starts.push(input as Record<string, unknown>);
            if (lacksAgent) return NO_AGENT;
            if (asks) return { kind: 'approval_request_created', artifactId: '66666666-6666-4666-8666-666666666666', actionId: 'workflow.run.start' };
            const request = WorkflowRunStartRequestV1Schema.parse(input);
            const run = request.source.kind === 'inline'
                ? await store(request.runId!, request.source.definition as WorkflowDefinitionV1, { kind: 'inline' }, (request.inputs ?? {}) as Record<string, unknown>, 'running', [])
                : await store(request.runId!, suite, savedSource(), {}, 'running', []);
            return { run, admission: 'created' };
        },
        storage(operation: Record<string, any>) {
            const listed = (ids: readonly string[]) => ids.flatMap((id) => runs.get(id) ?? []);
            const get = (id: string) => runs.get(id);
            switch (operation.operation) {
                case 'get': { const stored = get(operation.runId); reads.push(operation.runId);
                    return stored ? { run: stored.run, acceptedEnvelope: stored.acceptedEnvelope, checkpointEnvelope: this.checkpoint(operation.runId), resultEnvelope: null, keyCensus: census(operation.runId, owner) }
                        : Response.json({ error: 'run_not_found' }, { status: 404 }); }
                case 'list': {
                    const ids = operation.request?.runId ? [operation.request.runId] : operation.request?.runIds ?? operation.request?.filter?.runIds ?? [];
                    reads.push(...ids);
                    const found = listed(ids);
                    return { runs: found.map(({ run }) => run), displayEnvelopesByRunId: Object.fromEntries(found.map((stored) => [stored.run.id, stored.displayEnvelope])),
                        keyCensusByRunId: Object.fromEntries(found.map(({ run }) => [run.id, census(run.id, owner)])) };
                }
                case 'invocations.list': {
                    const scoped = Object.hasOwn(operation, 'parentRecordId');
                    const matching = (get(operation.runId)?.rows ?? []).filter(({ index }) =>
                        (!operation.lifecycles || operation.lifecycles.includes(index.lifecycle))
                        && (!scoped || index.parentRecordId === operation.parentRecordId)
                        && (operation.memberOrdinal === undefined || index.memberOrdinal === operation.memberOrdinal));
                    if (operation.cursor !== undefined && refusesPages) return Response.json({ error: 'storage_unavailable' }, { status: 503 });
                    const first = operation.runId === RED && !scoped ? options.firstPage ?? matching.length : matching.length;
                    const rows = operation.cursor === undefined ? matching.slice(0, first) : matching.slice(first);
                    return { parentRevision: 1, invocations: rows.map((row) => row.index), ...(operation.cursor === undefined && first < matching.length ? { nextCursor: 'page-2' } : {}), ...(operation.progressEnvelopes ? { keyCensus: census(operation.runId, owner),
                        progressEnvelopesByInvocationId: Object.fromEntries(rows.map((row) => [row.index.id, row.contentEnvelope])) } : {}) }; }
                case 'invocations.get': return { invocation: get(operation.runId)?.rows.find((row) => row.index.id === operation.invocationId) ?? null, keyCensus: census(operation.runId, owner) };
                case 'run-key.census': return census(operation.runId, owner);
                case 'read_state.set': return { run: get(operation.runId)?.run };
                case 'summaries': return { summaries: [], automationSummaries: [], testResults: [] };
                default: throw new Error(`Unexpected Run storage operation: ${String(operation.operation)}`);
            }
        },
    };
}

const NO_AGENT = { errorCode: 'target_unavailable', error: 'target_unavailable', details: { code: 'target_unavailable', reason: 'selection_unavailable' } };
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
let home: ReturnType<typeof createHome>;

async function connect(next: ReturnType<typeof createHome>) {
    home = next;
    await home.openRedRun();
    await loadSyncSingletonForTests();
    const baseline = createWorkflowActionHttpTransport({ accountId: () => 'account-a', fixtureResponse: async () => ({ ok: true, result: undefined }) });
    const serverIdentityId = 'srv_locator_repair';
    const machineStart = await createExternalActionAccountHttpBoundary({ serverUrl: HOME, serverIdentityId, accountId: 'account-a', machineId: 'machine-1',
        actionId: 'workflow.run.start', tokenEpoch: 0, execute: (input) => home.start(input), failure: (result) => result === NO_AGENT ? NO_AGENT : null });
    connection = await restoreServerAccountForTest({ serverUrl: HOME, serverIdentityId, accountId: 'account-a',
        credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: 'account-a', tokenEpoch: 0,
            provenance: AuthTokenProvenanceSchema.parse({ v: 1, kind: 'account', authority: 'present_user' }) })).toString('base64url')}.signature` },
        configureSocket: (socket) => {
            configureConnectedServerSocketBoundary(socket);
            socket.timeout = () => socket;
            socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event) => event === SOCKET_RPC_EVENTS.CALL ? { ok: true, result: { ok: true } } : {});
        },
        request: async (url, init) => {
            const target = new URL(String(url));
            const started = await machineStart.handle(target, init);
            if (started) return started;
            if (target.pathname.startsWith('/v1/artifacts')) { const answer = await home.artifactRequest(target, init); if (answer) return answer; }
            if (target.pathname === '/v3/automations/runs/workflow-storage') {
                const answer = home.storage(JSON.parse(String(init?.body)));
                return answer instanceof Response ? answer : Response.json(answer);
            }
            return baseline.fetch(url, init);
        } });
    const base = createMachineFixture();
    getStorage().setState({ machines: {}, machineListByServerId: {}, workflowRunsById: {}, workflowRunDetailsById: {}, workflowRunInvocationsByRunId: {}, workflowRunListWindows: {}, artifacts: {} });
    getStorage().getState().applyMachines([createMachineFixture({ storageMode: 'plain', activeAt: Date.now(), metadata: { ...base.metadata!, homeDir: '/Users/me' },
        access: createPlainMachineRowFixture({ id: base.id, accountId: 'account-a' }).access })], true, { sourceServerId: connection.home.id, sourceAccountId: 'account-a' });
    publishAppliedActiveServerSnapshot((await import('@/sync/domains/server/serverRuntime')).getActiveServerSnapshot());
}

async function openStep(stop: string = STOPS[0], loaded = home.runs.get(RED)!.rows.length) {
    const credentials = await TokenStorage.getCredentials();
    const screen = await renderScreen(<AppPaneProvider><ModalProvider><WorkflowRunScreen /></ModalProvider></AppPaneProvider>, {
        wrapper: ({ children }: React.PropsWithChildren) => <InjectedAuthProvider credentials={credentials}><AccountNoticeInvestigationBoundary>{children}</AccountNoticeInvestigationBoundary></InjectedAuthProvider> });
    const { WorkflowRunContent } = await import('../run/WorkflowRunContent');
    await vi.waitFor(() => expect(screen.findAllByType(WorkflowRunContent)[0]?.props.invocations).toHaveLength(loaded));
    await act(async () => { screen.findAllByType(WorkflowRunContent)[0]!.props.onSelectInvocation(stop); });
    return screen;
}
type Screen = Awaited<ReturnType<typeof openStep>>;
const CARD = 'workflow-run-locator-repair';
const said = (screen: Screen, part: string): string => {
    const text = (node: unknown): string => typeof node === 'string' ? node : node && typeof node === 'object' && 'children' in node
        ? ((node as { children: unknown[] }).children ?? []).map(text).join(' ') : '';
    return text(screen.findByTestId(`${CARD}-${part}`));
};
const says = (screen: Screen, key: string) => vi.waitFor(() => expect(said(screen, 'say')).toContain(key), { timeout: 8_000 });
/** The Account's own Run wake, as the changes applier delivers it. */
const wake = (id: string) => act(async () => { await refreshWorkflowRunsByIds([id]); });
const searchId = workflowLocatorRepairSearchRunIdV1(RED);

beforeEach(() => {
    Object.assign(viewport, { width: 1440, height: 900 });
    delete address.invocationId;
    routerSpy.push.mockClear();
});
afterEach(async () => {
    await standardCleanup();
    await connection?.dispose();
    connection = null;
});

async function findRepair(screen: Screen, repairs: readonly Repair[]) {
    await says(screen, 'unsearched.title');
    await screen.pressByTestIdAsync(`${CARD}-search`);
    await says(screen, 'looking.title');
    home.answerSearch(searchId, repairs);
    await wake(searchId);
}

it('repairs both called tests of a suite started inline from its saved definition, and waits for the new Run result', async () => {
    await connect(createHome({ savedInline: true }));
    const screen = await openStep();
    await says(screen, 'unsearched.title');
    expect(said(screen, 'headline')).toContain('notFound Save filter');
    expect(said(screen, 'count')).toContain('stoppedTests 2');
    // The raw locator waits behind Details.
    expect(said(screen, 'pair')).toContain('Save filter');
    expect(said(screen, 'pair')).not.toContain(OLD);
    expect(home.starts).toEqual([]);

    await screen.pressByTestIdAsync(`${CARD}-search`);
    await says(screen, 'looking.title');
    expect(home.starts.map((start) => start.runId)).toEqual([searchId]);
    home.answerSearch(searchId, ['verified']);
    await wake(searchId);
    await says(screen, 'found.title Save view');
    expect(said(screen, 'why')).toContain('Same place, same dialog.');
    expect(home.writes).toEqual([]);

    await screen.pressByTestIdAsync(`${CARD}-accept`);
    await says(screen, 'running.title');
    expect(TESTS.map((id) => home.readDefinition(id))).toEqual([clickTest(NEW), clickTest(NEW)]);
    const newRunId = String(home.starts[1]!.runId);
    expect(home.starts).toHaveLength(2);
    expect(screen.findByTestId(`${CARD}-accept`)).toBeNull();

    home.settle(newRunId, 'succeeded');
    await wake(newRunId);
    await says(screen, 'passed.title');
    await screen.pressByTestIdAsync(`${CARD}-open-run`);
    expect(JSON.stringify(routerSpy.push.mock.calls)).toContain(newRunId);
    expect(getStorage().getState().workflowRunsById).toEqual(expect.objectContaining(
        Object.fromEntries(Object.entries(getStorage().getState().workflowRunsById).filter(([key]) => key.includes(RED)).map(([key]) => [key, expect.objectContaining({ summary: expect.objectContaining({ state: 'failed' }) })]))));

    // A second device opens the same red Run with nothing remembered.
    await screen.unmount();
    getStorage().setState({ workflowRunsById: {}, workflowRunDetailsById: {}, workflowRunInvocationsByRunId: {} });
    const again = await openStep(STOPS[1]);
    await says(again, 'passed.title');
    expect(home.starts).toHaveLength(2);
});

it('knows a control without a name by its step, and keeps the page’s code out of the decision', async () => {
    await connect(createHome({ locators: ['#save-filter', '#keep-filter'] }));
    const screen = await openStep();
    await findRepair(screen, ['verified']);
    await says(screen, 'found.titleUnnamed');
    expect(said(screen, 'headline')).toContain('Click Save filter');
    expect(said(screen, 'count')).toContain('notFoundUnnamed');
    expect(said(screen, 'why')).toContain('Same place, same dialog.');
    expect(screen.findByTestId(`${CARD}-pair`)).toBeNull();
    const shown = JSON.stringify(screen.tree.toJSON());
    expect(shown).not.toContain('#save-filter');
    expect(shown).not.toContain('#keep-filter');
    await screen.pressByTestIdAsync(`${CARD}-details.header`);
    expect(JSON.stringify(screen.tree.toJSON())).toContain('#keep-filter');
});

const askedFor = (start: Record<string, any>) => readWorkflowLocatorRepairSearchStepV1(start.source.definition)!.marker.occurrences;

it('searches every test that stopped at the control, also the ones on a page nobody opened', async () => {
    await connect(createHome({ firstPage: 3 }));
    const screen = await openStep(STOPS[0], 3);
    await says(screen, 'unsearched.title');
    // One stop is loaded, and the card doesn't pretend that it is the only one.
    expect(said(screen, 'count')).toContain('moreToLoad');
    await screen.pressByTestIdAsync(`${CARD}-search`);
    await says(screen, 'looking.title');
    expect(home.starts).toHaveLength(1);
    expect(askedFor(home.starts[0]!)).toEqual([...STOPS]);
    expect(said(screen, 'count')).toBe('workflowLocatorRepair.stoppedTests 2');
});

it('searches the shown tests and says so when the others can’t be read', async () => {
    await connect(createHome({ firstPage: 3 }));
    home.refusesFurtherPages = true;
    const screen = await openStep(STOPS[0], 3);
    await says(screen, 'unsearched.title');
    await screen.pressByTestIdAsync(`${CARD}-search`);
    await says(screen, 'looking.title');
    expect(askedFor(home.starts[0]!)).toEqual([STOPS[0]]);
    expect(said(screen, 'count')).toContain('onlyShown');
});

it('names every test an automatic repair changes before it asks, and changes exactly those', async () => {
    await connect(createHome({ firstPage: 3 }));
    await home.storeAutomaticSearch(STOPS);
    home.answerSearch(searchId, ['verified']);
    home.refusesFurtherPages = true;
    const screen = await openStep(STOPS[0], 3);
    await vi.waitFor(() => expect(said(screen, 'why')).toContain('found.unread'), { timeout: 8_000 });
    expect(said(screen, 'why')).toContain('found.proof');
    expect(said(screen, 'why')).toMatch(/found\.checksStay\s*$/);
    expect(screen.findByTestId(`${CARD}-accept`)).toBeNull();

    home.refusesFurtherPages = false;
    await screen.pressByTestIdAsync(`${CARD}-read-tests`);
    await vi.waitFor(() => expect(said(screen, 'why')).toContain('found.changes'), { timeout: 8_000 });
    expect(said(screen, 'why')).toContain('Save a filter');
    expect(said(screen, 'why')).toContain('Rename a filter');
    expect(said(screen, 'why')).not.toContain('found.leftOut');
    expect(said(screen, 'why')).toContain('found.checksStay 2');
    await screen.pressByTestIdAsync(`${CARD}-accept`);
    await says(screen, 'running.title');
    expect(home.starts.map((start) => start.runId)).toEqual([workflowLocatorRepairAcceptedRunIdV1(searchId, STOPS)]);
    expect([...home.writes].sort()).toEqual([...TESTS]);
});

it('names the two tests a repair changes, and the third with the reason it stays out', async () => {
    await connect(createHome({ thirdTest: true }));
    const screen = await openStep(THIRD.stop);
    // The search answers in the order it was asked, the open stop first.
    await findRepair(screen, [{ reason: 'browser_proof_stale' }, 'verified', 'verified']);
    await says(screen, 'found.title Save view');
    const [changes, leftOut] = ['found.changes', 'found.leftOut'].map((key) => said(screen, 'why').split('\n').find((line) => line.includes(key))!);
    expect(NAMES.map((name) => changes!.includes(name))).toEqual([true, true, false]);
    expect(NAMES.map((name) => leftOut!.includes(name))).toEqual([false, false, true]);
    expect(leftOut).toContain('nothing.changedMeanwhile');
    expect(said(screen, 'why')).toContain('found.checksStay 2');
    expect(said(screen, 'accept')).toContain('action.acceptTests 2');
    await screen.pressByTestIdAsync(`${CARD}-accept`);
    await says(screen, 'running.title');
    expect(home.starts[1]!.runId).toBe(workflowLocatorRepairAcceptedRunIdV1(searchId, STOPS));
    expect(home.starts[1]!.testSelection.tests).toHaveLength(2);
    expect([...home.writes].sort()).toEqual([...TESTS]);
    expect(home.readDefinition(THIRD.test)).toEqual(clickTest(OLD));
});

it('leaves out the tests the search couldn’t take up, each once with its own reason', async () => {
    await connect(createHome({ thirdTest: true }));
    await home.storeAutomaticSearch(ALL_STOPS, { [STOPS[1]]: 'currentness_conflict', [THIRD.stop]: 'target_unavailable' });
    home.answerSearch(searchId, ['verified']);
    // A refused test's own step shows the same answer.
    const screen = await openStep(STOPS[1]);
    await says(screen, 'found.title Save view');
    const lines = said(screen, 'why').split('\n');
    const naming = NAMES.map((name) => lines.filter((line) => line.includes(name)));
    expect(naming.map((found) => found.length)).toEqual([1, 1, 1]);
    expect(naming[0]![0]).toContain('found.changes');
    expect(naming[1]![0]).toMatch(/found\.leftOut.*found\.stepChanged/);
    expect(naming[2]![0]).toMatch(/found\.leftOut.*workflows\.problem\.targetUnavailable/);
    expect(said(screen, 'why')).toContain('found.checksStay 1');
    expect(said(screen, 'why')).not.toContain('found.partly');
    await screen.pressByTestIdAsync(`${CARD}-accept`);
    await says(screen, 'running.title');
    expect(home.starts.map((start) => start.runId)).toEqual([workflowLocatorRepairAcceptedRunIdV1(searchId, [STOPS[0]])]);
    expect(home.writes).toEqual([TESTS[0]]);
});

it('says which stopped test an earlier search never looked at', async () => {
    await connect(createHome());
    await home.storeAutomaticSearch();
    home.answerSearch(searchId, ['verified']);
    const screen = await openStep();
    await says(screen, 'found.title Save view');
    const leftOut = said(screen, 'why').split('\n').find((line) => line.includes('found.leftOut'))!;
    expect(leftOut).toContain('Rename a filter');
    expect(leftOut).toContain('found.notSearched');
    expect(said(screen, 'why')).toContain('found.checksStay 1');
});

it('says in the right plural form for how many tests the checks stay as they are', () => {
    const say = (copy: typeof english, count: number | null) => copy.workflowLocatorRepair.found.checksStay({ count });
    expect([say(english, 5), say(polish, 2), say(polish, 5), say(russian, 2), say(russian, 5), say(russian, 21)]).toEqual([
        'What the 5 tests check doesn’t change.', 'To, co sprawdzają 2 testy, się nie zmienia.', 'To, co sprawdza 5 testów, się nie zmienia.',
        'То, что проверяют 2 теста, не меняется.', 'То, что проверяют 5 тестов, не меняется.', 'То, что проверяет 21 тест, не меняется.']);
    expect(say(english, null)).toBe(say(english, 1));
    const accept = (copy: typeof english, count: number) => copy.workflowLocatorRepair.action.acceptTests({ count });
    expect([accept(english, 1), accept(english, 5), accept(polish, 2), accept(polish, 5), accept(russian, 21)]).toEqual(['Accept and run the test again',
        'Accept and run 5 tests again', 'Zaakceptuj i uruchom ponownie 2 testy', 'Zaakceptuj i uruchom ponownie 5 testów', 'Принять и запустить снова 21 тест']);
});

it('shows the automatic search linked to a suite started inline from its saved definition', async () => {
    await connect(createHome({ savedInline: true, stops: 1 }));
    await home.storeAutomaticSearch();
    const screen = await openStep();
    await says(screen, 'looking.title');
    await screen.pressByTestIdAsync(`${CARD}-open-search`);
    expect(JSON.stringify(routerSpy.push.mock.calls)).toContain(searchId);
    expect(home.starts).toEqual([]);
});

it('says why a search stopped and leads to it, because looking again alone may not help', async () => {
    await connect(createHome({ stops: 1 }));
    const screen = await openStep();
    await says(screen, 'unsearched.title');
    await screen.pressByTestIdAsync(`${CARD}-search`);
    await says(screen, 'looking.title');
    home.settle(searchId, 'failed', 'agent_signed_out');
    await wake(searchId);
    await says(screen, 'searchStopped.title');
    // The search recorded which Agent it ran on, though nobody chose one.
    expect(said(screen, 'why')).toContain(describeAgentReadinessCause({ title: 'Codex', state: 'needsSignIn' }));
    expect(screen.findByTestId(`${CARD}-search`)).not.toBeNull();
    await screen.pressByTestIdAsync(`${CARD}-open-search`);
    expect(JSON.stringify(routerSpy.push.mock.calls)).toContain(searchId);
    // Its sign-in is on the Agent's own page, on the computer the search ran on.
    routerSpy.push.mockClear();
    await screen.pressByTestIdAsync(`${CARD}-sign-in`);
    const opened = JSON.stringify(routerSpy.push.mock.calls);
    expect(opened).toContain('/settings/agents/codex');
    expect(opened).toContain('machine-1');
});

it('names the Agent of a search that stopped for another reason, with nothing to sign in to', async () => {
    const home = createHome({ stops: 1 });
    await connect(home);
    const screen = await openStep();
    await says(screen, 'unsearched.title');
    await screen.pressByTestIdAsync(`${CARD}-search`);
    await says(screen, 'looking.title');
    home.settle(searchId, 'failed', 'step_failed');
    await wake(searchId);
    await says(screen, 'searchStoppedBy');
    expect(screen.findByTestId(`${CARD}-sign-in`)).toBeNull();
});

it('shows a paused search as stopped and shows its result after the search resumes', async () => {
    await connect(createHome({ stops: 1 }));
    const screen = await openStep();
    await says(screen, 'unsearched.title');
    await screen.pressByTestIdAsync(`${CARD}-search`);
    await says(screen, 'looking.title');

    // A Session approval requests attention while the Run itself is still running.
    home.update(searchId, { attentionRequired: true, invocationAttentionRequired: true });
    await wake(searchId);
    await says(screen, 'looking.title');
    expect(screen.findByTestId(`${CARD}-search`)).toBeNull();

    home.update(searchId, { state: 'paused', attentionRequired: false, invocationAttentionRequired: false });
    await wake(searchId);
    await says(screen, 'searchStoppedBy');

    home.update(searchId, { state: 'running' });
    await wake(searchId);
    await says(screen, 'looking.title');
    home.answerSearch(searchId, ['verified']);
    await wake(searchId);
    await says(screen, 'found.title Save view');
});

it('shows the cause of an interrupted search that needs attention and starts a fresh search on request', async () => {
    await connect(createHome({ stops: 1 }));
    const screen = await openStep();
    await says(screen, 'unsearched.title');
    await screen.pressByTestIdAsync(`${CARD}-search`);
    await says(screen, 'looking.title');

    home.update(searchId, { state: 'interrupted', errorCode: 'agent_signed_out',
        attentionRequired: true, invocationAttentionRequired: true });
    await wake(searchId);
    await says(screen, 'searchStopped.title');
    expect(said(screen, 'why')).toContain(describeAgentReadinessCause({ title: 'Codex', state: 'needsSignIn' }));
    await screen.pressByTestIdAsync(`${CARD}-open-search`);
    expect(JSON.stringify(routerSpy.push.mock.calls)).toContain(searchId);

    await screen.pressByTestIdAsync(`${CARD}-search`);
    await says(screen, 'looking.title');
    const nextId = workflowLocatorRepairSearchRunIdV1(RED, searchId);
    expect(home.starts.map((start) => start.runId)).toEqual([searchId, nextId]);
    home.answerSearch(nextId, ['verified']);
    await wake(nextId);
    await says(screen, 'found.title Save view');
});

it('says the new Run is red when it did not pass', async () => {
    await connect(createHome({ stops: 1 }));
    const screen = await openStep();
    await findRepair(screen, ['verified']);
    await says(screen, 'found.title Save view');
    await screen.pressByTestIdAsync(`${CARD}-accept`);
    await says(screen, 'running.title');
    const newRunId = String(home.starts[1]!.runId);
    home.settle(newRunId, 'failed');
    await wake(newRunId);
    await says(screen, 'red.title');
});

it.each([
    [{ reason: 'no_replacement', explanation: 'The filter bar no longer has a save control.' }, 'The filter bar no longer has a save control.'],
    [{ reason: 'browser_proof_unavailable' }, 'nothing.unproven'],
    [{ reason: 'browser_proof_stale' }, 'nothing.changedMeanwhile'],
    [{ reason: 'no_answer' }, 'nothing.noAnswer'],
] as const)('offers no repair for %o, and looks again only when asked', async (answer, words) => {
    await connect(createHome({ stops: 1 }));
    const screen = await openStep();
    await findRepair(screen, [answer]);
    // Only a search that looked and found nothing may say something about the page.
    await says(screen, answer.reason === 'no_replacement' ? 'nothing.title' : 'nothing.undecided');
    expect(said(screen, 'why')).toContain(words);
    expect(screen.findByTestId(`${CARD}-accept`)).toBeNull();
    await screen.pressByTestIdAsync(`${CARD}-search`);
    await says(screen, 'looking.title');
    expect(home.starts[1]!.runId).toBe(workflowLocatorRepairSearchRunIdV1(RED, searchId));
});

it('finishes a half-saved repair by accepting again, without saving the first test twice', async () => {
    await connect(createHome());
    const screen = await openStep();
    await findRepair(screen, ['verified']);
    await says(screen, 'found.title Save view');
    home.refusesWriteTo = TESTS[1];
    await screen.pressByTestIdAsync(`${CARD}-accept`);
    await says(screen, 'halfSaved');
    expect(home.starts).toHaveLength(1);
    home.refusesWriteTo = null;
    await screen.pressByTestIdAsync(`${CARD}-accept`);
    await says(screen, 'running.title');
    expect([...home.writes].sort()).toEqual([...TESTS]);
    expect(home.starts).toHaveLength(2);
});

it('says which part is saved and why the other test was not, when somebody changed that one', async () => {
    await connect(createHome());
    const screen = await openStep();
    await findRepair(screen, ['verified']);
    await says(screen, 'found.title Save view');
    home.saveDefinition(TESTS[1], clickTest('role=button[name="Keep"]'), 2);
    await screen.pressByTestIdAsync(`${CARD}-accept`);
    await says(screen, 'halfSaved');
    expect(said(screen, 'why')).toContain('changed.title');
    // Accepting again can't save over somebody's change.
    expect(screen.findByTestId(`${CARD}-accept`)).toBeNull();
    expect(home.readDefinition(TESTS[1])).toEqual(clickTest('role=button[name="Keep"]'));
    expect(home.starts).toHaveLength(1);
});

it('keeps the short button on a phone', async () => {
    Object.assign(viewport, { width: 390, height: 844 });
    address.invocationId = STOPS[0];
    await connect(createHome());
    await home.storeAutomaticSearch(STOPS);
    home.answerSearch(searchId, ['verified']);
    const screen = await openStep();
    await says(screen, 'found.title Save view');
    expect(said(screen, 'accept')).toMatch(/action\.accept\s*$/);
});

it('says that somebody changed the step instead of overwriting it', async () => {
    await connect(createHome({ stops: 1 }));
    const screen = await openStep();
    await findRepair(screen, ['verified']);
    await says(screen, 'found.title Save view');
    home.saveDefinition(TESTS[0], clickTest('role=button[name="Keep"]'), 2);
    await screen.pressByTestIdAsync(`${CARD}-accept`);
    await says(screen, 'changed.title');
    expect(home.writes).toEqual([]);
    expect(home.starts).toHaveLength(1);
});

it('leads to the suite’s own choice when no Agent can search, and offers no search that would fail again', async () => {
    const next = createHome({ stops: 1 });
    next.hasNoAgent = true;
    await connect(next);
    const screen = await openStep();
    await says(screen, 'unsearched.title');
    await screen.pressByTestIdAsync(`${CARD}-search`);
    await says(screen, 'noAgent.title');
    expect(said(screen, 'why')).toContain('noAgent.body workflowSuites.settings.repairAgent');
    expect(screen.findByTestId(`${CARD}-search`)).toBeNull();
});

it('says that no search ran by itself when the computer couldn’t open the encrypted Run, until one does', async () => {
    const next = createHome({ stops: 1 });
    next.startedNoSearchBecause = 'encryption_material_unavailable';
    await connect(next);
    const screen = await openStep();
    await says(screen, 'unsearched.title');
    expect(said(screen, 'why')).toContain('unsearched.notStarted');

    // The button that was there anyway is the way on.
    await screen.pressByTestIdAsync(`${CARD}-search`);
    await says(screen, 'looking.title');
    expect(home.starts.map((start) => start.runId)).toEqual([searchId]);
    expect(said(screen, 'why')).not.toContain('notStarted');
    home.answerSearch(searchId, ['verified']);
    await wake(searchId);
    await says(screen, 'found.title Save view');
    expect(said(screen, 'why')).not.toContain('notStarted');
});

it.each([null, 'some_later_reason'])('offers the search without a reason when the computer gave none this app knows (%s)', async (code) => {
    const next = createHome({ stops: 1 });
    if (code !== null) next.startedNoSearchBecause = code;
    await connect(next);
    const screen = await openStep();
    await says(screen, 'unsearched.title');
    expect(said(screen, 'why')).toBe('workflowLocatorRepair.unsearched.body');
    expect(screen.findByTestId(`${CARD}-search`)).not.toBeNull();
});

it('shows the stop to somebody who may look but not repair', async () => {
    await connect(createHome({ owner: 'account-b' }));
    const screen = await openStep();
    await vi.waitFor(() => expect(said(screen, 'blocked')).toContain('notYours'), { timeout: 8_000 });
    expect(screen.findByTestId(`${CARD}-search`)).toBeNull();
});

it('keeps the search for later while the Run’s computer is away', async () => {
    await connect(createHome({ stops: 1 }));
    const screen = await openStep();
    await act(async () => { recordMachineRequestFailed({ serverId: connection!.home.id, accountId: 'account-a', machineId: 'machine-1' }); });
    await says(screen, 'unsearched.title');
    expect(said(screen, 'blocked')).toContain('offline');
    await screen.pressByTestIdAsync(`${CARD}-search`).catch(() => undefined);
    expect(home.starts).toEqual([]);
});

it('waits for the approval its computer asked for, and claims no search until then', async () => {
    const next = createHome({ stops: 1 });
    next.asksFirst = true;
    await connect(next);
    const screen = await openStep();
    await says(screen, 'unsearched.title');
    await screen.pressByTestIdAsync(`${CARD}-search`);
    await vi.waitFor(() => expect(screen.findByTestId(`${CARD}-approval`)).not.toBeNull(), { timeout: 8_000 });
    expect(said(screen, 'say')).toContain('unsearched.title');
    expect(home.runs.has(searchId)).toBe(false);
});
