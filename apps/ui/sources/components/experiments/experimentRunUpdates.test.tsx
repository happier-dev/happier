import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkflowInvocationListResultV1Schema, WorkflowRunGetResultV1Schema, type WorkflowRunEditorV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1 } from '@happier-dev/protocol/workflows/builtins/improveThroughExperiments';
import { executeWorkflowExperimentV1, WorkflowExperimentInputV1Schema } from '@happier-dev/protocol/workflows/workflowExperimentV1';
import { WorkflowProgressEnvelopeV1Schema, type WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createWorkflowRunStepsFixture } from '@/dev/testkit/fixtures/workflowRunStepsFixture';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { getStorage } from '@/sync/domains/state/storageStore';
import { readExperimentUpdates, writeExperimentUpdates, type ExperimentUpdates } from '@/sync/domains/workflows/experimentUpdates';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { t } from '@/text';

import { ExperimentRunPage } from './ExperimentRunPage';

const boundary = vi.hoisted(() => ({ execute: vi.fn<(actionId: string, input: Record<string, unknown>) => Promise<Record<string, unknown>>>() }));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ useWindowDimensions: () => ({ width: 1440, height: 900 }) });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({ splitStreamingRevealTextParts: () => [] }));
// The Account server answers behind the Action front door; everything in front of it is real.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: () => (actionId: string, input: Record<string, unknown>) => boundary.execute(actionId, input),
}));

const RUN = 'run-product-page';
const scope = { serverId: 'home-1', accountId: 'account-1' };
const speed = { kind: 'measure', id: 'speed', name: 'Product page', measure: 'load', unit: 's', subject: 'page', comparator: 'lt', target: '2', precision: 0, mustStay: false, proof: 'self' } as const;
const lost = { ok: false, errorCode: 'server_unreachable', error: 'server_unreachable' };

/** One try is over and the second one runs. */
async function createRows() {
    const address = async () => undefined;
    const input = WorkflowExperimentInputV1Schema.parse({ phase: 'rule', objective: 'Product page under 2 seconds', conditions: [speed], goodEnough: speed,
        aimFor: '', measurement: 'measure', confirmation: 'own-check', confirmationReset: '', repeats: 1, boldness: 'careful', misses: 0, strikes: 3, round: 0 });
    const rule = JSON.parse(JSON.stringify(await executeWorkflowExperimentV1(input, address, address as never)));
    const at = (blockId: string, index: number) => ({ kind: 'iteration', blockId, index });
    const row = (blockId: string, path: readonly object[], envelope: Record<string, unknown>, lifecycle = 'completed') => ({ blockId, path, envelope, lifecycle });
    const reading = (blockId: string, sequence: number, value: number) => ({ source: { invocation: { runId: RUN, invocationRecordId: `${blockId}-${sequence}`, invocationAttempt: '0' }, revision: String(sequence).repeat(40).slice(0, 40), environment: 'shop', runner: 'shop' },
        reading: { kind: 'value', measure: 'load', subject: 'page', unit: 's', period: { from: 100, to: 200 }, value, coverage: 'complete' } });
    const frame = (index: number) => ({ blockKind: 'loop', frame: { ownerBlockId: 'trials', source: { kind: 'iteration', index: String(index) } }, container: { kind: 'body', nextBlockOrdinal: '0' } });
    return [
        row('baseline-rule', [], { blockKind: 'action', input, result: rule }),
        row('baseline', [at('baseline-repeats', 0)], { blockKind: 'action', reading: reading('baseline', 1, 3.4) }),
        row('trials', [at('trials', 0)], frame(0)),
        row('what-counts-now', [at('trials', 0)], { blockKind: 'action', input, result: rule }),
        row('build', [at('trials', 0)], { blockKind: 'step', result: { idea: 'Keep pictures longer', change: 'A day', lesson: 'Few come back' } }),
        row('measure', [at('trials', 0), at('repeat-measure', 0)], { blockKind: 'action', reading: reading('measure', 5, 3.6) }),
        row('trials', [at('trials', 1)], frame(1), 'running'),
        row('what-counts-now', [at('trials', 1)], { blockKind: 'action', input, result: rule }),
        row('build', [at('trials', 1)], { blockKind: 'step' }, 'running'),
    ].map(({ blockId, path, envelope, lifecycle }, sequence) => {
        const index = createWorkflowInvocationIndexFixture({ id: `${blockId}-${sequence}`, runId: RUN, sequence: String(sequence), lifecycle: lifecycle as 'completed' });
        return { index, parentRevision: 4, progress: WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', attempt: index.attempt,
            logicalInvocationRecordId: index.id, invocationPath: { blockId, scope: path }, ...envelope }) };
    });
}

type Unavailable = Extract<WorkflowRunEditorV1, { kind: 'unavailable' }>['reason'];
/** The Home's Run: its accepted revision is what every device reads. */
function serve(options: Readonly<{ unavailable?: Unavailable; withoutLiteral?: true; anotherStarter?: true }> = {}) {
    const accepted = options.withoutLiteral ? { ...IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1, blocks: IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1.blocks.map((block) => block.id !== 'trials' || block.kind !== 'loop' ? block : {
        ...block, body: block.body.map((step) => {
            if (step.id !== 'what-counts-now' || step.kind !== 'action') return step;
            const { updates: _, ...input } = step.input;
            return { ...step, input };
        }) }) } : IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1;
    const home = { revision: 4, definition: accepted, unavailable: options.unavailable, requests: new Map<string, number>(), messages: new Map<string, string>(),
        beforeUpdate: undefined as (() => Record<string, unknown> | undefined) | undefined, afterUpdate: undefined as (() => Record<string, unknown> | undefined) | undefined, session: undefined as Record<string, unknown> | undefined,
        write(updates: ExperimentUpdates) { home.definition = writeExperimentUpdates(home.definition, updates); home.revision += 1; } };
    const rows = createRows();
    boundary.execute.mockImplementation(async (actionId, input) => {
        switch (actionId) {
            case 'workflow.run.invocations.list': {
                const invocationDetails = await rows;
                return { ok: true, result: WorkflowInvocationListResultV1Schema.parse({ invocations: invocationDetails.map(({ index }) => index), parentRevision: 4, invocationDetails }) };
            }
            case 'workflow.run.get': {
                const { editor, ...detail } = createWorkflowRunStepsFixture({ runId: RUN, title: 'Product page', revision: home.revision, definition: home.definition, unavailable: home.unavailable, remaining: { 'what-counts-now': null } });
                return { ok: true, result: WorkflowRunGetResultV1Schema.parse({ ...detail, definition: accepted, authoredDefinition: accepted, editor: editor?.kind !== 'available' ? editor
                    : { ...editor, steps: editor.steps.map((step) => ({ ...step, fields: options.anotherStarter ? ['timeLimit'] : ['literalInputs'], ...(options.anotherStarter ? {} : { literalInputNames: ['updates'] }) })) } }) };
            }
            case 'workflow.run.update': {
                const refused = home.beforeUpdate?.();
                if (refused) return refused;
                const id = String(input.requestId);
                if (!home.requests.has(id)) {
                    if (input.expectedRevision !== home.revision) return { ok: true, result: { kind: 'stale_revision', revision: home.revision } };
                    home.write(readExperimentUpdates(input.definition as typeof accepted)!);
                    home.requests.set(id, home.revision);
                }
                return home.afterUpdate?.() ?? { ok: true, result: { kind: 'accepted', revision: home.requests.get(id) } };
            }
            case 'session.message.send':
                if (home.session) return home.session;
                home.messages.set(String(input.localId), String(input.message));
                return { ok: true, result: { status: 'accepted', localId: input.localId } };
            default: throw new Error(`Unexpected ${actionId}`);
        }
    });
    return Object.assign(home, { updates: () => readExperimentUpdates(home.definition) });
}

async function open(definition: Parameters<typeof ExperimentRunPage>[0]['definition'] = IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1, rest: Partial<WorkflowRunSummaryV1> = {}) {
    const run = createWorkflowRunSummaryFixture({ id: RUN, revision: 4, state: 'running', origin: { kind: 'direct', originSessionId: 'session-1' }, ...rest });
    const lifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const nothing = () => {};
    const screen = await renderScreen(<AppPaneProvider><ExperimentRunPage run={run} accountLifetime={lifetime} title="Product page" definition={definition} maxTries={12} steps={null} stepsUnderTitle={() => null}
        inputs={{ mode: 'keep_trying' }} canAnswer initialOpenId="trials:0" onOpenSession={nothing} onOpenCommit={nothing} onOpenReviewHref={nothing} onBack={nothing} onOpenExperiments={nothing} /></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.findByTestId('experiment-page')).not.toBeNull());
    return screen;
}
type Screen = Awaited<ReturnType<typeof open>>;
const field = (screen: Screen) => screen.root.findAll(({ props }) => props.testID === 'experiment-message.input')[0]!.props;
const type = (screen: Screen, text: string) => act(async () => field(screen).onChangeText(text));
const send = (screen: Screen) => screen.pressByTestIdAsync('experiment-message.send');
const calls = (actionId: string) => boundary.execute.mock.calls.filter(([id]) => id === actionId).map(([, input]) => input);
const shows = (screen: Screen, words: string) => vi.waitFor(() => expect(screen.getTextContent()).toContain(words));

beforeEach(async () => {
    await prepareSessionDraftPersistenceStorage();
    boundary.execute.mockReset();
    getStorage().setState({ settings: settingsDefaults, localSettings: localSettingsDefaults, workflowRunsById: {}, workflowRunDetailsById: {}, workflowRunInvocationsByRunId: {} });
});
afterEach(async () => { await standardCleanup(); });

describe('what a person says to a running experiment', () => {
    it('gives the words to the next try and to the Session, each once under one name', async () => {
        const home = serve();
        const screen = await open();
        await type(screen, 'Leave the pictures alone');
        await send(screen);
        await shows(screen, t('experiments.changes.reads', { name: t('experiments.changes.agent') }));
        const [said] = home.updates()!.said!;
        expect(said!.text).toBe('Leave the pictures alone');
        expect([...home.messages]).toEqual([[said!.id, said!.text]]);
        expect(calls('workflow.run.update')).toEqual([expect.objectContaining({ requestId: said!.id, expectedRevision: 4 })]);
        expect(field(screen).value).toBe('');
        await screen.pressByTestIdAsync('experiment-told-close');
        expect(screen.findByTestId('experiment-told')).toBeNull();
    });

    it.each([
        ['the answer of the Run got lost', (home: ReturnType<typeof serve>) => { home.afterUpdate = () => { home.afterUpdate = undefined; return lost; }; }],
        ['the Session did not take it', (home: ReturnType<typeof serve>) => { home.session = { ok: false, errorCode: 'session_not_found', error: 'session_not_found' }; }],
    ])('keeps the words and counts them once when they are sent again after %s', async (_name, fail) => {
        const home = serve();
        const screen = await open();
        fail(home);
        await type(screen, 'Leave the pictures alone');
        await send(screen);
        await vi.waitFor(() => expect(screen.findByTestId('experiment-message-problem')).not.toBeNull());
        expect(field(screen).value).toBe('Leave the pictures alone');
        home.session = undefined;
        await send(screen);
        await vi.waitFor(() => expect(field(screen).value).toBe(''));
        expect(home.updates()!.said).toHaveLength(1);
        expect(home.messages.size).toBe(1);
    });

    it('keeps the words and what somebody else changed meanwhile, and takes them the second time', async () => {
        const home = serve();
        const screen = await open();
        home.beforeUpdate = () => { home.beforeUpdate = undefined; home.write({ dontTryAgain: [{ id: 'trials:0', tryName: 'Keep pictures longer' }] }); return undefined; };
        await type(screen, 'Leave the pictures alone');
        await send(screen);
        await shows(screen, t('experiments.changes.meanwhile'));
        expect(field(screen).value).toBe('Leave the pictures alone');
        expect(home.messages.size).toBe(0);
        // The newer state is on the page.
        expect(screen.findByTestId('experiment-take-back')).not.toBeNull();
        await send(screen);
        await vi.waitFor(() => expect(field(screen).value).toBe(''));
        expect(home.updates()).toMatchObject({ said: [{ text: 'Leave the pictures alone' }], dontTryAgain: [{ id: 'trials:0' }] });
    });

    it('keeps the words where the Run takes nothing while it waits', async () => {
        const home = serve({ unavailable: 'ineligible_state' });
        const screen = await open();
        await type(screen, 'Leave the pictures alone');
        await send(screen);
        await shows(screen, t('experiments.changes.waiting'));
        expect(field(screen).value).toBe('Leave the pictures alone');
        expect([calls('workflow.run.update').length, home.messages.size]).toEqual([0, 0]);
    });

    it.each([['may only look at the Run', { unavailable: 'run_access_denied' }], ['did not start it', { anotherStarter: true }]] as const)('lets somebody who %s write to its Session, and promises no try', async (_name, options) => {
        const home = serve(options);
        const screen = await open();
        await vi.waitFor(() => expect(field(screen).placeholder).toBe(t('experiments.sayAfter')));
        expect(screen.findByTestId('experiment-target')).toBeNull();
        // What they press begins a message, which its Session can still weigh.
        await screen.pressByTestIdAsync('experiment-dont-try-again');
        expect(field(screen).value).toBe(t('experiments.messageDontTry', { name: 'Keep pictures longer' }));
        await type(screen, 'How is it going?');
        await send(screen);
        await shows(screen, t('experiments.changes.hasIt', { name: t('experiments.changes.agent') }));
        expect([...home.messages.values()]).toEqual(['How is it going?']);
        expect(calls('workflow.run.update')).toEqual([]);
    });

    it('stays as it was for a Run that was started without the place for it', async () => {
        const home = serve({ withoutLiteral: true });
        const screen = await open(home.definition);
        await screen.pressByTestIdAsync('experiment-dont-try-again');
        expect(field(screen).value).toBe(t('experiments.messageDontTry', { name: 'Keep pictures longer' }));
        await send(screen);
        await vi.waitFor(() => expect(home.messages.size).toBe(1));
        expect([calls('workflow.run.get'), calls('workflow.run.update')]).toEqual([[], []]);
    });
});

describe('a try that is not to come again', () => {
    it('is said with one press, taken back with one, and read from the Run when the page opens again', async () => {
        const home = serve();
        const first = await open();
        await first.pressByTestIdAsync('experiment-dont-try-again');
        await shows(first, t('experiments.changes.wontTry', { name: t('experiments.changes.agent') }));
        expect(home.updates()!.dontTryAgain).toEqual([{ id: 'trials:0', tryName: 'Keep pictures longer' }]);
        expect(home.messages.size).toBe(0);
        await first.unmount();
        // Another device knows nothing but the Run.
        getStorage().setState({ workflowRunsById: {}, workflowRunDetailsById: {} });
        const again = await open();
        await vi.waitFor(() => expect(again.findByTestId('experiment-take-back')).not.toBeNull());
        await again.pressByTestIdAsync('experiment-take-back');
        await vi.waitFor(() => expect(again.findByTestId('experiment-dont-try-again')).not.toBeNull());
        expect(home.updates()!.dontTryAgain).toEqual([]);
    });

    it('stays as it was and says why when the Run cannot be reached', async () => {
        const home = serve();
        const screen = await open();
        home.beforeUpdate = () => ({ ok: true, result: { kind: 'coordinator_unavailable' } });
        await screen.pressByTestIdAsync('experiment-dont-try-again');
        await vi.waitFor(() => expect(screen.findByTestId('experiment-not-again-problem')).not.toBeNull());
        expect(screen.findByTestId('experiment-dont-try-again')).not.toBeNull();
        expect(home.updates()!.dontTryAgain ?? []).toEqual([]);
    });
});

describe('what is good enough while it runs', () => {
    it('counts from the next try on, and the one that runs ends as it began', async () => {
        const home = serve();
        const screen = await open();
        await vi.waitFor(() => expect(screen.findByTestId('experiment-target')).not.toBeNull());
        await screen.pressByTestIdAsync('experiment-target');
        await act(async () => screen.root.findAll(({ props }) => props.testID === 'experiment-target-value')[0]!.props.onChangeText('1.65'));
        await screen.pressByTestIdAsync('experiment-target-change');
        await shows(screen, t('experiments.changes.endsAsBegun', { count: 2 }));
        expect(screen.getTextContent()).toContain('try 3');
        expect(screen.getTextContent()).toContain('Product page under 1.65 seconds');
        expect(screen.getTextContent()).not.toContain('Product page under 2 seconds');
        // The try that is open was held against the number before.
        expect(screen.getTextContent()).toContain(t('experiments.changes.judgedBy', { target: 'under 2 s' }));
        expect(home.updates()!.goodEnough).toEqual({ ...speed, target: '1.65', precision: 2 });
        expect(screen.findByTestId('experiment-target-panel')).toBeNull();
    });
});
