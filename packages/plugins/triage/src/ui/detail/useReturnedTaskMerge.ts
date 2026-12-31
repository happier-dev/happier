import * as React from 'react';
import { usePluginHostApi, usePluginSurfaceVisible, useSurfaceContext } from '@happier-dev/plugin-ui';
import type { PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';

import { entryReferenceComponents } from '../../corpus/identity/components.js';
import type { TriageListRowV1 } from '../../projection/listWindow.js';
import { readTriageSelectedObservationV1 } from '../window/selectedObservation.js';
import { readPullRequestLinkState } from '../../sessions/pullRequestGlance/glanceModel.js';
import { resolveTriageSourceWorkflowSubjectV1 } from './sourceSurface.js';
import { isHostCancellation } from '../../hostCancellation.js';
import { projectReturnedTaskMerge, type DetailTaskMerge, type TaskList } from '../../internalTasks/source.js';

export type ReturnedTaskMergeFailure = Exclude<PluginActionResultById['tasks.internal.transition'], { status: 'applied' }>
  | Readonly<{ status: 'failed'; error: unknown }>;

type Attempt = {
  merged: boolean;
  failure: ReturnedTaskMergeFailure | null;
};

function canRetryWithObservedMerge(failure: ReturnedTaskMergeFailure | null): boolean {
  if (failure?.status === 'failed') {
    const code = 'error' in failure ? (failure.error as Readonly<{ code?: unknown }> | null)?.code : failure.reason;
    return typeof code === 'string' && code !== 'task_version_conflict';
  }
  return failure?.status === 'refused' && (failure.reason === 'task_pr_not_merged'
    || failure.reason === 'task_pr_unavailable' || failure.reason === 'task_pr_comparison_unavailable');
}

/** A merged observation can rearm an edition whose first claim could not establish the merge. */
export function useReturnedTaskMerge(pageKey: string | null, candidate: DetailTaskMerge | null, merged: boolean): Readonly<{ mergeFailure: ReturnedTaskMergeFailure | null }> {
  const host = usePluginHostApi();
  const visible = usePluginSurfaceVisible();
  const { accountScope } = useSurfaceContext();
  const accountId = accountScope?.accountId;
  const serverId = accountScope?.serverId;
  const opening = React.useMemo(() => ({ attempts: new Map<string, Attempt>(), pending: null as AbortController | null }), [host, pageKey, accountId, serverId]);
  const [revision, settled] = React.useReducer((count: number) => count + 1, 0);
  const edition = candidate === null ? null : JSON.stringify([
    entryReferenceComponents(candidate.address), candidate.returnVersion, candidate.input.expectedVersion,
  ]);

  React.useEffect(() => () => {
    opening.pending?.abort();
  }, [opening]);

  React.useEffect(() => {
    if (!visible || pageKey === null || candidate === null || edition === null || opening.pending !== null) return;
    const previous = opening.attempts.get(edition);
    if (previous !== undefined && !(merged && !previous.merged && canRetryWithObservedMerge(previous.failure))) return;
    const attempt: Attempt = { merged, failure: null };
    const controller = new AbortController();
    opening.pending = controller;
    opening.attempts.set(edition, attempt);
    const { signal } = controller;
    void (async () => {
      try {
        const result = await host.executeAction('tasks.internal.transition', { ...candidate.input, claim: { kind: 'merge' } }, { signal });
        if (result.status !== 'applied') attempt.failure = result;
      } catch (error) {
        if (!isHostCancellation(error, signal)) attempt.failure = { status: 'failed', error };
      } finally {
        opening.pending = null;
        if (!signal.aborted) settled();
      }
    })();
  }, [candidate, edition, host, merged, opening, pageKey, revision, visible]);

  return { mergeFailure: edition === null ? null : opening.attempts.get(edition)?.failure ?? null };
}

/** A Task card uses the page's existing admitted inventory. */
export function useTaskPageMerge(
  page: TriageEntryRefV1 | undefined,
  inventory: TaskList | undefined,
  task: TriageEntryRefV1 | undefined,
  returnVersion: number | undefined,
  rows: readonly TriageListRowV1[],
): Readonly<{ mergeFailure: ReturnedTaskMergeFailure | null }> {
  const { targetedContributions } = useSurfaceContext();
  const pageKey = page === undefined ? null : JSON.stringify(entryReferenceComponents(page));
  const candidate = React.useMemo(() => inventory === undefined || task === undefined || returnVersion === undefined
    ? null : projectReturnedTaskMerge(inventory, task, returnVersion), [inventory, task, returnVersion]);
  const pullRequestUrl = candidate?.pullRequestUrl;
  const merged = React.useMemo(() => pullRequestUrl !== undefined && rows.some(row => {
    if (row.presence.kind !== 'present') return false;
    const current = readTriageSelectedObservationV1(row)?.observation;
    return current?.locator.webUrl === pullRequestUrl && readPullRequestLinkState(current.snapshot.state.presentation) === 'merged'
      && resolveTriageSourceWorkflowSubjectV1(targetedContributions, row.entryRef) === 'pullRequest';
  }), [pullRequestUrl, rows, targetedContributions]);
  return useReturnedTaskMerge(pageKey, candidate, merged);
}
