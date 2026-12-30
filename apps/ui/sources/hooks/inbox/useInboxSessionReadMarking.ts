import * as React from 'react';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isDeferredApprovalResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { AppShellActionOutputSchemas } from '@happier-dev/protocol/actions/appShellActionFamily';

import type { ActivityAttentionSource } from '@/activity/source/activityAttentionSourceTypes';
import type { SessionBulkActionTarget } from '@/components/sessions/actions/sessionBulkActionTypes';
import { Modal } from '@/modal';
import { buildSessionContextFacts } from '@/sync/domains/session/presentation/sessionContextPresentation';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { alertActionExecutionFailure, presentActionExecutionResult } from '@/sync/ops/actions/alertActionExecutionFailure';
import { readTypedAppFailure } from '@/sync/ops/actions/typedAppFailure';
import { t } from '@/text';

const executeReadAction = createFrontDoorActionExecute();

type ReadStatus = ReturnType<typeof AppShellActionOutputSchemas['inbox.mark_all_read']['parse']>['results'][number]['status'];

export type InboxSessionReadMarking = Readonly<{
  pendingReadKeys: ReadonlySet<string>;
  /** Known unavailable Homes retain rows, but cannot accept a read acknowledgement. */
  readUnavailableReasonBySessionAddress: ReadonlyMap<string, string>;
  markAllReadUnavailableReason: string | null;
  markAllPending: boolean;
  markRead: (targets: readonly SessionBulkActionTarget[]) => Promise<ReadonlyMap<string, ReadStatus>>;
}>;

/**
 * Marking ready Sessions read through `inbox.mark_all_read`: one exact-address pending ledger, the
 * Homes that cannot take an acknowledgement now, and the error a failed acknowledgement shows. The
 * Inbox model and Home's completed Bots both mark their own targets through this one owner.
 */
export function useInboxSessionReadMarking(
  targets: readonly SessionBulkActionTarget[],
  source: Pick<
    ActivityAttentionSource,
    | 'sessionListHomeObservationByServerId'
    | 'personalSessionListQueryStatesByServerId'
  >,
): InboxSessionReadMarking {
  const [pendingReadKeys, setPendingReadKeys] = React.useState<
    ReadonlySet<string>
  >(() => new Set());
  const pendingReadKeysRef = React.useRef<ReadonlySet<string>>(pendingReadKeys);
  const readUnavailableReasonBySessionAddress = React.useMemo(() => {
    const reasons = new Map<string, string>();
    const homeReasons = new Map<string, string | null>();
    for (const target of targets) {
      if (!target.serverId) continue;
      if (!homeReasons.has(target.serverId)) {
        const observation =
          source.sessionListHomeObservationByServerId?.[target.serverId];
        const failureReason =
          observation?.failure?.reason ??
          source.personalSessionListQueryStatesByServerId?.[target.serverId]
            ?.failureReason;
        const freshness = buildSessionContextFacts({
          address: { serverId: target.serverId, sessionId: target.sessionId },
          homeObservation: observation,
        }).freshness;
        // A query/response error alone does not withdraw unrelated writes. Reuse
        // only the owner's offline state or its explicitly classified network failure.
        const unavailable =
          observation?.phase === 'offline' ||
          (observation?.phase === 'error' && failureReason === 'network');
        homeReasons.set(target.serverId, unavailable ? freshness.label : null);
      }
      const reason = homeReasons.get(target.serverId);
      if (reason) reasons.set(target.key, reason);
    }
    return reasons;
  }, [
    targets,
    source.sessionListHomeObservationByServerId,
    source.personalSessionListQueryStatesByServerId,
  ]);
  // One unavailable Home does not hold back the others; bulk is unavailable only when no target can be marked.
  const markable = targets.filter(
    (target) => !readUnavailableReasonBySessionAddress.has(target.key),
  );
  const markAllReadUnavailableReason =
    markable.length === 0
      ? (readUnavailableReasonBySessionAddress.values().next().value ?? null)
      : null;
  const markAllPending =
    markable.length > 0 &&
    markable.every((target) => pendingReadKeys.has(target.key));

  const applyPendingReadKeys = React.useCallback(
    (next: ReadonlySet<string>) => {
      pendingReadKeysRef.current = next;
      setPendingReadKeys(next);
    },
    [],
  );

  const markRead = React.useCallback(
    async (requested: readonly SessionBulkActionTarget[]) => {
      const skippedReasons = requested.flatMap(
        (target) => readUnavailableReasonBySessionAddress.get(target.key) ?? [],
      );
      // A row acknowledgement may still be settling when mark-all is pressed.
      // Filter against the shared ledger so an exact Home address is submitted once.
      const pending = requested.filter(
        (target) =>
          !readUnavailableReasonBySessionAddress.has(target.key) &&
          !pendingReadKeysRef.current.has(target.key),
      );
      const statuses = new Map<string, ReadStatus>(requested.map(({ key }) => [key, 'skipped']));
      if (pending.length === 0) return statuses;
      const requestedKeys = new Set(pending.map((target) => target.key));
      const failureCodes = new Map<string, string>();
      const failedTitles = () => pending.filter(target => statuses.get(target.key) === 'failed').map((target) => {
        const title = target.title ?? target.sessionId;
        const reason = resolveActionExecutionErrorMessage({ code: failureCodes.get(target.key) }, '', { closedCodesOnly: true });
        return reason ? `${title}: ${reason}` : title;
      });
      applyPendingReadKeys(
        new Set([...pendingReadKeysRef.current, ...requestedKeys]),
      );
      try {
        const outcome = await executeReadAction(
          'inbox.mark_all_read',
          {
            targets: pending.map(({ serverId, sessionId, shownPosition }) => ({
              serverId,
              sessionId,
              ...(shownPosition ? { shownPosition } : {}),
            })),
          },
          {
            surface: 'ui',
            authority: 'present_user',
          },
        );
        if (!outcome.ok) throw createActionExecuteFailureError(outcome);
        if (isDeferredApprovalResult(outcome)) {
          presentActionExecutionResult(outcome);
          return statuses;
        }
        const result = AppShellActionOutputSchemas['inbox.mark_all_read'].parse(
          outcome.result,
        );
        for (const { serverId, sessionId, status, reasonCode } of result.results) {
          const key = sessionAddressKey({ serverId, sessionId });
          statuses.set(key, status);
          if (reasonCode) failureCodes.set(key, reasonCode);
        }
        const failures = failedTitles();
        const failed = failures.length;
        if (skippedReasons.length > 0) {
          Modal.alert(
            t('sessionsList.selectionResult', {
              action: t('inbox.bulk.read'),
              succeeded: result.results.filter(
                ({ status }) => status === 'succeeded',
              ).length,
              failed,
              skipped: skippedReasons.length,
              cancelled: 0,
            }),
            [...new Set(skippedReasons), ...failures].join('\n'),
          );
        } else if (failed > 0) {
          Modal.alert(
            t('common.error'),
            [t('sessionInfo.failedToMarkSessionRead'), ...failures].join('\n'),
          );
        }
      } catch (error) {
        for (const key of requestedKeys) statuses.set(key, 'failed');
        const fallbackMessage = [t('sessionInfo.failedToMarkSessionRead'), ...failedTitles()].join('\n');
        const failure = readTypedAppFailure(error);
        if (failure) alertActionExecutionFailure(failure, { fallbackMessage, closedCodesOnly: true });
        else Modal.alert(t('common.error'), fallbackMessage);
      } finally {
        const next = new Set(pendingReadKeysRef.current);
        for (const key of requestedKeys) next.delete(key);
        applyPendingReadKeys(next);
      }
      return statuses;
    },
    [applyPendingReadKeys, readUnavailableReasonBySessionAddress],
  );

  return React.useMemo(
    () => ({
      pendingReadKeys,
      readUnavailableReasonBySessionAddress,
      markAllReadUnavailableReason,
      markAllPending,
      markRead,
    }),
    [
      pendingReadKeys,
      readUnavailableReasonBySessionAddress,
      markAllReadUnavailableReason,
      markAllPending,
      markRead,
    ],
  );
}
