import * as React from 'react';

import { useUnistyles } from 'react-native-unistyles';

import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SkeletonRows } from '@/components/ui/lists/SkeletonRows';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import type { MachineScheduledState } from '@/sync/domains/machines/scheduled/machineScheduledStore';
import { formatCronSentence } from '@/components/workflows/triggers/formatTriggerSummary';
import { t } from '@/text';

const CRON_D = 'cron:/etc/cron.d/';
/** Rows the sheet shows before Show more opens the rest in place (lab b3 draws a short sheet). */
const PREVIEW_ROWS = 5;

/** A source id in words: the daemon names sources by where it read them (MACH-SCHEDULED-READ-1112). */
function sourceTitle(source: string): string {
  if (source === 'cron:/etc/crontab')
    return t('machineScheduled.systemCrontab');
  if (source === 'cron:user') return t('machineScheduled.userCrontab');
  if (source.startsWith(CRON_D))
    return t('machineScheduled.cronD', { file: source.slice(CRON_D.length) });
  // A daemon that reads the whole directory reports it as one source; cron.d is its proper name, like launchd.
  if (source === CRON_D.slice(0, -1)) return 'cron.d';
  if (source === 'systemd:timers') return t('machineScheduled.systemdTimers');
  if (source.startsWith('launchd')) return t('machineScheduled.launchd');
  if (source === 'windows:task-scheduler')
    return t('machineScheduled.taskScheduler');
  return source;
}

/**
 * Scheduled (machine-surfaces-1204 b3): one sheet of what the system runs on a schedule, read when shown, with Read
 * again in its head. Each job is one row: when it runs, over whose it is (the user or unit) and where it was read,
 * its next run trailing. A source that could not be read says so once, on its own row (never also "None"); empty
 * sources add nothing. Never command text; no polling. Renders the store owner's reported state only.
 */
export function MachineScheduledList(
  props: Readonly<{
    machineName: string;
    state: MachineScheduledState;
    offline?: boolean;
    onRefresh: () => void;
    onMore: () => void;
  }>,
) {
  const { state } = props;
  const { theme } = useUnistyles();
  const snapshot = state.snapshot;
  const offlineReason = props.offline ? t('errors.machineNotAnswering') : null;
  const [expanded, setExpanded] = React.useState(false);
  const clock = <Icon name="clock" size={ICON_SIZE.md} color={theme.colors.text.secondary} />;
  const rows: React.ReactNode[] = [];
  for (const source of snapshot?.sources ?? []) {
    const unreadable = source.kind === 'unavailable'
      || (source.observation?.kind === 'unavailable' && source.jobs.length === 0);
    if (unreadable) {
      rows.push(
        <Item
          key={`source:${source.source}`}
          testID={`machine-scheduled.source.${source.source}.unavailable`}
          icon={<Icon name="warning" size={ICON_SIZE.md} color={theme.colors.state.warning.textForeground} />}
          title={sourceTitle(source.source)}
          subtitle={t('machineScheduled.sourceUnavailable')}
          mode="info"
        />,
      );
      continue;
    }
    if (source.kind !== 'available') continue;
    // Its jobs are what it last read; the row before them says the source could not be read again.
    if (source.observation?.kind === 'unavailable') {
      rows.push(
        <Item
          key={`observation:${source.source}`}
          testID={`machine-scheduled.source.${source.source}.observation`}
          icon={<Icon name="warning" size={ICON_SIZE.md} color={theme.colors.state.warning.textForeground} />}
          title={sourceTitle(source.source)}
          subtitle={t('machineScheduled.sourceUnavailable')}
          mode="info"
        />,
      );
    }
    for (const job of source.jobs) {
      const schedule = (source.source.startsWith('cron') ? formatCronSentence(job.schedule) : null) ?? job.schedule;
      rows.push(
        <Item
          key={job.id}
          testID={`machine-scheduled.job.${job.id}`}
          icon={clock}
          // When it runs leads (lab b3): a cron line as its sentence where it can be said ("Every day at 03:30"),
          // anything else as written; whose it is (the cron user or unit the daemon names) and where it was read follow.
          title={job.enabled === false ? `${schedule} · ${t('machineScheduled.off')}` : schedule}
          subtitle={`${job.name} · ${sourceTitle(source.source)}`}
          detail={job.nextRun ? t('machineScheduled.nextRun', { time: job.nextRun })
            : job.lastRun ? t('machineScheduled.lastRun', { time: job.lastRun }) : undefined}
          mode="info"
        />,
      );
    }
  }
  return (
    <ItemGroup
      testID="machine-scheduled"
      title={t('machineScheduled.title')}
      description={t('machineScheduled.sheetDescription', { machine: props.machineName })}
      descriptionPlacement="inline"
      action={snapshot && !offlineReason ? (
        <SectionActionButton testID="machine-scheduled.refresh" icon="arrow-clockwise"
          title={t('machineScheduled.readAgain')} onPress={props.onRefresh} />
      ) : undefined}
    >
      {!snapshot && offlineReason ? (
        <SurfaceStateCard testID="machine-scheduled.offline" kind="empty" size="line" title={offlineReason} />
      ) : !snapshot && state.status === 'error' ? (
        <SurfaceStateCard
          testID="machine-scheduled.error"
          kind="error"
          size="line"
          title={t('machineScheduled.errorTitle')}
          diagnosticCode={state.errorCode ?? null}
          action={{ label: t('common.retry'), onPress: props.onRefresh, testID: 'machine-scheduled.error.retry' }}
        />
      ) : !snapshot ? (
        <SkeletonRows rows={3} testID="machine-scheduled.loading" />
      ) : (
        <>
          {offlineReason || state.status === 'error' ? (
            <SurfaceFreshnessLine testID="machine-scheduled.stale" reason={offlineReason ?? t('machineScheduled.errorTitle')} tone="warning" />
          ) : null}
          {rows.length === 0 ? (
            <SurfaceStateCard testID="machine-scheduled.empty" kind="empty" size="line" title={t('machineScheduled.empty')} />
          ) : expanded ? rows : rows.slice(0, PREVIEW_ROWS)}
          {!expanded && rows.length > PREVIEW_ROWS ? (
            <Item testID="machine-scheduled.all" title={t('machineScheduled.more')} onPress={() => setExpanded(true)} />
          ) : snapshot.nextOffset !== null && !offlineReason ? (
            <Item testID="machine-scheduled.more" title={t('machineScheduled.more')} onPress={props.onMore} />
          ) : null}
        </>
      )}
    </ItemGroup>
  );
}
