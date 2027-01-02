import { RETURNED_ITEM_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/returnedItemArtifactV1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1, SUBAGENTS_DELEGATE_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationRunCause';
import { WORKFLOW_FINAL_REPORT_RESULT_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { normalizeWorkflowRunResultPreview } from '@/components/workflows/presentation/resultPreview';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';
import { buildReviewStepsWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';
import { REVIEW_IMPROVE_STOP_REASON_V1 } from '@happier-dev/protocol/reviews/reviewApplyV1';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';

import {
  flushHookEffects,
  pressTestInstanceAsync,
  installBrowserClipboardBoundary,
  invokeTestInstanceHandler,
  renderScreen,
  standardCleanup,
  withPopoverWebGlobals,
} from '@/dev/testkit';
import { reportPopoverContentLayout } from '@/dev/testkit/harness/popoverHarness';
import { projectWorkflowInvocationStructure } from './workflowInvocationStructure';
import * as invocationStructure from './workflowInvocationStructure';
import * as flowSlots from '../flow/useWorkflowFlowNodeSlots';
import {
  createWorkflowDefinitionFixture,
  createWorkflowInvocationIndexFixture,
  createWorkflowRunSummaryFixture,
} from '@/dev/testkit/fixtures/workflowRunFixtures';
/**
 * Static on purpose. This module's dependency graph is large and its first
 * load runs to tens of seconds on a loaded host; imported lazily inside
 * `renderContent` that load was charged to whichever case ran first, which
 * could push it past the test timeout and leave every later case asserting
 * against a screen that never mounted. Loading at collection keeps each case's
 * clock for the behaviour it asserts. `vi.mock` is hoisted above this import.
 */
import { WorkflowRunContent } from './WorkflowRunContent';
import { WorkflowAccountLifetimeProvider } from '../workflowAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { buildReviewCommentFixture, storePlainReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { artifactResourceRoute } from '@/utils/url/resourceRoute';
import {
  WorkflowReviewCard,
  type WorkflowReviewDraft,
} from './WorkflowReviewCard';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { PresentedDetailNavigationProvider } from '@/components/appShell/rightSidebar/usePresentedDetailNavigation';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { projectWorkflowRunFailure } from './workflowRunDetailPresentation';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { resolveWorkflowFlowScopedNodeId } from '@/components/workflows/flow/workflowFlowProjection';
// The app entry registers the actual Sync engine before a step opens its transcript.
import '@/sync/syncEngine';
import { getStorage } from '@/sync/domains/state/storageStore';
import { getActiveServerAccountScope, selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import {
  WorkflowMaterializedLeafV1Schema} from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import {
  WORKFLOW_RUN_MACHINE_ENDED_V1,
  WorkflowProgressEnvelopeV1Schema,
} from '@happier-dev/protocol/workflows/workflowProgressV1';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import {
  createSessionFixture,
  createSessionAccessFixture,
} from '@/dev/testkit/fixtures/sessionFixtures';
import { ModalProvider, useModal } from '@/modal';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { Icon } from '@/components/ui/icons/Icon';
import { WorkflowLifecycleStatus } from '@/components/workflows/presentation/WorkflowLifecycleStatus';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { projectReviewRoundReviewers } from '@/components/reviews/reviewRoundReviewers';
import { AppPaneScopeHost } from '@/components/appShell/panes/AppPaneScopeHost';
import { renderPaneMainColumnConsumer } from '@/dev/testkit/harness/paneMainColumnHarness';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

// These Run fixtures do not stream Markdown; keep its external web adapter at the boundary.
vi.mock(
  'react-native-enriched-markdown/lib/module/web/streamingReveal.js',
  () => ({
    splitStreamingRevealTextParts: () => {
      throw new Error(
        'Unexpected vendor Markdown reveal in Run rendering test',
      );
    },
  }),
);

// Hoist the Socket SDK boundary before the static screen import loads runtime consumers.
vi.mock('socket.io-client', async (importOriginal) =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

const virtualizedListState = vi.hoisted(() => ({
  renderItemLimit: 2,
  boundary: null as
    | import('@/dev/testkit/mocks/legendList').CapturingLegendListMockState
    | null,
  get props() {
    return this.boundary?.props ?? null;
  },
  scrollToOffset: vi.fn(),
}));
const viewport = vi.hoisted(() => ({ window: { width: 1200, height: 800 } }));
const themeBoundary = vi.hoisted(() => ({ freshProxy: false }));
const arrivalCosts = vi.hoisted(() => new Map<string, {
  read(): { renders: number; commits: number }; reset(): void;
}>());
const selectionCosts = vi.hoisted(() => new Map<string, {
  read(): { renders: number; commits: number }; reset(): void;
}>());
const retireContents: Array<() => Promise<void>> = [];
let restorePopoverGlobals: (() => void) | null = null;
vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  const native = await createReactNativeWebMock({
    // Responsive owners read Dimensions directly; keep it on the same viewport as the hook.
    Dimensions: { get: () => ({ ...viewport.window, scale: 2, fontScale: 1 }) },
    useWindowDimensions: () => viewport.window,
  });
  const ReactRuntime = await import('react');
  const { createRenderCommitCounter, useRenderCommitCounter } = await import('@/dev/testkit/performance/counts');
  // Count actual row host work while retaining the real Map and Steps producers.
  const View = ReactRuntime.forwardRef<React.ComponentRef<typeof native.View>, React.ComponentProps<typeof native.View>>((props, ref) => {
    const counter = ReactRuntime.useMemo(() => {
      const counter = createRenderCommitCounter();
      if (props.testID) arrivalCosts.set(props.testID, counter);
      return counter;
    }, [props.testID]);
    useRenderCommitCounter(counter);
    return ReactRuntime.createElement(native.View, { ...props, ref });
  });
  const Pressable = ReactRuntime.forwardRef<React.ComponentRef<typeof native.Pressable>, React.ComponentProps<typeof native.Pressable>>((props, ref) => {
    const counter = ReactRuntime.useMemo(() => {
      const counter = createRenderCommitCounter();
      if (typeof props.testID === 'string' && props.testID) selectionCosts.set(props.testID, counter);
      return counter;
    }, [props.testID]);
    useRenderCommitCounter(counter);
    return ReactRuntime.createElement(native.Pressable, { ...props, ref });
  });
  return { ...native, View, Pressable };
});
// Radix supplies the DOM portal primitives; modal custody and chrome stay real.
vi.mock('@/utils/web/radixCjs', async () => {
  const { createRadixCjsModuleMock } =
    await import('@/dev/testkit/mocks/radixCjs');
  return createRadixCjsModuleMock();
});
const firstAnimationFrame = vi.hoisted(() => ({ active: false }));
vi.mock('react-native-reanimated', async () => {
  const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
  const native = createReanimatedModuleMock();
  return {
    ...native,
    withSequence: <T,>(first: T, ...rest: T[]) => firstAnimationFrame.active ? first : native.withSequence(first, ...rest),
  };
});
const routerPush = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routerPush } }).module);
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  const native = await createUnistylesMock();
  return { ...native, useUnistyles: () => {
    const state = native.useUnistyles();
    // Unistyles 3.5.3 useProxifiedUnistyles creates a new outer proxy on every render.
    return themeBoundary.freshProxy ? { ...state, theme: new Proxy(state.theme, {}) } : state;
  } };
});
vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  const { workflowTranslationsEnglish } = await import('@/text/translations/workflowTranslations.shared');
  return createTextModuleMock({
    translate: (key, params) =>
      key === 'workflows.recovery.pullRequestHeadChanged'
        ? workflowTranslationsEnglish.en.recovery.pullRequestHeadChanged
        : params ? `${key}:${JSON.stringify(params)}` : key,
  });
});
// Substitute only the native recycler; list selection, normalization and refs stay real.
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
  const { createCapturingLegendListMock } =
    await import('@/dev/testkit/mocks/legendList');
  const boundary = createCapturingLegendListMock({
    original: await importOriginal<Record<string, unknown>>(),
    get renderItemLimit() { return virtualizedListState.renderItemLimit; },
    refHandle: { scrollToOffset: virtualizedListState.scrollToOffset },
  });
  virtualizedListState.boundary = boundary.state;
  return boundary.module;
});

beforeEach(() => {
  // Route-owned listeners must retain their platform boundary until unmount.
  restorePopoverGlobals = withPopoverWebGlobals();
  getStorage().setState({ workflowRunInvocationsByRunId: {} });
});

afterEach(async () => {
  for (const retire of retireContents.splice(0)) await retire();
  await standardCleanup();
  restorePopoverGlobals?.();
  restorePopoverGlobals = null;
  virtualizedListState.boundary?.reset();
  virtualizedListState.renderItemLimit = 2;
  virtualizedListState.scrollToOffset.mockReset();
  viewport.window = { width: 1200, height: 800 };
  themeBoundary.freshProxy = false;
});

type ContentProps = React.ComponentProps<typeof WorkflowRunContent>;

function publishInvocationFixture(props: ContentProps) {
  const scope = selectActiveServerAccountScopeForServer(getActiveServerAccountScope(), props.serverId ?? null);
  // The real route publishes exact reads before rendering Content. Activity now consumes that
  // same keyed owner, including opened paths when an invocation's parent page is absent.
  const invocations = props.invocations.map(index => {
    const progress = index.id === props.selectedInvocationId && props.selectedInvocationProgress != null
      ? props.selectedInvocationProgress : props.invocationProgressById?.get(index.id);
    return progress === undefined ? index : { ...index, opened: { index, progress, parentRevision: props.run.revision } };
  });
  getStorage().getState().applyWorkflowRunInvocationPage({ runId: props.run.id, scope,
    invocations, mode: 'replace', nextCursor: null, parentRevision: props.run.revision });
}

it('detail-navigation.T1/T2/T6 exposes run pages through the mounted owner without invocation or operation effects', async () => {
  const { readShellColumnActionOwner, invokeScopeAction } = await import('@/sync/ops/actions/scopeActionFamily');
  const changed = vi.fn();
  const selected = vi.fn();
  const started = vi.fn();
  const screen = await renderContent({ active: true, onChangeView: changed, onSelectInvocation: selected, onRunAgain: started });
  expect(readShellColumnActionOwner('main')?.tabs).toEqual(['flow', 'steps', 'activity']);
  await act(async () => { await invokeScopeAction('shell.column.set', { column: 'main', visible: true, tab: 'steps' }); });
  expect(changed).toHaveBeenCalledExactlyOnceWith('steps');
  await screen.update(<WorkflowRunContent {...screen.contentProps} view="steps" />);
  expect(readShellColumnActionOwner('main')?.activeTab).toBe('steps');
  expect(screen.findHostByTestId('workflow-run-view:steps')?.props.accessibilityState?.selected).toBe(true);
  await act(async () => { await invokeScopeAction('shell.column.set', { column: 'main', visible: true, tab: 'steps' }); });
  // Selecting the retained page also returns from an open companion (34ec23a793c).
  expect(readShellColumnActionOwner('main')?.activeTab).toBe('steps');
  expect(selected).not.toHaveBeenCalled();
  expect(started).not.toHaveBeenCalled();
  await screen.unmount();
});

function flattenTestStyle(style: unknown): Record<string, unknown> {
  if (typeof style === 'function') return flattenTestStyle(style({}));
  if (!style) return {};
  if (Array.isArray(style)) {
    return style.reduce<Record<string, unknown>>(
      (acc, entry) => ({ ...acc, ...flattenTestStyle(entry) }),
      {},
    );
  }
  if (typeof style === 'object') return style as Record<string, unknown>;
  return {};
}

async function renderContent(
  overrides: Partial<ContentProps> = {},
  wrapContent?: (content: React.ReactElement) => React.ReactElement,
) {
  let modals: ReturnType<typeof useModal>['state']['modals'] = [];
  const scrollTo = vi.fn();
  function ObserveModals() {
    modals = useModal().state.modals;
    return null;
  }
  function WorkflowRunPaneProvider({ children }: React.PropsWithChildren) {
    return (
      <ModalProvider>
        <ObserveModals />
        <PresentedDetailNavigationProvider>
          <AppPaneProvider>{children}</AppPaneProvider>
        </PresentedDetailNavigationProvider>
      </ModalProvider>
    );
  }
  const props: ContentProps = {
    // These controls do not need a live transcript; the real pane's inactive contract remains exercised.
    active: false,
    run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'running' }),
    definition: createWorkflowDefinitionFixture(),
    invocations: [],
    invocationsLoaded: true,
    invocationHistoryComplete: true,
    firstFailedInvocationId: null,
    firstFailedInvocationResolution: 'resolved',
    selectedInvocationId: null,
    onSelectInvocation: vi.fn(),
    view: 'activity',
    onChangeView: vi.fn(),
    ...overrides,
  };
  // The application shell registers its modal host before mounting route content.
  const screen = await renderScreen(<></>, {
    wrapper: WorkflowRunPaneProvider,
    // Native host refs expose measurement; Test Renderer supplies no layout engine.
    createNodeMock: (element) => {
      if (element.type === 'ScrollView') return { scrollTo };
      return element.type === 'View'
        ? {
            measureInWindow: (
              receive: (
                x: number,
                y: number,
                width: number,
                height: number,
              ) => void,
            ) => receive(24, 40, 160, 32),
          }
        : null;
    },
  });
  publishInvocationFixture(props);
  const updateContent = (changes: Partial<ContentProps> = {}) => {
    const content = <WorkflowRunContent {...props} {...changes} />;
    return screen.update(wrapContent?.(content) ?? content);
  };
  await updateContent();
  let mounted = true;
  const retire = async () => {
    if (mounted) await screen.update(<></>);
  };
  retireContents.push(retire);
  return {
    ...screen,
    scrollTo,
    updateContent,
    update: async (element: React.ReactElement) => {
      if (element.type === WorkflowRunContent) publishInvocationFixture(element.props as ContentProps);
      await screen.update(element);
    },
    contentProps: props,
    visibleModals: () =>
      modals.filter((entry) => 'visible' in entry && entry.visible),
    unmount: async () => {
      await retire();
      mounted = false;
      await screen.unmount();
    },
  };
}

it('keeps pane consumers asleep across unrelated publications and local controls in a 500-item Run', async () => {
  const props: Partial<ContentProps> = {
    title: 'Large Run',
    invocations: Array.from({ length: 500 }, (_, index) => createWorkflowInvocationIndexFixture({ id: `pane-${index}` })),
  };
  const screen = await renderContent(props);
  const descriptor = () => screen.findByType(AppPaneScopeHost).props.mainColumn;
  const consumer = await renderPaneMainColumnConsumer(descriptor());
  expect(consumer.read().current?.identity).toMatchObject({ name: 'Large Run', state: 'working' });
  consumer.reset();
  await act(async () => { getStorage().setState({ socketStatus: 'disconnected' }); });
  await consumer.publish(descriptor());
  expect(consumer.read().executions).toBe(0);
  await openTechnicalDetails(screen);
  await consumer.publish(descriptor());
  expect(consumer.read().executions).toBe(0);

  // Sensitivity: a wrongly rebound fresh identity really wakes the exact consumer.
  const settled = descriptor();
  await consumer.publish({ ...settled, identity: { ...settled.identity } });
  expect(consumer.read().executions).toBe(1);
  await screen.update(<WorkflowRunContent {...screen.contentProps}
    title="Renamed Run" run={createWorkflowRunSummaryFixture({ state: 'running', attentionRequired: true })} />);
  await consumer.publish(descriptor());
  expect(consumer.read().current?.identity).toMatchObject({ name: 'Renamed Run', state: 'attention' });
});

it('does no Map-only projection work for a 500-item Run while Activity is shown, then projects current facts on open', async () => {
  // Observe the real projection without replacing any internal domain logic.
  const mapProjection = vi.spyOn(invocationStructure, 'projectWorkflowFlowRunStates');
  const definition = createWorkflowDefinitionFixture({ blocks: Array.from({ length: 500 }, (_, index) => ({
    kind: 'wait', id: `wait-${index}`, document: { text: 'Review', references: [], attachments: [] },
  })) });
  const root = createWorkflowInvocationIndexFixture({ id: 'cost-root' });
  const invocations = [root, ...Array.from({ length: 500 }, (_, index) => createWorkflowInvocationIndexFixture({
    id: `item-${index}`, parentRecordId: root.id, sequence: String(index + 1), memberOrdinal: String(index),
    lifecycle: index === 499 ? 'waiting_for_review' : 'completed',
  }))];
  const props: ContentProps = {
    active: false, run: createWorkflowRunSummaryFixture(), definition, invocations,
    invocationsLoaded: true, invocationHistoryComplete: true, firstFailedInvocationId: null,
    firstFailedInvocationResolution: 'resolved', selectedInvocationId: null, onSelectInvocation: vi.fn(),
    view: 'activity', onChangeView: vi.fn(),
  };
  try {
    const screen = await renderContent(props);
    expect(mapProjection).toHaveBeenCalledTimes(0);
    const changed = invocations.map(row => row.id === 'item-499'
      ? createWorkflowInvocationIndexFixture({ ...row, lifecycle: 'completed' }) : row);
    await screen.update(<WorkflowRunContent {...props} invocations={changed} />);
    expect(mapProjection).toHaveBeenCalledTimes(0);
    await screen.update(<WorkflowRunContent {...props} invocations={changed} view="flow" />);
    expect(mapProjection).toHaveBeenCalledTimes(1);
    const states = mapProjection.mock.results[0]?.value;
    expect(states?.get(resolveWorkflowFlowScopedNodeId('wait-499', []))).toMatchObject([
      { invocationId: 'item-499', lifecycle: 'completed' },
    ]);
    expect(states?.get(resolveWorkflowFlowScopedNodeId('wait-498', []))).toMatchObject([
      { invocationId: 'item-498', lifecycle: 'completed' },
    ]);
  } finally { mapProjection.mockRestore(); }
});

it.each(['flow', 'steps'] as const)('measures a 500-item %s arrival without waking it for unrelated state', async view => {
  arrivalCosts.clear();
  const definition = createWorkflowDefinitionFixture({ blocks: Array.from({ length: 500 }, (_, index) => ({
    kind: 'wait', id: `budget-${index}`, document: { text: `Review ${index}`, references: [], attachments: [] },
  })) });
  const root = createWorkflowInvocationIndexFixture({ id: 'budget-root' });
  const invocations = [root, ...Array.from({ length: 500 }, (_, index) => createWorkflowInvocationIndexFixture({
    id: `budget-item-${index}`, parentRecordId: root.id, memberOrdinal: String(index), sequence: String(index + 1),
    lifecycle: index === 499 ? 'running' : 'completed',
  }))];
  let commits = 0;
  const screen = await renderContent({ definition, invocations, view }, content => (
    <React.Profiler id="arrival" onRender={() => { commits += 1; }}>{content}</React.Profiler>
  ));
  const reset = () => { for (const counter of arrivalCosts.values()) counter.reset(); };
  const read = () => [...arrivalCosts].filter(([id]) => id.includes('budget-') && !id.includes('budget-499'))
    .reduce((sum, [, counter]) => sum + counter.read().renders, 0);
  reset();
  await act(async () => { getStorage().setState({ socketStatus: 'disconnected' }); });
  expect(read()).toBe(0);
  const changed = invocations.map(row => row.id === 'budget-item-499'
    ? createWorkflowInvocationIndexFixture({ ...row, lifecycle: 'completed', contentRevision: '1' }) : row);
  reset(); commits = 0;
  await screen.updateContent({ invocations: changed });
  const measured = { view, items: 500, commits, unrelatedRowHostRenders: read(),
    changedRows: [...arrivalCosts].filter(([id, counter]) => id.includes('budget-499') && counter.read().renders > 0).length };
  console.info('FIN-FLOWBUDGET Run arrival', measured);
  expect(measured.changedRows).toBeGreaterThan(0);
  expect(measured.commits).toBeLessThanOrEqual(2);
  expect(measured.unrelatedRowHostRenders).toBe(0);
  // The changed lifecycle must survive the real projection, not a quiet-path-only optimization.
  expect(screen.findAll(node => typeof node.props.testID === 'string' && node.props.testID.includes('budget-499'))
    .some(node => node.findAllByType(WorkflowLifecycleStatus).some(status => status.props.lifecycle === 'completed'))).toBe(true);
});

it.each(['flow', 'steps'] as const)('selects a node in a 500-item %s with only the two affected rows rendering', async view => {
  themeBoundary.freshProxy = true;
  const costs = view === 'flow' ? selectionCosts : arrivalCosts;
  costs.clear();
  const definition = createWorkflowDefinitionFixture({ blocks: Array.from({ length: 500 }, (_, index) => ({
    kind: 'wait', id: `selection-${index}`, document: { text: `Review ${index}`, references: [], attachments: [] },
  })) });
  const root = createWorkflowInvocationIndexFixture({ id: 'selection-root' });
  const invocations = [root, ...Array.from({ length: 500 }, (_, index) => createWorkflowInvocationIndexFixture({
    id: `selection-item-${index}`, parentRecordId: root.id, memberOrdinal: String(index), sequence: String(index + 1),
    lifecycle: 'completed',
  }))];
  let commits = 0;
  const screen = await renderContent({ definition, invocations, view, selectedInvocationId: 'selection-item-0' }, content => (
    <React.Profiler id="selection" onRender={() => { commits += 1; }}>{content}</React.Profiler>
  ));
  for (const selected of [1, 2]) {
    for (const counter of costs.values()) counter.reset();
    commits = 0;
    await screen.updateContent({ selectedInvocationId: `selection-item-${selected}` });
    const changedRows = [...costs].filter(([id, counter]) =>
      /(?:flow-node-selection-\d+|steps-selection-\d+-block)$/.test(id) && counter.read().renders > 0).map(([id]) => id);
    const rowRenders = changedRows.reduce((total, id) => total + (costs.get(id)?.read().renders ?? 0), 0);
    console.info('WORKMAP-SELECT selection', { view, selected, commits, rowRenders, changedRows: changedRows.length });
    expect(changedRows.length).toBeLessThanOrEqual(2);
    expect(changedRows).toHaveLength(2);
    expect(changedRows.some(id => id.includes(`selection-${selected - 1}`))).toBe(true);
    expect(changedRows.some(id => id.includes(`selection-${selected}`))).toBe(true);
    if (view === 'flow') {
      expect(screen.findByTestId(`workflow-run-flow-node-selection-${selected}`)?.props['aria-current']).toBe(true);
      expect(screen.findByTestId(`workflow-run-flow-node-selection-${selected - 1}`)?.props['aria-current']).toBeUndefined();
    }
    expect(commits).toBeLessThanOrEqual(2);
  }
});

it('renders For-each value names and stopped occurrence facts through the real Run body', async () => {
  const definition = createWorkflowDefinitionFixture({
    blocks: [
      {
        kind: 'loop',
        id: 'files',
        repetition: {
          kind: 'items',
          items: { kind: 'literal', value: ['#1482', 'src/main.ts'] },
          execution: 'parallel',
          failurePolicy: 'collect_outcomes',
        },
        body: [
          {
            kind: 'action',
            id: 'inspect',
            name: 'Inspect files',
            actionId: 'notifications.notify_me',
            input: {},
          },
        ],
      },
    ],
  });
  const root = createWorkflowInvocationIndexFixture({
    id: 'root',
    parentRecordId: null,
    sequence: '0',
  });
  const loop = createWorkflowInvocationIndexFixture({
    id: 'loop',
    parentRecordId: root.id,
    sequence: '1',
  });
  const frames = ['#1482', 'src/main.ts'].map((_, index) =>
    createWorkflowInvocationIndexFixture({
      id: `frame-${index}`,
      parentRecordId: loop.id,
      memberOrdinal: String(index),
      sequence: String(index * 2 + 2),
      lifecycle: 'cancelled',
    }),
  );
  const leaves = frames.map((frame, index) =>
    createWorkflowInvocationIndexFixture({
      id: `leaf-${index}`,
      parentRecordId: frame.id,
      sequence: String(index * 2 + 3),
      lifecycle: 'cancelled',
    }),
  );
  const invocations = [root, loop, ...frames, ...leaves];
  const progress = new Map(
    frames.map((frame, index) => [
      frame.id,
      WorkflowProgressEnvelopeV1Schema.parse({
        kind: 'happier.workflow-progress.v1',
        blockKind: 'loop',
        attempt: frame.attempt,
        logicalInvocationRecordId: frame.id,
        invocationPath: {
          blockId: 'files',
          scope: [{ kind: 'iteration', blockId: 'files', index }],
        },
        frame: {
          ownerBlockId: 'files',
          source: {
            kind: 'item',
            index: String(index),
            displayLabel: ['#1482', 'src/main.ts'][index],
          },
        },
      }),
    ]),
  );
  const selected = WorkflowProgressEnvelopeV1Schema.parse({
    kind: 'happier.workflow-progress.v1',
    blockKind: 'action',
    attempt: '0',
    logicalInvocationRecordId: 'leaf-0',
    invocationPath: {
      blockId: 'inspect',
      scope: [{ kind: 'iteration', blockId: 'files', index: 0 }],
    },
    timing: {
      startedAt: '2026-10-12T10:00:00.000Z',
      finishedAt: '2026-10-12T10:01:00.000Z',
    },
    result: 'Partial findings',
  });
  const screen = await renderContent({
    definition,
    invocations,
    view: 'flow',
    selectedInvocationId: 'leaf-0',
    selectedInvocationProgress: selected,
    run: createWorkflowRunSummaryFixture({ state: 'cancelled' }),
    invocationStructure: projectWorkflowInvocationStructure({
      definition,
      invocations,
      progressByInvocationId: progress,
      invocationEvidenceById: new Map(
        frames.map((frame) => [
          frame.id,
          { index: frame, progress: progress.get(frame.id)! },
        ]),
      ),
    }),
  });
  expect(screen.getTextContent()).toContain('#1482');
  await screen.pressByTestIdAsync('workflow-run-flow-node-files-item-selector-next');
  expect(screen.getTextContent()).toContain('src/main.ts');
  expect(screen.getTextContent()).toContain('Partial findings');
  expect(screen.getTextContent()).toContain(
    'workflows.invocationState.cancelled',
  );
});

/** Exact opened evidence identifies leaves when their parent lies outside the loaded page. */
function openedLeafProgress(...ids: string[]) {
  return new Map(
    ids.map((id) => [
      id,
      WorkflowProgressEnvelopeV1Schema.parse({
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'analyze', scope: [] },
        blockKind: 'step',
        attempt: '0',
        logicalInvocationRecordId: id,
      }),
    ]),
  );
}

/** Technical details live behind the page's ⋯ menu (DESIGN-13): open the menu, choose the action. */
async function openTechnicalDetails(
  screen: Awaited<ReturnType<typeof renderContent>>,
) {
  await withPopoverWebGlobals(async () => {
    await screen.pressByTestIdAsync('workflow-run-overflow');
    await layoutPopoverContent(screen);
    await screen.pressByTestIdAsync('workflow-run-technical-toggle');
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });
  });
}

async function layoutPopoverContent(
  screen: Awaited<ReturnType<typeof renderContent>>,
) {
  // Test Renderer does not emit the native layout event that makes portal content interactive.
  await act(async () => {
    reportPopoverContentLayout(screen, { width: 260, height: 240 });
  });
  await flushHookEffects({ cycles: 2, frames: 1 });
}

describe('WorkflowRunContent', () => {
  it('names the configured Agent in the same detached Workflow step refusal the Machine observed', async () => {
    const { buildConfiguredAcpAgentSelectionV1 } = await import('@happier-dev/protocol/agents/executionTargetV1');
    const { ACP_CATALOG_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/acp/catalog/catalogRowsV1');
    const { applyWorkflowInvocationFactV1, projectWorkflowRetainedRuntimeSelectionV1 } =
      await import('@happier-dev/protocol/workflows/workflowProgressV1');
    const { projectExecutionRunError } = await import('../../../../../cli/src/agent/runtime/bridges/executionRun/errors');
    const { observeWorkflowDetachedExecutionRunInput } = await import('../../../../../cli/src/daemon/workflows/stepExecution');
    const { t } = await import('@/text');
    const accountId = 'workflow-letter-reader';
    const homes = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://workflow-letter.test', accountId, currentAccount: true }],
      route: request => request.path === ACP_CATALOG_ROWS_ROUTE_V1
        ? Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [{
          id: 'letter', name: 'letter', title: 'Letter agent', launch: { kind: 'command', command: 'letter', args: [] }, env: {},
          capabilities: { supportsLoadSession: true, supportsModes: 'unknown', supportsModels: 'unknown',
            supportsConfigOptions: 'unknown', promptImageSupport: 'unknown' }, createdAt: 1, updatedAt: 1,
        }] } } }) : createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined,
    });
    onTestFinished(() => homes.dispose());
    const serverId = homes.homes.home!.id;
    const previous = getStorage().getState();
    onTestFinished(() => getStorage().setState({ profileScope: previous.profileScope, settingsScope: previous.settingsScope }));
    getStorage().setState({ profileScope: { serverId, accountId }, settingsScope: { serverId, accountId } });
    const { agentTarget, agentId } = buildConfiguredAcpAgentSelectionV1('letter');
    const runId = 'detached-letter-run';
    const error = projectExecutionRunError(Object.assign(new Error('Authentication required'), {
      code: 'acp_session_start_failed', details: { requestErrorCode: -32000 },
    }), { runId, openingAgentId: agentId });
    const localInputId = 'workflow-letter-input';
    const observed = await observeWorkflowDetachedExecutionRunInput({ runId, localInputId, get: async () => ({ run: {
      runId, callId: 'call-1', sidechainId: 'sidechain-1', intent: 'agent', backendTarget: { kind: 'configuredAcpBackend', backendId: agentTarget.definitionId },
      permissionMode: 'default', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
      status: 'failed', startedAtMs: 1, finishedAtMs: 2, inputTurns: { occurrenceId: 'occurrence-1', last: {
        turnId: 'turn-1', inputIds: [localInputId], state: 'failed', error,
      } },
    } }) });
    if (observed.kind !== 'failed') throw new Error(JSON.stringify(observed));
    const invocation = createWorkflowInvocationIndexFixture({ id: 'letter-step', parentRecordId: 'root', lifecycle: 'failed' });
    const progress = applyWorkflowInvocationFactV1(WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
      invocationPath: { blockId: 'analyze', scope: [] }, blockKind: 'step', attempt: '0', logicalInvocationRecordId: invocation.id,
    }), { execution: { kind: 'detached_run', runId, localInputId,
      runtimeSelection: projectWorkflowRetainedRuntimeSelectionV1({ agentTarget }) },
      reason: observed.code, reasonMessage: observed.message, runtimeIssueV1: observed.runtimeIssueV1 });
    const screen = await renderContent({
      serverId, run: createWorkflowRunSummaryFixture({ state: 'failed', workflowCustodyState: 'settled', ownerAccountId: accountId }),
      invocations: [invocation], invocationProgressById: new Map([[invocation.id, progress]]), firstFailedInvocationId: invocation.id,
    });
    try {
      await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('session.agentAuthRequired.message', { agent: 'Letter agent' })));
    } finally {
      await screen.unmount();
    }
  });

  it('labels the run Pause control with what it does, "Pause after this step" (07 §2.3 item 6)', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'running', availability: { cancel: true, pause: true } }),
      onPause: vi.fn(),
      onCancel: vi.fn(),
    });
    expect(screen.findByTestId('workflow-run-pause')).not.toBeNull();
    // The visible words, not only the accessible name.
    expect(screen.getTextContent()).toContain('workflows.run.pauseAtBoundary');
    expect(screen.getTextContent()).not.toMatch(/workflows\.run\.pause(?!AtBoundary)/);
  });
  it.each(['paused', 'interrupted'] as const)('keeps one primary boundary control for a $state Run without replaying its held work', async (state) => {
    const onResume = vi.fn();
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        state,
        availability: { cancel: true, pause: false, resumeBoundary: true },
      }),
      onResume,
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'held',
          parentRecordId: 'root',
          lifecycle: 'waiting_for_review',
        }),
      ],
      invocationProgressById: openedLeafProgress('held'),
      selectedInvocationId: null,
    });
    expect(screen.findByTestId('workflow-run-needs-you')).not.toBeNull();
    expect(screen.findAllByType(ToolbarButton).filter((button) => button.props.tone === 'primary')
      .map((button) => button.props.testID)).toEqual(['workflow-run-resume']);
    expect(screen.getTextContent())
      .toContain(state === 'interrupted' ? 'common.continue' : 'workflows.run.resume');
    await screen.pressByTestIdAsync('workflow-run-resume');
    expect(onResume).toHaveBeenCalledOnce();
  });
  it('keeps the Paused mark calm while Needs you carries the hold (FIN-DESIGN-REVIEW L2)', async () => {
    const pausedRun = createWorkflowRunSummaryFixture({
      state: 'paused',
      availability: { cancel: true, pause: false, resumeBoundary: true },
    });
    const markColor = (screen: Awaited<ReturnType<typeof renderContent>>) => screen
      .findByTestId('workflow-run-outcome-mark')?.findAll((node) => typeof node.props.color === 'string')[0]?.props.color;
    const calm = markColor(await renderContent({ run: pausedRun, onResume: vi.fn(), selectedInvocationId: null }));
    const held = await renderContent({
      run: { ...pausedRun, attentionRequired: true },
      onResume: vi.fn(),
      invocations: [
        createWorkflowInvocationIndexFixture({ id: 'held', parentRecordId: 'root', lifecycle: 'waiting_for_review' }),
      ],
      invocationProgressById: openedLeafProgress('held'),
      selectedInvocationId: null,
    });
    expect(held.findByTestId('workflow-run-needs-you')).not.toBeNull();
    expect(calm).toBeDefined();
    expect(markColor(held)).toBe(calm);
  });
  it('says why the latest Resume of a paused Run was refused, not an earlier one', async () => {
    const earlier = createWorkflowInvocationIndexFixture({ id: 'earlier-root', lifecycle: 'superseded' });
    const latest = createWorkflowInvocationIndexFixture({ id: 'latest-root', sequence: '1', attempt: '1', lifecycle: 'needs_attention' });
    const rootProgress = (code: string, previous?: string) => WorkflowProgressEnvelopeV1Schema.parse({
      kind: 'happier.workflow-progress.v1', blockKind: 'root', invocationPath: { blockId: '$root', scope: [] },
      attempt: previous === undefined ? '0' : '1', logicalInvocationRecordId: earlier.id,
      ...(previous === undefined ? {} : { previousAttemptRecordId: previous }), reason: { code },
    });
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'paused' }), invocations: [earlier, latest], selectedInvocationId: null,
      invocationProgressById: new Map([
        [earlier.id, rootProgress('code_step_timeout')], [latest.id, rootProgress('broker_operation_unavailable', earlier.id)],
      ]),
    });
    expect(screen.findByTestId('workflow-run-failure-reason')?.props.children).toContain('workflows.triggers.custody.refusals.savedKeyUnusable');
  });
  it('shows why a paused Run is waiting for someone to resume its origin Session', async () => {
    const invocation = createWorkflowInvocationIndexFixture({
      id: 'origin-hold', parentRecordId: 'root', lifecycle: 'needs_attention',
    });
    const progress = openedLeafProgress(invocation.id).get(invocation.id)!;
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'paused', attentionRequired: true }),
      invocations: [invocation], selectedInvocationId: null, firstFailedInvocationResolution: 'resolved',
      invocationProgressById: new Map([[invocation.id, { ...progress, reason: { code: 'held_by_person' } }]]),
    });
    expect(screen.findByTestId('workflow-run-failure-reason')?.props.children).toContain('errors.sessionHeldByPerson');
  });

  it.each([
    ['paused', { kind: 'home', size: 'small' }, { until: 'resume', payer: 'own' }],
    ['paused', { kind: 'home', size: 'small', teamId: 'team-a' }, { until: 'resume', payer: 'team' }],
    ['waiting_for_review', {}, { until: 'answer', payer: 'unknown' }],
    ['running', { kind: 'home', size: 'small' }, null],
    ['succeeded', { kind: 'home', size: 'small' }, null],
    ['paused', null, null],
  ] as const)('says that the computer made for a %s Run keeps using hours (%o)', async (state, ownComputerHours, said) => {
    const screen = await renderContent({ run: createWorkflowRunSummaryFixture({ state }), ownComputerHours });
    const line = screen.findHostByTestId('workflow-run-computer-hours');
    if (said === null) expect(line).toBeNull();
    else expect(line?.props.children).toBe(`cloudComputers.staysOnForRun:${JSON.stringify(said)}`);
  });

  it('offers to end the computer a failed Run left behind, and only says so once it is being deleted', async () => {
    const end = vi.fn();
    const run = createWorkflowRunSummaryFixture({ state: 'failed' });
    const screen = await renderContent({ run, failedStartComputer: { line: 'Nightly may still cost money', action: { label: 'Delete the computer', onPress: end } } });
    await screen.pressByTestIdAsync('workflow-run-computer-left-end');
    expect(end).toHaveBeenCalledOnce();
    const ending = await renderContent({ run, failedStartComputer: { line: 'Nightly is being deleted' } });
    expect(ending.findByTestId('workflow-run-computer-left')).not.toBeNull();
    expect(ending.findByTestId('workflow-run-computer-left-end')).toBeNull();
  });

  it('no longer says it once the Run was told to stop', async () => {
    const screen = await renderContent({ run: createWorkflowRunSummaryFixture({ state: 'paused' }), cancelRequested: true,
      ownComputerHours: { kind: 'home', size: 'small' } });
    expect(screen.findHostByTestId('workflow-run-computer-hours')).toBeNull();
  });

  it('makes Stop the one primary of an interrupted Run with nothing to resume (FIN-DESIGN-REVIEW H3)', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        state: 'interrupted',
        availability: { cancel: true, pause: false, resumeBoundary: false },
      }),
      onCancel: vi.fn(),
      selectedInvocationId: null,
    });
    expect(screen.findAllByType(ToolbarButton).filter((button) => button.props.tone === 'primary')
      .map((button) => button.props.testID)).toEqual(['workflow-run-cancel']);
  });
  it('retires stale holds when the Run settles after Stop', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        state: 'cancelled',
        workflowCustodyState: 'settled',
      }),
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'held',
          parentRecordId: 'root',
          lifecycle: 'waiting_for_review',
        }),
      ],
      invocationProgressById: openedLeafProgress('held'),
    });
    expect(screen.findByTestId('workflow-run-needs-you')).toBeNull();
    expect(screen.findByTestId('workflow-run-review-primary')).toBeNull();
  });
  it('keeps stopping containers out of Needs you while retaining the held leaf', async () => {
    const definition = createWorkflowDefinitionFixture({
      blocks: [
        {
          kind: 'parallel',
          id: 'lanes',
          failurePolicy: 'collect_outcomes',
          branches: [
            {
              id: 'lane',
              blocks: [
                {
                  kind: 'wait',
                  id: 'confirm',
                  document: {
                    text: 'Confirm',
                    references: [],
                    attachments: [],
                  },
                },
              ],
            },
          ],
        },
      ],
    });
    const row = (
      id: string,
      parentRecordId: string | null,
      memberOrdinal: string,
      lifecycle: 'cancel_requested' | 'waiting_for_review',
      sequence: string,
    ) =>
      createWorkflowInvocationIndexFixture({
        id,
        parentRecordId,
        memberOrdinal,
        lifecycle,
        sequence,
      });
    const screen = await renderContent({
      definition,
      run: createWorkflowRunSummaryFixture({ state: 'running' }),
      invocations: [
        row('root', null, '0', 'cancel_requested', '0'),
        row('parallel', 'root', '0', 'cancel_requested', '1'),
        row('frame', 'parallel', '0', 'cancel_requested', '2'),
        row('held', 'frame', '0', 'waiting_for_review', '3'),
      ],
    });
    expect(screen.findByTestId('workflow-run-needs-you-held')).not.toBeNull();
    for (const id of ['root', 'parallel', 'frame']) {
      expect(screen.findByTestId(`workflow-run-needs-you-${id}`)).toBeNull();
    }
  });
  it('describes exact stopping input custody without calling it a review hold', async () => {
    const screen = await renderContent({
      cancelRequested: true,
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'stopping',
          parentRecordId: 'root',
          lifecycle: 'cancel_requested',
        }),
      ],
      invocationProgressById: openedLeafProgress('stopping'),
    });
    const row = screen.findByTestId('workflow-run-needs-you-stopping');
    expect(row).toBeNull();
    expect(screen.getTextContent()).not.toContain(
      'workflows.run.attentionReviewRow',
    );
    expect(screen.findByTestId('workflow-run-needs-you')).toBeNull();
  });
  it.each([
    ['while a Stop is being carried out', { cancelRequested: true, run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'running' }) }],
    ['once terminal with its publication custody pending', { run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'succeeded', workflowCustodyState: 'pending' }) }],
  ] as const)('opens each pending publication request from the Run %s', async (_name, overrides) => {
    const open = vi.fn();
    const screen = await renderContent({
      ...overrides,
      publicationRequests: [
        { artifactId: 'first', serverId: 'home' },
        { artifactId: 'second', serverId: 'home' },
      ],
      onOpenPublicationRequest: open,
    });
    expect(screen.getTextContent()).toContain('approvals.waitingForYou');
    await screen.pressByTestIdAsync('workflow-run-publication-request-second.open');
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith({ artifactId: 'second', serverId: 'home' });
  });
  it.each([
    { publicationRequests: [], onOpenPublicationRequest: vi.fn() },
    { publicationRequests: [{ artifactId: 'first', serverId: 'home' }], onOpenPublicationRequest: undefined },
  ])('shows no publication request control without a request or an opener (%#)', async (props) => {
    const screen = await renderContent(props);
    expect(screen.getTextContent()).not.toContain('inbox.work.detail.openApproval');
    expect(screen.findByTestId('workflow-run-publication-request-first')).toBeNull();
  });
  it.each([1440, 390])('opens the exact held step request after loading at width %s', async (width) => {
    viewport.window = { width, height: 900 };
    const invocation = createWorkflowInvocationIndexFixture({ id: 'held', lifecycle: 'waiting_for_approval' });
    const request = { artifactId: 'invitation', serverId: 'home' };
    const progress = WorkflowProgressEnvelopeV1Schema.parse({
      ...openedLeafProgress(invocation.id).get(invocation.id),
      execution: { kind: 'action', actionId: 'discussion.invite', actionRequestId: 'request-1', localInputId: 'input-1', input: {},
        output: { kind: 'approval_request_created', artifactId: request.artifactId, actionId: 'discussion.invite' } },
    });
    const open = vi.fn();
    const screen = await renderContent({
      invocations: [invocation], invocationProgressById: new Map([[invocation.id, progress]]),
      selectedInvocationId: invocation.id, onOpenPublicationRequest: open,
    });
    const readStep = () => screen.findAllByType(Item)
      .find(item => item.props.rightElement?.props.testID === 'workflow-run-needs-you-held')?.props;
    const before = readStep();
    if (width === 1440) {
      expect(before).toMatchObject({ title: expect.any(String), subtitle: expect.any(String), selected: true });
      expect(screen.getTextContent()).toContain('workflows.run.reviewing');
    }
    await screen.updateContent({ publicationRequests: [request] });
    if (width === 1440) {
      expect(readStep()).toMatchObject({ title: before?.title, subtitle: before?.subtitle, selected: true });
      expect(screen.getTextContent()).toContain('inbox.work.detail.openApproval');
      await screen.pressByTestIdAsync('workflow-run-needs-you-held');
    } else {
      await screen.pressByTestIdAsync('workflow-run-needs-you-dock-review');
    }
    expect(open).toHaveBeenCalledExactlyOnceWith(request);
  });
  it.each([1200, 390])(
    'places source actions in the phone menu and on the wide tab row at width %s',
    async (width) => {
      viewport.window = { width, height: 844 };
      for (const kind of ['edit', 'open', 'sourceless', 'deleted'] as const) {
        const onSource = vi.fn();
        const onSave = vi.fn();
        const screen = await renderContent({
          hasSource: kind !== 'sourceless',
          sourceAction:
            kind === 'edit' || kind === 'open'
              ? { kind, onPress: onSource }
              : null,
          onSaveAsWorkflow: onSave,
        });
        const actionId =
          kind === 'sourceless' ? 'save-as-workflow' : `${kind}-workflow`;
        expect(screen.findByTestId('workflow-run-show-current-work') !== null).toBe(width !== 390);
        if (kind === 'deleted') {
          expect(screen.findByTestId('workflow-run-edit-workflow')).toBeNull();
          expect(screen.findByTestId('workflow-run-open-workflow')).toBeNull();
          expect(
            screen.findByTestId('workflow-run-save-as-workflow'),
          ).toBeNull();
        } else {
          if (width === 390) {
            expect(screen.findByTestId(`workflow-run-${actionId}`)).toBeNull();
            await screen.pressByTestIdAsync('workflow-run-overflow');
            await layoutPopoverContent(screen);
          }
          expect(screen.findByTestId(`workflow-run-${actionId}`)).not.toBeNull();
          await screen.pressByTestIdAsync(`workflow-run-${actionId}`);
          if (width === 390) {
            // The web menu closes before its action runs on the next macrotask.
            await act(async () => {
              await new Promise((resolve) => { setTimeout(resolve, 0); });
            });
          }
          expect(
            kind === 'sourceless' ? onSave : onSource,
          ).toHaveBeenCalledOnce();
          expect(
            screen.findByTestId(
              kind === 'edit'
                ? 'workflow-run-open-workflow'
                : 'workflow-run-edit-workflow',
            ),
          ).toBeNull();
        }
        await screen.unmount();
      }
    },
  );

  it('keeps the sourceless Save control visible and announces pending work without another dispatch', async () => {
    const onSave = vi.fn();
    const screen = await renderContent({
      hasSource: false,
      onSaveAsWorkflow: onSave,
      saveAsWorkflowPending: true,
    });

    const save = screen.findHostByTestId('workflow-run-save-as-workflow');
    expect(save).toBeDefined();
    expect(save?.props.accessibilityRole ?? save?.props.role).toBe('button');
    expect(save?.props.accessibilityState).toMatchObject({
      disabled: true,
      busy: true,
    });
    await screen.pressByTestIdAsync('workflow-run-save-as-workflow');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('explains missing requester custody even when the Run never started a step', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        state: 'failed',
        errorCode: 'requester_custody_unavailable',
      }),
      invocations: [],
    });

    expect(screen.getTextContent()).toContain('workflows.problem.requesterCustodyUnavailable');
  });

  it.each(['failed', 'interrupted'] as const)('explains a %s Run from its exact failed leaf without attention or selection', async (state) => {
    const invocation = createWorkflowInvocationIndexFixture({
      id: 'publish',
      lifecycle: 'failed',
    });
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state }),
      definition: createWorkflowDefinitionFixture({
        blocks: [
          {
            kind: 'step',
            id: 'publish',
            name: 'Publish summary',
            document: {
              text: 'Publish the summary',
              references: [],
              attachments: [],
            },
            input: [],
            result: { kind: 'text' },
          },
        ],
      }),
      invocations: [invocation],
      selectedInvocationId: null,
      firstFailedInvocationId: invocation.id,
      firstFailedInvocationResolution: 'resolved',
      invocationHistoryComplete: false,
      invocationProgressById: new Map([
        [
          invocation.id,
          {
            kind: 'happier.workflow-progress.v1',
            invocationPath: { blockId: 'publish', scope: [] },
            blockKind: 'step',
            attempt: '0',
            logicalInvocationRecordId: invocation.id,
            reason: {
              code: 'step_failed',
              message: 'The publishing service refused the request.',
            },
          },
        ],
      ]),
    });
    expect(screen.getTextContent()).toContain(
      `workflows.run.outcomeLine:${JSON.stringify({
        word: `workflows.runState.${state}`,
        sentence: `workflows.run.failedStepOnlySentence:${JSON.stringify({ step: 'workflows.run.stepNumber:{"ordinal":"1"}' })}`,
      })}`,
    );
    // The step's title sits on its own line under the sentence that names it by number (WAVE-ACCEPT-1118D c1).
    expect(screen.findByTestId('workflow-run-failed-step-title')?.props.children).toBe('Publish summary');
    expect(screen.getTextContent()).toContain(
      'The publishing service refused the request.',
    );
  });

  it('keeps the body failure visible and identifies the completed run failure handler', async () => {
    const root = createWorkflowInvocationIndexFixture({ id: 'handler-root', parentRecordId: null, lifecycle: 'failed' });
    const body = createWorkflowInvocationIndexFixture({ id: 'failed-body', parentRecordId: root.id, memberOrdinal: '0',
      sequence: '1', lifecycle: 'failed' });
    const handler = createWorkflowInvocationIndexFixture({ id: 'completed-handler', parentRecordId: root.id, memberOrdinal: '1',
      sequence: '2', lifecycle: 'completed' });
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'failed' }),
      definition: createWorkflowDefinitionFixture({
        blocks: [{ kind: 'action', id: 'publish', name: 'Publish summary', actionId: 'notifications.notify_me', input: {} }],
        onRunFailure: [{ kind: 'action', id: 'notify', name: 'Report the failure', actionId: 'notifications.notify_me', input: {} }],
      }),
      invocations: [root, body, handler],
      firstFailedInvocationId: body.id,
      firstFailedInvocationResolution: 'resolved',
    });
    expect(screen.findByTestId('workflow-run-failed-step-title')?.props.children).toBe('Publish summary');
    expect(screen.getTextContent()).toContain('workflows.run.failureHandlerRan');
  });

  it('R67B1 shows the failed Agent step in the failure list with its Run status', async () => {
    const root = createWorkflowInvocationIndexFixture({ id: 'root', lifecycle: 'failed' });
    const body = createWorkflowInvocationIndexFixture({ id: 'main', parentRecordId: root.id, memberOrdinal: '0',
      sequence: '1', lifecycle: 'failed' });
    const handler = createWorkflowInvocationIndexFixture({ id: 'handler', parentRecordId: root.id, memberOrdinal: '1',
      sequence: '2', lifecycle: 'failed' });
    const onSelectInvocation = vi.fn();
    const screen = await renderContent({
      view: 'steps', onSelectInvocation,
      run: createWorkflowRunSummaryFixture({ state: 'failed' }),
      definition: createWorkflowDefinitionFixture({
        blocks: [{ kind: 'action', id: 'publish', actionId: 'notifications.notify_me', input: {} }],
        onRunFailure: [{ kind: 'step', id: 'report', name: 'Report the failure',
          document: { text: 'Write the incident note.', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
      }),
      invocations: [root, body, handler],
    });
    const occurrence = 'workflow-run-steps-occurrence-handler';
    expect(screen.findByTestId(occurrence) !== null).toBe(true);
    expect(screen.findAllByType(WorkflowLifecycleStatus).some(status =>
      status.props.lifecycle === 'failed' && status.props.blockKind === 'step')).toBe(true);
    await screen.pressByTestIdAsync(occurrence);
    expect(onSelectInvocation).toHaveBeenCalledWith(handler.id);
  });

  const question = 'Was the rollout verified?';
  const wait: WorkflowBlock = { kind: 'wait', id: 'finish', document: { text: question, references: [], attachments: [] } };
  const setup = {
    kind: 'action', id: 'setup', actionId: MACHINE_SETUP_APPLY_ACTION_ID_V1, input: {
      targets: { kind: 'literal', value: [{ recipePlans: [{ plan: { steps: [
        { kind: 'package', state: 'present', packages: [{ name: 'ripgrep' }] },
      ] } }] }] },
    },
  } satisfies WorkflowBlock;

  it('R67B1 counts a final Wait in the outcome of an otherwise setup-only Run', async () => {
    const setupOnly = createWorkflowDefinitionFixture({ blocks: [setup] });
    const root = createWorkflowInvocationIndexFixture({ id: 'root', lifecycle: 'completed' });
    const install = createWorkflowInvocationIndexFixture({ id: 'install', parentRecordId: root.id, memberOrdinal: '0',
      sequence: '1', lifecycle: 'completed' });
    const finalWait = createWorkflowInvocationIndexFixture({ id: 'final-wait', parentRecordId: root.id, memberOrdinal: '1',
      sequence: '2', lifecycle: 'completed' });
    const run = createWorkflowRunSummaryFixture({ state: 'succeeded', stepProgress: { completed: 1, total: 1, skipped: 0 } });
    const screen = await renderContent({ definition: setupOnly, run, invocations: [root, install] });
    expect(screen.getTextContent()).toContain('workflows.run.setupInstalledSentence');
    await screen.update(<WorkflowRunContent {...screen.contentProps} definition={{ ...setupOnly, alwaysAtEnd: [wait] }}
      run={{ ...run, stepProgress: { completed: 2, total: 2, skipped: 0 } }} invocations={[root, install, finalWait]} />);
    expect(screen.getTextContent()).not.toContain('workflows.run.setupInstalledSentence');
    expect(screen.getTextContent()).toContain('workflows.run.completedCount');
  });

  it.each(['wait', 'setup', 'review'] as const)('R67B1 opens the authored %s detail in Always at the end', async (kind) => {
    const review = { kind: 'action', id: 'finish', actionId: 'review.start', input: {} } as const;
    const block = kind === 'wait' ? wait : kind === 'setup' ? setup : review;
    const root = createWorkflowInvocationIndexFixture({ id: 'root', lifecycle: 'completed' });
    const body = createWorkflowInvocationIndexFixture({ id: 'main', parentRecordId: root.id, memberOrdinal: '0',
      sequence: '1', lifecycle: 'completed' });
    const handler = createWorkflowInvocationIndexFixture({ id: 'handler', parentRecordId: root.id, memberOrdinal: '1',
      sequence: '2', lifecycle: 'completed' });
    const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
      blockKind: block.kind, attempt: handler.attempt, logicalInvocationRecordId: handler.id,
      invocationPath: { blockId: block.id, scope: [] }, result: 'Finished' });
    const screen = await renderContent({
      definition: createWorkflowDefinitionFixture({
        blocks: [{ kind: 'action', id: 'publish', actionId: 'notifications.notify_me', input: {} }],
        alwaysAtEnd: [block],
      }),
      run: createWorkflowRunSummaryFixture({ state: 'succeeded' }),
      invocations: [root, body, handler], selectedInvocationId: handler.id, selectedInvocationProgress: progress,
      invocationProgressById: new Map([[handler.id, progress]]),
      ...(kind === 'review' ? { resultReview: { reviewId: 'review-49c7', isResult: true } } : {}),
    });
    if (kind === 'wait') expect(screen.getTextContent()).toContain(question);
    if (kind === 'setup') expect(screen.findByTestId('workflow-run-setup-outcome')).toBeTruthy();
    if (kind === 'review') expect(screen.findByTestId('workflow-run-invocation-result') === null).toBe(true);
  });

  it.each(['failed', 'cancelled'] as const)('shows a typed Always failure beside a %s Run outcome', async state => {
    const root = createWorkflowInvocationIndexFixture({ id: 'root', lifecycle: state });
    const body = createWorkflowInvocationIndexFixture({ id: 'body', parentRecordId: root.id, memberOrdinal: '0',
      sequence: '1', lifecycle: state });
    const cleanup = createWorkflowInvocationIndexFixture({ id: 'cleanup', parentRecordId: root.id, memberOrdinal: '1',
      sequence: '2', lifecycle: 'failed' });
    const progress = (id: string, blockId: string, code: string, message: string) => WorkflowProgressEnvelopeV1Schema.parse({
      kind: 'happier.workflow-progress.v1', invocationPath: { blockId, scope: [] }, blockKind: 'action',
      attempt: '0', logicalInvocationRecordId: id, reason: { code, message },
    });
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state }),
      definition: createWorkflowDefinitionFixture({
        blocks: [{ kind: 'action', id: 'publish', name: 'Publish summary', actionId: 'notifications.notify_me', input: {} }],
        alwaysAtEnd: [{ kind: 'action', id: 'release', name: 'Release reservation', actionId: 'notifications.notify_me', input: {} }],
      }),
      invocations: [root, body, cleanup],
      invocationProgressById: new Map([
        [body.id, progress(body.id, 'publish', 'step_failed', 'The publishing service refused the request.')],
        [cleanup.id, progress(cleanup.id, 'release', 'timeout', 'The reservation service did not respond.')],
      ]),
      firstFailedInvocationId: state === 'failed' ? body.id : cleanup.id,
      firstFailedInvocationResolution: 'resolved',
    });
    const text = screen.getTextContent();
    expect(screen.findByTestId('workflow-run-outcome')).not.toBeNull();
    expect(text).toContain(`workflows.runState.${state}`);
    if (state === 'failed') expect(text).toContain('The publishing service refused the request.');
    expect(screen.findByTestId('workflow-run-handler-failure-release')).not.toBeNull();
    expect(text).toContain('The reservation service did not respond.');
  });

  it.each([false, true])('leads with the existing recovery instruction before a failed step is opened, usage limit: %s', async (usageLimit) => {
    const invocation = createWorkflowInvocationIndexFixture({ id: 'failed', parentRecordId: 'root', lifecycle: 'failed' });
    const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
      invocationPath: { blockId: 'analyze', scope: [] }, blockKind: 'step', attempt: '0', logicalInvocationRecordId: invocation.id,
      reason: { code: 'session_input_target_update_required',
        ...(usageLimit ? { runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit',
          source: 'usage_limit', occurredAt: 100, sanitizedPreview: 'Usage limit reached',
          usageLimit: { v: 1, resetAtMs: 1_900_000_000_000, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' } } } : {}) },
    });
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'interrupted', workflowCustodyState: 'pending' }),
      invocations: [invocation], invocationProgressById: new Map([[invocation.id, progress]]),
      selectedInvocationId: null, firstFailedInvocationId: invocation.id, onCancel: vi.fn(),
    });
    expect(screen.findByTestId('workflow-run-cancel')).toBeTruthy();
    expect(screen.getTextContent()).toContain(usageLimit ? 'workflows.recovery.usageLimitWait' : 'workflows.recovery.nextStop');
  });

  it.each([1440, 390])('says the classified connection reset of an interrupted detached start at %spx, with its next step', async (width) => {
    const invocation = createWorkflowInvocationIndexFixture({ id: 'failed', parentRecordId: 'root', lifecycle: 'failed' });
    const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
      invocationPath: { blockId: 'analyze', scope: [] }, blockKind: 'step', attempt: '0', logicalInvocationRecordId: invocation.id,
      reason: { code: 'execution_run_target_unavailable',
        failureCause: { phase: 'execution.run.start', errorClass: 'Error', errorCode: 'ECONNRESET', httpStatus: null } } });
    viewport.window = { width, height: width > 600 ? 900 : 844 };
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'interrupted', workflowCustodyState: 'pending' }),
      invocations: [invocation], invocationProgressById: new Map([[invocation.id, progress]]),
      selectedInvocationId: null, firstFailedInvocationId: invocation.id, firstFailedInvocationResolution: 'resolved',
      onCancel: vi.fn(),
    });
    expect(String(screen.findByTestId('workflow-run-failure-reason')?.props.children))
      .toContain('workflows.recovery.agentConnectionLost');
    expect(screen.findByTestId('workflow-run-failure-next')?.props.children).toBe('workflows.recovery.nextStop');
    expect(screen.findByTestId('workflow-run-cancel')).toBeTruthy();
  });

  it.each(['direct failure', 'delegation receipt'])('reports that a Session could not resume from a %s', async (shape) => {
    const details = { executionRunStart: { v: 1, runCreation: 'noRunCreated' }, reason: 'session_resume_failed' };
    const refusal = { key: 'delegated-agent', outcome: 'launch_failed', errorCode: 'execution_run_target_unavailable', details };
    const invocation = createWorkflowInvocationIndexFixture({ id: 'failed', parentRecordId: 'root', lifecycle: 'failed' });
    const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
      invocationPath: { blockId: 'analyze', scope: [] }, blockKind: 'action', attempt: '0', logicalInvocationRecordId: invocation.id,
      execution: { kind: 'action', actionId: SUBAGENTS_DELEGATE_START_ACTION_ID_V1, localInputId: 'local-action', actionRequestId: 'action-request', input: {} },
      reason: { code: 'execution_run_target_unavailable', message: 'Inactive session resume identity is incomplete' },
      result: shape === 'direct failure' ? details : { delegates: [], perEngineOutcome: [refusal] },
    });
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
      invocations: [invocation], invocationProgressById: new Map([[invocation.id, progress]]),
      selectedInvocationId: null, firstFailedInvocationId: invocation.id, firstFailedInvocationResolution: 'resolved',
    });
    expect(screen.findByTestId('workflow-run-failure-reason')?.props.children).toBe('session.inactiveNotResumableNoticeTitle');
  });

  it.each([1440, 390])('leads to the step that explains how an interrupted Run goes on, with one real button, at %spx', async (width) => {
    const invocation = createWorkflowInvocationIndexFixture({ id: 'failed', parentRecordId: 'root', lifecycle: 'failed' });
    const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
      invocationPath: { blockId: 'analyze', scope: [] }, blockKind: 'step', attempt: '0', logicalInvocationRecordId: invocation.id,
      reason: { code: 'invalid_output' } });
    const run = createWorkflowRunSummaryFixture({ state: 'interrupted' });
    const notPrepared = { kind: 'unavailable', reason: 'recovery_not_prepared' } as const;
    const failurePresentation = projectWorkflowRunFailure({ run, invocation, progress, machineHomeDirectory: null, structure: new Map(), projection: null,
      recoveryAvailability: { reattach: notPrepared, retry: { kind: 'available', causalInvocationIds: [invocation.id] },
        continueSameConversation: { kind: 'available' }, continueFreshAgent: { kind: 'available' }, restoreWorkspace: notPrepared } as never })!;
    expect(failurePresentation.recovery).toMatchObject({ canRetrySameConversation: true, canRetryFreshAgent: true });
    viewport.window = { width, height: 900 };
    const onSelectInvocation = vi.fn();
    const screen = await renderContent({ run, invocations: [invocation], invocationProgressById: new Map([[invocation.id, progress]]),
      selectedInvocationId: null, firstFailedInvocationId: invocation.id, firstFailedInvocationResolution: 'resolved',
      failurePresentation, onCancel: vi.fn(), onSelectInvocation });
    expect(screen.getTextContent()).not.toMatch(/resumeSameConversation|startFresh/);
    const stop = screen.findAllByType(ToolbarButton).find(button => button.props.testID === 'workflow-run-cancel');
    expect(stop?.props.tone).toBeUndefined();
    await screen.pressByTestIdAsync('workflow-run-failure-choices');
    expect(onSelectInvocation).toHaveBeenCalledWith('failed');
  });

  it('does not tell the person to stop and run again beside the recovery choice that keeps completed steps (RUN1109-1)', async () => {
    const invocation = createWorkflowInvocationIndexFixture({ id: 'failed', parentRecordId: 'root', lifecycle: 'failed' });
    const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
      invocationPath: { blockId: 'analyze', scope: [] }, blockKind: 'step', attempt: '0', logicalInvocationRecordId: invocation.id,
      reason: { code: 'session_input_target_update_required' } });
    const notPrepared = { kind: 'unavailable', reason: 'recovery_not_prepared' } as const;
    const open = {
      run: createWorkflowRunSummaryFixture({ state: 'interrupted', workflowCustodyState: 'pending' }),
      invocations: [invocation], selectedInvocationId: invocation.id, selectedInvocationProgress: progress,
      invocationProgressById: new Map([[invocation.id, progress]]), firstFailedInvocationId: invocation.id,
      firstFailedInvocationResolution: 'resolved' as const, onCancel: vi.fn(),
      selectedInvocationRecoveryAvailability: {
        reattach: { kind: 'unavailable', reason: 'invocation_not_recoverable' },
        retry: { kind: 'available', causalInvocationIds: [invocation.id] }, continueSameConversation: notPrepared,
        continueFreshAgent: { kind: 'available' }, restoreWorkspace: notPrepared,
      } as never,
    };
    const stop = (screen: Awaited<ReturnType<typeof renderContent>>) => screen.findAllByType(ToolbarButton)
      .find(button => button.props.testID === 'workflow-run-cancel');
    const offered = await renderContent({ ...open, onRetryFreshAgent: vi.fn() });
    expect(offered.findByTestId('workflow-run-retry-fresh')).toBeTruthy();
    expect(offered.findByTestId('workflow-run-failure-next')).toBeNull();
    // The card's choices lead, so the header's Stop doesn't compete with them.
    expect(stop(offered)?.props.tone).toBeUndefined();
    // The same attempt with no way to act on the choice has nothing to offer: the Run's Stop is still the way on.
    const notOffered = await renderContent(open);
    expect(notOffered.findByTestId('workflow-run-failure-next')?.props.children).toBe('workflows.recovery.nextStop');
    expect(stop(notOffered)?.props.tone).toBe('primary');
  });

  it('says when recovery choices appear on the Run page while its Machine is away, once beside an open failure', async () => {
    // WAVE-ACCEPT-1117B fix 6: the phone page had no next step; only the wide step pane said it.
    const invocation = createWorkflowInvocationIndexFixture({ id: 'failed', parentRecordId: 'root', lifecycle: 'failed' });
    const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
      invocationPath: { blockId: 'analyze', scope: [] }, blockKind: 'step', attempt: '0', logicalInvocationRecordId: invocation.id,
      reason: { code: 'machine_unavailable', message: 'The target Machine was offline.' } });
    const offline = {
      run: createWorkflowRunSummaryFixture({ state: 'failed', workflowCustodyState: 'settled' }),
      machineName: 'MacBook Pro', machineReachable: false, invocations: [invocation],
      invocationProgressById: new Map([[invocation.id, progress]]), firstFailedInvocationId: invocation.id,
      firstFailedInvocationResolution: 'resolved' as const,
    };
    const reconnect = 'workflows.recovery.choicesOnReconnect:{"machine":"MacBook Pro"}';
    viewport.window = { width: 390, height: 844 };
    const phone = await renderContent({ ...offline, selectedInvocationId: null });
    expect(phone.findByTestId('workflow-run-failure-next')?.props.children).toBe(reconnect);
    // Its pages live in the phone bar and a settled Run folds its source action, so no empty switch band holds a gap.
    expect(phone.findByTestId('workflow-run-view:activity')).toBeNull();
    expect(phone.findByTestId('workflow-run-view-switch')).toBeNull();
    // WAVE-ACCEPT-1117C: the Run's headline says "Failed"; the failed row says it by its glyph, not a second word.
    expect(phone.findByTestId('workflow-run-invocations-word-failed')).toBeNull();
    // The Map's failed node too: its rose mark, with the word kept for readers.
    viewport.window = { width: 1440, height: 900 };
    const map = await renderContent({ ...offline, selectedInvocationId: null, view: 'flow' });
    expect(map.findAllByType(WorkflowLifecycleStatus).find(node => node.props.testID === 'workflow-run-flow-node-analyze-state')
      ?.props.markerOnly).toBe(true);
    viewport.window = { width: 390, height: 844 };
    // A phone list has no step open beside it, so the opening selection does not rest on a row.
    const phoneSelected = await renderContent({ ...offline, selectedInvocationId: invocation.id, selectedInvocationProgress: progress });
    expect(phoneSelected.findByTestId('workflow-run-invocations-row-failed')).not.toBeNull();
    expect(phoneSelected.findByTestId('workflow-run-invocations-row-failed')?.props.current).toBeUndefined();
    viewport.window = { width: 1440, height: 900 };
    const nothingOpen = await renderContent({ ...offline, selectedInvocationId: null });
    expect(nothingOpen.findByTestId('workflow-run-failure-next')?.props.children).toBe(reconnect);
    // WAVE-ACCEPT-1118D c1: the outcome names the step by its number, and its title sits on its own line,
    // so a long title never runs into "didn't finish". With nothing open beside it, the page says the cause.
    const outcome = String(nothingOpen.findByTestId('workflow-run-outcome')?.props.children);
    expect(outcome).toContain('workflows.run.stepNumber');
    expect(outcome).not.toContain('Analyze the repository');
    expect(nothingOpen.findByTestId('workflow-run-failed-step-title')?.props.children).toBe('Analyze the repository');
    expect(nothingOpen.findByTestId('workflow-run-failure-reason')).not.toBeNull();
    // With the failed step open beside the Run, the headline still says why it ended.
    const failedOpen = await renderContent({ ...offline, selectedInvocationId: invocation.id, selectedInvocationProgress: progress });
    expect(failedOpen.findByTestId('workflow-run-failure-reason')?.props.children).toBe(nothingOpen.findByTestId('workflow-run-failure-reason')?.props.children);
    expect(failedOpen.findByTestId('workflow-run-failed-step-title')?.props.children).toBe('Analyze the repository');
    expect(nothingOpen.findByTestId('workflow-run-view-switch')).not.toBeNull();
    // The failed step open beside the Run says it in its own card; the page does not repeat it.
    const open = await renderContent({ ...offline, selectedInvocationId: invocation.id, selectedInvocationProgress: progress });
    expect(open.findByTestId('workflow-run-failure-next')).toBeNull();
    expect(open.getTextContent()).toContain(reconnect);
  });

  it.each([390, 1440])('shows the recorded machine end without promising recovery on reconnect at width %i', async (width) => {
    const invocation = createWorkflowInvocationIndexFixture({ id: 'ended', parentRecordId: 'root', lifecycle: 'outcome_uncertain' });
    viewport.window = { width, height: 900 };
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'outcome_uncertain', workflowCustodyState: 'settled',
        errorCode: WORKFLOW_RUN_MACHINE_ENDED_V1 }),
      machineName: 'Build box', machineReachable: false, invocations: [invocation],
      firstFailedInvocationId: invocation.id, firstFailedInvocationResolution: 'resolved',
      selectedInvocationId: width > 600 ? invocation.id : null,
    });
    expect(screen.getTextContent()).not.toContain('workflows.recovery.choicesOnReconnect');
    expect(screen.getTextContent()).toContain('workflows.run.machineEnded');
  });

  it.each([
    { state: 'cancelled', width: 390 },
    { state: 'outcome_uncertain', width: 1440 },
  ] as const)('shows the plan-lapse reason once for a $state Run', async ({ state, width }) => {
    viewport.window = { width, height: 900 };
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state, workflowCustodyState: 'settled', errorCode: 'plan_lapsed' }),
      machineName: 'Build box',
    });
    expect(screen.getTextContent().match(/session\.startFailure\.cause\.plan_lapsed/g)).toHaveLength(1);
  });

  it('says a live Run lost its Machine once, not as a reconnect line and a lost-contact line (FIN-DESIGN-ACCEPT-4 G)', async () => {
    const invocation = createWorkflowInvocationIndexFixture({ id: 'failed', parentRecordId: 'root', lifecycle: 'failed' });
    const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
      invocationPath: { blockId: 'analyze', scope: [] }, blockKind: 'step', attempt: '0', logicalInvocationRecordId: invocation.id,
      reason: { code: 'machine_unavailable', message: 'The target Machine was offline.' } });
    viewport.window = { width: 1440, height: 900 };
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'running' }),
      machineName: 'MacBook Pro', machineReachable: false, invocations: [invocation],
      invocationProgressById: new Map([[invocation.id, progress]]), firstFailedInvocationId: invocation.id,
      firstFailedInvocationResolution: 'resolved' as const, selectedInvocationId: null,
    });
    const lines = ['workflow-run-failure-next', 'workflow-run-machine-unavailable']
      .filter(testID => screen.findByTestId(testID) !== null);
    expect(lines).toHaveLength(1);
  });

  it('reads the one reconnect line at both widths while a hold that cannot say it is open beside the Run (FIN-DESIGN-ACCEPT-5 K)', async () => {
    const hold = createWorkflowInvocationIndexFixture({ id: 'hold', parentRecordId: 'root', lifecycle: 'waiting_for_review' });
    const offline = {
      run: createWorkflowRunSummaryFixture({ state: 'running', attentionRequired: true }),
      machineName: 'MacBook Pro', machineReachable: false, invocations: [hold], invocationProgressById: openedLeafProgress('hold'),
      firstFailedInvocationId: null, firstFailedInvocationResolution: 'resolved' as const,
    };
    const reconnect = 'workflows.recovery.choicesOnReconnect:{"machine":"MacBook Pro"}';
    const offlineLines = (screen: Awaited<ReturnType<typeof renderContent>>) => ['workflow-run-failure-next', 'workflow-run-machine-unavailable']
      .map(testID => screen.findByTestId(testID)).filter(node => node !== null).map(node => node!.props.children);
    viewport.window = { width: 390, height: 844 };
    expect(offlineLines(await renderContent({ ...offline, selectedInvocationId: null }))).toEqual([reconnect]);
    viewport.window = { width: 1440, height: 900 };
    expect(offlineLines(await renderContent({ ...offline, selectedInvocationId: hold.id }))).toEqual([reconnect]);
  });

  it('leaves out when recovery choices appear while the Run offers to start its sleeping Machine', async () => {
    const hold = createWorkflowInvocationIndexFixture({ id: 'hold', parentRecordId: 'root', lifecycle: 'waiting_for_review' });
    const asleep = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'running', attentionRequired: true }),
      machineName: 'Build box', machineReachable: false, invocations: [hold], invocationProgressById: openedLeafProgress('hold'),
      firstFailedInvocationId: null, firstFailedInvocationResolution: 'resolved' as const, selectedInvocationId: null,
      machineStatus: { state: 'stopped', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Asleep' },
      waitingMachine: { title: 'Waiting for Build box', tone: 'neutral', action: { label: 'Start', onPress: vi.fn() } },
    });
    expect(asleep.findByTestId('workflow-run-machine-start')).not.toBeNull();
    expect(asleep.findByTestId('workflow-run-failure-next')).toBeNull();
    expect(asleep.findByTestId('workflow-run-machine-unavailable')).toBeNull();
  });

  it('leaves the open failed step to say only what failed while the page offers the way on', async () => {
    const step = createWorkflowInvocationIndexFixture({ id: 'failed', parentRecordId: 'root', lifecycle: 'failed' });
    const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
      invocationPath: { blockId: 'analyze', scope: [] }, blockKind: 'step', attempt: '0', logicalInvocationRecordId: step.id,
      reason: { code: 'command_failed', message: 'The command failed.' } });
    const interrupted = {
      run: createWorkflowRunSummaryFixture({ state: 'interrupted' }), machineName: 'Build box', machineReachable: false,
      invocations: [step], invocationProgressById: new Map([[step.id, progress]]), firstFailedInvocationId: step.id,
      firstFailedInvocationResolution: 'resolved' as const, selectedInvocationId: step.id, selectedInvocationProgress: progress,
      machineStatus: { state: 'stopped', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Asleep' },
    } as const;
    const retry = vi.fn();
    const asleep = await renderContent({ ...interrupted,
      waitingMachine: { title: 'Waiting for Build box', tone: 'neutral', action: { label: 'Retry', onPress: retry } } });
    await asleep.pressByTestIdAsync('workflow-run-machine-start');
    expect(retry).toHaveBeenCalledOnce();
    expect(asleep.findByTestId('workflow-run-recovery-card')).not.toBeNull();
    expect(asleep.getTextContent()).not.toContain('workflows.recovery.choicesOnReconnect');
    await asleep.unmount();
    // Pressed: the same button stays in its place and waits for the computer.
    const starting = await renderContent({ ...interrupted, waitingMachine: { title: 'Starting Build box', tone: 'neutral' } });
    expect(starting.findByTestId('workflow-run-machine-start')?.props.accessibilityState).toMatchObject({ busy: true });
  });

  it('names the failed step the Map marks while the first-failure lookup is still settling (LABPARITY-ACCEPT-F fix 2)', async () => {
    // The Run's pages land before its separate first-failure lookup: the Map already marks step 1 failed,
    // so the headline reads that same row instead of saying no step finished.
    const invocation = createWorkflowInvocationIndexFixture({ id: 'failed', parentRecordId: 'root', lifecycle: 'failed' });
    const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
      invocationPath: { blockId: 'analyze', scope: [] }, blockKind: 'step', attempt: '0', logicalInvocationRecordId: invocation.id,
      reason: { code: 'machine_unavailable', message: 'The target Machine was offline.' } });
    viewport.window = { width: 1440, height: 900 };
    const settling = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'failed', workflowCustodyState: 'settled' }),
      invocations: [invocation], invocationProgressById: new Map([[invocation.id, progress]]),
      firstFailedInvocationId: null, firstFailedInvocationResolution: 'loading', selectedInvocationId: null, view: 'flow',
    });
    expect(settling.findAllByType(WorkflowLifecycleStatus).some(node => node.props.testID === 'workflow-run-flow-node-analyze-state'))
      .toBe(true);
    const outcome = String(settling.findByTestId('workflow-run-outcome')?.props.children);
    expect(outcome).toContain('workflows.run.stepNumber');
    expect(outcome).not.toContain('workflows.run.nothingFinishedSentence');
    expect(settling.findByTestId('workflow-run-failed-step-title')?.props.children).toBe('Analyze the repository');
  });

  it('says Skipped on a completed Run map for a step it never ran, and only when the history is complete', async () => {
    const root = createWorkflowInvocationIndexFixture({ id: 'root', lifecycle: 'completed' });
    const taken = createWorkflowInvocationIndexFixture({ id: 'taken', parentRecordId: root.id, sequence: '1', lifecycle: 'completed' });
    const definition = createWorkflowDefinitionFixture({ blocks: [
      { kind: 'wait', id: 'taken', name: 'List machines', document: { text: 'List', references: [], attachments: [] } },
      { kind: 'wait', id: 'untaken', name: 'Alternative check', document: { text: 'Other', references: [], attachments: [] } },
    ] });
    const progress = new Map([[root.id, WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
      blockKind: 'root', invocationPath: { blockId: '$root', scope: [] }, attempt: '0', logicalInvocationRecordId: root.id })],
      [taken.id, WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
        blockKind: 'wait', invocationPath: { blockId: 'taken', scope: [] }, attempt: '0', logicalInvocationRecordId: taken.id })]]);
    const render = (state: 'succeeded' | 'cancelled', invocationHistoryComplete = true) => renderContent({
      run: createWorkflowRunSummaryFixture({ state, workflowCustodyState: 'settled' }),
      definition, view: 'flow', invocations: [root, taken], invocationProgressById: progress, invocationHistoryComplete,
    });
    const completed = await render('succeeded');
    expect(completed.findByTestId('workflow-run-flow-node-untaken-not-started')?.props.children).toBe('workflows.invocationState.skipped');
    expect(completed.findByTestId('workflow-run-flow-node-taken-not-started')).toBeNull();
    await completed.unmount();
    const stopped = await render('cancelled');
    expect(stopped.findByTestId('workflow-run-flow-node-untaken-not-started')).toBeNull();
    await stopped.unmount();
    const partial = await render('succeeded', false);
    expect(partial.findByTestId('workflow-run-flow-node-untaken-not-started')).toBeNull();
    await partial.unmount();
  });

  it.each(['flow', 'steps'] as const)('keeps a failed step outcome honest about unreached leaves in %s only after history completes', async (view) => {
    const failed = createWorkflowInvocationIndexFixture({ id: 'failed', lifecycle: 'failed' });
    const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
      blockKind: 'wait', invocationPath: { blockId: 'first', scope: [] }, attempt: '0', logicalInvocationRecordId: failed.id });
    const render = (invocationHistoryComplete: boolean) => renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'failed', workflowCustodyState: 'settled' }),
      definition: createWorkflowDefinitionFixture({ blocks: [
        { kind: 'wait', id: 'first', name: 'First check', document: { text: 'Check', references: [], attachments: [] } },
        { kind: 'wait', id: 'later', name: 'Later check', document: { text: 'Check later', references: [], attachments: [] } },
      ] }),
      view, invocations: [failed], invocationProgressById: new Map([[failed.id, progress]]),
      invocationHistoryComplete, firstFailedInvocationId: failed.id, firstFailedInvocationResolution: 'resolved',
    });
    const complete = await render(true);
    expect(complete.getTextContent()).toContain('workflows.run.notReached');
    await complete.unmount();
    const partial = await render(false);
    expect(partial.getTextContent()).not.toContain('workflows.run.notReached');
    await partial.unmount();
  });

  it('keeps the completed Wait completed after its Run fails from lost contact (R4)', async () => {
    const root = createWorkflowInvocationIndexFixture({ id: 'root', lifecycle: 'failed' });
    const completed = createWorkflowInvocationIndexFixture({ id: 'check', parentRecordId: root.id, sequence: '1', lifecycle: 'completed' });
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'failed', workflowCustodyState: 'settled' }),
      definition: createWorkflowDefinitionFixture({ blocks: [{ kind: 'wait', id: 'check', name: 'Review release readiness',
        document: { text: 'Ready?', references: [], attachments: [] } }] }),
      view: 'flow', invocations: [root, completed], firstFailedInvocationId: root.id,
      machineReachable: false, machineName: 'Build box', machineLastSeenAt: 1791633660000,
      invocationProgressById: new Map([[root.id, WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
        blockKind: 'root', invocationPath: { blockId: '$root', scope: [] }, attempt: '0', logicalInvocationRecordId: root.id })]]),
    });
    expect(screen.findAllByType(WorkflowLifecycleStatus).find(node => node.props.testID === 'workflow-run-flow-node-check-state')?.props.lifecycle).toBe('completed');
    expect(screen.findAllByType(Icon).filter(node => node.props.name === 'hand')).toHaveLength(0);
  });

  it('uses the phone dock as the only shortcut to the same current Hold', async () => {
    viewport.window = { width: 390, height: 844 };
    const onSelectInvocation = vi.fn();
    const hold = createWorkflowInvocationIndexFixture({ id: 'held', lifecycle: 'waiting_for_review' });
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'waiting_for_review' }),
      invocations: [hold],
      invocationProgressById: openedLeafProgress(hold.id),
      onSelectInvocation,
    });
    await screen.pressByTestIdAsync('workflow-run-needs-you-dock-review');
    expect(onSelectInvocation).toHaveBeenCalledExactlyOnceWith(hold.id);
    expect(screen.findByTestId('workflow-run-show-current-work')).toBeNull();
    expect(screen.findByTestId('workflow-run-view-switch')).toBeNull();
  });

  it('shows current executable work without selecting a completed row or a running frame', async () => {
    const onSelectInvocation = vi.fn();
    const rows = [
      createWorkflowInvocationIndexFixture({
        id: 'frame',
        lifecycle: 'running',
      }),
      createWorkflowInvocationIndexFixture({
        id: 'old',
        lifecycle: 'completed',
        sequence: '1',
      }),
      createWorkflowInvocationIndexFixture({
        id: 'current',
        lifecycle: 'running',
        sequence: '2',
        attempt: '1',
      }),
    ];
    const progress = (blockId: string, attempt: string) => ({
      kind: 'happier.workflow-progress.v1' as const,
      invocationPath: { blockId, scope: [] },
      blockKind: 'step' as const,
      attempt,
      logicalInvocationRecordId: 'old',
    });
    const screen = await renderContent({
      invocations: rows,
      onSelectInvocation,
      invocationProgressById: new Map([
        ['old', progress('analyze', '0')],
        ['current', progress('analyze', '1')],
      ]),
    });
    await screen.pressByTestIdAsync('workflow-run-show-current-work');
    expect(onSelectInvocation).toHaveBeenCalledWith('current');
    await screen.update(
      React.createElement(WorkflowRunContent, {
        ...(screen.findByType(WorkflowRunContent as never)
          ?.props as ContentProps),
        run: createWorkflowRunSummaryFixture({ state: 'succeeded' }),
      }),
    );
    expect(screen.findByTestId('workflow-run-show-current-work') === null).toBe(
      true,
    );
  });

  it('draws no pane of its own when it is shown inside another pane, and keeps its header to the title', async () => {
    viewport.window = { width: 1200, height: 844 };
    const invocation = createWorkflowInvocationIndexFixture({ id: 'step-1' });
    const paused = createWorkflowRunSummaryFixture({
      id: 'run-1',
      state: 'running',
    });
    const standalone = await renderContent({
      run: paused,
      invocations: [invocation],
      selectedInvocationId: invocation.id,
      onCancel: vi.fn(),
    });
    expect(standalone.findAllByTestId('details-pane').length).toBeGreaterThan(
      0,
    );
    const standaloneHeader = standalone
      .findAllByTestId('workflow-run-header')
      .find((node) => 'leading' in node.props);
    expect(standaloneHeader?.props.leading).toBeTruthy();
    expect(standaloneHeader?.props.actions).toBeTruthy();
    await standardCleanup();

    const embedded = await renderContent({
      run: paused,
      invocations: [invocation],
      selectedInvocationId: invocation.id,
      onCancel: vi.fn(),
      embedded: true,
    });
    // The host pane is the pane: no nested details column, no second right rail.
    expect(embedded.findAllByTestId('details-pane')).toHaveLength(0);
    // One header layout for every detail kind in a pane (lab session-D): the pane's band header with
    // the thing's mark and name, the pane's own controls at its end and nothing else beside them.
    const header = embedded
      .findAllByTestId('workflow-run-header')
      .find(
        (node) => 'title' in node.props && typeof node.props.title === 'string',
      );
    expect(header?.props.leading).toBeTruthy();
    expect(header?.props.actions).toBeUndefined();
    // The run's own controls stay reachable, on the row under the band.
    expect(embedded.findByTestId('workflow-run-controls')).not.toBeNull();
    expect(embedded.findByTestId('workflow-run-cancel')).not.toBeNull();
  });

  it.each([1200, 390])(
    'retains accepted nested attempt context in the shared header across views at width %s',
    async (width) => {
      viewport.window = { width, height: 844 };
      const definition = createWorkflowDefinitionFixture({
        blocks: [
          ...createWorkflowDefinitionFixture().blocks,
          {
            kind: 'workflow',
            id: 'call',
            workflowRef: 'builtin:review',
            input: {},
          },
        ],
      });
      const childDefinition = createWorkflowDefinitionFixture();
      const frozenChildren = {
        'builtin:review': {
          ...childDefinition,
          blocks: childDefinition.blocks.map((block) => ({
            ...block,
            name: 'Frozen inspection',
          })),
        },
      };
      const invocation = createWorkflowInvocationIndexFixture({
        id: 'retry',
        attempt: '1',
      });
      const progress = {
        kind: 'happier.workflow-progress.v1' as const,
        invocationPath: {
          blockId: 'analyze',
          scope: [
            { kind: 'workflow' as const, blockId: 'call' },
            { kind: 'iteration' as const, blockId: 'rounds', index: 2 },
          ],
        },
        blockKind: 'step' as const,
        attempt: '1',
        logicalInvocationRecordId: 'first',
        previousAttemptRecordId: 'first',
      };
      const materializedLeaves = [
        WorkflowMaterializedLeafV1Schema.parse({
          sourceKey: 'builtin:review',
          blockId: 'analyze',
          kind: 'step',
          selection: {
            agentTarget: {
              kind: 'agent',
              identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex,
            },
          },
          authoredWorkspace: { kind: 'inherit' },
          executionTarget: { kind: 'detached_run' },
          role: {
            roleId: 'reviewer',
            name: 'Frozen reviewer',
            instructions: roleInstructionsFromTextV1('Review'),
            runsAs: { kind: 'session' },
            workspaceWrites: 'deny',
            secondOpinion: 'off',
            enabled: true,
          },
        }),
      ];
      materializedLeaves.unshift({
        ...materializedLeaves[0]!,
        sourceKey: '$root',
        role: { ...materializedLeaves[0]!.role!, name: 'Root reviewer' },
      });
      const screen = await renderContent({
        definition,
        frozenChildren,
        materializedLeaves,
        invocations: [invocation],
        selectedInvocationId: invocation.id,
        invocationProgressById: new Map([[invocation.id, progress]]),
        selectedInvocationProgress: progress,
        invocationPage: width === 390,
      });
      for (const view of ['flow', 'steps', 'activity'] as const) {
        await screen.update(
          React.createElement(WorkflowRunContent, {
            ...(screen.findByType(WorkflowRunContent as never)
              ?.props as ContentProps),
            view,
          }),
        );
        const header = screen
          .findAllByTestId(
            width === 390
              ? 'workflow-run-selected-header'
              : 'details-pane.header',
          )
          .find((node) => typeof node.props.title === 'string');
        expect(header).toBeDefined();
        expect(header?.props.title).toBe('Frozen inspection');
        // Frozen authored identity survives Map, Steps and Activity; the role is separate context.
        expect(screen.getTextContent()).toContain('Frozen inspection');
        expect(header?.props.subtitle).toEqual(
          expect.stringContaining('Frozen reviewer'),
        );
        expect(header?.props.subtitle).not.toContain('Root reviewer');
        expect(header?.props.subtitle).toContain(
          'workflows.run.occurrenceRound:{"number":"3"}',
        );
        expect(header?.props.subtitle).toContain(
          'workflows.run.attempt:{"attempt":"2"}',
        );
        expect(header?.props.subtitle).not.toContain('duration');
      }
      await screen.update(
        React.createElement(WorkflowRunContent, {
          ...(screen.findByType(WorkflowRunContent as never)
            ?.props as ContentProps),
          materializedLeaves: materializedLeaves.map(
            ({ role: _role, ...leaf }) => leaf,
          ),
        }),
      );
      const agentHeader = screen
        .findAllByTestId(
          width === 390
            ? 'workflow-run-selected-header'
            : 'details-pane.header',
        )
        .find((node) => typeof node.props.title === 'string');
      expect(agentHeader?.props.subtitle.toLowerCase()).toContain('codex');
      // A command's leaf carries the workflow's default Agent too, but no Agent runs it.
      await screen.update(
        React.createElement(WorkflowRunContent, {
          ...(screen.findByType(WorkflowRunContent as never)
            ?.props as ContentProps),
          materializedLeaves: materializedLeaves.map(
            ({ role: _role, ...leaf }) => ({ ...leaf, kind: 'action' as const }),
          ),
        }),
      );
      expect(
        screen
          .findAllByTestId(
            width === 390
              ? 'workflow-run-selected-header'
              : 'details-pane.header',
          )
          .find((node) => typeof node.props.title === 'string')
          ?.props.subtitle.toLowerCase(),
      ).not.toContain('codex');
      await screen.update(
        React.createElement(WorkflowRunContent, {
          ...(screen.findByType(WorkflowRunContent as never)
            ?.props as ContentProps),
          materializedLeaves: materializedLeaves.map(
            ({ role: _role, ...leaf }) => ({
              ...leaf,
              selection: { ...leaf.selection, agentTarget: null },
            }),
          ),
        }),
      );
      const untargetedHeader = screen
        .findAllByTestId(
          width === 390
            ? 'workflow-run-selected-header'
            : 'details-pane.header',
        )
        .find((node) => typeof node.props.title === 'string');
      expect(untargetedHeader?.props.subtitle).toContain(
        'workflows.run.occurrenceRound:{"number":"3"}',
      );
      expect(untargetedHeader?.props.subtitle).toContain(
        'workflows.run.attempt:{"attempt":"2"}',
      );
      expect(untargetedHeader?.props.subtitle.toLowerCase()).not.toContain(
        'codex',
      );
    },
  );
  it('opens an unopened held child Wait from Flow using accepted children and loaded ancestry', async () => {
    const definition = createWorkflowDefinitionFixture({
      blocks: [
        {
          kind: 'workflow',
          id: 'call',
          workflowRef: 'builtin:review',
          input: {},
        },
      ],
    });
    const frozenChildren = {
      'builtin:review': createWorkflowDefinitionFixture({
        blocks: [
          {
            kind: 'wait',
            id: 'held',
            document: { text: 'Continue?', references: [], attachments: [] },
          },
        ],
      }),
    };
    const onSelectInvocation = vi.fn();
    const screen = await renderContent({
      definition,
      frozenChildren,
      view: 'flow',
      onSelectInvocation,
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'root',
          parentRecordId: null,
          memberOrdinal: '0',
          sequence: '0',
        }),
        createWorkflowInvocationIndexFixture({
          id: 'call',
          parentRecordId: 'root',
          memberOrdinal: '0',
          sequence: '1',
        }),
        createWorkflowInvocationIndexFixture({
          id: 'held-row',
          parentRecordId: 'call',
          memberOrdinal: '0',
          sequence: '2',
          lifecycle: 'waiting_for_review',
        }),
      ],
    });
    await screen.pressByTestIdAsync(
      `workflow-run-flow-node-${JSON.stringify(['call', 'held'])}`,
    );
    expect(onSelectInvocation.mock.calls.at(-1)?.[0]).toBe('held-row');
  });
  it('keeps a successful outcome outside Needs you while the origin acknowledgement is behind', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        id: 'run-1',
        state: 'succeeded',
        originDeliveryAckRevision: 0,
      }),
    });
    expect(screen.getTextContent()).toContain('workflows.runState.succeeded');
    expect(screen.findByTestId('workflow-run-needs-you')).toBeNull();
  });

  it('virtualizes paged Activity rows under one scroll owner while keeping selected and attention content reachable', async () => {
    const onLoadMoreInvocations = vi.fn();
    const invocations = Array.from({ length: 512 }, (_, index) =>
      createWorkflowInvocationIndexFixture({
        id: `inv-${index}`,
        sequence: String(index),
        parentRecordId: 'run-root',
        lifecycle: index === 400 ? 'waiting_for_approval' : 'completed',
      }),
    );
    const screen = await renderContent({
      invocations,
      selectedInvocationId: 'inv-450',
      onLoadMoreInvocations,
      invocationProgressById: openedLeafProgress('inv-400'),
    });

    expect(screen.findAllByType('LegendList' as never)).toHaveLength(1);
    // The rows have one scroll owner; the only other one is the neighbouring
    // inspector, which scrolls the selected detail on its own.
    const scrollViews = screen.findAllByType('ScrollView' as never);
    expect(scrollViews.map((node) => node.props.testID)).toEqual([
      'workflow-run-inspector',
    ]);
    expect(screen.findAllByType('LegendListItem' as never)).toHaveLength(2);
    expect(virtualizedListState.props?.data).toHaveLength(512);
    expect(
      virtualizedListState.props?.keyExtractor(virtualizedListState.props?.data[450], 450),
    ).toBe('inv-450');
    expect(screen.findByTestId('workflow-run-needs-you-inv-400')).toBeTruthy();
    expect(screen.findByTestId('workflow-run-selected-detail')).toBeTruthy();

    await screen.pressByTestIdAsync('workflow-run-invocations-load-more');
    expect(onLoadMoreInvocations).toHaveBeenCalledTimes(1);
  });

  it('gives Flow one plain scroll owner without mounting the Activity list', async () => {
    const screen = await renderContent({ view: 'flow' });

    expect(screen.findAllByType('LegendList' as never)).toHaveLength(0);
    expect(screen.findAllByType('ScrollView' as never)).toHaveLength(1);
    expect(screen.findByTestId('workflow-run-flow')).toBeTruthy();
  });

  /**
   * UX §3.2/§4.5: wide layouts place the selected detail in a neighbouring
   * inspector; compact ones use the canonical modal. The selected id and the
   * reviewed text buffers have one owner above both, so switching Activity
   * and Flow neither remounts the detail nor loses a half-written sentence.
   */
  it('keeps the selected detail in one neighbouring inspector across the Activity/Flow switch on wide layouts', async () => {
    const props: Partial<ContentProps> = {
      run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
      selectedInvocationId: 'inv-1',
      selectedInvocationRecoveryAvailability: {
        reattach: { kind: 'unavailable', reason: 'invocation_not_recoverable' },
        retry: { kind: 'available', causalInvocationIds: ['inv-1'] },
        continueSameConversation: { kind: 'available' },
        continueFreshAgent: {
          kind: 'unavailable',
          reason: 'recovery_not_prepared',
        },
        restoreWorkspace: {
          kind: 'unavailable',
          reason: 'recovery_not_prepared',
        },
      },
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          lifecycle: 'failed',
        }),
      ],
      onRetryWithReplacement: vi.fn(),
    };
    const screen = await renderContent({ ...props, view: 'activity' });

    const inspector = screen.findByTestId('workflow-run-inspector');
    expect(inspector).toBeTruthy();
    expect(
      inspector?.findAllByProps({ testID: 'workflow-run-selected-detail' })
        .length,
    ).toBeGreaterThan(0);
    // Not appended after the rows: the list's footer carries no detail.
    expect(
      virtualizedListState.props?.ListFooterComponent === null ||
        screen
          .findAllByType('LegendList' as never)[0]
          ?.findAllByProps({ testID: 'workflow-run-selected-detail' })
          .length === 0,
    ).toBe(true);
    expect(screen.visibleModals()).toEqual([]);

    // Open the replacement editor without typing: only a still-mounted
    // instance can keep that disclosure open across the view switch.
    await screen.pressByTestIdAsync('workflow-run-use-replacement-input');
    expect(
      screen.findByTestId('workflow-run-replacement-input'),
    ).not.toBeNull();
    await screen.update(
      React.createElement(WorkflowRunContent, {
        ...(screen.findByType(WorkflowRunContent as never)
          ?.props as ContentProps),
        view: 'flow',
      }),
    );
    expect(screen.findByTestId('workflow-run-flow')).toBeTruthy();
    expect(screen.findByTestId('workflow-run-inspector')).toBeTruthy();
    const slots = vi.spyOn(flowSlots, 'useWorkflowFlowNodeSlots');
    try {
      await act(async () => { screen.changeTextByTestId('workflow-run-replacement-input', 'A'); });
      await act(async () => { screen.changeTextByTestId('workflow-run-replacement-input', 'A new'); });
      console.info('B14-05 recovery typing', { keystrokes: 2, flowSlotPreparations: slots.mock.calls.length });
      expect(slots).toHaveBeenCalledTimes(0);
    } finally { slots.mockRestore(); }

    expect(
      screen.findByTestId('workflow-run-replacement-input'),
    ).not.toBeNull();
  });

  it('keeps what needs you in a phone dock in thumb reach, not a section above the Map (phone-P1)', async () => {
    viewport.window = { width: 390, height: 844 };
    const onSelectInvocation = vi.fn();
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'running', availability: { cancel: true, pause: true } }),
      invocations: [
        createWorkflowInvocationIndexFixture({ id: 'held', parentRecordId: 'root', lifecycle: 'waiting_for_review' }),
      ],
      invocationProgressById: openedLeafProgress('held'),
      selectedInvocationId: null,
      onSelectInvocation,
    });
    expect(screen.findByTestId('workflow-run-needs-you')).toBeNull();
    const dock = screen.findByTestId('workflow-run-needs-you-dock');
    expect(dock).not.toBeNull();
    expect(screen.getTextContent()).toContain('workflows.a11y.needsYou:{"count":1}');
    await screen.pressByTestIdAsync('workflow-run-needs-you-dock-review');
    expect(onSelectInvocation.mock.calls[0]?.[0]).toBe('held');
  });

  it('asks once: the bar comes when the question above has scrolled away, and says it as it was asked there', async () => {
    viewport.window = { width: 390, height: 844 };
    const held = createWorkflowInvocationIndexFixture({ id: 'held', parentRecordId: 'root', lifecycle: 'waiting_for_review' });
    const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'held', scope: [] }, blockKind: 'wait', attempt: '0',
      logicalInvocationRecordId: held.id, wait: {}, input: { document: { text: 'To keep a version, select its shown version ID.', references: [], attachments: [] }, input: [] } });
    const screen = await renderContent({
      underTitle: true, lead: React.createElement('QuestionCard'), leadAsks: { title: 'Which one should stay?' },
      invocations: [held], invocationProgressById: new Map([[held.id, progress]]), selectedInvocationId: null,
    });
    const dock = () => screen.findByTestId('workflow-run-needs-you-dock');
    expect(dock()).toBeNull();
    const lead = screen.findByType('QuestionCard' as never).parent!;
    const scroll = (y: number) => act(async () => screen.findAll((node) => typeof node.props.onScroll === 'function')[0]!.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y } } }));
    await act(async () => { let node: typeof lead | null = lead; while (node && typeof node.props.onLayout !== 'function') node = node.parent; node!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 400 } } }); });
    await scroll(420);
    expect(dock()).not.toBeNull();
    expect(dock()!.findAll((node) => node.props.children === 'Which one should stay?').length).toBeGreaterThan(0);
    expect(screen.getTextContent()).not.toContain('version ID');
    await scroll(10);
    expect(dock()).toBeNull();
  });

  it('filters a phone Run by authored wait kind and opens that exact invocation', async () => {
    viewport.window = { width: 390, height: 844 };
    const onSelectInvocation = vi.fn();
    const invocations = ['ship', 'notes'].map((id) => createWorkflowInvocationIndexFixture({ id, parentRecordId: 'root', lifecycle: 'waiting_for_review' }));
    const invocationProgressById = new Map(invocations.map(({ id }, index) => [id, WorkflowProgressEnvelopeV1Schema.parse({
      kind: 'happier.workflow-progress.v1', invocationPath: { blockId: id, scope: [] }, blockKind: 'wait', attempt: '0',
      logicalInvocationRecordId: id, wait: { waitKind: index === 0 ? 'Deploy approval' : 'Plan review' },
      input: { document: { text: index === 0 ? 'Ship the tested release?' : 'Accept the updated migration notes?', references: [], attachments: [] }, input: [] },
    })]));
    const screen = await renderContent({ invocations, invocationProgressById, onSelectInvocation });
    await screen.pressByTestIdAsync('workflow-run-wait-kind-kind:Plan review');
    expect(screen.findByTestId('workflow-run-needs-you-ship')).toBeNull();
    const dock = screen.findByTestId('workflow-run-needs-you-dock');
    expect(dock?.findAll((node) => node.props.children === 'Accept the updated migration notes?').length).toBeGreaterThan(0);
    await screen.pressByTestIdAsync('workflow-run-needs-you-dock-review');
    expect(onSelectInvocation.mock.calls[0]?.[0]).toBe('notes');
    await screen.updateContent({ invocations: invocations.map(row => ({ ...row, lifecycle: 'cancelled' })) });
    expect(screen.findByTestId('workflow-run-needs-you-dock')).toBeNull();
  });

  it('keeps one primary on a phone page whose paused Run has a hold: the dock Review yields to Resume', async () => {
    viewport.window = { width: 390, height: 844 };
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'paused', availability: { cancel: true, pause: false, resumeBoundary: true } }),
      onResume: vi.fn(),
      invocations: [
        createWorkflowInvocationIndexFixture({ id: 'held', parentRecordId: 'root', lifecycle: 'waiting_for_review' }),
      ],
      invocationProgressById: openedLeafProgress('held'),
      selectedInvocationId: null,
    });
    expect(screen.findByTestId('workflow-run-needs-you-dock')).not.toBeNull();
    expect(screen.findAllByType(ToolbarButton).filter((button) => button.props.tone === 'primary')
      .map((button) => button.props.testID)).toEqual(['workflow-run-resume']);
  });

  it('leaves phone selection to the exact pushed invocation page rather than opening a detail modal', async () => {
    viewport.window = { width: 390, height: 844 };
    const onSelectInvocation = vi.fn();
    const onDeselectInvocation = vi.fn();
    const invocation = createWorkflowInvocationIndexFixture({
      id: 'inv-1',
      parentRecordId: 'run-root',
      lifecycle: 'running',
    });
    const screen = await renderContent({
      invocations: [invocation],
      onSelectInvocation,
      onDeselectInvocation,
    });
    expect(screen.visibleModals()).toEqual([]);

    // Selecting from a row records where focus returns when the sheet closes.
    const row = screen.findByTestId('workflow-run-invocations-row-inv-1');
    const rowHost = { focus: vi.fn(), isConnected: true };
    await act(async () => {
      row?.props.onPress({
        currentTarget: rowHost,
        nativeEvent: { target: 7 },
      });
    });
    expect(onSelectInvocation).toHaveBeenCalledWith('inv-1');

    await screen.update(
      React.createElement(WorkflowRunContent, {
        ...(screen.findByType(WorkflowRunContent as never)
          ?.props as ContentProps),
        selectedInvocationId: 'inv-1',
      }),
    );
    expect(screen.findByTestId('workflow-run-inspector')).toBeNull();
    expect(screen.findByTestId('workflow-run-selected-detail')).toBeNull();
    expect(screen.visibleModals()).toEqual([]);
    await screen.update(
      React.createElement(WorkflowRunContent, {
        ...(screen.findByType(WorkflowRunContent as never)
          ?.props as ContentProps),
        invocationPage: true,
      }),
    );
    expect(screen.findByTestId('workflow-run-selected-detail')).toBeTruthy();
    expect(screen.findAllByType('LegendList' as never)).toHaveLength(0);

    // Growing past compact moves the same selection into the inspector and
    // takes the sheet down; nothing is selected twice.
    viewport.window = { width: 1200, height: 800 };
    await screen.update(
      React.createElement(WorkflowRunContent, {
        ...(screen.findByType(WorkflowRunContent as never)
          ?.props as ContentProps),
      }),
    );
    expect(screen.findByTestId('workflow-run-inspector')).toBeTruthy();
  });

  it('offers Steps as the frozen read-only document with exact occurrence selection', async () => {
    const onSelectInvocation = vi.fn();
    const screen = await renderContent({
      view: 'steps',
      invocations: [createWorkflowInvocationIndexFixture({ id: 'inv-1' })],
      invocationStructure: new Map([
        [
          'inv-1',
          {
            invocationId: 'inv-1',
            blockId: 'analyze',
            nodeId: 'analyze',
            occurrence: [],
            isFrame: false,
            coverageKind: 'executable',
          },
        ],
      ]),
      onSelectInvocation,
    });
    expect(screen.findByTestId('workflow-run-view:steps')).toBeTruthy();
    expect(screen.findByTestId('workflow-run-steps-list-root')).toBeTruthy();
    expect(screen.findByTestId('workflow-run-steps-add-root')).toBeNull();
    await screen.pressByTestIdAsync('workflow-run-steps-occurrence-inv-1');
    expect(onSelectInvocation).toHaveBeenCalledWith('inv-1');
  });

  it.each(['flow', 'steps', 'activity'] as const)(
    'shows a completed sub-minute occurrence elapsed time in %s and its exact detail',
    async (view) => {
      const invocation = createWorkflowInvocationIndexFixture({
        id: 'finished',
        lifecycle: 'completed',
      });
      const progress = {
        kind: 'happier.workflow-progress.v1' as const,
        invocationPath: { blockId: 'analyze', scope: [] },
        blockKind: 'step' as const,
        attempt: '0',
        logicalInvocationRecordId: invocation.id,
        timing: {
          startedAt: '2026-10-11T20:54:03.018Z',
          finishedAt: '2026-10-11T20:54:57.085Z',
        },
      };
      const screen = await renderContent({
        view,
        invocations: [invocation],
        selectedInvocationId: invocation.id,
        selectedInvocationProgress: progress,
        invocationProgressById: new Map([[invocation.id, progress]]),
      });
      const elapsed = 'tools.common.elapsedSeconds:{"seconds":"54"}';
      const surface =
        view === 'steps'
          ? screen.findByTestId('workflow-run-steps-list-root')
          : view === 'flow'
            ? screen.findByTestId('workflow-run-flow-node-analyze')
            : null;
      if (view !== 'activity') {
        expect(surface).not.toBeNull();
        expect(
          surface?.findAll((node) => node.props.children === elapsed).length,
        ).toBeGreaterThan(0);
      }
      // The pane's subtitle carries the state and the time once (DESIGN-16 D5), not loose body lines.
      const header = screen
        .findAllByTestId('workflow-run-selected-header')
        .concat(screen.findAllByTestId('details-pane.header'))
        .find((node) => typeof node.props.subtitle === 'string');
      expect(header?.props.subtitle).toContain(
        'workflows.invocationState.completed',
      );
      expect(header?.props.subtitle).toContain(elapsed);
      expect(screen.findByTestId('workflow-run-invocation-elapsed')).toBeNull();

      // Page-opened progress must reach unselected steps too; selection is not the data fetch.
      await screen.update(
        React.createElement(WorkflowRunContent, {
          ...(screen.findByType(WorkflowRunContent as never)
            ?.props as ContentProps),
          selectedInvocationId: null,
          selectedInvocationProgress: null,
        }),
      );
      if (view === 'steps')
        expect(
          screen
            .findByTestId('workflow-run-steps-list-root')
            ?.findAll((node) => node.props.children === elapsed).length,
        ).toBeGreaterThan(0);
      expect(screen.findByTestId('workflow-run-invocation-elapsed')).toBeNull();
    },
  );

  it('keeps the first Agent input bindings and Returns visible as read-only words in Steps', async () => {
    const screen = await renderContent({
      view: 'steps',
      definition: createWorkflowDefinitionFixture({
        blocks: [
          {
            kind: 'step',
            id: 'first',
            document: { text: 'Do the work', references: [], attachments: [] },
            input: [{ kind: 'literal', value: 'Recorded input' }],
            result: { kind: 'json', schema: { type: 'object' } },
          },
        ],
      }),
    });
    expect(screen.getTextContent()).toContain('Recorded input');
    // What the step returns is not a line under it (owner 2026-11-15).
    expect(
      screen.findByTestId('workflow-run-steps-step-first-returns'),
    ).toBeNull();
    expect(
      screen.findByTestId('workflow-run-steps-step-first-add-input'),
    ).toBeNull();
    const binding = screen.findByTestId(
      'workflow-run-steps-step-first-input-0',
    );
    expect(binding).toBeTruthy();
    expect(
      binding?.findAll(
        (node) =>
          typeof node.type === 'string' &&
          (typeof node.props.onChangeText === 'function' ||
            node.props.accessibilityRole === 'radio'),
      ),
    ).toHaveLength(0);
  });

  it('closes a selected docked step through the canonical pane header and selection owner', async () => {
    const onDeselectInvocation = vi.fn();
    const screen = await renderContent({
      selectedInvocationId: 'inv-1',
      onDeselectInvocation,
    });
    await screen.pressByTestIdAsync('details-pane.header.close');
    expect(onDeselectInvocation).toHaveBeenCalledOnce();
  });

  it('keeps an inactive exact Session pane free of transcript and composer subscriptions', async () => {
    const screen = await renderContent({
      active: false,
      selectedInvocationId: 'inv-1',
      invocations: [createWorkflowInvocationIndexFixture({ id: 'inv-1' })],
      selectedInvocationProgress: {
        kind: 'happier.workflow-progress.v1',
        blockKind: 'step',
        invocationPath: { blockId: 'analyze', scope: [] },
        attempt: '0',
        logicalInvocationRecordId: 'inv-1',
        execution: {
          kind: 'session',
          sessionId: 'step-session',
          localInputId: 'input-1',
        },
      },
    });
    expect(
      screen.findByTestId('session-in-pane-inactive:step-session'),
    ).toBeTruthy();
    expect(screen.findByTestId('session-in-pane:step-session')).toBeNull();
  });

  it('selects exact repeated Action and Wait occurrences from Steps', async () => {
    const onSelectInvocation = vi.fn();
    await withPopoverWebGlobals(async () => {
      const invocations = [
        'notify-old',
        'notify-new',
        'wait-old',
        'wait-new',
      ].map((id, index) =>
        createWorkflowInvocationIndexFixture({
          id,
          sequence: String(index),
          lifecycle: index % 2 === 0 ? 'completed' : 'waiting_for_review',
        }),
      );
      const screen = await renderContent({
        view: 'steps',
        onSelectInvocation,
        definition: createWorkflowDefinitionFixture({
          blocks: [
            {
              kind: 'action',
              id: 'notify',
              actionId: 'notifications.notify_me',
              input: { message: { kind: 'literal', value: 'Frozen message' } },
            },
            {
              kind: 'wait',
              id: 'held',
              document: {
                text: 'Review before continuing',
                references: [],
                attachments: [],
              },
            },
          ],
        }),
        invocations,
        invocationStructure: new Map(
          invocations.map((invocation) => {
            const blockId = invocation.id.startsWith('notify')
              ? 'notify'
              : 'held';
            return [
              invocation.id,
              {
                invocationId: invocation.id,
                blockId,
                nodeId: blockId,
                occurrence: [],
                isFrame: false,
                coverageKind: 'executable' as const,
              },
            ];
          }),
        ),
      });
      expect(
        screen.findByTestId('workflow-run-steps-notify-occurrence-notify-old'),
      ).toBeNull();
      await screen.pressByTestIdAsync(
        'workflow-run-steps-notify-select-occurrence',
      );
      await flushHookEffects({ frames: 1 });
      expect(
        screen.findHostByTestId(
          'workflow-run-steps-notify-occurrence-notify-old',
        ),
      ).not.toBeNull();
      await layoutPopoverContent(screen);
      await screen.pressByTestIdAsync(
        'workflow-run-steps-notify-occurrence-notify-old',
      );
      await flushHookEffects({ frames: 1 });
      expect(onSelectInvocation.mock.calls.at(-1)?.[0]).toBe('notify-old');
      await screen.pressByTestIdAsync(
        'workflow-run-steps-held-select-occurrence',
      );
      await flushHookEffects({ frames: 1 });
      expect(
        screen.findHostByTestId('workflow-run-steps-held-occurrence-wait-new'),
      ).not.toBeNull();
      await layoutPopoverContent(screen);
      await screen.pressByTestIdAsync(
        'workflow-run-steps-held-occurrence-wait-new',
      );
      await flushHookEffects({ frames: 1 });
      expect(onSelectInvocation.mock.calls.at(-1)?.[0]).toBe('wait-new');
    });
  });

  it('reads frozen Action bindings without mounting editable reference controls', async () => {
    const screen = await renderContent({
      view: 'steps',
      definition: createWorkflowDefinitionFixture({
        blocks: [
          {
            kind: 'action',
            id: 'notify',
            actionId: 'notifications.notify_me',
            input: {
              message: { kind: 'literal', value: 'Frozen message' },
              recipients: {
                kind: 'list',
                items: [
                  { kind: 'input', name: 'person' },
                  { kind: 'origin_session_id' },
                ],
              },
            },
          },
        ],
      }),
    });
    for (const field of ['message', 'recipients']) {
      const binding = screen.findByTestId(
        `workflow-run-steps-action-notify-field-${field}`,
      );
      expect(binding).toBeTruthy();
      expect(
        binding?.findAll(
          (node) =>
            typeof node.type === 'string' &&
            (typeof node.props.onChangeText === 'function' ||
              node.props.accessibilityRole === 'radio'),
        ),
      ).toHaveLength(0);
    }
    expect(screen.getTextContent()).toContain('Frozen message');
  });

  it('renders frozen nested documents through the same owner without mixing identical child block occurrences', async () => {
    const onSelectInvocation = vi.fn();
    const workflowRef = 'builtin:keep-going-until-done';
    const screen = await renderContent({
      view: 'steps',
      definition: createWorkflowDefinitionFixture({
        blocks: [
          {
            kind: 'workflow',
            id: 'first',
            workflowRef,
            input: { topic: { kind: 'literal', value: 'Frozen topic' } },
          },
          { kind: 'workflow', id: 'second', workflowRef, input: {} },
        ],
      }),
      frozenChildren: { [workflowRef]: createWorkflowDefinitionFixture() },
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'first-child',
          lifecycle: 'completed',
        }),
        createWorkflowInvocationIndexFixture({
          id: 'second-child',
          lifecycle: 'waiting_for_review',
        }),
      ],
      invocationStructure: new Map(
        ['first', 'second'].map((id) => [
          `${id}-child`,
          {
            invocationId: `${id}-child`,
            blockId: 'analyze',
            nodeId: resolveWorkflowFlowScopedNodeId('analyze', [id]),
            occurrence: [{ kind: 'workflow' as const, blockId: id }],
            isFrame: false,
            coverageKind: 'executable' as const,
          },
        ]),
      ),
      selectedInvocationId: 'first-child',
      onSelectInvocation,
    });
    expect(
      screen.findByTestId('workflow-run-steps-first-list-root'),
    ).toBeTruthy();
    expect(
      screen.findByTestId('workflow-run-steps-second-list-root'),
    ).toBeTruthy();
    expect(
      screen.findAllByTestId('workflow-run-steps-first-occurrence-first-child'),
    ).not.toHaveLength(0);
    expect(
      screen.findByTestId('workflow-run-steps-first-occurrence-second-child'),
    ).toBeNull();
    await screen.pressByTestIdAsync(
      'workflow-run-steps-second-occurrence-second-child',
    );
    expect(onSelectInvocation).toHaveBeenCalledWith('second-child');
    const binding = screen.findByTestId(
      'workflow-run-steps-workflow-first-input-topic',
    );
    expect(
      binding?.findAll(
        (node) =>
          typeof node.type === 'string' &&
          typeof node.props.onChangeText === 'function',
      ),
    ).toHaveLength(0);
    // Accepted child content is already present: reading this run must not
    // ask for a fresh child catalog or offer an execution-looking Retry.
    expect(
      screen.findByTestId('workflow-run-steps-workflow-first-retry'),
    ).toBeNull();
    expect(
      screen.findByTestId('workflow-run-steps-workflow-second-retry'),
    ).toBeNull();
  });

  it('names the answering Session when reopening Steps for a dynamically selected participant', async () => {
    const participant = { kind: 'input', name: 'reviewer' } as const;
    const definition = createWorkflowDefinitionFixture({
      inputs: [{ name: 'reviewer', valueType: 'json', required: true }],
      blocks: [{ kind: 'step', id: 'review', execution: { participant }, document: { text: 'Review', references: [], attachments: [] },
        input: [], result: { kind: 'text' } }],
    });
    const root = createWorkflowInvocationIndexFixture({ id: 'root', lifecycle: 'completed' });
    const answer = createWorkflowInvocationIndexFixture({ id: 'answer', parentRecordId: root.id, sequence: '1', lifecycle: 'completed' });
    const materializedLeaves = [WorkflowMaterializedLeafV1Schema.parse({
      sourceKey: '$root', blockId: 'review', kind: 'step', selection: {}, authoredWorkspace: { kind: 'inherit' },
      executionTarget: { kind: 'detached_run' }, participantBindings: { reference: participant, selections: [] },
    })];
    const progress = WorkflowProgressEnvelopeV1Schema.parse({
      kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: answer.attempt, logicalInvocationRecordId: answer.id,
      invocationPath: { blockId: 'review', scope: [] },
      execution: { kind: 'session', sessionId: 'answering-session', localInputId: 'review-input' },
    });
    const screen = await renderContent({ view: 'flow', definition, materializedLeaves, invocations: [root, answer],
      selectedInvocationId: answer.id, invocationProgressById: new Map([[answer.id, progress]]),
      sessionDisplayLabelsById: new Map([['answering-session', 'Release reviewer']]) });
    try {
      await screen.updateContent({ view: 'steps' });
      expect(screen.findByTestId('workflow-run-steps-step-review-card-title')?.props.children).toBe('Release reviewer');
    } finally { await screen.unmount(); }
  });

  it('scopes nested Steps to the selected occurrence of a repeated Workflow call', async () => {
    const workflowRef = 'builtin:child-review';
    const definition = createWorkflowDefinitionFixture({ blocks: [{
      kind: 'loop', id: 'rounds', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } },
      body: [{ kind: 'workflow', id: 'call', workflowRef, input: {} }],
    }] });
    const selections = (['codex', 'claude'] as const).map(agent => {
      const agentTarget = { kind: 'agent' as const, identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[agent] };
      const modelSelection = { v: 1 as const, updatedAt: 1, ref: {
        agentTargetKey: `agent:happier.agent.${agent}/${agent}`, providerConnectionId: null, modelId: `${agent}-review-model`,
      } };
      const selection = { agentTarget, modelSelection };
      return { value: selection, selection, executionTarget: { kind: 'detached_run' as const } };
    });
    const analyze = createWorkflowDefinitionFixture().blocks[0]!;
    const child = createWorkflowDefinitionFixture({
      blocks: [analyze, { ...analyze, id: 'first-only' }, { ...analyze, id: 'never-ran' }],
    });
    const materializedLeaves = child.blocks.map(({ id }) => WorkflowMaterializedLeafV1Schema.parse({
      sourceKey: workflowRef, blockId: id, kind: 'step',
      selection: selections[0]!.selection, authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: 'detached_run' },
      engineBindings: { reference: { kind: 'input', name: 'engine' }, selections },
    }));
    const root = createWorkflowInvocationIndexFixture({ id: 'root', lifecycle: 'completed' });
    const loop = createWorkflowInvocationIndexFixture({ id: 'loop', parentRecordId: root.id, sequence: '1', lifecycle: 'completed' });
    const frames = selections.map(({ value }, index) => {
      const iteration = createWorkflowInvocationIndexFixture({
        id: `iteration-${index}`, parentRecordId: loop.id, sequence: String(2 + index * 4),
        memberOrdinal: String(index), lifecycle: 'completed',
      });
      const call = createWorkflowInvocationIndexFixture({
        id: `call-${index}`, parentRecordId: iteration.id, sequence: String(3 + index * 4), lifecycle: 'completed',
      });
      const leaf = createWorkflowInvocationIndexFixture({
        id: `leaf-${index}`, parentRecordId: call.id, sequence: String(4 + index * 4), lifecycle: 'completed',
      });
      const scope = [{ kind: 'iteration' as const, blockId: 'rounds', index }];
      const callProgress = WorkflowProgressEnvelopeV1Schema.parse({
        kind: 'happier.workflow-progress.v1', blockKind: 'workflow', invocationPath: { blockId: 'call', scope },
        attempt: call.attempt, logicalInvocationRecordId: call.id,
        container: { kind: 'body', nextBlockOrdinal: '1', frameInputs: { engine: value } },
      });
      const leafProgress = WorkflowProgressEnvelopeV1Schema.parse({
        kind: 'happier.workflow-progress.v1', blockKind: 'step',
        invocationPath: { blockId: 'analyze', scope: [...scope, { kind: 'workflow', blockId: 'call' }] },
        attempt: leaf.attempt, logicalInvocationRecordId: leaf.id,
      });
      return { iteration, call, leaf, callProgress, leafProgress };
    });
    const firstOnly = createWorkflowInvocationIndexFixture({
      id: 'first-only-leaf', parentRecordId: frames[0]!.call.id, sequence: '5',
      memberOrdinal: '1', lifecycle: 'completed',
    });
    const firstOnlyProgress = WorkflowProgressEnvelopeV1Schema.parse({
      ...frames[0]!.leafProgress,
      invocationPath: { ...frames[0]!.leafProgress.invocationPath, blockId: 'first-only' },
      logicalInvocationRecordId: firstOnly.id,
    });
    const onSelectInvocation = vi.fn();
    const screen = await renderContent({
      view: 'steps', definition, frozenChildren: { [workflowRef]: child }, materializedLeaves,
      invocations: [root, loop, ...frames.flatMap(({ iteration, call, leaf }, index) =>
        index === 0 ? [iteration, call, leaf, firstOnly] : [iteration, call, leaf])],
      invocationProgressById: new Map([
        ...frames.flatMap(({ call, leaf, callProgress, leafProgress }) =>
          [[call.id, callProgress], [leaf.id, leafProgress]] as const),
        [firstOnly.id, firstOnlyProgress] as const,
      ]),
      selectedInvocationId: frames[0]!.leaf.id,
      onSelectInvocation,
    });
    const engine = (id: string) => screen.findByTestId(`workflow-run-steps-call-step-${id}-card-title`)?.props.children;
    const firstOnlyOpen = 'workflow-run-steps-call-occurrence-first-only-leaf';
    const analyzePicker = 'workflow-run-steps-call-analyze-select-occurrence';
    expect(engine('analyze')).toMatch(/Codex.*codex-review-model/);
    expect(engine('first-only')).toMatch(/Codex.*codex-review-model/);
    expect(screen.findByTestId(firstOnlyOpen)).not.toBeNull();

    const unchangedRowId = 'workflow-run-steps-call-never-ran-block';
    expect(arrivalCosts.get(unchangedRowId)).toBeDefined();
    arrivalCosts.get(unchangedRowId)?.reset();
    await screen.updateContent({ selectedInvocationId: frames[1]!.leaf.id });
    expect(engine('analyze')).toMatch(/Claude.*claude-review-model/);
    expect(arrivalCosts.get(unchangedRowId)?.read().renders).toBe(0);
    expect(screen.findByTestId(firstOnlyOpen)).toBeNull();
    expect(screen.findByTestId(analyzePicker)).toBeNull();
    await screen.pressByTestIdAsync('workflow-run-steps-call-occurrence-leaf-1');
    expect(onSelectInvocation).toHaveBeenLastCalledWith(frames[1]!.leaf.id);

    await screen.updateContent({ selectedInvocationId: frames[1]!.call.id });
    expect(screen.findByTestId(firstOnlyOpen)).toBeNull();

    await screen.updateContent({ selectedInvocationId: null });
    expect(screen.findByTestId(firstOnlyOpen)).not.toBeNull();
    expect(screen.findByTestId(analyzePicker)).not.toBeNull();

    await screen.updateContent({ selectedInvocationId: frames[0]!.leaf.id });
    expect(engine('analyze')).toMatch(/Codex.*codex-review-model/);
    expect(screen.findByTestId(firstOnlyOpen)).not.toBeNull();
    expect(screen.findByTestId(analyzePicker)).toBeNull();

    // While history has not brought the call of a row yet, the row stays reachable.
    await screen.updateContent({ invocations: [root, loop, frames[0]!.iteration, frames[0]!.call, frames[0]!.leaf, firstOnly, frames[1]!.leaf] });
    expect(screen.findByTestId(analyzePicker)).not.toBeNull();
  });

  it('states a single occurrence lifecycle once in the Steps document and keeps it selectable', async () => {
    const onSelectInvocation = vi.fn();
    const invocation = createWorkflowInvocationIndexFixture({
      id: 'finished',
      lifecycle: 'completed',
    });
    const screen = await renderContent({
      view: 'steps',
      invocations: [invocation],
      onSelectInvocation,
      selectedInvocationId: invocation.id,
      invocationStructure: new Map([
        [
          invocation.id,
          {
            invocationId: invocation.id,
            blockId: 'analyze',
            nodeId: 'analyze',
            occurrence: [],
            isFrame: false,
            coverageKind: 'executable' as const,
          },
        ],
      ]),
    });
    const document = screen.findByTestId('workflow-run-steps-list-root');
    expect(document).not.toBeNull();
    // Badge content may contain nested children; count the painted status, not a JSX prop shape.
    const status = document?.findAll(
      (node) =>
        typeof node.type === 'string' &&
        node.children.filter((child) => typeof child === 'string').join('') ===
          'workflows.invocationState.completed',
    );
    expect(status).toHaveLength(1);
    await screen.pressByTestIdAsync('workflow-run-steps-occurrence-finished');
    expect(onSelectInvocation).toHaveBeenCalledWith('finished');
  });

  it.each(['owner', 'view'] as const)(
    'offers Discuss only from the exact Session input grant (%s)',
    async (level) => {
      const store = getStorage();
      const prior = store.getState().sessions;
      const session = createSessionFixture({
        id: 'discussion-session',
        access: createSessionAccessFixture(level),
      });
      store.setState({ sessions: { ...prior, [session.id]: session } });
      let discuss: (() => void) | undefined;
      try {
        await renderContent({
          selectedInvocationId: 'inv-1',
          selectedInvocationProgress: {
            kind: 'happier.workflow-progress.v1',
            blockKind: 'step',
            invocationPath: { blockId: 'analyze', scope: [] },
            attempt: '0',
            logicalInvocationRecordId: 'inv-1',
            execution: {
              kind: 'session',
              sessionId: session.id,
              localInputId: 'input-1',
            },
          },
          renderReviewCard: (onDiscuss) => {
            discuss = onDiscuss;
            return React.createElement('ReviewSlot');
          },
        });
        expect(typeof discuss === 'function').toBe(level === 'owner');
      } finally {
        await act(async () => store.setState({ sessions: prior }));
      }
    },
  );

  it('covers the exact phone conversation with one canonical review card, not a second inline card', async () => {
    viewport.window = { width: 390, height: 844 };
    const screen = await renderContent({
      active: true,
      invocationPage: true,
      selectedInvocationId: 'inv-1',
      onOpenSession: vi.fn(),
      selectedInvocationProgress: {
        kind: 'happier.workflow-progress.v1',
        blockKind: 'step',
        invocationPath: { blockId: 'analyze', scope: [] },
        attempt: '0',
        logicalInvocationRecordId: 'inv-1',
        execution: {
          kind: 'session',
          sessionId: 'step-session',
          localInputId: 'input-1',
        },
      },
      renderReviewCard: () => React.createElement('ReviewSlot'),
    });
    expect(
      screen.findByTestId('session-in-pane-inactive:step-session'),
    ).toBeTruthy();
    expect(screen.findAllByType('ReviewSlot' as never)).toHaveLength(1);
    expect(screen.visibleModals()).toHaveLength(1);
    expect(screen.visibleModals()[0]).toMatchObject({
      chrome: { testID: 'workflow-run-review-modal' },
      props: { card: expect.anything() },
    });
    const modalId = screen.visibleModals()[0].id;
    await screen.update(
      React.createElement(WorkflowRunContent, {
        ...(screen.findByType(WorkflowRunContent).props as ContentProps),
        renderReviewCard: () =>
          React.createElement('ReviewSlot', { publication: 'updated' }),
      }),
    );
    expect(screen.visibleModals().map((modal) => modal.id)).toEqual([modalId]);
    expect(screen.findAllByType('ReviewSlot' as never)).toHaveLength(1);
    expect(screen.findByType('ReviewSlot' as never).props.publication).toBe(
      'updated',
    );
    // Publishing fresh held content must retain the sheet's title band and presentation.
    const { ModalCardFrame } = await import('@/modal/components/card/ModalCardFrame');
    const sheet = screen.findAllByType(ModalCardFrame)
      .find((node) => node.props.testID === 'workflow-run-review-modal');
    expect(sheet?.props.title).toBe('workflows.run.untitled');
    expect(sheet?.props.presentation).toBe('sheet');
    // A route departure retires the owned sheet while the shell's provider remains mounted.
    await screen.update(<></>);
    expect(screen.visibleModals()).toEqual([]);
  });

  it('closes a phone hold back to the Run, and reopens it with its external draft', async () => {
    viewport.window = { width: 390, height: 844 };
    const drafts = new Map<string, WorkflowReviewDraft>();
    const progress: NonNullable<ContentProps['selectedInvocationProgress']> = {
      kind: 'happier.workflow-progress.v1',
      blockKind: 'wait',
      invocationPath: { blockId: 'held', scope: [] },
      attempt: '0',
      logicalInvocationRecordId: 'held-1',
    };
    let exactId = 'held-1';
    let currentProgress = progress;
    const renderReviewCard = (
      _discuss?: () => void,
      placement?: Readonly<{ compact: boolean }>,
    ) => {
      const id = exactId;
      return (
        <WorkflowReviewCard
          progress={currentProgress}
          contract={{ kind: 'text' }}
          waitForYou
          contentRevision="7"
          draft={drafts.get(id)}
          onChangeDraft={(next) => {
            if (next) drafts.set(id, next);
            else drafts.delete(id);
          }}
          onComplete={async () => {}}
          primaryActionPlacement={placement?.compact ? 'footer' : 'inline'}
        />
      );
    };
    const onDeselectInvocation = vi.fn();
    const review = { active: true, reviewInPlace: true, onDeselectInvocation, selectedInvocationId: exactId, selectedInvocationProgress: progress, renderReviewCard };
    const screen = await renderContent(review);
    expect(screen.findByTestId('workflow-run-invocations')).not.toBeNull();
    expect(screen.findByTestId('workflow-run-view:flow')).toBeNull(); // Cockpit navigation belongs to the mounted phone host.
    expect(screen.findByTestId('workflow-run-selected-header')).toBeNull();
    expect(screen.visibleModals()).toHaveLength(1);
    const firstId = screen.visibleModals()[0].id;
    await act(async () => {
      screen.changeTextByTestId('workflow-review-editor', 'My retained answer');
    });
    await screen.pressByTestIdAsync('modal-card-close');
    expect(screen.visibleModals()).toEqual([]);
    await act(async () => {
      await new Promise((resolve) =>
        setTimeout(resolve, motionTokens.overlay.modal.exitMs),
      );
    });
    expect(screen.findAllByType(WorkflowReviewCard)).toHaveLength(0);
    expect(screen.findByTestId('workflow-run-view:flow')).toBeNull(); // Cockpit navigation belongs to the mounted phone host.
    expect(onDeselectInvocation).toHaveBeenCalledTimes(1);
    expect(screen.findByTestId('workflow-run-open-review')).toBeNull();
    await screen.updateContent({ ...review, selectedInvocationId: null, selectedInvocationProgress: null, renderReviewCard: undefined });
    await screen.updateContent(review);
    expect(screen.visibleModals()).toHaveLength(1);
    const reopenedId = screen.visibleModals()[0].id;
    expect(reopenedId).not.toBe(firstId);
    expect(screen.findByTestId('workflow-review-editor')?.props.value).toBe(
      'My retained answer',
    );
    await screen.pressByTestIdAsync('modal-card-close');
    expect(screen.visibleModals()).toEqual([]);
    await act(async () => {
      await new Promise((resolve) =>
        setTimeout(resolve, motionTokens.overlay.modal.exitMs),
      );
    });
    expect(screen.findAllByType(WorkflowReviewCard)).toHaveLength(0);
    exactId = 'held-2';
    currentProgress = {
      ...progress,
      attempt: '1',
      previousAttemptRecordId: 'held-1',
    };
    await screen.update(
      React.createElement(WorkflowRunContent, {
        ...(screen.findByType(WorkflowRunContent as never)
          ?.props as ContentProps),
        selectedInvocationId: exactId,
        selectedInvocationProgress: currentProgress,
      }),
    );
    expect(screen.visibleModals()).toHaveLength(1);
    expect(screen.visibleModals()[0].id).not.toBe(reopenedId);
    expect(screen.findByTestId('workflow-review-editor')?.props.value).toBe('');
    expect(drafts.get('held-1')?.text).toBe('My retained answer');
  });

  it('opens the exact previous attempt from a failed generation without choosing its value', async () => {
    const onSelectInvocation = vi.fn();
    const screen = await renderContent({
      selectedInvocationId: 'generation-2',
      onSelectInvocation,
      selectedInvocationProgress: {
        kind: 'happier.workflow-progress.v1',
        blockKind: 'step',
        invocationPath: { blockId: 'analyze', scope: [] },
        attempt: '1',
        logicalInvocationRecordId: 'analyze',
        previousAttemptRecordId: 'published-1',
        reason: { code: 'generation_failed' },
      },
    });
    await screen.pressByTestIdAsync('workflow-run-previous-attempt');
    expect(onSelectInvocation).toHaveBeenCalledWith('published-1');
  });

  it('never gives an Action leaf a conversation even when a stale Session override remains', async () => {
    let discuss: (() => void) | undefined;
    const screen = await renderContent({
      selectedInvocationId: 'action-1',
      selectedSessionId: 'stale-session',
      selectedInvocationProgress: {
        kind: 'happier.workflow-progress.v1',
        blockKind: 'action',
        invocationPath: { blockId: 'notify', scope: [] },
        attempt: '0',
        logicalInvocationRecordId: 'action-1',
      },
      renderReviewCard: (onDiscuss) => {
        discuss = onDiscuss;
        return React.createElement('ReviewSlot');
      },
    });
    expect(
      screen.findByTestId('session-in-pane-inactive:stale-session'),
    ).toBeNull();
    expect(discuss).toBeUndefined();
  });

  describe('a held step, said once and reviewed in one scroller', () => {
    it('omits hold navigation when only one hold is loaded', async () => {
      const screen = await renderContent({
        run: createWorkflowRunSummaryFixture({ state: 'waiting_for_review', attentionRequired: true }),
        selectedInvocationId: 'only-hold',
        invocations: [createWorkflowInvocationIndexFixture({ id: 'only-hold', parentRecordId: 'root', lifecycle: 'waiting_for_review' })],
        invocationProgressById: openedLeafProgress('only-hold'),
        renderReviewCard: () => React.createElement('ReviewSlot'),
      });
      expect(screen.findByTestId('workflow-run-previous-hold')).toBeNull();
      expect(screen.findByTestId('workflow-run-next-hold')).toBeNull();
      expect(screen.findAllByType('ReviewSlot')).toHaveLength(1);
    });

    it('walks the loaded attention window in its published order', async () => {
      const onSelectInvocation = vi.fn();
      const screen = await renderContent({
        run: createWorkflowRunSummaryFixture({ state: 'waiting_for_review', attentionRequired: true }),
        selectedInvocationId: 'first-hold', onSelectInvocation,
        invocations: ['first-hold', 'next-hold'].map((id) => createWorkflowInvocationIndexFixture({ id, parentRecordId: 'root', lifecycle: 'waiting_for_review' })),
        invocationProgressById: new Map(['first-hold', 'next-hold'].map((id) => [id, WorkflowProgressEnvelopeV1Schema.parse({
          kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'analyze', scope: [] },
          attempt: '0', logicalInvocationRecordId: id,
        })])),
        renderReviewCard: () => React.createElement('ReviewSlot'),
      });
      expect(screen.findByTestId('workflow-run-previous-hold')?.props.disabled).toBe(true);
      await screen.pressByTestIdAsync('workflow-run-next-hold');
      expect(onSelectInvocation).toHaveBeenCalledWith('next-hold');
      await screen.update(<WorkflowRunContent {...screen.contentProps} selectedInvocationId="next-hold" attentionHasMore />);
      expect(screen.findByTestId('workflow-run-next-hold')?.props.disabled).toBe(true);
      expect(screen.getTextContent()).toContain('workflows.run.holdsPosition:{"current":2,"total":2,"more":true}');
      await screen.pressByTestIdAsync('workflow-run-previous-hold');
      expect(onSelectInvocation).toHaveBeenLastCalledWith('first-hold');
    });
    const sessionProgress = (sessionId: string): NonNullable<ContentProps['selectedInvocationProgress']> => ({
      kind: 'happier.workflow-progress.v1',
      blockKind: 'step',
      invocationPath: { blockId: 'analyze', scope: [] },
      attempt: '0',
      logicalInvocationRecordId: 'inv-1',
      execution: { kind: 'session', sessionId, localInputId: 'input-1' },
    });
    const withSession = async (level: 'owner' | 'view', run: () => Promise<void>) => {
      const store = getStorage();
      const prior = store.getState().sessions;
      const session = createSessionFixture({ id: 'review-session', access: createSessionAccessFixture(level) });
      store.setState({ sessions: { ...prior, [session.id]: session } });
      try {
        await run();
      } finally {
        await act(async () => store.setState({ sessions: prior }));
      }
    };

    it('pages to the next and previous hold from the phone header after Discuss', async () => {
      viewport.window = { width: 390, height: 844 };
      await withSession('owner', async () => {
        const onSelectInvocation = vi.fn();
        const holds = ['first-hold', 'next-hold'] as const;
        const contentRevision = '0';
        const progress = new Map(holds.map(id => [id, {
          ...sessionProgress('review-session'), logicalInvocationRecordId: id,
        }]));
        const renderReviewCard = (id: typeof holds[number]) => (onDiscuss?: () => void) => (
          <WorkflowReviewCard progress={progress.get(id)!} contract={{ kind: 'text' }}
            waitForYou={false} contentRevision={contentRevision} draft={undefined}
            onChangeDraft={() => {}} onComplete={async () => {}} onDiscuss={onDiscuss} lifecycle="waiting_for_review" />
        );
        const screen = await renderContent({
          active: true,
          invocationPage: true,
          run: createWorkflowRunSummaryFixture({ state: 'waiting_for_review', attentionRequired: true }),
          selectedInvocationId: holds[0],
          selectedInvocationProgress: progress.get(holds[0]),
          invocationProgressById: progress,
          invocations: holds.map(id => createWorkflowInvocationIndexFixture({ id, parentRecordId: 'root', lifecycle: 'waiting_for_review', contentRevision })),
          onSelectInvocation,
          renderReviewCard: renderReviewCard(holds[0]),
        });
        const pressHeaderPager = async (direction: 'next' | 'previous') => {
          expect(screen.visibleModals()).toHaveLength(1);
          await screen.pressByTestIdAsync('workflow-review-discuss');
          expect(screen.visibleModals()).toEqual([]);
          const header = screen.findByTestId('workflow-run-selected-header');
          expect(header).not.toBeNull();
          const testID = `workflow-run-${direction}-hold`;
          const button = header?.findAll(node => node.props.testID === testID && typeof node.props.onPress === 'function').at(-1);
          await pressTestInstanceAsync(button, testID);
        };
        await pressHeaderPager('next');
        expect(onSelectInvocation).toHaveBeenLastCalledWith(holds[1]);
        await screen.update(<WorkflowRunContent {...screen.contentProps}
          selectedInvocationId={holds[1]} selectedInvocationProgress={progress.get(holds[1])}
          renderReviewCard={renderReviewCard(holds[1])} />);
        await pressHeaderPager('previous');
        expect(onSelectInvocation).toHaveBeenLastCalledWith(holds[0]);
      });
    });

    it('keeps a wide held result and its conversation available together through Discuss and back', async () => {
      await withSession('owner', async () => {
        let discuss: (() => void) | undefined;
        const screen = await renderContent({
          selectedInvocationId: 'inv-1',
          invocations: [createWorkflowInvocationIndexFixture({ id: 'inv-1' })],
          selectedInvocationProgress: sessionProgress('review-session'),
          renderReviewCard: (onDiscuss) => {
            discuss = onDiscuss;
            return React.createElement('ReviewSlot');
          },
        });
        expect(screen.findAllByType('ReviewSlot' as never)).toHaveLength(1);
        expect(screen.findByTestId('session-in-pane-inactive:review-session')).toBeTruthy();

        await act(async () => discuss?.());
        expect(screen.findAllByType('ReviewSlot' as never)).toHaveLength(0);
        expect(screen.findByTestId('session-in-pane-inactive:review-session')).toBeTruthy();

        // The page is inactive here so no live transcript mounts, which also disables the control; its handler is what returns.
        const reopen = screen.findAll((node) => node.props.testID === 'workflow-run-open-review' && typeof node.props.onPress === 'function')[0];
        await act(async () => reopen?.props.onPress());
        expect(screen.findAllByType('ReviewSlot' as never)).toHaveLength(1);
        expect(screen.findByTestId('session-in-pane-inactive:review-session')).toBeTruthy();
      });
    });

    it('still reaches the conversation when the person may read it but not reply', async () => {
      await withSession('view', async () => {
        const screen = await renderContent({
          selectedInvocationId: 'inv-1',
          invocations: [createWorkflowInvocationIndexFixture({ id: 'inv-1' })],
          selectedInvocationProgress: sessionProgress('review-session'),
          renderReviewCard: () => React.createElement('ReviewSlot'),
        });
        expect(screen.findByTestId('session-in-pane-inactive:review-session')).toBeTruthy();
      });
    });

    it('keeps the overall status while Needs you names the held work', async () => {
      const screen = await renderContent({
        run: createWorkflowRunSummaryFixture({ state: 'waiting_for_review', attentionRequired: true }),
        invocations: [
          createWorkflowInvocationIndexFixture({ id: 'held', parentRecordId: 'root', lifecycle: 'waiting_for_review' }),
        ],
        invocationProgressById: openedLeafProgress('held'),
        selectedInvocationId: null,
      });
      expect(screen.findByTestId('workflow-run-needs-you')).toBeTruthy();
      expect(screen.findByTestId('workflow-run-outcome')).toBeTruthy();
      expect(screen.findByTestId('workflow-run-invocations-word-held')).toBeNull();
    });

    it('leaves agent and attempt identity out of a human Wait header', async () => {
      const invocation = createWorkflowInvocationIndexFixture({ id: 'held', lifecycle: 'waiting_for_review' });
      const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
        blockKind: 'wait', attempt: invocation.attempt, logicalInvocationRecordId: invocation.id,
        invocationPath: { blockId: 'confirm', scope: [] } });
      const screen = await renderContent({
        definition: createWorkflowDefinitionFixture({ blocks: [{ kind: 'wait', id: 'confirm', name: 'Confirm the release',
          document: { text: 'Review the release summary.', references: [], attachments: [] } }] }),
        invocations: [invocation], selectedInvocationId: invocation.id,
        selectedInvocationProgress: progress, invocationProgressById: new Map([[invocation.id, progress]]),
      });
      const header = screen.findAllByTestId('workflow-run-selected-header')
        .concat(screen.findAllByTestId('details-pane.header'))
        .find((node) => typeof node.props.subtitle === 'string');
      expect(header).toBeDefined();
      expect(header?.props.subtitle).not.toMatch(/attempt/iu);
    });

    it('keeps the outcome when it says something the hold does not, as a Run that is stopping does', async () => {
      const screen = await renderContent({
        run: createWorkflowRunSummaryFixture({ state: 'waiting_for_review', attentionRequired: true }),
        cancelRequested: true,
        invocations: [
          createWorkflowInvocationIndexFixture({ id: 'held', parentRecordId: 'root', lifecycle: 'waiting_for_review' }),
        ],
        invocationProgressById: openedLeafProgress('held'),
        selectedInvocationId: null,
      });
      expect(screen.findByTestId('workflow-run-outcome')).toBeTruthy();
    });

    it('lists Activity in the order the work ran, though the window puts held rows first', async () => {
      const row = (id: string, sequence: string) => createWorkflowInvocationIndexFixture({ id, sequence, parentRecordId: 'root' });
      const screen = await renderContent({
        view: 'activity',
        invocations: [row('held-c', '30'), row('first-a', '9'), row('second-b', '10')],
      });
      const prefix = 'workflow-run-invocations-time-';
      const order = screen.findAll((node) => typeof node.props.testID === 'string' && node.props.testID.startsWith(prefix))
        .map((node) => String(node.props.testID).slice(prefix.length));
      // The list mounts its window from the top, so the earliest work must lead it.
      expect([...new Set(order)].slice(0, 2)).toEqual(['first-a', 'second-b']);
    });
  });

  it('leads with the outcome and the Run origin', async () => {
    const screen = await renderContent();

    expect(screen.findByTestId('workflow-run-outcome')).toBeTruthy();
    // The origin is the first fact of the header's meta line.
    expect(
      screen
        .findByTestId('workflow-run-header-meta')
        ?.findAll((node) => node.props.testID === 'workflow-run-origin').length,
    ).toBeGreaterThan(0);
  });

  it('uses confirmed summary attention before held private rows finish loading', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        state: 'claimed',
        attentionRequired: true,
      }),
      invocations: [],
      invocationsLoaded: false,
    });
    const outcome = screen.getTextContent();
    expect(outcome).toContain('workflows.review.waitTitle');
    expect(outcome).not.toContain('workflows.runState.claimed');
  });

  it('says nothing about the origin of a Run you started yourself (DESIGN-13)', async () => {
    // "Started directly · MacBook Pro · Started 12:00" said "started" twice for the unremarkable case.
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        id: 'run-1',
        state: 'running',
        origin: { kind: 'direct' },
      }),
    });
    expect(
      screen
        .findByTestId('workflow-run-header-meta')
        ?.findAll((node) => node.props.testID === 'workflow-run-origin')
        .length ?? 0,
    ).toBe(0);
  });

  it('says a held Wait-for-you status once, as the first words of the outcome, and offers Map · Steps · Activity', async () => {
    const definition = createWorkflowDefinitionFixture({
      blocks: [
        {
          kind: 'wait',
          id: 'confirm',
          document: {
            text: 'Confirm the release',
            references: [],
            attachments: [],
          },
        },
      ],
    });
    const screen = await renderContent({
      definition,
      run: createWorkflowRunSummaryFixture({
        id: 'run-1',
        state: 'waiting_for_review',
      }),
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'root',
          parentRecordId: null,
          memberOrdinal: '0',
          sequence: '0',
        }),
        createWorkflowInvocationIndexFixture({
          id: 'held',
          parentRecordId: 'root',
          memberOrdinal: '0',
          sequence: '1',
          lifecycle: 'waiting_for_review',
        }),
      ],
    });
    // The overall status remains while Needs you names the human step.
    expect(screen.findByTestId('workflow-run-state')).toBeNull();
    expect(screen.findByTestId('workflow-run-outcome')).toBeTruthy();
    // A Wait-for-you step never borrows the review hold's word.
    const text = screen.getTextContent();
    expect(screen.findByTestId('workflow-run-needs-you')).toBeTruthy();
    // A Wait that keeps its default name says it once ("Wait for you"), never "Wait for you is waiting for you".
    expect(text).not.toContain('workflows.run.attentionWaitRow');
    expect(text).toContain('workflows.page.blocks.waitTitle');
    expect(text).not.toContain('workflows.runState.waiting_for_review');
    expect(text).not.toContain('workflows.invocationState.waiting_for_review');
    expect(text.indexOf('workflows.tabs.map')).toBeGreaterThan(-1);
    expect(text.indexOf('workflows.tabs.map')).toBeLessThan(
      text.indexOf('workflows.tabs.steps'),
    );
    expect(text.indexOf('workflows.tabs.steps')).toBeLessThan(
      text.indexOf('workflows.tabs.activity'),
    );
  });

  it('says a Run waiting on a named Wait-for-you step waits for you once, with the step named in Needs you (U8 R4 A1)', async () => {
    const definition = createWorkflowDefinitionFixture({
      blocks: [
        {
          kind: 'wait',
          id: 'approve',
          name: 'Approve pull request setup',
          document: { text: 'Continue to prepare the PR, or stop this run.', references: [], attachments: [] },
        },
      ],
    });
    const screen = await renderContent({
      definition,
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'waiting_for_review' }),
      invocations: [
        createWorkflowInvocationIndexFixture({ id: 'root', parentRecordId: null, memberOrdinal: '0', sequence: '0' }),
        createWorkflowInvocationIndexFixture({
          id: 'held', parentRecordId: 'root', memberOrdinal: '0', sequence: '1', lifecycle: 'waiting_for_review',
        }),
      ],
    });
    const outcome = String(screen.findByTestId('workflow-run-outcome')?.props.children);
    // The status word already says it waits for the person; the line does not say it again about the step.
    expect(outcome).not.toContain('workflows.run.attentionWaitSentence');
    expect(outcome).not.toContain('Approve pull request setup');
    const needsYou = screen.findByTestId('workflow-run-needs-you');
    expect(needsYou).toBeTruthy();
    const listed = screen.getTextContent();
    expect(listed).toContain('Approve pull request setup');
    // Under "Needs you" the row names the step; it does not repeat "is waiting for you".
    expect(listed).not.toContain('workflows.run.attentionWaitRow');
  });

  it.each([1440, 390])('keeps run controls available while the selected Wait cannot act at %i px', async (width) => {
    viewport.window = { width, height: 844 };
    const definition = createWorkflowDefinitionFixture({
      blocks: [{ kind: 'wait', id: 'approve', name: 'Approve pull request setup',
        document: { text: 'Continue to prepare the PR, or stop this run.', references: [], attachments: [] } }],
    });
    const onCancel = vi.fn();
    const base = {
      definition,
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'waiting_for_review', availability: { cancel: true, pause: true } }),
      invocations: [
        createWorkflowInvocationIndexFixture({ id: 'root', parentRecordId: null, memberOrdinal: '0', sequence: '0' }),
        createWorkflowInvocationIndexFixture({
          id: 'held', parentRecordId: 'root', memberOrdinal: '0', sequence: '1', lifecycle: 'waiting_for_review',
        }),
      ],
      onCancel,
      onPause: vi.fn(),
      renderReviewCard: () => React.createElement('ReviewSlot'),
    } as const;
    const open = await renderContent({ ...base, selectedInvocationId: 'held' });
    expect(open.findByTestId('workflow-run-cancel')).not.toBeNull();
    expect(open.findByTestId('workflow-run-pause')).not.toBeNull();
    const menu = open.findAllByType(ItemRowActions).flatMap((node) => node.props.actions as readonly { id: string }[]);
    expect(menu.map((action) => action.id)).not.toContain('workflow-run-cancel');
    await open.unmount();
    const confirmed = await renderContent({ ...base, selectedInvocationId: 'held', reviewOffersRunStop: true });
    expect(confirmed.findByTestId('workflow-run-cancel')).toBeNull();
    expect(confirmed.findByTestId('workflow-run-pause')).not.toBeNull();
    await confirmed.unmount();
    const closed = await renderContent({ ...base, selectedInvocationId: null });
    expect(closed.findByTestId('workflow-run-cancel')).toBeTruthy();
  });

  it('explains why the current Session step is waiting for its pool', async () => {
    const store = getStorage();
    const prior = store.getState().sessions;
    const poolWaitingInputLocalIds = ['workflow-input'];
    const issue = { v: 1, scope: 'primary_session', status: 'failed', source: 'stream_error',
      code: 'no_eligible_member', occurredAt: 1, failureCause: {
        code: 'no_eligible_member', phase: 'turn_start', failureReason: 'unknown', poolWaitingInputLocalIds,
      } } as const;
    const session = createSessionFixture({ id: 'pooled-workflow-session', active: true,
      latestTurnStatus: 'failed', lastRuntimeIssue: issue });
    store.setState({ sessions: { ...prior, [session.id]: session } });
    try {
      const screen = await renderContent({
        definition: createWorkflowDefinitionFixture({ blocks: [{ kind: 'step', id: 'two', name: 'Two',
          document: { text: 'Two', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] }),
        run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'running' }),
        invocations: [
          createWorkflowInvocationIndexFixture({ id: 'root', parentRecordId: null, memberOrdinal: '0', sequence: '0' }),
          createWorkflowInvocationIndexFixture({ id: 'two', parentRecordId: 'root', memberOrdinal: '0', sequence: '1', lifecycle: 'running' }),
        ],
        invocationStructure: new Map([
          ['root', { invocationId: 'root', blockId: '$root', nodeId: null, occurrence: [], isFrame: true, coverageKind: 'structural' }],
          ['two', { invocationId: 'two', blockId: 'two', nodeId: 'two', occurrence: [], isFrame: false, coverageKind: 'executable' }],
        ]),
        invocationProgressById: new Map([['two', WorkflowProgressEnvelopeV1Schema.parse({
          kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'two', scope: [] }, blockKind: 'step',
          attempt: '0', logicalInvocationRecordId: 'two',
          execution: { kind: 'session', sessionId: session.id, localInputId: 'workflow-input' },
        })]]),
      });
      const reason = () => screen.findByTestId('workflow-run-pool-wait-reason');
      expect(reason()?.props.children).toBe('connectedServices.diagnostics.body.no_eligible_group_member');
      await act(async () => store.setState({ sessions: { ...prior, [session.id]: { ...session,
        lastRuntimeIssue: { ...issue, failureCause: { ...issue.failureCause, poolWaitingInputLocalIds: ['other-input'] } },
      } } }));
      expect(reason()).toBeNull();
      await act(async () => store.setState({ sessions: { ...prior, [session.id]: {
        ...session, latestTurnStatus: 'in_progress',
      } } }));
      expect(reason()).toBeNull();
    } finally {
      await act(async () => store.setState({ sessions: prior }));
    }
  });

  it.each([
    ['running', 'running', 'runningStepSentence'],
    ['running', 'waiting_for_review', 'attentionReviewSentence'],
    ['running', 'waiting_for_approval', 'attentionApprovalSentence'],
    ['waiting_for_review', 'waiting_for_review', 'parkedReviewSentence'],
  ] as const)('explains a %s Run with a %s step through %s (07 §6.1)',
    async (state, lifecycle, sentenceKey) => {
      const definition = createWorkflowDefinitionFixture({
        blocks: [
          {
            kind: 'step',
            id: 'check',
            name: 'Check the release',
            document: {
              text: 'Check the release',
              references: [],
              attachments: [],
            },
            input: [],
            result: { kind: 'text' },
          },
        ],
      });
      const screen = await renderContent({
        definition,
        run: createWorkflowRunSummaryFixture({ id: 'run-1', state }),
        invocationStructure: new Map([
          ['root', { invocationId: 'root', blockId: '$root', nodeId: null, occurrence: [], isFrame: true, coverageKind: 'structural' }],
          ['review', { invocationId: 'review', blockId: 'check', nodeId: 'check',
            occurrence: [{ kind: 'item', blockId: 'files', index: 1 }], isFrame: false, coverageKind: 'executable' }],
        ]),
        invocations: [
          createWorkflowInvocationIndexFixture({
            id: 'root',
            parentRecordId: null,
            memberOrdinal: '0',
            sequence: '0',
          }),
          createWorkflowInvocationIndexFixture({
            id: 'review',
            parentRecordId: 'root',
            memberOrdinal: '0',
            sequence: '1',
            lifecycle,
          }),
        ],
      });
      const outcome = String(
        screen.findByTestId('workflow-run-outcome')?.props.children,
      );
      expect(outcome).toContain('workflows.run.outcomeLine');
      const approvalOnly = lifecycle === 'waiting_for_approval';
      expect(outcome).toContain(`"word":"${approvalOnly ? 'approvals.waitingForYou' : `workflows.runState.${state}`}"`);
      if (approvalOnly) {
        expect(screen.findByTestId('workflow-run-outcome-mark')?.findAll(node => node.props.name === 'hand').length)
          .toBeGreaterThan(0);
      }
      expect(outcome).toContain(`workflows.run.${sentenceKey}`);
      if (sentenceKey !== 'parkedReviewSentence') {
        expect(outcome).toContain('Check the release');
        expect(outcome).toContain('workflows.run.occurrenceItem');
      }
    },
  );

  it.each([
    ['a question', undefined, 'tools.askUserQuestion.trayWaits', 'attentionWaitSentence', 'attentionApprovalSentence'],
    ['a permission', true, 'approvals.waitingForYou', 'attentionApprovalSentence', 'attentionWaitSentence'],
  ] as const)('names %s of a step Session for what it is', async (_name, sessionPermissionPending, word, sentence, other) => {
    const screen = await renderContent({
      definition: createWorkflowDefinitionFixture({ blocks: [{ kind: 'step', id: 'check', name: 'Check the release',
        document: { text: 'Check the release', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] }),
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'running', attentionRequired: true }),
      invocationStructure: new Map([
        ['root', { invocationId: 'root', blockId: '$root', nodeId: null, occurrence: [], isFrame: true, coverageKind: 'structural' }],
        ['held', { invocationId: 'held', blockId: 'check', nodeId: 'check', occurrence: [], isFrame: false, coverageKind: 'executable' }],
      ]),
      invocations: [
        createWorkflowInvocationIndexFixture({ id: 'root', parentRecordId: null, memberOrdinal: '0', sequence: '0' }),
        createWorkflowInvocationIndexFixture({ id: 'held', parentRecordId: 'root', memberOrdinal: '0', sequence: '1', lifecycle: 'waiting_for_approval' }),
      ],
      invocationProgressById: new Map([['held', WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'check', scope: [] }, blockKind: 'step', attempt: '0', logicalInvocationRecordId: 'held',
        execution: { kind: 'session', sessionId: 'step-session', localInputId: 'input-1' },
        ...(sessionPermissionPending ? { sessionPermissionPending } : {}) })]]),
    });
    const outcome = String(screen.findByTestId('workflow-run-outcome')?.props.children);
    expect(outcome).toContain(`"word":"${word}"`);
    expect(outcome).toContain(`workflows.run.${sentence}`);
    expect(outcome).not.toContain(`workflows.run.${other}`);
    const row = screen.findAllByType(Item).find(item => item.props.testID === 'workflow-run-needs-you-step-held');
    expect(row?.props.subtitle).toBe(sessionPermissionPending ? 'workflows.invocationState.waiting_for_approval' : word);
  });

  it('says the Run is starting and removes Review when its Session startup hold clears', async () => {
    const run = createWorkflowRunSummaryFixture({ id: 'run-1', state: 'running' });
    const row = createWorkflowInvocationIndexFixture({
      id: 'start', parentRecordId: 'root', memberOrdinal: '0', sequence: '1', lifecycle: 'waiting_for_approval',
    });
    const root = createWorkflowInvocationIndexFixture({ id: 'root', parentRecordId: null, memberOrdinal: '0', sequence: '0' });
    const screen = await renderContent({
      run: { ...run, attentionRequired: true },
      definition: createWorkflowDefinitionFixture({ blocks: [{ kind: 'step', id: 'write', name: 'Write the file',
        document: { text: 'Write the file', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] }),
      invocationStructure: new Map([
        ['root', { invocationId: 'root', blockId: '$root', nodeId: null, occurrence: [], isFrame: true, coverageKind: 'structural' }],
        ['start', { invocationId: 'start', blockId: 'write', nodeId: 'write', occurrence: [], isFrame: false, coverageKind: 'executable' }],
      ]),
      invocations: [root, row],
      invocationProgressById: new Map([['start', WorkflowProgressEnvelopeV1Schema.parse({
        kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'write', scope: [] }, blockKind: 'step',
        attempt: '0', logicalInvocationRecordId: 'start', execution: {
          kind: 'action', actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, actionRequestId: 'request', localInputId: 'request',
          input: { creationKey: 'request' }, awaitedOperations: [{ key: 'startup', serverId: 'home', machineId: 'computer', operationId: 'op' }],
        },
      })]]),
    });
    expect(screen.findByTestId('workflow-run-needs-you-start')).toBeTruthy();
    await screen.updateContent({ run, invocations: [root, { ...row, lifecycle: 'running' }] });
    expect(screen.findByTestId('workflow-run-needs-you-start')).toBeNull();
    expect(String(screen.findByTestId('workflow-run-outcome')?.props.children)).toContain('"word":"workflows.start.starting"');
  });

  it('shows no usage line when the provider supplied none', async () => {
    const screen = await renderContent();

    expect(screen.findByTestId('workflow-run-usage')).toBeNull();
    expect(screen.getTextContent()).not.toContain(
      'workflows.run.usageUnavailable',
    );
  });

  it('does not claim complete child coverage while invocation history is paged', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'succeeded' }),
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          lifecycle: 'completed',
        }),
      ],
      invocationHistoryComplete: false,
    });

    expect(screen.getTextContent()).toContain('workflows.runState.succeeded');
    expect(screen.getTextContent()).not.toContain(
      'workflows.run.completedCount',
    );
  });

  it('hides the Needs you section entirely when nothing is actionable', async () => {
    const screen = await renderContent({
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          lifecycle: 'completed',
        }),
      ],
    });

    expect(screen.findAllByTestId('workflow-run-needs-you')).toHaveLength(0);
  });

  it('surfaces an actionable invocation in Needs you', async () => {
    const definition = createWorkflowDefinitionFixture({
      blocks: [
        {
          kind: 'step',
          id: 'analyze',
          document: {
            text: 'Analyze changes',
            references: [],
            attachments: [],
          },
          input: [],
          result: { kind: 'text' },
        },
      ],
    });
    const progress = {
      kind: 'happier.workflow-progress.v1' as const,
      invocationPath: { blockId: 'analyze', scope: [] },
      blockKind: 'step' as const,
      attempt: '0',
      logicalInvocationRecordId: 'inv-2',
    };
    const screen = await renderContent({
      definition,
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          lifecycle: 'completed',
        }),
        createWorkflowInvocationIndexFixture({
          id: 'inv-2',
          lifecycle: 'waiting_for_approval',
        }),
      ],
      invocationProgressById: new Map([['inv-2', progress]]),
    });

    expect(screen.findByTestId('workflow-run-needs-you')).toBeTruthy();
    expect(screen.findByTestId('workflow-run-needs-you-inv-2')).toBeTruthy();
    expect(screen.getTextContent()).toContain('Analyze changes');
    expect(screen.getTextContent()).not.toContain('inv-2');
    expect(screen.findAllByTestId('workflow-run-needs-you-inv-1')).toHaveLength(
      0,
    );
  });

  it('labels invocation rows from opened private progress and keeps the UUID in technical details', async () => {
    const invocation = createWorkflowInvocationIndexFixture({
      id: 'invocation-private-id',
      lifecycle: 'running',
    });
    const progress = {
      kind: 'happier.workflow-progress.v1' as const,
      invocationPath: { blockId: 'analyze', scope: [] },
      blockKind: 'step' as const,
      attempt: '0',
      logicalInvocationRecordId: invocation.id,
    };
    const screen = await renderContent({
      definition: createWorkflowDefinitionFixture({
        blocks: [
          {
            kind: 'step',
            id: 'analyze',
            document: {
              text: 'Analyze changes',
              references: [],
              attachments: [],
            },
            input: [],
            result: { kind: 'text' },
          },
        ],
      }),
      invocations: [invocation],
      selectedInvocationId: invocation.id,
      selectedInvocationProgress: progress,
      invocationProgressById: new Map([[invocation.id, progress]]),
    });

    expect(screen.getTextContent()).toContain('Analyze changes');
    expect(screen.getTextContent()).not.toContain('invocation-private-id');
    await openTechnicalDetails(screen);
    expect(screen.getTextContent()).toContain('invocation-private-id');
  });

  it('offers only the controls the canonical availability projection permits', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        id: 'run-1',
        state: 'running',
        availability: { pause: false, cancel: true, resumeBoundary: false },
      }),
      onPause: vi.fn(),
      onCancel: vi.fn(),
      onResume: vi.fn(),
    });

    expect(screen.findByTestId('workflow-run-cancel')).toBeTruthy();
    // `pause: false` is the owner saying this Run cannot pause; the UI must
    // not offer an inert button next to a reason it invented.
    expect(screen.findAllByTestId('workflow-run-pause')).toHaveLength(0);
    expect(screen.findAllByTestId('workflow-run-resume')).toHaveLength(0);
  });

  it('shows a submitted stop as a request, not as an applied stop', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'running' }),
      onCancel: vi.fn(),
      pendingControl: 'cancel',
    });

    expect(screen.getTextContent()).toContain('workflows.run.stopping');
  });

  it('says Skipped for a schedule date a person left out before a computer took it', async () => {
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerId: 'timer', triggerRevision: 0,
      triggerKind: 'schedule', occurrenceKey: 'A'.repeat(43), occurredAt: 1, evidence: { scheduledFor: 1 } });
    const screen = await renderContent({ run: { ...createWorkflowRunSummaryFixture({ state: 'cancelled',
      origin: { kind: 'automation', automationId: 'auto-1', cause } }), wasTaken: false } });
    expect(screen.getTextContent()).toContain('workflows.runState.skipped');
    expect(screen.getTextContent()).not.toContain('workflows.runState.cancelled');
  });

  it.each(['flow', 'steps', 'activity'] as const)(
    'keeps the cancelled header separate from offline physical stop custody in %s',
    async (view) => {
      const invocation = createWorkflowInvocationIndexFixture({
        id: 'stopping',
        parentRecordId: 'root',
        lifecycle: 'cancel_requested',
      });
      const screen = await renderContent({
        view,
        run: createWorkflowRunSummaryFixture({
          state: 'cancelled',
          workflowCustodyState: 'pending',
        }),
        machineName: 'Build box',
        machineReachable: false,
        deleteBlockedByCustody: true,
        invocations: [invocation],
        invocationProgressById: openedLeafProgress('stopping'),
      });
      expect(screen.getTextContent()).toContain('workflows.runState.cancelled');
      // Delete waits for this computer, so the sentence names it and what to do.
      expect(screen.getTextContent()).toContain('workflows.recovery.deleteNeedsMachine:{"machine":"Build box"}');
      // The physical step's mark retains its own accessible offline Stop state.
      expect(screen.root.findAll(node => typeof node.type === 'string'
        && typeof node.props.accessibilityLabel === 'string'
        && node.props.accessibilityLabel.startsWith('workflows.run.stopWhenMachineReconnects')).length).toBeGreaterThan(0);
      expect(screen.getTextContent()).not.toContain(
        'workflows.invocationState.cancel_requested',
      );
      expect(screen.getTextContent()).not.toContain('workflows.run.stopping');
      expect(screen.findByTestId('workflow-run-needs-you')).toBeNull();
    },
  );

  /**
   * One durable operation at a time (screen mutex). While any is unsettled,
   * every other durable control is withdrawn as busy — not only the button
   * that was pressed — so Retry cannot race a pending Pause. Inspection,
   * selection and the view switch stay live.
   */
  it('withdraws every conflicting durable control while one operation is pending', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        id: 'run-1',
        state: 'interrupted',
        availability: { cancel: true, pause: true, resumeBoundary: true },
      }),
      onCancel: vi.fn(),
      onPause: vi.fn(),
      onResume: vi.fn(),
      onRunAgain: vi.fn(),
      onDelete: vi.fn(),
      onReattach: vi.fn(),
      onRetrySameConversation: vi.fn(),
      onRetryFreshAgent: vi.fn(),
      onRetryWithReplacement: vi.fn(),
      onRestoreWorkspace: vi.fn(),
      selectedInvocationId: 'inv-1',
      selectedInvocationRecoveryAvailability: {
        reattach: { kind: 'unavailable', reason: 'invocation_not_recoverable' },
        retry: { kind: 'available', causalInvocationIds: ['inv-1'] },
        continueSameConversation: { kind: 'available' },
        continueFreshAgent: { kind: 'available' },
        restoreWorkspace: {
          kind: 'unavailable',
          reason: 'recovery_not_prepared',
        },
      },
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          lifecycle: 'failed',
        }),
      ],
      selectedInvocationProgress: {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'analyze', scope: [] },
        blockKind: 'step',
        attempt: '0',
        logicalInvocationRecordId: 'inv-1',
        execution: {
          kind: 'session',
          sessionId: 'session-1',
          localInputId: 'input-1',
        },
        recovery: {
          conversation: 'same_conversation',
          input: {
            kind: 'replacement',
            value: {
              document: { text: 'Finish', references: [], attachments: [] },
              input: [],
            },
          },
        },
      },
      onContinuePrepared: vi.fn(),
      pendingControl: 'retry',
    });

    for (const testID of [
      'workflow-run-cancel',
      'workflow-run-pause',
      'workflow-run-resume',
      'workflow-run-retry-same',
      'workflow-run-retry-fresh',
      'workflow-run-continue-prepared',
    ]) {
      // The host node carries what assistive technology is told.
      const control = screen
        .findAllByTestId(testID)
        .find((node) => typeof node.type === 'string');
      expect(control, testID).toBeTruthy();
      // Busy web controls retain focus for an asynchronous dialog while refusing activation.
      expect(control?.props.accessibilityState, testID).toMatchObject({
        disabled: true,
        busy: true,
      });
    }
    // The rest of the screen is not inert.
    expect(
      screen.findByTestId('workflow-run-view:flow')?.props.disabled,
    ).toBeFalsy();
  });

  it('renders invocation lifecycle from the canonical index, not from structure', async () => {
    const screen = await renderContent({
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          parentRecordId: 'run-root',
          lifecycle: 'waiting_for_capacity',
        }),
      ],
    });

    expect(
      screen.findByTestId('workflow-run-invocations-state-inv-1'),
    ).toBeTruthy();
  });

  it('switches to Flow without losing the selected invocation identity', async () => {
    const onChangeView = vi.fn();
    const screen = await renderContent({
      active: true,
      selectedInvocationId: 'inv-1',
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          lifecycle: 'running',
        }),
      ],
      onChangeView,
    });

    const { invokeScopeAction } = await import('@/sync/ops/actions/scopeActionFamily');
    await act(async () => { await invokeScopeAction('shell.column.set', { column: 'main', visible: true, tab: 'flow' }); });

    expect(onChangeView).toHaveBeenCalledWith('flow');
  });

  it('maps Flow state only from opened private invocation paths, never by guessing ids', async () => {
    const invocation = createWorkflowInvocationIndexFixture({
      id: 'inv-1',
      lifecycle: 'running',
    });
    const progress = {
      kind: 'happier.workflow-progress.v1' as const,
      invocationPath: { blockId: 'analyze', scope: [] },
      blockKind: 'step' as const,
      attempt: '0',
      logicalInvocationRecordId: 'inv-1',
    };
    const screen = await renderContent({
      view: 'flow',
      invocations: [invocation],
      invocationProgressById: new Map([['inv-1', progress]]),
      selectedInvocationId: 'inv-1',
      selectedInvocationProgress: progress,
    });
    expect(
      screen.findByTestId('workflow-run-flow-node-analyze-state'),
    ).toBeTruthy();
  });

  it('keeps repeated scoped occurrences and attempts individually selectable by exact invocation id', async () => {
    const onSelectInvocation = vi.fn();
    const invocations = [
      createWorkflowInvocationIndexFixture({
        id: 'item-1-attempt-0',
        sequence: '1',
        lifecycle: 'completed',
      }),
      createWorkflowInvocationIndexFixture({
        id: 'item-2-attempt-0',
        sequence: '2',
        lifecycle: 'superseded',
      }),
      createWorkflowInvocationIndexFixture({
        id: 'item-2-attempt-1',
        sequence: '3',
        attempt: '1',
        lifecycle: 'running',
      }),
    ];
    const invocationProgressById = new Map(
      invocations.map((invocation, index) => [
        invocation.id,
        {
          kind: 'happier.workflow-progress.v1' as const,
          invocationPath: {
            blockId: 'analyze',
            scope: [
              { kind: 'iteration' as const, blockId: 'rounds', index: 2 },
              {
                kind: 'iteration' as const,
                blockId: 'files',
                index: index === 0 ? 0 : 1,
              },
            ],
          },
          frame: {
            ownerBlockId: 'files',
            source: { kind: 'item' as const, index: index === 0 ? '0' : '1' },
          },
          blockKind: 'step' as const,
          attempt: invocation.attempt,
          logicalInvocationRecordId:
            index === 2 ? 'item-2-attempt-0' : invocation.id,
          ...(index === 2
            ? { previousAttemptRecordId: 'item-2-attempt-0' }
            : {}),
        },
      ]),
    );

    const screen = await renderContent({
      view: 'flow',
      invocations,
      invocationProgressById,
      selectedInvocationId: 'item-2-attempt-1',
      selectedInvocationProgress:
        invocationProgressById.get('item-2-attempt-1'),
      onSelectInvocation,
    });

    expect(
      screen.findByTestId(
        'workflow-run-flow-node-analyze-occurrence-item-1-attempt-0',
      ),
    ).toBeTruthy();
    expect(
      screen.findByTestId(
        'workflow-run-flow-node-analyze-occurrence-item-2-attempt-0',
      ),
    ).toBeTruthy();
    expect(
      screen.findByTestId(
        'workflow-run-flow-node-analyze-occurrence-item-2-attempt-1',
      ),
    ).toBeTruthy();
    expect(screen.getTextContent()).toContain(
      'workflows.run.occurrenceRound:{"number":"3"}',
    );
    expect(screen.getTextContent()).toContain(
      'workflows.run.occurrenceItem:{"number":"2"}',
    );
    await screen.pressByTestIdAsync(
      'workflow-run-flow-node-analyze-occurrence-item-2-attempt-0',
    );
    expect(onSelectInvocation).toHaveBeenCalledWith('item-2-attempt-0');
  });

  it('names and selects an exact unopened loop occurrence in Flow, starting from a paged index alone', async () => {
    const onSelectInvocation = vi.fn();
    const definition = createWorkflowDefinitionFixture({
      blocks: [
        {
          kind: 'loop',
          id: 'files',
          repetition: {
            kind: 'items',
            items: { kind: 'input', name: 'files' },
            execution: 'parallel',
            failurePolicy: 'collect_outcomes',
          },
          body: [
            {
              kind: 'step',
              id: 'inspect',
              document: {
                text: 'Inspect the current item',
                references: [],
                attachments: [],
              },
              input: [],
              result: { kind: 'text' },
            },
          ],
        },
      ] as never,
    });
    const invocations = [
      createWorkflowInvocationIndexFixture({
        id: 'root',
        parentRecordId: null,
        memberOrdinal: '0',
        sequence: '0',
      }),
      createWorkflowInvocationIndexFixture({
        id: 'loop',
        parentRecordId: 'root',
        memberOrdinal: '0',
        sequence: '1',
      }),
      createWorkflowInvocationIndexFixture({
        id: 'frame-0',
        parentRecordId: 'loop',
        memberOrdinal: '0',
        sequence: '2',
      }),
      createWorkflowInvocationIndexFixture({
        id: 'frame-1',
        parentRecordId: 'loop',
        memberOrdinal: '1',
        sequence: '3',
      }),
      createWorkflowInvocationIndexFixture({
        id: 'inspect-0',
        parentRecordId: 'frame-0',
        memberOrdinal: '0',
        sequence: '4',
        lifecycle: 'completed',
      }),
      createWorkflowInvocationIndexFixture({
        id: 'inspect-1',
        parentRecordId: 'frame-1',
        memberOrdinal: '0',
        sequence: '5',
        lifecycle: 'waiting_for_approval',
      }),
    ];

    const screen = await renderContent({
      view: 'flow',
      definition,
      invocations,
      // Nothing has been opened: no private progress exists yet.
      onSelectInvocation,
    });

    // The Map opens on the item that needs the person, named by the selector.
    expect(screen.getTextContent()).toContain(
      'workflows.run.occurrenceItem:{"number":"2"}',
    );
    await screen.pressByTestIdAsync('workflow-run-flow-node-inspect');
    expect(onSelectInvocation).toHaveBeenCalledWith('inspect-1');
    await screen.pressByTestIdAsync('workflow-run-flow-node-files-item-selector-previous');
    expect(screen.getTextContent()).toContain(
      'workflows.run.occurrenceItem:{"number":"1"}',
    );
    await screen.pressByTestIdAsync('workflow-run-flow-node-inspect');
    expect(onSelectInvocation).toHaveBeenCalledWith('inspect-0');
  });

  it('gives Activity rows their authored identity before any private detail has been opened', async () => {
    const invocations = [
      createWorkflowInvocationIndexFixture({
        id: 'root',
        parentRecordId: null,
        memberOrdinal: '0',
        sequence: '0',
      }),
      createWorkflowInvocationIndexFixture({
        id: 'analyze-row',
        parentRecordId: 'root',
        memberOrdinal: '0',
        sequence: '1',
      }),
    ];
    const screen = await renderContent({ invocations });

    // A log row says what ran on its own: an unnamed step reads as its prompt, never "Agent step" on every row (owner 09.17.14).
    const row = screen.findByTestId('workflow-run-invocations-row-analyze-row');
    expect(row?.props.accessibilityLabel).toContain('Analyze the repository');
    expect(row?.props.accessibilityLabel).not.toContain(
      'workflows.contentUnavailable',
    );
  });

  it('reads an unconditional Activity branch as the condition that ran', async () => {
    const { WORKFLOW_CONDITION_UNSET } = await import('../presentation/workflowConditionRules');
    const invocation = createWorkflowInvocationIndexFixture({ id: 'choice-row', lifecycle: 'completed' });
    const progress = WorkflowProgressEnvelopeV1Schema.parse({
      kind: 'happier.workflow-progress.v1', blockKind: 'if', attempt: '0',
      logicalInvocationRecordId: invocation.id, invocationPath: { blockId: 'choice', scope: [] },
    });
    const screen = await renderContent({
      definition: createWorkflowDefinitionFixture({ blocks: [{
        kind: 'if', id: 'choice', when: WORKFLOW_CONDITION_UNSET,
        then: [{ kind: 'wait', id: 'check', document: { text: 'Check', references: [], attachments: [] } }], otherwise: [],
      }] }),
      invocations: [invocation], invocationProgressById: new Map([[invocation.id, progress]]),
    });
    const row = screen.findByTestId('workflow-run-invocations-row-choice-row');
    expect(row?.props.accessibilityLabel).toContain('workflows.condition.always');
    expect(row?.props.accessibilityLabel).not.toContain('workflows.condition.unsetSentence');
  });

  it('marks an unopened authored Flow node unavailable instead of activating a guessed invocation', async () => {
    const onSelectInvocation = vi.fn();
    const screen = await renderContent({
      view: 'flow',
      invocations: [createWorkflowInvocationIndexFixture({ id: 'opaque-row' })],
      onSelectInvocation,
    });

    const node = screen.findByTestId('workflow-run-flow-node-analyze');
    expect(node?.props.accessibilityState).toMatchObject({ disabled: true });
    node?.props.onPress?.();
    expect(onSelectInvocation).not.toHaveBeenCalled();
  });

  it('keeps technical identity behind the details section rather than in the outcome', async () => {
    const screen = await renderContent();
    expect(screen.getTextContent()).not.toContain('run-1');
    await openTechnicalDetails(screen);
    expect(screen.getTextContent()).toContain('run-1');
    expect(screen.getTextContent()).toContain('machine-1');
  });

  /**
   * The Machine is identified the way the rest of Happier names it. The
   * exact id stays available beside the name; an unnamed Machine keeps
   * showing its id rather than a blank.
   */
  it('keeps the Cloud Run identity visible without rendering a Machine row', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'cloud-run', state: 'succeeded', machineId: null }),
    });
    await openTechnicalDetails(screen);
    expect(screen.getTextContent()).toContain('cloud-run');
    expect(screen.findByTestId('workflow-run-machine')).toBeNull();
  });

  it('names the frozen Machine in technical details and keeps its exact id', async () => {
    const named = await renderContent({ machineName: 'Mac Studio' });
    await openTechnicalDetails(named);
    expect(named.findByTestId('workflow-run-machine')?.props.children).toBe(
      'Mac Studio',
    );
    expect(named.findByTestId('workflow-run-machine-id')?.props.children).toBe(
      'machine-1',
    );
    await named.unmount();

    const unnamed = await renderContent();
    await openTechnicalDetails(unnamed);
    expect(unnamed.findByTestId('workflow-run-machine')?.props.children).toBe(
      'machine-1',
    );
    expect(unnamed.findByTestId('workflow-run-machine-id')).toBeNull();
  });

  it.each(['session', 'session_ready'] as const)('still reaches the conversation through the %s invocation header action', async (kind) => {
    const openSession = vi.fn();
    const screen = await renderContent({
      selectedInvocationId: 'inv-1',
      selectedInvocationProgress: {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'analyze', scope: [] },
        blockKind: 'step',
        attempt: '0',
        logicalInvocationRecordId: 'inv-1',
        execution: kind === 'session'
          ? { kind, sessionId: 'session-1', localInputId: 'input-1' }
          : { kind, sessionId: 'session-1' },
      },
      onOpenSession: openSession,
    });
    expect(screen.findByTestId('workflow-run-open-session')).toBeNull();
    await screen.pressByTestIdAsync('workflow-run-selected-open-execution');
    expect(openSession).toHaveBeenCalledWith('session-1');
  });

  it.each([true, false])('still reaches the conversation from a prepared related Wait execution only when inspectable: %s', async (canInspectExecution) => {
    const onOpenSession = vi.fn();
    const screen = await renderContent({
      selectedInvocationId: 'inv-1',
      selectedInvocationProgress: WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'confirm', scope: [] }, blockKind: 'wait', attempt: '0', logicalInvocationRecordId: 'inv-1' }),
      selectedRelatedExecution: { execution: { kind: 'session_ready', sessionId: 'second-opinion' }, canInspectExecution },
      onOpenSession,
    });
    if (canInspectExecution) {
      await screen.pressByTestIdAsync('workflow-run-selected-open-execution');
      expect(onOpenSession).toHaveBeenCalledWith('second-opinion');
    } else {
      expect(screen.findByTestId('workflow-run-selected-open-execution')).toBeNull();
    }
    expect(screen.findByTestId('session-in-pane-inactive:second-opinion')).toBeNull();
  });

  it('routes a detached invocation to the canonical execution Run owner', async () => {
    const openExecutionRun = vi.fn();
    const screen = await renderContent({
      selectedInvocationId: 'inv-1',
      selectedSessionId: 'stale-session',
      selectedInvocationProgress: {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'analyze', scope: [] },
        blockKind: 'step',
        attempt: '0',
        logicalInvocationRecordId: 'inv-1',
        execution: {
          kind: 'detached_run',
          runId: 'execution/run 1',
          localInputId: 'input-1',
          runtimeSelection: {},
        },
      },
      onOpenExecutionRun: openExecutionRun,
    });
    expect(
      screen.findByTestId('session-in-pane-inactive:stale-session'),
    ).toBeNull();
    expect(screen.findByTestId('workflow-run-open-execution-run')).toBeNull();
    await screen.pressByTestIdAsync('workflow-run-selected-open-execution');
    expect(openExecutionRun).toHaveBeenCalledWith('execution/run 1');
    expect(screen.findByTestId('workflow-run-open-session')).toBeNull();
  });

  it('shows the exact selected invocation input and result from opened private content', async () => {
    const screen = await renderContent({
      selectedInvocationId: 'inv-1',
      selectedInvocationProgress: {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'analyze', scope: [] },
        blockKind: 'step',
        attempt: '0',
        logicalInvocationRecordId: 'inv-1',
        input: { repository: 'happier' },
        result: { passed: false, summary: 'One issue remains' },
        usage: { inputTokens: 120, outputTokens: 30, costUsd: 0.04 },
      },
    });

    expect(screen.findByTestId('workflow-run-invocation-input')).toBeTruthy();
    expect(screen.findByTestId('workflow-run-invocation-result')).toBeTruthy();
    expect(screen.findByTestId('workflow-run-invocation-usage')).toBeTruthy();
    expect(screen.getTextContent()).toContain('One issue remains');
    expect(screen.getTextContent()).toContain('150');
  });

  it('shows what a finished Action step was given beside its result, without confidential values', async () => {
    const progress = (execution: Readonly<{ actionId: string; input: Record<string, unknown> }>) => ({
      kind: 'happier.workflow-progress.v1',
      invocationPath: { blockId: 'analyze', scope: [] },
      blockKind: 'action',
      attempt: '0',
      logicalInvocationRecordId: 'inv-1',
      execution: { kind: 'action', actionRequestId: 'request-1', localInputId: 'input-1', ...execution },
      result: null,
    }) as never;
    const screen = await renderContent({
      invocations: [createWorkflowInvocationIndexFixture({ id: 'inv-1', lifecycle: 'completed' })],
      selectedInvocationId: 'inv-1',
      selectedInvocationProgress: progress({ actionId: 'notifications.notify_me',
        input: { message: 'Two issues remain' } }),
    });
    expect(screen.findByTestId('workflow-run-invocation-input')).not.toBeNull();
    expect(screen.findByTestId('workflow-run-invocation-result')).not.toBeNull();
    expect(screen.getTextContent()).toContain('Two issues remain');

    const plugin = await renderContent({
      invocations: [createWorkflowInvocationIndexFixture({ id: 'inv-1', lifecycle: 'completed' })],
      selectedInvocationId: 'inv-1',
      selectedInvocationProgress: progress({ actionId: 'happier.design/actions/work/list',
        input: { projectKey: 'Launch page' } }),
    });
    expect(plugin.getTextContent()).toContain('Launch page');

    const confidential = await renderContent({
      invocations: [createWorkflowInvocationIndexFixture({ id: 'inv-1', lifecycle: 'completed' })],
      selectedInvocationId: 'inv-1',
      selectedInvocationProgress: progress({ actionId: 'secrets.create',
        input: { name: 'Deploy key', value: 'private-value' } }),
    });
    expect(confidential.getTextContent()).toContain('Deploy key');
    expect(confidential.getTextContent()).not.toContain('private-value');
  });

  it('leads a stopped step with one recovery card and reads its authored input as words (DESIGN-17 R1)', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
      machineName: 'NODE6-3-11-20',
      machineReachable: false,
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          lifecycle: 'failed',
        }),
      ],
      selectedInvocationId: 'inv-1',
      selectedInvocationProgress: {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'analyze', scope: [] },
        blockKind: 'step',
        attempt: '0',
        logicalInvocationRecordId: 'inv-1',
        input: {
          document: {
            text: 'Check the quiet habit',
            references: [],
            attachments: [],
          },
          input: [],
        },
      },
    });

    const card = screen.findByTestId('workflow-run-recovery-card');
    expect(card).not.toBeNull();
    // One card headed by its cause, inside the sheet (lab run-A_interrupted), and quiet: with nothing
    // to choose yet, nothing needs you, so it carries no needs-you tint (DESIGN-18 R1b).
    // The canonical screen query resolves React's collapsed memo fibers;
    // raw instance.findAllByType misses the real memoized ItemGroup/Item.
    const sheet = screen
      .findAllByType(ItemGroup)
      .find((group) => card!.findAll((node) => node === group).length > 0);
    expect(sheet).toBeDefined();
    expect(sheet!.props.title).toBeUndefined();
    expect(sheet!.props.containerStyle ?? null).toBeNull();
    const cause = screen
      .findAllByType(Item)
      .find((item) => item.props.testID === 'workflow-run-recovery-cause');
    expect(cause?.props.title).toBe('workflows.recovery.causeNotRecorded');
    const text = screen.getTextContent();
    expect(text).not.toContain('workflows.recovery.lostContact');
    expect(text).toContain('workflows.recovery.choicesOnReconnect');
    // Said once: the card owns "when choices appear", so the outcome region does not repeat it.
    expect(screen.findByTestId('workflow-run-machine-unavailable')).toBeNull();
    expect(screen.findByTestId('workflow-run-invocation-input-value')).not.toBeNull();
    expect(text).toContain('Check the quiet habit');
    expect(text).not.toContain('"references"');
  });

  it('names the Run\'s own way forward without inferring unknown effects from an unavailable target', async () => {
    const render = async (overrides: Partial<ContentProps>) => {
      const invocation = createWorkflowInvocationIndexFixture({ id: 'inv-1', lifecycle: 'failed' });
      const progress = {
        kind: 'happier.workflow-progress.v1' as const,
        invocationPath: { blockId: 'analyze', scope: [] },
        blockKind: 'step' as const,
        attempt: '0',
        logicalInvocationRecordId: invocation.id,
        reason: { code: 'target_unavailable', message: null },
      };
      const screen = await renderContent({
        invocations: [invocation],
        selectedInvocationId: invocation.id,
        selectedInvocationProgress: progress as never,
        invocationProgressById: new Map([[invocation.id, progress as never]]),
        ...overrides,
      });
      lastScreen = screen;
      return screen.findAllByType(Item)
        .find((item) => item.props.testID === 'workflow-run-recovery-cause')?.props.subtitle;
    };
    let lastScreen: Awaited<ReturnType<typeof renderContent>> | null = null;
    // A running Run goes on by itself, so the card doesn't say to stop it.
    expect(await render({ run: createWorkflowRunSummaryFixture({ state: 'running' }), onCancel: vi.fn() }))
      .toBeUndefined();
    expect(lastScreen!.findByTestId('workflow-run-recovery-run-again')).toBeNull();
    // Just after another interrupted step was resumed, the Run is parked on this one: it is neither a review nor a reason to stop.
    expect(await render({ run: createWorkflowRunSummaryFixture({ state: 'waiting_for_review' }), onCancel: vi.fn(),
      invocations: [createWorkflowInvocationIndexFixture({ id: 'inv-1', lifecycle: 'needs_attention' })] })).toBeUndefined();
    expect.soft(lastScreen!.getTextContent()).not.toContain('workflows.recovery.nextStop');
    expect.soft(lastScreen!.getTextContent()).not.toContain('workflows.run.attentionReviewSentence');
    expect.soft(lastScreen!.getTextContent()).not.toContain('workflows.runState.waiting_for_review');
    expect.soft(lastScreen!.getTextContent()).toContain('workflows.runState.interrupted');
    // While its computer takes the Run again: the resumed attempt is replaced, its next one and the step after it wait.
    const resumedOne = ([['first', 'superseded', '0'], ['first-again', 'pending', '1'], ['inv-1', 'needs_attention', '0'],
      ['third', 'needs_attention', '0'], ['after', 'pending', '0']] as const)
      .map(([id, lifecycle, attempt]) => createWorkflowInvocationIndexFixture({ id, parentRecordId: 'root', lifecycle, attempt }));
    const structure = new Map(resumedOne.map(({ id }, index) => [id, { invocationId: id, blockId: id === 'after' ? 'report' : 'analyze',
      nodeId: id === 'after' ? 'report' : 'analyze', occurrence: [{ kind: 'item' as const, blockId: 'files', index }], isFrame: false,
      coverageKind: 'executable' as const }]));
    for (const state of ['claimed', 'running'] as const) {
      await render({ run: createWorkflowRunSummaryFixture({ state, attentionRequired: true }), onCancel: vi.fn(),
        invocations: resumedOne, invocationStructure: structure });
      expect.soft(lastScreen!.getTextContent(), state).not.toContain('workflows.recovery.nextStop');
      expect.soft(lastScreen!.getTextContent(), state).not.toContain('workflows.run.attentionReviewSentence');
      expect.soft(lastScreen!.getTextContent(), state).not.toContain('workflows.runState.waiting_for_review');
      expect.soft(lastScreen!.getTextContent(), state).toContain(`workflows.runState.${state === 'claimed' ? 'interrupted' : state}`);
    }
    // As soon as one of the steps really asks, the Run still says that it waits for the person.
    for (const asking of ['inv-1', 'inv-2']) {
      await render({ run: createWorkflowRunSummaryFixture({ state: 'waiting_for_review' }), onCancel: vi.fn(),
        invocations: ['inv-1', 'inv-2'].map((id) => createWorkflowInvocationIndexFixture({ id, parentRecordId: 'root',
          lifecycle: id === asking ? 'waiting_for_review' : 'needs_attention' })) });
      expect.soft(lastScreen!.getTextContent()).toContain('workflows.runState.waiting_for_review');
      expect.soft(lastScreen!.getTextContent()).not.toContain('workflows.runState.interrupted');
    }
    // Ended: Run workflow again is the way on, offered once on the page, in the header; the card says only why
    // (DESIGN-ACCEPT-7 NF-10).
    const onRunAgain = vi.fn();
    expect(await render({ run: createWorkflowRunSummaryFixture({ state: 'failed', availability: { cancel: false } as never }),
      onRunAgain }))
      .toBe('workflows.recovery.noChoices');
    expect(lastScreen!.findByTestId('workflow-run-recovery-run-again')).toBeNull();
    await lastScreen!.pressByTestIdAsync('workflow-run-run-again');
    expect(onRunAgain).toHaveBeenCalledOnce();
    // While the Run's outcome is still being read the card offers no Run again, so it doesn't say to run it again either.
    expect(await render({ run: createWorkflowRunSummaryFixture({ state: 'failed', availability: { cancel: false } as never }),
      onRunAgain, firstFailedInvocationResolution: 'loading' }))
      .toBe('workflows.recovery.noChoices');
    expect(lastScreen!.findByTestId('workflow-run-recovery-run-again')).toBeNull();
    // A real preparation refusal can carry target_unavailable before any input was admitted.
    // Its exact recovery owner must not be contradicted by an uncertain-stop explanation.
    expect(await render({
      run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
      onCancel: vi.fn(),
      invocations: [createWorkflowInvocationIndexFixture({ id: 'inv-1', lifecycle: 'needs_attention' })],
      selectedInvocationRecoveryAvailability: {
        reattach: { kind: 'unavailable', reason: 'execution_not_admitted' },
        retry: { kind: 'unavailable', reason: 'invocation_not_recoverable' },
        continueSameConversation: { kind: 'unavailable', reason: 'recovery_not_prepared' },
        continueFreshAgent: { kind: 'unavailable', reason: 'recovery_not_prepared' },
        restoreWorkspace: { kind: 'unavailable', reason: 'workspace_unavailable' },
      },
    })).toBe('workflows.recovery.noChoices workflows.recovery.nextStop');

    // B220-03: the retained Action refusal belongs to a settled parent Run.
    // A lack of retry choices does not turn its target refusal into an unknown stop.
    const refused = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'action',
      invocationPath: { blockId: 'refused', scope: [{ kind: 'iteration', blockId: 'failureMap', index: 1 }] },
      attempt: '0', logicalInvocationRecordId: 'inv-1', reason: { code: 'target_unavailable', message: 'target_unavailable',
        failureCause: { phase: 'workflow.run.summaries', errorClass: 'Error', errorCode: 'target_unavailable', httpStatus: null } },
      execution: { kind: 'action', actionId: 'workflow.run.summaries', actionRequestId: 'refusal-request', localInputId: 'workflow:refused:action',
        input: {} } });
    const unavailable = { kind: 'unavailable', reason: 'run_not_interrupted' } as const;
    expect(await render({ run: createWorkflowRunSummaryFixture({ state: 'succeeded', workflowCustodyState: 'settled' }),
      selectedInvocationProgress: refused, invocationProgressById: new Map([['inv-1', refused]]),
      selectedInvocationRecoveryAvailability: { reattach: unavailable, retry: unavailable, continueSameConversation: unavailable,
        continueFreshAgent: unavailable, restoreWorkspace: unavailable }, onRunAgain,
    })).toBe('workflows.recovery.noChoices');
  });

  it('heads an uncertain step with its effects and an unexplained failed step with cause not recorded', async () => {
    const render = async (lifecycle: 'outcome_uncertain' | 'failed', offered: Partial<ContentProps> = {}) => {
      const invocation = createWorkflowInvocationIndexFixture({
        id: 'inv-1',
        lifecycle,
      });
      const progress = {
        kind: 'happier.workflow-progress.v1' as const,
        invocationPath: { blockId: 'publish', scope: [] },
        blockKind: 'step' as const,
        attempt: '0',
        logicalInvocationRecordId: invocation.id,
      };
      const screen = await renderContent({
        run: createWorkflowRunSummaryFixture({ state: 'failed' }),
        definition: createWorkflowDefinitionFixture({
          blocks: [
            {
              kind: 'step',
              id: 'publish',
              name: 'Publish summary',
              document: {
                text: 'Publish the summary',
                references: [],
                attachments: [],
              },
              input: [],
              result: { kind: 'text' },
            },
          ],
        }),
        invocations: [invocation],
        selectedInvocationId: invocation.id,
        selectedInvocationProgress: progress,
        invocationProgressById: new Map([[invocation.id, progress]]),
        onAcknowledgeUncertainPriorEffects: vi.fn(),
        ...offered,
      });
      const item = (testID: string) =>
        screen
          .findAllByType(Item)
          .find((candidate) => candidate.props.testID === testID);
      return {
        head: item('workflow-run-recovery-cause')?.props.title,
        acknowledgement: item('workflow-run-uncertain-effects'),
      };
    };
    // The possible effects are said once, in the card's head; the acknowledgement row keeps only its choice.
    const uncertain = await render('outcome_uncertain', {
      run: createWorkflowRunSummaryFixture({ state: 'interrupted' }), onRetryFreshAgent: vi.fn(),
      selectedInvocationRecoveryAvailability: {
        reattach: { kind: 'unavailable', reason: 'invocation_not_recoverable' },
        retry: { kind: 'available', causalInvocationIds: ['inv-1'] },
        continueSameConversation: { kind: 'unavailable', reason: 'recovery_not_prepared' },
        continueFreshAgent: { kind: 'available' },
        restoreWorkspace: { kind: 'unavailable', reason: 'recovery_not_prepared' },
      },
    });
    expect(uncertain.acknowledgement).toBeDefined();
    expect(uncertain.head).toBe(
      'workflows.recovery.uncertainEffects:{"block":"Publish summary"}',
    );
    expect(uncertain.acknowledgement?.props.subtitle).toBeUndefined();
    // The Run is over: nothing here waits for that answer, so it isn't asked.
    expect((await render('outcome_uncertain')).acknowledgement).toBeUndefined();
    expect((await render('failed')).head).toBe(
      'workflows.recovery.causeNotRecorded',
    );
  });

  it('shows the recorded SSH Agent install refusal in the failed step’s Technical details', async () => {
    const invocation = createWorkflowInvocationIndexFixture({ id: 'inv-1', lifecycle: 'failed' });
    const message = 'This Agent CLI cannot run in a linux-x64 target: its install recipe needs a command the target does not have';
    const code = 'agent_cli_target_unavailable';
    const progress = {
      kind: 'happier.workflow-progress.v1' as const,
      invocationPath: { blockId: 'analyze', scope: [] },
      blockKind: 'step' as const,
      attempt: '0',
      logicalInvocationRecordId: invocation.id,
      reason: { code, message, failureCause: { phase: 'session.target.prepare', errorClass: 'Error' as const, errorCode: code, httpStatus: null },
        runtimeIssueV1: { v: 1 as const, scope: 'primary_session' as const, status: 'failed' as const, source: 'unknown' as const,
          occurredAt: 1, code, failureCause: { phase: 'client_start' as const, failureReason: 'unknown' as const, providerErrorCode: code } } },
    };
    const rendered = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'failed' }),
      invocations: [invocation],
      selectedInvocationId: invocation.id,
      selectedInvocationProgress: progress,
      invocationProgressById: new Map([[invocation.id, progress]]),
      firstFailedInvocationId: invocation.id,
      firstFailedInvocationResolution: 'resolved',
    });
    await rendered.pressByTestIdAsync('workflow-run-invocation-technical.header');
    expect(rendered.getTextContent()).toContain(message);
    expect(rendered.getTextContent()).toContain(code);
    await rendered.unmount();
  });

  it('says a step could not start with its selected model and keeps the typed cause in Technical details', async () => {
    const invocation = createWorkflowInvocationIndexFixture({ id: 'inv-1', lifecycle: 'failed' });
    // The failed reviewer step of Run 2cfcfdee (v1-a-leaf-failure.jsonl).
    const progress = WorkflowProgressEnvelopeV1Schema.parse({
      kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'analyze', scope: [] }, blockKind: 'step',
      attempt: '0', logicalInvocationRecordId: invocation.id,
      reason: { code: 'session_input_failed', message: 'The requested session failed.', runtimeIssueV1: {
        v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
        code: 'session_model_transition_apply_failed', occurredAt: 100, sanitizedPreview: 'Provider session failed',
        failureCause: { phase: 'turn_start', failureReason: 'unknown' } } },
    });
    const rendered = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'failed' }),
      invocations: [invocation],
      selectedInvocationId: invocation.id,
      selectedInvocationProgress: progress,
      invocationProgressById: new Map([[invocation.id, progress]]),
      firstFailedInvocationId: invocation.id,
      firstFailedInvocationResolution: 'resolved',
    });
    expect(rendered.getTextContent()).toContain('session.modelTransitionFailure.withoutRestart.notStarted');
    expect(rendered.getTextContent()).not.toContain('session_model_transition_apply_failed');
    await rendered.pressByTestIdAsync('workflow-run-invocation-technical.header');
    // The runtime-issue owner's Details lines: its code and the phase it failed in.
    expect(rendered.getTextContent()).toContain('session_model_transition_apply_failed');
    expect(rendered.getTextContent()).toContain('turn_start');
    expect(rendered.getTextContent()).not.toContain('session.modelTransitionFailure.cause.');
    await rendered.unmount();
  });

  it.each([
    { actionStatus: 401, expectedStatuses: [401] },
    { actionStatus: 503, expectedStatuses: [401, 503] },
  ])('shows each recorded HTTP status once in a failed step (Action $actionStatus)', async ({ actionStatus, expectedStatuses }) => {
    const invocation = createWorkflowInvocationIndexFixture({ id: 'inv-1', lifecycle: 'failed' });
    const code = 'managed_provider_start_failed';
    const providerErrorCode = 'provider_endpoint_auth_required';
    const progress = WorkflowProgressEnvelopeV1Schema.parse({
      kind: 'happier.workflow-progress.v1',
      invocationPath: { blockId: 'analyze', scope: [] },
      blockKind: 'step',
      attempt: '0',
      logicalInvocationRecordId: invocation.id,
      reason: {
        code,
        failureCause: { phase: 'providers.authenticate', errorClass: 'Error', errorCode: providerErrorCode, httpStatus: actionStatus },
        runtimeIssueV1: {
          v: 1, scope: 'primary_session', status: 'failed', source: 'unknown', code, occurredAt: 100,
          failureCause: { phase: 'client_start', failureReason: 'unknown', providerErrorCode, httpStatus: 401 },
        },
      },
    });
    const rendered = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'failed' }),
      invocations: [invocation],
      selectedInvocationId: invocation.id,
      selectedInvocationProgress: progress,
      invocationProgressById: new Map([[invocation.id, progress]]),
      firstFailedInvocationId: invocation.id,
      firstFailedInvocationResolution: 'resolved',
    });
    try {
      await rendered.pressByTestIdAsync('workflow-run-invocation-technical.header');
      const statuses = Array.from(rendered.getTextContent().matchAll(/approvals\.failureTechnicalLabels\.httpStatus (\d{3})\b/g),
        ([, status]) => Number(status));
      expect(statuses.sort()).toEqual(expectedStatuses);
    } finally {
      await rendered.unmount();
    }
  });

  it('names the Preset in the Run headline when no step was admitted', async () => {
    const errorCode = 'saved_content_authorship_required';
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'failed', errorCode }),
      firstFailedInvocationResolution: 'resolved',
      failureCause: { phase: 'machines.managed.acquire', errorClass: 'Error', errorCode, httpStatus: null,
        details: { savedContentKind: 'preset' } },
    });
    try {
      expect(screen.findByTestId('workflow-run-failure-reason')?.props.children).toContain('errors.presetAuthorshipRequired');
    } finally {
      await screen.unmount();
    }
  });

  it.each([1440, 390])('gives a private Workflow content failure a readable reason at width %i', async (width) => {
    viewport.window = { width, height: 900 };
    const invocation = createWorkflowInvocationIndexFixture({ id: 'failed', lifecycle: 'failed' });
    const nativeMessage = 'workflow_definition_content_unavailable';
    const progress = WorkflowProgressEnvelopeV1Schema.parse({
      kind: 'happier.workflow-progress.v1',
      invocationPath: { blockId: 'analyze', scope: [] },
      blockKind: 'step',
      attempt: '0',
      logicalInvocationRecordId: invocation.id,
      reason: { code: 'content_unavailable', message: nativeMessage },
    });
    const desktop = width === 1440;
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'failed' }),
      invocations: [invocation],
      selectedInvocationId: desktop ? invocation.id : null,
      selectedInvocationProgress: desktop ? progress : undefined,
      invocationProgressById: new Map([[invocation.id, progress]]),
      firstFailedInvocationId: invocation.id,
      firstFailedInvocationResolution: 'resolved',
    });
    try {
      const reason = desktop
        ? screen.findAllByType(Item).find(item => item.props.testID === 'workflow-run-recovery-cause')?.props.title
        : screen.findByTestId('workflow-run-failure-reason')?.props.children;
      expect.soft(reason).toContain('workflows.contentUnavailable');
      expect(screen.getTextContent()).not.toContain(nativeMessage);
    } finally {
      await screen.unmount();
    }
  });

  it.each([
    { width: 1440, actionId: 'browser.view.open', input: { target: { kind: 'externalUrl', url: 'http://localhost:4173/?token=secret' } },
      native: { nativeErrorCode: 'net::ERR_CONNECTION_REFUSED' }, key: 'refused', address: 'localhost:4173' },
    { width: 390, actionId: 'browser.view.open', input: { target: { kind: 'externalUrl', url: 'http://localhost:4173/?token=secret' } },
      native: { nativeErrorCode: 'net::ERR_CONNECTION_REFUSED' }, key: 'refused', address: 'localhost:4173' },
    { width: 1440, actionId: 'browser.navigate', input: { kind: 'navigate', url: 'https://shop.example/report' },
      native: { nativeErrorReason: 'navigation_download' }, key: 'download', address: 'shop.example/report' },
    { width: 1440, actionId: 'browser.navigate', input: { kind: 'navigate', url: 'https://shop.example/' },
      native: { nativeErrorCode: 'net::ERR_TOO_MANY_REDIRECTS' }, key: 'notOpened', address: 'shop.example' },
  ])('says why a step couldn’t open its page ($key, width $width)', async ({ width, actionId, input, native, key, address }) => {
    viewport.window = { width, height: 900 };
    const invocation = createWorkflowInvocationIndexFixture({ id: 'failed', lifecycle: 'failed' });
    // The step's record as the coordinator keeps it since d409f6e0dc3.
    const progress = WorkflowProgressEnvelopeV1Schema.parse({
      kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'analyze', scope: [] }, blockKind: 'action',
      attempt: '0', logicalInvocationRecordId: invocation.id,
      execution: { kind: 'action', localInputId: 'input', actionId, actionRequestId: 'request', input },
      reason: { code: 'adapter_unavailable', message: 'Chromium could not load the requested website.',
        failureCause: { phase: actionId, errorClass: 'Error', errorCode: 'adapter_unavailable', httpStatus: null, ...native } },
    });
    const desktop = width === 1440;
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'failed' }),
      invocations: [invocation],
      selectedInvocationId: desktop ? invocation.id : null,
      selectedInvocationProgress: desktop ? progress : undefined,
      invocationProgressById: new Map([[invocation.id, progress]]),
      firstFailedInvocationId: invocation.id,
      firstFailedInvocationResolution: 'resolved',
    });
    try {
      const reason = desktop
        ? screen.findAllByType(Item).find(item => item.props.testID === 'workflow-run-recovery-cause')?.props.title
        : screen.findByTestId('workflow-run-failure-reason')?.props.children;
      expect(reason).toContain(`workflows.recovery.pageNotOpened.${key}`);
      expect(reason).toContain(address);
      expect(reason).not.toContain('secret');
      if (desktop) {
        await screen.pressByTestIdAsync('workflow-run-invocation-technical.header');
        expect(screen.getTextContent()).toContain(Object.values(native)[0]);
      }
    } finally {
      await screen.unmount();
    }
  });

  it("keeps a failed step's cause in its open card, its code under Technical details, and completed steps quiet", async () => {
    const recordedStorageMessage = 'The Run store could not be written.';
    const retryFreshAgent = vi.fn();
    const notPrepared = { kind: 'unavailable', reason: 'recovery_not_prepared' } as const;
    const render = async (lifecycle: 'failed' | 'completed') => {
      const invocation = createWorkflowInvocationIndexFixture({
        id: 'inv-1',
        lifecycle,
      });
      const progress = {
        kind: 'happier.workflow-progress.v1' as const,
        invocationPath: { blockId: 'analyze', scope: [] },
        blockKind: 'step' as const,
        attempt: '0',
        logicalInvocationRecordId: invocation.id,
        reason: {
          code: 'storage_unavailable',
          message: recordedStorageMessage,
        },
      };
      return renderContent({
        run: createWorkflowRunSummaryFixture({
          state: lifecycle === 'failed' ? 'interrupted' : 'succeeded',
        }),
        invocations: [invocation],
        selectedInvocationId: invocation.id,
        selectedInvocationProgress: progress,
        invocationProgressById: new Map([[invocation.id, progress]]),
        firstFailedInvocationId: invocation.id,
        firstFailedInvocationResolution: 'resolved',
        selectedInvocationRecoveryAvailability: lifecycle === 'failed' ? {
          reattach: { kind: 'unavailable', reason: 'invocation_not_recoverable' },
          retry: { kind: 'available', causalInvocationIds: [invocation.id] },
          continueSameConversation: notPrepared,
          continueFreshAgent: { kind: 'available' },
          restoreWorkspace: notPrepared,
        } : null,
        onRetryFreshAgent: retryFreshAgent,
      });
    };
    const failed = await render('failed');
    // The readable cause heads the card; the typed code waits one tap away, never in the headline.
    const head = failed
      .findAllByType(Item)
      .find((item) => item.props.testID === 'workflow-run-recovery-cause');
    expect(head?.props.title).toBe('workflows.readState.storageTitle');
    expect(failed.getTextContent()).not.toContain(recordedStorageMessage);
    expect(failed.getTextContent()).not.toContain('storage_unavailable');
    const { TechnicalDetailsDisclosure } =
      await import('@/components/ui/lists/TechnicalDetailsDisclosure');
    const details = failed.findAllByType(TechnicalDetailsDisclosure as never);
    expect(details).toHaveLength(1);
    expect(details[0]?.props.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'failure-code', value: 'storage_unavailable' }),
      expect.objectContaining({ key: 'failure-cause', value: recordedStorageMessage }),
    ]));
    // The headline says why at every width, also while the failed step's card stands open beside it.
    expect(failed.findByTestId('workflow-run-failure-reason')).not.toBeNull();
    await failed.pressByTestIdAsync('workflow-run-invocation-technical.header');
    expect(failed.getTextContent()).toContain('storage_unavailable');
    expect(failed.getTextContent()).toContain(recordedStorageMessage);
    await failed.pressByTestIdAsync('workflow-run-retry-fresh');
    expect(retryFreshAgent).toHaveBeenCalledOnce();
    await failed.unmount();

    // With no step open, the header is the one place that says why the Run failed.
    const invocation = createWorkflowInvocationIndexFixture({
      id: 'inv-1',
      lifecycle: 'failed',
    });
    const progress = {
      kind: 'happier.workflow-progress.v1' as const,
      invocationPath: { blockId: 'analyze', scope: [] },
      blockKind: 'step' as const,
      attempt: '0',
      logicalInvocationRecordId: invocation.id,
      reason: {
        code: 'storage_unavailable',
        message: recordedStorageMessage,
      },
    };
    const unselected = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'failed' }),
      invocations: [invocation],
      selectedInvocationId: null,
      invocationProgressById: new Map([[invocation.id, progress]]),
      firstFailedInvocationId: invocation.id,
      firstFailedInvocationResolution: 'resolved',
    });
    // The same storage cause identifies the failed step without exposing technical prose.
    expect(
      unselected.findByTestId('workflow-run-failure-reason')?.props.children,
    ).toContain('workflows.readState.storageTitle');
    // The outcome above names the step by its number; the cause line does not repeat it.
    expect(unselected.findByTestId('workflow-run-failure-reason')?.props.children)
      .not.toContain('workflows.run.stepNumber');
    await unselected.unmount();

    // An interrupted Run whose step failed says why under its status, from the same retained cause.
    const interrupted = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
      invocations: [invocation],
      selectedInvocationId: null,
      invocationProgressById: new Map([[invocation.id, progress]]),
      firstFailedInvocationId: invocation.id,
      firstFailedInvocationResolution: 'resolved',
    });
    expect(
      interrupted.findByTestId('workflow-run-failure-reason')?.props.children,
    ).toContain('workflows.readState.storageTitle');
    expect(interrupted.findByTestId('workflow-run-failure-reason')?.props.children)
      .not.toContain('workflows.run.stepNumber');
    await interrupted.unmount();

    // Storage can park the root before a Session leaf is admitted. Its retained
    // cause must still explain the interrupted Run without selecting a step.
    const root = createWorkflowInvocationIndexFixture({ id: 'root-storage', parentRecordId: null, lifecycle: 'needs_attention' });
    const rootProgress = WorkflowProgressEnvelopeV1Schema.parse({ ...progress, blockKind: 'root', invocationPath: { blockId: '$root', scope: [] },
      logicalInvocationRecordId: root.id, reason: { code: 'storage_unavailable',
        message: 'Workflow storage is temporarily unavailable (database_transaction_timeout).',
        failureCause: { phase: 'workflow.storage.invocations.fact', errorClass: 'Error', errorCode: 'database_transaction_timeout', httpStatus: 503 } } });
    const beforePrepare = await renderContent({ run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
      invocations: [root], selectedInvocationId: null, invocationProgressById: new Map([[root.id, rootProgress]]),
      firstFailedInvocationId: null, firstFailedInvocationResolution: 'resolved' });
    expect(beforePrepare.findByTestId('workflow-run-failure-reason')?.props.children).toContain('workflows.readState.storageTitle');
    expect(beforePrepare.getTextContent()).not.toContain('session.startFailure.cause.database_transaction_timeout');
    expect(beforePrepare.getTextContent()).not.toContain('Workflow storage is temporarily unavailable (database_transaction_timeout).');
    await beforePrepare.unmount();

    // A step that finished says nothing about an older failure reason.
    const completed = await render('completed');
    expect(completed.getTextContent()).not.toContain(recordedStorageMessage);
    expect(completed.getTextContent()).not.toContain('workflows.readState.storageTitle');
    expect(completed.getTextContent()).not.toContain('storage_unavailable');
    expect(completed.findByTestId('workflow-run-retry-fresh')).toBeNull();
    expect(
      completed.findAllByType(TechnicalDetailsDisclosure as never),
    ).toHaveLength(0);
  });

  /**
   * UX handbook §4.5: the outline says when its page is still loading rather
   * than looking like the end of history, and a loaded Run with no rows says
   * nothing has started — not the collection's "runs appear here" copy.
   */
  it('settles Map when the private definition cannot be read', async () => {
    const screen = await renderContent({ view: 'flow', definition: null, mapUnavailable: 'locked', invocationsLoaded: false });
    expect(screen.findByTestId('workflow-run-flow-unavailable')).toBeTruthy();
    expect(screen.findByTestId('workflow-run-invocations-loading')).toBeNull();
    // Without a definition for another reason, the header says that reason and nothing claims private content.
    await screen.updateContent({ view: 'flow', definition: null, mapUnavailable: 'absent', invocationsLoaded: false });
    expect(screen.findByTestId('workflow-run-flow-unavailable')).toBeNull();
    expect(screen.findByTestId('workflow-run-header')).not.toBeNull();
    expect(screen.findByTestId('workflow-run-invocations-loading')).toBeNull();
  });

  it('offers no views of a Run that can never be read, and keeps the way to its Workflow', async () => {
    const unreadable = { run: createWorkflowRunSummaryFixture({ state: 'succeeded' }), definition: null, invocationsLoaded: false, mapUnavailable: 'unreadable' as const,
      errorLabel: 'From an earlier version', errorSemantics: 'status' as const };
    for (const view of ['flow', 'steps', 'activity'] as const) {
      const screen = await renderContent({ ...unreadable, view });
      expect(screen.findByTestId('workflow-run-error')?.props).toMatchObject({ children: 'From an earlier version', role: 'status' });
      expect(screen.findByTestId('workflow-run-view-switch')).toBeNull();
      expect(screen.findByTestId('workflow-run-view:steps')).toBeNull();
      expect(screen.findByTestId('workflow-run-invocations-loading')).toBeNull();
      await screen.unmount();
    }
    const fromWorkflow = await renderContent({ ...unreadable, view: 'flow', sourceAction: { kind: 'edit', onPress: () => {} } });
    expect(fromWorkflow.findByTestId('workflow-run-edit-workflow')).not.toBeNull();
    expect(fromWorkflow.findByTestId('workflow-run-view:steps')).toBeNull();
  });

  it('keeps the Map header mounted and resets scroll while the next Run loads', async () => {
    const screen = await renderContent({ view: 'flow', title: 'Run A' });
    const header = screen.findByTestId('workflow-run-header');
    expect(header).not.toBeNull();
    expect(screen.findByTestId('workflow-run-flow-node-analyze')).not.toBeNull();
    await act(async () => screen.findByTestId('workflow-run')?.props.onScroll({ nativeEvent: { contentOffset: { y: 320 } } }));

    const nextRun = createWorkflowRunSummaryFixture({ id: 'run-b', state: 'succeeded' });
    await screen.updateContent({ run: nextRun, title: 'Run B', definition: null, invocationsLoaded: false });
    expect(screen.getTextContent()).toContain('Run B');
    expect(screen.findByTestId('workflow-run-invocations-loading')).not.toBeNull();
    expect(screen.findByTestId('workflow-run-flow-node-analyze')).toBeNull();
    expect(screen.findByTestId('workflow-run-header') === header).toBe(true);
    expect(screen.scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: false });

    await screen.updateContent({ run: nextRun, title: 'Run B' });
    expect(screen.findByTestId('workflow-run-invocations-loading')).toBeNull();
    expect(screen.findByTestId('workflow-run-flow-node-analyze')).not.toBeNull();
    expect(screen.findByTestId('workflow-run-header') === header).toBe(true);
  });

  it.each([undefined, 'absent'] as const)('shows the occurrence instead of a Map placeholder for a queued Run (map=%s)', async mapUnavailable => {
    viewport.window = { width: 390, height: 844 };
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'queued', workflowCustodyState: 'pending' }),
      view: 'flow', definition: null, mapUnavailable, invocationsLoaded: false,
      occurrenceDetails: <Item testID="queued-occurrence" title="Occurrence" />,
    });
    expect(screen.findByTestId('queued-occurrence')).not.toBeNull();
    expect(screen.findByTestId('workflow-run-invocations-loading')).toBeNull();
    expect(screen.findByTestId('workflow-run-invocations-empty')).toBeNull();
    expect(screen.findByTestId('workflow-run-flow-unavailable')).toBeNull();
    await screen.unmount();
  });

  it.each(['activity', 'flow', 'steps'] as const)('states a still-loading %s outline and an empty loaded outline distinctly', async view => {
    const loading = await renderContent({
      view,
      invocationsLoaded: false,
      invocationHistoryComplete: false,
    });
    expect(
      loading.findByTestId('workflow-run-invocations-loading'),
    ).not.toBeNull();
    expect(loading.findByTestId('workflow-run-invocations-empty')).toBeNull();
    await loading.unmount();

    const empty = await renderContent({ invocationsLoaded: true, view: 'activity' });
    expect(empty.findByTestId('workflow-run-invocations-loading')).toBeNull();
    expect(
      empty.findByTestId('workflow-run-invocations-empty')?.props.children,
    ).toBe('workflows.problem.executionNotStarted');
  });

  it('shows why an empty Review was skipped without offering recovery or Stop', async () => {
    const run = createWorkflowRunSummaryFixture({
      state: 'skipped',
      skippedReason: 'no_work',
      skippedSummary: 'There are no changes to review.',
      finishedAt: '2026-09-08T10:00:00.000Z',
      availability: { cancel: false, pause: false },
    });
    const header = await renderContent({ run });
    expect(header.findByTestId('workflow-run-quiet-skipped-summary')?.props.children)
      .toBe('There are no changes to review.');
    await header.unmount();

    const screen = await renderContent({
      run,
      invocations: [createWorkflowInvocationIndexFixture({ id: 'inv-1', lifecycle: 'skipped' })],
      selectedInvocationId: 'inv-1',
      selectedInvocationProgress: WorkflowProgressEnvelopeV1Schema.parse({
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'review', scope: [] },
        blockKind: 'action',
        attempt: '0',
        logicalInvocationRecordId: 'inv-1',
        reason: { code: 'no_changes_in_scope' },
      }),
    });

    expect(screen.findByTestId('workflow-run-invocation-cause')?.props.children)
      .toBe('reviewWalkthrough.detail.noChangesToReview');
    expect(screen.findByTestId('workflow-run-recovery-card')).toBeNull();
    expect(screen.findByTestId('workflow-run-needs-you')).toBeNull();
    expect(screen.findByTestId('workflow-run-cancel')).toBeNull();
  });

  /**
   * UX-26: per-step usage is explicitly unavailable when the provider
   * supplied none — never omitted as if it were zero or simply not loaded.
   * A container frame executes no agent, so it carries no usage row at all.
   */
  /**
   * Waiting and skipped rows, and a Run whose Machine went away, state only
   * what their canonical facts establish: the lifecycle plus the closed reason
   * code, and the machine owner's current reachability.
   */
  it('states a skipped cause and lost Machine contact from their canonical facts', async () => {
    const skipped = await renderContent({
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          lifecycle: 'skipped',
        }),
      ],
      selectedInvocationId: 'inv-1',
      selectedInvocationProgress: {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'analyze', scope: [] },
        blockKind: 'step',
        attempt: '0',
        logicalInvocationRecordId: 'inv-1',
        reason: { code: 'condition_false' },
      },
    });
    expect(
      skipped.findByTestId('workflow-run-invocation-cause'),
    ).not.toBeNull();
    expect(skipped.findByTestId('workflow-run-machine-unavailable')).toBeNull();
    await skipped.unmount();

    const startMachine = vi.fn();
    const sleeping = await renderContent({
      machineName: 'Build box',
      machineReachable: false,
      machineStatus: { state: 'stopped', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Asleep' },
      waitingMachine: { title: 'Waiting for Build box', tone: 'neutral', action: { label: 'Start', onPress: startMachine } },
    });
    expect(
      sleeping.findByTestId('workflow-run-machine-unavailable'),
    ).toBeNull();
    expect(sleeping.getTextContent()).not.toContain(
      'workflows.run.machineUnavailable',
    );
    // It waits for its computer, says so once, and offers the computer's own Start.
    expect(sleeping.getTextContent()).toContain('workflows.run.machineAsleepSentence');
    expect(sleeping.getTextContent()).not.toContain('workflows.runState.running');
    expect(sleeping.getTextContent()).not.toContain('workflows.invocationState.running');
    await sleeping.pressByTestIdAsync('workflow-run-machine-start');
    expect(startMachine).toHaveBeenCalledOnce();
    await sleeping.unmount();

    const lost = await renderContent({
      machineName: 'Mac Studio',
      machineReachable: false,
    });
    expect(
      lost.findByTestId('workflow-run-machine-unavailable'),
    ).not.toBeNull();
    // The line leads with its cause, then what waits on it (one cause per line, 07 S12 Off).
    expect(lost.findByTestId('workflow-run-machine-unavailable')?.props.children).toEqual(expect.arrayContaining([
      'workflows.run.machineUnavailable:{"machine":"Mac Studio"}',
    ]));
    expect(lost.getTextContent()).toContain('workflows.run.machineUnavailableBody');
    await lost.unmount();

    const settled = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'succeeded' }),
      machineName: 'Mac Studio',
      machineReachable: false,
    });
    expect(settled.findByTestId('workflow-run-machine-unavailable')).toBeNull();
  });

  // R12 M3 (FIN ruling): a Run queued on an offline Machine never started, so it states its one fact once and
  // offers its own Stop; it is not a lost-contact Run with recovery choices to wait for.
  it.each(['queued', 'claimed'] as const)('states a %s Run waiting for its offline Machine once, with Stop and no lost-contact recovery', async (state) => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state, workflowCustodyState: 'pending',
        availability: { cancel: true, pause: true } }),
      machineName: 'Build box',
      machineReachable: false,
      onCancel: vi.fn(),
    });
    const waits = 'workflows.run.waitsForMachineOnline:{"machine":"Build box"}';
    expect(screen.getTextContent().split(waits)).toHaveLength(2);
    expect(screen.getTextContent()).not.toContain('workflows.run.outcomeLine');
    expect(screen.getTextContent()).not.toContain('workflows.run.startedAt');
    expect(screen.getTextContent()).not.toContain('workflows.runState.claimed');
    expect(screen.findByTestId('workflow-run-machine-unavailable')).toBeNull();
    expect(screen.getTextContent()).not.toContain('workflows.run.machineUnavailableBody');
    expect(screen.findByTestId('workflow-run-cancel')).not.toBeNull();
    await screen.unmount();
  });

  it.each(['queued', 'claimed', 'running'] as const)('leads a %s Run on a sleeping computer with its one Start button and keeps Stop secondary', async (state) => {
    const run = createWorkflowRunSummaryFixture({ state });
    const start = vi.fn();
    const screen = await renderContent({
      run: { ...run, availability: { ...run.availability, cancel: true } }, onCancel: vi.fn(),
      machineName: 'Build box', machineReachable: false,
      machineStatus: { state: 'stopped', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Asleep' },
      waitingMachine: { title: 'Waiting for Build box', tone: 'neutral', action: { label: 'Start Build box', onPress: start } },
    });
    const buttons = screen.findAllByType(ToolbarButton).map((button) => [button.props.testID, button.props.tone]);
    expect(buttons).toContainEqual(['workflow-run-machine-start', 'primary']);
    expect(buttons.filter(([, tone]) => tone === 'primary')).toHaveLength(1);
    expect(buttons.map(([id]) => id)).toContain('workflow-run-cancel');
    await screen.pressByTestIdAsync('workflow-run-machine-start');
    expect(start).toHaveBeenCalledOnce();
    await screen.unmount();
    // Starting already, or not theirs to start: nothing to press, so no button stands there busy.
    const starting = await renderContent({ run, machineName: 'Build box', machineReachable: false,
      waitingMachine: { title: 'Starting Build box', tone: 'neutral' } });
    expect(starting.findByTestId('workflow-run-machine-start')).toBeNull();
  });

  it('reserves the queued Run Machine fact while its name is pending', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'queued' }),
      machineName: 'common.loading',
      machineNamePending: true,
      machineReachable: false,
    });
    expect(screen.findHostByTestId('workflow-run-machine-name-pending')).not.toBeNull();
    expect(screen.getTextContent()).toContain('workflows.run.waitsForMachineOnlineUnknown');
    expect(screen.getTextContent()).not.toContain('common.loading');
    await screen.unmount();
  });

  it('states a Run waiting for a free Machine start slot once', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'running', startWaitReason: 'machine_start_capacity' }),
      machineName: 'Build box',
      machineReachable: true,
    });
    const waits = 'workflows.run.waitsForMachineStartSlot:{"machine":"Build box"}';
    expect(screen.getTextContent().split(waits)).toHaveLength(2);
    expect(screen.getTextContent()).not.toContain('workflows.run.outcomeLine');
    await screen.unmount();
  });

  it('omits missing usage for settled steps, running steps and containers', async () => {
    const renderStep = (lifecycle: 'completed' | 'running') =>
      renderContent({
        invocations: [
          createWorkflowInvocationIndexFixture({ id: 'inv-1', lifecycle }),
        ],
        selectedInvocationId: 'inv-1',
        selectedInvocationProgress: {
          kind: 'happier.workflow-progress.v1',
          invocationPath: { blockId: 'analyze', scope: [] },
          blockKind: 'step',
          attempt: '0',
          logicalInvocationRecordId: 'inv-1',
          ...(lifecycle === 'completed' ? { result: 'done' } : {}),
        },
      });
    // A settled step without usage has no usage row: "Not reported" told nothing (FIN-DESIGN-REVIEW H4).
    const step = await renderStep('completed');
    expect(step.findByTestId('workflow-run-invocation-usage')).toBeNull();
    await step.unmount();

    // A running step has not reported yet; an empty usage row would only be noise.
    const running = await renderStep('running');
    expect(running.findByTestId('workflow-run-invocation-usage')).toBeNull();
    await running.unmount();

    const container = await renderContent({
      selectedInvocationId: 'inv-loop',
      selectedInvocationProgress: {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'review', scope: [] },
        blockKind: 'loop',
        attempt: '0',
        logicalInvocationRecordId: 'inv-loop',
      },
    });
    expect(container.findByTestId('workflow-run-invocation-usage')).toBeNull();
  });

  it('gives a step that worked in the bare home folder no workspace row, and reads its result before its input', async () => {
    const screen = await renderContent({
      selectedInvocationId: 'inv-1',
      workspaceHomeDirectory: '/Users/alice',
      selectedInvocationProgress: {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'analyze', scope: [] },
        blockKind: 'step',
        attempt: '0',
        logicalInvocationRecordId: 'inv-1',
        input: 'Return the single word FIRST.',
        result: 'FIRST',
        workspace: { descriptor: { machineId: 'machine-1', directory: '/Users/alice', checkoutRootPath: '/Users/alice' } },
      },
    });
    // "Workspace ~" told nothing (FIN-DESIGN-REVIEW H4).
    expect(screen.findByTestId('workflow-run-workspace')).toBeNull();
    const text = screen.getTextContent();
    expect(text.indexOf('FIRST')).toBeGreaterThan(-1);
    expect(text.lastIndexOf('Return the single word')).toBeGreaterThan(text.indexOf('workflows.input.result'));
  });

  it('shows a nested working directory separately from its recorded checkout root', async () => {
    const screen = await renderContent({
      selectedInvocationId: 'inv-1',
      workspaceHomeDirectory: '/Users/alice',
      selectedInvocationProgress: {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'analyze', scope: [] },
        blockKind: 'step',
        attempt: '0',
        logicalInvocationRecordId: 'inv-1',
        workspace: {
          descriptor: {
            machineId: 'machine-1',
            directory: '/Users/alice/project/packages/ui',
            checkoutRootPath: '/Users/alice/project',
            sourceInvocation: {
              producer: { blockId: 'analyze', scope: { kind: 'current' } },
              invocationRecordId: 'inv-analyze-iteration-7',
            },
          },
        },
      },
    });

    expect(
      screen.findByTestId('workflow-run-workspace-path')?.props.children,
    ).toBe('~/project/packages/ui');
    expect(
      screen.findByTestId('workflow-run-workspace-checkout-root')?.props
        .children,
    ).toEqual(['workflows.workspace.projectCheckout', ': ', '~/project']);
    expect(
      screen.findByTestId('workflow-run-workspace-source')?.props.children,
    ).toEqual(
      'workflows.workspace.fromStep:{"block":"Analyze the repository"}',
    );
  });

  it('keeps an accepted stop request visible after the request itself has settled', async () => {
    const stopAgain = vi.fn();
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        id: 'run-1',
        state: 'running',
        availability: { cancel: true },
      }),
      machineName: 'Mac Studio',
      // The request completed; the Run is still active and the server
      // recorded `cancel_requested`. Reverting to "Stop" here told the
      // person to stop a Run that is already stopping.
      pendingControl: null,
      cancelRequested: true,
      onCancel: stopAgain,
    });

    expect(screen.getTextContent()).toContain(
      'workflows.run.stopRequested:{"machine":"Mac Studio"}',
    );
    expect(screen.getTextContent()).toContain('workflows.run.stopAgain');
    expect(screen.getTextContent()).not.toContain('"workflows.run.stop"');
    await screen.pressByTestIdAsync('workflow-run-cancel');
    expect(stopAgain).toHaveBeenCalledTimes(1);
  });

  it('does not invent a repeat-stop affordance from delete custody alone', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        state: 'outcome_uncertain',
        workflowCustodyState: 'pending',
        availability: { cancel: true },
      }),
      deleteBlockedByCustody: true,
      onCancel: vi.fn(),
    });

    // Custody is not a control state. Without a durable cancel receipt the
    // control is the ordinary Stop.
    expect(screen.getTextContent()).not.toContain('workflows.run.stopAgain');
    expect(screen.getTextContent()).toContain('workflows.run.stop');
  });

  it('presents canonical cancellation separately from unresolved stop confirmation', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'running', workflowCustodyState: 'pending' }),
      cancelRequested: true,
      pendingControl: null,
    });
    await screen.update(<WorkflowRunContent {...screen.contentProps}
      run={createWorkflowRunSummaryFixture({ state: 'cancelled', revision: 8,
        workflowCustodyState: 'pending', availability: { cancel: false, pause: false } })}
      cancelRequested={false}
      deleteBlockedByCustody
    />);

    expect(screen.getTextContent()).toContain('workflows.runState.cancelled');
    expect(screen.getTextContent()).not.toContain('workflows.run.stopping');
    expect(screen.findByTestId('workflow-run-custody-pending')).not.toBeNull();
    expect(screen.getTextContent()).toContain('workflows.recovery.waitingForStop');
  });

  it('resolves exactly one primary action when a terminal Run can also be run again', async () => {
    const onRunAgain = vi.fn();
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        id: 'run-1',
        state: 'succeeded',
        availability: { cancel: false, pause: false },
      }),
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-failed',
          lifecycle: 'failed',
        }),
      ],
      firstFailedInvocationId: 'inv-failed',
      firstFailedInvocationResolution: 'resolved',
      onRunAgain,
    });

    // The outcome region's dominant action is the one the state calls for.
    // `Run workflow again` stays available, but it stops competing with it.
    expect(
      screen
        .findAllByType(ToolbarButton)
        .filter((button) => button.props.tone === 'primary')
        .map((button) => button.props.testID),
    ).toEqual(['workflow-run-see-failures']);
    await screen.pressByTestIdAsync('workflow-run-run-again');
    expect(onRunAgain).toHaveBeenCalledOnce();
  });

  it('keeps Run again secondary after success without a selected final output', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        state: 'succeeded',
        availability: { cancel: false, pause: false },
      }),
      onRunAgain: vi.fn(),
    });
    expect(
      flattenTestStyle(
        screen.findByTestId('workflow-run-run-again')?.props.style,
      ).borderWidth,
    ).not.toBe(0);
  });

  it('leads a successful Run with no final output of its own with Open review when it produced a Review (U8 R6 R4b)', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'succeeded', availability: { cancel: false, pause: false } }),
      resultReview: { reviewId: 'review-49c7', isResult: true },
    });
    await flushHookEffects();
    // The Run's answer is the Review: its one way in, filled, where Inspect steps would otherwise sit.
    expect(screen.findByTestId('workflow-run-inspect-steps')).toBeNull();
    const open = screen.findAllByType(ToolbarButton).find((button) => button.props.testID === 'workflow-run-open-result');
    expect(open?.props.label).toBe('reviewWalkthrough.detail.openReview');
    expect(open?.props.tone).toBe('primary');
  });

  it('reads and opens a Run Review in its addressed Home while another Home is focused', async () => {
    const reviewId = 'addressed-review';
    const finding = 'Check the release destination';
    const addressedArtifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'review-reader', encryptionMode: 'plain' });
    addressedArtifacts.replaceStoredRow(createPlainArtifactHttpFixture({
      id: reviewId, title: 'Release Review', isDecrypted: true,
      header: { kind: 'review.v1', v: 1, reviewId, title: 'Release Review' },
      body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'running', startedAt: 1, finishedAt: null, reviewerIds: ['first'], runs: [] }] }),
      ownerAccountId: 'review-reader', access: 'owner', storageMode: 'plain',
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    }, 'review-reader'));
    const homes = await serveActionHomes({
      homes: [
        { key: 'addressed', serverUrl: 'https://run-review-addressed.test', accountId: 'review-reader', currentAccount: true },
        { key: 'focused', serverUrl: 'https://run-review-focused.test', accountId: 'focused-reader' },
      ],
      route: request => {
        if (request.home === 'addressed' && request.accountId === 'review-reader') {
          const artifactReply = addressedArtifacts.handle(request.url.href, { method: request.method, body: JSON.stringify(request.body) });
          if (artifactReply) return artifactReply;
        }
        if (request.home === 'addressed' && request.accountId === 'review-reader' && request.path === '/v1/reviews/get') {
          return Response.json({
            review: { reviewId, projectSourceId: null, workflowId: null, workflowRunId: 'run-1',
              subjectKind: 'repository', sourceKind: 'workflow', state: 'running', currentRoundOrdinal: 1,
              startedAt: 1, finishedAt: null, createdAt: 1, updatedAt: 2, counts: { total: 1, needsDecision: 1 } },
            human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [], needsYou: {
              reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false, requestedVerdict: false,
              pendingDecisions: false, canSubmitVerdict: false,
            } },
          });
        }
        if (request.home === 'addressed' && request.accountId === 'review-reader' && request.path === '/v1/reviews/comments') {
          return Response.json({ items: [storePlainReviewCommentFixture(buildReviewCommentFixture({
            reviewId, accountId: 'review-reader', findingIdentity: 'a'.repeat(64), findingId: 'release-destination', finding: {
              id: 'release-destination', title: finding, summary: finding, severity: 'high', category: 'correctness',
            },
          }))], cursor: null });
        }
        return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
      },
    });
    onTestFinished(() => homes.dispose());
    const serverId = homes.homes.addressed!.id;
    function AddressedRun({ children }: React.PropsWithChildren) {
      const { binding } = useServerCredentialAccountScopeBinding(serverId);
      return <WorkflowAccountLifetimeProvider value={binding}>{children}</WorkflowAccountLifetimeProvider>;
    }
    const screen = await renderContent({
      active: true, serverId,
      run: createWorkflowRunSummaryFixture({ state: 'succeeded' }),
      resultReview: { reviewId, isResult: true },
    }, content => <AddressedRun>{content}</AddressedRun>);

    await vi.waitFor(() => expect(screen.getTextContent()).toContain(finding));
    await screen.pressByTestIdAsync('workflow-run-open-result');
    expect(routerPush).toHaveBeenLastCalledWith(artifactResourceRoute({ kind: 'artifact', artifactId: reviewId }, serverId));
    expect(getActiveServerAccountScope()?.accountId).toBe('focused-reader');
  });

  it('shows settled reviewer coverage in Flow, Steps and Activity when the reviewer invocation completed mechanically', async () => {
    const reviewers = projectReviewRoundReviewers({ state: 'partial',
      reviewerIds: ['step-1-reviewer-1', 'step-1-reviewer-2'], runs: [],
      reviewerOutcomes: [
        { reviewerId: 'step-1-reviewer-1', outcome: 'partial' },
        { reviewerId: 'step-1-reviewer-2', outcome: 'failed', reason: { run: 'failed', errorCode: 'provider_model_not_found' } },
      ],
    }, undefined);
    const definition = createWorkflowDefinitionFixture({ blocks: [{ kind: 'parallel', id: 'reviewers',
      failurePolicy: 'collect_outcomes', branches: reviewers.map(reviewer => ({ id: `branch-${reviewer.reviewerId}`,
        blocks: [{ kind: 'action', id: reviewer.reviewerId, name: reviewer.name, actionId: 'review.start', input: {} }],
      })),
    }] });
    const row = (id: string, parentRecordId: string | null, memberOrdinal: string, sequence: string) =>
      createWorkflowInvocationIndexFixture({ id, parentRecordId, memberOrdinal, sequence, lifecycle: 'completed' });
    const screen = await renderContent({ title: 'Code review · Changes', definition, view: 'flow',
      run: createWorkflowRunSummaryFixture({ state: 'succeeded', availability: { cancel: false, pause: false } }),
      resultReview: { reviewId: 'review-49c7', isResult: true, reviewers },
      invocations: [row('root', null, '0', '0'), row('parallel', 'root', '0', '1'),
        row('first-frame', 'parallel', '0', '2'), row('first-reviewer', 'first-frame', '0', '3'),
        row('second-frame', 'parallel', '1', '4'), row('second-reviewer', 'second-frame', '0', '5')],
    });
    const warnings = () => screen.findAllByType(StatusPill).filter(pill => pill.props.variant === 'warning')
      .map(pill => pill.props.label);
    // The pill says what is wrong; what to do about it reads where the step is opened.
    expect(warnings()).toEqual(expect.arrayContaining(['reviewWalkthrough.collection.statePartial', 'settingsProviders.errors.modelNotFoundTitle']));
    expect(screen.getTextContent().replace(/\s/g, ' ')).toContain('Code review · Changes');
    await screen.update(<WorkflowRunContent {...screen.contentProps} view="steps" />);
    expect(warnings()).toEqual(expect.arrayContaining(['reviewWalkthrough.collection.statePartial', 'settingsProviders.errors.modelNotFoundTitle']));
    expect(screen.getTextContent()).not.toContain('settingsProviders.errors.modelNotFoundDescription');
    await screen.update(<WorkflowRunContent {...screen.contentProps} view="steps" selectedInvocationId="second-reviewer" />);
    expect(screen.getTextContent()).toContain('settingsProviders.errors.modelNotFoundDescription');
    // Include the two reviewer rows beyond the structural rows in the recycler's measured viewport.
    virtualizedListState.renderItemLimit = 5;
    await screen.update(<WorkflowRunContent {...screen.contentProps} view="activity" />);
    expect(screen.getTextContent()).toContain('reviewWalkthrough.collection.statePartial');
    expect(screen.getTextContent()).toContain('settingsProviders.errors.modelNotFoundTitle');
  });

  it('offers the canonical Steps view when a successful Run has no final output', async () => {
    const connection = await serveActionHomes({ homes: [{ key: 'navigation', serverUrl: 'https://workflow-run-navigation.test', accountId: 'run-navigation-account' }],
      route: request => createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined });
    onTestFinished(() => connection.dispose());
    const onChangeView = vi.fn();
    const screen = await renderContent({
      active: true,
      serverId: connection.homes.navigation!.id,
      run: createWorkflowRunSummaryFixture({
        state: 'succeeded',
        availability: { cancel: false, pause: false },
      }),
      onChangeView,
    });
    await flushHookEffects();
    expect(screen.findByTestId('workflow-run-inspect-steps') !== null).toBe(
      true,
    );
    // A healthy Run stays calm: Inspect steps is offered, but not as a filled primary.
    expect(screen.findByTestId('workflow-run-inspect-steps')?.props.tone).not.toBe('primary');
    await screen.pressByTestIdAsync('workflow-run-inspect-steps');
    expect(onChangeView).toHaveBeenCalledWith('steps');
  });

  it('leads a stopped Run with Run workflow again, not Inspect steps (07 §6.1)', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        state: 'cancelled',
        workflowCustodyState: 'settled',
        availability: { cancel: false, pause: false },
      }),
      onChangeView: vi.fn(),
      onRunAgain: vi.fn(),
    });
    expect(
      screen
        .findAllByType(ToolbarButton)
        .filter((button) => button.props.tone === 'primary')
        .map((button) => button.props.testID),
    ).toEqual(['workflow-run-run-again']);
    expect(screen.findByTestId('workflow-run-inspect-steps')).toBeNull();
  });

  it('states how many interventions the Needs-you section holds', async () => {
    const screen = await renderContent({
      invocationProgressById: openedLeafProgress('inv-a', 'inv-b'),
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'running' }),
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-a',
          lifecycle: 'waiting_for_approval',
        }),
        createWorkflowInvocationIndexFixture({
          id: 'inv-b',
          sequence: '1',
          lifecycle: 'needs_attention',
        }),
      ],
    });

    const section = screen.findByTestId('workflow-run-needs-you');
    expect(section?.props.accessibilityLabel).toBe(
      'workflows.a11y.needsYou:{"count":2}',
    );
    expect(screen.getTextContent()).toContain('2');
  });

  it('announces a failed control request instead of leaving it silent', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'running' }),
      errorLabel: 'workflows.problem.targetUnavailable',
      errorSemantics: 'alert',
    });

    expect(
      screen.findByTestId('workflow-run-error')?.props.accessibilityRole,
    ).toBe('alert');
  });

  it('says why the Run failed and its next step before Open in Side Chat', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'failed', errorCode: 'approval_required' }),
      errorLabel: 'child.yaml changed', errorIsFailureReason: true, reloadLabel: 'Review file',
      onReload: () => {}, onOpenFailureInSideChat: () => {},
    });
    const order = [...new Set(screen.root.findAll(node => typeof node.props.testID === 'string')
      .map(node => String(node.props.testID)))].filter(id => ['workflow-run-outcome', 'workflow-run-error', 'workflow-run-reload',
      'workflow-run-open-failure-side-chat'].includes(id));
    expect(order).toEqual(['workflow-run-outcome', 'workflow-run-error', 'workflow-run-reload', 'workflow-run-open-failure-side-chat']);
  });

  it('lets someone copy the exact technical identifiers', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        id: 'run-exact',
        state: 'running',
      }),
    });

    await openTechnicalDetails(screen);
    expect(screen.findByTestId('workflow-run-run-id')?.props.selectable).toBe(
      true,
    );
    expect(screen.findByTestId('workflow-run-revision')?.props.selectable).toBe(
      true,
    );
  });

  it('offers a reviewed new whole Run when the original workspace is unavailable', async () => {
    const startReviewedNewRun = vi.fn();
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        state: 'cancelled',
        workflowCustodyState: 'settled',
      }),
      selectedInvocationId: 'inv-1',
      selectedInvocationProgress: {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'analyze', scope: [] },
        blockKind: 'step',
        attempt: '0',
        logicalInvocationRecordId: 'inv-1',
        reason: { code: 'workspace_unavailable' },
      },
      onRestoreWorkspace: vi.fn(),
      onStartReviewedNewRun: startReviewedNewRun,
    });

    // No restoration producer exists, so this is D4's second arm — and the
    // copy warns about repetition because only this arm repeats work.
    expect(screen.getTextContent()).toContain(
      'workflows.workspace.unavailableNewRunBody',
    );
    expect(
      screen.findAllByTestId('workflow-run-restore-workspace'),
    ).toHaveLength(0);
    await screen.pressByTestIdAsync('workflow-run-start-reviewed-new-run');
    expect(startReviewedNewRun).toHaveBeenCalledTimes(1);
    expect(screen.findAllByTestId('workflow-run-reattach')).toHaveLength(0);
  });

  it('offers exact workspace restoration when the canonical recovery projection permits it', async () => {
    const restoreWorkspace = vi.fn();
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        state: 'interrupted',
        // Settled custody removes the waiting-for-stop block, so this is
        // the exact state in which both D4 arms were offered together.
        workflowCustodyState: 'settled',
        availability: { restoreWorkspace: true },
      }),
      selectedInvocationId: 'inv-1',
      selectedInvocationRecoveryAvailability: {
        reattach: { kind: 'unavailable', reason: 'workspace_unavailable' },
        retry: { kind: 'unavailable', reason: 'workspace_unavailable' },
        continueSameConversation: {
          kind: 'unavailable',
          reason: 'workspace_unavailable',
        },
        continueFreshAgent: {
          kind: 'unavailable',
          reason: 'workspace_unavailable',
        },
        restoreWorkspace: { kind: 'available' },
      },
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          lifecycle: 'failed',
        }),
      ],
      selectedInvocationProgress: {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'analyze', scope: [] },
        blockKind: 'step',
        attempt: '0',
        logicalInvocationRecordId: 'inv-1',
        reason: { code: 'workspace_unavailable' },
        workspace: {
          creationIntent: {
            kind: 'git_worktree',
            sourceDirectory: '/repo',
            baseRef: 'a'.repeat(40),
            displayName: 'workflow-analyze',
            branchMode: 'new',
          },
          descriptor: {
            machineId: 'machine-1',
            directory: '/repo/.worktrees/workflow-analyze',
            checkoutRootPath: '/repo/.worktrees/workflow-analyze',
            checkout: { kind: 'git_worktree', branchName: 'workflow-analyze' },
          },
        },
      },
      onRestoreWorkspace: restoreWorkspace,
      onStartReviewedNewRun: vi.fn(),
    });

    await screen.pressByTestIdAsync('workflow-run-restore-workspace');
    expect(restoreWorkspace).toHaveBeenCalledTimes(1);
    // Restoring resumes this Run with its completed work intact, so the
    // strictly worse offer is withheld and the copy does not warn about
    // repeating work that will not be repeated.
    expect(
      screen.findAllByTestId('workflow-run-start-reviewed-new-run'),
    ).toHaveLength(0);
    expect(screen.getTextContent()).toContain(
      'workflows.workspace.unavailableRestoreBody',
    );
    expect(screen.getTextContent()).not.toContain(
      'workflows.recovery.repeatedEffectWarning',
    );
  });

  it('blocks workspace replacement while authoritative Run custody is still pending', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        state: 'interrupted',
        workflowCustodyState: 'pending',
      }),
      selectedInvocationId: 'inv-1',
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          lifecycle: 'failed',
        }),
      ],
      selectedInvocationProgress: {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'analyze', scope: [] },
        blockKind: 'step',
        attempt: '0',
        logicalInvocationRecordId: 'inv-1',
        reason: { code: 'workspace_unavailable' },
      },
      onStartReviewedNewRun: vi.fn(),
    });

    expect(
      screen.findByTestId('workflow-run-recovery-waiting-for-stop'),
    ).toBeTruthy();
    expect(
      screen.findByTestId('workflow-run-start-reviewed-new-run'),
    ).toBeNull();
  });

  it('gives the completion haptic a visible twin on the outcome region', async () => {
    firstAnimationFrame.active = true;
    onTestFinished(() => { firstAnimationFrame.active = false; });
    const emphasised = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'succeeded' }),
      completionEmphasis: true,
    });
    const quiet = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'succeeded' }),
    });

    // A haptic with nothing on screen is feedback only some users receive, and the
    // wash is opacity only (07 §M1): the region's box is the same before, during and
    // after the moment, so the tabs and the map never move.
    const emphasisedRegion = flattenTestStyle(
      emphasised.findByTestId('workflow-run-outcome-region')?.props.style,
    );
    const quietRegion = flattenTestStyle(
      quiet.findByTestId('workflow-run-outcome-region')?.props.style,
    );
    expect(emphasisedRegion).toEqual(quietRegion);
    const emphasisedLayer = flattenTestStyle(
      emphasised.findByTestId('workflow-run-outcome-emphasis')?.props.style,
    );
    const quietLayer = flattenTestStyle(
      quiet.findByTestId('workflow-run-outcome-emphasis')?.props.style,
    );
    // The layer stays mounted so the tint can fade out instead of cutting.
    expect(emphasisedLayer.position).toBe('absolute');
    expect(emphasisedLayer.backgroundColor).toBeDefined();
    expect(emphasisedLayer.opacity).toBe(1);
    expect(quietLayer.opacity).toBe(0);
  });

  it('offers Change steps in this Run among the other actions, and says that steps changed while it ran', async () => {
    await withPopoverWebGlobals(async () => {
      const changeSteps = vi.fn();
      const screen = await renderContent({
        run: createWorkflowRunSummaryFixture({ state: 'running', availability: { cancel: true } }),
        onChangeSteps: changeSteps,
        stepEdits: new Map([['step-1', 'Changed by Mia, 14:20']]),
        view: 'steps',
      });
      expect(screen.getTextContent()).toContain('workflows.run.stepsEdit.changedMeta');
      expect(screen.findByTestId('workflow-run-change-steps')).toBeNull();
      await screen.pressByTestIdAsync('workflow-run-overflow');
      await layoutPopoverContent(screen);
      await screen.pressByTestIdAsync('workflow-run-change-steps');
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      expect(changeSteps).toHaveBeenCalledOnce();
    });
  });

  it.each(['flow', 'steps'] as const)('says that a step was left out of the Run, in %s, never that it was skipped or is waiting', async (view) => {
    for (const state of ['running', 'succeeded'] as const) {
      const screen = await renderContent({
        run: createWorkflowRunSummaryFixture({ state, ...(state === 'succeeded' ? { workflowCustodyState: 'settled' as const } : {}) }), view,
        definition: createWorkflowDefinitionFixture({ blocks: [
          { kind: 'wait', id: 'kept', name: 'First check', document: { text: 'Check', references: [], attachments: [] } },
          { kind: 'wait', id: 'out', name: 'Second check', document: { text: 'Check again', references: [], attachments: [] } },
        ] }),
        invocationHistoryComplete: true,
        stepEdits: new Map([['out', 'Left out by Mia, 14:20']]), leftOutSteps: new Set(['out']),
      });
      if (view === 'flow') {
        expect(screen.findByTestId('workflow-run-flow-node-out-left-out')?.props.children).toBe('workflows.run.stepsEdit.leftOut');
        expect(screen.findByTestId('workflow-run-flow-node-out-not-started')).toBeNull();
        expect(screen.findByTestId('workflow-run-flow-node-kept-left-out')).toBeNull();
      } else {
        expect(screen.getTextContent().split('Left out by Mia, 14:20')).toHaveLength(2);
      }
      await screen.unmount();
    }
  });

  it('offers active replay only in the overflow beside the existing Stop action', async () => {
    await withPopoverWebGlobals(async () => {
      const replay = vi.fn();
      const screen = await renderContent({
        run: createWorkflowRunSummaryFixture({ state: 'running', availability: { cancel: true } }),
        onCancel: vi.fn(),
        onRunAgainFromMenu: replay,
      });
      expect(screen.findByTestId('workflow-run-cancel')).not.toBeNull();
      expect(screen.findByTestId('workflow-run-run-again')).toBeNull();
      expect(screen.findByTestId('workflow-run-another-round')).toBeNull();
      await screen.pressByTestIdAsync('workflow-run-overflow');
      await layoutPopoverContent(screen);
      await screen.pressByTestIdAsync('workflow-run-run-again');
      // The menu closes first and runs the action one macrotask later.
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      expect(replay).toHaveBeenCalledOnce();
    });
  });

  it('keeps Delete history in the destructive overflow instead of beside normal actions', async () => {
    const screen = await renderContent({
      onDelete: vi.fn(),
      onRunAgain: vi.fn(),
    });
    expect(screen.findByTestId('workflow-run-delete')).toBeNull();
    expect(screen.findByTestId('workflow-run-overflow')?.props.accessibilityLabel).toBe('common.moreActions');
  });

  it('offers Save as workflow from the frozen managed definition through the actions menu', async () => {
    const saveAsWorkflow = vi.fn();
    // The overflow opens the real canonical Popover, whose web placement owner
    // subscribes to `window`. The shared testkit harness supplies exactly those
    // globals instead of replacing the owner with a local stand-in.
    await withPopoverWebGlobals(async () => {
      const screen = await renderContent({
        hasSource: true,
        onSaveAsWorkflow: saveAsWorkflow,
        onDelete: vi.fn(),
      });

      await screen.pressByTestIdAsync('workflow-run-overflow');
      expect(screen.findByTestId('workflow-run-save-as-workflow')).toBeTruthy();
      await layoutPopoverContent(screen);
      await screen.pressByTestIdAsync('workflow-run-save-as-workflow');
      // The canonical row-actions owner closes the menu and runs the action
      // off the current block — one macrotask on web — so the dispatch is
      // flushed with exactly that yield, as the owner's own test does.
      await act(async () => {
        await new Promise((resolve) => {
          setTimeout(resolve, 0);
        });
      });
    });
    expect(saveAsWorkflow).toHaveBeenCalledTimes(1);
  });

  it('gives every actionable Run row a real press target and leaves header buttons at their own size', async () => {
    const onSelectInvocation = vi.fn();
    const screen = await renderContent({
      onSelectInvocation,
      invocationProgressById: openedLeafProgress('inv-1'),
      run: createWorkflowRunSummaryFixture({
        id: 'run-1',
        state: 'running',
        availability: { cancel: true, pause: true },
      }),
      onCancel: vi.fn(),
      onPause: vi.fn(),
      onRunAgain: vi.fn(),
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          parentRecordId: 'run-root',
          lifecycle: 'waiting_for_approval',
        }),
      ],
    });

    // `hitSlop` is inert on react-native-web's `Pressable`, and the desktop
    // app IS the web bundle, so a slop-declared row target is a target that
    // does not exist. A row's frame has to be real box model.
    for (const testID of ['workflow-run-invocations-row-inv-1']) {
      const node = screen.findByTestId(testID);
      expect(node, testID).toBeTruthy();
      // This web SDK fixture has a precise pointer. The shared target owner
      // requires 24 CSS px here; 44 is the finger floor (48 on Android).
      expect(flattenTestStyle(node?.props.style).minHeight, testID).toBe(24);
      expect(node?.props.hitSlop, testID).toBeUndefined();
      await screen.pressByTestIdAsync(testID);
      expect(onSelectInvocation).toHaveBeenCalledWith('inv-1');
    }
    // The header's buttons own their target in the shared button (the touch floor
    // where the pointer is a finger); the Run never stretches their visible box to
    // the touch target under a precise pointer (DESIGN-14 D1).
    for (const testID of [
      'workflow-run-cancel',
      'workflow-run-pause',
      'workflow-run-run-again',
      'workflow-run-needs-you-inv-1',
    ]) {
      const node = screen.findByTestId(testID);
      expect(node, testID).toBeTruthy();
      const style =
        typeof node?.props.style === 'function'
          ? node.props.style({ hovered: false, pressed: false, focused: false })
          : node?.props.style;
      expect(flattenTestStyle(style).minHeight ?? 0, testID).toBeLessThan(44);
    }
  });

  it('offers explicit same-conversation and fresh-Agent retry choices', async () => {
    const same = vi.fn();
    const fresh = vi.fn();
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
      selectedInvocationId: 'inv-1',
      selectedInvocationRecoveryAvailability: {
        reattach: { kind: 'unavailable', reason: 'invocation_not_recoverable' },
        retry: { kind: 'available', causalInvocationIds: ['inv-1'] },
        continueSameConversation: { kind: 'available' },
        continueFreshAgent: { kind: 'available' },
        restoreWorkspace: {
          kind: 'unavailable',
          reason: 'recovery_not_prepared',
        },
      },
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          lifecycle: 'failed',
        }),
      ],
      onRetrySameConversation: same,
      onRetryFreshAgent: fresh,
    });
    await screen.pressByTestIdAsync('workflow-run-retry-same');
    await screen.pressByTestIdAsync('workflow-run-retry-fresh');
    expect(same).toHaveBeenCalledTimes(1);
    expect(fresh).toHaveBeenCalledTimes(1);
  });

  it.each(['action', 'root', 'if', 'loop'] as const)(
    'offers a plain Retry for a recoverable %s that presses through the retry handler',
    async (blockKind) => {
      const retry = vi.fn();
      const same = vi.fn();
      const fresh = vi.fn();
      const notPrepared = { kind: 'unavailable', reason: 'recovery_not_prepared' } as const;
      const screen = await renderContent({
        run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
        selectedInvocationId: 'inv-1',
        selectedInvocationRecoveryAvailability: {
          reattach: { kind: 'unavailable', reason: 'invocation_not_recoverable' },
          retry: { kind: 'available', causalInvocationIds: ['inv-1'] },
          continueSameConversation: notPrepared,
          continueFreshAgent: notPrepared,
          restoreWorkspace: notPrepared,
        },
        invocations: [
          createWorkflowInvocationIndexFixture({ id: 'inv-1', lifecycle: 'failed' }),
        ],
        selectedInvocationProgress: {
          kind: 'happier.workflow-progress.v1',
          invocationPath: { blockId: blockKind === 'root' ? '$root' : 'projector', scope: [] },
          blockKind,
          attempt: '0',
          logicalInvocationRecordId: 'inv-1',
        },
        onRetry: retry,
        onRetrySameConversation: same,
        onRetryFreshAgent: fresh,
      });
      // An Action or frame is never offered as an Agent; Retry reads as itself and shares the card.
      expect(screen.findByTestId('workflow-run-retry-same')).toBeNull();
      expect(screen.findByTestId('workflow-run-retry-fresh')).toBeNull();
      expect(screen.findByTestId('workflow-run-retry-replacement')).toBeNull();
      expect(screen.getTextContent()).not.toContain('workflows.recovery.freshAgent');
      expect(screen.getTextContent()).toContain('workflows.recovery.retry');
      expect(screen.findByTestId('workflow-run-recovery-card')).not.toBeNull();
      await screen.pressByTestIdAsync('workflow-run-retry');
      expect(retry).toHaveBeenCalledTimes(1);
      expect(same).not.toHaveBeenCalled();
      expect(fresh).not.toHaveBeenCalled();
    },
  );

  it('offers an Agent step only its conversation choices, never a plain Retry', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
      selectedInvocationId: 'inv-1',
      selectedInvocationRecoveryAvailability: {
        reattach: { kind: 'unavailable', reason: 'invocation_not_recoverable' },
        retry: { kind: 'available', causalInvocationIds: ['inv-1'] },
        continueSameConversation: { kind: 'available' },
        continueFreshAgent: { kind: 'available' },
        restoreWorkspace: { kind: 'unavailable', reason: 'recovery_not_prepared' },
      },
      invocations: [
        createWorkflowInvocationIndexFixture({ id: 'inv-1', lifecycle: 'failed' }),
      ],
      selectedInvocationProgress: {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'analyze', scope: [] },
        blockKind: 'step',
        attempt: '0',
        logicalInvocationRecordId: 'inv-1',
      },
      onRetry: vi.fn(),
      onRetrySameConversation: vi.fn(),
      onRetryFreshAgent: vi.fn(),
    });
    expect(screen.findByTestId('workflow-run-retry')).toBeNull();
    expect(screen.findByTestId('workflow-run-retry-same')).not.toBeNull();
    expect(screen.findByTestId('workflow-run-retry-fresh')).not.toBeNull();
  });

  it('shows no Retry control for an Action whose owner answer is unavailable', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
      selectedInvocationId: 'inv-1',
      selectedInvocationRecoveryAvailability: {
        reattach: { kind: 'unavailable', reason: 'invocation_not_recoverable' },
        retry: { kind: 'unavailable', reason: 'invocation_not_recoverable' },
        continueSameConversation: { kind: 'unavailable', reason: 'invocation_not_recoverable' },
        continueFreshAgent: { kind: 'unavailable', reason: 'invocation_not_recoverable' },
        restoreWorkspace: { kind: 'unavailable', reason: 'recovery_not_prepared' },
      },
      invocations: [
        createWorkflowInvocationIndexFixture({ id: 'inv-1', lifecycle: 'failed' }),
      ],
      selectedInvocationProgress: {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'projector', scope: [] },
        blockKind: 'action',
        attempt: '0',
        logicalInvocationRecordId: 'inv-1',
      },
      onRetry: vi.fn(),
    });
    expect(screen.findByTestId('workflow-run-retry')).toBeNull();
  });

  it('formats and exposes only the actual resolved workspace through canonical actions', async () => {
    const copyWorkspace = vi.fn();
    const openWorkspace = vi.fn();
    const screen = await renderContent({
      selectedInvocationId: 'inv-1',
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          lifecycle: 'running',
        }),
      ],
      selectedInvocationProgress: {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'analyze', scope: [] },
        blockKind: 'step',
        attempt: '0',
        logicalInvocationRecordId: 'inv-1',
        workspace: {
          descriptor: {
            machineId: 'machine-1',
            directory: '/Users/alice/project',
            checkoutRootPath: '/Users/alice/project',
            workspaceRefId: 'workspace-1',
            checkout: { kind: 'git_worktree', branchName: 'workflow/analyze' },
          },
        },
      },
      workspaceHomeDirectory: '/Users/alice',
      onCopyWorkspace: copyWorkspace,
      onOpenWorkspace: openWorkspace,
    });

    expect(screen.findByTestId('workflow-run-workspace-path')).toBeTruthy();
    expect(screen.getTextContent()).toContain('~/project');
    expect(screen.getTextContent()).toContain('workflow/analyze');
    await screen.pressByTestIdAsync('workflow-run-copy-workspace');
    await screen.pressByTestIdAsync('workflow-run-open-workspace');
    expect(copyWorkspace).toHaveBeenCalledWith('/Users/alice/project');
    expect(openWorkspace).toHaveBeenCalledWith(
      'workspace-1',
      '/Users/alice/project',
    );
  });

  it('does not offer retry or execution navigation for an ineligible selected row', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        state: 'interrupted',
        availability: { inspectExecution: false },
      }),
      selectedInvocationId: 'inv-1',
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          lifecycle: 'completed',
        }),
      ],
      selectedInvocationProgress: {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'analyze', scope: [] },
        blockKind: 'step',
        attempt: '0',
        logicalInvocationRecordId: 'inv-1',
        execution: {
          kind: 'session',
          sessionId: 'session-1',
          localInputId: 'input-1',
        },
      },
      onRetrySameConversation: vi.fn(),
      onRetryFreshAgent: vi.fn(),
      onOpenSession: vi.fn(),
    });

    expect(screen.findByTestId('workflow-run-retry-same')).toBeNull();
    expect(screen.findByTestId('workflow-run-retry-fresh')).toBeNull();
    expect(screen.findByTestId('workflow-run-open-session')).toBeNull();
  });

  /**
   * UX §3.3: a completed Run's primary action is **Open result**, and a Run
   * whose outcomes include failures leads with **See failures** instead. Both
   * navigate to the exact producing/failing invocation through the canonical
   * structure projection — never to "the latest row".
   */
  it('leads a completed Run with Open result and opens the exact final-output producer', async () => {
    const onSelectInvocation = vi.fn();
    const definition = createWorkflowDefinitionFixture({
      blocks: [
        {
          kind: 'step',
          id: 'analyze',
          document: {
            text: 'Analyze changes',
            references: [],
            attachments: [],
          },
          input: [],
          result: { kind: 'text' },
        },
        {
          kind: 'step',
          id: 'implement',
          document: {
            text: 'Implement the plan',
            references: [],
            attachments: [],
          },
          input: [],
          result: { kind: 'text' },
        },
      ],
      finalOutput: {
        kind: 'result',
        producer: { blockId: 'implement', scope: { kind: 'current' } },
        path: [],
      },
    });
    const invocations = [
      createWorkflowInvocationIndexFixture({
        id: 'inv-root',
        sequence: '0',
        parentRecordId: null,
        memberOrdinal: '0',
        lifecycle: 'completed',
      }),
      createWorkflowInvocationIndexFixture({
        id: 'inv-analyze',
        sequence: '1',
        parentRecordId: 'inv-root',
        memberOrdinal: '0',
        lifecycle: 'completed',
      }),
      createWorkflowInvocationIndexFixture({
        id: 'inv-implement',
        sequence: '2',
        parentRecordId: 'inv-root',
        memberOrdinal: '1',
        lifecycle: 'completed',
      }),
    ];
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'succeeded' }),
      definition,
      invocations,
      // The canonical Action result names the exact producer row; this
      // consumer opens that row and never derives one.
      finalOutputInvocationId: 'inv-implement',
      resultLabel: 'All checks green',
      onSelectInvocation,
    });

    expect(screen.getTextContent()).toContain('All checks green');
    expect(screen.findAllByTestId('workflow-run-see-failures')).toHaveLength(0);
    await screen.pressByTestIdAsync('workflow-run-open-result');
    expect(onSelectInvocation).toHaveBeenCalledWith('inv-implement');
    await screen.unmount();

    // Full width, the Completed state shows Run workflow again next to Open result (07 §6.1, M15; lab
    // run-A_completed); the `⋯` never repeats it.
    const wide = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'succeeded' }),
      definition, invocations, finalOutputInvocationId: 'inv-implement', resultLabel: 'All checks green',
      onSelectInvocation, onRunAgain: vi.fn(),
    });
    expect(wide.findAllByType(ToolbarButton).map((button) => button.props.testID))
      .toEqual(expect.arrayContaining(['workflow-run-run-again', 'workflow-run-open-result']));
    await wide.unmount();
    // Beside the open result the header's column is narrow: it keeps one action slot on the title's line in every
    // state (FIN-DESIGN-ACCEPT-2 F2, no travel), so Run workflow again is the `⋯` entry there, never both.
    const opened = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'succeeded' }),
      definition, invocations, finalOutputInvocationId: 'inv-implement', resultLabel: 'All checks green',
      onSelectInvocation, selectedInvocationId: 'inv-implement', onRunAgain: vi.fn(),
    });
    expect(opened.findAllByType(ToolbarButton).map((button) => button.props.testID)).toEqual(['workflow-run-open-result']);
    expect(opened.findAllByType(ItemRowActions).flatMap((menu) => menu.props.actions.map((action: { id: string }) => action.id)))
      .toContain('workflow-run-run-again');
  });

  it('keeps a running Run’s Pause at boundary and Stop visible beside an open step', async () => {
    const running = { run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'running', availability: { cancel: true, pause: true } }),
      invocations: [createWorkflowInvocationIndexFixture({ id: 'inv-1', parentRecordId: 'run-root', lifecycle: 'running' })],
      onCancel: vi.fn(), onPause: vi.fn() } satisfies Partial<ContentProps>;
    const wide = await renderContent(running);
    expect(wide.findByTestId('workflow-run-pause')).not.toBeNull();
    await wide.unmount();
    const beside = await renderContent({ ...running, selectedInvocationId: 'inv-1' });
    expect(beside.findByTestId('workflow-run-pause')).not.toBeNull();
    expect(beside.findByTestId('workflow-run-cancel')).not.toBeNull();
    expect(beside.findAllByType(ItemRowActions).flatMap((menu) => menu.props.actions.map((action: { id: string }) => action.id)))
      .not.toContain('workflow-run-pause');
  });

  it('keeps a structured final output in its result pane instead of printing it under the outcome', async () => {
    const onSelectInvocation = vi.fn();
    const definition = createWorkflowDefinitionFixture({
      blocks: [
        {
          kind: 'step',
          id: 'analyze',
          document: {
            text: 'Analyze changes',
            references: [],
            attachments: [],
          },
          input: [],
          result: { kind: 'text' },
        },
        {
          kind: 'step',
          id: 'implement',
          document: {
            text: 'Implement the plan',
            references: [],
            attachments: [],
          },
          input: [],
          result: { kind: 'text' },
        },
      ],
      finalOutput: {
        kind: 'result',
        producer: { blockId: 'implement', scope: { kind: 'current' } },
        path: [],
      },
    });
    const invocations = [
      createWorkflowInvocationIndexFixture({
        id: 'inv-root',
        sequence: '0',
        parentRecordId: null,
        memberOrdinal: '0',
        lifecycle: 'completed',
      }),
      createWorkflowInvocationIndexFixture({
        id: 'inv-analyze',
        sequence: '1',
        parentRecordId: 'inv-root',
        memberOrdinal: '0',
        lifecycle: 'completed',
      }),
      createWorkflowInvocationIndexFixture({
        id: 'inv-implement',
        sequence: '2',
        parentRecordId: 'inv-root',
        memberOrdinal: '1',
        lifecycle: 'completed',
      }),
    ];
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'succeeded' }),
      definition,
      invocations,
      // The canonical Action result names the exact producer row; this
      // consumer opens that row and never derives one.
      finalOutputInvocationId: 'inv-implement',
      resultLabel: JSON.stringify({ allPassed: false, nextParticipants: [{ kind: 'session' }] }, null, 2),
      onSelectInvocation,
    });

    expect(screen.getTextContent()).not.toContain('allPassed');
    expect(screen.findAllByTestId('workflow-run-result')).toHaveLength(0);
    expect(screen.findAllByTestId('workflow-run-see-failures')).toHaveLength(0);
    await screen.pressByTestIdAsync('workflow-run-open-result');
    expect(onSelectInvocation).toHaveBeenCalledWith('inv-implement');
  });

  it.each([{ items: ['alpha', 'beta', 'gamma'] }, null])('opens the canonical final value when its loop producer has only a container result: %j', async (value) => {
    const invocation = createWorkflowInvocationIndexFixture({ id: 'loop-result', lifecycle: 'completed' });
    const progress = WorkflowProgressEnvelopeV1Schema.parse({
      kind: 'happier.workflow-progress.v1', blockKind: 'loop', attempt: '0',
      logicalInvocationRecordId: invocation.id, invocationPath: { blockId: 'loop-1', scope: [] },
      containerResult: { kind: 'container', containerRecordId: invocation.id },
    });
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'succeeded' }),
      definition: createWorkflowDefinitionFixture({ finalOutput: {
        kind: 'result', producer: { blockId: 'loop-1', scope: { kind: 'current' } }, path: [],
      } }),
      invocations: [invocation], finalOutputInvocationId: invocation.id,
      result: value, resultLabel: JSON.stringify(value),
      selectedInvocationId: invocation.id, selectedInvocationProgress: progress,
    });
    expect(screen.findByTestId('workflow-run-invocation-result')).not.toBeNull();
    expect(screen.getTextContent()).toContain(value === null ? 'null' : 'alpha');
    // The final value belongs only to its authenticated producer, never a neighboring step.
    await screen.update(<WorkflowRunContent {...screen.contentProps} finalOutputInvocationId="other" />);
    expect(screen.findByTestId('workflow-run-invocation-result')).toBeNull();
  });

  it('offers no Open result beside the Report that already shows the result', async () => {
    const definition = createWorkflowDefinitionFixture({
      finalOutput: { kind: 'result', producer: { blockId: 'step-1', scope: { kind: 'current' } }, path: [] },
    });
    const invocation = createWorkflowInvocationIndexFixture({ id: 'answer', lifecycle: 'completed' });
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'succeeded' }), definition, invocations: [invocation],
      finalOutputInvocationId: invocation.id, result: 'All checks passed.', resultLabel: 'All checks passed.',
      onRunAgain: vi.fn(),
    });
    expect(screen.findByTestId('workflow-run-report')).not.toBeNull();
    expect(screen.findByTestId('workflow-run-open-result')).toBeNull();
    expect(screen.findByTestId('workflow-run-run-again')).not.toBeNull();
  });

  it.each([undefined, { runId: '22222222-2222-4222-8222-222222222222', recordId: 'learn-result' }])('opens the document a Run saved instead of the step that saved it (source Run: %s)', async finalOutputSource => {
    const definition = createWorkflowDefinitionFixture({
      blocks: [{ kind: 'action', id: 'learn', name: 'Write takeaways', actionId: 'artifact.create', input: {} }],
      finalOutput: { kind: 'result', producer: { blockId: 'learn', scope: { kind: 'current' } }, path: [] },
    });
    const invocation = createWorkflowInvocationIndexFixture({ id: 'learn-result', lifecycle: 'completed' });
    const result = { artifactId: 'artifact-7', posts: 3 };
    const onSelectInvocation = vi.fn();
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'succeeded' }), definition, invocations: [invocation],
      finalOutputInvocationId: invocation.id, result, resultLabel: JSON.stringify(result), onSelectInvocation,
      ...(finalOutputSource === undefined ? {} : { finalOutputSource }),
    });
    expect(screen.getTextContent()).not.toContain('artifact-7');
    await screen.pressByTestIdAsync('workflow-run-open-result');
    expect(onSelectInvocation).not.toHaveBeenCalled();
    expect(routerPush).toHaveBeenCalledWith(expect.stringContaining('artifact-7'));
  });

  it('counts completed occurrences of repeated steps in the Run outcome', async () => {
    const wait = (id: string) => ({
      kind: 'wait' as const, id, document: { text: id, references: [], attachments: [] },
    });
    const definition = createWorkflowDefinitionFixture({ blocks: [
      { kind: 'loop', id: 'rounds', repetition: { kind: 'count', count: { kind: 'literal', value: 3 } },
        body: [wait('review'), wait('record'), wait('summary')] },
      wait('optional'),
    ] });
    const indexRow = (id: string, parentRecordId: string | null, ordinal: number, sequence: number,
      lifecycle: 'completed' | 'skipped' = 'completed') => createWorkflowInvocationIndexFixture({
      id, parentRecordId, memberOrdinal: String(ordinal), sequence: String(sequence), lifecycle,
    });
    const invocations = [
      indexRow('root', null, 0, 0),
      indexRow('loop', 'root', 0, 1),
      ...Array.from({ length: 3 }, (_, round) => {
        const frame = `frame-${round}`;
        const sequence = 2 + round * 4;
        return [indexRow(frame, 'loop', round, sequence),
          ...['review', 'record', 'summary'].map((step, index) =>
            indexRow(`${step}-${round}`, frame, index, sequence + index + 1))];
      }).flat(),
      indexRow('optional', 'root', 1, 14, 'skipped'),
    ];
    const screen = await renderContent({ definition, invocations,
      run: createWorkflowRunSummaryFixture({ state: 'succeeded', stepProgress: { completed: 3, skipped: 1, total: 4 } }) });
    const completed = 'workflows.run.completedRestNotNeeded:{"completed":9}';
    expect(screen.getTextContent()).toContain(JSON.stringify(completed).slice(1, -1));
  });

  it('carries proven skipped step counts into the completed Run outcome', async () => {
    const definition = createWorkflowDefinitionFixture({ blocks: Array.from({ length: 4 }, (_, index) => ({
      kind: 'wait', id: `wait-${index}`, document: { text: `Review ${index + 1}`, references: [], attachments: [] },
    })) });
    const invocations = [
      createWorkflowInvocationIndexFixture({ id: 'root', lifecycle: 'completed' }),
      ...Array.from({ length: 4 }, (_, index) => createWorkflowInvocationIndexFixture({
        id: `wait-${index}`, parentRecordId: 'root', memberOrdinal: String(index), sequence: String(index + 1),
        lifecycle: index < 2 ? 'completed' : 'skipped',
      })),
    ];
    const screen = await renderContent({ definition, invocations,
      run: createWorkflowRunSummaryFixture({ state: 'succeeded', stepProgress: { completed: 2, skipped: 2, total: 4 } }) });
    // Skipped steps are the paths the Run did not need: the outcome counts what finished, never "44 skipped".
    const completed = 'workflows.run.completedRestNotNeeded:{"completed":2}';
    // The sentence is a parameter of the outcome-line translation, so the boundary serializes it again.
    expect(screen.getTextContent()).toContain(JSON.stringify(completed).slice(1, -1));
    expect(screen.getTextContent()).not.toContain('workflows.run.completedWithSkipped');
    expect(screen.getTextContent()).not.toContain('workflows.list.stepsProgress');
  });

  it('opens the authoritative final producer even when that row is beyond the loaded history page', async () => {
    const onSelectInvocation = vi.fn();
    const definition = createWorkflowDefinitionFixture({
      blocks: [
        {
          kind: 'step',
          id: 'analyze',
          document: {
            text: 'Analyze changes',
            references: [],
            attachments: [],
          },
          input: [],
          result: { kind: 'text' },
        },
        {
          kind: 'step',
          id: 'publish',
          document: {
            text: 'Publish the result',
            references: [],
            attachments: [],
          },
          input: [],
          result: { kind: 'text' },
        },
      ],
      finalOutput: {
        kind: 'result',
        producer: { blockId: 'publish', scope: { kind: 'current' } },
        path: [],
      },
    });
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'succeeded' }),
      definition,
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-analyze',
          sequence: '1',
          parentRecordId: 'inv-root',
          memberOrdinal: '0',
          lifecycle: 'completed',
        }),
      ],
      invocationHistoryComplete: false,
      finalOutputInvocationId: 'inv-publish-off-page',
      firstFailedInvocationId: null,
      firstFailedInvocationResolution: 'resolved',
      resultLabel: 'Published result',
      onSelectInvocation,
    });

    expect(screen.getTextContent()).toContain('Published result');
    expect(screen.findAllByTestId('workflow-run-result-absent')).toHaveLength(
      0,
    );
    await screen.pressByTestIdAsync('workflow-run-open-result');
    expect(onSelectInvocation).toHaveBeenCalledWith('inv-publish-off-page');
  });

  it('never reconstructs the final producer from invocation history', async () => {
    const definition = createWorkflowDefinitionFixture({
      blocks: [
        {
          kind: 'step',
          id: 'publish',
          document: {
            text: 'Publish the result',
            references: [],
            attachments: [],
          },
          input: [],
          result: { kind: 'text' },
        },
      ],
      finalOutput: {
        kind: 'result',
        producer: { blockId: 'publish', scope: { kind: 'current' } },
        path: [],
      },
    });
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'succeeded' }),
      definition,
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-root',
          sequence: '0',
          parentRecordId: null,
          memberOrdinal: '0',
          lifecycle: 'completed',
        }),
        createWorkflowInvocationIndexFixture({
          id: 'old-publish-attempt',
          sequence: '1',
          parentRecordId: 'inv-root',
          memberOrdinal: '0',
          lifecycle: 'completed',
        }),
      ],
      invocationHistoryComplete: false,
      resultLabel: 'Published result',
    });

    expect(screen.getTextContent()).toContain('Published result');
    expect(screen.findAllByTestId('workflow-run-open-result')).toHaveLength(0);
    expect(screen.findAllByTestId('workflow-run-result-absent')).toHaveLength(
      0,
    );

    // A complete page is not a licence to guess either: the row that
    // produced the selected result is a fact the Action owner reports, and
    // a matching block can have several attempts with different outcomes.
    const complete = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'succeeded' }),
      definition,
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-root',
          sequence: '0',
          parentRecordId: null,
          memberOrdinal: '0',
          lifecycle: 'completed',
        }),
        createWorkflowInvocationIndexFixture({
          id: 'old-publish-attempt',
          sequence: '1',
          parentRecordId: 'inv-root',
          memberOrdinal: '0',
          lifecycle: 'completed',
        }),
      ],
      invocationHistoryComplete: true,
      resultLabel: 'Published result',
    });

    expect(complete.getTextContent()).toContain('Published result');
    expect(complete.findAllByTestId('workflow-run-open-result')).toHaveLength(
      0,
    );
    expect(complete.findAllByTestId('workflow-run-result-absent')).toHaveLength(
      0,
    );
  });

  it('answers the absence of a selected final result with Inspect steps, not editor copy in the outcome', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'succeeded' }),
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          lifecycle: 'completed',
        }),
      ],
      resultLabel: null,
    });

    // The outcome sentence has one owner; the editor's setting copy never trails it (DESIGN-14 D2).
    expect(screen.getTextContent()).not.toContain('workflows.finalOutput.none');
    expect(
      screen.findAllByTestId('workflow-run-inspect-steps').length,
    ).toBeGreaterThan(0);
    expect(screen.findAllByTestId('workflow-run-open-result')).toHaveLength(0);
    // One final-output row, never two.
    expect(screen.findAllByTestId('workflow-run-result')).toHaveLength(0);
  });

  it.each([
    { state: 'succeeded' as const },
    { state: 'skipped' as const, skippedReason: 'no_work' as const, hasFailedSteps: true as const },
  ])('leads a $state Run whose outcomes include failures with See failures on the exact failed row', async outcome => {
    const onSelectInvocation = vi.fn();
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', ...outcome }),
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          sequence: '1',
          lifecycle: 'completed',
        }),
        createWorkflowInvocationIndexFixture({
          id: 'inv-2',
          sequence: '2',
          memberOrdinal: '1',
          lifecycle: 'failed',
        }),
      ],
      resultLabel: 'partial',
      firstFailedInvocationId: 'inv-2',
      onSelectInvocation,
    });

    expect(screen.getTextContent()).toContain(
      'workflows.runState.completed_with_failures',
    );
    expect(screen.findAllByTestId('workflow-run-open-result')).toHaveLength(0);
    await screen.pressByTestIdAsync('workflow-run-see-failures');
    expect(onSelectInvocation).toHaveBeenCalledWith('inv-2');
  });

  it.each([
    { state: 'running' as const, availability: { cancel: true, pause: true }, then: 'workflow-run-pause' },
    { state: 'paused' as const, availability: { cancel: true, pause: false, resumeBoundary: true }, then: 'workflow-run-resume' },
  ])('leads a $state phone page\'s controls with Stop, so Pause and Resume never move it (REPLAY-1107-COORD)', async ({ state, availability, then }) => {
    viewport.window = { width: 390, height: 844 };
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state, availability }),
      onPause: vi.fn(), onResume: vi.fn(), onCancel: vi.fn(), selectedInvocationId: null,
    });
    const controls = screen.findByTestId('workflow-run-page-controls')
      ?.findAll((node) => node.props.testID === 'workflow-run-cancel' || node.props.testID === then)
      .map((node) => node.props.testID as string) ?? [];
    expect([...new Set(controls)]).toEqual(['workflow-run-cancel', then]);
  });

  it('leads phone recovery for a resumable interrupted Run with its primary Continue control', async () => {
    viewport.window = { width: 390, height: 844 };
    const onResume = vi.fn();
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        state: 'interrupted', availability: { cancel: true, pause: false, resumeBoundary: true },
      }),
      onResume, onCancel: vi.fn(), selectedInvocationId: null,
    });
    const controls = screen.findByTestId('workflow-run-page-controls')
      ?.findAll(node => node.props.testID === 'workflow-run-resume' || node.props.testID === 'workflow-run-cancel')
      .map(node => node.props.testID as string) ?? [];
    expect([...new Set(controls)]).toEqual(['workflow-run-resume', 'workflow-run-cancel']);
    await screen.pressByTestIdAsync('workflow-run-resume');
    expect(onResume).toHaveBeenCalledOnce();
  });

  it('keeps a failed Run\'s own actions in the phone page and links its origin from the meta line', async () => {
    const failedRun = createWorkflowRunSummaryFixture({ id: 'run-1', state: 'failed',
      origin: { kind: 'direct', originSessionId: 'session-origin' } });
    const failed = createWorkflowInvocationIndexFixture({ id: 'inv-2', sequence: '1', lifecycle: 'failed' });
    const onOpenSession = vi.fn();
    const props = { run: failedRun, invocations: [failed], firstFailedInvocationId: 'inv-2',
      onRunAgain: vi.fn(), onAnotherRound: vi.fn(), sourceAction: { kind: 'open' as const, onPress: vi.fn() },
      onOpenSession } satisfies Partial<ContentProps>;

    // Wide: the state's actions sit in the header; nothing repeats them in the page.
    const wide = await renderContent(props);
    expect(wide.findByTestId('workflow-run-page-controls')).toBeNull();
    const seeFailures = (screen: typeof wide) => screen.findAllByType(ToolbarButton)
      .filter((button) => button.props.testID === 'workflow-run-see-failures');
    expect(seeFailures(wide)).toHaveLength(1);
    await wide.unmount();

    // Phone: the page keeps its one primary (Run again) under the outcome with See failures beside it; Another
    // round and Open workflow move into ⋯ rather than stacking more bordered buttons over two rows (lab P1).
    viewport.window = { width: 390, height: 844 };
    const phone = await renderContent(props);
    const pageControls = phone.findByTestId('workflow-run-page-controls');
    expect(pageControls?.findAll((node) => node.props.testID === 'workflow-run-see-failures').length).toBeGreaterThan(0);
    expect(seeFailures(phone)).toHaveLength(1);
    expect(phone.findAllByType(ToolbarButton).map((button) => button.props.testID))
      .toEqual(['workflow-run-run-again', 'workflow-run-see-failures']);
    const menuIds = phone.findAllByType(ItemRowActions).flatMap((menu) => menu.props.actions.map((action: { id: string }) => action.id));
    expect(menuIds).toEqual(expect.arrayContaining(['workflow-run-another-round', 'workflow-run-open-workflow']));
    expect(menuIds).not.toContain('workflow-run-run-again');

    // "From a session" is the way back; there is no second "Open the session it came from" line.
    expect(phone.getTextContent()).not.toContain('workflows.run.openSourceSession');
    const originLink = phone.findByTestId('workflow-run-origin')
      ?.findAll((node) => node.props.accessibilityRole === 'link' && typeof node.props.onPress === 'function')[0];
    expect(originLink?.props.accessibilityLabel).toBe('workflows.run.openSourceSession');
    await act(async () => { originLink?.props.onPress(); });
    expect(onOpenSession).toHaveBeenCalledWith('session-origin');
  });

  it('opens the authoritative first failure even when that row is beyond the loaded history page', async () => {
    const onSelectInvocation = vi.fn();
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'succeeded' }),
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          sequence: '1',
          lifecycle: 'completed',
        }),
      ],
      invocationHistoryComplete: false,
      firstFailedInvocationId: 'inv-failed-off-page',
      resultLabel: 'partial',
      onSelectInvocation,
    });

    await screen.pressByTestIdAsync('workflow-run-see-failures');
    expect(onSelectInvocation).toHaveBeenCalledWith('inv-failed-off-page');
  });

  it.each(['loading', 'error'] as const)(
    'keeps the bounded result visible without a false terminal action while failure discovery is %s',
    async (firstFailedInvocationResolution) => {
      const screen = await renderContent({
        run: createWorkflowRunSummaryFixture({
          id: 'run-1',
          state: 'succeeded',
        }),
        invocations: [
          createWorkflowInvocationIndexFixture({
            id: 'inv-1',
            sequence: '1',
            lifecycle: 'completed',
          }),
        ],
        invocationHistoryComplete: false,
        definition: createWorkflowDefinitionFixture({
          blocks: [
            {
              kind: 'step',
              id: 'publish',
              document: { text: 'Publish', references: [], attachments: [] },
              input: [],
              result: { kind: 'text' },
            },
          ],
          finalOutput: {
            kind: 'result',
            producer: { blockId: 'publish', scope: { kind: 'current' } },
            path: [],
          },
        }),
        resultLabel: 'Authoritative result preview',
        finalOutputInvocationId: 'inv-final-off-page',
        firstFailedInvocationResolution,
      });

      expect(screen.getTextContent()).toContain('Authoritative result preview');
      expect(screen.findAllByTestId('workflow-run-open-result')).toHaveLength(
        0,
      );
      expect(screen.findAllByTestId('workflow-run-see-failures')).toHaveLength(
        0,
      );
      expect(screen.findAllByTestId('workflow-run-result-absent')).toHaveLength(
        0,
      );
    },
  );

  it.each(['failed', 'interrupted'] as const)(
    'settles a %s Run outcome once: a reserved cause line and no undecided actions until the first failure resolves, no primary swap after',
    async (state) => {
      const invocation = createWorkflowInvocationIndexFixture({ id: 'inv-1', lifecycle: 'failed' });
      const progress = {
        kind: 'happier.workflow-progress.v1' as const,
        invocationPath: { blockId: 'analyze', scope: [] },
        blockKind: 'step' as const,
        attempt: '0',
        logicalInvocationRecordId: invocation.id,
        reason: { code: 'storage_unavailable', message: 'The Run store could not be written.' },
      };
      const base: ContentProps = {
        active: false,
        run: createWorkflowRunSummaryFixture({ id: 'run-1', state, availability: { cancel: false, pause: false } }),
        definition: createWorkflowDefinitionFixture(),
        invocations: [invocation],
        invocationsLoaded: true,
        invocationHistoryComplete: true,
        invocationProgressById: new Map([[invocation.id, progress]]),
        firstFailedInvocationId: null,
        firstFailedInvocationResolution: 'loading',
        selectedInvocationId: null,
        onSelectInvocation: vi.fn(),
        view: 'activity',
        onChangeView: vi.fn(),
        onRunAgain: vi.fn(),
      };
      const screen = await renderContent(base);
      const primaries = () => screen.findAllByType(ToolbarButton)
        .filter((button) => button.props.tone === 'primary').map((button) => button.props.testID);
      // Unsettled: the outcome sentence is stable, the cause has its place, and a terminal Run offers nothing
      // that could swap later (an interrupted Run's primary never depends on the failure).
      expect(screen.findByTestId('workflow-run-outcome')).not.toBeNull();
      expect(primaries()).toEqual(state === 'failed' ? [] : ['workflow-run-run-again']);
      if (state === 'failed') expect(screen.findAllByType(ToolbarButton)).toHaveLength(0);
      expect(screen.findByTestId('workflow-run-failure-reason-pending')).not.toBeNull();
      expect(screen.findByTestId('workflow-run-failure-reason')).toBeNull();
      expect(base.onRunAgain).not.toHaveBeenCalled();

      await screen.update(React.createElement(WorkflowRunContent, {
        ...base, firstFailedInvocationId: invocation.id, firstFailedInvocationResolution: 'resolved',
      }));
      // Settled: the cause fills the reserved place, and the primary is decided once.
      expect(screen.findByTestId('workflow-run-failure-reason-pending')).toBeNull();
      const cause = screen.findByTestId('workflow-run-failure-reason')?.props.children;
      expect(cause).toContain('workflows.readState.storageTitle');
      expect(cause).not.toContain('storage_unavailable');
      expect(cause).not.toContain(progress.reason.message);
      // A failed Run leads with Run again, next to its failure (See failures stays beside it).
      expect(primaries()).toEqual(['workflow-run-run-again']);
      await screen.pressByTestIdAsync('workflow-run-run-again');
      expect(base.onRunAgain).toHaveBeenCalledOnce();
    },
  );

  it.each([
    { code: 'sourceUnavailable', message: 'Connect the repository in PRs & Issues, then try the pull request again.',
      remedy: 'Connect the repository in PRs & Issues, then try the pull request again.', action: 'resolve-resource-v1' },
    { code: 'connected_service_credential_reconnect_required',
      message: 'Reconnect the source account in PRs & Issues, then try the pull request again.',
      remedy: 'Reconnect the source account in PRs & Issues, then try the pull request again.', action: 'reobserve-v1' },
    { code: 'observedHeadMoved', message: 'The observed head changed.',
      remedy: 'The pull request changed since you approved it. Start the Workflow again to review the new head.',
      action: 'prepare-pull-request-review-v1' },
  ])('shows the $code remedy on the interrupted pull request Run', async ({ code, message, remedy, action }) => {
    const invocation = createWorkflowInvocationIndexFixture({ id: 'inv-1', lifecycle: 'failed' });
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
      invocations: [invocation],
      invocationsLoaded: true,
      invocationHistoryComplete: true,
      firstFailedInvocationId: invocation.id,
      firstFailedInvocationResolution: 'resolved',
      invocationProgressById: new Map([[invocation.id, {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'analyze', scope: [] },
        blockKind: 'action',
        attempt: '0',
        logicalInvocationRecordId: invocation.id,
        reason: { code, message },
        execution: { kind: 'action', actionId: `happier.triage/actions/entries/${action}`,
          actionRequestId: 'prepare-request', localInputId: 'workflow:prepare:action', input: {} },
      }]]),
    });
    const cause = screen.findByTestId('workflow-run-failure-reason')?.props.children;
    expect(cause).toContain(remedy);
    expect(cause).not.toContain(code);
  });

  it('decides a failed Run whose first-failure lookup failed once, as Run workflow again', async () => {
    const onRunAgain = vi.fn();
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'failed', availability: { cancel: false, pause: false } }),
      firstFailedInvocationResolution: 'error',
      onRunAgain,
    });
    expect(screen.findAllByType(ToolbarButton).filter((button) => button.props.tone === 'primary')
      .map((button) => button.props.testID)).toEqual(['workflow-run-run-again']);
    expect(screen.findByTestId('workflow-run-failure-reason-pending')).toBeNull();
  });

  it('offers See failures for a terminally failed Run and preserves its completed work', async () => {
    const onSelectInvocation = vi.fn();
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'failed' }),
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          sequence: '1',
          lifecycle: 'completed',
        }),
        createWorkflowInvocationIndexFixture({
          id: 'inv-2',
          sequence: '2',
          memberOrdinal: '1',
          lifecycle: 'failed',
        }),
      ],
      firstFailedInvocationId: 'inv-2',
      onSelectInvocation,
    });

    await screen.pressByTestIdAsync('workflow-run-see-failures');
    expect(onSelectInvocation).toHaveBeenCalledWith('inv-2');
  });

  it('does not offer a terminal result action while the Run is still running', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'running' }),
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          lifecycle: 'running',
        }),
      ],
      resultLabel: 'partial output',
    });

    expect(screen.findAllByTestId('workflow-run-open-result')).toHaveLength(0);
    expect(screen.findAllByTestId('workflow-run-see-failures')).toHaveLength(0);
    expect(screen.findAllByTestId('workflow-run-result-absent')).toHaveLength(
      0,
    );
  });

  it('names each technical detail instead of reusing the section heading as a field label', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'running' }),
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          lifecycle: 'running',
        }),
      ],
      selectedInvocationId: 'inv-1',
    });

    await openTechnicalDetails(screen);
    const text = screen.getTextContent();
    expect(text).toContain('workflows.run.technical.runId');
    expect(text).toContain('workflows.run.technical.invocationId');
    expect(text).toContain('workflows.run.technical.machine');
    expect(text).toContain('workflows.run.technical.revision');
    // The heading is not a field label, and Where is the editor's Machine control.
    expect(text).not.toContain('workflows.editor.whereTitle');
  });

  it('gives each Flow node its own lifecycle treatment rather than one uniform row', async () => {
    const definition = createWorkflowDefinitionFixture({
      blocks: [
        {
          kind: 'step',
          id: 'analyze',
          document: {
            text: 'Analyze changes',
            references: [],
            attachments: [],
          },
          input: [],
          result: { kind: 'text' },
        },
        {
          kind: 'step',
          id: 'implement',
          document: {
            text: 'Implement the plan',
            references: [],
            attachments: [],
          },
          input: [],
          result: { kind: 'text' },
        },
      ],
    });
    const screen = await renderContent({
      view: 'flow',
      definition,
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-root',
          sequence: '0',
          parentRecordId: null,
          memberOrdinal: '0',
          lifecycle: 'running',
        }),
        createWorkflowInvocationIndexFixture({
          id: 'inv-analyze',
          sequence: '1',
          parentRecordId: 'inv-root',
          memberOrdinal: '0',
          lifecycle: 'completed',
        }),
        createWorkflowInvocationIndexFixture({
          id: 'inv-implement',
          sequence: '2',
          parentRecordId: 'inv-root',
          memberOrdinal: '1',
          lifecycle: 'waiting_for_approval',
        }),
      ],
    });

    // Finished work is quiet on the map: its marker carries the state as its spoken name.
    expect(
      screen.findByTestId('workflow-run-flow-node-analyze-state')?.props
        .accessibilityLabel,
    ).toBe('workflows.invocationState.completed');
    // A hold is said once, in Needs you: here its mark carries it as the spoken name.
    expect(
      screen.findByTestId('workflow-run-flow-node-implement-state')?.props
        .accessibilityLabel,
    ).toBeTruthy();
    expect(
      screen.findByTestId(
        'workflow-run-flow-node-implement-state:variant:attention',
      ),
    ).toBeNull();
    // Colour is never the only carrier of the state.
    expect(
      screen.findByTestId('workflow-run-flow-node-analyze-state-marker'),
    ).toBeTruthy();
    expect(
      screen.findByTestId('workflow-run-flow-node-implement-state-marker'),
    ).toBeTruthy();
  });

  /**
   * UX §6.1 lists prepared continuation and inspected-replacement retry as two
   * different reviewed decisions. Sharing one text buffer and one disclosure
   * between them means opening either reveals the other's half-written text
   * and submits it.
   */
  it('keeps the prepared continuation and the replacement retry in separate buffers', async () => {
    const onContinuePrepared = vi.fn();
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
      selectedInvocationId: 'inv-1',
      selectedInvocationRecoveryAvailability: {
        reattach: { kind: 'unavailable', reason: 'invocation_not_recoverable' },
        retry: { kind: 'available', causalInvocationIds: ['inv-1'] },
        continueSameConversation: { kind: 'available' },
        continueFreshAgent: {
          kind: 'unavailable',
          reason: 'recovery_not_prepared',
        },
        restoreWorkspace: {
          kind: 'unavailable',
          reason: 'recovery_not_prepared',
        },
      },
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          lifecycle: 'failed',
        }),
      ],
      selectedInvocationProgress: {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'analyze', scope: [] },
        blockKind: 'step',
        attempt: '0',
        logicalInvocationRecordId: 'inv-1',
        recovery: {
          conversation: 'same_conversation',
          input: {
            kind: 'replacement',
            value: {
              document: {
                text: 'Finish the original objective',
                references: [],
                attachments: [],
              },
              input: ['recorded context'],
            },
          },
        },
      },
      onContinuePrepared,
      onRetryWithReplacement: vi.fn(),
    });

    // The prepared continuation opens closed (the owner already prepared it).
    expect(screen.findByTestId('workflow-run-continuation-input')).toBeNull();
    expect(screen.findByTestId('workflow-run-replacement-input')).toBeNull();

    // Ordinary Resume accepts the complete producer-prepared objective and
    // context immediately; opening the editor is optional.
    await screen.pressByTestIdAsync('workflow-run-continue-prepared');
    expect(onContinuePrepared).toHaveBeenCalledWith({
      conversation: 'same_conversation',
      document: {
        text: 'Finish the original objective',
        references: [],
        attachments: [],
      },
      input: ['recorded context'],
    });

    await screen.pressByTestIdAsync('workflow-run-edit-continuation');
    expect(
      screen.findByTestId('workflow-run-continuation-input'),
    ).not.toBeNull();
    // Opening the continuation must not open the replacement field too.
    expect(screen.findByTestId('workflow-run-replacement-input')).toBeNull();

    await screen.pressByTestIdAsync('workflow-run-use-replacement-input');
    const replacement = screen.findByTestId('workflow-run-replacement-input');
    expect(replacement).not.toBeNull();
    // Two decisions, two buffers: the replacement starts empty rather than
    // inheriting the prepared objective.
    expect(replacement?.props.value).toBe('');
    expect(
      screen.findByTestId('workflow-run-continuation-input')?.props.value,
    ).toBe('Finish the original objective');
  });

  it('lets a replacement retry choose the fresh-agent conversation when the owner allows it', async () => {
    const onRetryWithReplacement = vi.fn();
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
      selectedInvocationId: 'inv-1',
      selectedInvocationRecoveryAvailability: {
        reattach: { kind: 'unavailable', reason: 'invocation_not_recoverable' },
        retry: { kind: 'available', causalInvocationIds: ['inv-1'] },
        continueSameConversation: { kind: 'available' },
        continueFreshAgent: { kind: 'available' },
        restoreWorkspace: {
          kind: 'unavailable',
          reason: 'recovery_not_prepared',
        },
      },
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          lifecycle: 'failed',
        }),
      ],
      onRetryWithReplacement,
    });

    await screen.pressByTestIdAsync('workflow-run-use-replacement-input');
    expect(screen.findByTestId('workflow-run-replacement-input')).toBeTruthy();
    await act(async () => {
      screen.changeTextByTestId('workflow-run-replacement-input', 'Try the safer path');
    });
    expect(
      screen.findByTestId('workflow-run-replacement-input')?.props.value,
    ).toBe('Try the safer path');
    // Same conversation is the default, and fresh agent is genuinely
    // reachable rather than being decided by which capability came first.
    expect(
      screen.tree.findHostByTestId(
        'workflow-run-replacement-conversation-same_conversation',
      )?.props.accessibilityState?.checked,
    ).toBe(true);
    await screen.pressByTestIdAsync(
      'workflow-run-replacement-conversation-fresh_agent',
    );
    await screen.pressByTestIdAsync('workflow-run-submit-replacement');

    expect(onRetryWithReplacement).toHaveBeenCalledWith({
      conversation: 'fresh_agent',
      document: { text: 'Try the safer path', references: [], attachments: [] },
      input: [],
    });
  });

  /**
   * The index counts attempts from zero; people count from one. One formatter
   * owns that translation, so the Activity row, the Flow occurrence list, the
   * selected detail and their accessible names cannot disagree about which
   * attempt a person is looking at.
   */
  it('names the second physical attempt "Attempt 2" on every surface', async () => {
    const invocations = [
      createWorkflowInvocationIndexFixture({
        id: 'analyze-first',
        sequence: '1',
        lifecycle: 'superseded',
      }),
      createWorkflowInvocationIndexFixture({
        id: 'analyze-retry',
        sequence: '2',
        attempt: '1',
        lifecycle: 'running',
      }),
    ];
    const progress = (id: string, attempt: string) => ({
      kind: 'happier.workflow-progress.v1' as const,
      invocationPath: { blockId: 'analyze', scope: [] },
      blockKind: 'step' as const,
      attempt,
      logicalInvocationRecordId: 'analyze-first',
      ...(attempt === '0' ? {} : { previousAttemptRecordId: 'analyze-first' }),
    });
    const invocationProgressById = new Map([
      ['analyze-first', progress('analyze-first', '0')],
      ['analyze-retry', progress('analyze-retry', '1')],
    ]);
    const attemptTwo = 'workflows.run.attempt:{"attempt":"2"}';
    // Inside another translated label the mock serializes it once more.
    const attemptTwoNested = JSON.stringify(attemptTwo).slice(1, -1);
    const attemptOneNested = JSON.stringify(
      'workflows.run.attempt:{"attempt":"1"}',
    ).slice(1, -1);

    const activity = await renderContent({
      invocations,
      invocationProgressById,
      selectedInvocationId: 'analyze-retry',
      selectedInvocationProgress: invocationProgressById.get('analyze-retry'),
    });
    const retryRow = activity.findByTestId(
      'workflow-run-invocations-row-analyze-retry',
    );
    expect(
      activity.findByTestId('workflow-run-invocations-attempt-analyze-retry')
        ?.props.children,
    ).toBe(attemptTwo);
    expect(retryRow?.props.accessibilityLabel).toContain(attemptTwoNested);
    // The first attempt is not a retry and is not decorated as one.
    expect(
      activity.findByTestId('workflow-run-invocations-attempt-analyze-first'),
    ).toBeNull();
    expect(
      activity.findByTestId('workflow-run-invocation-attempt')?.props.children,
    ).toBe(attemptTwo);
    await activity.unmount();

    const flow = await renderContent({
      view: 'flow',
      invocations,
      invocationProgressById,
      selectedInvocationId: 'analyze-retry',
      selectedInvocationProgress: invocationProgressById.get('analyze-retry'),
    });
    const occurrence = flow.findByTestId(
      'workflow-run-flow-node-analyze-occurrence-analyze-retry',
    );
    expect(occurrence?.props.accessibilityLabel).toContain(attemptTwoNested);
    expect(occurrence?.props.accessibilityLabel).not.toContain(
      attemptOneNested,
    );
    expect(
      flow.findByTestId(
        'workflow-run-flow-node-analyze-occurrence-analyze-first',
      )?.props.accessibilityLabel,
    ).toContain(attemptOneNested);
  });

  describe('a step resumed with a next attempt', () => {
    const lifecyclesIn = (screen: Awaited<ReturnType<typeof renderContent>>, testID: string) =>
      screen.findByTestId(testID)?.findAllByType(WorkflowLifecycleStatus).map((status) => status.props.lifecycle);
    // A Resume may replace the whole chain above the step: the next attempt stands under a new parent row.
    const resumed = [
      createWorkflowInvocationIndexFixture({ id: 'first-root', lifecycle: 'superseded' }),
      createWorkflowInvocationIndexFixture({ id: 'first', parentRecordId: 'first-root', sequence: '1', lifecycle: 'superseded' }),
      createWorkflowInvocationIndexFixture({ id: 'next-root', sequence: '2', attempt: '1', lifecycle: 'running' }),
      createWorkflowInvocationIndexFixture({ id: 'next', parentRecordId: 'next-root', sequence: '3', attempt: '1', lifecycle: 'running' }),
    ];

    it.each([null, 'first', 'next'])('stands for the newest attempt in Steps and keeps the earlier one in the list (selected %s)', async (selectedInvocationId) => {
      const onSelectInvocation = vi.fn();
      const screen = await renderContent({ view: 'steps', invocations: resumed, selectedInvocationId, onSelectInvocation });
      expect(lifecyclesIn(screen, 'workflow-run-steps-step-analyze-label-heading-actions')).toEqual(['running']);
      await screen.pressByTestIdAsync('workflow-run-steps-analyze-select-occurrence');
      await flushHookEffects({ frames: 1 });
      await layoutPopoverContent(screen);
      await screen.pressByTestIdAsync('workflow-run-steps-analyze-occurrence-first');
      await flushHookEffects({ frames: 1 });
      expect(onSelectInvocation).toHaveBeenLastCalledWith('first');
    });

    it.each([null, 'first', 'next'])('stands for the newest attempt on the map and keeps the earlier one in the list (selected %s)', async (selectedInvocationId) => {
      const screen = await renderContent({ view: 'flow', invocations: resumed, selectedInvocationId });
      const card = String(screen.findByTestId('workflow-run-flow-node-analyze')?.props.accessibilityLabel);
      expect(card).toContain('workflows.invocationState.running');
      expect(card).not.toContain('workflows.invocationState.superseded');
      expect(String(screen.findByTestId('workflow-run-flow-node-analyze-occurrence-first')?.props.accessibilityLabel))
        .toContain('workflows.invocationState.superseded');
    });

    it('keeps what an earlier attempt of a Workflow call finished beside what its next attempt runs', async () => {
      const workflowRef = 'builtin:child-review';
      const analyze = createWorkflowDefinitionFixture().blocks[0]!;
      const row = (id: string, parentRecordId: string, attempt: string, lifecycle: 'completed' | 'superseded' | 'running', memberOrdinal = '0') =>
        createWorkflowInvocationIndexFixture({ id, parentRecordId, attempt, lifecycle, memberOrdinal });
      const invocations = [
        createWorkflowInvocationIndexFixture({ id: 'root' }),
        row('call-first', 'root', '0', 'superseded'), row('read', 'call-first', '0', 'completed'),
        row('write-first', 'call-first', '0', 'superseded', '1'),
        row('call-next', 'root', '1', 'running'), row('write-next', 'call-next', '1', 'running', '1'),
      ];
      const entry = (invocationId: string, blockId: string, nested: boolean) => [invocationId, {
        invocationId, blockId, nodeId: nested ? resolveWorkflowFlowScopedNodeId(blockId, ['call']) : blockId,
        occurrence: nested ? [{ kind: 'workflow' as const, blockId: 'call' }] : [], isFrame: false, coverageKind: 'executable' as const,
      }] as const;
      const screen = await renderContent({
        view: 'steps', invocations, selectedInvocationId: 'write-next',
        definition: createWorkflowDefinitionFixture({ blocks: [{ kind: 'workflow', id: 'call', workflowRef, input: {} }] }),
        frozenChildren: { [workflowRef]: createWorkflowDefinitionFixture({ blocks: [{ ...analyze, id: 'read' }, { ...analyze, id: 'write' }] }) },
        invocationStructure: new Map([entry('call-first', 'call', false), entry('call-next', 'call', false),
          entry('read', 'read', true), entry('write-first', 'write', true), entry('write-next', 'write', true)]),
      });
      expect(lifecyclesIn(screen, 'workflow-run-steps-call-step-read-label-heading-actions')).toEqual(['completed']);
      expect(lifecyclesIn(screen, 'workflow-run-steps-call-step-write-label-heading-actions')).toEqual(['running']);
    });

    it('says the state of a repeat that was resumed, with its attempts to choose from', async () => {
      const analyze = createWorkflowDefinitionFixture().blocks[0]!;
      const invocations = [
        createWorkflowInvocationIndexFixture({ id: 'loop-first', parentRecordId: 'root', lifecycle: 'superseded' }),
        createWorkflowInvocationIndexFixture({ id: 'loop-next', parentRecordId: 'root', attempt: '1', lifecycle: 'running' }),
      ];
      const screen = await renderContent({
        view: 'steps', invocations,
        definition: createWorkflowDefinitionFixture({ blocks: [{
          kind: 'loop', id: 'rounds', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [analyze] }] }),
        invocationStructure: new Map(invocations.map(({ id }) => [id, { invocationId: id, blockId: 'rounds', nodeId: 'rounds',
          occurrence: [], isFrame: false, coverageKind: 'structural' as const }])),
      });
      expect(screen.findAllByType(WorkflowLifecycleStatus).map((status) => status.props.lifecycle)).toContain('running');
      expect(screen.findByTestId('workflow-run-steps-rounds-select-occurrence')).not.toBeNull();
    });
  });

  it('carries the Activity row lifecycle with a marker, not colour alone', async () => {
    const screen = await renderContent({
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          parentRecordId: 'run-root',
          lifecycle: 'outcome_uncertain',
        }),
      ],
    });

    expect(screen.findByTestId('workflow-run-invocations-word-inv-1')).toBeTruthy();
    expect(
      screen.findByTestId('workflow-run-invocations-state-inv-1-marker'),
    ).toBeTruthy();
  });

  it('keeps finished Activity rows quiet: the state is the glyph, and only unfinished work gets a word (owner 09.17.14)', async () => {
    const screen = await renderContent({
      invocations: [
        createWorkflowInvocationIndexFixture({ id: 'done', parentRecordId: 'run-root', lifecycle: 'completed' }),
        createWorkflowInvocationIndexFixture({ id: 'held', parentRecordId: 'run-root', lifecycle: 'waiting_for_review', sequence: '2' }),
      ],
    });
    expect(screen.findByTestId('workflow-run-invocations-state-done-marker')).toBeTruthy();
    expect(screen.findByTestId('workflow-run-invocations-word-done')).toBeNull();
    expect(screen.findByTestId('workflow-run-invocations-state-held-marker')).toBeTruthy();
    // Needs you says a hold in words; its row keeps the glyph, with the word as its spoken name.
    expect(screen.findByTestId('workflow-run-invocations-word-held')).toBeNull();
  });

  it('distinguishes repeated Activity steps by their exact occurrence and recorded time', async () => {
    const items = ['first', 'second'];
    const definition = createWorkflowDefinitionFixture({ blocks: [{
      kind: 'loop', id: 'files', repetition: {
        kind: 'items', items: { kind: 'literal', value: items },
        execution: 'parallel', failurePolicy: 'collect_outcomes',
      }, body: [{ kind: 'action', id: 'inspect', name: 'Inspect files',
        actionId: 'notifications.notify_me', input: {} }],
    }] });
    // The canonical opened progress places these leaves even when their parent page is absent.
    const invocations = ['2026-10-24T10:00:00.000Z', '2026-10-24T11:30:00.000Z'].map((createdAt, index) =>
      createWorkflowInvocationIndexFixture({ id: `inspect-${index}`, parentRecordId: `frame-${index}`,
        createdAt, updatedAt: '2026-10-25T12:00:00.000Z', sequence: String(index), lifecycle: 'completed' }));
    const invocationProgressById = new Map(invocations.map((row, index) => [row.id,
      WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'action',
        attempt: '0', logicalInvocationRecordId: row.id,
        invocationPath: { blockId: 'inspect', scope: [{ kind: 'iteration', blockId: 'files', index }] } }),
    ]));
    const screen = await renderContent({ definition, invocations, invocationProgressById });
    for (const [index, row] of invocations.entries()) {
      const time = formatAsOfTime(Date.parse(row.createdAt));
      // The day is said once, above the day's first row; each row says its time of day.
      expect(screen.findByTestId(`workflow-run-invocations-time-${row.id}`)?.props.children)
        .toBe(formatAsOfTime(Date.parse(row.createdAt), Date.parse(row.createdAt)));
      const occurrence = screen.findByTestId(`workflow-run-invocations-occurrence-${row.id}`);
      const occurrenceLabel = items[index];
      expect(occurrence?.props.children).toBe(occurrenceLabel);
      const accessibleName = screen.findByTestId(`workflow-run-invocations-row-${row.id}`)?.props.accessibilityLabel;
      expect(accessibleName).toContain(JSON.stringify(occurrenceLabel).slice(1, -1));
      expect(accessibleName).toContain(time);
    }
  });

  /**
   * A continuation that failed keeps the rows already read and replaces only
   * the paging action with its reason and a Retry that asks for the same page
   * again, exactly as the Workflows collection presents a failed page.
   */
  it('replaces the Activity paging action with an accessible retry that keeps the loaded rows', async () => {
    const onLoadMoreInvocations = vi.fn();
    const screen = await renderContent({
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-1',
          parentRecordId: 'run-root',
        }),
      ],
      invocationHistoryComplete: false,
      onLoadMoreInvocations,
      loadMoreInvocationsFailed: true,
    });

    expect(
      screen.findByTestId('workflow-run-invocations-load-more'),
    ).toBeNull();
    // The failure is announced: the shared notice sits inside an alert live region.
    expect(
      screen.findAll((node) => typeof node.type === 'string'
        && node.props.accessibilityRole === 'alert'
        && node.findAll((child) => child.props.testID === 'workflow-run-invocations-load-more-error').length > 0),
    ).not.toHaveLength(0);
    expect(
      screen.findByTestId('workflow-run-invocations-row-inv-1'),
    ).toBeTruthy();

    await screen.pressByTestIdAsync('workflow-run-invocations-load-more-retry');
    expect(onLoadMoreInvocations).toHaveBeenCalledTimes(1);
  });

  it('replaces the Needs you paging action with an accessible retry that keeps the attention rows', async () => {
    const onLoadMoreAttention = vi.fn();
    const screen = await renderContent({
      invocationProgressById: openedLeafProgress('inv-attention'),
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-attention',
          lifecycle: 'waiting_for_approval',
        }),
      ],
      onLoadMoreAttention,
      loadMoreAttentionFailed: true,
    });

    expect(screen.findByTestId('workflow-run-needs-you-load-more')).toBeNull();
    // The failure is announced: the shared notice sits inside an alert live region.
    expect(
      screen.findAll((node) => typeof node.type === 'string'
        && node.props.accessibilityRole === 'alert'
        && node.findAll((child) => child.props.testID === 'workflow-run-needs-you-load-more-error').length > 0),
    ).not.toHaveLength(0);
    expect(
      screen.findByTestId('workflow-run-needs-you-inv-attention'),
    ).toBeTruthy();

    await screen.pressByTestIdAsync('workflow-run-needs-you-load-more-retry');
    expect(onLoadMoreAttention).toHaveBeenCalledTimes(1);
  });

  it('withdraws the Needs you paging action while its page is in flight', async () => {
    const onLoadMoreAttention = vi.fn();
    const screen = await renderContent({
      invocationProgressById: openedLeafProgress('inv-attention'),
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'inv-attention',
          lifecycle: 'waiting_for_approval',
        }),
      ],
      onLoadMoreAttention,
      loadingMoreAttention: true,
    });

    const action = screen.findByTestId('workflow-run-needs-you-load-more');
    expect(action?.props.accessibilityState?.disabled).toBe(true);
    expect(action?.props.disabled).toBe(true);
  });
});

describe('WorkflowRunContent lab fidelity (run-A)', () => {
  const terminal = { cancel: false, pause: false } as const;

  it('states a finished Run as its start–finish range, from the server finish fact', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        state: 'succeeded',
        availability: terminal,
        createdAt: '2026-09-08T10:00:00.000Z',
        finishedAt: '2026-09-08T10:31:00.000Z',
      }),
    });
    const meta = screen.findByTestId('workflow-run-header-meta');
    const text = JSON.stringify(
      meta
        ?.findAll((node) => typeof node.props.children === 'string')
        .map((node) => node.props.children),
    );
    expect(text).toContain('workflows.run.timeRange');
    expect(text).not.toContain('workflows.run.startedAt');
  });

  it('keeps the start alone while the Run has no finish fact', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        state: 'running',
        finishedAt: null,
      }),
    });
    const meta = screen.findByTestId('workflow-run-header-meta');
    const text = JSON.stringify(
      meta
        ?.findAll((node) => typeof node.props.children === 'string')
        .map((node) => node.props.children),
    );
    expect(text).toContain('workflows.run.startedAt');
    expect(text).not.toContain('workflows.run.timeRange');
  });

  it('leads the outcome sentence with the Run state mark', async () => {
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        state: 'succeeded',
        availability: terminal,
      }),
    });
    expect(screen.findByTestId('workflow-run-outcome-mark')).toBeTruthy();
  });

  it('lists steps in Activity without the Run root row or raw member ordinals', async () => {
    const definition = createWorkflowDefinitionFixture({
      blocks: [
        {
          kind: 'wait',
          id: 'first',
          document: { text: 'First', references: [], attachments: [] },
        },
        {
          kind: 'wait',
          id: 'second',
          document: { text: 'Second', references: [], attachments: [] },
        },
      ],
    });
    const screen = await renderContent({
      view: 'activity',
      definition,
      invocations: [
        createWorkflowInvocationIndexFixture({
          id: 'root',
          parentRecordId: null,
          memberOrdinal: '0',
          sequence: '0',
        }),
        createWorkflowInvocationIndexFixture({
          id: 'second-row',
          parentRecordId: 'root',
          memberOrdinal: '1',
          sequence: '1',
          lifecycle: 'completed',
        }),
      ],
    });
    expect(screen.findByTestId('workflow-run-invocations-row-root')).toBeNull();
    const row = screen.findByTestId('workflow-run-invocations-row-second-row');
    expect(row).toBeTruthy();
    expect(row?.findAll((node) => node.props.children === '1')).toHaveLength(0);
  });

  it('reads a single Steps occurrence as its open-work link, never a bare attempt', async () => {
    const onSelectInvocation = vi.fn();
    const invocation = createWorkflowInvocationIndexFixture({
      id: 'finished',
      lifecycle: 'completed',
    });
    const screen = await renderContent({
      view: 'steps',
      invocations: [invocation],
      onSelectInvocation,
      invocationStructure: new Map([
        [
          invocation.id,
          {
            invocationId: invocation.id,
            blockId: 'analyze',
            nodeId: 'analyze',
            occurrence: [],
            isFrame: false,
            coverageKind: 'executable' as const,
          },
        ],
      ]),
    });
    expect(screen.getTextContent()).not.toContain('workflows.run.attempt');
    const link = screen.findByTestId('workflow-run-steps-occurrence-finished');
    expect(
      link?.findAll(
        (node) => node.props.children === 'workflows.run.openConversation',
      ).length,
    ).toBeGreaterThan(0);
    await screen.pressByTestIdAsync('workflow-run-steps-occurrence-finished');
    expect(onSelectInvocation).toHaveBeenCalledWith('finished');
  });

  it('withdraws Inspect steps once Steps is the open view', async () => {
    const screen = await renderContent({
      view: 'steps',
      run: createWorkflowRunSummaryFixture({
        state: 'succeeded',
        availability: terminal,
      }),
    });
    expect(screen.findByTestId('workflow-run-inspect-steps')).toBeNull();
  });
});

describe('WorkflowRunContent Report card (Plan D UD4)', () => {
  const reportDefinition = () => createWorkflowDefinitionFixture({
    blocks: [{
      kind: 'step', id: 'notes', name: 'Draft release notes',
      document: { text: 'Draft the notes', references: [], attachments: [] }, input: [],
      result: { kind: 'json', schema: { type: 'object', properties: {
        sections: { type: 'array', items: { type: 'string' } }, headline: { type: 'string', title: 'Headline' },
      } } },
    }],
    finalOutput: { kind: 'result', producer: { blockId: 'notes', scope: { kind: 'current' } }, path: [] },
  });
  const finished = (overrides: Partial<ContentProps> = {}) => renderContent({
    run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'succeeded' }),
    definition: reportDefinition(),
    invocations: [createWorkflowInvocationIndexFixture({ id: 'inv-notes', sequence: '1', lifecycle: 'completed' })],
    finalOutputInvocationId: 'inv-notes',
    resultLabel: 'Ship it',
    result: { headline: 'Ship it', sections: ['Fixes', 'Features'] },
    ...overrides,
  });

  it.each(['text', 'JSON report'] as const)('shows a Run what came back from a %s and opens the returned version', async (kind) => {
    const accountId = 'result-reader';
    const homes = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://run-results.test', accountId, currentAccount: true }],
      route: request => createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined,
    });
    onTestFinished(() => homes.dispose());
    const serverId = homes.homes.home!.id;
    const id = (index: number) => `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`;
    const kept = (index: number, title: string, runId: string) => {
      const header = { kind: 'markdown', title };
      const provenance = { returned: { v: 1, at: index, by: { kind: 'workflow_run', id: runId, sessionId: 'step' } } };
      return { id: id(index), title, isDecrypted: true as const, header, rawHeader: header, provenance, kind: 'other', kindHint: 'markdown', sourceServerId: serverId,
        ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
        headerVersion: 1, bodyVersion: 2, seq: index, createdAt: index, updatedAt: index };
    };
    const previous = getStorage().getState();
    onTestFinished(() => getStorage().setState({ artifacts: previous.artifacts, profileScope: previous.profileScope, settingsScope: previous.settingsScope }));
    getStorage().setState({ profileScope: { serverId, accountId }, settingsScope: { serverId, accountId }, artifacts: {} });
    const definition = createWorkflowDefinitionFixture({ ...reportDefinition(), blocks: [{ kind: 'step', id: 'notes',
      document: { text: 'Make the list', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] });
    const result = `The list is ready.\nStock list, version 1 (Artifact ${id(1)})\nPrices, version 1 (Artifact ${id(9)})`;
    const value = kind === 'text' ? result : { [WORKFLOW_FINAL_REPORT_RESULT_V1]: result, continuationRevision: 'b'.repeat(40) };
    const screen = await finished({ definition: kind === 'text' ? definition : reportDefinition(),
      result: value, resultLabel: normalizeWorkflowRunResultPreview(value)?.display, serverId, active: true });
    expect(screen.findByTestId('workflow-run-result')?.props.children).toBe('The list is ready.');
    expect(screen.findByTestId('workflow-run-report-fields-value')).not.toBeNull();
    // Until the results are known here, the report names them without their ids.
    expect(screen.findHostByTestId('workflow-run-came-back')).toBeNull();
    expect(screen.getTextContent()).toContain('Stock list, version 1');
    expect(screen.getTextContent()).not.toContain('Artifact');

    await act(async () => { getStorage().getState().applyArtifacts([kept(1, 'Stock list', 'run-1'), kept(2, 'Other list', 'run-2')] as never); });
    const group = screen.findHostByTestId('workflow-run-came-back');
    expect(group).not.toBeNull();
    const text = screen.getTextContent();
    expect(text.split('Stock list')).toHaveLength(2);
    expect(text).toContain('The list is ready.');
    // One that isn't shown here keeps its name in the report.
    expect(text).toContain('Prices, version 1');
    expect(text).not.toContain('Other list');
    expect(screen.findByTestId('workflow-run-came-back-all')).toBeNull();
    await screen.pressByTestIdAsync(`workflow-run-came-back:${id(1)}`);
    expect(String(routerPush.mock.lastCall?.[0])).toContain(id(1));
    expect(String(routerPush.mock.lastCall?.[0])).toContain('bodyVersion=1');

    await act(async () => { getStorage().getState().applyArtifacts([3, 4, 5].map(index => kept(index, `Shelf ${index}`, 'run-1')) as never); });
    expect(screen.findByTestId(`workflow-run-came-back:${id(1)}`)).toBeNull();
    await screen.pressByTestIdAsync('workflow-run-came-back-all');
    expect(screen.findByTestId(`workflow-run-came-back:${id(1)}`)).not.toBeNull();
    expect(screen.findByTestId('workflow-run-came-back-all')).toBeNull();

    // An item of another source opens there, not as a Document.
    const item = { kind: RETURNED_ITEM_ARTIFACT_KIND_V1, title: 'Plant the cedar', item: {
      kind: 'source_item', title: 'Plant the cedar', address: { kind: 'url', url: 'https://tasks.example.test/garden/42' } } };
    await act(async () => { getStorage().getState().applyArtifacts([{ ...kept(6, 'Plant the cedar', 'run-1'), header: item, rawHeader: item, kindHint: item.kind }] as never); });
    expect(screen.getTextContent()).toContain('tasks.example.test');
    routerPush.mockClear();
    const open = vi.fn(() => ({}));
    vi.stubGlobal('open', open);
    try {
      await screen.pressByTestIdAsync(`workflow-run-came-back:${id(6)}`);
      await vi.waitFor(() => expect(open).toHaveBeenCalledWith('https://tasks.example.test/garden/42', '_blank', 'noopener,noreferrer'));
    } finally { vi.unstubAllGlobals(); }
    expect(routerPush).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it.each([1, 2])('reads a finished Debate with %i rounds, each with its summary and answers', async (roundCount) => {
    const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
    await loadSyncSingletonForTests();
    const round = (text: string, digest: Record<string, Record<string, string>> | null) => ({ context: { throughSeq: 1 }, speakers: [], digest, outcomes: { allPassed: false, hasNext: true,
      nextParticipants: [], outcomeReferences: [{ runId: 'run-1', invocationRecordId: `answer-${text}`, kind: 'answer', result: text,
        participant: { kind: 'session', session: { serverId: 'server-1', sessionId: 'one' } } }] } });
    const screen = await finished({
      definition: createWorkflowDefinitionFixture({ ...reportDefinition(), blocks: [{ kind: 'wait', id: 'notes',
        document: { text: 'Rounds', references: [], attachments: [] } }] }),
      result: [round('First view.', { 'choose-digest-author': { 'default-digest': 'They disagree.' } }), round('Second view.', null)].slice(0, roundCount),
    });
    const answerId = roundCount === 1 ? 'workflow-run-report-fields-answer-0' : 'workflow-run-report-fields-round-1-answer-0';
    expect(screen.findByTestId(answerId)).not.toBeNull();
    const text = screen.getTextContent();
    expect(text.indexOf('They disagree.')).toBeGreaterThan(-1);
    expect(text.indexOf('First view.')).toBeGreaterThan(text.indexOf('They disagree.'));
    if (roundCount === 2) expect(text.indexOf('Second view.')).toBeGreaterThan(text.indexOf('First view.'));
    else expect(screen.findByTestId('workflow-run-report-fields-round-2-answer-0')).toBeNull();
    expect(text).not.toContain('Through Seq');
    await screen.unmount();
  });

  it('reads a finished round of opinions as each answer under its name', async () => {
    const outcome = (sessionId: string, kind: 'answer' | 'pass' | 'failed', result?: string) => ({
      runId: 'run-1', invocationRecordId: `answer-${sessionId}`, kind, ...(result === undefined ? {} : { result }),
      participant: { kind: 'session' as const, session: { serverId: 'server-1', sessionId } },
    });
    const screen = await finished({
      definition: createWorkflowDefinitionFixture({ ...reportDefinition(), blocks: [{ kind: 'action', id: 'notes',
        actionId: 'workflow.discussion.round.project', input: { collections: { kind: 'literal', value: ['opinions'] } } }] }),
      result: { allPassed: false, hasNext: true, nextParticipants: [], outcomeReferences: [
        outcome('one', 'answer', 'Refunds should run at 03:00.'), outcome('two', 'pass'), outcome('three', 'failed')] },
    });
    expect(screen.findByTestId('workflow-run-report-fields-answer-0')).not.toBeNull();
    const text = screen.getTextContent();
    expect(text).toContain('Refunds should run at 03:00.');
    expect(text).not.toContain('Has Next');
    expect(screen.findByTestId('workflow-run-report-fields-answer-2')).not.toBeNull();
    expect(text).toContain('workflows.run.report.answers');
    expect(text).not.toContain('workflows.run.report.title');
    await screen.unmount();
  });

  it('leads a stopped round with the answers that arrived and counts the steps that finished', async () => {
    const root = createWorkflowInvocationIndexFixture({ id: 'root', lifecycle: 'cancelled' });
    const row = (id: string, sequence: string, memberOrdinal: string, lifecycle: 'completed' | 'cancelled') =>
      createWorkflowInvocationIndexFixture({ id, parentRecordId: 'root', sequence, memberOrdinal, lifecycle });
    const progress = (id: string, blockId: string, extra: object = {}) => [id, WorkflowProgressEnvelopeV1Schema.parse({
      kind: 'happier.workflow-progress.v1', blockKind: blockId === '$root' ? 'root' : 'step', invocationPath: { blockId, scope: [] },
      attempt: '0', logicalInvocationRecordId: id, ...extra })] as const;
    const step = (id: string, name: string) => ({ kind: 'step' as const, id, name, document: { text: name, references: [], attachments: [] },
      input: [], result: { kind: 'text' as const } });
    const screen = await finished({
      run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'cancelled', workflowCustodyState: 'settled', stepProgress: { completed: 0, total: 2 } }),
      definition: createWorkflowDefinitionFixture({ inputs: [{ name: 'previousRoundContext', valueType: 'json', required: false }],
        blocks: [step('one', 'First speaker'), step('two', 'Second speaker')] }),
      invocations: [root, row('inv-one', '1', '0', 'completed'), row('inv-two', '2', '1', 'cancelled')],
      invocationProgressById: new Map([progress('root', '$root'),
        progress('inv-one', 'one', { result: 'Refunds at 03:00.', replyOutcome: { kind: 'answer', result: { sessionId: 'speaker', messageId: 'reply' } } }), progress('inv-two', 'two')]),
      finalOutputInvocationId: undefined, resultLabel: null, result: undefined, view: 'flow',
    });
    expect(screen.findByTestId('workflow-run-answers-answer-0')).not.toBeNull();
    expect(screen.findByTestId('workflow-run-answers-answer-1')).toBeNull();
    const text = screen.getTextContent();
    expect(text).toContain('Refunds at 03:00.');
    expect(text.indexOf('Refunds at 03:00.')).toBeLessThan(text.indexOf('Second speaker'));
    expect(text).toMatch(/completed\\?":1/);
    await screen.unmount();
  });

  it.each(['step', 'code'] as const)('reads authored %s field titles in a finished Run Report and offers stored JSON', async (kind) => {
    const schema = { type: 'object' as const, properties: {
      headline: { type: 'string' as const, title: 'Published headline' },
      sections: { type: 'array' as const, items: { type: 'string' as const } },
    } };
    const result = { kind: 'json' as const, schema };
    const producer = kind === 'step'
      ? { kind, id: 'notes', document: { text: 'Write notes', references: [], attachments: [] }, input: [], result }
      : { kind, id: 'notes', code: 'return input;', input: [], output: result };
    const definition = createWorkflowDefinitionFixture({ ...reportDefinition(), blocks: [producer] });
    const screen = await finished({ definition });
    const card = screen.findByTestId('workflow-run-report');
    expect(card).not.toBeNull();
    expect(screen.getTextContent()).toContain('Published headline');
    expect(screen.findByTestId('workflow-run-report-fields-value-headline')).not.toBeNull();
    expect(screen.findByTestId('workflow-run-report-raw')).toBeNull();
    await screen.pressByTestIdAsync('workflow-run-report-menu');
    await layoutPopoverContent(screen);
    await screen.pressByTestIdAsync('workflow-run-report-raw-json');
    // The menu closes before its choice takes effect.
    await vi.waitFor(() => expect(screen.findByTestId('workflow-run-report-raw')).not.toBeNull());
    const raw = screen.findByTestId('workflow-run-report-raw');
    expect(JSON.parse(String(raw?.props.children))).toEqual({ headline: 'Ship it', sections: ['Fixes', 'Features'] });
    await screen.unmount();
  });

  it.each([true, false])('keeps failure navigation when a finished Run has a Report: %s', async (hasResult) => {
    const onSelectInvocation = vi.fn();
    const write = vi.fn(async (_text: string) => {});
    installBrowserClipboardBoundary(write);
    const result = hasResult ? { headline: 'Ship it', sections: ['Fixes'] } : undefined;
    const screen = await finished({
      invocations: [
        createWorkflowInvocationIndexFixture({ id: 'inv-notes', sequence: '1', lifecycle: 'completed' }),
        createWorkflowInvocationIndexFixture({ id: 'inv-failed', sequence: '2', lifecycle: 'failed' }),
      ],
      firstFailedInvocationId: 'inv-failed',
      onSelectInvocation,
      result,
      resultLabel: hasResult ? 'Ship it' : null,
    });

    await screen.pressByTestIdAsync('workflow-run-see-failures');
    expect(onSelectInvocation).toHaveBeenCalledWith('inv-failed');
    if (hasResult) {
      expect(screen.findHostByTestId('workflow-run-report')).not.toBeNull();
      await screen.pressByTestIdAsync('workflow-run-report-copy');
      expect(write).toHaveBeenCalledWith(JSON.stringify(result, null, 2));
    } else {
      expect(screen.findHostByTestId('workflow-run-report')).toBeNull();
    }
    await screen.unmount();
  });

  it('draws no Report for a Run that did not finish, or whose workflow reports nothing', async () => {
    const failed = await finished({ run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'failed' }) });
    expect(failed.findByTestId('workflow-run-report')).toBeNull();
    await failed.unmount();
    const definition = { ...reportDefinition(), finalOutput: undefined };
    const unreported = await finished({ definition });
    expect(unreported.findByTestId('workflow-run-report')).toBeNull();
    await unreported.unmount();
  });

  const improve = () => buildReviewStepsWorkflowV1(ReviewStartInputSchema.parse({ sessionId: 'session-1', instructions: 'Review it.',
    reviewers: [{ kind: 'engine', engineId: 'claude' }], then: 'improve', automaticFixRounds: 2 }), { reviewId: 'review-1', roundOrdinal: 1 }).definition;
  it.each<Readonly<{ result: Readonly<{ kind: 'decision'; value: string }> | Readonly<{ kind: 'exhausted'; rounds: number }>; says: string | null }>>([
    { result: { kind: 'decision', value: REVIEW_IMPROVE_STOP_REASON_V1.nothingConfirmed }, says: 'reviewImprove.nothingConfirmed' },
    { result: { kind: 'decision', value: REVIEW_IMPROVE_STOP_REASON_V1.confirmedFindingsFixed }, says: 'reviewImprove.fixedConfirmed' },
    { result: { kind: 'decision', value: REVIEW_IMPROVE_STOP_REASON_V1.unchangedWork }, says: 'reviewImprove.changedNothing' },
    { result: { kind: 'exhausted', rounds: 3 }, says: 'workflows.triggerRunFold.stoppedAfterRounds' },
    { result: { kind: 'decision', value: REVIEW_IMPROVE_STOP_REASON_V1.noConfirmedFindings }, says: null },
  ])('says once how a Review that fixes and reviews again ended ($result), with no table of raw values', async ({ result, says }) => {
    const ended = { definition: improve(), result, loopOutcome: result, resultLabel: normalizeWorkflowRunResultPreview(result)?.display, finalOutputInvocationId: 'inv-improve' };
    const screen = await finished({ ...ended, invocations: [createWorkflowInvocationIndexFixture({ id: 'inv-improve', sequence: '1', lifecycle: 'completed' })] });
    if (says) expect(screen.getTextContent().split(says)).toHaveLength(2);
    expect(screen.findByTestId('workflow-run-report')).toBeNull();
    if ('value' in result) expect(screen.getTextContent()).not.toContain(result.value);
    await screen.unmount();

    // A failed step takes the outcome's place, so the Report says the end in the same words.
    const partly = await finished({ ...ended, invocations: [createWorkflowInvocationIndexFixture({ id: 'inv-improve', sequence: '1', lifecycle: 'completed' }),
      createWorkflowInvocationIndexFixture({ id: 'inv-failed', sequence: '2', lifecycle: 'failed' })], firstFailedInvocationId: 'inv-failed' });
    if (says) expect(partly.findByTestId('workflow-run-report-fields-value')).not.toBeNull();
    else expect(partly.findByTestId('workflow-run-report')).toBeNull();
    if (says) expect(partly.getTextContent().split(says)).toHaveLength(2);
    if ('value' in result) expect(partly.getTextContent()).not.toContain(result.value);
    await partly.unmount();
  });

  it('reads the choice a repeat ended on as a Decision', async () => {
    const definition = createWorkflowDefinitionFixture({ blocks: [{ kind: 'loop', id: 'tries', name: 'Try', body: [{ kind: 'step', id: 'draft', name: 'Draft',
      document: { text: 'Draft', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
      repetition: { kind: 'evaluate', history: 'none', maxIterations: 3, evaluator: { kind: 'step', id: 'judge', name: 'Judge', document: { text: 'Decide', references: [], attachments: [] },
        input: [], result: { kind: 'decision', decisions: ['continue', 'approved'] } } } }],
      finalOutput: { kind: 'result', producer: { blockId: 'tries', scope: { kind: 'current' } }, path: ['outcome'] } });
    const result = { kind: 'decision', value: 'approved', reason: 'Every section is there' } as const;
    const screen = await finished({ definition, result, loopOutcome: result, resultLabel: normalizeWorkflowRunResultPreview(result)?.display });
    expect(screen.findAllByType(StatusPill).some((pill) => pill.props.testID === 'workflow-run-report-decision' && pill.props.label === 'approved')).toBe(true);
    expect(screen.findByTestId('workflow-run-report-decision-reason')?.props.children).toBe('Every section is there');
    expect(screen.findByTestId('workflow-run-report-fields-value')).toBeNull();
    await screen.unmount();
  });

  it('reads a Decision as its chosen value', async () => {
    const definition = createWorkflowDefinitionFixture({
      blocks: [{ kind: 'step', id: 'judge', name: 'Judge', document: { text: 'Decide', references: [], attachments: [] }, input: [],
        result: { kind: 'decision', decisions: ['ship', 'hold'] } }],
      finalOutput: { kind: 'result', producer: { blockId: 'judge', scope: { kind: 'current' } }, path: [] },
    });
    const screen = await finished({ definition, result: 'hold', resultLabel: 'hold', finalOutputInvocationId: 'inv-judge',
      invocations: [createWorkflowInvocationIndexFixture({ id: 'inv-judge', sequence: '1', lifecycle: 'completed' })] });
    expect(screen.findAllByType(StatusPill).some((pill) => pill.props.testID === 'workflow-run-report-decision' && pill.props.label === 'hold')).toBe(true);
    expect(screen.findByTestId('workflow-run-report-format:json')).toBeNull();
    await screen.unmount();
  });

  it('reads a Decision returned with its reason as the choice and why, not as raw fields', async () => {
    const definition = createWorkflowDefinitionFixture({
      blocks: [{ kind: 'step', id: 'judge', name: 'Judge', document: { text: 'Decide', references: [], attachments: [] }, input: [],
        result: { kind: 'decision', decisions: ['ship', 'hold'] } }],
      finalOutput: { kind: 'result', producer: { blockId: 'judge', scope: { kind: 'current' } }, path: [] },
    });
    const result = { decision: 'hold', reason: 'Two release blockers are still open' };
    const screen = await finished({ definition, result, resultLabel: 'hold', finalOutputInvocationId: 'inv-judge',
      invocations: [createWorkflowInvocationIndexFixture({ id: 'inv-judge', sequence: '1', lifecycle: 'completed' })] });
    expect(screen.findAllByType(StatusPill).some((pill) => pill.props.testID === 'workflow-run-report-decision' && pill.props.label === 'hold')).toBe(true);
    expect(screen.findByTestId('workflow-run-report-decision-reason')?.props.children).toBe('Two release blockers are still open');
    expect(screen.findByTestId('workflow-run-report-format:json')).toBeNull();
    await screen.unmount();
  });
});

describe('WorkflowRunContent Debug in editor (Plan D UD4)', () => {
  it.each(['flow', 'steps'] as const)('says Reused, never Skipped, for the prior result a completed replay reused in %s', async (view) => {
    const root = createWorkflowInvocationIndexFixture({ id: 'root', lifecycle: 'completed' });
    const fresh = createWorkflowInvocationIndexFixture({ id: 'fresh', parentRecordId: root.id, sequence: '1', lifecycle: 'completed' });
    const definition = createWorkflowDefinitionFixture({ blocks: [
      { kind: 'wait', id: 'prior', name: 'Prior result', document: { text: 'Prior', references: [], attachments: [] } },
      { kind: 'wait', id: 'fresh', name: 'Repaired step', document: { text: 'Fresh', references: [], attachments: [] } },
    ] });
    const progress = new Map([[root.id, WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
      blockKind: 'root', invocationPath: { blockId: '$root', scope: [] }, attempt: '0', logicalInvocationRecordId: root.id })],
      [fresh.id, WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
        blockKind: 'wait', invocationPath: { blockId: 'fresh', scope: [] }, attempt: '0', logicalInvocationRecordId: fresh.id })]]);
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'succeeded', workflowCustodyState: 'settled' }),
      definition, view, invocations: [root, fresh], invocationProgressById: progress, invocationHistoryComplete: true,
      replay: { sourceRunId: 'original-run', reused: [{ blockId: 'prior', scope: [] }] },
    });
    expect(screen.getTextContent()).toContain('workflows.map.reused');
    expect(screen.getTextContent()).not.toContain('workflows.invocationState.skipped');
    await screen.unmount();
  });

  it.each(['flow', 'steps'] as const)('shows a carried-over failure on its own step in %s', async (view) => {
    const root = createWorkflowInvocationIndexFixture({ id: 'root', lifecycle: 'failed' });
    const definition = createWorkflowDefinitionFixture({ blocks: [
      { kind: 'wait', id: 'prior', name: 'Prior result', document: { text: 'Prior', references: [], attachments: [] } },
      { kind: 'wait', id: 'original-failure', name: 'Original failure', document: { text: 'Failed work', references: [], attachments: [] } },
      { kind: 'wait', id: 'unreached', name: 'Unreached work', document: { text: 'Unreached', references: [], attachments: [] } },
    ] });
    const replay = {
      sourceRunId: 'original-run',
      reused: [{ blockId: 'prior', scope: [] }],
      reusedFailures: [{ blockId: 'original-failure', scope: [] }],
    };
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({ state: 'failed', workflowCustodyState: 'settled' }),
      definition, view, invocations: [root], invocationHistoryComplete: true, replay,
      invocationProgressById: new Map([[root.id, WorkflowProgressEnvelopeV1Schema.parse({
        kind: 'happier.workflow-progress.v1', blockKind: 'root', invocationPath: { blockId: '$root', scope: [] },
        attempt: '0', logicalInvocationRecordId: root.id,
      })]]),
    });
    try {
      const stepText = (id: string) => {
        const card = screen.findByTestId(view === 'flow' ? `workflow-run-flow-node-${id}` : `workflow-run-steps-${id}-block`);
        expect(card).not.toBeNull();
        return screen.getTextContent(card!);
      };
      expect(stepText('prior')).toContain('workflows.map.reused');
      expect(stepText('original-failure')).toContain('workflows.invocationState.failed');
      expect(stepText('original-failure')).toContain('workflows.map.reused');
      expect(stepText('unreached')).not.toContain('workflows.map.reused');
    } finally {
      await screen.unmount();
    }
  });

  it('marks a replayed Run and the prior result it reused without offering a nonexistent destination invocation', async () => {
    const onSelectInvocation = vi.fn();
    const onOpenSourceRun = vi.fn();
    const screen = await renderContent({
      view: 'flow', onSelectInvocation, onOpenSourceRun,
      replay: { sourceRunId: 'original-run', reused: [{ blockId: 'analyze', scope: [] }] },
    });
    expect(screen.findByTestId('workflow-run-replayed')).not.toBeNull();
    const sourceLink = screen.findByTestId('workflow-run-replayed')?.findAll(node =>
        node.props.accessibilityRole === 'link' && typeof node.props.onPress === 'function').at(0);
    expect(sourceLink).toBeDefined();
    await act(async () => { invokeTestInstanceHandler(sourceLink, 'onPress'); });
    expect(onOpenSourceRun).toHaveBeenCalledWith('original-run');
    expect(screen.findByTestId('workflow-run-flow-node-analyze-reused')).not.toBeNull();
    expect(screen.findByTestId('workflow-run-flow-node-analyze-not-started')).toBeNull();
    const reusedNode = screen.findByTestId('workflow-run-flow-node-analyze');
    expect(reusedNode?.props.accessibilityState).toMatchObject({ disabled: true });
    reusedNode?.props.onPress?.();
    expect(onSelectInvocation).not.toHaveBeenCalled();
    await screen.unmount();
  });

  const failedStep = () => {
    const invocation = createWorkflowInvocationIndexFixture({ id: 'inv-1', lifecycle: 'failed' });
    const progress = {
      kind: 'happier.workflow-progress.v1' as const,
      invocationPath: { blockId: 'analyze', scope: [] },
      blockKind: 'step' as const,
      attempt: '0',
      logicalInvocationRecordId: invocation.id,
      reason: { code: 'reported_failure', message: 'Lint failed' },
    };
    return {
      invocations: [invocation],
      selectedInvocationId: invocation.id,
      selectedInvocationProgress: progress as never,
      invocationProgressById: new Map([[invocation.id, progress as never]]),
      run: createWorkflowRunSummaryFixture({ state: 'failed', availability: { cancel: false } as never }),
    };
  };

  it('offers Debug in editor on a failed step and hands the selection to the page', async () => {
    const onDebugInEditor = vi.fn();
    const screen = await renderContent({ ...failedStep(), onDebugInEditor });
    await screen.pressByTestIdAsync('workflow-run-recovery-debug-in-editor');
    expect(onDebugInEditor).toHaveBeenCalledOnce();
    await screen.unmount();
  });

  it('offers no Debug in editor when the page cannot open the workflow', async () => {
    const screen = await renderContent(failedStep());
    expect(screen.findByTestId('workflow-run-recovery-debug-in-editor')).toBeNull();
    await screen.unmount();
  });
});

describe('WorkflowRunContent quiet skipped summary (Plan D.1 FD1-4)', () => {
  it.each([
    { sessionPlacement: { kind: 'machine', target: { serverId: 'home', machineId: 'check-machine' } }, suffix: ' · workflows.triggers.editor.runsOn Check laptop' },
    { sessionPlacement: { kind: 'preset', homeId: 'home', presetId: 'sandbox' }, suffix: ' · workflows.run.stepIo.codeSandboxNote' },
    { sessionPlacement: undefined, suffix: '' },
  ] as const)('shows the projected summary with $sessionPlacement.kind placement', async ({ sessionPlacement, suffix }) => {
    const rootInvocation = createWorkflowInvocationIndexFixture({
      id: 'inv-root',
      sequence: '0',
      parentRecordId: null,
      lifecycle: 'skipped',
    });
    const rootProgress = WorkflowProgressEnvelopeV1Schema.parse({
      kind: 'happier.workflow-progress.v1',
      invocationPath: { blockId: '$root', scope: [] },
      blockKind: 'root',
      attempt: '0',
      logicalInvocationRecordId: rootInvocation.id,
      reason: { code: 'no_work', message: 'Stale invocation summary' },
    });
    const screen = await renderContent({
      run: createWorkflowRunSummaryFixture({
        state: 'skipped',
        skippedReason: 'no_work',
        skippedSummary: 'No new PRs since last check',
        errorCode: 'no_work',
      }),
      invocations: [rootInvocation],
      invocationProgressById: new Map([[rootInvocation.id, rootProgress]]),
      machineName: 'Check laptop',
      sessionPlacement,
    });
    const summaryText = screen.findByTestId('workflow-run-quiet-skipped-summary')?.props.children;
    expect(String(summaryText)).toBe(`No new PRs since last check${suffix}`);
    await screen.unmount();
  });
});
