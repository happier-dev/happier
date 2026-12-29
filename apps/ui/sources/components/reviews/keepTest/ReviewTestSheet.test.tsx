// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReviewTryItReportV1, ReviewTryItStepResultV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { captureWorkflowReviewV1 } from '@happier-dev/protocol/workflows/workflowReviewCaptureV1';
import { validateWorkflowDefinition } from '@happier-dev/protocol/workflows/workflowValidationV1';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { mergeChromeConfig } from '@/modal/components/customModalChrome';
import type { CustomModalChromeConfig } from '@/modal/types';
import type { TryItTester } from '../tryIt/reviewTryItReport';

const actions = vi.hoisted(() => ({ calls: [] as { actionId: string; input: Record<string, unknown> }[],
  answer: (_actionId: string, _input: Record<string, unknown>): unknown => undefined, pushed: [] as unknown[] }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
// The Action client: everything behind it runs on the Home or the Machine.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => ({
  ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
  createFrontDoorActionExecute: () => async (actionId: string, input: Record<string, unknown>) => {
    actions.calls.push({ actionId, input });
    return actions.answer(actionId, input);
  },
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
const { getStorage } = await import('@/sync/domains/state/storageStore');

const { sync } = await import('@/sync/syncEngine');
const { t } = await import('@/text');

const scope = { serverId: 'home', accountId: 'alice' };
let lifetime: ServerAccountScopeLifetime;
const CHECKOUT = { machineId: 'laptop', directory: '/work/ledger' };
const PROJECT = { id: 'ledger-project', serverId: 'home', machineId: 'laptop', rootPath: '/work/ledger', createdAtMs: 1 };

const recorded = (kind: string, payload: Record<string, unknown>) => ({ v: 1, automationRequestId: `old-${kind}`, browserSessionId: 'tester-session', viewId: 'tester-view',
  navigationGeneration: 3, requestedBy: 'agent', requesterRef: { kind: 'session', id: 'tester-session' }, actionKind: kind, timeoutMs: 1000, payload });
const act_ = (kind: string, payload: Record<string, unknown>) => ({ requestId: `r-${kind}-${JSON.stringify(payload)}`, actionId: `browser.automation.${kind}`,
  input: recorded(kind, payload), status: 'succeeded' as const }) as ReviewTryItStepResultV1['actions'][number];
const step = (scenarioId: string, stepId: string, title: string, stepActions: ReviewTryItStepResultV1['actions'], extra: Partial<ReviewTryItStepResultV1> = {}): ReviewTryItStepResultV1 =>
  ({ scenarioId, stepId, targetId: 'desktop', occurrence: 1, attempt: 1, title, verdict: 'passed', actions: stepActions, moments: [], ...extra });

const REPORT: ReviewTryItReportV1 = { v: 1, targets: [{ targetId: 'desktop', kind: 'browser' }], recordings: [], notCovered: [],
  scenarios: [{ scenarioId: 'save', title: 'Saving a filter' }, { scenarioId: 'rename', title: 'Renaming keeps the filter’s results' }, { scenarioId: 'sign-in', title: 'Signing in' }],
  steps: [
    step('save', 'save-1', 'Open Transactions', [act_('navigate', { url: 'http://localhost:5173/transactions' })]),
    step('save', 'save-2', 'Press Save filter', [act_('tap', { locator: 'text=Save filter' })]),
    step('rename', 'rename-1', 'Click Rename', [act_('tap', { locator: 'text=Rename' })]),
    step('rename', 'rename-2', 'See the results', [act_('check', { locator: 'text=6 transactions', expect: { kind: 'visible' } })], { expected: '6 transactions' }),
    step('sign-in', 'sign-in-1', 'Enter the password', [{ requestId: 'secret', actionId: 'browser.automation.secret.fill', status: 'succeeded' }]),
    step('sign-in', 'sign-in-2', 'Press Sign in', [act_('tap', { locator: 'text=Sign in' })]),
  ] };
const TESTER: TryItTester = { rowId: 'qa', name: 'QA', agentId: 'claude', finishedAt: 1, report: REPORT };

const digest = 'a'.repeat(64);
const savedAnswer = (input: Record<string, unknown>) => ({ ok: true, result: { workflow: input.workflow, path: String(input.workflow).slice('repo:'.length), digest, consent: 'trusted' } });
const captureAnswer = (input: Record<string, unknown>) => ({ ok: true, result: captureWorkflowReviewV1(input as Parameters<typeof captureWorkflowReviewV1>[0], REPORT) });
const writes = () => actions.calls.filter(call => call.actionId === 'workflow.definition.update').map(call => call.input);

beforeEach(() => {
  actions.calls = []; actions.pushed = [];
  actions.answer = (actionId, input) => actionId === 'workflow.definition.capture' ? captureAnswer(input) : savedAnswer(input);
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
const typeInto = (screen: Screen, testID: string, value: string) => act(async () => { screen.findHostByTestId(testID)!.props.onChangeText(value); });

it('writes the two chosen of three tests into the repository, and the button opens exactly what was written', async () => {
  const { screen } = await open();
  await screen.pressByTestIdAsync('review-test:select:sign-in');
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
  actions.answer = (actionId, input) => actionId === 'workflow.definition.capture' ? captureAnswer(input)
    : taken ? { ok: false, error: 'exists', errorCode: 'currentness_conflict', details: { errorCode: 'expected_file_absent' } } : savedAnswer(input);
  const { screen } = await open([TESTER], CHECKOUT, 'rename');
  await typeInto(screen, 'review-test:name', 'My renaming test');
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
  expect(screen.findHostByTestId('review-test:save')!.props.disabled ?? screen.findHostByTestId('review-test:save')!.props['aria-disabled']).toBe(true);
  await screen.pressByTestIdAsync('review-test:save');
  expect(writes()).toEqual([]);

  await screen.pressByTestIdAsync('review-test:decide:sign-in-1:secret');
  await screen.pressByTestIdAsync('review-test:save');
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
  actions.answer = (actionId, input) => actionId === 'workflow.definition.capture'
    ? { ok: true, result: captureWorkflowReviewV1(input as Parameters<typeof captureWorkflowReviewV1>[0], report) } : savedAnswer(input);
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
    actions.answer = (actionId, input) => actionId === 'workflow.definition.capture'
      ? { ok: true, result: captureWorkflowReviewV1(input as Parameters<typeof captureWorkflowReviewV1>[0], current) } : savedAnswer(input);
    return (await open([{ ...TESTER, report: current }], CHECKOUT, 'save')).screen;
  };
  const plain = await openTyped(typed({ input: recorded('type', { locator: 'label=Name', text: 'Big dining' }) }));
  expect(plain.findHostByTestId('review-test:status')).toBeNull();
  await plain.pressByTestIdAsync('review-test:save');
  await vi.waitFor(() => expect(plain.findHostByTestId('review-test:saved')).not.toBeNull());
  expect(JSON.stringify(writes()[0]!.definition)).toContain('Big dining');
  await plain.unmount();

  const keptBack = await openTyped(typed({}));
  expect(keptBack.getTextContent()).toContain('1 step needs your decision');
  await keptBack.pressByTestIdAsync('review-test:decide:save-2:secret');
  await keptBack.pressByTestIdAsync('review-test:save');
  await vi.waitFor(() => expect(keptBack.findHostByTestId('review-test:saved')).not.toBeNull());
  const definition = writes().at(-1)!.definition;
  expect(validateWorkflowDefinition(definition).issues.filter(issue => issue.severity === 'error')).toEqual([]);
  expect(definition).toMatchObject({ inputs: expect.arrayContaining([expect.objectContaining({ name: 'saved_secret', required: true })]) });
  await keptBack.unmount();
});

it('keeps the attempt on screen, not the latest one', async () => {
  const again = (attempt: number, title: string) => step('save', 'save-1', title, [act_('tap', { locator: `text=${title}` })], { attempt });
  const report: ReviewTryItReportV1 = { ...REPORT, steps: [again(1, 'First way'), again(2, 'Second way')] };
  actions.answer = (_actionId, input) => ({ ok: true, result: captureWorkflowReviewV1(input as Parameters<typeof captureWorkflowReviewV1>[0], report) });
  const { screen } = await open([{ ...TESTER, report }], CHECKOUT, 'save', 1);
  expect(screen.getTextContent()).toContain('First way');
  expect(screen.getTextContent()).not.toContain('Second way');
  expect(actions.calls[0]!.input).toMatchObject({ scenarios: [{ scenarioId: 'save', attempt: 1 }] });
  await screen.unmount();
});

it('keeps tests on the Home when the Review has no checkout', async () => {
  actions.answer = (actionId, input) => actionId === 'workflow.definition.capture' ? captureAnswer(input)
    : { ok: true, result: { ...input, revision: { headerVersion: 1, bodyVersion: 1 }, access: 'owner' } };
  const { screen } = await open([TESTER], null, 'save');
  await screen.pressByTestIdAsync('review-test:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:saved')).not.toBeNull());
  const created = actions.calls.find(call => call.actionId === 'workflow.definition.create')!;
  await screen.pressByTestIdAsync('review-test:open:save');
  expect(actions.pushed.at(-1)).toMatchObject({ params: { id: created.input.definitionId } });
  await screen.unmount();
});

it('shows the owner’s refusal and keeps the draft when the computer can’t be reached', async () => {
  actions.answer = (actionId, input) => actionId === 'workflow.definition.capture' ? captureAnswer(input)
    : { ok: false, error: 'offline', errorCode: 'machine_unreachable' };
  const { screen } = await open([TESTER], CHECKOUT, 'save');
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
  actions.answer = (_actionId, input) => ({ ok: true, result: captureWorkflowReviewV1(input as Parameters<typeof captureWorkflowReviewV1>[0], report) });
  const { screen } = await open([{ ...TESTER, report }]);
  expect(screen.findHostByTestId('review-test:nothing')).not.toBeNull();
  expect(screen.findHostByTestId('review-test:save')).toBeNull();
  await screen.unmount();
});
