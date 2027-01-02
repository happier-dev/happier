import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { BrowserRequestRulesV1Schema } from '@happier-dev/protocol/browser/requestRules/v1';
import type { WorkflowAnswerRecordingV1, WorkflowRunStateV1, WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { act } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createWorkflowEditorDraft, type WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import type { SuiteOutsideServices } from '@/sync/domains/workflows/workflowSuiteStartingState';

const actions = vi.hoisted(() => ({ calls: [] as { actionId: string; input: Record<string, unknown>; project?: unknown }[],
    answer: (_actionId: string, _input: Record<string, unknown>): unknown => undefined }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// The Action client: everything behind it runs on the Home or the Machine.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: () => {
        const execute = async (actionId: string, input: Record<string, unknown>, context?: { externalActionTarget?: { project?: unknown } }) => {
            actions.calls.push({ actionId, input, project: context?.externalActionTarget?.project });
            return actions.answer(actionId, input);
        };
        return Object.assign(execute, { confirmed: execute });
    },
}));

const { useSuiteAnswerRuns } = await import('./useSuiteAnswerRuns');
const { useSuiteAnswerRecording } = await import('./useSuiteAnswerRecording');
const { createWorkflowEditorReadable, useWorkflowEditorSelector } = await import('../editor/workflowEditorDraftStore');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { workflowRunRowFromSummary } = await import('@/sync/store/domains/workflowRuns');
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { sync } = await import('@/sync/syncEngine');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');

const SUITE = '00000000-0000-4000-8000-00000000000a';
const EARLIER = '00000000-0000-4000-8000-00000000000b';
const NEWEST = '00000000-0000-4000-8000-00000000000c';
const scope = { serverId: 'home', accountId: 'alice' };
const PLACE = { serverId: 'home', machineId: 'laptop', directory: '/work/ledger' };
const DEFINITION: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, purpose: 'suite', blocks: [
    { kind: 'group', id: 'setup', purpose: 'setup', body: [{ kind: 'action', id: 'outside', actionId: 'browser.requestRules.set', input: {
        browserSessionId: { kind: 'literal', value: 'run' }, rules: { kind: 'literal', value: { v: 1, services: [
            { id: 'stripe', name: 'Stripe', origins: ['https://api.stripe.com'], mode: 'passThrough' },
            { id: 'maps', name: 'Google Maps', origins: ['https://maps.googleapis.com'], mode: 'passThrough', record: { file: '.happier/recordings/google-maps.har', expectedHash: 'absent' } },
        ] } } } }, { kind: 'action', id: 'open', actionId: 'browser.view.open', input: { kind: { kind: 'literal', value: 'openView' }, platform: { kind: 'literal', value: 'web' },
        viewId: { kind: 'literal', value: 'view' }, browserSessionId: { kind: 'literal', value: 'run' }, commandId: { kind: 'literal', value: 'open' },
        target: { kind: 'literal', value: { kind: 'externalUrl', targetId: 'shop', url: 'http://localhost:5173/' } }, engineOverride: { kind: 'literal', value: 'managed' } } }] },
    { kind: 'workflow', id: 'checkout', name: 'Checkout', workflowRef: '00000000-0000-4000-8000-000000000001', input: {}, onFailure: { then: 'continue' } },
] };
let lifetime: ServerAccountScopeLifetime;
/** What the Home knows of the suite's newest Run. */
let run: { id: string; state: WorkflowRunStateV1; revision: number; createdAt?: string; answerRecording?: WorkflowAnswerRecordingV1; outsideServiceOrigins?: string[] | null } | null = null;
let previousRuns: WorkflowRunSummaryV1[] = [];

const summary = () => createWorkflowRunSummaryFixture({ ownerAccountId: 'alice', origin: { kind: 'direct' }, sourceArtifactId: SUITE, machineId: 'laptop',
    // The Home always says which reading of the Run's progress this is.
    stepProgressCurrentness: { recordId: 'root', attempt: '0', contentRevision: String(run!.revision) }, availability: { pause: false, cancel: run!.state === 'running' }, ...run! });
function home(actionId: string, input: Record<string, unknown>): unknown {
    switch (actionId) {
        case 'workflow.run.list': return { ok: true, result: { runs: run ? [summary(), ...previousRuns] : previousRuns, metadataByRunId: {} } };
        case 'workflow.run.start': run = { id: String(input.runId), state: 'running', revision: 1 }; return { ok: true, result: { run: summary(), admission: 'created' } };
        case 'workflow.run.get': return { ok: true, result: { run: summary(), callerAccess: { canEdit: true }, definition: DEFINITION, authoredDefinition: DEFINITION, checkpoint: null, acceptedContext: {
            startedBy: 'user', source: { kind: 'inline' }, inputs: {}, machineId: 'laptop', executionTarget: { kind: 'detached_run' }, materializedLeaves: [], frozenChildren: {},
            workspaceTarget: { project: { machineId: 'laptop', directory: '/work/ledger', checkoutRootPath: '/work/ledger' } }, origin: { kind: 'direct' } } } };
        case 'workflow.run.cancel': run = { ...run!, state: 'cancelled', revision: run!.revision + 1 }; return { ok: true, result: { run: summary(), intent: 'cancel_requested' } };
        default: throw new Error(`Unexpected Action ${actionId}`);
    }
}
/** The Home tells the App how far the Run is. */
function arrive(next: Partial<NonNullable<typeof run>>) {
    run = { ...run!, ...next, revision: run!.revision + 1 };
    getStorage().getState().upsertWorkflowRuns([workflowRunRowFromSummary(summary())], scope);
}
const inputsOf = (actionId: string) => actions.calls.filter(call => call.actionId === actionId).map(call => call.input);
const open = (suiteId: string | null = SUITE, services?: SuiteOutsideServices) =>
    renderHook(() => useSuiteAnswerRuns(suiteId, PLACE, lifetime, services));

beforeEach(() => {
    actions.calls = []; actions.answer = home; run = null; previousRuns = [];
    // The Home's Project rows come from the fixture below.
    vi.spyOn(sync, 'acquireAccountInventories').mockReturnValue(() => {});
    getStorage().setState({ profileScope: scope, workflowRunsById: {}, workflowRunDetailsById: {}, workflowRunListWindows: {} });
    publishAppliedActiveServerSnapshot({ ...getActiveServerSnapshot(), serverId: 'home' }, true);
    applyProjectAccountRowsFixture(getStorage(), { workspaceRefs: [{ id: 'ledger', serverId: 'home', machineId: 'laptop', rootPath: '/work/ledger', createdAtMs: 1 }] });
    lifetime = captureActiveServerAccountScopeLifetime()!;
});
afterEach(standardCleanup);

it('runs the saved suite with the recording, follows its count and stops it', async () => {
    const draft = { ...createWorkflowEditorDraft({ draftId: 'suite', name: 'Nightly' }), purpose: 'suite' as const };
    const draftStore = createWorkflowEditorReadable<WorkflowEditorDraft>(draft);
    const hook = await renderHook(() => {
        const runs = useSuiteAnswerRuns(SUITE, PLACE, lifetime);
        const recording = useSuiteAnswerRecording({ draftStore, onChange: draftStore.set, sources: null }, runs, true);
        return { runs, active: useWorkflowEditorSelector(recording, state => state.active) };
    });
    await act(async () => { await hook.getCurrent()!.runs!.start({ serviceId: 'maps', definition: DEFINITION, draft }); });

    expect(inputsOf('workflow.run.start')).toEqual([expect.objectContaining({
        source: { kind: 'inline', sourceArtifactId: SUITE, definition: DEFINITION }, metadata: expect.objectContaining({ title: 'Nightly' }) })]);
    const runId = run!.id;
    expect(hook.getCurrent()!.runs!.latest).toMatchObject({ id: runId, state: 'running', serviceId: 'maps', startedHere: true });

    expect(hook.getCurrent()!.runs!.latest?.recording).toBeUndefined();
    expect(hook.getCurrent()!.active).toMatchObject({ serviceId: 'maps', count: null });
    await act(async () => arrive({ answerRecording: { status: 'recording' } }));
    expect(hook.getCurrent()!.active).toMatchObject({ serviceId: 'maps', count: null });

    await act(async () => arrive({ answerRecording: { status: 'recording', count: 4 } }));
    expect(hook.getCurrent()!.active).toMatchObject({ serviceId: 'maps', count: 4 });
    expect(hook.getCurrent()!.runs!.latest).toMatchObject({ id: runId, recording: { status: 'recording', count: 4 } });

    const revision = run!.revision;
    await act(async () => { await hook.getCurrent()!.runs!.stop(runId); });
    expect(inputsOf('workflow.run.cancel')).toEqual([expect.objectContaining({ runId, expectedRevision: revision })]);
});

it('reads the exact root of the passed recording started by this editor and skips finished Runs on reopening', async () => {
    const service = BrowserRequestRulesV1Schema.parse({ v: 1, services: [{
        id: 'outside', name: 'Outside', mode: 'answers', origins: ['https://outside.test'],
    }] }).services[0]!;
    const draft = { ...createWorkflowEditorDraft({ draftId: 'suite', name: 'Nightly' }), purpose: 'suite' as const };
    const answer = { kind: 'suite-answer-recording.v1', serviceId: service.id,
        answers: [{ method: 'GET', path: '/quote', headers: {}, status: 200 }] };
    actions.answer = (id, input) => id === 'workflow.run.invocations.get'
        ? { ok: true, result: { invocation: { progress: { result: { label: 'Declared output' } } }, suiteAnswerRecording: answer } }
        : home(id, input);

    const editor = await open();
    await act(async () => { await editor.getCurrent()!.start({ serviceId: service.id, definition: DEFINITION, draft, inlineService: service }); });
    await act(async () => arrive({ state: 'succeeded', answerRecording: { status: 'recording', count: 1 } }));
    expect(inputsOf('workflow.run.invocations.get')).toEqual([]);
    await act(async () => arrive({ state: 'succeeded', answerRecording: undefined }));
    await vi.waitFor(() => expect(editor.getCurrent()!.latest?.inline).toEqual({ service, result: answer }));
    expect(inputsOf('workflow.run.invocations.get')).toEqual([{ runId: run!.id, invocationId: 'root' }]);

    const reopened = await open();
    expect(reopened.getCurrent()!.latest?.inline).toBeUndefined();
    expect(inputsOf('workflow.run.invocations.get')).toHaveLength(1);
});

it.each(['next Run update', 'reconnect', 'typed transport failure', 'coded Home 503'] as const)('reads again after a read failure using %s', async wake => {
    const service = { id: 'outside', name: 'Outside', mode: 'answers' as const, origins: ['https://outside.test'] };
    const draft = { ...createWorkflowEditorDraft({ draftId: 'suite' }), purpose: 'suite' as const };
    const answer = { kind: 'suite-answer-recording.v1', serviceId: service.id, answers: [{ method: 'GET', path: '/quote', headers: {}, status: 200 }] };
    actions.answer = (id, input) => {
        if (id !== 'workflow.run.invocations.get') return home(id, input);
        if (inputsOf(id).length === 1) {
            if (wake === 'typed transport failure') return { ok: false, errorCode: 'server_unreachable', error: 'server_unreachable' };
            if (wake === 'coded Home 503') return { ok: false, errorCode: 'storage_unavailable', error: 'Storage unavailable', details: { httpStatus: 503 } };
            throw Object.assign(new Error('Network failed'), { code: 'ERR_NETWORK' });
        }
        return { ok: true, result: { invocation: {}, suiteAnswerRecording: answer } };
    };
    const editor = await open();
    await act(async () => { await editor.getCurrent()!.start({ serviceId: service.id, definition: DEFINITION, draft, inlineService: service }); });
    await act(async () => arrive({ state: 'succeeded' }));
    expect(inputsOf('workflow.run.invocations.get')).toHaveLength(1);
    expect(editor.getCurrent()!.latest?.recording).toBeUndefined();
    await act(async () => {
        if (wake === 'next Run update') arrive({});
        else publishHomeAccountChange(scope.serverId, undefined, { source: 'connected', changesCatchUp: true });
    });
    await vi.waitFor(() => expect(editor.getCurrent()!.latest?.inline?.result).toEqual(answer));
    expect(inputsOf('workflow.run.invocations.get')).toHaveLength(2);
});

it('uses a reconnect that arrives before the open read fails only once', async () => {
    const service = { id: 'outside', name: 'Outside', mode: 'answers' as const, origins: ['https://outside.test'] };
    const draft = { ...createWorkflowEditorDraft({ draftId: 'suite' }), purpose: 'suite' as const };
    const first = createDeferred<never>();
    const answer = { kind: 'suite-answer-recording.v1', serviceId: service.id, answers: [{ method: 'GET', path: '/quote', headers: {}, status: 200 }] };
    actions.answer = (id, input) => {
        if (id !== 'workflow.run.invocations.get') return home(id, input);
        switch (inputsOf(id).length) {
            case 1: return first.promise;
            case 2: throw new Error('Home is still unavailable');
            default: return { ok: true, result: { invocation: {}, suiteAnswerRecording: answer } };
        }
    };
    const reconnect = () => publishHomeAccountChange(scope.serverId, undefined, { source: 'connected', changesCatchUp: true });
    const editor = await open();
    await act(async () => { await editor.getCurrent()!.start({ serviceId: service.id, definition: DEFINITION, draft, inlineService: service }); });
    await act(async () => arrive({ state: 'succeeded' }));
    await act(async () => { reconnect(); reconnect(); });
    expect(inputsOf('workflow.run.invocations.get')).toHaveLength(1);
    await act(async () => first.reject(new Error('The previous connection closed')));
    await vi.waitFor(() => expect(inputsOf('workflow.run.invocations.get')).toHaveLength(2));
    expect(editor.getCurrent()!.latest?.inline?.result).toBeUndefined();
    await act(async () => arrive({}));
    await vi.waitFor(() => expect(editor.getCurrent()!.latest?.inline?.result).toEqual(answer));
    expect(inputsOf('workflow.run.invocations.get')).toHaveLength(3);
});

it('settles an owner refusal without reading the attachment again', async () => {
    const service = { id: 'outside', name: 'Outside', mode: 'answers' as const, origins: ['https://outside.test'] };
    const draft = { ...createWorkflowEditorDraft({ draftId: 'suite' }), purpose: 'suite' as const };
    actions.answer = (id, input) => id === 'workflow.run.invocations.get'
        ? { ok: false, errorCode: 'run_access_denied', error: 'run_access_denied' } : home(id, input);
    const editor = await open();
    await act(async () => { await editor.getCurrent()!.start({ serviceId: service.id, definition: DEFINITION, draft, inlineService: service }); });
    await act(async () => arrive({ state: 'succeeded' }));
    expect(editor.getCurrent()!.latest?.recording).toMatchObject({ status: 'unsaved', errorCode: 'run_access_denied' });
    await act(async () => {
        arrive({});
        publishHomeAccountChange(scope.serverId, undefined, { source: 'connected', changesCatchUp: true });
    });
    expect(inputsOf('workflow.run.invocations.get')).toHaveLength(1);
});

it('finds the recording that goes on when the page is opened again, with the service it is for', async () => {
    run = { id: EARLIER, state: 'running', revision: 3, answerRecording: { status: 'recording', count: 2 } };
    const hook = await open();
    await vi.waitFor(() => expect(hook.getCurrent()!.latest).toMatchObject({ id: EARLIER, serviceId: 'maps', startedHere: false, recording: { status: 'recording', count: 2 } }));
});

it('shows only origins from the latest Run that are outside the saved request rules', async () => {
    run = { id: EARLIER, state: 'succeeded', revision: 2, outsideServiceOrigins: ['https://earlier.example'] };
    previousRuns = [summary()];
    run = { id: NEWEST, state: 'succeeded', revision: 3, createdAt: '2026-09-09T10:00:00.000Z', outsideServiceOrigins: [
        'https://api.covered.example', 'https://assets.example:8443', 'https://covered.example', 'https://saved.example',
    ] };
    const { services } = BrowserRequestRulesV1Schema.parse({ v: 1, services: [
        { id: 'saved', name: 'Saved', origins: ['https://saved.example'], mode: 'block' },
        { id: 'wildcard', name: 'Covered subdomains', origins: ['https://*.covered.example'], mode: 'passThrough' },
    ] });
    const hook = await open(SUITE, services);
    const rows = [
        { id: expect.any(String), name: 'assets.example', origins: ['https://assets.example:8443'], mode: 'passThrough' },
        { id: expect.any(String), name: 'covered.example', origins: ['https://covered.example'], mode: 'passThrough' },
    ];
    await vi.waitFor(() => expect(hook.getCurrent()!.outsideServices).toEqual(rows));
    expect(hook.getCurrent()!.latest).toBeNull();
    const shown = hook.getCurrent()!.outsideServices;

    // A Run control reply advances the parent but carries no opened root progress.
    const { stepProgressCurrentness: _previousProgress, outsideServiceOrigins: _previousOrigins, ...control } = summary();
    await act(async () => getStorage().getState().upsertWorkflowRuns([
        workflowRunRowFromSummary({ ...control, revision: control.revision + 1 }),
    ], scope));
    expect(hook.getCurrent()!.outsideServices).toBe(shown);

    // Opening newer progress brings in another origin at the same parent revision.
    const opened = createWorkflowRunSummaryFixture({ ...summary(), revision: control.revision + 1,
        stepProgress: null, stepProgressCurrentness: { recordId: 'root', attempt: '0', contentRevision: '4' },
        outsideServiceOrigins: [...run.outsideServiceOrigins!, 'https://later.example'].sort(),
    });
    await act(async () => getStorage().getState().upsertWorkflowRuns([workflowRunRowFromSummary(opened)], scope));
    expect(hook.getCurrent()!.outsideServices).toEqual([...shown,
        { id: expect.any(String), name: 'later.example', origins: ['https://later.example'], mode: 'passThrough' },
    ]);
});

it('leaves a legacy Run of the suite alone, and a suite that nobody saved can’t record', async () => {
    run = { id: EARLIER, state: 'succeeded', revision: 2, outsideServiceOrigins: ['https://earlier.example'] };
    previousRuns = [summary()];
    run = { id: NEWEST, state: 'succeeded', revision: 3, createdAt: '2026-09-09T10:00:00.000Z' };
    const hook = await open();
    await vi.waitFor(() => expect(inputsOf('workflow.run.list')).not.toHaveLength(0));
    expect(hook.getCurrent()!.latest).toBeNull();
    expect(hook.getCurrent()!.outsideServices).toEqual([]);
    expect((await open(null)).getCurrent()).toBeNull();
});
