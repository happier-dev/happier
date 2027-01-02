import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { reviewTryItRoundExpectationIdV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { buildReviewTryItReportFixture } from '@/dev/testkit/fixtures/reviewTryIt';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

/** What a report offers for an expectation that is already saved as a test, read from the lists themselves. */

const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
vi.mock('expo-crypto', async () => ({ randomUUID: (await import('node:crypto')).randomUUID }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock({ settleTimingCallbacks: true, reactiveReactions: true }));
vi.mock('@/components/ui/popover/Popover', async importOriginal =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal<typeof import('@/components/ui/popover/Popover')>));
// The decoder is the platform's; these reports have no recording.
vi.mock('expo-video', () => ({ VideoView: () => null, useVideoPlayer: () => null }));
// The computer and Home answer Actions here; every decision of the App stays real.
const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => ({
  ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
  createFrontDoorActionExecute: () => execute,
}));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { acknowledgeWorkspaceFileWrites } = await import('@/sync/domains/workspaces/files/workspaceFileAcknowledgements');
const { createPagePinnedBarSlot, PagePinnedBarHost, PagePinnedBarSlotContext } = await import('@/components/ui/layout/PagePinnedBarSlot');
const { ReviewTryItReport } = await import('./ReviewTryItReport');
const { useReviewSavedTestDelivery } = await import('../keepTest/ReviewSavedTests');
const { projectTryItExpectations } = await import('./tryItReport');
type Props = Omit<React.ComponentProps<typeof ReviewTryItReport>, 'savedTests'> & {
  savedTests: import('../keepTest/ReviewSavedTests').ReviewSavedTestsSource;
};
function Report({ savedTests, ...props }: Props) {
  const saved = useReviewSavedTestDelivery({ source: savedTests, lifetime: props.lifetime, isActive: props.isActive });
  return <><ReviewTryItReport {...props} savedTests={saved.tests} onDrawn={saved.onDrawn} />{saved.reader}</>;
}
type Screen = Awaited<ReturnType<typeof renderScreen>>;

const CHECKOUT = { machineId: 'machine-1', directory: '/repo' };
const KEEP = 'review-try-it:keep-test';
const OPEN = 'review-try-it:open-test';
const SAVED = 'review-try-it:saved';
const tester = (rowId: string, name: string, options: Parameters<typeof buildReviewTryItReportFixture>[0] = {}): Props['testers'][number] =>
  ({ rowId, name, agentId: null, model: null, finishedAt: 1, report: buildReviewTryItReportFixture({ recording: 'unavailable', ...options }) });
const PASSED = [tester('qa', 'QA', { story: 'passed' })];
const FINDING: Props['findings'] = [{ rowId: 'finding', title: 'Renaming shows everything', decision: 'undecided', decidable: true,
  steps: [{ reviewId: 'review', roundOrdinal: 1, reviewerId: 'qa', scenarioId: 'rename', stepId: 'rename-4', targetId: 'desktop', occurrence: 1, attempt: 1 }] }];
const idOf = (scenarioId: string, round = 1) => reviewTryItRoundExpectationIdV1(round, projectTryItExpectations(PASSED).find(item => item.scenarioId === scenarioId)!);

/** What the two lists answer now. */
let files: Readonly<{ scenarioId: string; round?: number; reviewId?: string }>[] = [];
let homeTests: typeof files = [];
let refused = false;
const repositoryRow = ({ scenarioId, round, reviewId = 'review' }: (typeof files)[number]) => ({ status: 'available', workflow: `repo:.happier/workflows/${scenarioId}.yaml`,
  path: `.happier/workflows/${scenarioId}.yaml`, digest: 'a'.repeat(64), consent: 'trusted', title: `${scenarioId} test`, purpose: 'test', savedFrom: { reviewId, expectationId: idOf(scenarioId, round) } });
const homeRow = ({ scenarioId, round, reviewId = 'review' }: (typeof files)[number]) => ({ contentStatus: 'available', kind: 'workflow-definition.v1', definitionId: '00000000-0000-4000-8000-000000000001',
  revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: `${scenarioId} at home` }, purpose: 'test', stepCount: 1, triggers: [], nextRunAt: null, savedFrom: { reviewId, expectationId: idOf(scenarioId, round) } });
const lists = (repositoryOnly: boolean) => execute.mock.calls.filter(([id, input]) => id === 'workflow.definition.list' && Boolean(input?.repositoryOnly) === repositoryOnly);

let previousApplied = getAppliedActiveServerSnapshot();
let previousAvailable = isAppliedActiveServerRuntimeAvailable();
beforeEach(async () => {
  previousApplied = getAppliedActiveServerSnapshot();
  previousAvailable = isAppliedActiveServerRuntimeAvailable();
  await home.reset();
  const serverId = await home.addHome({ name: 'Saved tests', serverUrl: 'https://saved-tests.test', accountId: 'account-a' });
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
  storage.setState({ profileScope: { serverId, accountId: 'account-a' }, settingsScope: { serverId, accountId: 'account-a' }, settingsVersion: 1, isDataReady: true });
  applyProjectAccountRowsFixture(storage, { workspaceRefs: [{ id: 'shop', projectKey: 'shop', serverId, machineId: CHECKOUT.machineId, rootPath: CHECKOUT.directory,
    label: null, createdAtMs: 1, lastOpenedAtMs: null }] });
  files = []; homeTests = []; refused = false;
  execute.mockReset().mockImplementation(async (actionId: string, input: Readonly<{ repositoryOnly?: boolean }>) => {
    if (actionId !== 'workflow.definition.list' || refused) return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
    return { ok: true, result: input.repositoryOnly ? { definitions: [], repoWorkflows: files.map(repositoryRow) } : { definitions: homeTests.map(homeRow) } };
  });
});
afterEach(async () => {
  await standardCleanup();
  await home.reset();
  publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
});

function reportProps(overrides: Partial<Props> = {}): Props {
  return { title: 'Add saved filters', testers: PASSED, findings: [], focus: null, isActive: true, lifetime: captureActiveServerAccountScopeLifetime(), code: null,
    onDecide: vi.fn(), onOpenFinding: vi.fn(), onClose: vi.fn(), onKeepTest: vi.fn(), onKeepAll: vi.fn(), onOpenTest: vi.fn(), savedTests: sourceOf(), ...overrides };
}
const sourceOf = (round = 1, checkout: typeof CHECKOUT | null = CHECKOUT): NonNullable<Props['savedTests']> => ({ reviewId: 'review', roundOrdinal: round, roundStartedAt: 1, checkout });
const has = (screen: Screen, id: string) => screen.findHostByTestId(id) !== null;
const listed = () => waitForHomeGovernance(() => expect([lists(true).length, lists(false).length].every(count => count > 0)).toBe(true));
const inBar = (screen: Screen, id: string) => (screen.findByTestId('bar')?.findAll(node => node.props.testID === id) ?? []).length > 0;
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const open = (screen: Screen, scenarioId: string) => screen.pressByTestIdAsync(`review-try-it:expectation:${scenarioId}`);

it('says an expectation is saved and opens its test, at each of its steps, and still offers the next one', async () => {
  files = [{ scenarioId: 'rename' }];
  const props = reportProps();
  const screen = await renderScreen(<Report {...props} />);
  await open(screen, 'rename');
  await waitForHomeGovernance(() => expect(has(screen, SAVED)).toBe(true));
  expect(screen.getTextContent()).toContain('Saved as a test');
  for (const step of ['rename-1', 'rename-4']) {
    await screen.pressByTestIdAsync(`review-try-it:step:${step}`);
    expect([has(screen, SAVED), has(screen, KEEP)]).toEqual([true, false]);
  }
  await screen.pressByTestIdAsync(OPEN);
  const [route] = vi.mocked(props.onOpenTest!).mock.calls[0]!;
  expect(JSON.stringify(route)).toContain('rename.yaml');
  expect(props.onKeepTest).not.toHaveBeenCalled();
  await open(screen, 'save');
  expect([has(screen, SAVED), has(screen, KEEP)]).toEqual([false, true]);
  // "Save all as tests…" is not about one expectation.
  expect(has(screen, 'review-try-it:keep-all')).toBe(true);
});

it('says so for every tester of the expectation, whichever of them it was saved from', async () => {
  files = [{ scenarioId: 'save' }];
  const screen = await renderScreen(<Report {...reportProps({ testers: [...PASSED, tester('codex', 'Codex', { story: 'passed', recordingId: 'recording-2' })] })} />);
  await open(screen, 'save');
  await waitForHomeGovernance(() => expect(has(screen, SAVED)).toBe(true));
  await screen.pressByTestIdAsync('review-try-it:tester:codex');
  expect([has(screen, SAVED), has(screen, KEEP)]).toEqual([true, false]);
});

it('opens a test kept in Happier, also where the round has no folder', async () => {
  homeTests = [{ scenarioId: 'save' }];
  const props = reportProps({ savedTests: sourceOf(1, null) });
  const screen = await renderScreen(<Report {...props} />);
  await open(screen, 'save');
  await waitForHomeGovernance(() => expect(has(screen, OPEN)).toBe(true));
  await screen.pressByTestIdAsync(OPEN);
  expect(JSON.stringify(vi.mocked(props.onOpenTest!).mock.calls[0]![0])).toContain('00000000-0000-4000-8000-000000000001');
  expect(lists(true)).toHaveLength(0);
});

it.each([['another round', { scenarioId: 'save', round: 2 }], ['another Review', { scenarioId: 'save', reviewId: 'other' }]] as const)('keeps the offer where the test is from %s', async (_where, row) => {
  files = [row, { scenarioId: 'rename' }];
  const screen = await renderScreen(<Report {...reportProps()} />);
  // The rename test proves that the same answer was used.
  await open(screen, 'rename');
  await waitForHomeGovernance(() => expect(has(screen, SAVED)).toBe(true));
  await open(screen, 'save');
  expect([has(screen, SAVED), has(screen, KEEP)]).toEqual([false, true]);
});

it('keeps the offer when neither list can be read', async () => {
  refused = true;
  files = [{ scenarioId: 'save' }];
  const screen = await renderScreen(<Report {...reportProps()} />);
  await open(screen, 'save');
  expect(has(screen, KEEP)).toBe(true);
  await listed();
  await settle();
  expect([has(screen, SAVED), has(screen, KEEP)]).toEqual([false, true]);
});

it('changes on the open page once the test is saved, and asks each list once however many steps are opened', async () => {
  const props = reportProps();
  const screen = await renderScreen(<Report {...props} />);
  await open(screen, 'save');
  await listed();
  await settle();
  for (const scenario of ['rename', 'delete', 'save']) await open(screen, scenario);
  expect([lists(true).length, lists(false).length]).toEqual([1, 1]);
  expect(has(screen, KEEP)).toBe(true);
  files = [{ scenarioId: 'save' }];
  await act(async () => acknowledgeWorkspaceFileWrites({ ...props.lifetime!.scope, machineId: CHECKOUT.machineId, rootPath: CHECKOUT.directory },
    [{ path: '.happier/workflows/save.yaml', hash: 'a'.repeat(64) }]));
  await waitForHomeGovernance(() => expect(has(screen, SAVED)).toBe(true));
});

it('keeps its answer behind the opened test and offers saving again once that test was deleted', async () => {
  files = [{ scenarioId: 'save' }];
  const props = reportProps();
  const screen = await renderScreen(<Report {...props} />);
  await open(screen, 'save');
  await waitForHomeGovernance(() => expect(has(screen, SAVED)).toBe(true));
  await screen.update(<Report {...props} isActive={false} />);
  expect(has(screen, SAVED)).toBe(true);
  files = [];
  await screen.update(<Report {...props} />);
  await waitForHomeGovernance(() => expect([has(screen, SAVED), has(screen, KEEP)]).toEqual([false, true]));
});

it('asks for nothing while the page is in the background', async () => {
  const props = reportProps({ isActive: false });
  const screen = await renderScreen(<Report {...props} />);
  await settle();
  expect(lists(true).length + lists(false).length).toBe(0);
  await screen.update(<Report {...props} isActive />);
  await listed();
});

it('opens the saved test beside a decision, in the quiet link’s place', async () => {
  files = [{ scenarioId: 'rename' }];
  const props = reportProps({ testers: [tester('qa', 'QA')], findings: FINDING, focus: FINDING[0]!.steps[0]! });
  const screen = await renderScreen(<Report {...props} />);
  await waitForHomeGovernance(() => expect(has(screen, OPEN)).toBe(true));
  expect([has(screen, KEEP), has(screen, 'review-try-it:open-finding'), has(screen, 'review-try-it:decision:accept')]).toEqual([false, true, true]);
  await screen.pressByTestIdAsync(OPEN);
  expect(props.onOpenTest).toHaveBeenCalledOnce();
});

it('offers a phone the saved test where it offered saving: behind the decision’s menu, and in the bar where a step worked', async () => {
  files = [{ scenarioId: 'rename' }, { scenarioId: 'save' }];
  const slot = createPagePinnedBarSlot();
  const props = reportProps({ testers: [tester('qa', 'QA')], findings: FINDING, focus: FINDING[0]!.steps[0]! });
  const screen = await renderScreen(<PagePinnedBarSlotContext.Provider value={slot}>
    <Report {...props} />
    <PagePinnedBarHost slot={slot} testID="bar" />
  </PagePinnedBarSlotContext.Provider>);
  await open(screen, 'save');
  await waitForHomeGovernance(() => expect(has(screen, OPEN)).toBe(true));
  expect([has(screen, KEEP), has(screen, SAVED), inBar(screen, OPEN)]).toEqual([false, false, true]);
  await open(screen, 'rename');
  expect(has(screen, OPEN)).toBe(false);
  await screen.pressByTestIdAsync('review-try-it:more');
  expect([has(screen, OPEN), has(screen, KEEP)]).toEqual([true, false]);
  await screen.pressByTestIdAsync(OPEN);
  await vi.waitFor(() => expect(props.onOpenTest).toHaveBeenCalledOnce());
});

it('keeps a phone’s button in its place when the test is saved, with trying again behind the menu beside it', async () => {
  const slot = createPagePinnedBarSlot();
  const phone = await import('@/utils/platform/responsive');
  const device = vi.spyOn(phone, 'useDeviceType').mockReturnValue('phone');
  try {
    const props = reportProps({ testers: [tester('qa', 'QA')], again: { round: 2, code: null, starting: false, start: vi.fn() } });
    const screen = await renderScreen(<PagePinnedBarSlotContext.Provider value={slot}>
      <Report {...props} />
      <PagePinnedBarHost slot={slot} testID="bar" />
    </PagePinnedBarSlotContext.Provider>);
    // Something that failed leads with trying it again, and is kept from the menu.
    await open(screen, 'rename');
    expect([inBar(screen, 'review-try-it:again'), has(screen, KEEP)]).toEqual([true, false]);
    await open(screen, 'save');
    await listed();
    await settle();
    expect([inBar(screen, KEEP), has(screen, 'review-try-it:again')]).toEqual([true, false]);
    files = [{ scenarioId: 'save' }];
    await act(async () => acknowledgeWorkspaceFileWrites({ ...props.lifetime!.scope, machineId: CHECKOUT.machineId, rootPath: CHECKOUT.directory },
      [{ path: '.happier/workflows/save.yaml', hash: 'a'.repeat(64) }]));
    await waitForHomeGovernance(() => expect([inBar(screen, OPEN), has(screen, KEEP)]).toEqual([true, false]));
    await screen.pressByTestIdAsync('review-try-it:more');
    expect(has(screen, 'review-try-it:again')).toBe(true);
    await screen.pressByTestIdAsync(OPEN);
    expect(props.onOpenTest).toHaveBeenCalledOnce();
  } finally { device.mockRestore(); }
});
