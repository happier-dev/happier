import * as React from 'react';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Icon } from '@/components/ui/icons/Icon';
import {
  formatWorkflowRunDisplayName,
  resolveWorkflowRunDisplayName,
} from '@/components/workflows/presentation/workflowRunDisplayName';
import { describeWorkflowRunProgress } from '@/components/workflows/presentation/workflowRunProgress';
import { formatWorkflowRunStateLabel } from '@/components/workflows/run/workflowRunDetailPresentation';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createWorkflowRunListRowRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { useActiveServerAccountScopeLifetime, useWorkflowRun } from '@/sync/store/hooks';
import { t } from '@/text';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { formatRelativeTimeShort, readRelativeTimeShortRefreshAtMs } from '@/utils/time/formatShortRelativeTime';
import { useUnistyles } from 'react-native-unistyles';
import { useWorkflowRunSourceTitles } from '../presentation/useWorkflowRunSourceTitles';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

/**
 * "Started from it" (lab `events` detail): the Runs this exact fact started, from the occurrence owner's join over the
 * already demanded Run page. Nothing renders while no Run names this fact as its cause.
 */
export const WorkflowEventStartedRuns = React.memo(
  function WorkflowEventStartedRuns(
    props: Readonly<{
      runs: readonly WorkflowRunSummaryV1[];
      scope: ServerAccountScope | null;
      testID: string;
    }>,
  ) {
    const active = useLayoutPresentationActive();
    const lifetime = useActiveServerAccountScopeLifetime();
    const runSources = React.useMemo(() => props.runs.map(summary => ({ summary })), [props.runs]);
    const readSourceTitle = useWorkflowRunSourceTitles(runSources, active && runSources.length > 0,
      areServerAccountScopesEqual(props.scope, lifetime?.scope) ? lifetime ?? null : null);
    if (props.runs.length === 0) return null;
    return (
      <ItemGroup
        testID={`${props.testID}:started`}
        title={t('workflows.events.startedFromIt')}
      >
        {props.runs.map((run) => (
          <StartedRunRow
            key={run.id}
            run={run}
            scope={props.scope}
            sourceTitle={readSourceTitle({ summary: run })}
            testID={`${props.testID}:started:${run.id}`}
          />
        ))}
      </ItemGroup>
    );
  },
);

/** One Run: its name from the Run label owner, its lifecycle word and step progress, and a press that opens it. */
const StartedRunRow = React.memo(function StartedRunRow(
  props: Readonly<{
    run: WorkflowRunSummaryV1;
    scope: ServerAccountScope | null;
    sourceTitle: string | null;
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  const router = useRouter();
  const body = useWorkflowRun(props.run.id, { scope: props.scope });
  const name =
    body === null && props.sourceTitle === null
      ? t('workflows.events.someWorkflow')
      : formatWorkflowRunDisplayName(
          resolveWorkflowRunDisplayName(body?.metadata, undefined, props.sourceTitle), props.run.state,
        );
  const progress =
    props.run.state === 'running'
      ? describeWorkflowRunProgress(props.run.stepProgress)
      : null;
  const state = formatWorkflowRunStateLabel(props.run);
  const serverId = props.scope?.serverId ?? null;
  // When it started, in the meta column the event rows use, on the same shared clock.
  const startedAt = Date.parse(props.run.createdAt);
  const readNextRefresh = React.useCallback((nowMs: number) => readRelativeTimeShortRefreshAtMs(startedAt, nowMs), [startedAt]);
  const nowMs = useSessionListRuntimeDeadlineNowMs(readNextRefresh, true);
  return (
    <Item
      testID={props.testID}
      title={name}
      subtitle={progress === null ? state : `${state} · ${progress}`}
      detail={formatRelativeTimeShort(startedAt, nowMs)}
      icon={
        <Icon
          name="tree-structure"
          size={18}
          color={theme.colors.text.secondary}
        />
      }
      onPress={() => router.push(createWorkflowRunListRowRoute({
        id: props.run.id, summary: props.run, automation: null,
      }, serverId, props.scope?.accountId) as never)}
    />
  );
});
