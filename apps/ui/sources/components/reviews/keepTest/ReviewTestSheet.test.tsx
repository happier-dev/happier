// @vitest-environment jsdom
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { JsonObject, JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ReviewTryItReportV1, ReviewTryItStepResultV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { captureWorkflowReviewV1, readReviewReplayOperand, type ReviewCapturedRequest } from '@happier-dev/protocol/workflows/workflowReviewCaptureV1';
import { WorkflowProgressEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { workflowInputTitle, type WorkflowBlock, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { createHash } from 'node:crypto';
import { validateWorkflowDefinition } from '@happier-dev/protocol/workflows/workflowValidationV1';

import type { BulkTransferFileDestination } from '@/sync/domains/transfers/runtime/transferRuntime';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { mergeChromeConfig } from '@/modal/components/customModalChrome';
import type { CustomModalChromeConfig } from '@/modal/types';
import { BrowserAutomationActionRequestV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import type { WorkflowRunComposerModalProps } from '@/components/workflows/run/useWorkflowRunComposerModal';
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

const frames = vi.hoisted(() => ({
  reads: [] as number[], requests: [] as string[], files: [] as string[], refused: new Set<string>(), failed: new Set<number>(),
  beforeRead: async (_timeSeconds: number) => {},
}));
// The local device decodes the still. The Home and Machine supply the Session's recording.
vi.mock('@/components/workspaces/files/file/videoFrameAccess', async importOriginal => ({
  ...await importOriginal<typeof import('@/components/workspaces/files/file/videoFrameAccess')>(),
  withVideoFrameSource: async (_uri: string, read: (controls: unknown) => Promise<unknown>) => read({
    readFrame: async ({ timeSeconds, width }: { timeSeconds: number; width: number }) => {
      frames.reads.push(timeSeconds);
      await frames.beforeRead(timeSeconds);
      if (frames.failed.has(timeSeconds)) throw new Error('Unusable recording frame');
      return { uri: `frame:${timeSeconds}`, width, height: width, timeSeconds };
    },
  }),
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority', () => ({
  readSessionSnapshotForAuthority: async () => ({ session: { encryptionMode: 'plain', metadata: { machineId: 'tester-machine', path: '/test' } } }),
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope', async importOriginal => ({
  ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope')>(),
  runWithServerRequestAuthorityForServerAccountScope: (
    { scope }: { scope: ServerAccountScopeLifetime['scope'] }, run: (authority: unknown) => unknown,
  ) => run({ scope, context: {}, request: async (path: string) => {
    const id = decodeURIComponent(path.slice(path.lastIndexOf('/') + 1));
    frames.requests.push(id);
    if (frames.refused.has(id)) return new Response(null, { status: 403 });
    return Response.json({ message: { id, localId: id, seq: 1, createdAt: 1, content: {
      t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Recording' }, meta: {
        happier: { v: 1, kind: 'session_media.v1', payload: { media: [{
          id, path: `.happier/uploads/${id}.mp4`, name: 'recording.mp4', mediaKind: 'video',
          mimeType: 'video/mp4', category: 'tool-artifact', role: 'output', sizeBytes: 16, origin: { source: 'tool-output' },
        }] } },
      } },
    } } });
  } }),
}));
vi.mock('@/sync/domains/transfers/runtime/transferRuntime', async importOriginal => ({
  ...await importOriginal<typeof import('@/sync/domains/transfers/runtime/transferRuntime')>(),
  downloadDaemonWorkspaceFileToDestination: async ({ request, destination }: {
    request: { path: string }; destination: BulkTransferFileDestination;
  }) => {
    frames.files.push(request.path);
    await destination.writeBytes(new Uint8Array(16));
    return { ok: true };
  },
  callDaemonWorkspaceStatFileRpc: async ({ machineId, rootPath, request }: { machineId: string; rootPath: string; request: { path: string } }) => {
    const text = disk.files.get(`${machineId}:${rootPath}/${request.path}`);
    return text === undefined ? { success: true, exists: false } : { success: true, exists: true, kind: 'file', sizeBytes: new TextEncoder().encode(text).byteLength };
  },
}));
/** The text files of the computers, by computer and absolute path. */
const disk = vi.hoisted(() => ({ files: new Map<string, string>() }));

const { ReviewTestSheet } = await import('./ReviewTestSheet');
const { WorkflowProjectTargetControl } = await import('@/components/workflows/editor/WorkflowProjectTargetControl');
const { buildReviewTest, readReviewTestSteps } = await import('./reviewTestDraft');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { workflowRunRowFromSummary } = await import('@/sync/store/domains/workflowRuns');
const { getStorage } = await import('@/sync/domains/state/storageStore');

const { sync } = await import('@/sync/syncEngine');
// The file reads and writes load these on first use, which takes seconds here; loaded first, no case waits for them.
await import('@/sync/ops/actions/defaultActionExecutor');
await import('@/sync/ops/actions/filesystemActionDeps');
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
const sees = (text: string) => act_('check', { locator: `text=${text}`, expect: { kind: 'visible' } });

const REPORT: ReviewTryItReportV1 = { v: 1, targets: [{ targetId: 'desktop', kind: 'browser' }], recordings: [], notCovered: [],
  scenarios: [{ scenarioId: 'save', title: 'Saving a filter' }, { scenarioId: 'rename', title: 'Renaming keeps the filter’s results' }, { scenarioId: 'sign-in', title: 'Signing in' }],
  steps: [
    step('save', 'save-1', 'Open Transactions', [act_('navigate', { url: 'http://localhost:5173/transactions' })]),
    step('save', 'save-2', 'Press Save filter', [act_('tap', { locator: 'text=Save filter' }), sees('Big dining')]),
    step('rename', 'rename-1', 'Click Rename', [act_('navigate', { url: 'http://localhost:5173/transactions' }), act_('tap', { locator: 'text=Rename' })]),
    step('rename', 'rename-2', 'See the results', [sees('6 transactions')], { expected: '6 transactions' }),
    step('sign-in', 'sign-in-1', 'Enter the password', [{ requestId: 'secret', actionId: 'browser.automation.secret.fill', status: 'succeeded' }]),
    step('sign-in', 'sign-in-2', 'Press Sign in', [act_('tap', { locator: 'text=Sign in' }), sees('Invoices')]),
  ] };
const TESTER: TryItTester = { rowId: 'qa', name: 'QA', agentId: 'claude', model: null, finishedAt: 1, report: REPORT };

const digest = 'a'.repeat(64);
const savedAnswer = (input: Record<string, unknown>) => ({ ok: true, result: { workflow: input.workflow, path: String(input.workflow).slice('repo:'.length), digest, consent: 'trusted' } });
/** The Browser of a Run comes with the Run: nobody is asked for its ids. */
const captureAnswer = (input: Record<string, unknown>, report = REPORT) => {
  const result = captureWorkflowReviewV1(input as Parameters<typeof captureWorkflowReviewV1>[0], report);
  return { ok: true, result: { ...result, drafts: result.drafts.map(draft => ({ ...draft, definition: draft.definition && { ...draft.definition,
    inputs: draft.definition.inputs.map(item => item.name === 'browser_session_id' || item.name === 'view_id' ? { ...item, required: false, default: 'run' } : item) } })) } };
};

/** Where a Run stands: every step done, still on the way at a step, or stopped at one. */
type Stand = Readonly<{ state: 'succeeded' | 'running' | 'failed' | 'cancelled'; /** The step at which it stands asks the person. */ waits?: true; at?: string; code?: string; checkAt?: string; check?: Readonly<{ expected: string; observed: string }>;
  stored?: Readonly<{ records: ReadonlyArray<{ index: ReturnType<typeof createWorkflowInvocationIndexFixture>; progress: unknown }>; revision: number }> }>;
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
  if (stand.stored !== undefined) return stand.stored.records;
  const rows: { index: ReturnType<typeof createWorkflowInvocationIndexFixture>; progress: unknown }[] = [];
  const add = (id: string, parent: string | null, blockId: string, blockKind: string, lifecycle: 'completed' | 'running' | 'failed' | 'waiting_for_approval', block?: WorkflowBlock) => {
    const failed = lifecycle === 'failed' && block !== undefined;
    const observed = stand.check && (failed || stand.state === 'succeeded' && (block?.id === stand.checkAt || block?.name === stand.checkAt));
    const check = observed && stand.check ? { met: !failed, ...stand.check } : undefined;
    rows.push({ index: createWorkflowInvocationIndexFixture({ id, runId, parentRecordId: parent, sequence: String(rows.length), memberOrdinal: String(rows.filter(row => row.index.parentRecordId === parent).length), lifecycle,
      createdAt: '2026-12-29T10:00:00.000Z', updatedAt: '2026-12-29T10:00:01.500Z' }),
    progress: WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', invocationPath: { blockId, scope: [] }, blockKind, attempt: '0', logicalInvocationRecordId: id,
      timing: { startedAt: '2026-12-29T10:00:00.000Z' }, ...(failed && stand.code ? { reason: { code: stand.code, message: stand.code } } : {}),
      ...(check ? { result: { check } } : {}),
      ...(check && block?.kind === 'action' ? { execution: { kind: 'action', localInputId: 'l', actionRequestId: 'r', actionId: block.actionId,
        input: { v: 1, automationRequestId: 'a', browserSessionId: 'run', viewId: 'run', navigationGeneration: 1, requestedBy: 'system', requesterRef: { kind: 'workflow', id: 'run' },
          actionKind: 'check', timeoutMs: 1000, payload: { locator: 'text=6 transactions', expect: { kind: 'text', match: 'contains', value: check.expected } } } } } : {}) }) });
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
      const stand = stands[title] ?? { state: 'succeeded' };
      if (stand.stored) expect(runId).toBe(stand.stored.records[0]?.index.runId);
      runs.set(runId, { definition, title, stand, revision: stand.stored?.revision ?? 1 });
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
  frames.reads = []; frames.requests = []; frames.files = []; frames.refused.clear(); frames.failed.clear();
  frames.beforeRead = async () => {};
  runs.clear(); stands = {}; disk.files.clear();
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
/** A value is still to be given: the start form asks for it in the modal host. The person closes it unanswered, or starts. */
async function answerStartForm(screen: Screen, answer: 'close' | Readonly<Record<string, JsonValue>>, then?: 'refused' | 'running',
  trigger: 'review-test:try' | 'review-test:again' = 'review-test:try') {
  const form = vi.spyOn(Modal, 'show').mockReturnValue('start-form');
  await screen.pressByTestIdAsync(trigger);
  await vi.waitFor(() => expect(form).toHaveBeenCalled());
  const shown = form.mock.calls[0]![0] as unknown as { onRequestClose: () => void; props: Pick<WorkflowRunComposerModalProps, 'onRun'> };
  await act(async () => { if (answer === 'close') shown.onRequestClose(); else shown.props.onRun(answer); });
  if (then === 'refused') {
    // The form stays open and says why; the person closes it.
    await vi.waitFor(() => expect(starts()).not.toEqual([]));
    await act(async () => {});
    await act(async () => { shown.onRequestClose(); });
  }
  form.mockRestore();
  if (then !== 'running') await vi.waitFor(() => expect(screen.findHostByTestId('review-test:stop')).toBeNull());
}
/** Tries the steps from the start form, and keeps the test. */
async function saveTried(screen: Screen) {
  const before = starts().length;
  await answerStartForm(screen, {});
  expect(starts()).toHaveLength(before + 1);
  await screen.pressByTestIdAsync('review-test:save');
}
const typeInto = (screen: Screen, testID: string, value: string) => act(async () => { screen.findHostByTestId(testID)!.props.onChangeText(value); });

function filmedDrafts(count: number, recordingIds: string | readonly string[]): TryItTester {
  const steps = Array.from({ length: count }, (_, index) => REPORT.steps.slice(0, 2).map((item, stepIndex) => ({
    ...item, scenarioId: `test-${index}`, moments: [{
      recordingId: typeof recordingIds === 'string' ? recordingIds : recordingIds[index]!,
      chapterId: String(2 * index + stepIndex + 1),
    }],
  }))).flat();
  const moments = steps.map(item => item.moments[0]!);
  return { ...TESTER, report: { ...REPORT, steps, scenarios: Array.from({ length: count }, (_, index) => ({
    scenarioId: `test-${index}`, title: `Filter ${index}`,
  })), recordings: [...new Set(moments.map(moment => moment.recordingId))].map(recordingId => ({
    recordingId, targetId: 'desktop', coverage: 'complete', sessionId: 'tester-session', durationMs: steps.length * 1000,
    mediaRef: { refKind: 'sessionMedia', mediaId: recordingId, mediaKind: 'video', mimeType: 'video/mp4', sizeBytes: 16 },
    chapters: moments.filter(moment => moment.recordingId === recordingId).map(({ chapterId }) => ({
      v: 1, chapterId, startOffsetMs: (Number(chapterId) - 1) * 1000,
      endOffsetMs: Number(chapterId) * 1000, actionKind: 'click', status: 'succeeded', requesterClass: 'agent', diagnosticsRefs: [],
    })),
  })) } };
}

async function renderFilmed(count: number, recordingIds: string | readonly string[]) {
  return renderRecordedDrafts(filmedDrafts(count, recordingIds));
}

async function renderRecordedDrafts(tester: TryItTester) {
  actions.answer = (id, input) => home(id, input, tester.report);
  return renderScreen(<ReviewTestSheet reviewId="review" roundOrdinal={1} testers={[tester]} checkout={CHECKOUT} lifetime={lifetime} onClose={vi.fn()} />);
}

const rowPictures = (screen: Screen, index: number) => screen.findByTestId(`review-test:row:test-${index}`)!
  .findAll(node => typeof node.type === 'string' && typeof node.props.source?.uri === 'string')
  .map(node => node.props.source.uri);

it.each([2, 20])('reads only %s covers until a draft opens and reuses frames on reopen', async count => {
  const screen = await renderFilmed(count, `covers-${count}`);
  const covers = Array.from({ length: count }, (_, index) => (index + 1) * 2);
  await vi.waitFor(() => {
    for (const [index, time] of covers.entries()) expect(rowPictures(screen, index)).toEqual([`frame:${time}`]);
  });
  const detailReads = frames.reads.filter(time => !covers.includes(time));
  expect(detailReads, `Closed draft detail reads with ${count} drafts`).toEqual([]);
  expect(frames.reads).toEqual(covers);

  await screen.pressByTestIdAsync('review-test:expand:test-0');
  await vi.waitFor(() => expect(rowPictures(screen, 0)).toEqual(['frame:2', 'frame:1', 'frame:2']));
  expect(frames.reads).toEqual([...covers, 1]);
  await screen.pressByTestIdAsync('review-test:expand:test-0');
  expect(rowPictures(screen, 0)).toEqual(['frame:2']);
  await screen.pressByTestIdAsync('review-test:expand:test-0');
  expect(rowPictures(screen, 0)).toEqual(['frame:2', 'frame:1', 'frame:2']);
  expect(frames.reads).toEqual([...covers, 1]);
  expect(frames.files).toEqual([`.happier/uploads/covers-${count}.mp4`]);
});

it('lets the rows be tried and saved while the covers are still decoding', async () => {
  let releaseFirst = () => {};
  let releaseSecond = () => {};
  const first = new Promise<void>(resolve => { releaseFirst = resolve; });
  const second = new Promise<void>(resolve => { releaseSecond = resolve; });
  frames.beforeRead = timeSeconds => timeSeconds === 2 ? first : second;
  const screen = await renderFilmed(2, 'held-cover');
  try {
    await vi.waitFor(() => expect(frames.reads).toEqual([2]));
    expect(screen.findHostByTestId('review-test:row:test-0')).not.toBeNull();
    expect(screen.findHostByTestId('review-test:row:test-1')).not.toBeNull();
    expect(rowPictures(screen, 0)).toEqual([]);
    expect(rowPictures(screen, 1)).toEqual([]);
    await tryThem(screen);
    expect(starts()).toHaveLength(2);
    const save = screen.findHostByTestId('review-test:save');
    expect(save).not.toBeNull();
    expect(save?.props.accessibilityState?.disabled).not.toBe(true);
    expect(frames.reads).toEqual([2]);
    await act(async () => releaseFirst());
    await vi.waitFor(() => expect(frames.reads).toEqual([2, 4]));
    expect(rowPictures(screen, 0)).toEqual(['frame:2']);
    expect(rowPictures(screen, 1)).toEqual([]);
  } finally {
    await act(async () => { releaseFirst(); releaseSecond(); });
  }
  await vi.waitFor(() => expect(rowPictures(screen, 1)).toEqual(['frame:4']));
  expect(frames.reads).toEqual([2, 4]);
});

it('shows a settled cover while another recording is still decoding', async () => {
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  frames.beforeRead = timeSeconds => timeSeconds === 4 ? held : Promise.resolve();
  const screen = await renderFilmed(2, ['fast-cover', 'slow-cover']);
  try {
    await vi.waitFor(() => expect(frames.reads).toContain(4));
    await vi.waitFor(() => {
      expect(screen.findHostByTestId('review-test:row:test-0')).not.toBeNull();
      expect(rowPictures(screen, 0)).toEqual(['frame:2']);
    });
    expect(rowPictures(screen, 1)).toEqual([]);
  } finally { await act(async () => release()); }
  await vi.waitFor(() => expect(rowPictures(screen, 1)).toEqual(['frame:4']));
  expect([...frames.reads].sort((a, b) => a - b)).toEqual([2, 4]);
});

it('uses the preceding recording when the last cover recording is refused', async () => {
  const tester = filmedDrafts(2, ['refused-last', 'earlier-cover']);
  const [last, earlier] = tester.report.recordings;
  const firstStep = tester.report.steps[0]!;
  frames.refused.add(last!.recordingId);
  const screen = await renderRecordedDrafts({ ...tester, report: { ...tester.report,
    steps: [{ ...firstStep, moments: [{ recordingId: earlier!.recordingId, chapterId: '1' }] }, ...tester.report.steps.slice(1)],
    recordings: [{ ...last!, chapters: last!.chapters.slice(1) }, { ...earlier!, chapters: [last!.chapters[0]!, ...earlier!.chapters] }],
  } });
  await vi.waitFor(() => {
    expect(rowPictures(screen, 0)).toEqual(['frame:1']);
    expect(rowPictures(screen, 1)).toEqual(['frame:4']);
  });
  expect([...frames.reads].sort((a, b) => a - b)).toEqual([1, 4]);
});

it.each(['refused', 'failed'] as const)('leaves pictures blank and the draft usable when the recording read is %s', async outcome => {
  const recordingId = `cover-${outcome}`;
  if (outcome === 'refused') frames.refused.add(recordingId);
  else frames.failed.add(2);
  const screen = await renderFilmed(2, recordingId);
  if (outcome === 'refused') await vi.waitFor(() => expect(frames.requests).toContain(recordingId));
  else await vi.waitFor(() => expect(frames.reads).toContain(2));
  expect(rowPictures(screen, 0)).toEqual([]);
  await screen.pressByTestIdAsync('review-test:expand:test-0');
  expect(screen.findHostByTestId('review-test:name')).not.toBeNull();
  expect(rowPictures(screen, 0)).not.toContain('frame:2');
  if (outcome === 'refused') expect(frames.reads).toEqual([]);
});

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
  expect(actions.pushed.at(-1)).toMatchObject({ params: { workflow: writes()[1]!.workflow, projectSourceId: 'ledger-project' } });
  await screen.unmount();
});

const PAGE = '/work/ledger/.happier/app/save.md';
const PAGE_TEXT = '# Keep a filter\n\nYou know it works when it is in the sidebar\n\n## Tests\nNone linked yet\n';
const SAVED_LINK = '- [Saving a filter](/.happier/workflows/saving-a-filter.yaml)';
/** The tester was given features of the app's map: a chosen one has its page's name and the reason it was chosen for. */
const choosing = (...names: string[]): TryItTester => ({ ...TESTER, report: { ...REPORT,
  scenarios: REPORT.scenarios.map(scenario => names.includes(scenario.scenarioId) ? { ...scenario, title: 'Keep a filter', reason: 'You chose it' } : scenario) } });
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
/** The Machine's files behind the Home's answers. `refuse` is what the next write of a page comes to. */
function machine(refuse: () => Readonly<{ error: string; errorCode: string }> | null = () => null) {
  return (actionId: string, input: Record<string, unknown>): unknown => {
    const key = `laptop:${String(input.path)}`;
    if (actionId === 'daemon.filesystem.readFile') return { ok: true, result: { success: true, content: Buffer.from(disk.files.get(key)!).toString('base64') } };
    if (actionId !== 'daemon.filesystem.writeFile') return home(actionId, input);
    const refusal = refuse();
    if (refusal) return { ok: true, result: { success: false, ...refusal } };
    if (input.expectedHash !== sha256(disk.files.get(key)!)) return { ok: true, result: { success: false, error: 'changed', errorCode: 'hash_mismatch' } };
    const text = Buffer.from(String(input.content), 'base64').toString();
    disk.files.set(key, text);
    return { ok: true, result: { success: true, hash: sha256(text) } };
  };
}
const pageWrites = () => actions.calls.filter(call => call.actionId === 'daemon.filesystem.writeFile');
async function keep(screen: Screen) {
  await tryThem(screen);
  await screen.pressByTestIdAsync('review-test:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:saved')).not.toBeNull());
}

it('names the saved test in the page of its feature, and opens the feature', async () => {
  disk.files.set(`laptop:${PAGE}`, PAGE_TEXT);
  actions.answer = machine();
  const { screen } = await open([choosing('save')], CHECKOUT, 'save');
  await keep(screen);

  expect(disk.files.get(`laptop:${PAGE}`)).toBe(PAGE_TEXT.replace('None linked yet', SAVED_LINK.replace('Saving a filter', 'Keep a filter').replace('saving-a-filter', 'keep-a-filter')));
  expect(screen.findHostByTestId('review-test:link-problem:save')).toBeNull();
  await screen.pressByTestIdAsync('review-test:feature:save');
  expect(actions.pushed).toEqual([expect.stringContaining('app/ledger-project/save.md')]);
  await screen.unmount();
});

it('says that the link failed, and Try again writes only the link', async () => {
  disk.files.set(`laptop:${PAGE}`, PAGE_TEXT);
  let refused = true;
  actions.answer = machine(() => refused ? { error: 'EACCES: the page can’t be written', errorCode: 'permission_denied' } : null);
  const { screen } = await open([choosing('save')], CHECKOUT, 'save');
  await keep(screen);

  expect(screen.getTextContent()).toContain('Couldn’t link it to Keep a filter.');
  expect(disk.files.get(`laptop:${PAGE}`)).toBe(PAGE_TEXT);
  await screen.pressByTestIdAsync('review-test:link-again:save');
  await vi.waitFor(() => expect(pageWrites()).toHaveLength(2));
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:link-again:save')!.props.disabled).not.toBe(true));
  expect(screen.findHostByTestId('review-test:link-problem:save')).not.toBeNull();

  refused = false;
  await screen.pressByTestIdAsync('review-test:link-again:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:feature:save')).not.toBeNull());
  expect(screen.findHostByTestId('review-test:link-problem:save')).toBeNull();
  expect(disk.files.get(`laptop:${PAGE}`)).toContain('(/.happier/workflows/keep-a-filter.yaml)');
  expect(writes()).toHaveLength(1);
  await screen.unmount();
});

it('leaves a page that changed meanwhile as it is, and finds the link that is there on the next try', async () => {
  disk.files.set(`laptop:${PAGE}`, PAGE_TEXT);
  const answer = machine();
  const theirs = PAGE_TEXT.replace('None linked yet', '- [Theirs](/.happier/workflows/keep-a-filter.yaml)');
  let changes = true;
  actions.answer = (actionId, input) => {
    if (actionId === 'daemon.filesystem.writeFile' && changes) { changes = false; disk.files.set(`laptop:${PAGE}`, theirs); }
    return answer(actionId, input);
  };
  const { screen } = await open([choosing('save')], CHECKOUT, 'save');
  await keep(screen);
  expect(screen.getTextContent()).toContain(t('reviewTests.featureChanged'));
  expect(disk.files.get(`laptop:${PAGE}`)).toBe(theirs);

  await screen.pressByTestIdAsync('review-test:link-again:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:feature:save')).not.toBeNull());
  expect(pageWrites()).toHaveLength(1);
  expect(disk.files.get(`laptop:${PAGE}`)).toBe(theirs);
  await screen.unmount();
});

it('keeps a failed link and its Try again while another test waits for its name', async () => {
  disk.files.set('laptop:/work/ledger/.happier/app/rename.md', PAGE_TEXT);
  const answer = machine();
  let taken = true;
  actions.answer = (actionId, input) => actionId === 'workflow.definition.update' && String(input.workflow).includes('renaming') && taken
    ? { ok: false, error: 'exists', errorCode: 'currentness_conflict', details: { errorCode: 'expected_file_absent' } } : answer(actionId, input);
  const { screen } = await open([{ ...TESTER, report: { ...REPORT, scenarios: REPORT.scenarios.map(scenario => ({ ...scenario, reason: 'You chose it' })) } }]);
  await screen.pressByTestIdAsync('review-test:select:sign-in');
  await tryThem(screen);
  await screen.pressByTestIdAsync('review-test:save');
  // The page of `save` isn't there.
  await vi.waitFor(() => expect(screen.getTextContent()).toContain('A file with this name already exists'));
  expect(screen.findHostByTestId('review-test:link-problem:save')).not.toBeNull();
  expect(screen.getTextContent()).toContain(t('reviewTests.featureGone'));
  expect(screen.findHostByTestId('review-test:saved')).toBeNull();

  disk.files.set(`laptop:${PAGE}`, PAGE_TEXT);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:link-again:save')!.props.disabled).not.toBe(true));
  await screen.pressByTestIdAsync('review-test:link-again:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:link-problem:save')).toBeNull());
  expect(disk.files.get(`laptop:${PAGE}`)).toContain(SAVED_LINK);
  taken = false;
  await screen.pressByTestIdAsync('review-test:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:saved')).not.toBeNull());
  for (const id of ['save', 'rename']) expect(screen.findHostByTestId(`review-test:feature:${id}`)).not.toBeNull();
  expect(writes().filter(({ workflow }) => String(workflow).includes('saving'))).toHaveLength(1);
  await screen.unmount();
});

it.each(['account', 'other project', 'other checkout'] as const)('links only inside the project of the feature: %s', async place => {
  const other = { ...PROJECT, id: 'other', rootPath: '/work/other', ...(place === 'other checkout' ? { projectKey: 'ledger-project' } : {}) };
  applyProjectAccountRowsFixture(getStorage(), { workspaceRefs: [PROJECT, other] });
  disk.files.set(`laptop:${PAGE}`, PAGE_TEXT);
  disk.files.set('laptop:/work/other/.happier/app/save.md', PAGE_TEXT);
  actions.answer = machine();
  const { screen } = await open([choosing('save')], CHECKOUT, 'save');
  if (place === 'account') await screen.pressByTestIdAsync('review-test:place:account');
  else {
    await screen.pressByTestIdAsync('review-test:change-checkout');
    await act(async () => { screen.root.findByType(WorkflowProjectTargetControl).props.onChange!({ machineId: 'laptop', directory: '/work/other' }); });
  }
  await keep(screen);
  expect(disk.files.get(`laptop:${PAGE}`)).toBe(PAGE_TEXT);
  expect(screen.getTextContent().includes('This test was saved outside this project, so it can’t be linked here.')).toBe(place !== 'other checkout');
  expect(disk.files.get('laptop:/work/other/.happier/app/save.md') === PAGE_TEXT).toBe(place !== 'other checkout');
  await screen.unmount();
});

it('says nothing about a feature when none was chosen', async () => {
  disk.files.set(`laptop:${PAGE}`, PAGE_TEXT);
  actions.answer = machine();
  const { screen } = await open([TESTER], CHECKOUT, 'save');
  await keep(screen);
  expect(pageWrites()).toEqual([]);
  expect(screen.getTextContent()).not.toContain('Linked to');
  await screen.unmount();
});

it('keeps the draft when the file name is taken, and saves it under another name', async () => {
  let taken = true;
  actions.answer = (actionId, input) => actionId !== 'workflow.definition.update' ? home(actionId, input)
    : taken ? { ok: false, error: 'exists', errorCode: 'currentness_conflict', details: { errorCode: 'expected_file_absent' } } : savedAnswer(input);
  const before = actions.answer;
  const { screen } = await open([TESTER], CHECKOUT, 'rename');
  await typeInto(screen, 'review-test:name', 'My renaming test');
  await tryThem(screen);
  await screen.pressByTestIdAsync('review-test:save');
  await vi.waitFor(() => expect(screen.getTextContent()).toContain('A file with this name already exists'));
  expect(screen.findHostByTestId('review-test:name')!.props.value).toBe('My renaming test');

  // What is in that file helps to choose: another name, or the test that is already there.
  const compared = vi.spyOn(Modal, 'show').mockReturnValue('comparison');
  const file = 'title: What a teammate wrote\n';
  actions.answer = (actionId, input) => actionId === 'workflow.definition.get'
    ? { ok: false, error: 'invalid', errorCode: 'invalid_input', details: { yaml: file } } : before(actionId, input);
  await screen.pressByTestIdAsync('review-test:compare:rename');
  await vi.waitFor(() => expect(compared).toHaveBeenCalled());
  const comparison = compared.mock.calls[0]![0].props as { oldText: string; newText: string };
  expect(comparison.oldText).toBe(file);
  expect(comparison.newText).toContain('title: My renaming test');
  expect(actions.calls.at(-1)).toMatchObject({ actionId: 'workflow.definition.get', input: { workflow: writes()[0]!.workflow }, project: CHECKOUT });
  compared.mockRestore();
  expect(screen.findHostByTestId('review-test:name')!.props.value).toBe('My renaming test');

  taken = false;
  await typeInto(screen, 'review-test:file:rename', 'renaming-again.yaml');
  expect(screen.getTextContent()).not.toContain('A file with this name already exists');
  expect(screen.findHostByTestId('review-test:compare:rename')).toBeNull();
  await screen.pressByTestIdAsync('review-test:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:saved')).not.toBeNull());
  expect(writes().at(-1)).toMatchObject({ workflow: 'repo:.happier/workflows/renaming-again.yaml', title: 'My renaming test' });
  await screen.unmount();
});

it('opens the editor with the test and the file chosen for it, or with an ordinary draft for the Home', async () => {
  const { readRepositoryWorkflowEditorContext } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
  const { screen } = await open([TESTER], CHECKOUT, 'rename');
  await typeInto(screen, 'review-test:name', 'My renaming test');
  await typeInto(screen, 'review-test:file:rename', 'renaming-again.yaml');
  await screen.pressByTestIdAsync('review-test:edit:rename');
  const { params } = actions.pushed.at(-1) as { params: Record<string, string> };
  expect(params).toMatchObject({ purpose: 'test', projectSourceId: 'ledger-project' });
  expect(readRepositoryWorkflowEditorContext(params.repositoryEditorContextId!, lifetime.scope)?.newTest).toMatchObject({
    path: '.happier/workflows/renaming-again.yaml', document: { title: 'My renaming test', definition: { purpose: 'test' } },
    reviewTestTrial: { failedCheckBlockIds: [], provenDefinition: null } });
  await screen.unmount();

  const { screen: atHome } = await open([TESTER], null, 'rename');
  await atHome.pressByTestIdAsync('review-test:edit:rename');
  expect(actions.pushed.at(-1)).toMatchObject({ pathname: '/workflows/[id]', params: { id: 'new' } });
  const accountRoute = actions.pushed.at(-1) as { params: Record<string, string> };
  const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
  expect(readWorkflowDefinitionDraftSeed(accountRoute.params.definitionDraftSeedId!, lifetime.scope)?.reviewTestTrial)
    .toEqual({ failedCheckBlockIds: [], provenDefinition: null });
  await atHome.unmount();
});

it('keeps an invalid repository filename in the sheet until it is corrected', async () => {
  const { screen, onClose } = await open([TESTER], CHECKOUT, 'rename');
  await typeInto(screen, 'review-test:file:rename', '../outside.yaml');
  expect(screen.findHostByTestId('review-test:edit:rename')?.props.disabled).toBe(true);
  expect(actions.pushed).toEqual([]);
  expect(onClose).not.toHaveBeenCalled();
  await typeInto(screen, 'review-test:file:rename', 'fixed.yaml');
  expect(screen.findHostByTestId('review-test:edit:rename')?.props.disabled).not.toBe(true);
  await screen.pressByTestIdAsync('review-test:edit:rename');
  expect(actions.pushed.at(-1)).toMatchObject({ params: { projectSourceId: 'ledger-project' } });
  await screen.unmount();
});

it('does not save while a step is undecided, says so, and then saves what the person decided', async () => {
  const { screen } = await open([TESTER], CHECKOUT, 'sign-in');
  expect(screen.getTextContent()).toContain('1 step needs your decision');
  expect(screen.findHostByTestId('review-test:save')).toBeNull();
  await screen.pressByTestIdAsync('review-test:try');
  expect(starts()).toEqual([]);

  await screen.pressByTestIdAsync('review-test:decide:sign-in-1:secret');
  await saveTried(screen);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:saved')).not.toBeNull());
  const definition = writes()[0]!.definition;
  expect(validateWorkflowDefinition(definition).issues.filter(issue => issue.severity === 'error')).toEqual([]);
  expect(definition).toMatchObject({ inputs: expect.arrayContaining([expect.objectContaining({ required: true, inputType: { hostType: 'savedSecretReference' } })]) });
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
  actions.answer = (actionId, input) => {
    if (actionId !== 'workflow.definition.capture') return home(actionId, input, report);
    const answer = captureAnswer(input, report);
    return { ...answer, result: { ...answer.result, drafts: answer.result.drafts.map(draft => ({ ...draft, unresolved: [{ name: draft.name, reason: 'needs_check' }] })) } };
  };
  let chrome: CustomModalChromeConfig | null = null;
  const screen = await renderScreen(<ReviewTestSheet reviewId="review" roundOrdinal={1} testers={[{ ...TESTER, report }]} checkout={CHECKOUT} lifetime={lifetime}
    onlyKey="save" onClose={vi.fn()} setChrome={next => { chrome = mergeChromeConfig(chrome, next!); }} />);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:loading')).toBeNull());
  expect(screen.getTextContent()).toContain(t('reviewTests.whyNoCheck'));
  await screen.pressByTestIdAsync('review-test:decide-check:save-1:keep');
  expect(screen.getTextContent()).not.toContain('The filter is listed');
  expect(chrome).toMatchObject({ subtitle: expect.stringContaining(t('reviewTests.noChecks')) });
  await screen.unmount();
});

it('lets the person say what must hold when the tester didn’t, and checks nothing until they do', async () => {
  const report: ReviewTryItReportV1 = { ...REPORT, steps: [step('save', 'save-1', 'Press Save filter', [act_('navigate', { url: 'http://localhost:5173/' }), act_('type', { locator: 'label=Name', text: 'Big dining' })])] };
  actions.answer = (actionId, input) => {
    if (actionId !== 'workflow.definition.capture') return home(actionId, input, report);
    const answer = captureAnswer(input, report);
    return { ...answer, result: { ...answer.result, drafts: answer.result.drafts.map(draft => ({ ...draft, unresolved: [{ name: draft.name, reason: 'needs_check' }] })) } };
  };
  const { screen } = await open([{ ...TESTER, report }], CHECKOUT, 'save');
  await screen.pressByTestIdAsync('review-test:decide-check:save-1:agent');
  // Writing it opens no other question of the step.
  expect(screen.getTextContent()).not.toContain(t('reviewTests.whyText'));
  await typeInto(screen, 'review-test:expect:save-1', ' ');
  expect(screen.getTextContent()).toContain(t('reviewTests.needsDecision', { count: 1 }));
  await typeInto(screen, 'review-test:expect:save-1', 'The filter is in the sidebar');
  await tryThem(screen);
  await screen.pressByTestIdAsync('review-test:save');
  await vi.waitFor(() => expect(writes()).toHaveLength(1));
  expect((writes()[0]!.definition as WorkflowDefinitionV1).blocks.at(-1)).toMatchObject({ id: 'check_1', document: { text: expect.stringContaining('The filter is in the sidebar') } });
  await screen.unmount();
});

it('leaves a step open for the person when it can’t be replayed for a reason this App doesn’t know', () => {
  const captured = captureWorkflowReviewV1({ scenarios: [{ scenarioId: 'sign-in', targetId: 'desktop', attempt: 1 }] }, REPORT).drafts[0]!;
  const unknown = { ...captured, unresolved: captured.unresolved.map(item => ({ ...item, reason: 'a_later_reason' })) } as unknown as typeof captured;
  expect(readReviewTestSteps(unknown, REPORT.steps.filter(item => item.scenarioId === 'sign-in')).map(item => item.open)).toEqual(['agent', null]);
});

it('says that the tester couldn’t do a step, not that it can’t be replayed', () => {
  const blocked = { ...REPORT, steps: REPORT.steps.map(item => item.scenarioId === 'sign-in' ? { ...item, verdict: 'could_not_do' as const, actions: [], moments: [] } : item) };
  const captured = captureWorkflowReviewV1({ scenarios: [{ scenarioId: 'sign-in', targetId: 'desktop', attempt: 1 }] }, blocked).drafts[0]!;
  const told = { ...blocked, steps: blocked.steps.map(item => ({ ...item, verdict: 'passed' as const })) };
  const why = (report: typeof blocked | typeof told) => readReviewTestSteps(captured, report.steps.filter(item => item.scenarioId === 'sign-in')).map(item => item.why);
  expect(new Set(why(blocked))).toEqual(new Set(['notDone']));
  expect(new Set(why(told))).toEqual(new Set(['agent']));
});

it('replays ordinary typed text, and asks for text the tester’s host kept back', async () => {
  const typed = (extra: Partial<ReviewTryItStepResultV1['actions'][number]>) => ({ requestId: 'typed', actionId: 'browser.automation.type', status: 'succeeded' as const, ...extra });
  const report = (action: ReturnType<typeof typed>): ReviewTryItReportV1 => ({ ...REPORT, steps: [REPORT.steps[0]!, step('save', 'save-2', 'Type the name', [action, sees('Big dining')])] });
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
  await saveTried(keptBack);
  await vi.waitFor(() => expect(keptBack.findHostByTestId('review-test:saved')).not.toBeNull());
  const definition = writes().at(-1)!.definition;
  expect(validateWorkflowDefinition(definition).issues.filter(issue => issue.severity === 'error')).toEqual([]);
  expect(definition).toMatchObject({ inputs: expect.arrayContaining([expect.objectContaining({ required: true, inputType: { hostType: 'savedSecretReference' } })]) });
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
  await saveTried(screen);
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
  await saveTried(screen);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:problem')).not.toBeNull());
  await screen.pressByTestIdAsync('review-test:save');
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

it('keeps and saves the available tester’s draft alongside the other tester’s capture refusal', async () => {
  const save = { ...REPORT, scenarios: REPORT.scenarios.filter(item => item.scenarioId === 'save'), steps: REPORT.steps.filter(item => item.scenarioId === 'save') };
  const rename = { ...REPORT, scenarios: REPORT.scenarios.filter(item => item.scenarioId === 'rename'), steps: REPORT.steps.filter(item => item.scenarioId === 'rename') };
  actions.answer = (actionId, input) => {
    if (actionId !== 'workflow.definition.capture') return home(actionId, input);
    return input.reviewerId === 'refused' ? { ok: false, error: 'denied', errorCode: 'permission_denied' } : captureAnswer(input, save);
  };
  const { screen } = await open([{ ...TESTER, report: save }, { ...TESTER, rowId: 'refused', name: 'Refused tester', report: rename }]);
  expect(screen.getTextContent()).toContain(t('errors.permissionDenied'));
  expect(screen.findHostByTestId('review-test:select:save')).not.toBeNull();
  expect(screen.getTextContent()).toContain('Refused tester');
  await tryThem(screen);
  await screen.pressByTestIdAsync('review-test:save');
  await vi.waitFor(() => expect(writes()).toHaveLength(1));
  expect(writes()[0]!.title).toBe('Saving a filter');
  expect(screen.getTextContent()).toContain(t('errors.permissionDenied'));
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
  expect(writes()[0]!.definition).toEqual({
    ...(starts()[0]!.source as { definition: WorkflowDefinitionV1 }).definition,
    savedFrom: expect.objectContaining({ reviewId: 'review' }),
  });
  await screen.unmount();
});

/** The tester pressed Save filter, and the filter wasn't listed. */
const NOT_LISTED: ReviewTryItReportV1 = { ...REPORT, steps: REPORT.steps.map(item => item.stepId !== 'save-2' ? item : { ...item, verdict: 'failed' as const, verification: 'checked' as const,
  expected: 'Big dining', observed: 'not visible' }) };
it.each([
  ['the check is not met again', { state: 'failed', at: 'step_3', code: 'browser_check_not_met', check: { expected: 'visible', observed: 'not visible' } }, true],
  ['the button before it is gone', { state: 'failed', at: 'step_2', code: 'selector_not_found' }, false],
] as const)('takes a failed step for the reviewed problem only when %s', async (_case, stand, proven) => {
  actions.answer = (actionId, input) => home(actionId, input, NOT_LISTED);
  stands['Saving a filter'] = stand;
  const { screen } = await open([{ ...TESTER, report: NOT_LISTED }], CHECKOUT, 'save');
  await tryThem(screen);
  const words = screen.getTextContent();
  expect(words.includes(t('reviewTests.failsLikeReview', { step: 2 }))).toBe(proven);
  expect(words.includes(t('reviewTests.stopsAt', { step: 2 }))).toBe(!proven);
  expect(words.includes(t('reviewTests.checkNotReached'))).toBe(!proven);
  expect(screen.findHostByTestId(proven ? 'review-test:save' : 'review-test:save-anyway')).not.toBeNull();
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
  expect(screen.findHostByTestId('review-test:save-anyway')).toBeNull();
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

it('offers Try again when a finished Run wakes the sheet before its summary and the index read gets a 503', async () => {
  stands['Saving a filter'] = { state: 'running', at: 'Press Save filter' };
  const { screen } = await open([TESTER], CHECKOUT, 'save');
  await screen.pressByTestIdAsync('review-test:change-address');
  await typeInto(screen, 'review-test:address', '');
  const inputs = { app_url: 'http://localhost:5173' };
  await answerStartForm(screen, inputs, 'running');
  await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('reviewTests.trying', { step: 2, total: 2 })));
  const runId = String(starts()[0]!.runId);

  let unavailable = true;
  actions.answer = (actionId, input) => {
    if (actionId === 'workflow.run.list' && Array.isArray(input.runIds) && input.runIds.includes(runId)) {
      return { ok: true, result: { runs: [summary(runId)], metadataByRunId: {} } };
    }
    if (actionId === 'workflow.run.invocations.list' && input.runId === runId && unavailable) {
      unavailable = false;
      return { ok: false, error: 'Service unavailable', errorCode: 'storage_unavailable',
        failureCause: { phase: actionId, errorClass: 'Error', errorCode: 'storage_unavailable', httpStatus: 503 } };
    }
    return home(actionId, input);
  };
  await act(async () => {
    const running = runs.get(runId)!;
    runs.set(runId, { ...running, stand: { state: 'failed', at: 'Press Save filter', code: 'stale_navigation' }, revision: 17 });
    // The Home wakes the App before this Run's terminal summary is in the Account store.
    publishHomeAccountChange('home', [`workflow-run:${runId}`], { source: 'socket', changeKinds: ['account'] });
  });
  expect(unavailable).toBe(false);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:stop')).toBeNull());
  expect(screen.getTextContent()).toContain(t('reviewTests.tryAgain'));
  expect(screen.findHostByTestId('review-test:save')).toBeNull();
  expect(screen.findHostByTestId('review-test:save-anyway')).toBeNull();

  stands['Saving a filter'] = { state: 'succeeded' };
  await answerStartForm(screen, inputs);
  await screen.pressByTestIdAsync('review-test:save');
  await vi.waitFor(() => expect(writes()).toHaveLength(1));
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

it('keeps saving closed when the start form was closed and nothing ran', async () => {
  const { screen } = await open([TESTER], CHECKOUT, 'sign-in');
  await screen.pressByTestIdAsync('review-test:decide:sign-in-1:secret');
  await answerStartForm(screen, 'close');
  expect(starts()).toEqual([]);
  expect(screen.findHostByTestId('review-test:try')).not.toBeNull();
  expect(screen.findHostByTestId('review-test:save')).toBeNull();
  expect(screen.findHostByTestId('review-test:save-anyway')).toBeNull();
  await screen.unmount();
});

it('takes “Save anyway” away when a test that was tried is changed, until it is tried again', async () => {
  stands['Saving a filter'] = { state: 'failed', at: 'Press Save filter', code: 'browser_check_not_met' };
  const { screen } = await open([TESTER], CHECKOUT, 'save');
  await tryThem(screen);
  expect(screen.findHostByTestId('review-test:save-anyway')).not.toBeNull();
  await screen.pressByTestIdAsync('review-test:change-address');
  await typeInto(screen, 'review-test:address', 'http://localhost:4000');
  expect(screen.findHostByTestId('review-test:save-anyway')).toBeNull();
  await tryThem(screen);
  expect(screen.findHostByTestId('review-test:save-anyway')).not.toBeNull();
  await screen.unmount();
});

it('asks for a new try when another computer or folder is chosen, not when the same one is', async () => {
  const { screen } = await open([TESTER], CHECKOUT, 'save');
  await tryThem(screen);
  await screen.pressByTestIdAsync('review-test:change-checkout');
  const choose = (target: typeof CHECKOUT) => act(async () => { screen.findByType(WorkflowProjectTargetControl).props.onChange(target); });
  await choose({ ...CHECKOUT });
  expect(screen.findHostByTestId('review-test:save')).not.toBeNull();
  await choose({ machineId: 'desktop', directory: '/work/ledger' });
  expect(screen.findHostByTestId('review-test:save')).toBeNull();
  expect(screen.findHostByTestId('review-test:try')).not.toBeNull();
  await screen.unmount();
});

it.each(['at once', 'from the start form'] as const)('doesn’t save a test whose start was refused %s, and keeps the work until it was tried', async way => {
  actions.answer = (actionId, input) => actionId === 'workflow.run.start' ? { ok: false, error: 'offline', errorCode: 'machine_unreachable' } : home(actionId, input);
  const { screen } = await open([TESTER], CHECKOUT, way === 'at once' ? 'save' : 'sign-in');
  await typeInto(screen, 'review-test:name', 'My test');
  if (way === 'at once') {
    await tryThem(screen);
    expect(screen.findHostByTestId('review-test:try-problem')).not.toBeNull();
    expect(screen.getTextContent()).toContain(t('reviewTests.tryAgain'));
  } else {
    await screen.pressByTestIdAsync('review-test:decide:sign-in-1:secret');
    await answerStartForm(screen, {}, 'refused');
  }
  expect(starts()).toHaveLength(1);
  expect(screen.findHostByTestId('review-test:save')).toBeNull();
  expect(screen.findHostByTestId('review-test:save-anyway')).toBeNull();

  actions.answer = home;
  await (way === 'at once' ? tryThem(screen) : answerStartForm(screen, {}));
  await screen.pressByTestIdAsync('review-test:save');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:saved')).not.toBeNull());
  expect(writes().map(input => input.title)).toEqual(['My test']);
  await screen.unmount();
});

it('saves the test that ran red, but not beside one whose start was refused', async () => {
  stands['Saving a filter'] = { state: 'failed', at: 'Press Save filter', code: 'browser_check_not_met' };
  actions.answer = (actionId, input) => actionId === 'workflow.run.start' && starts().length > 1 ? { ok: false, error: 'offline', errorCode: 'machine_unreachable' } : home(actionId, input);
  const { screen } = await open();
  await screen.pressByTestIdAsync('review-test:select:sign-in');
  await tryThem(screen);
  expect(starts()).toHaveLength(2);
  expect(screen.findHostByTestId('review-test:save-anyway')).toBeNull();
  await screen.pressByTestIdAsync('review-test:select:rename');
  await screen.pressByTestIdAsync('review-test:save-anyway');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-test:saved')).not.toBeNull());
  expect(writes().map(input => input.title)).toEqual(['Saving a filter']);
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

const readDraft = (step: ReviewTryItStepResultV1, recovered?: Parameters<typeof captureWorkflowReviewV1>[2]) => captureWorkflowReviewV1({ scenarios: [{ scenarioId: step.scenarioId, targetId: 'desktop', attempt: 1 }] }, { ...REPORT, steps: [step] }, recovered).drafts[0]!;

it('puts the Saved Secret where the secret was entered, and keeps what was done around it', () => {
  const entered = step('sign-in', 'enter', 'Sign in with the code', [act_('click', { locator: '#open' }), { requestId: 'secret', actionId: 'browser.automation.secret.fill', status: 'succeeded' },
    act_('check', { expect: { kind: 'url', match: 'equals', value: 'https://ledger.test/invoices' } })], { verdict: 'failed', verification: 'checked', expected: 'The invoices open' });
  const draft = readDraft(entered);
  const { checks, definition, stepOf } = buildReviewTest({ definition: draft.definition!, steps: readReviewTestSteps(draft, [entered]), decisions: { enter: 'secret' }, address: 'https://replay.test', agentId: null });
  const [, click, fill, check] = definition.blocks;
  expect([click, fill, check]).toMatchObject([{ actionId: 'browser.automation.click' }, { kind: 'step', input: expect.arrayContaining([{ kind: 'input', name: 'saved_secret' }]) },
    { actionId: 'browser.automation.check' }]);
  expect(click).not.toHaveProperty('input.navigationGeneration');
  expect(check).not.toHaveProperty('input.navigationGeneration');
  expect(fill).not.toHaveProperty('result.schema.properties.navigationGeneration');
  expect(definition.inputs).toContainEqual(expect.objectContaining({ default: { kind: 'url', match: 'equals', value: 'https://replay.test/invoices' } }));
  // Trying it can point at the step whatever part of it stops.
  expect(definition.blocks.slice(1).map(block => stepOf.get(block.id))).toEqual(['enter', 'enter', 'enter']);
  expect(checks).toBe(1);
  expect(validateWorkflowDefinition(definition).issues.filter(issue => issue.severity === 'error')).toEqual([]);
});

it('can omit a step from a draft captured before current-page replay', () => {
  const reported = step('sign-in', 'sign-in', 'Open invoices', [act_('click', { locator: '#open' }),
    act_('check', { locator: 'main', expect: { kind: 'visible' } })], { verification: 'checked' });
  const steps = [
    { ...reported, stepId: 'open', actions: reported.actions.slice(0, 1) },
    { ...reported, stepId: 'ready', actions: reported.actions.slice(1) },
  ];
  const draft = captureWorkflowReviewV1({ scenarios: [{ scenarioId: 'sign-in', targetId: 'desktop', attempt: 1 }] }, { ...REPORT, steps }).drafts[0]!;
  const [setup, first, second] = draft.definition!.blocks;
  if (!setup || first?.kind !== 'action' || second?.kind !== 'action') throw new Error('Expected captured actions');
  const legacy: WorkflowDefinitionV1 = { ...draft.definition!, blocks: [setup, first, {
    ...second, input: { ...second.input, navigationGeneration: {
      kind: 'result', producer: { blockId: first.id, scope: { kind: 'current' } }, path: ['navigationGenerationAfter'],
    } },
  }] };
  const { definition } = buildReviewTest({ definition: legacy, steps: readReviewTestSteps({ ...draft, definition: legacy }, steps),
    decisions: { open: 'leave_out' }, address: '', agentId: null });
  expect(definition.blocks.map(block => block.id)).toEqual([setup.id, second.id]);
  expect(definition.blocks[1]).not.toHaveProperty('input.navigationGeneration');
  expect(validateWorkflowDefinition(definition).issues.filter(issue => issue.severity === 'error')).toEqual([]);
});

it('asks for each Saved Secret on its own, by the name of its step', () => {
  const secretStep = (id: string, title: string) => step('sign-in', id, title, [{ requestId: id, actionId: 'browser.automation.secret.fill', status: 'succeeded' }]);
  const entered = [secretStep('password', 'Enter the password'), secretStep('code', 'Enter the code')];
  const draft = captureWorkflowReviewV1({ scenarios: [{ scenarioId: 'sign-in', targetId: 'desktop', attempt: 1 }] }, { ...REPORT, steps: entered }).drafts[0]!;
  const { definition } = buildReviewTest({ definition: draft.definition!, steps: readReviewTestSteps(draft, entered), decisions: { password: 'secret', code: 'secret' }, address: '', agentId: null });
  const secrets = definition.inputs.filter(item => item.inputType && 'hostType' in item.inputType && item.inputType.hostType === 'savedSecretReference');
  expect(secrets.map(item => [item.name, workflowInputTitle(item)])).toEqual([['saved_secret', 'Enter the password'], ['saved_secret_2', 'Enter the code']]);
  expect(definition.blocks.slice(1).map(block => block.kind === 'step' && block.input.at(-1))).toEqual(secrets.map(({ name }) => ({ kind: 'input', name })));
  expect(validateWorkflowDefinition(definition).issues.filter(issue => issue.severity === 'error')).toEqual([]);
});

/** The tester says that saving did nothing, and no check was recorded. */
const SAID = { ...REPORT, steps: REPORT.steps.map(item => item.stepId !== 'save-2' ? item
  : { ...item, actions: item.actions.slice(0, 1), verdict: 'failed' as const, verification: 'self_reported' as const, expected: 'The filter is listed' }) };
const saidAnswer = (actionId: string, input: Record<string, unknown>) => {
  if (actionId !== 'workflow.definition.capture') return home(actionId, input, SAID);
  const answer = captureAnswer(input, SAID);
  return { ...answer, result: { ...answer.result, drafts: answer.result.drafts.map(draft => ({ ...draft, unresolved: [
    { stepId: 'save-2', occurrence: 1, name: 'Press Save filter', reason: 'needs_check', expected: 'The filter is listed' }, { name: draft.name, reason: 'needs_check' }] })) } };
};

// The computer test can pass the actual opened storage rows to the same mounted sheet.
// The Home response supplies these rows as they were stored, including the Run identity.
const storedAgentRows = async (kind: 'execution failure' | 'negative' | 'positive') => {
  const directory = process.env.HAPPIER_REVIEW_TEST_RECORDS;
  if (!directory) return undefined;
  return JSON.parse(await readFile(join(directory, kind + '.json'), 'utf8')) as NonNullable<Stand['stored']>;
};

async function tryStoredAgentRows(screen: Screen, stored: Stand['stored']) {
  if (!stored) return tryThem(screen);
  const runId = stored.records[0]!.index.runId;
  const allocateRunId = vi.spyOn(await import('@/platform/randomUUID'), 'randomUUID').mockReturnValueOnce(runId);
  try {
    await tryThem(screen);
    expect(starts()[0]?.runId).toBe(runId);
    expect(actions.calls.some(call => call.actionId === 'workflow.run.invocations.list' && call.input.runId === runId)).toBe(true);
  } finally { allocateRunId.mockRestore(); }
}

it('leaves a failed Agent invocation without a check observation untried', async () => {
  actions.answer = saidAnswer;
  const { screen } = await open([{ ...TESTER, report: SAID }], CHECKOUT, 'save');
  await screen.pressByTestIdAsync('review-test:decide-check:save-2:agent');
  const stored = await storedAgentRows('execution failure');
  stands['Saving a filter'] = { state: 'failed', at: 'check_2', code: 'workflow_failed', stored };
  try {
    await tryStoredAgentRows(screen, stored);
    expect(screen.findHostByTestId('review-test:save')).toBeNull();
    expect(screen.findHostByTestId('review-test:not-tried:save')).not.toBeNull();
    await screen.pressByTestIdAsync('review-test:save-anyway');
    await vi.waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]!.definition).toEqual({
      ...(starts()[0]!.source as { definition: WorkflowDefinitionV1 }).definition,
      savedFrom: expect.objectContaining({ reviewId: 'review' }),
    });
    expect(writes()[0]!.definition).not.toHaveProperty('reviewTrial');
  } finally { await screen.unmount(); }
});

it.each([false, true])('saves an Agent check after observing whether the Review expectation holds (met: %s)', async met => {
  actions.answer = saidAnswer;
  const { screen } = await open([{ ...TESTER, report: SAID }], CHECKOUT, 'save');
  expect(screen.getTextContent()).toContain(t('reviewTests.needsDecision', { count: 1 }));
  expect(screen.getTextContent()).toContain(t('reviewTests.whyCheck'));
  await screen.pressByTestIdAsync('review-test:decide-check:save-2:agent');
  expect(screen.getTextContent()).toContain(t('reviewTests.agentChecks'));
  const check = { expected: 'The filter is listed', observed: met ? 'Saved filter' : 'No filters' };
  const stored = await storedAgentRows(met ? 'positive' : 'negative');
  stands['Saving a filter'] = met ? { state: 'succeeded', checkAt: 'check_2', check, stored }
    : { state: 'failed', at: 'check_2', code: 'browser_check_not_met', check, stored };
  await tryStoredAgentRows(screen, stored);
  expect(screen.getTextContent()).toContain(met ? 'Both steps worked' : t('reviewTests.failsLikeReview', { step: 2 }));
  if (!met) expect(screen.getTextContent()).toContain(check.observed);
  await screen.pressByTestIdAsync('review-test:save');
  await vi.waitFor(() => expect(writes()).toHaveLength(1));
  const definition = writes()[0]!.definition as WorkflowDefinitionV1;
  expect(definition.blocks.map(block => block.id)).toEqual(['open_app', 'step_1', 'step_2', 'check_2']);
  expect(definition.blocks.at(-1)).toMatchObject({ kind: 'step', document: { text: expect.stringContaining('The filter is listed') } });
  await screen.unmount();
});

it('saves after the recorded Browser check observes the expected result', async () => {
  stands['Renaming keeps the filter’s results'] = { state: 'succeeded', checkAt: 'See the results', check: { expected: '6 transactions', observed: '6 transactions' } };
  const { screen } = await open([TESTER], CHECKOUT, 'rename');
  try {
    await tryThem(screen);
    await screen.pressByTestIdAsync('review-test:save');
    await vi.waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]!.definition).not.toHaveProperty('reviewTrial');
  } finally { await screen.unmount(); }
});

it('doesn’t promise that the test fails when nobody checks what went wrong', async () => {
  actions.answer = saidAnswer;
  const { screen } = await open([{ ...TESTER, report: SAID }]);
  await screen.pressByTestIdAsync('review-test:select:save');
  await screen.pressByTestIdAsync('review-test:expand:save');
  const promise = t('reviewTests.failsNow');
  expect(screen.getTextContent()).not.toContain(promise);
  await screen.pressByTestIdAsync('review-test:decide-check:save-2:keep');
  expect(screen.getTextContent()).toContain(t('reviewTests.notChecked'));
  expect(screen.getTextContent()).not.toContain(promise);
  await screen.pressByTestIdAsync('review-test:redecide:save-2');
  await screen.pressByTestIdAsync('review-test:decide-check:save-2:agent');
  expect(screen.getTextContent()).toContain(promise);
  await screen.unmount();
});

/** What the tester's own Session still says about a call. */
const foundAgain = (kind: string, payload: JsonObject): ReviewCapturedRequest => {
  const request = BrowserAutomationActionRequestV1Schema.parse(recorded(kind, payload));
  return { request, operand: readReviewReplayOperand(request) ?? null };
};
const TYPED = step('rename', 'rename-1', 'Enter the new name', [{ requestId: 'typed', actionId: 'browser.automation.type', status: 'succeeded', withheldOperand: { protection: 'unobserved' } }]);
const TYPED_REPORT = { ...REPORT, steps: [TYPED, REPORT.steps[3]!] };
/** The capture finds the text in the tester's Session. */
const foundAnswer = (actionId: string, input: Record<string, unknown>) => actionId !== 'workflow.definition.capture' ? home(actionId, input, TYPED_REPORT)
  : { ok: true, result: captureWorkflowReviewV1(input as Parameters<typeof captureWorkflowReviewV1>[0], TYPED_REPORT,
    new Map([[TYPED.actions[0]!, foundAgain('type', { locator: 'label=Name', text: 'AC/DC? 100%' })]])) };

it('shows the exact text that goes into the file before it does, and takes it out when the person says so', async () => {
  actions.answer = foundAnswer;
  const { screen } = await open([{ ...TESTER, report: TYPED_REPORT }], CHECKOUT, 'rename');
  expect(screen.findHostByTestId('review-test:text:rename-1')?.props.children).toBe('AC/DC? 100%');
  const definition = async () => {
    await saveTried(screen);
    await vi.waitFor(() => expect(writes()).toHaveLength(1));
    return JSON.stringify(writes()[0]!.definition);
  };
  await screen.pressByTestIdAsync('review-test:redecide:rename-1');
  await screen.pressByTestIdAsync('review-test:decide:rename-1:secret');
  expect(screen.findHostByTestId('review-test:text:rename-1')).toBeNull();
  const written = await definition();
  expect(written).not.toContain('AC/DC');
  expect(written).toContain('savedSecretReference');
  await screen.unmount();
});

it('shows a text that stays in the test when a Saved Secret stands in for another one of the step', async () => {
  const both = { ...TYPED, actions: [act_('type', { locator: 'label=Team', text: 'Northwind' }), TYPED.actions[0]!] };
  actions.answer = (actionId, input) => home(actionId, input, { ...REPORT, steps: [both, REPORT.steps[3]!] });
  const { screen } = await open([{ ...TESTER, report: { ...REPORT, steps: [both, REPORT.steps[3]!] } }], CHECKOUT, 'rename');
  await screen.pressByTestIdAsync('review-test:decide:rename-1:secret');
  expect(screen.findHostByTestId('review-test:text:rename-1')?.props.children).toBe('Northwind');
  await screen.unmount();
});

it('writes a kept text exactly as the sheet showed it', () => {
  const draft = readDraft(TYPED, new Map([[TYPED.actions[0]!, foundAgain('type', { locator: 'label=Name', text: 'AC/DC? 100%' })]]));
  const { definition } = buildReviewTest({ definition: draft.definition!, steps: readReviewTestSteps(draft, [TYPED]), decisions: {}, address: '', agentId: null });
  expect(definition.inputs).toContainEqual(expect.objectContaining({ required: false, default: 'AC/DC? 100%' }));
  expect(validateWorkflowDefinition(definition).issues.filter(issue => issue.severity === 'error')).toEqual([]);
});

it('names the tester’s Agent for a later repair, while no step of the test asks an Agent', () => {
  const draft = readDraft(TYPED, new Map([[TYPED.actions[0]!, foundAgain('type', { locator: 'label=Name', text: 'Ada' })]]));
  const build = (agentId: 'codex' | null) => buildReviewTest({ definition: draft.definition!, steps: readReviewTestSteps(draft, [TYPED]),
    decisions: {}, address: '', agentId }).definition;
  expect(build('codex').defaults.agentTarget).toMatchObject({ kind: 'agent', identity: { localId: 'codex' } });
  expect(build('codex').blocks.map(block => block.kind)).not.toContain('step');
  expect(validateWorkflowDefinition(build('codex')).issues.filter(issue => issue.severity === 'error')).toEqual([]);
  expect(build(null).defaults).not.toHaveProperty('agentTarget');
});

const PIN_KEYS = [...'7391'];
const PIN = (protection: 'protected' | 'unobserved') => step('sign-in', 'pin', 'Enter the PIN', [...PIN_KEYS.map((key, index) => ({ requestId: `key-${index}`, actionId: 'browser.automation.press', status: 'succeeded' as const,
  withheldOperand: { protection } })), act_('press', { key: 'Enter' }), sees('Invoices')]);

it.each([
  ['read again', 'unobserved', true, null],
  ['not read again', 'unobserved', false, 'agent'],
  ['pressed in a protected field', 'protected', false, 'secret'],
] as const)('takes a PIN pressed key by key as one text and one secret when it was %s', (_, protection, found, open) => {
  const pin = PIN(protection);
  const draft = readDraft(pin, found ? new Map(PIN_KEYS.map((key, index) => [pin.actions[index]!, foundAgain('press', { key })])) : undefined);
  const steps = readReviewTestSteps(draft, [pin]);
  expect(steps[0]).toMatchObject({ open, takesSecret: true });
  expect(steps[0]!.texts.filter(text => text.does === 'types').map(text => [text.value, text.continues])).toEqual(found ? [['7', false], ['3', true], ['9', true], ['1', true]] : []);
  const { definition } = buildReviewTest({ definition: draft.definition!, steps, decisions: { pin: 'secret' }, address: '', agentId: null });
  expect(definition.inputs.filter(item => item.inputType).map(item => item.name)).toEqual(['saved_secret', 'agent']);
  expect(definition.blocks.slice(1).map(block => block.kind === 'action' ? block.actionId : block.kind)).toEqual(['step', 'browser.automation.press', 'browser.automation.check']);
  expect(JSON.stringify(definition)).not.toContain('operand');
  expect(validateWorkflowDefinition(definition).issues.filter(issue => issue.severity === 'error')).toEqual([]);
  if (!found) return;
  const kept = buildReviewTest({ definition: draft.definition!, steps, decisions: {}, address: '', agentId: null }).definition;
  expect(kept.inputs.flatMap(item => item.name.endsWith('_operand') ? [item.default] : [])).toEqual(PIN_KEYS);
});

it('keeps a known protected field as one Browser Action and preselects only the saved input reference', () => {
  const pin = PIN('protected');
  const located = { ...pin, actions: pin.actions.map((action, index) => index < PIN_KEYS.length
    ? { ...action, withheldOperand: { protection: 'protected' as const, locator: '#pin' } }
    : action) };
  const draft = readDraft(located);
  const steps = readReviewTestSteps(draft, [located]);
  const { definition } = buildReviewTest({ definition: draft.definition!, steps,
    decisions: { pin: 'secret' }, address: '', agentId: null });
  expect(definition.blocks.slice(1).map(block => block.kind === 'action' ? block.actionId : block.kind))
    .toEqual(['browser.automation.secret.fill', 'browser.automation.press', 'browser.automation.check']);
  expect(definition.blocks[1]).toMatchObject({ input: {
    locator: { kind: 'literal', value: '#pin' }, savedSecretReference: { kind: 'input' },
  } });
  expect(JSON.stringify(definition)).not.toContain('withheldOperand');
  expect(validateWorkflowDefinition(definition).issues.filter(issue => issue.severity === 'error')).toEqual([]);
});

it.each([
  ['the key Space', [' '], 'Space'],
  ['Space among other keys', ['7', ' ', ' ', '1'], '7 Space × 2 1'],
  ['a text of only spaces', '   ', 'Space × 3'],
  ['an empty text', '', 'No text'],
  ['a text of only a line break', '\n', '↵'],
  ['a text with spaces in it', 'Dinners out', 'Dinners out'],
] as const)('never shows a blank for what the test types: %s', async (_, entered, shown) => {
  const kind = typeof entered === 'string' ? 'type' : 'press';
  const texts: readonly string[] = typeof entered === 'string' ? [entered] : entered;
  const typed = step('rename', 'rename-1', 'Fill the field', texts.map((_text, index) => ({ requestId: `entry-${index}`, actionId: `browser.automation.${kind}`, status: 'succeeded' as const,
    withheldOperand: { protection: 'unobserved' as const } })));
  const report = { ...REPORT, steps: [typed, REPORT.steps[3]!] };
  actions.answer = (actionId, input) => actionId !== 'workflow.definition.capture' ? home(actionId, input, report)
    : { ok: true, result: captureWorkflowReviewV1(input as Parameters<typeof captureWorkflowReviewV1>[0], report,
      new Map(texts.map((text, index) => [typed.actions[index]!, foundAgain(kind, kind === 'type' ? { locator: 'label=Name', text } : { key: text })]))) };
  const { screen } = await open([{ ...TESTER, report }], CHECKOUT, 'rename');
  expect(screen.getTextContent().replace(/\s+/g, ' ')).toContain(`${t('reviewTests.types')} ${shown} `);
  await screen.unmount();
});

it('keeps the selected references of protected fields from the latest trial through Save', async () => {
  const pin = PIN('protected');
  const protectedStep = (stepId: string, title: string, locator: string) => ({
    ...pin, scenarioId: 'sign-in', stepId, title,
    actions: pin.actions.map((action, index) => index < PIN_KEYS.length
      ? { ...action, requestId: `${stepId}-${index}`, withheldOperand: { protection: 'protected' as const, locator } }
      : action),
  });
  const report = { ...REPORT, steps: [protectedStep('password', 'Enter password', '#password'),
    protectedStep('pin', 'Enter PIN', '#pin')] };
  const first = { ref: formatSharedSavedSecretRefV1('first-password-fixture'), resourceRevision: 4 };
  const secret = { ref: formatSharedSavedSecretRefV1('second-password-fixture'), resourceRevision: 5 };
  const other = { ref: formatSharedSavedSecretRefV1('pin-fixture'), resourceRevision: 7 };
  actions.answer = (actionId, input) => home(actionId, input, report);
  const { screen } = await open([{ ...TESTER, report }], CHECKOUT, 'sign-in');
  await screen.pressByTestIdAsync('review-test:decide:password:secret');
  await screen.pressByTestIdAsync('review-test:decide:pin:secret');
  await answerStartForm(screen, { saved_secret: first, saved_secret_2: other });
  await answerStartForm(screen, { saved_secret: secret, saved_secret_2: other }, undefined, 'review-test:again');
  expect(starts().map(input => (input.inputs as Record<string, unknown>).saved_secret)).toEqual([first, secret]);
  await screen.pressByTestIdAsync('review-test:save');
  await vi.waitFor(() => expect(writes()).toHaveLength(1));
  const saved = writes()[0]!.definition as WorkflowDefinitionV1;
  expect(saved.inputs.filter(item => item.inputType && 'hostType' in item.inputType && item.inputType.hostType === 'savedSecretReference'))
    .toMatchObject([{ name: 'saved_secret', default: secret }, { name: 'saved_secret_2', default: other }]);
  expect(saved.blocks.filter(block => block.kind === 'action' && block.actionId === BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1))
    .toMatchObject([{ input: { locator: { kind: 'literal', value: '#password' }, savedSecretReference: { kind: 'input', name: 'saved_secret' } } },
      { input: { locator: { kind: 'literal', value: '#pin' }, savedSecretReference: { kind: 'input', name: 'saved_secret_2' } } }]);
  expect(JSON.stringify(saved)).not.toContain('withheldOperand');
  await screen.unmount();
});

it('asks what stands in for a protected field, and for a text that can’t be read again', () => {
  const read = (protection: 'protected' | 'unobserved') => {
    const typed = { ...TYPED, actions: [{ ...TYPED.actions[0]!, withheldOperand: { protection } }] };
    return readReviewTestSteps(readDraft(typed), [typed])[0]!;
  };
  expect(read('protected')).toMatchObject({ open: 'secret', why: 'protected', takesSecret: true, texts: [] });
  expect(read('unobserved')).toMatchObject({ open: 'agent', why: 'unreadable', takesSecret: true, texts: [] });
});

it.each([
  { name: 'reopens a test saved in the only checkout', destination: 'A', single: true, reads: ['A'], opens: 'A' },
  { name: 'reopens a test saved in checkout B', destination: 'B', reads: ['A', 'B'], opens: 'B' },
  { name: 'uses the save answer from B in the open report', destination: 'B', immediate: true, reads: ['A', 'B'], opens: 'B' },
  { name: 'finds checkout B after checkout A refuses the read', destination: 'B', unreadable: true, reads: ['A', 'B'], opens: 'B' },
  { name: 'ignores the offline checkout', destination: 'B', offline: true, reads: ['A'] },
  { name: 'prefers checkout A when both have a test', destination: 'B', duplicate: true, reads: ['A'], opens: 'A' },
  { name: 'ignores the same test in a different Project', destination: 'B', unrelated: true, reads: ['A'] },
  { name: 'ignores the test when another Account opens the report', destination: 'B', otherAccount: true, reads: [] },
  { name: 'continues past an unreadable secondary checkout', destination: 'B', three: true, reads: ['A', 'C', 'B'], opens: 'B' },
  { name: 'stops after the third of ten and reads only A on return', destination: 'B', ten: true, reads: ['A', 'C', 'B'], opens: 'B' },
] as const)('K3b $name', async (scenario) => {
  const { mkdtemp, mkdir, readFile, readdir, rm, writeFile } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
  const { serializeWorkflowDocumentYamlV1, parseWorkflowDocumentYamlIngressV1 } = await import('@happier-dev/protocol/workflows/workflowDocumentV1');
  const { ReviewTryItReport } = await import('../tryIt/ReviewTryItReport');
  const root = await mkdtemp(join(tmpdir(), 'happier-k3b-'));
  const checkoutA = { ...CHECKOUT, directory: join(root, 'a') };
  const checkoutB = { machineId: 'desktop', directory: join(root, 'b') };
  const projectA = { ...PROJECT, rootPath: checkoutA.directory };
  const projectB = { ...projectA, id: 'ledger-secondary', projectKey: projectA.id, machineId: checkoutB.machineId, rootPath: checkoutB.directory };
  const sameComputer = { ...projectA, id: 'ledger-third', projectKey: projectA.id, rootPath: join(root, 'c') };
  const extras = 'ten' in scenario ? [sameComputer, ...Array.from({ length: 7 }, (_, index) => ({
    ...projectB, id: `ledger-extra-${index}`, rootPath: join(root, `extra-${index}`),
  }))] : 'three' in scenario ? [sameComputer] : [];
  const workspaces = 'single' in scenario ? [projectA] : [projectA, projectB, ...extras];
  const selected = scenario.destination === 'A' ? projectA : projectB;
  const expected = 'opens' in scenario ? scenario.opens === 'A' ? projectA : projectB : null;
  const report = { ...REPORT, scenarios: REPORT.scenarios.filter(row => row.scenarioId === 'save'), steps: REPORT.steps.filter(row => row.scenarioId === 'save') };
  const testers = [{ ...TESTER, report }];
  const relativeDirectory = '.happier/workflows';
  const catalogReads: string[] = [];
  const expectedReads = scenario.reads.map(label => ({ A: projectA, B: projectB, C: sameComputer }[label].id));
  let writtenPath = '';
  const onOpenTest = vi.fn();
  const onKeepTest = vi.fn<(onSaved: NonNullable<React.ComponentProps<typeof ReviewTestSheet>['onSaved']>) => void>();
  const savedTests = { reviewId: 'review', roundOrdinal: 1, roundStartedAt: 1, checkout: checkoutA };
  let reportLifetime = lifetime;
  const { useReviewSavedTestDelivery } = await import('./ReviewSavedTests');
  function Page({ isActive, showsReport }: { isActive: boolean; showsReport: boolean }) {
    const saved = useReviewSavedTestDelivery({ source: savedTests, lifetime: reportLifetime, isActive });
    return <>{showsReport && <ReviewTryItReport title="Ledger" testers={testers} focus={null} findings={[]} code={null}
      isActive={isActive} lifetime={reportLifetime} onDecide={vi.fn()} onOpenFinding={vi.fn()} onClose={vi.fn()}
      savedTests={saved.tests} onDrawn={saved.onDrawn} onOpenTest={onOpenTest} onKeepTest={() => onKeepTest(saved.onSaved)} />}
      {saved.reader}</>;
  }
  const page = (isActive: boolean, showsReport = true) => <Page isActive={isActive} showsReport={showsReport} />;
  let opened: Screen | undefined;
  try {
    await Promise.all([projectA, projectB, ...extras].map(project => mkdir(join(project.rootPath, relativeDirectory), { recursive: true })));
    getStorage().getState().clearProjectAccountRowsScope();
    applyProjectAccountRowsFixture(getStorage(), { workspaceRefs: workspaces });
    getStorage().getState().applyMachines([checkoutA, checkoutB].map((checkout) => createAnsweredMachineFixture({
      id: checkout.machineId, active: checkout === checkoutA || !('offline' in scenario), activeAt: Date.now(),
    })), true, { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
    actions.answer = async (actionId, input) => {
      const project = actions.calls.at(-1)?.project as { directory: string; workspaceRefId: string } | undefined;
      if (actionId === 'workflow.definition.update') {
        expect(project).toMatchObject({ directory: selected.rootPath, workspaceRefId: selected.id });
        const saved = savedAnswer(input);
        writtenPath = saved.result.path;
        const yaml = await serializeWorkflowDocumentYamlV1({ kind: 'happier.workflow', version: 1, title: input.title, definition: input.definition });
        await writeFile(join(project!.directory, writtenPath), yaml, { flag: 'wx' });
        return { ...saved, result: { ...saved.result, digest: sha256(yaml) } };
      }
      if (actionId !== 'workflow.definition.list') return home(actionId, input, report);
      if (!input.repositoryOnly) return { ok: true, result: { definitions: [] } };
      expect(project).toBeDefined();
      catalogReads.push(project!.workspaceRefId);
      if ((project!.workspaceRefId === projectA.id && 'unreadable' in scenario)
          || (project!.workspaceRefId === sameComputer.id && 'three' in scenario)) {
        return { ok: false, error: 'Permission denied', errorCode: 'permission_denied' };
      }
      const rows = await Promise.all((await readdir(join(project!.directory, relativeDirectory))).map(async name => {
        const path = `${relativeDirectory}/${name}`;
        const yaml = await readFile(join(project!.directory, path), 'utf8');
        const parsed = await parseWorkflowDocumentYamlIngressV1(yaml);
        if (!parsed.ok) throw new Error(parsed.code);
        return { workflow: `repo:${path}`, path, status: 'available', title: parsed.document.title, digest: sha256(yaml),
          consent: 'trusted', savedFrom: parsed.document.definition.savedFrom };
      }));
      return { ok: true, result: { definitions: [], repoWorkflows: rows } };
    };
    const onClose = vi.fn();
    if ('immediate' in scenario) {
      opened = await renderScreen(page(true));
      await vi.waitFor(() => expect(catalogReads[0]).toBe(projectA.id));
      await opened.pressByTestIdAsync('review-try-it:keep-test');
      await vi.waitFor(() => expect(catalogReads).toEqual(expectedReads));
    }
    const sheet = await renderScreen(<ReviewTestSheet reviewId="review" roundOrdinal={1} testers={testers} checkout={checkoutA}
      lifetime={lifetime} onClose={onClose} onlyKey="save" onSaved={onKeepTest.mock.calls[0]?.[0]} />);
    await vi.waitFor(() => expect(sheet.findHostByTestId('review-test:loading')).toBeNull());
    try {
      if (scenario.destination === 'B') {
        await sheet.pressByTestIdAsync('review-test:change-checkout');
        await act(async () => sheet.findByType(WorkflowProjectTargetControl).props.onChange(checkoutB));
      }
      await keep(sheet);
      await sheet.pressByTestIdAsync('review-test:done');
      expect(onClose).toHaveBeenCalledOnce();
    } finally { await sheet.unmount(); }
    const yaml = await readFile(join(selected.rootPath, writtenPath), 'utf8');
    expect(await parseWorkflowDocumentYamlIngressV1(yaml)).toMatchObject({ ok: true, document: { definition: { savedFrom: { reviewId: 'review' } } } });
    expect(await readdir(join((scenario.destination === 'A' ? projectB : projectA).rootPath, relativeDirectory))).toEqual([]);
    if ('duplicate' in scenario) await writeFile(join(projectA.rootPath, writtenPath), yaml, { flag: 'wx' });
    if ('unrelated' in scenario) applyProjectAccountRowsFixture(getStorage(), { workspaceRefs: [projectA, { ...projectB, projectKey: projectB.id }] });
    if ('otherAccount' in scenario) getStorage().setState({ profileScope: { ...scope, accountId: 'bob' } });

    if (opened) {
      await vi.waitFor(() => expect(opened!.findHostByTestId('review-try-it:open-test')).not.toBeNull());
      await opened.pressByTestIdAsync('review-try-it:open-test');
      expect(onOpenTest).toHaveBeenCalledWith({ pathname: '/workflows/new',
        params: { serverId: 'home', projectSourceId: projectB.id, workflow: `repo:${writtenPath}` } });
      expect(catalogReads).toEqual(expectedReads);
      return;
    }

    reportLifetime = captureActiveServerAccountScopeLifetime()!;
    const reopened = await renderScreen(page(false));
    try {
      expect(catalogReads).toEqual([]);
      await reopened.update(page(true));
      if (expected) {
        await vi.waitFor(() => expect(reopened.findHostByTestId('review-try-it:open-test'), 'The reopened report should open the stored test').not.toBeNull());
        expect(reopened.getTextContent()).toContain(t('reviewTests.saved', { count: 1 }));
        await reopened.pressByTestIdAsync('review-try-it:open-test');
        expect(onOpenTest).toHaveBeenCalledWith({ pathname: '/workflows/new',
          params: { serverId: 'home', projectSourceId: expected.id, workflow: `repo:${writtenPath}` } });
      } else {
        await vi.waitFor(() => expect(catalogReads).toEqual(expectedReads));
        expect(reopened.findHostByTestId('review-try-it:open-test')).toBeNull();
        expect(reopened.findHostByTestId('review-try-it:keep-test')).not.toBeNull();
        expect(reopened.getTextContent()).not.toContain('Permission denied');
      }
      expect(catalogReads).toEqual(expectedReads);
      await reopened.update(page(false, false));
      expect(reopened.findHostByTestId('review-try-it')).toBeNull();
      expect(catalogReads).toEqual(expectedReads);
      await reopened.update(page(true));
      const returnReads = expectedReads.length ? [...expectedReads, projectA.id] : expectedReads;
      await vi.waitFor(() => expect(catalogReads).toEqual(returnReads));
      if (expected) expect(reopened.findHostByTestId('review-try-it:open-test')).not.toBeNull();
    } finally { await reopened.unmount(); }
  } finally {
    await opened?.unmount();
    getStorage().getState().clearProjectAccountRowsScope();
    await rm(root, { recursive: true, force: true });
  }
});
