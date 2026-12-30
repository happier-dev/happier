import * as React from 'react';

import {
  publishPresentationNotice,
  retirePresentationNotice,
} from '@/components/sessions/presentation/presentationNotices';
import { summarizeReplaceResults, type WorkspaceReplaceCloseOutcome, type WorkspaceReplaceModel, type WorkspaceReplaceSummary } from '@/sync/domains/workspaces/files/workspaceFileReplace';
import { randomUUID } from '@/platform/randomUUID';
import { t } from '@/text';

function formatReplaceUndoTitle(changed: number): string {
  return changed > 0
    ? t('universalSearch.replace.undoneExceptChanged', { count: changed })
    : t('universalSearch.replace.undoneTitle');
}

export function formatReplaceResult(summary: WorkspaceReplaceSummary) {
  const replaced = summary.replacedFiles > 0
    ? t('universalSearch.replace.replacedTitle', { matches: summary.replacedMatches, files: summary.replacedFiles })
    : null;
  const title = summary.undoChanged > 0 || (!replaced && summary.restored > 0)
    ? formatReplaceUndoTitle(summary.undoChanged)
    : replaced ?? t('universalSearch.replace.nothingReplaced');
  const details = [
    summary.undoChanged > 0 ? replaced : null,
    summary.changed ? t('universalSearch.replace.summaryChanged', { count: summary.changed }) : null,
    summary.failed ? t('universalSearch.replace.summaryFailed', { count: summary.failed }) : null,
    summary.skipped ? t('universalSearch.replace.summarySkipped', { count: summary.skipped }) : null,
    summary.cancelled ? t('universalSearch.replace.summaryCancelled', { count: summary.cancelled }) : null,
  ].filter(Boolean).join(' ');
  return { title, details };
}

function publishClosedOutcome(outcome: WorkspaceReplaceCloseOutcome, machine: string) {
  // A deferred approval is known custody in its durable Artifact, not an unknown write or a failed Undo.
  if (outcome.approval) return;
  const summary = summarizeReplaceResults(outcome.results);
  const { title, details } = formatReplaceResult(summary);
  const restoredAfterClose = outcome.operation === 'restore' && outcome.restored > 0;
  const sticky = Boolean(outcome.error || summary.replacedFiles || summary.undoChanged || details);
  if (!sticky && !restoredAfterClose) return;
  const undo = outcome.undo;
  const key = `universal-search:replace-undo:${randomUUID()}`;
  publishPresentationNotice({
    key,
    severity: outcome.error || summary.failed ? 'error' : 'info',
    sticky,
    message: outcome.error === 'outcome_unknown'
      ? t('universalSearch.replace.outcomeUnknown', { machine })
      : outcome.error ? t(outcome.operation === 'restore' ? 'universalSearch.replace.undoFailed' : 'universalSearch.replace.applyFailed', { machine })
        : [title, details].filter(Boolean).join(' '),
    ...(undo ? { undo: {
      label: t('universalSearch.replace.undo'),
      run: () => {
        void undo(approval => {
          publishPresentationNotice({ key, severity: 'info', sticky: true,
            message: t('approvals.waitingForYou'), approval });
        }).then((result) => {
          if (!result) { retirePresentationNotice(key); return; }
          if (result.approval) return;
          publishPresentationNotice({
            key,
            severity: result.error ? 'error' : 'info',
            message: result.error === 'outcome_unknown'
              ? t('universalSearch.replace.outcomeUnknown', { machine })
              : result.error ? t('universalSearch.replace.undoFailed', { machine })
                : formatReplaceUndoTitle(result.changed),
          });
        });
      },
    } } : {}),
  });
}

/**
 * One Undo per state: while the surface is open its result row owns Undo; when the surface closes with
 * Undo still possible, the app's sticky presentation notice carries it. The recorded edits stay in this
 * closure only (no store); a newer notice replacing this one ends the offer, as for every notice.
 */
export function useReplaceUndoOnClose(
  model: WorkspaceReplaceModel,
  machineNameById: ReadonlyMap<string, string>,
): void {
  const latest = React.useRef({ model, machineNameById });
  latest.current = { model, machineNameById };
  React.useEffect(
    () => () => {
      const { model: closing, machineNameById: names } = latest.current;
      void closing.settleOnClose().then(outcome => {
        if (outcome) publishClosedOutcome(outcome, names.get(outcome.machineId) ?? t('universalSearch.thisMachine'));
      });
    },
    [],
  );
}
