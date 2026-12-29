// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { JsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import type { ReviewTryItReportV1, ReviewTryItStepResultV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { captureWorkflowReviewV1 } from '@happier-dev/protocol/workflows/workflowReviewCaptureV1';
import { WorkflowProgressEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowBlock, WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { validateWorkflowDefinition } from '@happier-dev/protocol/workflows/workflowValidationV1';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { mergeChromeConfig } from '@/modal/components/customModalChrome';
import type { CustomModalChromeConfig } from '@/modal/types';
import type { TryItTester } from '../tryIt/tryItReport';

const actions = vi.hoisted(() => ({ calls: [] as { actionId: string; input: Record<string, unknown>; project?: unknown }[],
  answer: (_actionId: string, _input: Record<string, unknown>): unknown => undefined, pushed: [] as unknown[], allocated: 0, device: 'desktop' as 'desktop' | 'phone' }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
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
// The signed-in Account's keys: an identity of its own Workflows is proven with them.
vi.mock('@/sync/ops/actions/actionAccountContext', async importOriginal => ({
  ...await importOriginal<typeof import('@/sync/ops/actions/actionAccountContext')>(),
  captureLazyActionAccountContext: async () => ({ allocateLibraryArtifactId: async () => `00000000-0000-4000-8000-00000000000${++actions.allocated}`, dispose: () => {} }),
}));
// The device's window.
vi.mock('@/utils/platform/responsive', async importOriginal => ({
  ...await importOriginal<typeof import('@/utils/platform/responsive')>(), useDeviceType: () => actions.device,
}));
vi.mock('@/components/appShell/workspace/destinationRoute', async importOriginal => ({
  ...await importOriginal<typeof import('@/components/appShell/workspace/destinationRoute')>(),
  useRouter: () => ({ push: (route: unknown) => actions.pushed.push(route), pushRetainingCurrent: (route: unknown) => actions.pushed.push(route) }),
}));

const { ReviewTestSheet } = await import('./ReviewTestSheet');
const { readReviewTestSteps } = await import('./reviewTestDraft');
const { readRepositoryWorkflowEditorSeed } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { workflowRunRowFromSummary } = await import('@/sync/store/domains/workflowRuns');
const { getStorage } = await import('@/sync/domains/state/storageStore');

const { sync } = await import('@/sync/syncEngine');
const { Modal } = await import('@/modal');
const { t } = await import('@/text');

const scope = { serverId: 'home', accountId: 'alice' };
let lifetime: ServerAccountScopeLifetime;
const CHECKOUT = { machineId: 'laptop', directory: '/work/ledger' };
const PROJECT = { id: 'ledger-project', serverId: 'home', machineId: 'laptop', rootPath: '/work/ledger', createdAtMs: 1 };

const recorded = (kind: string, payload: JsonObject) => ({ v: 1, automationRequestId: `old-${kind}`, browserSessionId: 'tester-session', viewId: 'tester-view',
  navigationGeneration: 3, requestedBy: 'agent', requesterRef: { kind: 'session', id: 'tester-session' }, actionKind: kind, timeoutMs: 1000, payload });
const act_ = (kind: string, payload: JsonObject) => ({ requestId: `r-${kind}-${JSON.stringify(payload)}`, actionId: `browser.automation.${kind}`,
  input: recorded(kind, payload), status: 'succeeded' as const }) as ReviewTryItStepResultV1['actions'][number];
const step = (scenarioId: string, stepId: string, title: string, stepActions: ReviewTryItStepResultV1['actions'], extra: Partial<ReviewTryItStepResultV1> = {}): ReviewTryItStepResultV1 =>
  ({ scenarioId, stepId, targetId: 'desktop', occurrence: 1, attempt: 1, title, verdict: 'passed', actions: stepActions, moments: [], ...extra });

const REPORT: ReviewTryItReportV1 = { v: 1, targets: [{ targetId: 'desktop', kind: 'browser' }], recordings: [], notCovered: [],
  scenarios: [{ scenarioId: 'save', title: 'Saving a filter' }, { scenarioId: 'rename', title: 'Renaming keeps the filter’s results' }, { scenarioId: 'sign-in', title: 'Signing in' }],
  steps: [
    step('save', 'save-1', 'Open Transactions', [act_('navigate', { url: 'http://localhost:5173/transactions' })]),
    step('save', 'save-2', 'Press Save filter', [act_('tap', { locator: 'text=Save filter' })]),
    step('rename', 'rename-1', 'Click Rename', [act_('navigate', { url: 'http://localhost:5173/transactions' }), act_('tap', { locator: 'text=Rename' })]),
    step('rename', 'rename-2', 'See the results', [act_('check', { locator: 'text=6 transactions', expect: { kind: 'visible' } })], { expected: '6 transactions' }),
    step('sign-in', 'sign-in-1', 'Enter the password', [{ requestId: 'secret', actionId: 'browser.automation.secret.fill', status: 'succeeded' }]),
    step('sign-in', 'sign-in-2', 'Press Sign in', [act_('tap', { locator: 'text=Sign in' })]),
  ] };
const TESTER: TryItTester = { rowId: 'qa', name: 'QA', agentId: 'claude', finishedAt: 1, report: REPORT };

const digest = 'a'.repeat(64);
const savedAnswer = (input: Record<string, unknown>) => ({ ok: true, result: { workflow: input.workflow, path: String(input.workflow).slice('repo:'.length), digest, consent: 'trusted' } });
/** The Browser of a Run comes with the Run: nobody is asked for its ids. */
const captureAnswer = (input: Record<string, unknown>, report = REPORT) => {
  const result = captureWorkflowReviewV1(input as Parameters<typeof captureWorkflowReviewV1>[0], report);
  return { ok: true, result: { ...result, drafts: result.drafts.map(draft => ({ ...draft, definition: draft.definition && { ...draft.definition,
    inputs: draft.definition.inputs.map(item => item.name === 'browser_session_id' || item.name === 'view_id' ? { ...item, required: false, default: 'run' } : item) } })) } };
};

/** Where a Run stands: every step done, still on the way at a step, or stopped at one. */
type Stand = Readonly<{ state: 'succeeded' | 'running' | 'failed' | 'cancelled'; /** The step at which it stands asks the person. */ waits?: true; at?: string; code?: string; check?: Readonly<{ expected: string; observed: string }> }>;
const runs = new Map<string, { definition: WorkflowDefinitionV1; title: string; stand: Stand; revision: number }>();
/** What the next Runs come to, by the title of their test; a test without an entry passes. */
let stands: Record<string, Stand> = {};
const summary = (id: string) => {
  const { revision, stand } = runs.get(id)!;
  return createWorkflowRunSummaryFixture({ id, origin: { kind: 'direct' }, state: stand.state, revision, workflowCustodyState: stand.state === 'running' ? 'pending' : 'settled',
    availability: { pause: false, cancel: stand.state === 'running' }, errorCode: stand.state === 'failed' ? stand.code ?? 'workflow_failed' : null });
};
function invocationsOf(runId: string) {
  const { definition, stand } = runs.get(runId)!;
  const rows: { index: ReturnType<typeof createWorkflowInvocationIndexFixture>; progress: unknown }[] = [];
  const add = (id: string, parent: string | null, blockId: string, blockKind: string, lifecycle: 'completed' | 'running' | 'failed' | 'waiting_for_approval', block?: WorkflowBlock) => {
    const failed = lifecycle === 'failed' && block !== undefined;
    rows.push({ index: createWorkflowInvocationIndexFixture({ id, runId, parentRecordId: parent, sequence: String(rows.length), memberOrdinal: String(rows.filter(row => row.index.parentRecordId === parent).length), lifecycle,
      createdAt: '2026-12-29T10:00:00.000Z', updatedAt: '2026-12-29T10:00:01.500Z' }),
    progress: WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', invocationPath: { blockId, scope: [] }, blockKind, attempt: '0', logicalInvocationRecordId: id,
      timing: { startedAt: '2026-12-29T10:00:00.000Z' }, ...(failed && stand.code ? { reason: { code: stand.code, message: stand.code } } : {}),
      ...(failed && stand.check && block.kind === 'action' ? { result: { check: { met: false, ...stand.check } }, execution: { kind: 'action', localInputId: 'l', actionRequestId: 'r', actionId: block.actionId,
        input: { v: 1, automationRequestId: 'a', browserSessionId: 'run', viewId: 'run', navigationGeneration: 1, requestedBy: 'system', requesterRef: { kind: 'workflow', id: 'run' },
          actionKind: 'check', timeoutMs: 1000, payload: { locator: 'text=6 transactions', expect: { kind: 'text', match: 'contains', value: stand.check.expected } } } } } : {}) }) });
  };
  add(`${runId}-root`, null, '$root', 'root', stand.state === 'succeeded' ? 'completed' : stand.state === 'running' ? 'running' : 'failed');
  let over = false;
  const walk = (blocks: readonly WorkflowBlock[], parent: string) => blocks.forEach(block => {
    if (over) return;
    const id = `${runId}-${block.id}`;
    const stopsHere = stand.at !== undefined && (block.id === stand.at || block.name === stand.at || block.kind === 'group' && block.body.some(item => item.id === stand.at));
    add(id, parent, block.id, block.kind, !stopsHere ? 'completed' : stand.state !== 'running' ? 'failed' : stand.waits && block.kind !== 'group' ? 'waiting_for_approval' : 'running', block);
    if (block.kind === 'group') walk(block.body, id);
    over ||= stopsHere;
  });
  walk(definition.blocks, `${runId}-root`);
  return rows;
}
/** The Home and the Machine as the sheet's Actions see them. */
function home(actionId: string, input: Record<string, unknown>, report = REPORT): unknown {
  const runId = String(input.runId);
  switch (actionId) {
    case 'workflow.definition.capture': return captureAnswer(input, report);
    case 'workflow.definition.update': return savedAnswer(input);
    case 'workflow.definition.create': return { ok: true, result: { ...input, revision: { headerVersion: 1, bodyVersion: 1 }, access: 'owner' } };
    case 'workflow.run.start': {
      const { definition } = input.source as { definition: WorkflowDefinitionV1 };
      const { title } = input.metadata as { title: string };
      runs.set(runId, { definition, title, stand: stands[title] ?? { state: 'succeeded' }, revision: 1 });
      return { ok: true, result: { run: summary(runId), admission: 'created' } };
    }
    case 'workflow.run.invocations.list': {
      const ids = input.invocationId ? [input.invocationId] : input.invocationIds as unknown[] | undefined;
      const rows = invocationsOf(runId).filter(({ index }) => !ids || ids.includes(index.id));
      const parentRevision = runs.get(runId)!.revision;
      return { ok: true, result: { invocations: rows.map(({ index }) => index), parentRevision,
        ...(input.includeContent ? { invocationDetails: rows.map(row => ({ ...row, parentRevision })) } : {}) } };
    }
    case 'workflow.run.cancel': arrive(runId, { state: 'cancelled' }); return { ok: true, result: { run: summary(runId) } };
    default: throw new Error(`Unexpected Action ${actionId}`);
  }
}
/** The Home tells the App that a Run moved on. */
function arrive(runId: string, stand: Stand) {
  const run = runs.get(runId)!;
  runs.set(runId, { ...run, stand, revision: run.revision + 1 });
  getStorage().getState().upsertWorkflowRuns([workflowRunRowFromSummary(summary(runId))], scope);
  publishHomeAccountChange('home', [`workflow-run:${runId}`]);
}
const starts = () => actions.calls.filter(call => call.actionId === 'workflow.run.start').map(call => call.input);
const writes = () => actions.calls.filter(call => call.actionId === 'workflow.definition.update').map(call => call.input);

beforeEach(() => {
  actions.calls = []; actions.pushed = []; actions.allocated = 0; actions.device = 'desktop';
  actions.answer = home;
  runs.clear(); stands = {};
  // The Home's Project rows come from the fixture below.
  vi.spyOn(sync, 'acquireAccountInventories').mockReturnValue(() => {});
  getStorage().setState({ profileScope: scope });
  publishAppliedActiveServerSnapshot({ ...getActiveServerSnapshot(), serverId: 'home' }, true);
  applyProjectAccountRowsFixture(getStorage(), { workspaceRefs: [PROJECT] });
  lifetime = captureActiveServerAccountScopeLifetime()!;
});
afterEach(standardCleanup);

async function open(testers: readonly TryItTester[] = [TESTER], checkout: typeof CHECKOUT | null = CHECKOUT, onlyKey?: string, attempt?: number) {
  const onClose = vi.fn();
  const screen = await renderScreen(<ReviewTestSheet reviewId="review" roundOrdinal={1} testers={testers} checkout={checkout} lifetime={lifetime}
    onlyKey={onlyKey} attempt={attempt} onClose={onClose} />);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:loading')).toBeNull());
  return { screen, onClose };
}
type Screen = Awaited<ReturnType<typeof open>>['screen'];
/** Tries the steps, and waits until every one of the tests has been tried. */
async function tryThem(screen: Screen) {
  await screen.pressByTestIdAsync('review-test:try');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:stop')).toBeNull());
}
/** A value is still to be given: the start form asks for it in the modal host, and the person closes it unanswered. */
async function saveUntried(screen: Screen) {
  const before = starts().length;
  const form = vi.spyOn(Modal, 'show').mockReturnValue('start-form');
  await screen.pressByTestIdAsync('review-test:try');
  await vi.waitFor(() => expect(form).toHaveBeenCalled());
  expect(starts()).toHaveLength(before);
  await act(async () => { (form.mock.calls[0]![0] as { onRequestClose: () => void }).onRequestClose(); });
  form.mockRestore();
  await screen.pressByTestIdAsync('review-test:save-anyway');
}
const typeInto = (screen: Screen, testID: string, value: string) => act(async () => { screen.findHostByTestId(testID)!.props.onChangeText(value); });

it('writes the two chosen of three tests into the repository, and the button opens exactly what was written', async () => {
  const { screen } = await open();
  await screen.pressByTestIdAsync('review-test:select:sign-in');
  await tryThem(screen);
  await screen.pressByTestIdAsync('review-test:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:saved')).not.toBeNull());

  expect(writes().map(input => [input.workflow, input.expectedHash, input.title])).toEqual([
    ['repo:.happier/workflows/saving-a-filter.yaml', null, 'Saving a filter'],
    ['repo:.happier/workflows/renaming-keeps-the-filters-results.yaml', null, 'Renaming keeps the filter’s results'],
  ]);
  await screen.pressByTestIdAsync('review-test:open:rename');
  const route = actions.pushed.at(-1) as { params: { repositoryEditorSeedId: string } };
  expect(readRepositoryWorkflowEditorSeed(route.params.repositoryEditorSeedId, scope)).toMatchObject({
    workflow: writes()[1]!.workflow, project: { ...CHECKOUT, workspaceRefId: 'ledger-project' } });
  await screen.unmount();
});

it('keeps the draft when the file name is taken, and saves it under another name', async () => {
  let taken = true;
  actions.answer = (actionId, input) => actionId !== 'workflow.definition.update' ? home(actionId, input)
    : taken ? { ok: false, error: 'exists', errorCode: 'currentness_conflict', details: { errorCode: 'expected_file_absent' } } : savedAnswer(input);
  const { screen } = await open([TESTER], CHECKOUT, 'rename');
  await typeInto(screen, 'review-test:name', 'My renaming test');
  await tryThem(screen);
  await screen.pressByTestIdAsync('review-test:save');
  await vi.waitFor(() => expect(screen.getTextContent()).toContain('A file with this name already exists'));
  expect(screen.findHostByTestId('review-test:name')!.props.value).toBe('My renaming test');

  taken = false;
  await typeInto(screen, 'review-test:file:rename', 'renaming-again.yaml');
  expect(screen.getTextContent()).not.toContain('A file with this name already exists');
  await screen.pressByTestIdAsync('review-test:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:saved')).not.toBeNull());
  expect(writes().at(-1)).toMatchObject({ workflow: 'repo:.happier/workflows/renaming-again.yaml', title: 'My renaming test' });
  await screen.unmount();
});

it('does not save while a step is undecided, says so, and then saves what the person decided', async () => {
  const { screen } = await open([TESTER], CHECKOUT, 'sign-in');
  expect(screen.getTextContent()).toContain('1 step needs your decision');
  expect(screen.findHostByTestId('review-test:save')).toBeNull();
  await screen.pressByTestIdAsync('review-test:try');
  expect(starts()).toEqual([]);

  await screen.pressByTestIdAsync('review-test:decide:sign-in-1:secret');
  await saveUntried(screen);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:saved')).not.toBeNull());
  const definition = writes()[0]!.definition;
  expect(validateWorkflowDefinition(definition).issues.filter(issue => issue.severity === 'error')).toEqual([]);
  expect(definition).toMatchObject({ inputs: expect.arrayContaining([expect.objectContaining({ name: 'saved_secret', required: true })]) });
  await screen.unmount();
});

it('takes back what the sheet says about AI when an undecided test is chosen again', async () => {
  let chrome: CustomModalChromeConfig | null = null;
  const screen = await renderScreen(<ReviewTestSheet reviewId="review" roundOrdinal={1} testers={[TESTER]} checkout={CHECKOUT} lifetime={lifetime}
    onClose={vi.fn()} setChrome={next => { chrome = mergeChromeConfig(chrome, next!); }} />);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:loading')).toBeNull());
  await screen.pressByTestIdAsync('review-test:select:sign-in');
  expect(chrome).toMatchObject({ subtitle: t('reviewTests.subtitle', { agents: 0 }) });
  await screen.pressByTestIdAsync('review-test:select:sign-in');
  expect(chrome).toMatchObject({ subtitle: null });
  await screen.unmount();
});

it('calls nothing a check that no recorded check measures', async () => {
  const report: ReviewTryItReportV1 = { ...REPORT, steps: [step('save', 'save-1', 'Press Save filter', [act_('tap', { locator: 'text=Save filter' })],
    { expected: 'The filter is listed', verification: 'self_reported' })] };
  actions.answer = (actionId, input) => home(actionId, input, report);
  let chrome: CustomModalChromeConfig | null = null;
  const screen = await renderScreen(<ReviewTestSheet reviewId="review" roundOrdinal={1} testers={[{ ...TESTER, report }]} checkout={CHECKOUT} lifetime={lifetime}
    onlyKey="save" onClose={vi.fn()} setChrome={next => { chrome = mergeChromeConfig(chrome, next!); }} />);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:loading')).toBeNull());
  expect(screen.getTextContent()).not.toContain('The filter is listed');
  expect(chrome).toMatchObject({ subtitle: expect.stringContaining(t('reviewTests.noChecks')) });
  await screen.unmount();
});

it('leaves a step open for the person when it can’t be replayed for a reason this App doesn’t know', () => {
  const captured = captureWorkflowReviewV1({ kind: 'review', reviewId: 'review', roundOrdinal: 1, reviewerId: 'qa', scenarios: [{ scenarioId: 'sign-in', targetId: 'desktop', attempt: 1 }] }, REPORT).drafts[0]!;
  const unknown = { ...captured, unresolved: captured.unresolved.map(item => ({ ...item, reason: 'a_later_reason' })) } as unknown as typeof captured;
  expect(readReviewTestSteps(unknown, REPORT.steps.filter(item => item.scenarioId === 'sign-in')).map(item => item.open)).toEqual(['agent', null]);
});

it('replays ordinary typed text, and asks for text the tester’s host kept back', async () => {
  const typed = (extra: Partial<ReviewTryItStepResultV1['actions'][number]>) => ({ requestId: 'typed', actionId: 'browser.automation.type', status: 'succeeded' as const, ...extra });
  const report = (action: ReturnType<typeof typed>): ReviewTryItReportV1 => ({ ...REPORT, steps: [REPORT.steps[0]!, step('save', 'save-2', 'Type the name', [action])] });
  const openTyped = async (action: ReturnType<typeof typed>) => {
    const current = report(action);
    actions.answer = (actionId, input) => home(actionId, input, current);
    return (await open([{ ...TESTER, report: current }], CHECKOUT, 'save')).screen;
  };
  const plain = await openTyped(typed({ input: recorded('type', { locator: 'label=Name', text: 'Big dining' }) }));
  expect(plain.findHostByTestId('review-test:status')).toBeNull();
  await tryThem(plain);
  await plain.pressByTestIdAsync('review-test:save');
  await vi.waitFor(() => expect(plain.findHostByTestId('review-test:saved')).not.toBeNull());
  expect(JSON.stringify(writes()[0]!.definition)).toContain('Big dining');
  await plain.unmount();

  const keptBack = await openTyped(typed({}));
  expect(keptBack.getTextContent()).toContain('1 step needs your decision');
  await keptBack.pressByTestIdAsync('review-test:decide:save-2:secret');
  await saveUntried(keptBack);
  await vi.waitFor(() => expect(keptBack.findHostByTestId('review-test:saved')).not.toBeNull());
  const definition = writes().at(-1)!.definition;
  expect(validateWorkflowDefinition(definition).issues.filter(issue => issue.severity === 'error')).toEqual([]);
  expect(definition).toMatchObject({ inputs: expect.arrayContaining([expect.objectContaining({ name: 'saved_secret', required: true })]) });
  await keptBack.unmount();
});

it('keeps the attempt on screen, not the latest one', async () => {
  const again = (attempt: number, title: string) => step('save', 'save-1', title, [act_('tap', { locator: `text=${title}` })], { attempt });
  const report: ReviewTryItReportV1 = { ...REPORT, steps: [again(1, 'First way'), again(2, 'Second way')] };
  actions.answer = (actionId, input) => home(actionId, input, report);
  const { screen } = await open([{ ...TESTER, report }], CHECKOUT, 'save', 1);
  expect(screen.getTextContent()).toContain('First way');
  expect(screen.getTextContent()).not.toContain('Second way');
  expect(actions.calls[0]!.input).toMatchObject({ scenarios: [{ scenarioId: 'save', attempt: 1 }] });
  await screen.unmount();
});

it('keeps tests on the Home when the Review has no checkout', async () => {
  const { screen } = await open([TESTER], null, 'save');
  await saveUntried(screen);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:saved')).not.toBeNull());
  const created = actions.calls.find(call => call.actionId === 'workflow.definition.create')!;
  await screen.pressByTestIdAsync('review-test:open:save');
  expect(actions.pushed.at(-1)).toMatchObject({ params: { id: created.input.definitionId } });
  await screen.unmount();
});

it('saves a test of the Home under the identity its owner gives, and under the same one when Save is pressed again', async () => {
  let refuse = true;
  actions.answer = (actionId, input) => {
    if (actionId !== 'workflow.definition.create' || !refuse) return home(actionId, input);
    refuse = false;
    return { ok: false, error: 'offline', errorCode: 'machine_unreachable' };
  };
  const { screen } = await open([TESTER], null, 'save');
  await saveUntried(screen);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:problem')).not.toBeNull());
  await screen.pressByTestIdAsync('review-test:save-anyway');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:saved')).not.toBeNull());
  expect(actions.calls.filter(call => call.actionId === 'workflow.definition.create').map(call => call.input.definitionId)).toEqual(Array(2).fill('00000000-0000-4000-8000-000000000001'));
  await screen.unmount();
});

it('shows the owner’s refusal and keeps the draft when the computer can’t be reached', async () => {
  actions.answer = (actionId, input) => actionId !== 'workflow.definition.update' ? home(actionId, input)
    : { ok: false, error: 'offline', errorCode: 'machine_unreachable' };
  const { screen } = await open([TESTER], CHECKOUT, 'save');
  await tryThem(screen);
  await screen.pressByTestIdAsync('review-test:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:problem')).not.toBeNull());
  expect(screen.findHostByTestId('review-test:name')!.props.value).toBe('Saving a filter');
  expect(screen.findHostByTestId('review-test:saved')).toBeNull();
  await screen.unmount();
});

it.each([
  ['review_not_found', undefined, 'artifacts.notFoundReason', true],
  ['review_not_found', { error: 'review_not_found', signInTeamId: 'team' }, 'session.access.authenticationRequired', true],
  ['permission_denied', undefined, 'errors.permissionDenied', false],
] as const)('gives the Review owner’s own reason when it refuses the read: %s %o', async (errorCode, details, reason, retry) => {
  actions.answer = () => ({ ok: false, error: errorCode, errorCode, ...(details ? { details } : {}) });
  const { screen } = await open();
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:read-problem')).not.toBeNull());
  expect(screen.getTextContent()).toContain(t(reason));
  expect(screen.getTextContent().includes(t('common.retry'))).toBe(retry);
  await screen.unmount();
});

it('says why when nothing of the run can be kept', async () => {
  const report: ReviewTryItReportV1 = { ...REPORT, targets: [{ targetId: 'desktop', kind: 'simulator' }] };
  actions.answer = (actionId, input) => home(actionId, input, report);
  const { screen } = await open([{ ...TESTER, report }]);
  expect(screen.findHostByTestId('review-test:nothing')).not.toBeNull();
  expect(screen.findHostByTestId('review-test:save')).toBeNull();
  await screen.unmount();
});

it('tries the unsaved steps as one Run each and one after another, and only then writes files', async () => {
  const { screen } = await open();
  await screen.pressByTestIdAsync('review-test:select:sign-in');
  stands['Saving a filter'] = { state: 'running', at: 'Press Save filter' };
  expect(screen.findHostByTestId('review-test:save')).toBeNull();
  await screen.pressByTestIdAsync('review-test:try');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:tried:save')).not.toBeNull());
  expect(screen.getTextContent()).toContain(t('reviewTests.trying', { step: 2, total: 2 }));
  // The second test waits, so that neither changes the app under the other one.
  expect(starts()).toHaveLength(1);
  expect(starts()[0]).toMatchObject({ source: { kind: 'inline' } });
  expect(actions.calls.find(call => call.actionId === 'workflow.run.start')!.project).toMatchObject(CHECKOUT);
  expect(writes()).toEqual([]);

  await act(async () => { arrive(String(starts()[0]!.runId), { state: 'succeeded' }); });
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:save')).not.toBeNull());
  expect(starts()).toHaveLength(2);
  expect(screen.getTextContent()).toContain(t('reviewTests.workedMany', { worked: 2, total: 2 }));
  await screen.pressByTestIdAsync('review-test:save');
  await vi.waitFor(() => expect(writes()).toHaveLength(2));
  expect(starts()).toHaveLength(2);
  await screen.unmount();
});

const FAILED: ReviewTryItReportV1 = { ...REPORT, steps: REPORT.steps.map(item => item.stepId === 'rename-2' ? { ...item, verdict: 'failed' as const, verification: 'checked' as const } : item) };
const MISMATCH: Stand = { state: 'failed', at: 'See the results', code: 'browser_check_not_met', check: { expected: '6 transactions', observed: '1,284 transactions' } };

it('keeps a test that fails where the tester saw it fail, with its check unchanged', async () => {
  actions.answer = (actionId, input) => home(actionId, input, FAILED);
  stands['Renaming keeps the filter’s results'] = MISMATCH;
  const { screen } = await open([{ ...TESTER, report: FAILED }], CHECKOUT, 'rename');
  await tryThem(screen);
  expect(screen.getTextContent()).toContain(t('reviewTests.failsLikeReview', { step: 2 }));
  expect(screen.findHostByTestId('review-test:seen')).not.toBeNull();
  expect(screen.getTextContent()).toContain('1,284 transactions');
  await screen.pressByTestIdAsync('review-test:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:saved')).not.toBeNull());
  expect(writes()[0]!.definition).toEqual((starts()[0]!.source as { definition: unknown }).definition);
  await screen.unmount();
});

it('leads with another try when the test stops where the tester got past, and still lets it be saved', async () => {
  stands['Renaming keeps the filter’s results'] = MISMATCH;
  const { screen } = await open([TESTER], CHECKOUT, 'rename');
  await tryThem(screen);
  expect(screen.getTextContent()).toContain(t('reviewTests.stopsAt', { step: 2 }));
  expect(screen.findHostByTestId('review-test:save')).toBeNull();
  expect(screen.findHostByTestId('review-test:save-anyway')).not.toBeNull();

  stands = {};
  await tryThem(screen);
  expect(starts()).toHaveLength(2);
  expect(screen.getTextContent()).toContain('1.5');
  expect(screen.findHostByTestId('review-test:save')).not.toBeNull();
  await screen.unmount();
});

it('says that the app’s page couldn’t be opened, and nothing about the app’s behaviour', async () => {
  stands['Saving a filter'] = { state: 'failed', at: 'open_page', code: 'workflow_not_set_up' };
  const { screen } = await open([TESTER], CHECKOUT, 'save');
  await tryThem(screen);
  expect(screen.findHostByTestId('review-test:not-tried:save')).not.toBeNull();
  expect(screen.getTextContent()).toContain(t('reviewTests.checkApp', { address: 'localhost:5173' }));
  expect(screen.getTextContent()).not.toContain(t('reviewTests.stopsAt', { step: 1 }));
  await screen.unmount();
});

it('blames neither the app nor its address when what the Run did can’t be read', async () => {
  stands['Saving a filter'] = { state: 'failed', at: 'Press Save filter', code: 'workflow_failed' };
  actions.answer = (actionId, input) => actionId === 'workflow.run.invocations.list' ? { ok: false, error: 'offline', errorCode: 'machine_unreachable' } : home(actionId, input);
  const { screen } = await open([TESTER], CHECKOUT, 'save');
  await tryThem(screen);
  expect(screen.findHostByTestId('review-test:not-tried:save')).not.toBeNull();
  expect(screen.getTextContent()).not.toContain(t('reviewTests.checkApp', { address: 'localhost:5173' }));
  await screen.unmount();
});

it('shows why the steps couldn’t be started, and tries again', async () => {
  let away = true;
  actions.answer = (actionId, input) => actionId === 'workflow.run.start' && away ? { ok: false, error: 'offline', errorCode: 'machine_unreachable' } : home(actionId, input);
  const { screen } = await open([TESTER], CHECKOUT, 'save');
  await tryThem(screen);
  expect(screen.findHostByTestId('review-test:try-problem')).not.toBeNull();
  expect(screen.findHostByTestId('review-test:save')).toBeNull();
  away = false;
  await tryThem(screen);
  expect(screen.findHostByTestId('review-test:try-problem')).toBeNull();
  expect(screen.findHostByTestId('review-test:save')).not.toBeNull();
  await screen.unmount();
});

it('asks for a new try when what the test does was changed after it', async () => {
  const { screen } = await open([TESTER], CHECKOUT, 'save');
  await tryThem(screen);
  await screen.pressByTestIdAsync('review-test:change-address');
  await typeInto(screen, 'review-test:address', 'http://localhost:4000');
  expect(screen.findHostByTestId('review-test:save')).toBeNull();
  expect(screen.findHostByTestId('review-test:tried')).toBeNull();
  await tryThem(screen);
  expect(screen.findHostByTestId('review-test:save')).not.toBeNull();
  expect(JSON.stringify(starts()[1]!.source)).toContain('http://localhost:4000');
  await screen.unmount();
});

it('says at the step what the person is waited for', async () => {
  stands['Saving a filter'] = { state: 'running', at: 'Press Save filter', waits: true };
  const { screen } = await open([TESTER], CHECKOUT, 'save');
  await screen.pressByTestIdAsync('review-test:try');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:open-run')).not.toBeNull());
  // Beside "Steps", and at the step itself.
  expect(screen.getTextContent().split(t('workflows.invocationState.waiting_for_approval'))).toHaveLength(3);
  await screen.pressByTestIdAsync('review-test:open-run');
  expect(JSON.stringify(actions.pushed.at(-1))).toContain(String(starts()[0]!.runId));
  await screen.unmount();
});

it.each(['desktop', 'phone'] as const)('stops the Run it started on a %s', async device => {
  actions.device = device;
  stands['Saving a filter'] = { state: 'running', at: 'Press Save filter' };
  const { screen } = await open([TESTER], CHECKOUT, 'save');
  await screen.pressByTestIdAsync('review-test:try');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:tried')).not.toBeNull());
  await screen.pressByTestIdAsync('review-test:stop');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:stop')).toBeNull());
  expect(actions.calls.find(call => call.actionId === 'workflow.run.cancel')!.input).toMatchObject({ runId: starts()[0]!.runId });
  expect(screen.findHostByTestId('review-test:try')).not.toBeNull();
  await screen.unmount();
});

it('says that the test fails until it’s fixed only when a check covers the step that failed', async () => {
  const promised = async (extra: Partial<ReviewTryItStepResultV1>) => {
    const report: ReviewTryItReportV1 = { ...REPORT, steps: [step('rename', 'rename-0', 'See the filter', [act_('check', { locator: 'nav', expect: { kind: 'visible' } })], { verification: 'checked' }),
      step('rename', 'rename-1', 'Press Rename', [act_('tap', { locator: 'text=Rename' })], { verdict: 'failed', verification: 'self_reported', expected: 'It keeps its results', ...extra })] };
    actions.answer = (actionId, input) => home(actionId, input, report);
    let chrome: CustomModalChromeConfig | null = null;
    const screen = await renderScreen(<ReviewTestSheet reviewId="review" roundOrdinal={1} testers={[{ ...TESTER, report }]} checkout={CHECKOUT} lifetime={lifetime}
      onlyKey="rename" onClose={vi.fn()} setChrome={next => { chrome = mergeChromeConfig(chrome, next!); }} />);
    await vi.waitFor(() => expect(screen.findHostByTestId('review-test:loading')).toBeNull());
    await screen.unmount();
    return JSON.stringify((chrome as unknown as { subtitle?: string | null }).subtitle).includes(t('reviewTests.failsNow'));
  };
  expect(await promised({})).toBe(false);
  expect(await promised({ verification: 'checked', actions: [act_('check', { locator: 'main', expect: { kind: 'visible' } })] })).toBe(true);
});
