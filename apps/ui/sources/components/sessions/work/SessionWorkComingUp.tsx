import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { isTerminalWorkflowRunState, resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { readWorkflowRunWorkStatusFacts } from '@/components/work/status/workflowWorkStatusFacts';
import type { AccountTriggerRow } from '@/components/workflows/triggers/accountTriggerRows';
import { isSpentOnceSchedule } from '@/components/workflows/triggers/triggerSchedule';
import { useResourceAutomationPreview } from '@/components/workflows/triggers/useResourceAutomationsSection';
import { buildSessionAutomationsRouteHref } from '@/components/workspaceCockpit/session/sessionCockpitNavigation';
import { useMobileWorkspaceExperienceState } from '@/components/workspaceCockpit/useMobileWorkspaceExperienceState';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { t } from '@/text';

import type { SavedJobPause } from './sessionWorkTaskItems';

/** How many healthy automations the preview lists; a failed one is always listed. */
const COMING_UP_HEALTHY_ROWS = 3;

type ComingUpProps = Readonly<{ sessionId: string; serverId: string; onOpenAutomations?: () => void }>;

/**
 * Work › Coming up (merged Session lab, OQ10/C1 Y5): a read-only preview of the automations that will run here, with
 * the Automations editor one press away. It reads the same Automations owner as the Info summary
 * and opens the editor on demand. A row whose last Run failed stays listed even when the rest is
 * cut, and opens that Run directly. The other rows open the corresponding automation.
 */
export const SessionWorkComingUp = React.memo(function SessionWorkComingUp(
  props: ComingUpProps,
) {
  const scope = useActiveServerAccountScope(props.serverId);
  // The section reads one Session of one Home: its canonical subject names that Home's portable identity.
  const homeId = resolvePortableServerIdentityForRoutingId(props.serverId);
  return scope &&
    homeId &&
    areServerProfileIdentifiersEquivalent(scope.serverId, props.serverId) ? (
    <SessionWorkComingUpContent {...props} homeId={homeId} />
  ) : null;
});

function SessionWorkComingUpContent(
  props: ComingUpProps & Readonly<{ homeId: string }>,
) {
  const { sessionId, serverId } = props;
  const { theme } = useUnistyles();
  const router = useRouter();
  const { cockpitEnabled } = useMobileWorkspaceExperienceState();
  const subject = React.useMemo(
    () => ({ kind: 'session' as const, serverId: props.homeId, sessionId }),
    [props.homeId, sessionId],
  );
  const { selectedRows, hasReadPage, isComplete, loadMore, retry } = useResourceAutomationPreview(subject);
  const preview = React.useMemo(
    () => projectComingUp(selectedRows),
    [selectedRows],
  );
  const healthyCount = preview.listed.length - preview.failedCount;
  React.useEffect(() => {
    if (healthyCount < COMING_UP_HEALTHY_ROWS) loadMore?.();
  }, [healthyCount, loadMore]);
  const openEditor = React.useCallback(
    (row?: AccountTriggerRow) => {
      router.push(buildSessionAutomationsRouteHref({
        sessionId, serverId, cockpitEnabled,
        query: row ? { trigger: row.automationId, triggerId: row.triggerId } : undefined,
      }) as never);
    },
    [cockpitEnabled, router, serverId, sessionId],
  );
  const hasRows = preview.listed.length > 0;
  if (!hasRows && !retry) return null;
  const retryAction = retry ? {
    testID: 'session-work-coming-up:retry',
    label: t('workflows.triggers.popover.tryAgain'),
    onPress: retry,
  } : null;
  const failureReason = retryAction ? t('workflows.triggers.section.accountLoadFailed') : undefined;
  return (
    <ItemGroup
      testID="session-work-coming-up"
      title={t('sessionWork.comingUp.title')}
    >
      {retryAction && failureReason && (hasRows
        ? <SurfaceFreshnessLine tone="warning" reason={failureReason} action={retryAction} />
        : <SurfaceStateCard kind="error" size="line" title={failureReason} action={retryAction} />
      )}
      {preview.listed.map(({ row, failedRunId, statusWord }) => (
        <Item
          key={`${row.automationId}:${row.triggerId ?? 'manual'}`}
          testID={`session-work-coming-up:${row.automationId}`}
          icon={
            <Icon
              name={row.glyph}
              color={
                failedRunId
                  ? theme.colors.status.error
                  : theme.colors.text.secondary
              }
            />
          }
          title={row.subtitle}
          subtitle={joinHappierFacts(statusWord, row.title)}
          onPress={
            failedRunId
              ? () =>
                  router.push(
                    createWorkflowRunRoute(failedRunId, serverId) as never,
                  )
              : () => openEditor(row)
          }
        />
      ))}
      {/* A page read before the failure can hold only automations no row previews: the full list still opens. */}
      {(hasRows || hasReadPage) && (
        <Item
          testID="session-work-coming-up:all"
          icon={
            <Icon name="tree-structure" color={theme.colors.text.secondary} />
          }
          title={
            isComplete && preview.hidden > 0
              ? t('sessionWork.comingUp.more', { count: preview.hidden })
              : t('sessionWork.comingUp.openAll')
          }
          onPress={props.onOpenAutomations ?? (() => openEditor())}
        />
      )}
    </ItemGroup>
  );
}

type ComingUpRow = Readonly<{
  row: AccountTriggerRow;
  failedRunId: string | null;
  statusWord: string | null;
}>;

/**
 * The preview's rows: automations that are on and still runnable, failed ones first and never cut, then the first
 * healthy ones. A row's failure is its last Run's Work status state (the Run lifecycle owner's), never re-derived here; a failure that
 * still needs the person reads as failed too.
 */
export function projectComingUp(
  candidates: readonly AccountTriggerRow[],
): Readonly<{ listed: readonly ComingUpRow[]; hidden: number; enabledCount: number; failedCount: number; nextRun: ComingUpNextRun | null }> {
  const failed: ComingUpRow[] = [];
  const healthy: ComingUpRow[] = [];
  let enabledCount = 0;
  let nextRun: ComingUpNextRun | null = null;
  for (const row of candidates) {
    const summary = row.attachment?.summary;
    if (!row.off) {
      enabledCount += 1;
      const nextAt = summary?.kind === 'schedule' ? summary.nextRunAt : null;
      if (!row.sourceGone && nextAt != null && (nextRun === null || nextAt < nextRun.atMs)) {
        nextRun = { atMs: nextAt, title: row.subtitle };
      }
    }
    const lastRun = row.attachment?.lastRun ?? null;
    const status = lastRun
      ? resolveWorkStatusTone({
          kind: 'workflow_run',
          facts: readWorkflowRunWorkStatusFacts(lastRun),
        })
      : null;
    if (lastRun && status?.state === 'failed')
      failed.push({ row, failedRunId: lastRun.id, statusWord: status.word });
    else if (!row.off && !row.sourceGone && !row.subtitlePending && (!summary || !isSpentOnceSchedule(summary))) {
      healthy.push({ row, failedRunId: null, statusWord: status?.failedOutcome ? status.word : null });
    }
  }
  const shown = healthy.slice(0, COMING_UP_HEALTHY_ROWS);
  return {
    listed: [...failed, ...shown],
    hidden: healthy.length - shown.length,
    enabledCount,
    failedCount: failed.length,
    nextRun,
  };
}

type ComingUpNextRun = Readonly<{ atMs: number; title: string }>;

export type BotPauseTrigger = Readonly<{
  set: WorkflowTriggerSetV1;
  trigger: WorkflowTriggerSetV1['triggers'][number];
}>;

export type BotPausePreview = Readonly<{
  affectedTriggers: readonly BotPauseTrigger[] | null;
  independentOffTriggers: readonly BotPauseTrigger[] | null;
  admittedRuns: readonly WorkflowRunSummaryV1[] | null;
  independentTaskHolds: readonly SavedJobPause[] | null;
}>;

/** Projects the existing owner reads for a Session. Null identifies an unavailable owner read. */
export function projectBotPausePreview({ sessionId, triggerSets, runs, taskPauses }: Readonly<{
  sessionId: string;
  triggerSets: readonly WorkflowTriggerSetV1[] | null;
  runs: readonly WorkflowRunSummaryV1[] | null;
  taskPauses: readonly SavedJobPause[] | null;
}>): BotPausePreview {
  const affectedTriggers: BotPauseTrigger[] = [];
  const independentOffTriggers: BotPauseTrigger[] = [];
  for (const set of triggerSets ?? []) {
    if (set.scopeSessionId !== sessionId || set.observationOnly) continue;
    for (const trigger of set.triggers) {
      if (isSpentOnceSchedule(trigger)) continue;
      (set.enabled && trigger.enabled ? affectedTriggers : independentOffTriggers).push({ set, trigger });
    }
  }
  return {
    affectedTriggers: triggerSets === null ? null : affectedTriggers,
    independentOffTriggers: triggerSets === null ? null : independentOffTriggers,
    admittedRuns: runs?.filter((run) => !isTerminalWorkflowRunState(run.state)) ?? null,
    independentTaskHolds: taskPauses?.filter((task) => task.pause === 'held') ?? null,
  };
}
