import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SCM_REMOTE_PUSH_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WorkflowInvocationListResultV1Schema, WorkflowRunGetResultV1Schema, type WorkflowRunEditorV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1 } from '@happier-dev/protocol/workflows/builtins/improveThroughExperiments';
import { executeWorkflowExperimentV1, workflowExperimentCandidateBlocks, WorkflowExperimentInputV1Schema } from '@happier-dev/protocol/workflows/workflowExperimentV1';
import { findWorkflowBlock, updateWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { WorkflowProgressEnvelopeV1Schema, type WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { projectWorkflowInvocationRecovery } from '@/components/workflows/run/workflowRunDetailPresentation';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createFallenExperimentRows } from '@/dev/testkit/fixtures/experimentRunFixture';
import { createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createWorkflowRunStepsFixture } from '@/dev/testkit/fixtures/workflowRunStepsFixture';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { getStorage } from '@/sync/domains/state/storageStore';
import { readExperimentUpdates, writeExperimentUpdates, type ExperimentLimits, type ExperimentUpdates } from '@/sync/domains/workflows/experimentUpdates';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { t } from '@/text';

import { describeExperimentEndsAt } from './experimentCopy';
import { dropHeldExperimentEdits, dropHeldRunSteps, holdRunSteps } from './experimentHeldChanges';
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
const BEGAN_MS = Date.now() - 30 * 60_000;
const scope = { serverId: 'home-1', accountId: 'account-1' };
const speed = { kind: 'measure', id: 'speed', name: 'Product page', measure: 'load', unit: 's', subject: 'page', comparator: 'lt', target: '2', precision: 0, mustStay: false, proof: 'self' } as const;
const lost = { ok: false, errorCode: 'server_unreachable', error: 'server_unreachable' };

const HOUR_MS = 3_600_000;
/** After the first try the Run asks, or went on with an answer. */
type Asked = 'waiting' | Readonly<{ code: string }>;
/** A round of three: the first is made and measured, the two others are still being made, each in a place of its own. */
type Together = 'together';

/** One try is over and the second one runs. */
async function createRows(asked?: Asked | Together) {
    const address = async () => undefined;
    const input = WorkflowExperimentInputV1Schema.parse({ phase: 'rule', objective: 'Product page under 2 seconds', conditions: [speed], goodEnough: speed,
        aimFor: '', measurement: 'measure', confirmation: 'own-check', confirmationReset: '', repeats: 1, boldness: 'careful', misses: 0, strikes: 3, round: 0 });
    const rule = JSON.parse(JSON.stringify(await executeWorkflowExperimentV1(input, address, address as never)));
    const at = (blockId: string, index: number) => ({ kind: 'iteration', blockId, index });
    const row = (blockId: string, path: readonly object[], envelope: Record<string, unknown>, lifecycle = 'completed') => ({ blockId, path, envelope, lifecycle });
    const reading = (blockId: string, sequence: number, value: number) => ({ source: { invocation: { runId: RUN, invocationRecordId: `${blockId}-${sequence}`, invocationAttempt: '0' }, revision: String(sequence).repeat(40).slice(0, 40), environment: 'shop', runner: 'shop' },
        reading: { kind: 'value', measure: 'load', subject: 'page', unit: 's', period: { from: 100, to: 200 }, value, coverage: 'complete' } });
    const frame = (index: number) => ({ blockKind: 'loop', frame: { ownerBlockId: 'trials', source: { kind: 'iteration', index: String(index) } }, container: { kind: 'body', nextBlockOrdinal: '0' } });
    const { loop, build } = workflowExperimentCandidateBlocks;
    const version = (index: number) => [at('trials', 0), at(loop, index)];
    const versionFrame = (index: number) => row(loop, version(index), { blockKind: 'loop', frame: { ownerBlockId: loop, source: { kind: 'item', index: String(index) } }, container: { kind: 'body', nextBlockOrdinal: '0' } }, 'running');
    return (asked === 'together' ? [
        row('baseline-rule', [], { blockKind: 'action', input, result: rule }),
        row('baseline', [at('baseline-repeats', 0)], { blockKind: 'action', reading: reading('baseline', 1, 3.4) }),
        row('trials', [at('trials', 0)], frame(0), 'running'),
        row('what-counts-now', [at('trials', 0)], { blockKind: 'action', input, result: rule }),
        row('plan-versions', [at('trials', 0)], { blockKind: 'action', result: JSON.parse(JSON.stringify(await executeWorkflowExperimentV1(WorkflowExperimentInputV1Schema.parse({ phase: 'plan_versions', count: 3, rankedIdeas: ['Prices', 'Pictures', 'Code'] }), address, address as never))) }),
        ...[0, 1, 2].map(versionFrame),
        row(build, version(0), { blockKind: 'step', result: { idea: 'Prices', change: 'A day', lesson: 'Few come back' } }),
        row('measure', [...version(0), at('repeat-measure', 0)], { blockKind: 'action' }, 'running'),
        row(build, version(1), { blockKind: 'step', execution: { kind: 'session', sessionId: 'session-pictures', localInputId: 'pictures' } }, 'running'),
        row(build, version(2), { blockKind: 'step', execution: { kind: 'detached_run', runId: 'run-code', localInputId: 'code', runtimeSelection: {} } }, 'running'),
    ] : [
        row('baseline-rule', [], { blockKind: 'action', input, result: rule }),
        row('baseline', [at('baseline-repeats', 0)], { blockKind: 'action', reading: reading('baseline', 1, 3.4) }),
        row('trials', [at('trials', 0)], frame(0)),
        row('what-counts-now', [at('trials', 0)], { blockKind: 'action', input, result: rule }),
        row('build', [at('trials', 0)], { blockKind: 'step', result: { idea: 'Keep pictures longer', change: 'A day', lesson: 'Few come back' } }),
        row('measure', [at('trials', 0), at('repeat-measure', 0)], { blockKind: 'action', reading: reading('measure', 5, 3.6) }),
        row('trials', [], { blockKind: 'loop', container: { kind: 'loop', mode: 'until', nextMemberIndex: '0', nextBodyBlockOrdinal: '0' } }, 'running'),
        ...(asked === undefined ? [] : [row('ask-me', [at('trials', 0)], asked === 'waiting' ? { blockKind: 'wait' } : { blockKind: 'wait', result: 'continue', reason: { code: asked.code, reviewUpdateRefused: true } }, asked === 'waiting' ? 'waiting_for_review' : 'completed')]),
        ...(asked === 'waiting' ? [] : [
        row('trials', [at('trials', 1)], frame(1), 'running'),
        row('what-counts-now', [at('trials', 1)], { blockKind: 'action', input, result: rule }),
        row('build', [at('trials', 1)], { blockKind: 'step' }, 'running'),
        ]),
    ]).map(({ blockId, path, envelope, lifecycle }, sequence) => {
        const index = createWorkflowInvocationIndexFixture({ id: `${blockId}-${sequence}`, runId: RUN, sequence: String(sequence), lifecycle: lifecycle as 'completed', createdAt: new Date(BEGAN_MS).toISOString() });
        return { index, parentRevision: 4, progress: WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', attempt: index.attempt,
            logicalInvocationRecordId: index.id, invocationPath: { blockId, scope: path }, ...envelope }) };
    });
}

type Unavailable = Extract<WorkflowRunEditorV1, { kind: 'unavailable' }>['reason'];
/** The Home's Run: its accepted revision is what every device reads. */
function serve(options: Readonly<{ state?: WorkflowRunSummaryV1['state']; unavailable?: Unavailable; withoutLiteral?: true; anotherStarter?: true; asked?: 'waiting' | Together; runId?: string; rows?: ReturnType<typeof createFallenExperimentRows> }> = {}) {
    const accepted = options.withoutLiteral ? { ...IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1, blocks: IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1.blocks.map((block) => block.id !== 'trials' || block.kind !== 'loop' ? block : {
        ...block, body: block.body.map((step) => {
            if (step.id !== 'what-counts-now' || step.kind !== 'action') return step;
            const { updates: _, ...input } = step.input;
            return { ...step, input };
        }) }) } : IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1;
    const home = { revision: 4, definition: accepted, unavailable: options.unavailable, requests: new Map<string, number>(), messages: new Map<string, string>(),
        beforeUpdate: undefined as (() => Record<string, unknown> | undefined) | undefined, afterUpdate: undefined as (() => Record<string, unknown> | undefined) | undefined, session: undefined as Record<string, unknown> | undefined,
        write(updates: ExperimentUpdates) { home.definition = writeExperimentUpdates(home.definition, updates); home.revision += 1; } };
    let rows: Promise<{ index: unknown }[]> = options.rows ?? createRows(options.asked);
    const limits = (): ExperimentLimits => {
        const loop = home.definition.blocks.find((block) => block.id === 'trials');
        const { maxIterations, maxElapsedMs } = loop?.kind === 'loop' && loop.repetition.kind === 'until' ? loop.repetition : {};
        return { maxIterations: typeof maxIterations === 'number' ? maxIterations : 12, maxElapsedMs: typeof maxElapsedMs === 'number' ? maxElapsedMs : 8 * HOUR_MS };
    };
    boundary.execute.mockImplementation(async (actionId, input) => {
        switch (actionId) {
            case 'workflow.run.invocations.list': {
                const invocationDetails = await rows;
                return { ok: true, result: WorkflowInvocationListResultV1Schema.parse({ invocations: invocationDetails.map(({ index }) => index), parentRevision: 4, invocationDetails }) };
            }
            case 'workflow.run.get': {
                const { editor, ...detail } = createWorkflowRunStepsFixture({ runId: options.runId ?? RUN, title: 'Product page', revision: home.revision, definition: home.definition, unavailable: home.unavailable, remaining: { trials: null, 'what-counts-now': null } });
                return { ok: true, result: WorkflowRunGetResultV1Schema.parse({ ...detail, run: { ...detail.run, state: options.state ?? detail.run.state }, definition: accepted, authoredDefinition: accepted, editor: editor?.kind !== 'available' ? editor
                    : { ...editor, steps: editor.steps.map((step) => step.blockId === 'trials' ? { ...step, fields: ['maxIterations', 'maxElapsedMs'], loopLimits: limits() } : ({ ...step, fields: options.anotherStarter ? ['timeLimit'] : ['literalInputs'], ...(options.anotherStarter ? {} : { literalInputNames: ['updates'] }) })) } }) };
            }
            case 'workflow.run.update': {
                const refused = home.beforeUpdate?.();
                if (refused) return refused;
                const id = String(input.requestId);
                if (!home.requests.has(id)) {
                    if (input.expectedRevision !== home.revision) return { ok: true, result: { kind: 'stale_revision', revision: home.revision } };
                    home.definition = input.definition as typeof accepted;
                    home.revision += 1;
                    home.requests.set(id, home.revision);
                }
                return home.afterUpdate?.() ?? { ok: true, result: { kind: 'accepted', revision: home.requests.get(id) } };
            }
            case 'workflow.run.invocations.complete_review': {
                const refused = home.beforeUpdate?.();
                if (refused) return refused;
                const invocation = (await rows).find(({ index }) => (index as { id: string }).id === (input.invocation as { recordId: string }).recordId)!.index;
                return { ok: true, result: { run: createWorkflowRunSummaryFixture({ id: RUN, revision: 5, state: 'queued' }), invocation, disposition: 'completed' } };
            }
            case 'session.message.send':
                if (home.session) return home.session;
                home.messages.set(String(input.localId), String(input.message));
                return { ok: true, result: { status: 'accepted', localId: input.localId } };
            default: throw new Error(`Unexpected ${actionId}`);
        }
    });
    return Object.assign(home, { updates: () => readExperimentUpdates(home.definition), limits, went: (reason: Readonly<{ code: string }>) => { rows = createRows(reason); } });
}

async function open(definition: Parameters<typeof ExperimentRunPage>[0]['definition'] = IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1, rest: Partial<WorkflowRunSummaryV1> = {}, props: Partial<Parameters<typeof ExperimentRunPage>[0]> = {}) {
    const run = createWorkflowRunSummaryFixture({ id: RUN, revision: 4, state: 'running', origin: { kind: 'direct', originSessionId: 'session-1' }, ...rest });
    const lifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const nothing = () => {};
    const screen = await renderScreen(<AppPaneProvider><ExperimentRunPage run={run} accountLifetime={lifetime} title="Product page" definition={definition} maxTries={12} steps={null} stepsUnderTitle={() => null}
        inputs={{ mode: 'keep_trying' }} canAnswer initialOpenId="trials:0" onOpenSession={nothing} onOpenCommit={nothing} onOpenReviewHref={nothing} onBack={nothing} onOpenExperiments={nothing} {...props} /></AppPaneProvider>);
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
afterEach(async () => {
    await standardCleanup();
    // Held for as long as the App is open, and every case here has the same question.
    dropHeldExperimentEdits(`${RUN}:ask-me-7:0`);
});

describe('why a visitor round ended early', () => {
    it('uses the saved push refusal on the Experiment page', async () => {
        const runId = '4cc454eb-512d-4a64-a480-433052cbbfa8';
        // Projection of the retained failed rows in round one, at their saved content revisions.
        const loopId = '37ce49af-4e77-4c37-bb1c-96703e28dff5';
        const roundId = '8aedbdb1-26e1-4267-ae27-951f3e0b136a';
        const scope = [{ kind: 'iteration', blockId: 'visitor-rounds', index: 0 }] as const;
        const code = 'REMOTE_NON_FAST_FORWARD';
        const message = [
            'To https://example.com/shop/letters.git',
            ' ! [rejected]        letter-refused -> letter-refused (non-fast-forward)',
            "error: failed to push some refs to 'https://example.com/shop/letters.git'",
            'hint: Updates were rejected because the tip of your current branch is behind',
            'hint: its remote counterpart. If you want to integrate the remote changes,',
            "hint: use 'git pull' before pushing again.",
            "hint: See the 'Note about fast-forwards' in 'git push --help' for details.",
            '',
        ].join('\n');
        const rows = [
            { id: loopId, parentRecordId: '827ee06c-3556-469d-85b7-7503d3e2bb5b', sequence: '4', memberOrdinal: '0', contentRevision: '1', created: 1798838593915, updated: 1798838606651, blockKind: 'loop', blockId: 'visitor-rounds', reason: { code } },
            { id: roundId, parentRecordId: loopId, sequence: '5', memberOrdinal: '0', contentRevision: '2', created: 1798838593940, updated: 1798838606629, blockKind: 'group', blockId: 'visitor-round', reason: { code } },
            { id: '776819e7-900f-4cc2-bf14-c182c8827728', parentRecordId: roundId, sequence: '20', memberOrdinal: '14', contentRevision: '4', created: 1798838602057, updated: 1798838606530, blockKind: 'action', blockId: 'visitor-push', reason: { code, message } },
        ].map(({ blockKind, blockId, reason, created, updated, ...index }) => ({
            index: createWorkflowInvocationIndexFixture({
                ...index, runId, attempt: '0', lifecycle: 'failed',
                createdAt: new Date(created).toISOString(), updatedAt: new Date(updated).toISOString(),
            }),
            parentRevision: 4,
            progress: WorkflowProgressEnvelopeV1Schema.parse({
                kind: 'happier.workflow-progress.v1', blockKind, attempt: '0', logicalInvocationRecordId: index.id,
                invocationPath: { blockId, scope }, reason,
                ...(blockId === 'visitor-rounds' ? {
                    container: { kind: 'body', nextBlockOrdinal: '0' },
                    frame: { ownerBlockId: 'visitor-rounds', source: { kind: 'iteration', index: '0' } },
                } : {}),
                ...(blockId === 'visitor-push' ? { execution: {
                    kind: 'action', actionId: SCM_REMOTE_PUSH_ACTION_ID_V1,
                    localInputId: 'workflow:cbd0c8743846a78e2d14f52faf779f92f2b0c219fed54350c91f4b2e46a1512e:action',
                    actionRequestId: `${runId}/${index.id}/0`,
                    input: { cwd: `/work/shop/.dev/worktree/workflow-${runId}-4ced861b-40a9-4935-9a01-e16c5e5ba9b6`, branch: 'letter-refused' },
                } } : {}),
            }),
        }));
        serve({ rows: Promise.resolve(rows), runId });
        const failed = { id: runId, state: 'failed' as const };
        const push = rows[2]!;
        const steps = projectWorkflowInvocationRecovery({
            run: createWorkflowRunSummaryFixture(failed), invocation: push.index, progress: push.progress, machineHomeDirectory: null,
        });
        expect(steps.failureCause).toMatchObject({ headline: 'Push rejected because remote has newer commits. Fetch/pull first, then push again.' });
        const again = vi.fn();
        const screen = await open(undefined, failed, { onRunAgain: again });
        await shows(screen, 'Push rejected because remote has newer commits. Fetch/pull first, then push again.');
        await screen.pressByTestIdAsync('experiment-run-again');
        expect(again).toHaveBeenCalledOnce();
    });

    it.each([
        { blockId: 'visitor-pr', code: 'REMOTE_AUTH_REQUIRED', message: 'Resource not accessible by personal access token',
            sentence: t('workflows.problem.repositoryAccountUnavailable') },
        { blockId: 'visitor-deploy', code: 'native_build_failed', message: 'native_build_failed',
            sentence: 'The image build failed. Read its build output to fix the reported command or executable before deploying again.' },
    ])('keeps the existing sentence for a refused $blockId', async ({ blockId, code, message, sentence }) => {
        const scope = [{ kind: 'iteration', blockId: 'visitor-rounds', index: 0 }];
        const index = createWorkflowInvocationIndexFixture({ id: blockId, runId: RUN, lifecycle: 'failed' });
        serve({ rows: Promise.resolve([{ index, parentRevision: 4, progress: WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1', blockKind: 'action', attempt: '0', logicalInvocationRecordId: index.id,
            invocationPath: { blockId, scope }, reason: { code, message },
        }) }]) });
        const screen = await open(undefined, { state: 'failed' });
        await shows(screen, sentence);
    });
});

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

    it('says of a paused Run that it does not work now, never that the computer is away', async () => {
        const home = serve({ state: 'paused' });
        const screen = await open(undefined, { state: 'paused' });
        home.beforeUpdate = () => ({ ok: true, result: { kind: 'coordinator_unavailable' } });
        await type(screen, 'Leave the pictures alone');
        await send(screen);
        await shows(screen, t('workflows.run.stepsEdit.notWorkingNow'));
        expect(screen.getTextContent()).not.toContain(t('workflows.run.stepsEdit.computerAway'));
        expect(field(screen).value).toBe('Leave the pictures alone');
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

const withoutSession = { origin: { kind: 'direct' } } as const;
const keepTrying = { inputs: { mode: 'keep_trying', maxTries: 12, maxElapsedMs: 8 * HOUR_MS } };
const value = (screen: Screen, testID: string) => screen.root.findAll(({ props }) => props.testID === testID)[0]!.props;
const write = (screen: Screen, testID: string, text: string) => act(async () => value(screen, testID).onChangeText(text));
async function openLimits(screen: Screen) {
    await vi.waitFor(() => expect(screen.findByTestId('experiment-target')).not.toBeNull());
    await screen.pressByTestIdAsync('experiment-target');
}

describe('how many tries and how long while it runs', () => {
    it('gives the running experiment more tries and more time as one change, and leaves the rest as it was agreed', async () => {
        const home = serve();
        const screen = await open(undefined, {}, keepTrying);
        await openLimits(screen);
        expect(screen.getTextContent()).toContain(t('experiments.changes.targetAndLimits'));
        expect(screen.getTextContent()).toContain(t('experiments.changes.done', { count: 1 }));
        // The second try has begun, so there can't be fewer than two.
        await write(screen, 'experiment-tries-value', '1');
        expect(value(screen, 'experiment-target-change').disabled).toBe(true);
        await write(screen, 'experiment-tries-value', '20');
        const ends = screen.root.findAll(({ props }) => props.testIDPrefix === 'experiment-ends')[0]!.props;
        expect(ends.tabs).toHaveLength(3);
        expect(ends.activeTabId).toBe(String(BEGAN_MS + 8 * HOUR_MS));
        const later = ends.tabs[0].id;
        await act(async () => ends.onSelectTab(later));
        await screen.pressByTestIdAsync('experiment-target-change');
        await vi.waitFor(() => expect(screen.findByTestId('experiment-target-panel')).toBeNull());
        expect(home.limits()).toEqual({ maxIterations: 20, maxElapsedMs: Number(later) - BEGAN_MS });
        expect(Number(later)).toBeGreaterThan(BEGAN_MS + 8 * HOUR_MS);
        expect(calls('workflow.run.update')).toHaveLength(1);
        expect(home.updates()).toEqual({});
        // It opens with what the Run has now.
        await screen.pressByTestIdAsync('experiment-target');
        expect(value(screen, 'experiment-tries-value').value).toBe('20');
        expect(screen.getTextContent()).toContain(describeExperimentEndsAt(Number(later), Date.now()));
    });

    it('can go on when the last try of the agreement already runs', async () => {
        const home = serve();
        home.definition = { ...home.definition, blocks: home.definition.blocks.map((block) => block.id === 'trials' && block.kind === 'loop' && block.repetition.kind === 'until' ? { ...block, repetition: { ...block.repetition, maxIterations: 2 } } : block) };
        const screen = await open(undefined, {}, { ...keepTrying, maxTries: 2 });
        // No try follows, so nothing can be said to one.
        expect(screen.findByTestId('experiment-dont-try-again')).not.toBeNull();
        await openLimits(screen);
        await write(screen, 'experiment-tries-value', '4');
        await screen.pressByTestIdAsync('experiment-target-change');
        await vi.waitFor(() => expect(home.limits().maxIterations).toBe(4));
        // The press now counts for the next try instead of beginning a message.
        await screen.pressByTestIdAsync('experiment-dont-try-again');
        await vi.waitFor(() => expect(home.updates()!.dontTryAgain).toHaveLength(1));
    });
});

describe('an experiment without a Session', () => {
    it('gives the words to the next try alone, once', async () => {
        const home = serve();
        const screen = await open(undefined, withoutSession);
        await vi.waitFor(() => expect(field(screen).placeholder).toBe(t('experiments.sayNext')));
        await type(screen, 'Leave the pictures alone');
        await send(screen);
        await shows(screen, t('experiments.changes.reads', { name: t('experiments.changes.agent') }));
        expect(home.updates()!.said).toEqual([{ id: expect.any(String), text: 'Leave the pictures alone' }]);
        expect(home.messages.size).toBe(0);
        expect(field(screen).value).toBe('');
    });

    it('has no field for somebody who did not start it', async () => {
        serve({ anotherStarter: true });
        const screen = await open(undefined, withoutSession);
        await vi.waitFor(() => expect(calls('workflow.run.get')).toHaveLength(1));
        expect(screen.findAllByTestId('experiment-message')).toHaveLength(0);
    });
});

describe('a change while it asks', () => {
    const asking = { ...withoutSession, state: 'waiting_for_review' } as const;
    const answers = () => calls('workflow.run.invocations.complete_review');

    it('goes along with the answer as one call, also after the page was left', async () => {
        const home = serve({ asked: 'waiting' });
        const first = await open(undefined, asking, keepTrying);
        await openLimits(first);
        await write(first, 'experiment-target-value', '1.65');
        await write(first, 'experiment-tries-value', '20');
        await first.pressByTestIdAsync('experiment-target-change');
        await shows(first, 'Product page under 1.65 seconds');
        await type(first, 'Leave the pictures alone');
        await send(first);
        await vi.waitFor(() => expect(field(first).value).toBe(''));
        expect([calls('workflow.run.update'), answers()]).toEqual([[], []]);
        await first.unmount();
        const screen = await open(undefined, asking, keepTrying);
        await shows(screen, 'Product page under 1.65 seconds');
        await screen.pressByTestIdAsync('experiment-continue');
        await vi.waitFor(() => expect(answers()).toHaveLength(1));
        const { update, ...answer } = answers()[0]! as { update: { requestId: string; expectedRevision: number; definition: typeof home.definition } };
        expect(answer).toMatchObject({ runId: RUN, mode: 'use_result', value: 'continue' });
        expect(update.expectedRevision).toBe(4);
        expect(readExperimentUpdates(update.definition)).toMatchObject({ goodEnough: { target: '1.65' }, said: [{ text: 'Leave the pictures alone' }] });
        expect(update.definition.blocks.find((block) => block.id === 'trials')).toMatchObject({ repetition: { kind: 'until', maxIterations: 20, maxElapsedMs: { kind: 'input' } } });
        expect([calls('workflow.run.update'), [...home.messages]]).toEqual([[], []]);
    });

    it.each([['continue', 'experiment-continue'], ['finish', 'experiment-finish']])('leaves the change out of a plain answer: %s', async (answer, button) => {
        serve({ asked: 'waiting' });
        const screen = await open(undefined, asking, keepTrying);
        if (answer === 'finish') {
            await openLimits(screen);
            await write(screen, 'experiment-tries-value', '20');
            await screen.pressByTestIdAsync('experiment-target-change');
        }
        await screen.pressByTestIdAsync(button);
        await vi.waitFor(() => expect(answers()).toHaveLength(1));
        expect(answers()[0]).toMatchObject({ value: answer });
        expect(answers()[0]).not.toHaveProperty('update');
    });

    it('takes steps along that were changed in the editor, together with its own change', async () => {
        const home = serve({ asked: 'waiting' });
        const seen = home.definition;
        const edited = updateWorkflowBlock(seen, 'build', (block) => block.kind === 'step' ? { ...block, document: { ...block.document, text: 'Build it well' } } : block);
        holdRunSteps(RUN, scope, { seen, edited, leftOut: [], moved: [] });
        try {
            const screen = await open(undefined, asking, keepTrying);
            await shows(screen, t('workflows.run.stepsEdit.goesWithAnswer'));
            await openLimits(screen);
            await write(screen, 'experiment-tries-value', '20');
            await screen.pressByTestIdAsync('experiment-target-change');
            await screen.pressByTestIdAsync('experiment-continue');
            await vi.waitFor(() => expect(answers()).toHaveLength(1));
            const { definition } = answers()[0]!.update as { definition: typeof home.definition };
            expect(findWorkflowBlock(definition, 'build')).toMatchObject({ document: { text: 'Build it well' } });
            expect(findWorkflowBlock(definition, 'trials')).toMatchObject({ repetition: { maxIterations: 20 } });
        } finally {
            dropHeldRunSteps(RUN, scope);
        }
    });

    it('sends the same request again when the answer got lost', async () => {
        const home = serve({ asked: 'waiting' });
        const screen = await open(undefined, asking, keepTrying);
        await openLimits(screen);
        await write(screen, 'experiment-tries-value', '20');
        await screen.pressByTestIdAsync('experiment-target-change');
        home.beforeUpdate = () => { home.beforeUpdate = undefined; return lost; };
        await screen.pressByTestIdAsync('experiment-continue');
        await vi.waitFor(() => expect(screen.findByTestId('experiment-question-problem')).not.toBeNull());
        await screen.pressByTestIdAsync('experiment-continue');
        await vi.waitFor(() => expect(answers()).toHaveLength(2));
        expect(answers()[0]!.update).toEqual(answers()[1]!.update);
    });

    it.each([['stale_revision', 'changedMeanwhile'], ['needs_new_start', 'needsNewStartBody']] as const)('says that the Run went on without the change after %s, and keeps what was typed', async (code, words) => {
        const home = serve({ asked: 'waiting' });
        const first = await open(undefined, asking, keepTrying);
        await openLimits(first);
        await write(first, 'experiment-tries-value', '20');
        await first.pressByTestIdAsync('experiment-target-change');
        await type(first, 'Leave the pictures alone');
        await send(first);
        await first.pressByTestIdAsync('experiment-continue');
        await vi.waitFor(() => expect(answers()).toHaveLength(1));
        await first.unmount();
        home.went({ code });
        const screen = await open(undefined, { ...withoutSession, revision: 5 }, keepTrying);
        await vi.waitFor(() => expect(screen.findByTestId('experiment-change-refused')).not.toBeNull());
        expect(screen.getTextContent()).toContain(t('workflows.run.stepsEdit.answeredWithout'));
        expect(screen.getTextContent()).toContain(t(`workflows.run.stepsEdit.${words}`));
        await vi.waitFor(() => expect(field(screen).value).toBe('Leave the pictures alone'));
        await openLimits(screen);
        expect(value(screen, 'experiment-tries-value').value).toBe('20');
        // Asked for again, it goes to the Run that is running now.
        await screen.pressByTestIdAsync('experiment-target-change');
        await vi.waitFor(() => expect(home.limits().maxIterations).toBe(20));
        await vi.waitFor(() => expect(screen.findByTestId('experiment-change-refused')).toBeNull());
    });
});

describe('versions that are still being made', () => {
    it('names them, and a name opens the chat in which that version is made', async () => {
        serve({ asked: 'together' });
        const [onOpenSession, onOpenExecutionRun] = [vi.fn(), vi.fn()];
        const screen = await open(undefined, {}, { onOpenSession, onOpenExecutionRun });
        await shows(screen, 'Pictures and Code');
        expect([...new Set(screen.root.findAll(({ props }) => props.accessibilityRole === 'link').map(({ props }) => props.accessibilityLabel))]).toEqual(['Pictures', 'Code']);
        await screen.pressByTestIdAsync('experiment-chat-trials:1');
        await screen.pressByTestIdAsync('experiment-chat-trials:2');
        expect([onOpenSession.mock.calls, onOpenExecutionRun.mock.calls]).toEqual([[['session-pictures']], [['run-code']]]);
    });

    it('only says the names where the person cannot open the chats', async () => {
        serve({ asked: 'together' });
        const { availability } = createWorkflowRunSummaryFixture();
        const screen = await open(undefined, { availability: { ...availability, inspectExecution: false } }, { onOpenExecutionRun: vi.fn() });
        await shows(screen, 'Pictures and Code');
        expect(screen.root.findAll(({ props }) => String(props.testID).startsWith('experiment-chat-'))).toEqual([]);
    });
});

describe('a try that is over', () => {
    const ended = { state: 'succeeded', finishedAt: '2026-09-08T12:00:00.000Z' } as const;
    /** The Run keeps who made each of its two tries: the first a Session, the best one, `trials:1`, a Run of its own. */
    const madeBy = async (...makers: readonly (object | undefined)[]) => (await createFallenExperimentRows(RUN, 1.8)).map((row) => {
        const { invocationPath: { blockId, scope } } = row.progress;
        const last = scope.at(-1);
        const maker = blockId === 'build' && last?.kind === 'iteration' ? makers[last.index] : undefined;
        return maker === undefined ? row : { ...row, progress: WorkflowProgressEnvelopeV1Schema.parse({ ...row.progress, execution: maker }) };
    });
    const link = (screen: Screen, id: string) => screen.findByTestId(`experiment-chat-${id}`);

    it('opens where it was made, the best one and an earlier one, and has no link where the Run kept no address', async () => {
        const [session, detached] = [{ kind: 'session', sessionId: 'session-pictures', localInputId: 'pictures' }, { kind: 'detached_run', runId: 'run-page', localInputId: 'page', runtimeSelection: {} }];
        const [onOpenSession, onOpenExecutionRun] = [vi.fn(), vi.fn()];
        serve({ rows: madeBy(session, detached) });
        const best = await open(undefined, ended, { onOpenSession, onOpenExecutionRun, initialOpenId: 'trials:1' });
        expect(best.getTextContent(link(best, 'trials:1')!)).toBe(t('workflows.events.openRun'));
        await best.pressByTestIdAsync('experiment-chat-trials:1');
        await best.unmount();
        const earlier = await open(undefined, ended, { onOpenSession, onOpenExecutionRun, initialOpenId: 'trials:0' });
        expect(earlier.getTextContent(link(earlier, 'trials:0')!)).toBe(t('workflows.events.openSession'));
        await earlier.pressByTestIdAsync('experiment-chat-trials:0');
        await earlier.unmount();
        expect([onOpenSession.mock.calls, onOpenExecutionRun.mock.calls]).toEqual([[['session-pictures']], [['run-page']]]);

        serve({ rows: madeBy(session) });
        const unknown = await open(undefined, ended, { onOpenSession, onOpenExecutionRun, initialOpenId: 'trials:1' });
        expect(unknown.findByTestId('experiment-try-details')).not.toBeNull();
        expect(link(unknown, 'trials:1')).toBeNull();
        await unknown.unmount();
    });

    it('has no link for somebody who may not open the work of the Run', async () => {
        serve({ rows: madeBy(undefined, { kind: 'detached_run', runId: 'run-page', localInputId: 'page', runtimeSelection: {} }) });
        const { availability } = createWorkflowRunSummaryFixture();
        const screen = await open(undefined, { ...ended, availability: { ...availability, inspectExecution: false } }, { onOpenExecutionRun: vi.fn(), initialOpenId: 'trials:1' });
        expect(screen.findByTestId('experiment-try-details')).not.toBeNull();
        expect(link(screen, 'trials:1')).toBeNull();
        await screen.unmount();
    });
});

describe('a version that did not hold', () => {
    it('tells the Session both numbers when it is kept anyway', async () => {
        const home = serve({ rows: createFallenExperimentRows(RUN) });
        const screen = await open(undefined, { state: 'succeeded', finishedAt: '2026-09-08T12:00:00.000Z' }, { ...keepTrying, maxTries: 2, initialOpenId: 'trials:1' });
        await screen.pressByTestIdAsync('experiment-keep-anyway');
        await vi.waitFor(() => expect(home.messages.size).toBe(1));
        expect([...home.messages.values()]).toEqual([t('experiments.messages.keepNotHeld', { title: 'Product page', version: t('experiments.messageVersion', { name: 'Load only this page', revision: 'c'.repeat(7) }), first: '1.8 s', again: '2.4 s' })]);
        expect(screen.getTextContent()).toContain(t('experiments.notHeldBody', { first: '1.8 s', again: '2.4 s' }));
    });

    it('tells the Session that measuring it again gave no answer when it is kept anyway', async () => {
        const home = serve({ rows: createFallenExperimentRows(RUN, null) });
        const screen = await open(undefined, { state: 'succeeded', finishedAt: '2026-09-08T12:00:00.000Z' }, { ...keepTrying, maxTries: 2, initialOpenId: 'trials:1' });
        expect(screen.getTextContent()).not.toContain(t('experiments.endDidNotHold'));
        await screen.pressByTestIdAsync('experiment-keep-anyway');
        await vi.waitFor(() => expect(home.messages.size).toBe(1));
        expect([...home.messages.values()]).toEqual([t('experiments.messages.keepUnanswered', { title: 'Product page', version: t('experiments.messageVersion', { name: 'Load only this page', revision: 'c'.repeat(7) }) })]);
    });
});
