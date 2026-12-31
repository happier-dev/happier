import * as React from 'react';
import { isPluginError, readPluginErrorRequestIdV1 } from '@happier-dev/plugin-sdk';
import { HappierBodyEdgeContext, usePluginTranslation, type PluginTranslate } from '@happier-dev/plugin-ui';
import { ActionFailureDetails } from '../ActionFailureDetails.js';
import type { ReturnedTaskMergeFailure } from './useReturnedTaskMerge.js';

type Failure = ReturnedTaskMergeFailure | null | undefined;

/**
 * What the page says nothing about: a merge still to come, a reader who may only look, somebody who was quicker, and a
 * hand-off that a merge doesn't settle. Every opening asks, so these are ordinary answers.
 */
const QUIET: ReadonlySet<string> = new Set(['task_pr_not_merged', 'task_not_found', 'task_version_conflict', 'task_handoff_mismatch']);

/** Why a merged pull request didn't finish its Task, as one sentence; `undefined` where the merge itself isn't known. */
export function taskMergedSentence(text: PluginTranslate, failure: Failure): string | undefined {
  switch (failure != null && 'reason' in failure ? failure.reason : undefined) {
    case 'task_pr_head_rewritten':
      return text('plugins.triage.tasks.returned.mergedOther', 'It’s merged, but the commits were changed after this came back. Look at the changes before you finish it.');
    case 'task_pr_returned_head_missing':
      return text('plugins.triage.tasks.returned.mergedNoCommit', 'It’s merged, but this came back without a commit to compare. Look at the changes before you finish it.');
    case 'task_pr_comparison_unavailable':
      return text('plugins.triage.tasks.returned.mergedUnchecked', 'It’s merged, but whether it holds this work couldn’t be checked. Look at the changes before you finish it.');
    default: return undefined;
  }
}

/** The answer's own code, with the host's reference where the question itself failed. */
function readFailure(failure: NonNullable<Failure>): Readonly<{ code?: string; requestId?: string }> {
  if ('reason' in failure) return { code: failure.reason };
  const error = 'error' in failure && isPluginError(failure.error) ? failure.error : undefined;
  return error === undefined ? {} : { code: error.code, requestId: readPluginErrorRequestIdV1(error) };
}

/** Whether there is something to say about it at all. */
export function isTaskMergeSaid(failure: Failure): failure is ReturnedTaskMergeFailure {
  if (failure == null) return false;
  const { code } = readFailure(failure);
  return code === undefined || !QUIET.has(code);
}

/** Whether the work was merged couldn't be learned: the host's own words for the cause stand behind one sentence. */
export function TaskMergeUnread({ failure }: Readonly<{ failure: Failure }>): React.ReactElement | null {
  const text = usePluginTranslation();
  if (!isTaskMergeSaid(failure) || taskMergedSentence(text, failure) !== undefined) return null;
  const said = text('plugins.triage.tasks.returned.mergeUnread', 'Couldn’t check whether this work was merged.');
  return <HappierBodyEdgeContext.Provider value><ActionFailureDetails {...readFailure(failure)}
    inline={{ fallback: said, withReason: reason => `${said} ${reason}` }} /></HappierBodyEdgeContext.Provider>;
}
