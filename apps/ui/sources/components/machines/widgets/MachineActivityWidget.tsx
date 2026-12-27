import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { MachineGuardActivityRowV1 } from '@happier-dev/protocol/machines/guard/activityV1';
import type { WidgetSizeV1 } from '@happier-dev/protocol/widgets';

import { describeGuardActivityRow, isGuardRestoration } from '@/components/machines/guard/activity/guardActivityPresentation';
import { MachineActivityRow } from '@/components/machines/guard/activity/MachineActivityRow';
import { useGuardWayBack } from '@/components/machines/guard/activity/useGuardWayBack';
import { readGuardActivityFreshness } from '@/components/machines/guard/useGuardFreshness';
import type { MachineFreshness } from '@/components/machines/page/MachineFreshnessChip';
import { Text } from '@/components/ui/text/Text';
import { useWidgetFrameBodyCaption } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { Typography } from '@/constants/Typography';
import { useMachineActivity } from '@/hooks/machine/useMachineActivity';
import { isMachineOnline } from '@/sync/domains/machines/reachability/machinePresence';
import { useMachinePresenceRows } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { selectMachineFleet } from '@/sync/domains/machines/identity/filterVisibleMachines';
import { isMachineGuardOn, useMachinesGuardActivity } from '@/sync/domains/machines/guard/useMachineGuardView';
import { readSyncedMachineResourcesPolicy } from '@/sync/domains/machines/resources/machineResourcesPolicy';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import type { MachineGuardStatus } from '@/sync/domains/machines/guard/machineGuardStore';
import { useMachineListForServer, useMachineListForServerSelection, useServerScopedMachineRecords } from '@/sync/store/hooks';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { t } from '@/text';

import {
  MachineWidgetColumn,
  MachineWidgetSectionLabel,
  MachineWidgetState,
  MachineWidgetTwoColumns,
  useMachineWidgetFreshness,
  useMachineWidgetSize,
  useMachineWidgetTarget,
  useOpenMachinePage,
  type MachineWidgetBodyProps,
  type MachineWidgetFreshness,
  type MachineWidgetTarget,
} from './machineWidgetKit';

/** How many receipts each size lists (lab `aBody`); the rest is on the Activity page. */
const ROWS: Readonly<Record<WidgetSizeV1, number>> = {
  small: 1,
  medium: 4,
  wide: 4,
  full: 5,
  tall: 8,
  large: 8,
};
/** One query for every size: the week, every kind, so the counts under the list are the week's. */
const WEEK = { range: '7d', filter: 'all' } as const;

type MachineActivityReading = Readonly<{
  status: MachineGuardStatus;
  entries: readonly MachineGuardActivityRowV1[] | null;
  offline: boolean;
  freshness: MachineFreshness;
  guardOn: boolean | null;
  name: string;
  recipient: boolean;
  retry: () => void;
}>;
type ActivityReceipt = Readonly<{
  entry: MachineGuardActivityRowV1;
  target: MachineWidgetTarget;
  machineName: string;
  place: string | null;
  readOnly: boolean;
  recipient: boolean;
}>;

/** Guard receipts for the bound Machine or for the fleet preview's visible rows. */
export function MachineActivityWidget(props: MachineWidgetBodyProps) {
  const target = useMachineWidgetTarget(props.input);
  const size = useMachineWidgetSize();
  const { machineIds, hasMoreMachines, allOffline } = useActivityMachineDemand(target, props.serverId, ROWS[size]);
  const serverId = target?.serverId ?? props.serverId;
  // Plan 50's Activity read, composed per machine at its owner (one read per machine; no aggregate).
  const activities = useMachinesGuardActivity({ serverId, machineIds, ...WEEK });
  const facts = useActivityMachineFacts(serverId, machineIds);
  const readings = React.useMemo(() => {
    const byMachine: Record<string, MachineActivityReading> = {};
    activities.forEach((activity, index) => {
      const fact = facts[index];
      if (!fact) return;
      byMachine[activity.machineId] = { status: activity.status, entries: activity.list?.entries ?? null, offline: activity.offline,
        freshness: readGuardActivityFreshness(activity),
        guardOn: fact.guardOn, name: fact.name, recipient: fact.recipient, retry: activity.retry };
    });
    return byMachine;
  }, [activities, facts]);
  useWidgetFrameBodyCaption(
    target || hasMoreMachines ? null : t('machines.widgets.body.activity.allMachines'),
  );
  return (
    <ActivityContent
      size={size}
      target={target}
      serverId={serverId}
      machineIds={machineIds}
      hasMoreMachines={hasMoreMachines}
      allOffline={allOffline}
      readings={readings}
      testID={props.testID}
    />
  );
}

type ActivityMachinePresence = Readonly<{ machine: Machine; serverId: string; online: boolean | null }>;
const selectActivityFleet = (machines: readonly Machine[]) => selectMachineFleet(machines);
const readActivityMachine = (row: ActivityMachinePresence) => row.machine;
const readActivityServer = (row: ActivityMachinePresence) => row.serverId;
const readActivityKey = (row: ActivityMachinePresence) => row.machine.id;
const readActivityPresence = (row: ActivityMachinePresence, nowMs: number): ActivityMachinePresence => {
  const online = isMachineOnline(row.machine, nowMs);
  return row.online === online ? row : { ...row, online };
};

function useActivityMachineDemand(target: MachineWidgetTarget | null, serverId: string, visibleRows: number) {
  const targetId = target?.machineId;
  const fleet = useMachineListForServerSelection(targetId ? null : serverId, selectActivityFleet);
  const rows = React.useMemo<readonly ActivityMachinePresence[]>(() => fleet.map(machine => ({ machine, serverId, online: null })), [fleet, serverId]);
  const presence = useMachinePresenceRows(rows, readActivityMachine, readActivityServer, readActivityKey, readActivityPresence);
  const signature = React.useMemo(() => {
    if (targetId) return JSON.stringify({ machineIds: [targetId], hasMoreMachines: false, allOffline: false });
    const online = presence.filter(row => row.online === true);
    const ordered = online.length > 0 ? online.concat(presence.filter(row => row.online !== true)) : presence;
    return JSON.stringify({
      machineIds: ordered.slice(0, visibleRows).map(readActivityKey),
      hasMoreMachines: presence.length > visibleRows,
      allOffline: presence.length > 0 && presence.every(row => row.online === false),
    });
  }, [presence, targetId, visibleRows]);
  return React.useMemo(() => JSON.parse(signature) as Readonly<{
    machineIds: readonly string[];
    hasMoreMachines: boolean;
    allOffline: boolean;
  }>, [signature]);
}

type ActivityMachineFact = Readonly<{
  name: string;
  recipient: boolean;
  guardOn: boolean | null;
}>;

/** Each machine's name, custody and whether any automatic rule is on, from the machine list owner. */
export function useActivityMachineFacts(
  serverId: string,
  machineIds: readonly string[],
): readonly ActivityMachineFact[] {
  const targets = React.useMemo(() => machineIds.map(machineId => ({ serverId, machineId })), [machineIds, serverId]);
  const machines = useServerScopedMachineRecords(targets);
  const names = useMachineListForServer(serverId, machineIds.length > 0, true, 'name');
  const retainedFactsRef = React.useRef<readonly ActivityMachineFact[] | undefined>(undefined);
  return React.useMemo(() => {
    const next = machineIds.map((machineId, index): ActivityMachineFact => {
      const machine = machines[index] ?? null;
      const policy = readSyncedMachineResourcesPolicy(machine);
      const guard = policy.status === 'ready' ? (policy.policy.guard ?? null) : null;
      return {
        name: machine ? getMachineDisplayName(machine, names ?? []) : machineId,
        recipient: machine ? !canManageMachine(machine) : false,
        guardOn: guard ? isMachineGuardOn(guard) : null,
      };
    });
    const retained = retainDeep(retainedFactsRef.current, next);
    retainedFactsRef.current = retained;
    return retained;
  }, [machineIds, machines, names]);
}

function OfflineActivityState(props: Readonly<{ serverId: string; machineId: string; machineName: string; testID: string }>) {
  const { serverId, machineId } = props;
  const targets = React.useMemo(() => [{ serverId, machineId }], [serverId, machineId]);
  const [machine] = useServerScopedMachineRecords(targets);
  const activity = useMachineActivity(machine);
  return <MachineWidgetState kind="offline" machineName={props.machineName}
    lastSeenAt={activity?.activeAt ?? null} testID={props.testID} />;
}

function startOfDay(at: number): number {
  const date = new Date(at);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function ActivityContent(
  props: Readonly<{
    size: WidgetSizeV1;
    target: MachineWidgetTarget | null;
    serverId: string;
    machineIds: readonly string[];
    hasMoreMachines: boolean;
    allOffline: boolean;
    readings: Readonly<Record<string, MachineActivityReading>>;
    testID: string;
  }>,
) {
  const { size, readings } = props;
  const single = props.target
    ? (readings[props.target.machineId] ?? null)
    : null;
  const open = useOpenMachinePage(
    props.target ??
      (props.machineIds[0]
        ? { serverId: props.serverId, machineId: props.machineIds[0] }
        : null),
  );
  const known = props.machineIds
    .map((id) => readings[id])
    .filter(
      (reading): reading is MachineActivityReading => reading !== undefined,
    );
  const answered = known.filter((reading) => reading.entries !== null);
  const heldTimes = known.flatMap(({ freshness }) =>
    freshness.kind === 'stale' || freshness.kind === 'offline' ? [freshness.at] : []);
  const heldAt = heldTimes.length > 0 ? Math.min(...heldTimes) : null;
  const freshness: MachineWidgetFreshness = single?.offline || props.allOffline
    ? { kind: 'offline', ...(heldAt !== null ? { heldAt } : {}) }
    : heldAt !== null ? { kind: 'stale', at: heldAt } : { kind: 'live' };
  useMachineWidgetFreshness(freshness, props.testID,
    !props.target && (props.hasMoreMachines || answered.length < props.machineIds.length)
      ? t('machines.widgets.body.activity.coverage', { answered: answered.length }) : null);
  const receipts = React.useMemo(() => {
    const all: ActivityReceipt[] = [];
    for (const machineId of props.machineIds) {
      const reading = readings[machineId];
      if (!reading) continue;
      for (const entry of reading.entries ?? []) {
        all.push({
          entry,
          target: { serverId: props.serverId, machineId },
          machineName: reading.name,
          place: props.target ? null : reading.name,
          readOnly: reading.offline,
          recipient: reading.recipient,
        });
      }
    }
    return all.sort((a, b) => b.entry.at - a.entry.at);
  }, [props.machineIds, props.serverId, props.target, readings]);

  if (single?.status === 'not_reported')
    return (
      <MachineWidgetState
        kind="not_reported"
        machineName={single.name}
        testID={props.testID}
      />
    );
  if (answered.length === 0) {
    if (props.allOffline)
      return <MachineWidgetState kind="offline" machineName={t('machines.widgets.body.activity.allMachines')} lastSeenAt={null} testID={props.testID} />;
    if (single?.offline)
      return (
        <OfflineActivityState
          serverId={props.serverId}
          machineId={props.target?.machineId ?? props.machineIds[0]!}
          machineName={single.name}
          testID={props.testID}
        />
      );
    const failed =
      known.length > 0 &&
      known.every(
        (reading) =>
          reading.status === 'error' ||
          reading.status === 'not_reported' ||
          reading.offline,
      );
    if (failed && known.some((reading) => reading.status === 'error')) {
      return (
        <MachineWidgetState
          kind="error"
          onRetry={() => {
            for (const reading of known) reading.retry();
          }}
          testID={props.testID}
        />
      );
    }
    if (!failed && props.machineIds.length > 0)
      return (
        <MachineWidgetState
          kind="loading"
          rows={Math.min(ROWS[size], 4)}
          testID={props.testID}
        />
      );
  }
  if (receipts.length === 0) {
    const allOff =
      known.length > 0 && known.every((reading) => reading.guardOn === false);
    return allOff ? (
      <MachineWidgetState
        kind="empty"
        testID={`${props.testID}.notSetUp`}
        title={t('machines.widgets.body.activity.notSetUpTitle')}
        reason={t('machines.widgets.body.activity.notSetUpBody')}
        {...(known.some((reading) => !reading.recipient)
          ? {
              action: {
                label: t('machines.widgets.body.activity.setUp'),
                onPress: () => open({ id: 'guard' }),
              },
            }
          : {})}
      />
    ) : (
      <MachineWidgetState
        kind="empty"
        testID={`${props.testID}.nothing`}
        title={t('machines.widgets.body.activity.emptyTitle')}
        reason={t('machines.widgets.body.activity.emptyBody')}
      />
    );
  }

  const today = startOfDay(Date.now());
  const todayCount = receipts.filter(
    (receipt) => receipt.entry.at >= today,
  ).length;
  const undoable = receipts.filter(
    (receipt) =>
      describeGuardActivityRow(receipt.entry).wayBack.some(isGuardRestoration),
  ).length;
  const week = t('machines.widgets.body.activity.week', {
    count: receipts.length,
    undoable,
  });
  const shown = receipts.slice(0, ROWS[size]);
  const openActivity = () => open({ id: 'guard', page: 'activity' });
  const list = (rows: readonly ActivityReceipt[]) => (
    <View accessibilityRole="list">
      {rows.map((receipt) => (
        <ActivityEntryRow
          key={`${receipt.target.machineId}:${receipt.entry.id}`}
          receipt={receipt}
          onOpen={openActivity}
        />
      ))}
    </View>
  );
  const latest = (
    <MachineWidgetSectionLabel
      label={t('machines.widgets.body.activity.latest')}
      meta={
        todayCount > 0
          ? t('machines.widgets.body.activity.today', { count: todayCount })
          : null
      }
    />
  );
  if (size === 'small')
    return (
      <MachineWidgetColumn testID={props.testID}>
        {latest}
        {list(shown)}
      </MachineWidgetColumn>
    );
  if (size === 'wide') {
    const half = Math.ceil(shown.length / 2);
    return (
      <MachineWidgetTwoColumns
        lead={<View testID={props.testID}>{list(shown.slice(0, half))}</View>}
        rest={list(shown.slice(half))}
      />
    );
  }
  if (size === 'medium') {
    return (
      <MachineWidgetColumn testID={props.testID}>
        {latest}
        {list(shown)}
        <Text style={styles.caption}>{week}</Text>
      </MachineWidgetColumn>
    );
  }
  if (size === 'full')
    return (
      <MachineWidgetColumn testID={props.testID}>
        {list(shown)}
      </MachineWidgetColumn>
    );
  if (size === 'tall') {
    return (
      <MachineWidgetColumn testID={props.testID}>
        {groupByDay(shown).map((group) => (
          <View key={group.dayStart} style={styles.day}>
            <MachineWidgetSectionLabel
              label={describeDay(group.dayStart, today)}
            />
            {list(group.receipts)}
          </View>
        ))}
        <Text style={styles.caption}>{week}</Text>
      </MachineWidgetColumn>
    );
  }
  return (
    <MachineWidgetColumn testID={props.testID}>
      {list(shown)}
      <Text
        style={styles.caption}
      >{`${week}. ${t('machines.widgets.body.activity.weekLong')}`}</Text>
    </MachineWidgetColumn>
  );
}

function groupByDay(
  receipts: readonly ActivityReceipt[],
): readonly Readonly<{
  dayStart: number;
  receipts: readonly ActivityReceipt[];
}>[] {
  const groups: { dayStart: number; receipts: ActivityReceipt[] }[] = [];
  for (const receipt of receipts) {
    const dayStart = startOfDay(receipt.entry.at);
    const last = groups[groups.length - 1];
    if (last && last.dayStart === dayStart) last.receipts.push(receipt);
    else groups.push({ dayStart, receipts: [receipt] });
  }
  return groups;
}

const ACTIVITY_WEEKDAY = Object.freeze({ weekday: 'long' } as const);

function describeDay(dayStart: number, today: number): string {
  if (dayStart === today) return t('machines.widgets.body.activity.todayGroup');
  if (dayStart === startOfDay(today - 1))
    return t('machines.widgets.body.activity.yesterdayGroup');
  return formatWithCachedDateTimeFormatter(dayStart, undefined, ACTIVITY_WEEKDAY);
}

/** One receipt through the one Activity row; its way back runs on its own machine (Resume, Start again, Undo). */
const ActivityEntryRow = React.memo(function ActivityEntryRow(
  props: Readonly<{ receipt: ActivityReceipt; onOpen: () => void }>,
) {
  const wayBack = useGuardWayBack(props.receipt.target);
  return (
    <MachineActivityRow
      entry={props.receipt.entry}
      machineName={props.receipt.machineName}
      pendingId={wayBack.pendingId}
      onWayBack={wayBack.run}
      readOnly={props.receipt.readOnly}
      recipient={props.receipt.recipient}
      onPress={props.onOpen}
      {...(props.receipt.place ? { place: props.receipt.place } : {})}
    />
  );
});

const styles = StyleSheet.create((theme) => ({
  caption: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
    marginTop: 'auto',
  },
  day: {
    gap: theme.space.s4,
  },
}));
