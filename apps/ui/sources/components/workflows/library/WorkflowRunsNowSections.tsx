import * as React from 'react';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { AttentionBanner, AttentionBannerGroup } from '@/components/ui/lists/AttentionBanner';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { Text } from '@/components/ui/text/Text';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { WorkStatusRowMark } from '@/components/work/status/WorkStatusRowMark';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { t } from '@/text';

import { WorkflowPendingRunStopButton } from '../run/WorkflowStartingLine';
import { WorkflowRunStateMark } from '../presentation/WorkflowLifecycleStatus';
import { useWorkflowRunsStartingComputer } from '../presentation/useWorkflowRunsStartingComputer';
import type { WorkflowRunCollection, WorkflowRunCollectionRow } from './useWorkflowRunCollection';
import {
  projectWorkflowRunsNow,
  type WorkflowRunsNow,
  type WorkflowRunsNowMachine,
} from './workflowRunsNow';
import { useWorkflowRunsBotPause } from './workflowRunsBotPause';

/**
 * How many waiting runs the hero draws as cards. They follow the table's own search and filters, so the
 * rest are one scroll away: the hero is the glance tier, not a second list.
 */
const WORKFLOW_RUNS_NOW_HERO_CARDS = 3;

/**
 * The Runs page's "Now" (work-loop factory lab `queue:A:live`): what needs the person first, each waiting run with its
 * held step and the one press that opens it where its question, review or approval is answered; then how the working
 * runs sit on their Machines. Both read the Run collection's own rows through `projectWorkflowRunsNow`; healthy and
 * quiet fleets draw nothing here, so the table leads.
 */
export const WorkflowRunsNowSections = React.memo(
  function WorkflowRunsNowSections(
    props: Readonly<{
      now: WorkflowRunsNow;
      serverId: string | null;
      accountLifetime: ServerAccountScopeLifetime | null;
    }>,
  ) {
    const { now } = props;
    const router = useRouter();
    const hero = now.needsYou.slice(0, WORKFLOW_RUNS_NOW_HERO_CARDS);
    const more = now.needsYou.length - hero.length;
    const anyParked = now.machines.some((machine) => machine.parked > 0);
    const botPause = useWorkflowRunsBotPause(props.serverId, props.accountLifetime, now.machines.length > 0);
    return (
      <>
        {botPause.partial ? (
          <SurfaceFreshnessLine
            testID="workflow-runs:now:bots-partial"
            tone="warning"
            reason={t('bots.partial')}
            action={{ label: t('common.retry'), onPress: botPause.retry, testID: 'workflow-runs:now:bots-retry' }}
          />
        ) : null}
        {botPause.state.resumeIds.length === 0 ? null : (
          <AttentionBanner
            testID="workflow-runs:now:bots-paused"
            placement="page-section"
            tone="neutral"
            iconName="pause-circle"
            title={t('workflows.destination.now.botsPausedTitle', {
              count: botPause.state.resumeIds.length,
              total: botPause.state.ownCount,
            })}
            description={t('workflows.destination.now.botsPausedBody')}
            action={{
              label: t('workflows.destination.now.botsResume'),
              onPress: botPause.resume,
              loading: botPause.pending === 'resume',
              disabled: botPause.pending !== null,
              testID: 'workflow-runs:now:bots-resume',
            }}
          />
        )}
        {hero.length > 0 ? (
          <ItemGroup
            testID="workflow-runs:now:needs-you"
            surface="none"
            title={t('workflows.destination.sections.needsYou')}
            description={withCounted(
              more > 0
                ? t('workflows.destination.now.needsYouMore', {
                    count: now.needsYou.length,
                    more,
                  })
                : t('workflows.destination.now.needsYouCount', {
                    count: now.needsYou.length,
                  }),
              now,
            )}
          >
            <AttentionBannerGroup testID="workflow-runs:now:needs-you:group">
              {hero.map((row) => (
                <WorkflowRunsNowCard
                  key={row.key}
                  row={row}
                  onOpen={() => router.push(row.route as never)}
                />
              ))}
            </AttentionBannerGroup>
          </ItemGroup>
        ) : null}
        {now.machines.length > 0 ? (
          <ItemGroup
            testID="workflow-runs:now:slots"
            title={t('workflows.destination.now.slotsTitle')}
            {...(botPause.state.pauseIds.length > 0 ? {
              action: (
                <SectionActionButton
                  testID="workflow-runs:now:bots-pause-all"
                  icon="pause"
                  title={t('workflows.destination.now.botsPauseAll')}
                  accessibilityLabel={t('workflows.destination.now.botsPauseAllLabel')}
                  accessibilityHint={t('workflows.destination.now.botsPauseAllHint')}
                  loading={botPause.pending === 'pause'}
                  disabled={botPause.pending !== null}
                  onPress={botPause.pauseAll}
                />
              ),
            } : {})}
            description={withCounted(
              anyParked
                ? t('workflows.destination.now.slotsSummaryParked', {
                    count: now.workingCount,
                  })
                : t('workflows.destination.now.slotsSummary', {
                    count: now.workingCount,
                  }),
              now,
            )}
          >
            {now.machines.map((machine) => (
              <WorkflowRunsNowMachineRow
                key={machine.machineId}
                machine={machine}
                serverId={props.serverId}
              />
            ))}
          </ItemGroup>
        ) : null}
      </>
    );
  },
);

/**
 * The Runs page's "Now" over the one Run collection, for every Runs page (the wide page under its header, a phone or
 * column page above its rows): the projection keeps its previous value while nothing it shows changed.
 */
export function WorkflowRunsNowForCollection(props: Readonly<{ model: WorkflowRunCollection }>): React.ReactElement {
  const { model } = props;
  const previous = React.useRef<WorkflowRunsNow | undefined>(undefined);
  const complete = model.runs.status === 'loaded' && !model.runs.hasMore;
  const now = React.useMemo(() => {
    previous.current = projectWorkflowRunsNow(model.rows, { complete, listed: model.filter }, previous.current);
    return previous.current;
  }, [complete, model.filter, model.rows]);
  const serverId = model.runs.serverId ?? null;
  return <>
    <WorkflowRunsNowSections now={now} serverId={serverId} accountLifetime={model.runs.accountLifetime} />
    <WorkflowRunsStartingComputerSection serverId={serverId} />
  </>;
}

/** Runs whose new computer is still being made, or could not be: the list below gets them once they exist. */
function WorkflowRunsStartingComputerSection(props: Readonly<{ serverId: string | null }>): React.ReactElement | null {
  const router = useRouter();
  const starting = useWorkflowRunsStartingComputer(props.serverId);
  if (starting.length === 0) return null;
  return (
    <ItemGroup
      testID="workflow-runs:now:starting-computer"
      title={t('workflows.destination.now.newComputerTitle')}
      description={starting.some((run) => run.state === 'queued') ? t('workflows.destination.now.newComputerBody') : undefined}
    >
      {starting.map((run) => (
        <Item
          key={run.runId}
          testID={`workflow-runs:now:starting-computer:${run.runId}`}
          icon={<WorkflowRunStateMark presentation={run.mark} size={ICON_SIZE.sm} />}
          title={run.title}
          subtitle={joinHappierFacts(run.line, run.detail)}
          subtitleLines={0}
          onPress={() => router.push(run.route as never)}
          {...(run.cancel ? {
            showChevron: false,
            rightElement: (
              <WorkflowPendingRunStopButton runId={run.runId} cancelling={run.cancelling} cancel={run.cancel} kind="run" />
            ),
          } : run.state === 'asks' ? {
            showChevron: false,
            rightElement: (
              <SectionActionButton
                testID={`workflow-runs:now:starting-computer:${run.runId}:inbox`}
                title={t('inbox.openInbox')}
                onPress={() => router.push(run.route as never)}
              />
            ),
          } : {})}
        />
      ))}
    </ItemGroup>
  );
}

/**
 * Says when the counts read only the loaded runs: no Machine publishes its slot occupancy, so while older runs stay
 * unloaded a count could be short and the reader is told what it covers.
 */
function withCounted(summary: string, now: WorkflowRunsNow): string {
  return now.counted.kind === 'all'
    ? summary
    : `${summary} ${t('workflows.destination.now.countedLoaded', { count: now.counted.loadedCount })}`;
}

/** One waiting run: its held step leads, the workflow it belongs to follows, and its one way forward opens it. */
const WorkflowRunsNowCard = React.memo(function WorkflowRunsNowCard(
  props: Readonly<{
    row: WorkflowRunCollectionRow;
    onOpen: () => void;
  }>,
) {
  const { row } = props;
  const held = row.run.summary?.heldStep ?? null;
  const status = row.status;
  // The section already says these runs need the person: each row says what it waits on, then whose run it is.
  const description = [held?.label ?? null, row.workflow.title === row.title ? null : row.workflow.title]
    .filter(Boolean)
    .join(' · ');
  return (
    <AttentionBanner
      testID={`workflow-runs:now:needs-you:${row.key}`}
      placement="inline"
      tone="warning"
      title={row.title}
      description={description}
      icon={
        status ? (
          <WorkStatusRowMark
            testIDSuffix={`workflow-runs-now-${row.key}`}
            status={status}
          />
        ) : undefined
      }
      action={{
        label:
          held?.kind === 'waiting_for_review'
            ? t('workflows.run.review')
            : t('workflows.destination.now.open'),
        onPress: props.onOpen,
        testID: `workflow-runs:now:needs-you:${row.key}:open`,
      }}
    />
  );
});

/** A Machine running automation now: how many runs hold its slots, and the asks that gave theirs back. */
const WorkflowRunsNowMachineRow = React.memo(function WorkflowRunsNowMachineRow(
  props: Readonly<{
    machine: WorkflowRunsNowMachine;
    serverId: string | null;
  }>,
) {
  const { machine } = props;
  const { theme } = useUnistyles();
  const name = useServerScopedMachineLabel(props.serverId, machine.machineId);
  return (
    <Item
      testID={`workflow-runs:now:slots:${machine.machineId}`}
      icon={
        <Icon
          name="desktop"
          size={ICON_SIZE.sm}
          color={theme.colors.text.secondary}
        />
      }
      title={name ?? t('workflows.destination.now.unnamedMachine')}
      {...(machine.parked > 0
        ? {
            subtitle: t('workflows.destination.now.machineParked', {
              count: machine.parked,
            }),
          }
        : {})}
      rightElement={
        <Text variant="meta" style={styles.count}>
          {t('workflows.destination.now.machineWorking', {
            count: machine.working,
          })}
        </Text>
      }
    />
  );
});

const styles = StyleSheet.create((theme) => ({
  count: {
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
  },
}));
