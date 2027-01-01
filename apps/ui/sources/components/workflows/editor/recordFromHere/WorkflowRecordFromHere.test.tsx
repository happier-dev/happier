// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { findWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { WorkflowProgressEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowBlock, WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';

import { DEFINITION, literal } from './recordFromHere.testHelpers';
import { simulatePage } from './simulatedPage.testHelpers';

const machine = vi.hoisted(() => ({
  /** The size somebody gave the page. A test without one leaves the page at its own, and the computer names none. */
  appliedSize: null as { width: number; height: number; deviceScaleFactor: number } | null,
  calls: [] as { actionId: string; input: Record<string, unknown> }[],
  answer: async (_actionId: string, _input: Record<string, unknown>): Promise<unknown> => undefined }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
// The Action client: everything behind it runs on the Home or the Machine.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => ({
  ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
  createFrontDoorActionExecute: () => {
    const execute = async (actionId: string, input: Record<string, unknown>) => { machine.calls.push({ actionId, input }); return machine.answer(actionId, input); };
    return Object.assign(execute, { confirmed: execute });
  },
}));
// The live picture comes over the network from the Machine.
vi.mock('@/components/browser/streamed/useBrowserStreamedSurfaceRuntime', () => ({
  useBrowserStreamedSurfaceRuntime: ({ browserSessionId, enabled, view, onBrowserEvent }: {
    browserSessionId: string; enabled: boolean; view: unknown; onBrowserEvent: (event: unknown) => void;
  }) => {
    React.useEffect(() => {
      if (!enabled) return;
      const opened = machine.calls.filter(call => call.actionId === 'workflow.run.start').at(-1)!.input.source as { definition: WorkflowDefinitionV1 };
      const viewId = JSON.stringify(opened).match(/"viewId":\{"kind":"literal","value":"([^"]+)"/)![1]!;
      onBrowserEvent({ v: 1, kind: 'viewOpened', eventId: 'opened', browserSessionId, viewId, occurredAt: 1, platform: 'web', adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface',
        target: { kind: 'externalUrl', targetId: 'app-under-test', url: 'http://localhost:5173/' }, adapterCapabilities: buildBrowserAdapterCapabilities({ adapterKind: 'chromiumSidecar', supportedRenderEngines: ['streamedSurface'], supportedTargetKinds: ['externalUrl'] } as never) });
    }, [browserSessionId, enabled, onBrowserEvent]);
    return !enabled || !view ? null : { machineName: 'NLDW4', playerState: { phase: 'playing', activeRenderer: 'image', lastFrameUrl: 'data:image/png;base64,AA==', lastFrameAtMs: 1 },
      input: { sourceId: 'source', streamId: 'stream', send: () => {}, ...(machine.appliedSize ? { viewport: machine.appliedSize } : {}) } };
  },
}));

const { buildBrowserAdapterCapabilities } = await import('@/sync/domains/browser/adapters/capabilities');
const { BrowserStreamedTarget } = await import('@/components/browser/adapters/BrowserStreamedTarget');
const { WorkflowRecordFromHere } = await import('./WorkflowRecordFromHere');
const { WorkflowStepIoOverlay } = await import('../stepIo/WorkflowStepIoOverlay');
const { createWorkflowEditorReadable } = await import('../workflowEditorDraftStore');
const { buildWorkflowEditorDraftFromDefinition } = await import('@/sync/domains/workflows/workflowAuthoring');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { sync } = await import('@/sync/syncEngine');
const { t } = await import('@/text');

const PROJECT = { machineId: 'laptop', directory: '/work/ledger' };
let lifetime: ServerAccountScopeLifetime;
/** The step the prefix stops at, or `null` when it gets through. */
let stopsAt: string | null = null;
let refuses = false;
let browser: ReturnType<typeof simulatePage>;
const runs = new Map<string, WorkflowDefinitionV1>();

function summary(id: string) {
  const state = stopsAt === null ? 'succeeded' : 'failed';
  return createWorkflowRunSummaryFixture({ id, origin: { kind: 'direct' }, state, revision: 1, workflowCustodyState: 'settled', availability: { pause: false, cancel: false }, errorCode: stopsAt === null ? null : 'workflow_failed' });
}
function invocations(runId: string) {
  const rows: { index: ReturnType<typeof createWorkflowInvocationIndexFixture>; progress: unknown }[] = [];
  const add = (id: string, parent: string | null, blockId: string, blockKind: string, failed: boolean) => rows.push({
    index: createWorkflowInvocationIndexFixture({ id, runId, parentRecordId: parent, sequence: String(rows.length), memberOrdinal: String(rows.filter(row => row.index.parentRecordId === parent).length),
      lifecycle: failed ? 'failed' : 'completed', createdAt: '2026-12-29T10:00:00.000Z', updatedAt: '2026-12-29T10:00:01.500Z' }),
    progress: WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', invocationPath: { blockId, scope: [] }, blockKind, attempt: '0', logicalInvocationRecordId: id,
      timing: { startedAt: '2026-12-29T10:00:00.000Z' } }) });
  add(`${runId}-root`, null, '$root', 'root', stopsAt !== null);
  let over = false;
  const walk = (blocks: readonly WorkflowBlock[], parent: string) => blocks.forEach(block => {
    if (over) return;
    over = block.id === stopsAt;
    add(`${runId}-${block.id}`, parent, block.id, block.kind, over);
    if (block.kind === 'group') walk(block.body, `${runId}-${block.id}`);
  });
  walk(runs.get(runId)!.blocks, `${runId}-root`);
  return rows;
}

beforeEach(() => {
  machine.calls = []; machine.appliedSize = null; runs.clear(); stopsAt = null; refuses = false; browser = simulatePage();
  machine.answer = async (actionId, input) => {
    const runId = String(input.runId);
    switch (actionId) {
      case 'workflow.run.start': {
        if (refuses) return { ok: false, error: 'machine_offline', errorCode: 'machine_offline' };
        runs.set(runId, (input.source as { definition: WorkflowDefinitionV1 }).definition);
        return { ok: true, result: { run: summary(runId), admission: 'created' } };
      }
      case 'workflow.run.invocations.list': {
        const rows = invocations(runId);
        return { ok: true, result: { invocations: rows.map(({ index }) => index), parentRevision: 1, ...(input.includeContent ? { invocationDetails: rows.map(row => ({ ...row, parentRevision: 1 })) } : {}) } };
      }
      case 'browser.view.close': return { ok: true, result: {} };
      default: return browser.execute(actionId, input);
    }
  };
  vi.spyOn(sync, 'acquireAccountInventories').mockReturnValue(() => {});
  getStorage().setState({ profileScope: { serverId: 'home', accountId: 'alice' } });
  publishAppliedActiveServerSnapshot({ ...getActiveServerSnapshot(), serverId: 'home' }, true);
  applyProjectAccountRowsFixture(getStorage(), { workspaceRefs: [{ id: 'ledger', serverId: 'home', machineId: 'laptop', rootPath: '/work/ledger', createdAtMs: 1 }] });
  lifetime = captureActiveServerAccountScopeLifetime()!;
});
afterEach(standardCleanup);

const draftOf = (change: Partial<WorkflowEditorDraft> = {}): WorkflowEditorDraft =>
  ({ ...buildWorkflowEditorDraftFromDefinition({ draftId: 'draft', name: 'Renaming', definition: { ...DEFINITION, inputs: [{ ...DEFINITION.inputs[0]!, default: 'http://localhost:5173/' }] } }), ...change });
async function record(compact = false) {
  const store = createWorkflowEditorReadable<WorkflowEditorDraft>(draftOf());
  const onKept = vi.fn(); const onCancel = vi.fn();
  const onChange = vi.fn((next: WorkflowEditorDraft) => { store.set(next); });
  const screen = await renderScreen(<WorkflowRecordFromHere draftStore={store} blockId="second" project={PROJECT} lifetime={lifetime} compact={compact} topInsetPx={0}
    onChange={onChange} onCancel={onCancel} onKept={onKept} leaveRef={{ current: null }} testID="rec" />);
  const press = (x: number, picture = { width: 780, height: 493 }) => act(async () => { await screen.root.findByType(BrowserStreamedTarget).props.onPagePress!({ x, y: 5 }, picture); });
  return { screen, store, onKept, onCancel, onChange, press };
}
const closed = () => machine.calls.filter(({ actionId }) => actionId === 'browser.view.close');
const names = (draft: WorkflowEditorDraft) => draft.blocks.map(({ name }) => name);

it('runs the steps up to the chosen one, records a click and a check, and adds them after it when they are kept', async () => {
  const { screen, store, onChange, onKept, press } = await record();
  await vi.waitFor(() => expect(screen.findHostByTestId('rec-hint')).not.toBeNull());
  expect([...runs.values()][0]!.blocks.map(({ id }) => id)).toEqual(['open_app', 'first', 'second']);
  expect(screen.getTextContent()).toContain(t('recordFromHere.recording'));

  browser.page.onTap = () => { browser.page.lines = [...browser.page.lines, 'Dinners out']; };
  await press(10);
  await vi.waitFor(() => expect(screen.getTextContent()).toContain('Click “Save”'));
  // Nothing of it is in the test yet.
  expect(onChange).not.toHaveBeenCalled();
  await press(10);
  await screen.pressByTestIdAsync('rec-keep');
  await vi.waitFor(() => expect(onKept).toHaveBeenCalled());
  expect(names(store.get())).toEqual(['Open the app', 'Rename', 'Save', 'Click “Save”', 'Click “Save”', 'Close']);
  expect(closed()).toHaveLength(0);
  await screen.unmount();
  const page = runs.values().next().value!.blocks[1] as Extract<WorkflowBlock, { kind: 'action' }>;
  expect(closed().map(({ input }) => literal(input.viewId as string))).toEqual([page.input.viewId]);
});

it('finds what was pressed when the picture is smaller than the size the page was given', async () => {
  machine.appliedSize = { width: 1360, height: 820, deviceScaleFactor: 3 };
  const { screen, store, onKept, press } = await record();
  await vi.waitFor(() => expect(screen.findHostByTestId('rec-hint')).not.toBeNull());
  await press(5, { width: 680, height: 410 });
  await vi.waitFor(() => expect(screen.getTextContent()).toContain('Click “Save”'));
  await screen.pressByTestIdAsync('rec-keep');
  await vi.waitFor(() => expect(onKept).toHaveBeenCalled());
  expect(store.get().inputs).toContainEqual({
    name: 'browser_size', valueType: 'json', required: false, default: { kind: 'custom', width: 1360, height: 820 },
  });
  expect(findWorkflowBlock(store.get(), 'open_page')).toMatchObject({ input: { emulation: { kind: 'input', name: 'browser_size' } } });
  await screen.unmount();
});

it.each([['on the picture for a mouse', false], ['beside it for a finger, whose control bar covers the picture’s foot', true]] as const)('says it is recording %s', async (_where, finger) => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: finger ? query === '(pointer: coarse)' || query === '(hover: none)' : query === '(pointer: fine)' || query === '(hover: hover)',
    addEventListener: () => {}, removeEventListener: () => {} }));
  try {
    const { screen } = await record(finger);
    await vi.waitFor(() => expect(screen.findHostByTestId('rec-recording')).not.toBeNull());
    const onPicture = screen.findHostByTestId('rec-stage')!.findAll(node => node.props.testID === 'rec-recording').length > 0;
    expect(onPicture).toBe(!finger);
    await screen.unmount();
  } finally { vi.unstubAllGlobals(); }
});

it('names the step the prefix stopped at, records nothing, and can try again', async () => {
  stopsAt = 'second';
  const { screen, onCancel } = await record();
  await vi.waitFor(() => expect(screen.findHostByTestId('rec-stopped')).not.toBeNull());
  expect(screen.getTextContent()).toContain(t('recordFromHere.stoppedAt', { step: 'Save' }));
  expect(screen.root.findAllByType(BrowserStreamedTarget)).toHaveLength(0);
  stopsAt = null;
  await screen.pressByTestIdAsync('rec-again');
  await vi.waitFor(() => expect(screen.findHostByTestId('rec-hint')).not.toBeNull());
  expect(runs.size).toBe(2);
  await screen.pressByTestIdAsync('rec-cancel');
  expect(onCancel).toHaveBeenCalled();
  await screen.unmount();
});

it('says why the steps didn’t start', async () => {
  refuses = true;
  const { screen } = await record();
  await vi.waitFor(() => expect(screen.findHostByTestId('rec-problem')).not.toBeNull());
  expect(screen.getTextContent()).toContain(t('recordFromHere.notStarted'));
  await screen.unmount();
});

it('keeps what was recorded when the step it belongs after was deleted meanwhile', async () => {
  const { screen, store, onChange, onKept, press } = await record(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('rec-hint')).not.toBeNull());
  await press(10);
  await vi.waitFor(() => expect(screen.getTextContent()).toContain('Click “Save”'));
  const before = store.get();
  await act(async () => { store.set({ ...before, blocks: before.blocks.filter(({ id }) => id !== 'second') }); });
  await screen.pressByTestIdAsync('rec-keep');
  expect(screen.findHostByTestId('rec-gone')).not.toBeNull();
  expect([onChange.mock.calls.length, onKept.mock.calls.length]).toEqual([0, 0]);
  await act(async () => { store.set(before); });
  await screen.pressByTestIdAsync('rec-keep');
  expect(names(store.get())).toEqual(['Open the app', 'Rename', 'Save', 'Click “Save”', 'Close']);
  await screen.unmount();
});

it.each([['beside More', false], ['in a phone’s bar', true]] as const)('stands %s on a test’s step, and is off with a reason where a recording can’t follow', async (_where, compact) => {
  const onRecord = vi.fn();
  const open = async (draft: WorkflowEditorDraft) => renderScreen(<WorkflowStepIoOverlay draftStore={createWorkflowEditorReadable(draft)} blockId="second" initialTab="settings"
    onChange={vi.fn()} onInsertPromptValue={vi.fn()} editable compact={compact} anchorRef={{ current: null }} renderStepTab={null} settings={null} runId={null} runChoices={[]} onSelectRun={vi.fn()}
    runDefinition={null} runHistory={{ status: 'idle', invocations: [], pending: false, failure: null, retry: () => {} } as never} runLifetime={null} debugCut={null} canSeedRun={false} pinScope={null}
    recordFromHere={{ hasProject: true, onRecord }} onClose={vi.fn()} testIDPrefix="wf" />);
  const offered = await open(draftOf());
  await offered.pressByTestIdAsync('wf-step-io-record');
  expect(onRecord).toHaveBeenCalledWith('second');
  await offered.unmount();

  const cleans = await open(draftOf({ alwaysAtEnd: [DEFINITION.blocks[1]!] }));
  const off = cleans.findHostByTestId('wf-step-io-record')!.props;
  expect(off['aria-disabled'] ?? off.accessibilityState?.disabled).toBe(true);
  expect(off['aria-description'] ?? off.accessibilityHint).toBe(t('recordFromHere.obstacle.cleanup'));
  await cleans.unmount();
  const ordinary = await open(draftOf({ purpose: undefined }));
  expect(ordinary.findHostByTestId('wf-step-io-record')).toBeNull();
  await ordinary.unmount();
});
