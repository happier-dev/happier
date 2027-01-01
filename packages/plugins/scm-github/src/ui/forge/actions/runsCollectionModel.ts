import * as React from 'react';
import { ForgeCiStateNotice, readForgeOperationStateV1, useForgeCiRunAnatomyV1, type ForgeCiBindingV1 } from '@happier-dev/forge-ci/ui';
import {
  useHappierCollection,
  ListSelectionActionBar, useListMultiSelectionController, usePluginHostApi, Text,
  type CollectionAnatomy, type HappierCollectionKey, type HappierCollectionModel, type ListMultiSelectionStore,
} from '@happier-dev/plugin-ui';
import type { ForgeCiRunV1, ForgeCiMutationResultV1 } from '@happier-dev/triage-protocol/ci/v1';
import {
  githubActionsRunGroupKeyV1,
  githubActionsRunGroupsV1,
  githubActionsRunsWindowV1,
  useGithubLocalDayStartMsV1,
} from './runGroups.js';

type Translate = (key: string, fallback: string, values?: Readonly<Record<string, string | number>>) => string;
type RunsPage = Readonly<{
  rows: readonly ForgeCiRunV1[];
  continuation: string | null;
  incomplete: string | null;
}>;

export type GithubRunsCollectionV1 = Readonly<{
  anatomy: CollectionAnatomy<ForgeCiRunV1>;
  model: HappierCollectionModel<ForgeCiRunV1>;
  selection: ListMultiSelectionStore;
  selectionBar: React.ReactElement;
}>;

const NO_RUNS: readonly ForgeCiRunV1[] = [];

/** A run's Collection key: the run and the attempt the row shows. */
export function githubRunCollectionKeyV1(run: ForgeCiRunV1): string {
  return `${run.ref.runId}/${run.currentAttempt?.attemptId ?? '1'}`;
}
/**
 * The one runs Collection model for every runs list on the Actions page (all runs, and the selected workflow's
 * runs): the shared run anatomy, calendar groups that advance at local midnight, the window's honesty line and
 * caller-owned narrowing and opening. Nothing here depends on a clock tick; only the anatomy's time leaf ticks.
 */
export function useGithubRunsCollectionV1(
  input: Readonly<{
    page: RunsPage | null;
    ci: ForgeCiBindingV1;
    scopeKey: string;
    translate: Translate;
    workflowNames?: ReadonlyMap<string, string>;
    /** GitHub lets this person answer the run's pending environment. */
    waitsForViewer?: (run: ForgeCiRunV1) => boolean;
    filter?: (run: ForgeCiRunV1) => boolean;
    openKey: HappierCollectionKey | null;
    onOpenChange: (key: HappierCollectionKey | null) => void;
    /** The runs lease's next page and whether a read is running; omitted, older runs stay on GitHub. */
    more?: Readonly<{ loadMore: () => unknown; busy: boolean }> | null;
  }>,
): GithubRunsCollectionV1 {
  const { page, translate } = input;
  const baseAnatomy = useForgeCiRunAnatomyV1({
    ...(input.workflowNames === undefined ? {} : { workflowNames: input.workflowNames }),
    ...(input.waitsForViewer === undefined ? {} : { waitsForViewer: input.waitsForViewer }),
  });
  const host = usePluginHostApi();
  const selection = useListMultiSelectionController({ scopeKey: input.scopeKey, rows: 'collection' });
  const [busy, setBusy] = React.useState(false);
  const [pendingOperation, setPendingOperation] = React.useState<'rerunAll' | 'cancelRun' | null>(null);
  const [outcomes, setOutcomes] = React.useState<ReadonlyMap<string, ForgeCiMutationResultV1>>(new Map());
  const anatomy = React.useMemo(() => ({
    ...baseAnatomy,
    reason: (run: ForgeCiRunV1) => {
      const result = outcomes.get(githubRunCollectionKeyV1(run));
      return React.createElement(React.Fragment, null, baseAnatomy.reason?.(run), result === undefined ? null
        : result.kind === 'accepted' || result.kind === 'confirmed'
          ? React.createElement(Text, { value: translate(`plugins.github.actions.bulk.${result.kind}`, result.kind === 'accepted' ? 'Accepted' : 'Confirmed'), tone: 'secondary' })
          : React.createElement(ForgeCiStateNotice, { state: readForgeOperationStateV1({ mutation: result, account: input.ci.account, hasRetainedValue: true, targetUrl: run.webUrl ?? null }), about: { ...input.ci.about, subject: run.title ?? run.ref.runId }, presentation: 'banner' }));
    },
  }), [baseAnatomy, input.ci, outcomes, translate]);
  const selectionBar = React.createElement(ListSelectionActionBar, {
    testID: 'github.actions.runs.selection',
    actions: [
      { id: 'rerunAll', label: translate('plugins.github.actions.bulk.rerun', 'Re-run selected'), glyph: 'refresh', emphasis: 'primary', disabled: busy, busy: pendingOperation === 'rerunAll' },
      { id: 'cancelRun', label: translate('plugins.github.actions.bulk.cancel', 'Cancel selected'), glyph: 'stop', emphasis: 'destructive', disabled: busy, busy: pendingOperation === 'cancelRun' },
    ],
    onAction: (operation, keys) => {
      if (busy || (operation !== 'rerunAll' && operation !== 'cancelRun')) return;
      const byKey = new Map((page?.rows ?? []).map(run => [githubRunCollectionKeyV1(run), run]));
      const selected = keys.flatMap(key => { const run = byKey.get(key); return run === undefined ? [] : [run]; });
      void (async () => {
        setBusy(true);
        try {
          if (operation === 'cancelRun' && !await host.confirm(translate('plugins.github.actions.bulk.cancelConfirm', 'Cancel {count} selected runs?', { count: selected.length }))) return;
          const adapter = input.ci.adapter;
          if (!adapter) return;
          setPendingOperation(operation);
          const settled = await Promise.allSettled(
            selected.map(async run => ({
              key: githubRunCollectionKeyV1(run),
              result: await adapter[operation]({ repository: run.ref.repository, runId: run.ref.runId, ...(run.currentAttempt === undefined ? {} : { attempt: run.currentAttempt.attemptId }) }),
            })),
          );
          const fulfilled = settled.flatMap(entry => entry.status === 'fulfilled' ? [entry.value] : []);
          if (fulfilled.length > 0) {
            setOutcomes(previous => {
              const next = new Map(previous);
              for (const { key, result } of fulfilled) next.set(key, result);
              return next;
            });
            if (input.ci.reads) {
              await Promise.allSettled(fulfilled.map(({ result }) => input.ci.reads!.completeMutation(operation, result)));
            }
          }
        } finally { setPendingOperation(null); setBusy(false); }
      })();
    },
  });
  const dayStartMs = useGithubLocalDayStartMsV1();
  const groups = React.useMemo(
    () => ({
      axis: githubActionsRunGroupsV1(translate),
      groupOf: (run: ForgeCiRunV1) =>
        githubActionsRunGroupKeyV1(run, dayStartMs),
    }),
    [translate, dayStartMs],
  );
  const loadMore = input.more?.loadMore;
  const readingMore = input.more?.busy === true;
  const window = React.useMemo(
    () => githubActionsRunsWindowV1(page, translate, loadMore === undefined ? null : { loadMore, busy: readingMore }),
    [page, translate, loadMore, readingMore],
  );
  const model = useHappierCollection({
    items: page?.rows ?? NO_RUNS,
    keyOf: githubRunCollectionKeyV1,
    groups,
    ...(input.filter === undefined ? {} : { filter: input.filter }),
    window,
    openKey: input.openKey,
    onOpenChange: input.onOpenChange,
  });
  return { anatomy, model, selection, selectionBar };
}
