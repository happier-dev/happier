import { selectMachineFleet } from '@/sync/domains/machines/identity/filterVisibleMachines';
import React from 'react';
import { resolveMachineKindGlyph } from '@/components/machines/machineKindGlyph';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useMachineAgentsByMachine } from '@/agents/machineAgents/useMachineAgents';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useThisComputerMachineId } from '@/components/machines/add/useMachineAddPaths';
import { MachineAddWays } from '@/components/machines/add/MachineAddWays';
import type { MachineAttentionEntry } from '@/components/machines/attention/collectMachineAttention';
import { useMachineAttention } from '@/sync/domains/machines/resources/useMachineAttention';
import { MACHINE_CARD_METRICS_HEIGHT_PX, MachineCardBody } from '@/components/machines/index/MachineCardBody';
import { NearViewportWindow } from '@/components/widgets/NearViewportWindow';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import {
  machinePageHref,
  machinesIndexHref,
} from '@/components/machines/page/machinePageHref';
import type { MachinePageTabParams } from '@/components/machines/page/machinePageTabQuery';
import { useMachinesDoor } from '@/components/machines/page/machinesDoor';
import {
  describeMachineAttentionWord,
  describeMachineReasonDetail,
  resolveMachineReasonAction,
  selectAttentionSubjects,
  selectHeadlineReason,
} from '@/components/machines/summary/machineResourceSentences';
import { beginMachinePageTabIntent } from '@/components/machines/page/machinePageIntent';
import { mergeStableProcessOrder } from '@/components/machines/processes/processesPresentation';
import { reanimatedDisclosureMotion } from '@/components/ui/lists/ExpandableItem';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useMachineActivity } from '@/hooks/machine/useMachineActivity';
import { useWidgetFrameBodyCaption } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { MachineSummaryStrip } from '@/components/machines/summary/MachineSummaryStrip';
import { MACHINE_SUMMARY_METRICS, MACHINE_SUMMARY_STYLES, normalizeMachineSummaryMetrics, type MachineSummaryMetric, type MachineSummaryStyle, resolveMachineAttentionWordColor } from '@/components/machines/summary/machineSummaryStripModel';
import { useMachineSummarySettingValue } from '@/components/machines/summary/useMachineSummarySetting';
import {
  MachineWorkingCountsProvider,
  useMachineWorkingCount,
} from '@/components/machines/work/machineWorkingCounts';
import { MachineCliLogoRow } from '@/components/sessions/new/components/MachineCliLogoRow';
import { UPDATES_ROUTE } from '@/components/updates/updatesRoute';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CARD_GRID } from '@/components/ui/cardGrid/cardGridMetrics';
import { PAGE_ROW_TOUCH_MIN_HEIGHT_PX } from '@/components/ui/lists/pageRowMetrics';
import { CardGrid } from '@/components/ui/cardGrid/CardGrid';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { ITEM_COMPACT_MIN_HEIGHT_PX, resolveItemTextColumnInset } from '@/components/ui/lists/itemDensityMetrics';
import { Typography } from '@/constants/Typography';
import { HappierDisclosure, HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useMachineResourceLiveDemand } from '@/sync/domains/machines/resources/useMachineResourceLiveDemand';
import type { MachineResourceKey } from '@/sync/domains/machines/resources/machineRpc';
import { useMachineResourceSummary } from '@/sync/domains/machines/resources/useMachineResourceSummary';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useAccountInventoryDemand, useIsMachineListSettled, useMachineListStatusForServer, useMachineListForServer } from '@/sync/store/hooks';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getServerProfileById, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import type { ProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import { useHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { selectMachineCollectionMembership } from '@/components/settings/machines/collection/machineCollectionModel';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { useMachinesCapabilitySnapshots } from '@/updates/machineCapabilitySnapshots';
import { useMachineUpdateRuns } from '@/updates/machineUpdateRuns';
import { buildRemoteMachineUpdateFacts } from '@/updates/remoteCliUpdateItems';
import { useThisComputerCliUpdate } from '@/updates/useThisComputerCliUpdate';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';
import { describeMachineRuntimePresence, projectMachineManagedPresence } from '@/utils/sessions/machinePresenceLine';
import { resolveMachineFleetPresence, partitionMachineFleetPresence, type MachineFleetPresence } from '@/sync/domains/machines/reachability/machineReachability';
import { useMachinePresenceRows } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { formatLastSeen } from '@/utils/sessions/sessionUtils';
import { fireAndForget } from '@/utils/system/fireAndForget';

import {
  MachineWidgetColumn,
  MachineWidgetState,
  MachineWidgetTwoColumns,
  useMachineWidgetSize,
  type MachineWidgetBodyProps,
} from './machineWidgetKit';

/** Update states that ask the person to act (the Updates surface owns the action). */
const EMPTY_FLEET: Machine[] = [];
const NO_FLEET_ROWS: readonly FleetMachine[] = [];
const NO_METRICS: readonly MachineSummaryMetric[] = [];
const NO_ATTENTION_GROUPS: readonly Parameters<typeof useMachineAttention>[0][number][] = [];

const UNKNOWN_FLEET_PRESENCE: MachineFleetPresence = { member: false, online: null, reachability: 'unknown' };
const readFleetMachine = (row: FleetMachine) => row.machine;
const readFleetServerId = (row: FleetMachine) => row.serverId;
const readFleetKey = (row: FleetMachine) => row.key;

const UPDATE_WAITING = new Set(['available', 'required']);

export type FleetMachine = Readonly<{
  key: string;
  serverId: string;
  machine: Machine;
  name: string;
  online: boolean | null;
  fleetPresence: MachineFleetPresence;
  nativeWord?: string | null;
  thisComputer: boolean;
}>;

/**
 * The fleet's calm order (lab `FL` "Order"): this computer first, then by name, offline last. Machines that need
 * the person lead above it (`useFleetRowOrder`), so calm rows never reorder by state while the person looks.
 */
function compareFleetMachineNames(left: FleetMachine, right: FleetMachine): number {
  return Number(right.thisComputer) - Number(left.thisComputer) || left.name.localeCompare(right.name);
}

function placeOnlineFleetFirst(machines: readonly FleetMachine[]): readonly FleetMachine[] {
  const online: FleetMachine[] = [];
  const rest: FleetMachine[] = [];
  for (const machine of machines) (machine.online ? online : rest).push(machine);
  return rest.length === 0 || online.length === 0 ? machines : online.concat(rest);
}

export function orderFleetMachines(machines: readonly FleetMachine[]): readonly FleetMachine[] {
  return placeOnlineFleetFirst([...machines].sort(compareFleetMachineNames));
}

/** The widget's own style and metrics, defaulting to the device's Machine summary setting (R8). */
export function resolveFleetPresentation(
  input: Readonly<Record<string, unknown>>,
  device: Readonly<{
    style: MachineSummaryStyle;
    metrics: readonly MachineSummaryMetric[];
  }>,
) {
  const style =
    typeof input.style === 'string' &&
    (MACHINE_SUMMARY_STYLES as readonly string[]).includes(input.style)
      ? (input.style as MachineSummaryStyle)
      : device.style;
  const metrics = Array.isArray(input.metrics)
    ? normalizeMachineSummaryMetrics(
        input.metrics.filter(
          (metric): metric is MachineSummaryMetric =>
            typeof metric === 'string' &&
            (MACHINE_SUMMARY_METRICS as readonly string[]).includes(metric),
        ),
      )
    : device.metrics;
  return { style, metrics };
}

/**
 * Machines (lab `rw` FL, AGW-20): the Home's machines as a widget — the one Home machine summary. A machine
 * that needs the person is the Machines page's needs-you block (reason in tone, its detail, one action); a calm
 * machine is its name with the summary strip; offline is one quiet line, last. Large is every machine's card
 * (the All machines card body) with its agents and a waiting update.
 */
export function MachineFleetWidget(props: MachineWidgetBodyProps) {
  return (
    <MachineWorkingCountsProvider>
      <FleetBody {...props} />
    </MachineWorkingCountsProvider>
  );
}

/**
 * This Home's fleet as the Machines widget reads it: every visible machine in its held order, which of
 * them need the person, and whether the machine list has arrived. The widget and any page that
 * summarises the fleet (Settings › Overview) read this one model.
 */
export function useMachineFleetModel(owningServerId?: string, readAttention = true) {
  const explicitServerId = owningServerId?.trim();
  const activeServer = useActiveServerSnapshot(!explicitServerId);
  const serverId = resolveServerProfileScopeIdForIdentifier(explicitServerId || activeServer.serverId);
  const homeLabel = useHomeDisplayLabel(getServerProfileById(serverId));
  const identity = useServerCredentialAccountScopeBinding(serverId);
  const accountScope = identity.resolution.kind === 'bound' ? identity.resolution.scope : null;
  const language = usePreferredLanguage();
  const allMachines = useMachineListForServer(serverId, true, true, 'fleet') ?? EMPTY_FLEET;
  // App data can arrive before this Home's machine list: until the list has been read, an empty fleet
  // means "still reading", never "no machines" (the same readiness owner as the Setup checklist).
  const machineListSettled = useIsMachineListSettled(serverId);
  const machineListStatus = useMachineListStatusForServer(serverId);
  // The fleet draws the active Home's roster: a launch to a surface showing it (Settings Overview, the widget)
  // reads the roster with it instead of after the destination paints (`useAccountInventoryDemand`).
  const presented = useLayoutPresentationActive();
  useAccountInventoryDemand(['machines'], presented && !explicitServerId);
  const managedServerIds = React.useMemo(() => serverId ? [serverId] : [], [serverId]);
  const managed = useManagedMachineInventory(managedServerIds, undefined, undefined, true);
  const managedMachines = managed.machinesByServerId[serverId];
  const membership = React.useMemo(() => managed.firstAnswerPending ? null
    : selectMachineCollectionMembership(allMachines, managedMachines), [allMachines, managedMachines, managed.firstAnswerPending]);
  const enrolled = React.useMemo(() => membership ? selectMachineFleet(membership.currentEnrolled) : EMPTY_FLEET, [membership]);
  const settled = machineListSettled && !managed.firstAnswerPending;
  const status = managed.firstAnswerPending && machineListStatus === 'idle' ? 'loading' : machineListStatus;
  const refresh = React.useCallback(() => {
    fireAndForget(sync.refreshMachines({ serverId }), { tag: 'MachineFleet.refresh' });
  }, [serverId]);
  const thisComputerMachineId = useThisComputerMachineId();
  const rows = React.useMemo<readonly FleetMachine[]>(() => {
    const names = resolveMachineDisplayNames(enrolled);
    return orderFleetMachines(enrolled.map(machine => ({ key: JSON.stringify([serverId, machine.id]), serverId, machine,
      name: names.get(machine.id) ?? machine.id, fleetPresence: UNKNOWN_FLEET_PRESENCE, online: null,
      thisComputer: machine.id === thisComputerMachineId })));
  }, [enrolled, language, serverId, thisComputerMachineId]);
  const readPresence = React.useCallback((row: FleetMachine, nowMs: number, resolveScopeId: ProfileScopeResolver): FleetMachine => {
    const fleetPresence = resolveMachineFleetPresence(accountScope, row.machine, nowMs, resolveScopeId);
    const managedPresence = projectMachineManagedPresence(row.machine, membership?.managedByMachineId.get(row.machine.id));
    const nativeWord = managedPresence && describeMachineRuntimePresence(
      row.machine, nowMs, managedPresence, accountScope, fleetPresence.reachability,
    ).nativeWord;
    return row.fleetPresence.member === fleetPresence.member && row.fleetPresence.reachability === fleetPresence.reachability
      && row.nativeWord === nativeWord ? row : { ...row, fleetPresence, online: fleetPresence.online, nativeWord };
  }, [accountScope, membership]);
  const presenceRows = useMachinePresenceRows(rows, readFleetMachine, readFleetServerId, readFleetKey, readPresence);
  const fleet = React.useMemo(() => placeOnlineFleetFirst(presenceRows), [presenceRows]);
  const attentionGroups = React.useMemo(() => readAttention ? [{ serverId, accountScope, serverName: '', status,
    machines: enrolled }] : NO_ATTENTION_GROUPS, [accountScope, enrolled, readAttention, serverId, status]);
  const attention = useMachineAttention(attentionGroups, 'reasons');
  const needs = React.useMemo(() => selectAttentionSubjects(attention.entries), [attention.entries]);
  const needsByKey = React.useMemo(() => new Map(needs.map((entry) => [entry.key, entry])), [needs]);
  const presence = React.useMemo(() => partitionMachineFleetPresence(fleet, entry => entry.fleetPresence), [fleet]);
  // How many machines report resources and are online: the Overview summary owner's inputs (`describeFleetDescription`).
  return { serverId, homeLabel, status, settled, refresh, fleet, machineCount: membership?.count ?? 0, presence, needs, needsByKey,
    reportingCount: attention.reportingCount, onlineCount: attention.onlineCount };
}

function FleetBody(props: MachineWidgetBodyProps) {
  const size = useMachineWidgetSize();
  // The widget reads every machine, so its frame says so where a bound one names its machine (lab rw H).
  useWidgetFrameBodyCaption(t('machines.widgets.body.activity.allMachines'));
  const { style: deviceStyle, metrics: deviceMetrics } = useMachineSummarySettingValue();
  const { style, metrics } = React.useMemo(() => resolveFleetPresentation(props.input, { style: deviceStyle, metrics: deviceMetrics }),
    [props.input, deviceStyle, deviceMetrics]);
  const { serverId, status, settled: machineListSettled, refresh, fleet, needs, needsByKey } = useMachineFleetModel(props.serverId, size !== 'large');
  const [rowReasons] = React.useState(() => createFleetRowReasons(needsByKey));
  React.useLayoutEffect(() => rowReasons.update(needsByKey), [rowReasons, needsByKey]);
  const rowFleet = size === 'large' ? NO_FLEET_ROWS : fleet;
  const order = useFleetRowOrder(rowFleet, needs);
  const ordered = React.useMemo(() => {
    const byKey = new Map(rowFleet.map((entry) => [entry.key, entry]));
    return order.flatMap((key) => (byKey.get(key) ? [byKey.get(key)!] : []));
  }, [rowFleet, order]);
  const hasFleetRows = fleet.length > 1;
  const showMetrics = hasFleetRows && metrics.length > 0 && size !== 'small';
  const listed = hasFleetRows && (size === 'small' || size === 'wide');
  const listedRows = React.useMemo(() => listed ? selectListedFleetRows(ordered, needsByKey, needs.length) : NO_FLEET_ROWS,
    [listed, ordered, needsByKey, needs.length]);
  const { offline } = React.useMemo(() => partitionMachineFleetPresence(ordered, entry => entry.fleetPresence), [ordered]);
  const online = React.useMemo(() => ordered.filter(entry => entry.online !== false), [ordered]);
  // Wide displays a selected subset. The other meter-bearing sizes show every online Machine.
  const meterRows = showMetrics ? (size === 'wide' ? listedRows : fleet) : NO_FLEET_ROWS;
  useMachineResourceLiveDemand(useFleetMeterKeys(serverId, meterRows), { detail: 'summary' });
  const door = useMachinesDoor();
  const router = useRouter();
  const openMachine = React.useCallback((target: Readonly<{ serverId: string; machineId: string }>, tab?: MachinePageTabParams | null) => {
    const result = runGuardedNavigation(() => router.push(machinePageHref({ door, target, ...(tab ? { tab } : {}) }) as never));
    if (result !== true) fireAndForget(result, { tag: 'MachineFleetWidget.open' });
  }, [door, router]);
  const openIndex = React.useCallback(() => {
    const result = runGuardedNavigation(() => router.push(machinesIndexHref(door) as never));
    if (result !== true) fireAndForget(result, { tag: 'MachineFleetWidget.index' });
  }, [door, router]);

  if (fleet.length === 0 && (status === 'error' || status === 'signedOut')) {
    return <MachineWidgetState kind="error" onRetry={refresh} testID={props.testID} />;
  }
  if (fleet.length === 0 && !machineListSettled) {
    return <MachineWidgetState kind="loading" testID={props.testID} />;
  }
  const freshness = status === 'error' || status === 'signedOut' || status === 'loading' ? (
    <SurfaceFreshnessLine testID={`${props.testID}.freshness`} busy={status === 'loading'}
      reason={t(status === 'loading' ? 'machines.widgets.body.common.loading' : 'machines.widgets.body.common.readFailed')}
      action={status === 'loading' ? undefined : { label: t('common.retry'), onPress: refresh }} />
  ) : null;
  // No machine yet (58d AF1): the empty state is the ways to add one, each opening the one Add chooser.
  if (fleet.length === 0) return <MachineAddWays serverId={serverId} testIDPrefix={props.testID} />;
  // With one machine, Vitals says it all: this widget invites a second one instead of a list of one (lab FL).
  if (!hasFleetRows) {
    return <>{freshness}<MachineWidgetState kind="empty" title={t('machines.widgets.body.fleet.oneMachineTitle')}
      reason={t('machines.widgets.body.fleet.oneMachineBody')} action={{ label: t('machines.widgets.body.fleet.addMachine'), onPress: openIndex }}
      testID={props.testID} /></>;
  }
  if (size === 'large') return <>{freshness}<FleetCards fleet={fleet} serverId={serverId} style={style} metrics={metrics} openMachine={openMachine} testID={props.testID} /></>;
  const row = (entry: FleetMachine, compact: boolean) => (
    <FleetMachineRow key={entry.key} entry={entry} need={needsByKey.get(entry.key) ?? null} compact={compact} style={style}
      metrics={compact ? NO_METRICS : metrics} onOpen={openMachine} testID={`${props.testID}.machine.${entry.machine.id}`} />
  );
  const rows = (list: readonly FleetMachine[], compact: boolean) => list.length === 0 ? null : (
    <ItemGroup header="none" surface="none" density="compact">{list.map((entry) => row(entry, compact))}</ItemGroup>
  );
  if (size === 'small' || size === 'wide') {
    // Small sizes list only who needs the person (in a word); calm and offline collapse into one line.
    const calm = online.filter(entry => entry.online && !needsByKey.has(entry.key));
    const rest = describeRest(needs.length > 0 ? calm : calm.slice(2), offline, needs.length);
    // Wide has two columns of room: the blocks stand side by side, as the card's two halves (lab FL Wide).
    const half = Math.ceil(listedRows.length / 2);
    const body = size === 'wide' && listedRows.length > 1
      ? <MachineWidgetTwoColumns lead={rows(listedRows.slice(0, half), false)} rest={rows(listedRows.slice(half), false)} />
      : rows(listedRows, size === 'small');
    // With no rows, the state occupies the whole body.
    if (!body && rest) return <>{freshness}<MachineWidgetState kind="unavailable" title={rest} testID={props.testID} /></>;
    return (
      <MachineWidgetColumn testID={props.testID}>
        {freshness}
        {body}
        {rest ? <Text testID={`${props.testID}.rest`} numberOfLines={2} style={styles.rest}>{rest}</Text> : null}
      </MachineWidgetColumn>
    );
  }
  // Medium and up: every online machine in one held order; a machine that needs the person opens its block in
  // place, and when it recovers the block folds back into its calm row (lab rw FL "Order", MO).
  // Medium and Full are two rows high: offline machines are one quiet line at the end ("studio is offline",
  // "8 are offline", lab FL Medium), so a long offline list never runs past the card. Tall lists them.
  if (online.length === 0 && size !== 'tall') {
    const offlineLine = describeRest([], offline, 0);
    if (offlineLine) return <>{freshness}<MachineWidgetState kind="unavailable" title={offlineLine} testID={props.testID} /></>;
  }
  return (
    <MachineWidgetColumn testID={props.testID}>
      {freshness}
      <FleetWindowedRows size={size} online={online} offline={offline} reasons={rowReasons} style={style}
        metrics={metrics} onOpen={openMachine} testID={props.testID} />
    </MachineWidgetColumn>
  );
}

/** Attention already owns the reasons. Publish their row changes to the bodies inside the window. */
function createFleetRowReasons(initial: ReadonlyMap<string, MachineAttentionEntry>) {
  let current = initial;
  const listeners = new Map<string, () => void>();
  return {
    get: (key: string) => current.get(key) ?? null,
    subscribe(key: string, listener: () => void) {
      listeners.set(key, listener);
      return () => { if (listeners.get(key) === listener) listeners.delete(key); };
    },
    update(next: typeof initial) {
      if (current === next) return;
      const previous = current;
      current = next;
      for (const [key, listener] of listeners) {
        if (previous.get(key) !== next.get(key)) listener();
      }
    },
  };
}

type FleetRowPresentation = Readonly<{
  style: MachineSummaryStyle;
  metrics: readonly MachineSummaryMetric[];
  onOpen: (target: Readonly<{ serverId: string; machineId: string }>, tab?: MachinePageTabParams | null) => void;
  testID: string;
}>;

const FleetWindowedRows = React.memo(function FleetWindowedRows(
  props: FleetRowPresentation & Readonly<{
    size: 'medium' | 'full' | 'tall';
    online: readonly FleetMachine[];
    offline: readonly FleetMachine[];
    reasons: ReturnType<typeof createFleetRowReasons>;
  }>,
) {
  usePreferredLanguage();
  const { size, online, offline, ...presentation } = props;
  const rows = (list: readonly FleetMachine[], start = 0) => list.length === 0 ? null : (
    <ItemGroup header="none" surface="none" density="compact">
      {list.map((entry, index) => {
        const estimatedTop = (start + index) * ITEM_COMPACT_MIN_HEIGHT_PX;
        return (
          <NearViewportWindow key={entry.key} id={`${entry.key}:${estimatedTop}`} testID={`${props.testID}.row-window.${entry.machine.id}`}
            pinned={false} estimatedTop={estimatedTop} estimatedHeight={ITEM_COMPACT_MIN_HEIGHT_PX}>
            <FleetWindowedRowContent {...presentation} entry={entry} testID={`${props.testID}.machine.${entry.machine.id}`} />
          </NearViewportWindow>
        );
      })}
    </ItemGroup>
  );
  const offlineLine = size === 'tall' ? null : describeRest([], offline, online.length);
  const half = Math.ceil(online.length / 2);
  return (
    <>
      {size === 'full' ? <MachineWidgetTwoColumns lead={rows(online.slice(0, half))} rest={rows(online.slice(half))} /> : rows(online)}
      {offlineLine ? <Text testID={`${props.testID}.rest`} numberOfLines={2} style={styles.rest}>{offlineLine}</Text> : null}
      {size === 'tall' && offline.length > 0 ? (
        <>
          <Text style={styles.label}>{describeFleetUnreachable(offline, count => t('machines.widgets.body.fleet.offlineGroup', { count }), false)}</Text>
          {rows(offline, online.length)}
        </>
      ) : null}
    </>
  );
});

const FleetWindowedRowContent = React.memo(function FleetWindowedRowContent(
  { reasons, ...props }: FleetRowPresentation & Readonly<{
    entry: FleetMachine;
    reasons: ReturnType<typeof createFleetRowReasons>;
  }>,
) {
  const key = props.entry.key;
  const subscribe = React.useCallback((listener: () => void) => reasons.subscribe(key, listener), [reasons, key]);
  const get = React.useCallback(() => reasons.get(key), [reasons, key]);
  const need = React.useSyncExternalStore(subscribe, get, get);
  return React.createElement(FleetMachineRow, { ...props, need, compact: false });
});

/** A meter's demand follows qualified, online membership, independent of row order or content. */
function useFleetMeterKeys(serverId: string, rows: readonly FleetMachine[]): readonly MachineResourceKey[] {
  const held = React.useRef<{ serverId: string; keys: readonly MachineResourceKey[]; byId: ReadonlyMap<string, MachineResourceKey> } | null>(null);
  return React.useMemo(() => {
    const onlineIds = new Set<string>();
    for (const row of rows) if (row.online) onlineIds.add(row.machine.id);
    const previous = held.current;
    if (previous?.serverId === serverId && previous.keys.length === onlineIds.size
      && previous.keys.every(key => onlineIds.has(key.machineId))) return previous.keys;
    const previousById = previous?.serverId === serverId ? previous.byId : undefined;
    const keys = Array.from(onlineIds, machineId => previousById?.get(machineId) ?? { serverId, machineId });
    held.current = { serverId, keys, byId: new Map(keys.map(key => [key.machineId, key])) };
    return keys;
  }, [serverId, rows]);
}

/** Small and Wide list only who needs the person, or else the first two calm (then unknown) machines. */
function selectListedFleetRows(ordered: readonly FleetMachine[], needsByKey: ReadonlyMap<string, unknown>, needCount: number): readonly FleetMachine[] {
  if (needCount > 0) return ordered.filter((entry) => needsByKey.has(entry.key));
  const calm = ordered.filter((entry) => entry.online && !needsByKey.has(entry.key));
  const { unknown } = partitionMachineFleetPresence(ordered, entry => entry.fleetPresence);
  return [...calm, ...unknown].slice(0, 2);
}

/**
 * The rows' order, held while the person looks (lab FL "Order"): worst first, then calm with this computer
 * first, offline last. Machines that need the person always lead, even when that fact arrives after the rows;
 * a machine that recovers keeps its place, and a new machine joins the end.
 */
function useFleetRowOrder(fleet: readonly FleetMachine[], needs: readonly MachineAttentionEntry[]): readonly string[] {
  const held = React.useRef<readonly string[]>([]);
  const needKeys = React.useRef<readonly string[]>([]);
  if (needs.length !== needKeys.current.length || needs.some((entry, index) => entry.key !== needKeys.current[index])) {
    needKeys.current = needs.map(entry => entry.key);
  }
  const ranked = needKeys.current;
  return React.useMemo(() => {
    const needing = new Set(ranked);
    const fresh = fleet.filter((entry) => !needing.has(entry.key)).map((entry) => entry.key);
    const next = [...ranked, ...mergeStableProcessOrder(held.current.filter((key) => !needing.has(key)), fresh)];
    if (next.length !== held.current.length || next.some((key, index) => key !== held.current[index])) held.current = next;
    return held.current;
  }, [fleet, ranked]);
}

/** "4 others are calm · studio is offline": the machines a small size does not list, in one quiet line. */
export function describeRest(calm: readonly FleetMachine[], offline: readonly FleetMachine[], listed: number): string | null {
  const parts: string[] = [];
  if (calm.length > 0) parts.push(listed > 0 ? t('machines.widgets.body.fleet.othersCalm', { count: calm.length }) : t('machines.widgets.body.fleet.allCalm', { count: calm.length }));
  const unreachable = describeFleetUnreachable(offline, (count, name) => count === 1
    ? t('machines.widgets.body.fleet.oneOffline', { machine: name })
    : parts.length > 0 ? t('machines.widgets.body.fleet.manyOffline', { count }) : t('allMachines.offlineHidden', { count }), true);
  if (unreachable) parts.push(unreachable);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** Keep the existing folded line while counting Machines under their own status words. */
function describeFleetUnreachable(
  entries: readonly FleetMachine[],
  formatOffline: (count: number, name: string) => string,
  showSingleName: boolean,
): string {
  const groups = new Map<string | null, { name: string; count: number }>();
  for (const entry of entries) {
    const word = entry.nativeWord ?? null;
    const group = groups.get(word);
    if (group) group.count += 1;
    else groups.set(word, { name: entry.name, count: 1 });
  }
  return Array.from(groups, ([word, { name, count }]) => word === null ? formatOffline(count, name)
    : showSingleName && count === 1 ? `${name} · ${word}` : `${word} · ${count}`).join(' · ');
}

/**
 * One machine: its mark, name, what it is doing and its strip (row-local reads). A machine that needs the person
 * opens its block in place — the reason in tone, one line of detail, its one action — through the shared
 * disclosure (height + opacity, instant under reduced motion); recovering folds it back, nothing else moves.
 * `compact` (Small) says only the reason, in a word, at the row's end.
 */
const FleetMachineRow = React.memo(function FleetMachineRow(props: FleetRowPresentation & Readonly<{
  entry: FleetMachine;
  need: MachineAttentionEntry | null;
  compact: boolean;
}>) {
  const { theme } = useUnistyles();
  const reducedMotion = useReducedMotionPreference();
  const { entry, need } = props;
  const activity = useMachineActivity(entry.online === false ? entry.machine : null);
  const target = React.useMemo(() => ({ serverId: entry.serverId, machineId: entry.machine.id }), [entry.machine.id, entry.serverId]);
  const working = useMachineWorkingCount(target, entry.online === true);
  const reason = need ? selectHeadlineReason(need.attention) : null;
  const tone = reason ? resolveMachineAttentionWordColor(theme.colors) : null;
  const word = reason ? describeMachineAttentionWord(reason) : null;
  const subtitle = entry.nativeWord ?? (entry.online === null ? t('common.unknown') : !entry.online
    ? t('settingsOverview.machineLastSeen', { lastSeen: formatLastSeen(activity?.activeAt ?? 0) })
    : working > 0 ? t('machineDetailPage.work.working', { count: working }) : t('machineDetailPage.work.none'));
  const strip = entry.online && props.metrics.length > 0
    ? <FleetMeters target={target} style={props.style} metrics={props.metrics} layout="under" testID={`${props.testID}.strip`} />
    : undefined;
  const doing = entry.online && !props.compact
    ? <Text numberOfLines={1} style={styles.doing}>{subtitle}</Text>
    : undefined;
  const header = (
    <Item testID={props.testID} title={entry.name} titleEllipsizeMode="middle" subtitle={doing ? undefined : subtitle} titleAccessory={doing}
      icon={<Icon name={resolveMachineKindGlyph({ isThisComputer: entry.thisComputer, platform: entry.machine.metadata?.platform })} color={entry.online ? theme.colors.text.secondary : theme.colors.text.tertiary} />}
      onPress={() => props.onOpen(target)} showChevron={false} accessoryLayout="adaptive"
      {...(word ? { accessibilityLabel: `${entry.name}, ${word}` } : {})}
      rightElement={props.compact && word && tone ? <Text numberOfLines={1} style={[styles.word, { color: tone }]}>{word}</Text> : strip} />
  );
  if (props.compact) return header;
  const action = reason ? resolveMachineReasonAction(reason) : null;
  return (
    <HappierDisclosure expanded={reason !== null} onExpandedChange={noop} header={header} showDivider={false}
      reducedMotion={reducedMotion} motion={reanimatedDisclosureMotion} testID={`${props.testID}.fold`}>
      {reason && word && tone ? (
        <View testID={`${props.testID}.need`} style={styles.need}>
          <Text numberOfLines={1} style={[styles.word, { color: tone }]} accessibilityLiveRegion="polite">{word}</Text>
          <Text numberOfLines={2} style={styles.rest}>{describeMachineReasonDetail(reason, Date.now())}</Text>
          {action && need ? (
            <View style={styles.needAction}>
              <RoundButton testID={`${props.testID}.action`} size="small" display="secondary" title={action.label}
                onPress={() => { beginMachinePageTabIntent(need, action.tab); props.onOpen(target, action.tab); }} />
            </View>
          ) : null}
        </View>
      ) : null}
    </HappierDisclosure>
  );
});

function noop(): void {}

/**
 * Large (AGW-20, plan 10 D2 default): every machine's card — the All machines card body with its metric tiles,
 * the agents an earlier detect found while it is online, and an Update action when one is waiting. Nothing is
 * asked of a machine: the agents are the last cached answer.
 */
const FleetCards = React.memo(function FleetCards(
  props: Readonly<{
    fleet: readonly FleetMachine[];
    serverId: string;
    style: MachineSummaryStyle;
    metrics: readonly MachineSummaryMetric[];
    openMachine: (target: Readonly<{ serverId: string; machineId: string }>) => void;
    testID: string;
  }>,
) {
  const [columns, setColumns] = React.useState(1);
  const thisComputer = useThisComputerCliUpdate();
  const identity = useServerCredentialAccountScopeBinding(props.serverId);
  const accountScope = identity.resolution.kind === 'bound' ? identity.resolution.scope : null;
  const runs = useMachineUpdateRuns(props.serverId);
  const estimatedHeight = PAGE_ROW_TOUCH_MIN_HEIGHT_PX + (props.metrics.length ? MACHINE_CARD_METRICS_HEIGHT_PX : 0);
  return (
    <View testID={props.testID}>
      <CardGrid testID={`${props.testID}.cards`} onColumnCountChange={setColumns}>
        {props.fleet.map((entry, index) => {
          const estimatedTop = Math.floor(index / columns) * (estimatedHeight + CARD_GRID.gapPx);
          return (
            <View key={entry.key} style={styles.card}>
              <NearViewportWindow id={`${entry.key}:${estimatedTop}`} testID={`${props.testID}.card-window.${entry.machine.id}`}
                pinned={false} estimatedTop={estimatedTop} estimatedHeight={estimatedHeight}>
                <FleetMachineCard
                  entry={entry} style={props.style} metrics={props.metrics} openMachine={props.openMachine}
                  updateRuns={runs} accountScope={accountScope} thisComputerId={thisComputer.machineId}
                  testID={`${props.testID}.card.${entry.machine.id}`}
                />
              </NearViewportWindow>
            </View>
          );
        })}
      </CardGrid>
    </View>
  );
});

const FleetMachineCard = React.memo(function FleetMachineCard(
  props: Readonly<{
    entry: FleetMachine;
    style: MachineSummaryStyle;
    metrics: readonly MachineSummaryMetric[];
    updateRuns: ReturnType<typeof useMachineUpdateRuns>;
    accountScope: Parameters<typeof buildRemoteMachineUpdateFacts>[4];
    thisComputerId: string | null;
    openMachine: (target: Readonly<{ serverId: string; machineId: string }>) => void;
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  const router = useRouter();
  const { entry } = props;
  const activity = useMachineActivity(entry.online === false ? entry.machine : null);
  const target = React.useMemo(() => ({ serverId: entry.serverId, machineId: entry.machine.id }), [entry.serverId, entry.machine.id]);
  const onOpen = React.useCallback(() => props.openMachine(target), [props.openMachine, target]);
  const machineIds = React.useMemo(() => [target.machineId], [target]);
  const snapshots = useMachinesCapabilitySnapshots(target.serverId, machineIds, props.accountScope?.accountId);
  const hasUpdate = React.useMemo(() => buildRemoteMachineUpdateFacts(
    [entry.machine], props.thisComputerId, props.updateRuns, snapshots, props.accountScope,
  ).some(facts => UPDATE_WAITING.has(facts.cliItem.state)),
  [entry.machine, props.thisComputerId, props.updateRuns, snapshots, props.accountScope]);
  const working = useMachineWorkingCount(target);
  const line = (props.metrics.length === 0 ? entry.nativeWord : null) ?? (entry.online === null ? t('common.unknown') : entry.online
    ? t('systemStatus.machine.online')
    : t('settingsOverview.machineLastSeen', {
        lastSeen: formatLastSeen(activity?.activeAt ?? 0),
      }));
  const tiles = props.metrics.length === 0 ? undefined : entry.online
    ? <FleetMeters target={target} style={props.style} metrics={props.metrics} layout="tiles" />
    : <Text numberOfLines={2} style={styles.cardQuiet}>{entry.online === null
      ? t('common.unknown') : entry.nativeWord ?? t('machines.widgets.body.common.offline')}</Text>;
  const workingLabel = working > 0 ? t('machineDetailPage.work.working', { count: working }) : t('machineDetailPage.work.none');
  const facts = entry.online ? <FleetCardAgents target={target} testID={props.testID} fallback={workingLabel} /> : workingLabel;
  return (
    <WidgetFrame
      testID={props.testID}
      frameStyle="card"
      placement="home"
      bodyHeight="content"
      onOpen={onOpen}
      accessibilityLabel={t('machines.widgets.body.fleet.openMachine', { machine: entry.name })}
      title={entry.name}
      source={[entry.thisComputer ? t('settingsMachines.thisComputerTitle') : null, line].filter(Boolean).join(' · ')}
      sourcePlacement="below"
      mark={<Icon
        name={resolveMachineKindGlyph({ isThisComputer: entry.thisComputer, platform: entry.machine.metadata?.platform })}
        size={20}
        color={entry.online ? theme.colors.text.secondary : theme.colors.text.tertiary}
      />}
      body={{ kind: 'content', children: <MachineCardBody tiles={tiles} /> }}
      facts={facts}
      menu={hasUpdate ? (
          <RoundButton
            testID={`${props.testID}.update`}
            size="small"
            display="secondary"
            title={t('settingsOverview.update')}
            onPress={() => router.push(UPDATES_ROUTE as never)}
          />
      ) : null}
    />
  );
});

const FleetCardAgents = React.memo(function FleetCardAgents(props: Readonly<{
  target: Readonly<{ machineId: string; serverId: string }>; testID: string; fallback: string;
}>) {
  const { machineId, serverId } = props.target;
  const machineIds = React.useMemo(() => [machineId], [machineId]);
  const agents = useMachineAgentsByMachine({ serverId, machineIds, load: false }).get(machineId)?.agents;
  const installed = React.useMemo(() => agents?.filter(agent => agent.installed), [agents]);
  return installed?.length ? <MachineCliLogoRow testID={`${props.testID}.agents`} agents={installed} /> : props.fallback;
});

const FleetMeters = React.memo(function FleetMeters(props: Readonly<{
  target: MachineResourceKey;
  style: MachineSummaryStyle;
  metrics: readonly MachineSummaryMetric[];
  layout: 'under' | 'tiles';
  testID?: string;
}>) {
  const availability = useMachineResourceSummary(props.target);
  if (availability?.kind === 'not_reported') return props.layout === 'tiles'
    ? <Text numberOfLines={2} style={styles.cardQuiet}>{t('machineSummary.olderHappier')}</Text> : null;
  return <MachineSummaryStrip availability={availability} style={props.style} metrics={props.metrics} layout={props.layout} testID={props.testID} />;
});

const styles = StyleSheet.create((theme) => ({
  word: {
    ...Typography.variant('meta'),
    ...Typography.default('semiBold'),
  },
  // The block reads under the name: its left edge is the rows' title column.
  need: {
    paddingLeft: resolveItemTextColumnInset('compact'),
    paddingBottom: theme.space.s8,
    gap: theme.space.s2,
  },
  doing: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
  },
  needAction: {
    flexDirection: 'row',
    marginTop: theme.space.s6,
  },
  rest: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
  label: {
    ...Typography.variant('meta'),
    ...Typography.default('semiBold'),
    color: theme.colors.text.secondary,
    marginTop: theme.space.s4,
  },
  card: {
    flex: 1,
  },
  cardQuiet: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    paddingHorizontal: theme.space.s16,
  },
}));

