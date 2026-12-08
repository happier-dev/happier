import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AppPaneState,
  PaneScopeState,
} from '@/components/appShell/panes/model/appPaneReducer';

// Each case starts from a fresh load: the progress is volatile module state, reset only by reloading.
let progress: typeof import('./tryThisProgress');
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  progress = await import('./tryThisProgress');
});
afterEach(() => {
  vi.useRealTimers();
});

function scope(
  patch: Partial<{
    right: string | null;
    bottom: string | null;
    main: string | null;
    detailKinds: readonly string[];
  }> = {},
): PaneScopeState {
  const tabsByKey = Object.fromEntries(
    (patch.detailKinds ?? []).map((kind, index) => [
      `${kind}:${index}`,
      { key: `${kind}:${index}`, kind },
    ]),
  );
  return {
    mainHidden: false,
    mainTabId: patch.main ?? null,
    right: {
      isOpen: patch.right != null,
      activeTabId: patch.right ?? null,
      selectedDestination: null,
      tabState: {},
    },
    bottom: {
      isOpen: patch.bottom != null,
      activeTabId: patch.bottom ?? null,
      selectedDestination: null,
      tabState: {},
    },
    details: {
      isOpen: (patch.detailKinds ?? []).length > 0,
      tabsByKey,
      tabState: {},
      groupsById: {},
      root: null,
      focusedGroupId: null,
      maximizedGroupId: null,
      nextGroupOrdinal: 0,
      overlay: null,
    },
  } as unknown as PaneScopeState;
}
function panes(active: PaneScopeState | null): AppPaneState {
  return {
    activeScopeId: active ? 'session:demo' : null,
    scopes: active ? { 'session:demo': active } : {},
    scopeLru: [],
  } as unknown as AppPaneState;
}

describe('Try this goals', () => {
  it('starts with no completed goals, folded to its pill and shown', () => {
    const state = progress.readDemoTryThisState();
    expect(
      progress
        .deriveDemoTryThisGoals(state.done)
        .map((goal) => [goal.id, goal.done]),
    ).toEqual([
      ['approve', false],
      ['inspect', false],
      ['collaborate', false],
      ['palette', false],
    ]);
    // The floating card starts as its pill, so it never covers a composer before the visitor opens it.
    expect(state.folded).toBe(true);
    expect(state.dismissed).toBe(false);
  });

  it('completes each two-way goal from either outcome, publishing once per goal', () => {
    const published = vi.fn();
    const unsubscribe = progress.subscribeDemoTryThis(published);
    progress.recordDemoTryThisSignal('terminal');
    progress.recordDemoTryThisSignal('diff');
    progress.recordDemoTryThisSignal('terminal');
    progress.recordDemoTryThisSignal('workflow');
    const goals = progress.deriveDemoTryThisGoals(
      progress.readDemoTryThisState().done,
    );
    expect(goals.filter((goal) => goal.done).map((goal) => goal.id)).toEqual([
      'inspect',
      'collaborate',
    ]);
    // A goal publishes once: a second outcome for a completed goal (diff after terminal) changes nothing.
    expect(published).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('folds and dismisses as presentation state without touching progress or scheduling work', () => {
    progress.recordDemoTryThisSignal('approve');
    progress.setDemoTryThisFolded(false);
    progress.setDemoTryThisFolded(false);
    progress.dismissDemoTryThis();
    const state = progress.readDemoTryThisState();
    expect(state).toMatchObject({ folded: false, dismissed: true });
    expect(state.done.has('approve')).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('outcome classification', () => {
  it.each([
    ['/session/demo-session-checkout/file', 'diff'],
    ['/session/demo-session-checkout/git', 'diff'],
    ['/session/demo-session-checkout/terminal', 'terminal'],
    ['/discussions/demo-discussion-checkout', 'discussion'],
    ['/workflows/runs/run-42', 'workflow'],
    ['/search', 'palette'],
  ] as const)('reads %s as %s', (pathname, signal) => {
    expect(progress.classifyDemoTryThisRoute(pathname)).toBe(signal);
  });

  it.each([
    '/',
    '/session/demo-session-checkout',
    '/discussions',
    '/discussions/new',
    '/workflows/runs',
    '/workflows/runs/search',
    '/workflows',
  ])('reads %s as no outcome', (pathname) => {
    expect(progress.classifyDemoTryThisRoute(pathname)).toBeNull();
  });

  it('reads the focused pane scope: terminal, review, and opened details by their kind', () => {
    expect(progress.classifyDemoTryThisPanes(panes(null))).toEqual([]);
    expect(progress.classifyDemoTryThisPanes(panes(scope()))).toEqual([]);
    expect(
      progress.classifyDemoTryThisPanes(panes(scope({ right: 'terminal' }))),
    ).toEqual(['terminal']);
    expect(
      progress.classifyDemoTryThisPanes(panes(scope({ bottom: 'terminal' }))),
    ).toEqual(['terminal']);
    expect(
      progress.classifyDemoTryThisPanes(panes(scope({ right: 'review' }))),
    ).toEqual(['diff']);
    expect(
      progress.classifyDemoTryThisPanes(
        panes(scope({ main: 'terminal', detailKinds: ['file'] })),
      ),
    ).toEqual(['diff', 'terminal']);
    expect(
      progress.classifyDemoTryThisPanes(panes(scope({ detailKinds: ['commit'] }))),
    ).toEqual(['diff']);
    // A Discussion opened beside the Session is the thread outcome, not a diff; a Board or stash tab is neither.
    expect(
      progress.classifyDemoTryThisPanes(panes(scope({ detailKinds: ['discussion'] }))),
    ).toEqual(['discussion']);
    expect(
      progress.classifyDemoTryThisPanes(panes(scope({ detailKinds: ['board', 'scmStash'] }))),
    ).toEqual([]);
    expect(
      progress.classifyDemoTryThisPanes(panes(scope({ right: 'info' }))),
    ).toEqual([]);
  });
});
