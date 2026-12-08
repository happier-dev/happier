import * as React from 'react';
import { getOwnDetailsWorkspaceRecordEntry } from '@/components/appShell/panes/details/workspace/detailsWorkspaceTypes';
import type { AppPaneState } from '@/components/appShell/panes/model/appPaneReducer';
import type { SessionPaneUrlDetailsTarget } from '@/components/sessions/panes/url/sessionPaneUrlState';
import type { TranslationKeyNoParams } from '@/text';

/** An outcome the visitor produced in the real app: approved the preview, opened a diff, a terminal, a thread… */
export type DemoTryThisSignal =
  | 'approve'
  | 'diff'
  | 'terminal'
  | 'discussion'
  | 'workflow'
  | 'palette';

/** The four goals; each completes from any one of its outcomes. */
export type DemoTryThisGoalId = 'approve' | 'inspect' | 'collaborate' | 'palette';

export const DEMO_TRY_THIS_GOALS: readonly Readonly<{
  id: DemoTryThisGoalId;
  title: TranslationKeyNoParams;
  signals: readonly DemoTryThisSignal[];
}>[] = [
  { id: 'approve', title: 'common.demo.goalApprove', signals: ['approve'] },
  { id: 'inspect', title: 'common.demo.goalInspect', signals: ['diff', 'terminal'] },
  { id: 'collaborate', title: 'common.demo.goalCollaborate', signals: ['discussion', 'workflow'] },
  { id: 'palette', title: 'common.demo.goalPalette', signals: ['palette'] },
];
export type DemoTryThisGoal = Readonly<{
  id: DemoTryThisGoalId;
  title: TranslationKeyNoParams;
  done: boolean;
}>;

/** The goal each outcome completes, derived from the goal table. */
const GOAL_BY_SIGNAL = new Map<DemoTryThisSignal, DemoTryThisGoalId>(
  DEMO_TRY_THIS_GOALS.flatMap((goal) => goal.signals.map((signal) => [signal, goal.id] as const)),
);

export function deriveDemoTryThisGoals(
  done: ReadonlySet<DemoTryThisGoalId>,
): readonly DemoTryThisGoal[] {
  return DEMO_TRY_THIS_GOALS.map((goal) => ({
    id: goal.id,
    title: goal.title,
    done: done.has(goal.id),
  }));
}

/**
 * The checklist's volatile state for this tab: completed goals, folded and dismissed. It lives only in
 * memory; Reset (a reload) is the only way back to the start. No timer, request or setting is involved.
 */
export type DemoTryThisState = Readonly<{
  done: ReadonlySet<DemoTryThisGoalId>;
  folded: boolean;
  dismissed: boolean;
}>;

// The floating card starts as its pill: it never rests over a composer before the visitor opens it.
let state: DemoTryThisState = {
  done: new Set(),
  folded: true,
  dismissed: false,
};
const listeners = new Set<() => void>();

function publish(next: DemoTryThisState): void {
  state = next;
  for (const listener of listeners) listener();
}

export function readDemoTryThisState(): DemoTryThisState {
  return state;
}

export function subscribeDemoTryThis(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Completes the outcome's goal once; any later outcome for a completed goal publishes nothing. */
export function recordDemoTryThisSignal(signal: DemoTryThisSignal): void {
  const goal = GOAL_BY_SIGNAL.get(signal);
  if (!goal || state.done.has(goal)) return;
  publish({ ...state, done: new Set([...state.done, goal]) });
}

export function setDemoTryThisFolded(folded: boolean): void {
  if (state.folded !== folded) publish({ ...state, folded });
}

export function dismissDemoTryThis(): void {
  if (!state.dismissed) publish({ ...state, dismissed: true });
}

export function useDemoTryThisState<T>(
  select: (current: DemoTryThisState) => T,
): T {
  const read = React.useCallback(() => select(state), [select]);
  return React.useSyncExternalStore(subscribeDemoTryThis, read, read);
}

const ROUTE_SIGNALS: readonly (readonly [RegExp, DemoTryThisSignal])[] = [
  [/^\/session\/[^/]+\/(file|files|git|commit)(\/|$)/, 'diff'],
  [/^\/session\/[^/]+\/terminal(\/|$)/, 'terminal'],
  [/^\/discussions\/(?!new$|storage$)[^/]+$/, 'discussion'],
  [/^\/workflows\/runs\/(?!search$)[^/]+$/, 'workflow'],
  [/^\/search(\/|$)/, 'palette'],
];

/** The outcome a visited route stands for (the phone and web routes of the same views). */
export function classifyDemoTryThisRoute(
  pathname: string,
): DemoTryThisSignal | null {
  for (const [pattern, signal] of ROUTE_SIGNALS)
    if (pattern.test(pathname)) return signal;
  return null;
}

/**
 * The outcome an open details tab stands for, by the Session pane's own details kinds (a renamed kind is a type
 * error here): a file, commit or review is the diff, a terminal the terminal, a Discussion the thread.
 */
const DETAILS_KIND_SIGNALS: Readonly<Partial<Record<SessionPaneUrlDetailsTarget['kind'], DemoTryThisSignal>>> = {
  file: 'diff',
  commit: 'diff',
  scmReview: 'diff',
  terminal: 'terminal',
  discussion: 'discussion',
};

/** The outcomes the focused pane scope shows: the shell opens review, files and terminals in panes, not routes. */
export function classifyDemoTryThisPanes(
  panes: AppPaneState,
): readonly DemoTryThisSignal[] {
  const scope = panes.activeScopeId
    ? panes.scopes[panes.activeScopeId]
    : undefined;
  if (!scope) return [];
  const shown = (tab: string) =>
    scope.mainTabId === tab ||
    (scope.right.isOpen && scope.right.activeTabId === tab) ||
    (scope.bottom.isOpen && scope.bottom.activeTabId === tab);
  const found = new Set<DemoTryThisSignal>();
  if (shown('review')) found.add('diff');
  if (shown('terminal')) found.add('terminal');
  if (scope.details.isOpen) {
    for (const tab of Object.values(scope.details.tabsByKey)) {
      const signal = getOwnDetailsWorkspaceRecordEntry<DemoTryThisSignal | undefined>(DETAILS_KIND_SIGNALS, tab.kind);
      if (signal) found.add(signal);
    }
  }
  // In the goal table's order, so a projection of the same panes is the same value.
  return (['diff', 'terminal', 'discussion'] as const).filter((signal) => found.has(signal));
}
