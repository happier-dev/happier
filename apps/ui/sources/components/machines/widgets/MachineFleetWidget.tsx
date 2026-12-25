import { selectMachineFleet } from '@/sync/domains/machines/identity/filterVisibleMachines';
import React from 'react';
import { resolveMachineKindGlyph } from '@/components/machines/machineKindGlyph';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useMachineAgentsByMachine } from '@/agents/machineAgents/useMachineAgents';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useThisComputerMachineId } from '@/components/machines/add/useMachineAddPaths';
import { resolveMachineStartStep, useMachineStartStepPresentation, type MachineStartStep } from '@/components/machines/add/machineStartStep';
import { MachineAddWays } from '@/components/machines/add/MachineAddWays';
import type { MachineAttentionEntry } from '@/components/machines/attention/collectMachineAttention';
import {
  useMachineAttentionRow, useMachineAttentionRowReader, type MachineAttentionRowReader,
} from '@/components/machines/attention/useMachineAttentionRow';
import { useMachineAttention } from '@/sync/domains/machines/resources/useMachineAttention';
import { MACHINE_CARD_METRICS_HEIGHT_PX, MachineCardBody } from '@/components/machines/index/MachineCardBody';
import { useHeldByInteraction } from '@/components/widgets/NearViewportWindow';
import { createNearViewportTracker } from '@/components/widgets/nearViewport';
import { WidgetDotStrip } from '@/components/widgets/frame/WidgetDotStrip';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import {
  machinePageHref,
  machinesIndexHref,
} from '@/components/machines/page/machinePageHref';
import type { MachinePageTabParams } from '@/components/machines/page/machinePageTabQuery';
import { useMachinesDoor } from '@/components/machines/page/machinesDoor';
import {
  describeFleetTitle,
  describeMachineAttentionWord,
  describeMachineReasonDetail,
  resolveMachineReasonAction,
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
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { CARD_GRID, resolveCardGridColumns } from '@/components/ui/cardGrid/cardGridMetrics';
import { useResolvedUiTextScale } from '@/components/ui/text/resolvedUiTextScale';
import { PAGE_ROW_TOUCH_MIN_HEIGHT_PX } from '@/components/ui/lists/pageRowMetrics';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { ITEM_COMPACT_MIN_HEIGHT_PX, resolveItemTextColumnInset } from '@/components/ui/lists/itemDensityMetrics';
import { Typography } from '@/constants/Typography';
import {
  PageCollectionVirtualizer, useOptionalPluginUiScrollActivityTracker,
  type CollectionVirtualizerRequest, type PageCollectionGeometry,
} from '@happier-dev/plugin-ui/advanced';
import { fitWidgetBodyRows, useWidgetPresentation } from '@happier-dev/plugin-ui';
import { HAPPIER_PAGE_METRICS, HAPPIER_PAGE_TEXT, HappierDisclosure } from '@happier-dev/plugin-ui/presentation';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useMachineResourceLiveDemand } from '@/sync/domains/machines/resources/useMachineResourceLiveDemand';
import type { MachineResourceKey } from '@/sync/domains/machines/resources/machineRpc';
import { useMachineResourceSummary } from '@/sync/domains/machines/resources/useMachineResourceSummary';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { isMachineSelectableForFleet } from '@/sync/domains/machines/administration/fleetUnion';
import { useAccountInventoryDemand, useIsMachineListSettled, useMachineFields, useMachineListStatusForServer, useMachineListForServer } from '@/sync/store/hooks';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getServerProfileById, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import type { ProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import { useHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { selectMachineCollectionMembership } from '@/components/settings/machines/collection/machineCollectionModel';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { WidgetMachineAddRecoveryContext } from '@/components/widgets/surface/WidgetMachineNotice';
import { useWidgetSummaryHeightPx, WidgetSummary } from '@/components/widgets/frame/WidgetSummary';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { useMachinesCapabilitySnapshots } from '@/updates/machineCapabilitySnapshots';
import { useMachineUpdateRun } from '@/updates/machineUpdateRuns';
import { buildRemoteMachineUpdateItem, hasRemoteMachineUpdateItems, readGuestCliFacts, remoteCliUpdateItemId } from '@/updates/remoteCliUpdateItems';
import { useHomeGuestCliFacts } from '@/updates/useHomeGuestCliFacts';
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
  MACHINE_WIDGET_COLUMN_GAP,
  MACHINE_WIDGET_COLUMN_MIN_WIDTH,
  fitsMachineWidgetTwoColumns,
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
/** The most machines a Small strip names; a half-width row holds three or four names, a full one more. */
const FLEET_STRIP_MAX = 8;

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
  return <FleetBody {...props} />;
}

/**
 * This Home's fleet as the Machines widget reads it: every visible machine in its held order, which of
 * them need the person, and whether the machine list has arrived. The widget and any page that
 * summarises the fleet (Settings › Overview) read this one model. While its surface is hidden it follows no
 * machine: it holds what it last showed and reads the current facts when shown again.
 */
export function useMachineFleetModel(owningServerId?: string, attentionDetails: 'none' | 'reasons' = 'reasons') {
  const explicitServerId = owningServerId?.trim();
  const activeServer = useActiveServerSnapshot(!explicitServerId);
  const serverId = resolveServerProfileScopeIdForIdentifier(explicitServerId || activeServer.serverId);
  const homeLabel = useHomeDisplayLabel(getServerProfileById(serverId));
  const identity = useServerCredentialAccountScopeBinding(serverId);
  const accountScope = identity.resolution.kind === 'bound' ? identity.resolution.scope : null;
  const language = usePreferredLanguage();
  const presented = useLayoutPresentationActive();
  const allMachines = useMachineListForServer(serverId, true, presented, 'fleet') ?? EMPTY_FLEET;
  // App data can arrive before this Home's machine list: until the list has been read, an empty fleet
  // means "still reading", never "no machines" (the same readiness owner as the Setup checklist).
  const machineListSettled = useIsMachineListSettled(presented ? serverId : null);
  const machineListStatus = useMachineListStatusForServer(presented ? serverId : '');
  // The fleet can request the live Account inventory even when its widget surface names that Home explicitly.
  // A fleet for another Home continues to use that Home's own scoped readers.
  useAccountInventoryDemand(['machines'], presented, explicitServerId ? accountScope : undefined);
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
    const managedPresence = projectMachineManagedPresence(row.machine, membership?.managedByMachineId.get(row.machine.id), row.name);
    const nativeWord = managedPresence && describeMachineRuntimePresence(
      row.machine, nowMs, managedPresence, accountScope, fleetPresence.reachability,
    ).nativeWord;
    return row.fleetPresence.member === fleetPresence.member && row.fleetPresence.reachability === fleetPresence.reachability
      && row.nativeWord === nativeWord ? row : { ...row, fleetPresence, online: fleetPresence.online, nativeWord };
  }, [accountScope, membership]);
  const presenceRows = useMachinePresenceRows(presented ? rows : NO_FLEET_ROWS, readFleetMachine, readFleetServerId, readFleetKey, readPresence);
  const fleet = React.useMemo(() => placeOnlineFleetFirst(presenceRows), [presenceRows]);
  const readAttention = presented && attentionDetails !== 'none';
  const attentionGroups = React.useMemo(() => readAttention ? [{ serverId, accountScope, serverName: '', status,
    machines: enrolled }] : NO_ATTENTION_GROUPS, [accountScope, enrolled, readAttention, serverId, status]);
  const attention = useMachineAttention(attentionGroups, 'reasons');
  const presence = React.useMemo(() => partitionMachineFleetPresence(fleet, entry => entry.fleetPresence), [fleet]);
  // How many machines report resources and are online: the Overview summary owner's inputs (`describeFleetDescription`).
  const model = { serverId, homeLabel, status, settled, refresh, fleet, machineCount: membership?.count ?? 0, presence, thisComputerMachineId,
    needsByKey: attention.entriesByKey, ranked: attention.rankedKeys, reportingCount: attention.reportingCount, onlineCount: attention.onlineCount };
  const shown = React.useRef<typeof model | null>(null);
  if (!presented) return shown.current?.serverId === serverId ? shown.current : model;
  shown.current = model;
  return model;
}

function FleetBody(props: MachineWidgetBodyProps) {
  const size = useMachineWidgetSize();
  const model = useMachineFleetModel(props.serverId, size === 'large' ? 'none' : 'reasons');
  const reportWindow = useFleetWindowDemand(model.serverId);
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

  return <MachineFleetWidgetView testID={props.testID} input={props.input} model={model}
    reportWindow={reportWindow} openMachine={openMachine} openIndex={openIndex} />;
}

export type MachineFleetWidgetModel = Pick<ReturnType<typeof useMachineFleetModel>,
  'serverId' | 'status' | 'settled' | 'refresh' | 'fleet' | 'presence' | 'ranked' | 'needsByKey' | 'reportingCount'>;

/** Shared Fleet body, with roster, navigation and visible-row demand supplied by its mount. */
type FleetViewProps = Pick<MachineWidgetBodyProps, 'input' | 'testID'> & Readonly<{
  model: MachineFleetWidgetModel;
  reportWindow: FleetWindowReport;
  openMachine: FleetRowPresentation['onOpen'];
  openIndex(): void;
}>;

export function MachineFleetWidgetView(props: FleetViewProps) {
  return <MachineWorkingCountsProvider><FleetContent {...props} /></MachineWorkingCountsProvider>;
}

function FleetContent(props: FleetViewProps) {
  const { openMachine, openIndex, reportWindow } = props;
  const size = useMachineWidgetSize();
  const presentation = useWidgetPresentation();
  const { theme } = useUnistyles();
  // The widget reads every machine, so its frame says so where a bound one names its machine (lab rw H).
  useWidgetFrameBodyCaption(t('machines.widgets.body.activity.allMachines'));
  const { style: deviceStyle, metrics: deviceMetrics } = useMachineSummarySettingValue();
  const { style, metrics } = React.useMemo(() => resolveFleetPresentation(props.input, { style: deviceStyle, metrics: deviceMetrics }),
    [props.input, deviceStyle, deviceMetrics]);
  const { serverId, status, settled: machineListSettled, refresh, fleet, presence, ranked, needsByKey, reportingCount } =
    props.model;
  const rowReasons = useMachineAttentionRowReader(needsByKey);
  const { offline } = presence;
  const hasFleetRows = fleet.length > 1;
  const listed = hasFleetRows && (size === 'small' || size === 'wide');
  const expanded = !listed && size !== 'large';
  const candidates = React.useMemo(() => expanded ? [...presence.online, ...presence.unknown] : NO_FLEET_ROWS,
    [expanded, presence.online, presence.unknown]);
  const online = useFleetRowOrder(expanded, candidates, ranked);
  const previewByKey = React.useMemo(() => listed ? new Map(presence.online.map(row => [row.key, row])) : null,
    [listed, presence.online]);
  const heldPreview = React.useRef<readonly string[]>([]);
  const listedRows = React.useMemo(() => {
    if (!previewByKey) return NO_FLEET_ROWS;
    const attention = ranked.flatMap(key => {
      const row = previewByKey.get(key);
      return row ? [row] : [];
    });
    // Small names its machines in one strip (Home widgets r5): the ones that need a look, then the held preview.
    const cap = size === 'small' ? FLEET_STRIP_MAX : 2;
    const preview = attention.slice(0, cap);
    for (const key of heldPreview.current) {
      if (preview.length === cap) break;
      const row = previewByKey.get(key);
      if (row && !preview.includes(row)) preview.push(row);
    }
    for (const row of presence.online) {
      if (preview.length === cap) break;
      if (!preview.includes(row)) preview.push(row);
    }
    heldPreview.current = preview.map(row => row.key);
    if (size === 'small') return preview.concat(presence.unknown.slice(0, cap - preview.length));
    return attention.length > 0 ? attention : preview.concat(presence.unknown.slice(0, 2 - preview.length));
  }, [presence.online, presence.unknown, previewByKey, ranked, size]);
  const language = usePreferredLanguage();
  // Ranked subjects come from the same online fleet. With no attention the preview takes up to
  // two online rows, then fills any remaining slot with unknown presence.
  const calmCount = listed ? Math.max(0, presence.online.length - (ranked.length || 2)) : 0;
  const listedAttentionCount = listed ? ranked.length : 0;
  const offlineGroups = useFleetOfflineGroups(size === 'large' ? NO_FLEET_ROWS : offline);
  const folded = React.useMemo(() => {
    if (!hasFleetRows || size === 'large') return null;
    if (size === 'tall') return describeFleetUnreachable(offlineGroups,
      count => t('machines.widgets.body.fleet.offlineGroup', { count }), false);
    return describeRest(calmCount, offlineGroups, listedAttentionCount);
  }, [calmCount, hasFleetRows, language, listedAttentionCount, offlineGroups, size]);

  const rows = listed ? listedRows : online;
  const offlineRows = size === 'tall' ? offline : NO_FLEET_ROWS;
  const allowance = presentation?.bodyAllowance;
  const width = presentation?.geometry?.width;
  const freshnessHeight = status === 'error' || status === 'signedOut' || status === 'loading'
    ? HAPPIER_PAGE_METRICS.controlHeightPx : 0;
  const quietLineHeight = Number(HAPPIER_PAGE_TEXT.meta.lineHeight);
  const foldedHeight = folded && size !== 'tall' ? quietLineHeight * 2 : 0;
  // The card leads with how many machines are online (Home widgets r5); its one sentence is the fleet title's
  // "who needs a look", only when one does. Large draws a card per machine and says it on each.
  const summaryShown = hasFleetRows && size !== 'large';
  const lookSubject = ranked.length === 1 ? needsByKey.get(ranked[0]!) : undefined;
  const sentence = summaryShown && ranked.length > 0
    ? describeFleetTitle({ lookCount: ranked.length, lookSubject, reportingCount }) ?? undefined : undefined;
  const summaryHeight = useWidgetSummaryHeightPx(summaryShown ? { unit: true, sentence: sentence !== undefined } : null);
  const fit = React.useMemo(() => {
    if (allowance === undefined || size === 'large') return { rows, offlineRows, omitted: 0, compact: false };
    const columnLayout = size === 'full' || size === 'wide';
    const columns = columnLayout && width !== undefined && fitsMachineWidgetTwoColumns(width) ? 2 : 1;
    const onlineBands = Math.ceil(rows.length / columns);
    const baseRow = Math.max(ITEM_COMPACT_MIN_HEIGHT_PX, size === 'small' ? ITEM_COMPACT_MIN_HEIGHT_PX : quietLineHeight * 2);
    const attentionHeight = quietLineHeight * 3 + theme.space.s8 + theme.space.s2 * 2
      + theme.space.s6 + HAPPIER_PAGE_METRICS.smallControlHeightPx;
    const gap = theme.space.s12;
    const leadingHeight = (freshnessHeight > 0 ? freshnessHeight + gap : 0)
      + (summaryHeight > 0 ? summaryHeight + gap : 0)
      + (foldedHeight > 0 ? foldedHeight + gap : 0)
      + (columnLayout && columns === 1 && rows.length > 1 ? gap : 0);
    const fitRows = (compact: boolean) => fitWidgetBodyRows({ count: onlineBands + offlineRows.length, allowance,
      leadingHeight,
      overflowHeight: HAPPIER_PAGE_METRICS.smallControlHeightPx + gap,
      rowHeight: index => baseRow + (index < onlineBands
        ? !compact && size !== 'small' && index < ranked.length ? attentionHeight : 0
        : index === onlineBands ? quietLineHeight + theme.space.s4 : 0),
    });
    const detailed = fitRows(false);
    // Keep an attention-ranked meter row when its open detail would crowd out the entire roster.
    const compact = size !== 'small' && onlineBands > 0 && ranked.length > 0 && detailed.count === 0;
    const result = compact ? fitRows(true) : detailed;
    // The card is about its machines: the first of them stay when a one-row card's headline takes the declared room.
    const count = onlineBands > 0 ? Math.max(1, result.count) : result.count;
    const visibleOnline = Math.min(rows.length, count * columns);
    const visibleOffline = Math.max(0, count - onlineBands);
    return { rows: rows.slice(0, visibleOnline), offlineRows: offlineRows.slice(0, visibleOffline), compact,
      omitted: rows.length + offlineRows.length - visibleOnline - visibleOffline };
  }, [allowance, foldedHeight, freshnessHeight, summaryHeight, offlineRows, quietLineHeight, ranked.length, rows, size, theme.space, width]);
  // Leading a first run it answers for every computer; elsewhere several offline machines keep their rows.
  const leadsFirstRun = React.useContext(WidgetMachineAddRecoveryContext);
  const thisComputerMachineId = useThisComputerMachineId();
  const startStep = fleet.length > 0 && (leadsFirstRun || !hasFleetRows) && offline.length === fleet.length
    ? resolveMachineStartStep(fleet.map(readFleetMachine), thisComputerMachineId) : null;
  const overflow = React.useCallback((count: number) => count > 0 ? <SectionActionButton testID={`${props.testID}.more`}
    title={t('homeWidgets.yourHomeMore', { count })} destination onPress={openIndex} /> : null,
  [language, openIndex, props.testID]);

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
  if (startStep) return <>{freshness}<FleetStartStep step={startStep} testID={props.testID} /></>;
  // With one machine, Vitals says it all: this widget invites a second one instead of a list of one (lab FL).
  if (!hasFleetRows) {
    return <>{freshness}<MachineWidgetState kind="empty" title={t('machines.widgets.body.fleet.oneMachineTitle')}
      reason={t('machines.widgets.body.fleet.oneMachineBody')} action={{ label: t('machines.widgets.body.fleet.addMachine'), onPress: openIndex }}
      testID={props.testID} /></>;
  }
  const summary = summaryShown ? (
    <WidgetSummary testID={`${props.testID}.summary`}
      figure={t('machines.widgets.body.fleet.summaryOf', { online: presence.online.length, total: fleet.length })}
      unit={t('machines.widgets.body.fleet.summaryUnit', { count: fleet.length })}
      {...(sentence ? { sentence, tone: 'warning' as const } : {})} />
  ) : null;
  if (size === 'large') return <>{freshness}<FleetCards fleet={fleet} serverId={serverId} style={style} metrics={metrics}
    allowance={allowance === undefined ? undefined : allowance - freshnessHeight} renderOverflow={overflow}
    openMachine={openMachine} testID={props.testID} reportWindow={reportWindow} /></>;
  if (size === 'small' || size === 'wide') {
    // Small shows the reason in a word. Wide keeps the same subjects in two columns.
    if (listedRows.length === 0 && folded) {
      return <>{freshness}<MachineWidgetState kind="unavailable" size="line" title={folded} testID={props.testID} /></>;
    }
    if (size === 'small') {
      // Small: the summary over one strip of named dots, offline last, and how many more the row could not hold.
      const named = listedRows.concat(offline.slice(0, Math.max(0, FLEET_STRIP_MAX - listedRows.length)));
      return (
        <MachineWidgetColumn testID={props.testID}>
          {freshness}
          {summary}
          <FleetDotStrip machines={named} total={fleet.length} needs={needsByKey} width={width}
            onOpen={openMachine} onOpenIndex={openIndex} testID={props.testID} />
        </MachineWidgetColumn>
      );
    }
    return (
      <MachineWidgetColumn testID={props.testID}>
        {freshness}
        {summary}
        <FleetRowSequence rows={fit.rows} columns compact={fit.compact} reasons={rowReasons}
          style={style} metrics={metrics} onOpen={openMachine} testID={props.testID}
          reportWindow={reportWindow} sequence="online" />
        {folded ? <Text testID={`${props.testID}.rest`} numberOfLines={2} style={styles.rest}>{folded}</Text> : null}
        {overflow(fit.omitted)}
      </MachineWidgetColumn>
    );
  }
  // Medium and up: every online machine in one held order; a machine that needs the person opens its block in
  // place, and when it recovers the block folds back into its calm row (lab rw FL "Order", MO).
  // Medium and Full are two rows high: offline machines are one quiet line at the end ("studio is offline",
  // "8 are offline", lab FL Medium), so a long offline list never runs past the card. Tall lists them.
  if (online.length === 0 && size !== 'tall' && folded) {
    return <>{freshness}<MachineWidgetState kind="unavailable" size="line" title={folded} testID={props.testID} /></>;
  }
  return (
    <MachineWidgetColumn testID={props.testID}>
      {freshness}
      {summary}
      <FleetWindowedRows size={size} online={fit.rows} offline={fit.offlineRows} offlineText={folded} compact={fit.compact} reasons={rowReasons} style={style}
        metrics={metrics} onOpen={openMachine} testID={props.testID} reportWindow={reportWindow} />
      {overflow(fit.omitted)}
    </MachineWidgetColumn>
  );
}

/** None of the machines runs: what the person does next, instead of an invitation to add another. */
function FleetStartStep(props: Readonly<{ step: MachineStartStep; testID: string }>) {
  const { title, reason, action } = useMachineStartStepPresentation(props.step);
  return <MachineWidgetState kind="empty" title={title} reason={reason} action={action} testID={props.testID} />;
}

type FleetRowPresentation = Readonly<{
  style: MachineSummaryStyle;
  metrics: readonly MachineSummaryMetric[];
  onOpen: (target: Readonly<{ serverId: string; machineId: string }>, tab?: MachinePageTabParams | null) => void;
  testID: string;
}>;

type FleetWindowReport = (sequence: string, rows: readonly FleetMachine[]) => void;

const UNTRACKED_FLEET = createNearViewportTracker({ initialViewportHeight: 0, quantum: ITEM_COMPACT_MIN_HEIGHT_PX });
const FLEET_ROW_GEOMETRY: PageCollectionGeometry = {
  width: null,
  headerHeight: 0,
  defaultRowHeight: ITEM_COMPACT_MIN_HEIGHT_PX,
  rowHeight: () => ITEM_COMPACT_MIN_HEIGHT_PX,
};

const FleetOrderedWindow = React.memo(function FleetOrderedWindow(props: Readonly<{
  sequence: string;
  rows: readonly FleetMachine[];
  geometry: PageCollectionGeometry;
  renderRow(row: FleetMachine, rowPresented: boolean): React.ReactNode;
  meters: boolean;
  reportWindow: FleetWindowReport;
  testID: string;
}>) {
  const { sequence, rows, geometry, renderRow, meters, reportWindow, testID } = props;
  const tracker = useOptionalPluginUiScrollActivityTracker() ?? UNTRACKED_FLEET;
  const active = useLayoutPresentationActive();
  const [retainedKeys, setRetainedKeys] = React.useState<ReadonlySet<string>>(() => new Set());
  const retain = React.useCallback((key: string, pinned: boolean) => {
    setRetainedKeys(previous => {
      if (previous.has(key) === pinned) return previous;
      const next = new Set(previous);
      if (pinned) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  const report = React.useCallback((items: readonly FleetMachine[]) => reportWindow(sequence, items), [reportWindow, sequence]);
  React.useLayoutEffect(() => {
    if (meters) return () => report(NO_FLEET_ROWS);
  }, [meters, report]);
  const request = React.useMemo<CollectionVirtualizerRequest<FleetMachine>>(() => ({
    kind: 'flat', items: rows, keyForItem: readFleetKey, role: 'group', rowCount: rows.length, onHandle: noop,
    testID: `${testID}.window.${sequence}`,
    renderItem: (row, _index, _section, rowPresented = true) => <FleetWindowCell rowKey={row.key} retain={retain} holdFocus={geometry.orderedColumns === undefined}
      testID={`${testID}.${sequence === 'cards' ? 'card' : 'row'}-window.${row.machine.id}`}>
      {renderRow(row, rowPresented)}
    </FleetWindowCell>,
  }), [geometry.orderedColumns, rows, renderRow, retain, sequence, testID]);
  return <PageCollectionVirtualizer request={request} geometry={geometry} tracker={tracker} tabStopKey={null}
    active={active} retainedKeys={retainedKeys} onWindowItemsChange={meters ? report : undefined} />;
});

function FleetWindowCell({ rowKey, retain, holdFocus, testID, children }: React.PropsWithChildren<Readonly<{
  rowKey: string;
  retain(key: string, pinned: boolean): void;
  holdFocus: boolean;
  testID: string;
}>>) {
  const ref = React.useRef<View | null>(null);
  const held = useHeldByInteraction(ref, holdFocus);
  React.useLayoutEffect(() => {
    if (!held) return;
    retain(rowKey, true);
    return () => retain(rowKey, false);
  }, [held, retain, rowKey]);
  return <View ref={ref} testID={testID}>{children}</View>;
}

const FleetRowSequence = React.memo(function FleetRowSequence(
  props: FleetRowPresentation & Readonly<{
    rows: readonly FleetMachine[];
    columns: boolean;
    compact: boolean;
    reasons: MachineAttentionRowReader;
    reportWindow: FleetWindowReport;
    sequence: string;
  }>,
) {
  const { rows, columns, compact, reasons, reportWindow, sequence, style, metrics, onOpen, testID } = props;
  const { theme } = useUnistyles();
  const stackedGap = theme.space.s12;
  const geometry = React.useMemo<PageCollectionGeometry>(() => columns ? {
    ...FLEET_ROW_GEOMETRY,
    orderedColumns: { gap: MACHINE_WIDGET_COLUMN_GAP, minColumnWidth: MACHINE_WIDGET_COLUMN_MIN_WIDTH, stackedGap },
  } : FLEET_ROW_GEOMETRY, [columns, stackedGap]);
  const renderRow = React.useCallback((entry: FleetMachine, rowPresented: boolean) => (
    <FleetWindowedRowContent entry={entry} compact={compact} rowPresented={rowPresented} reasons={reasons} style={style} metrics={metrics}
      onOpen={onOpen} testID={`${testID}.machine.${entry.machine.id}`} />
  ), [compact, reasons, style, metrics, onOpen, testID]);
  if (rows.length === 0) return null;
  return (
    <ItemGroup header="none" surface="none" density="compact">
      <FleetOrderedWindow sequence={sequence} rows={rows} geometry={geometry}
        renderRow={renderRow} meters={metrics.length > 0} reportWindow={reportWindow} testID={testID} />
    </ItemGroup>
  );
});

const FleetWindowedRows = React.memo(function FleetWindowedRows(
  props: FleetRowPresentation & Readonly<{
    size: 'medium' | 'full' | 'tall';
    online: readonly FleetMachine[];
    offline: readonly FleetMachine[];
    offlineText: string | null;
    compact: boolean;
    reasons: MachineAttentionRowReader;
    reportWindow: FleetWindowReport;
  }>,
) {
  const { size, online, offline, offlineText, compact, ...presentation } = props;
  return (
    <>
      <FleetRowSequence {...presentation} rows={online} sequence="online" columns={size === 'full'} compact={compact} />
      {size !== 'tall' && offlineText ? <Text testID={`${props.testID}.rest`} numberOfLines={2} style={styles.rest}>{offlineText}</Text> : null}
      {size === 'tall' && offline.length > 0 ? (
        <>
          <Text style={styles.label}>{offlineText}</Text>
          <FleetRowSequence {...presentation} rows={offline} metrics={NO_METRICS} sequence="offline" columns={false} compact={false} />
        </>
      ) : null}
    </>
  );
});

const FleetWindowedRowContent = React.memo(function FleetWindowedRowContent(
  { reasons, ...props }: FleetRowPresentation & Readonly<{
    entry: FleetMachine;
    reasons: MachineAttentionRowReader;
    compact: boolean;
    rowPresented: boolean;
  }>,
) {
  const need = useMachineAttentionRow(reasons, props.entry.key);
  return React.createElement(FleetMachineRow, { ...props, need });
});

/** A meter's demand follows qualified, online membership, independent of row order or content. */
function useFleetMeterKeys(serverId: string, rows: readonly FleetMachine[]): readonly MachineResourceKey[] {
  const held = React.useRef<{ serverId: string; keys: readonly MachineResourceKey[]; byId: ReadonlyMap<string, MachineResourceKey> } | null>(null);
  return React.useMemo(() => {
    const onlineIds = new Set<string>();
    for (const row of rows) if (row.online && row.serverId === serverId) onlineIds.add(row.machine.id);
    const previous = held.current;
    if (previous?.serverId === serverId && previous.keys.length === onlineIds.size
      && previous.keys.every(key => onlineIds.has(key.machineId))) return previous.keys;
    const previousById = previous?.serverId === serverId ? previous.byId : undefined;
    const keys = Array.from(onlineIds, machineId => previousById?.get(machineId) ?? { serverId, machineId });
    held.current = { serverId, keys, byId: new Map(keys.map(key => [key.machineId, key])) };
    return keys;
  }, [serverId, rows]);
}

/** One demand owner per widget, even when two columns change their ranges together. */
function useFleetWindowDemand(serverId: string): FleetWindowReport {
  const presented = useLayoutPresentationActive();
  const [windows, setWindows] = React.useState<ReadonlyMap<string, readonly FleetMachine[]>>(() => new Map());
  const reportWindow = React.useCallback<FleetWindowReport>((sequence, rows) => {
    setWindows(previous => {
      if (previous.get(sequence) === rows || (rows.length === 0 && !previous.has(sequence))) return previous;
      const next = new Map(previous);
      if (rows.length === 0) next.delete(sequence);
      else next.set(sequence, rows);
      return next;
    });
  }, []);
  const eligible = React.useMemo(() => [...windows.values()].flat(), [windows]);
  useMachineResourceLiveDemand(useFleetMeterKeys(serverId, eligible), { detail: 'summary', enabled: presented });
  return reportWindow;
}

/**
 * Hold the expanded sequence of online and unknown Machines. Attention leads, recovered rows retain
 * their relative place, and new calm rows join the end. Tall draws the offline group separately.
 */
function useFleetRowOrder(expanded: boolean, candidates: readonly FleetMachine[], ranked: readonly string[]) {
  const held = React.useRef<readonly string[]>([]);
  const byKey = React.useMemo(() => new Map(candidates.map(entry => [entry.key, entry])), [candidates]);
  return React.useMemo(() => {
    if (!expanded) return NO_FLEET_ROWS;
    const leading = ranked.filter(key => byKey.has(key));
    const needing = new Set(leading);
    const fresh = candidates.filter(entry => !needing.has(entry.key)).map(entry => entry.key);
    held.current = [...leading, ...mergeStableProcessOrder(held.current, fresh)];
    return held.current.map(key => byKey.get(key)!);
  }, [byKey, candidates, expanded, ranked]);
}

type FleetOfflineGroups = ReadonlyMap<string | null, Readonly<{ name: string; count: number }>>;

export function useFleetOfflineGroups(offline: readonly FleetMachine[]): FleetOfflineGroups {
  return React.useMemo(() => {
    const groups = new Map<string | null, { name: string; count: number }>();
    for (const entry of offline) {
      const word = entry.nativeWord ?? null;
      const group = groups.get(word);
      if (group) group.count += 1;
      else groups.set(word, { name: entry.name, count: 1 });
    }
    return groups;
  }, [offline]);
}

/** "4 others are calm · studio is offline": the machines a small size does not list, in one quiet line. */
export function describeRest(calmCount: number, offline: FleetOfflineGroups, listed: number): string | null {
  const parts: string[] = [];
  if (calmCount > 0) parts.push(listed > 0 ? t('machines.widgets.body.fleet.othersCalm', { count: calmCount }) : t('machines.widgets.body.fleet.allCalm', { count: calmCount }));
  const unreachable = describeFleetUnreachable(offline, (count, name) => count === 1
    ? t('machines.widgets.body.fleet.oneOffline', { machine: name })
    : parts.length > 0 ? t('machines.widgets.body.fleet.manyOffline', { count }) : t('allMachines.offlineHidden', { count }), true);
  if (unreachable) parts.push(unreachable);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** Keep the existing folded line while counting Machines under their own status words. */
function describeFleetUnreachable(
  groups: FleetOfflineGroups,
  formatOffline: (count: number, name: string) => string,
  showSingleName: boolean,
): string {
  return Array.from(groups, ([word, { name, count }]) => word === null ? formatOffline(count, name)
    : showSingleName && count === 1 ? `${name} · ${word}` : `${word} · ${count}`).join(' · ');
}

/**
 * One machine: its mark, name, what it is doing and its strip (row-local reads). A machine that needs the person
 * opens its block in place — the reason in tone, one line of detail, its one action — through the shared
 * disclosure (height + opacity, instant under reduced motion); recovering folds it back, nothing else moves.
 * A compact row gives the reason in one word beside the name and keeps the meter.
 */
const FleetMachineRow = React.memo(function FleetMachineRow(props: FleetRowPresentation & Readonly<{
  entry: FleetMachine;
  need: MachineAttentionEntry | null;
  compact: boolean;
  rowPresented: boolean;
}>) {
  const { theme } = useUnistyles();
  const reducedMotion = useReducedMotionPreference();
  const { entry, need } = props;
  const activity = useMachineActivity(entry.online === false ? entry.machine : null);
  const target = React.useMemo(() => ({ serverId: entry.serverId, machineId: entry.machine.id }), [entry.machine.id, entry.serverId]);
  const working = useMachineWorkingCount(target, entry.online === true && props.rowPresented);
  const reason = need ? selectHeadlineReason(need.attention) : null;
  const tone = reason ? resolveMachineAttentionWordColor(theme.colors) : null;
  const word = reason ? describeMachineAttentionWord(reason) : null;
  const subtitle = entry.nativeWord ?? (entry.online === null ? t('common.unknown') : !entry.online
    ? t('settingsOverview.machineLastSeen', { lastSeen: formatLastSeen(activity?.activeAt ?? 0) })
    : working > 0 ? t('machineDetailPage.work.working', { count: working }) : t('machineDetailPage.work.none'));
  const strip = entry.online && props.metrics.length > 0
    ? <FleetMeters target={target} style={props.style} metrics={props.metrics} layout="under" testID={`${props.testID}.strip`} />
    : undefined;
  const compactReason = props.compact ? word : null;
  const doing = entry.online
    ? <Text numberOfLines={1} style={compactReason && tone ? [styles.word, { color: tone }] : styles.doing}>{compactReason ?? subtitle}</Text>
    : undefined;
  const header = (
    <Item testID={props.testID} title={entry.name} titleEllipsizeMode="middle" subtitle={doing ? undefined : subtitle} titleAccessory={doing}
      icon={<Icon name={resolveMachineKindGlyph({ isThisComputer: entry.thisComputer, platform: entry.machine.metadata?.platform })} color={entry.online ? theme.colors.text.secondary : theme.colors.text.tertiary} />}
      onPress={() => props.onOpen(target)} showChevron={false} accessoryLayout="adaptive"
      {...(word ? { accessibilityLabel: `${entry.name}, ${word}` } : {})}
      rightElement={strip} />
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
 * Fleet Small's strip: the machines in the held order, each dot in the attention ink when it needs a look, calm green
 * online, quiet when unknown or offline. "N more" opens Machines.
 */
const FleetDotStrip = React.memo(function FleetDotStrip(props: Readonly<{
  machines: readonly FleetMachine[];
  total: number;
  needs: ReadonlyMap<string, MachineAttentionEntry>;
  width: number | undefined;
  onOpen: (target: Readonly<{ serverId: string; machineId: string }>) => void;
  onOpenIndex: () => void;
  testID: string;
}>) {
  const { theme } = useUnistyles();
  return <WidgetDotStrip testID={props.testID} total={props.total} width={props.width} onOpenAll={props.onOpenIndex}
    items={props.machines.map(entry => {
      const need = props.needs.get(entry.key);
      const reason = need ? selectHeadlineReason(need.attention) : null;
      const word = reason ? describeMachineAttentionWord(reason)
        : entry.nativeWord ?? (entry.online === null ? t('common.unknown')
          : entry.online ? null : t('machines.widgets.body.common.offline'));
      return {
        key: entry.key,
        name: entry.name,
        color: reason ? resolveMachineAttentionWordColor(theme.colors)
          : entry.online === true ? theme.colors.state.success.foreground
            : theme.colors.text.tertiary,
        // An offline machine is a ring: it belongs to the fleet but is not there (lab Machines Wide).
        hollow: !reason && entry.online === false,
        accessibilityLabel: word ? `${entry.name}, ${word}` : entry.name,
        testID: `${props.testID}.strip.${entry.machine.id}`,
        onPress: () => props.onOpen({ serverId: entry.serverId, machineId: entry.machine.id }),
      };
    })} />;
});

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
    reportWindow: FleetWindowReport;
    allowance?: number;
    renderOverflow: (count: number) => React.ReactNode;
  }>,
) {
  const [width, setWidth] = React.useState<number | null>(null);
  const textScale = useResolvedUiTextScale();
  const onLayout = React.useCallback((event: LayoutChangeEvent) => {
    const next = event.nativeEvent.layout.width;
    if (next > 0) setWidth(next);
  }, []);
  const thisComputer = useThisComputerCliUpdate();
  const identity = useServerCredentialAccountScopeBinding(props.serverId);
  const accountScope = identity.resolution.kind === 'bound' ? identity.resolution.scope : null;
  const { testID, metrics, style, openMachine } = props;
  const hasMetrics = metrics.length > 0;
  const geometry = React.useMemo<PageCollectionGeometry>(() => {
    const height = PAGE_ROW_TOUCH_MIN_HEIGHT_PX + (hasMetrics ? MACHINE_CARD_METRICS_HEIGHT_PX : 0);
    return { width, headerHeight: 0, defaultRowHeight: height, rowHeight: () => height, rowGapPx: CARD_GRID.gapPx,
      directory: { columns: width === null ? 1 : resolveCardGridColumns(width, { textScale }), columnGapPx: CARD_GRID.gapPx, flatItems: true } };
  }, [hasMetrics, textScale, width]);
  const thisComputerId = thisComputer.machineId;
  const columns = geometry.directory?.columns ?? 1;
  const cards = React.useMemo(() => {
    if (props.allowance === undefined) return props.fleet;
    const fit = fitWidgetBodyRows({ count: Math.ceil(props.fleet.length / columns), allowance: props.allowance,
      rowHeight: index => geometry.defaultRowHeight + (index === 0 ? 0 : CARD_GRID.gapPx),
      overflowHeight: HAPPIER_PAGE_METRICS.controlHeightPx });
    return props.fleet.slice(0, fit.count * columns);
  }, [columns, geometry.defaultRowHeight, props.allowance, props.fleet]);
  const renderRow = React.useCallback((entry: FleetMachine) => (
    <FleetMachineCard entry={entry} style={style} metrics={metrics} openMachine={openMachine}
      accountScope={accountScope} thisComputerId={thisComputerId} testID={`${testID}.card.${entry.machine.id}`} />
  ), [style, metrics, openMachine, accountScope, thisComputerId, testID]);
  return (
    <View testID={testID}>
      <View testID={`${testID}.cards`} onLayout={onLayout}>
        <FleetOrderedWindow sequence="cards" rows={cards} geometry={geometry} renderRow={renderRow}
          meters={hasMetrics} reportWindow={props.reportWindow} testID={testID} />
      </View>
      {props.renderOverflow(props.fleet.length - cards.length)}
    </View>
  );
});

const FLEET_CLI_FIELDS = [
  { section: 'metadata', field: 'happyCliVersion' },
  { section: 'metadata', field: 'cliUpdate' },
] as const;

const FleetMachineCard = React.memo(function FleetMachineCard(
  props: Readonly<{
    entry: FleetMachine;
    style: MachineSummaryStyle;
    metrics: readonly MachineSummaryMetric[];
    accountScope: ServerAccountScope | null;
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
  const remote = target.machineId !== props.thisComputerId;
  const [happyCliVersion, cliUpdate] = useMachineFields(target.machineId, FLEET_CLI_FIELDS,
    { serverId: target.serverId, enabled: remote });
  const snapshots = useMachinesCapabilitySnapshots(target.serverId, machineIds, props.accountScope?.accountId);
  const snapshot = snapshots.get(target.machineId) ?? null;
  const home = useHomeGuestCliFacts(target.serverId);
  const run = useMachineUpdateRun(remote ? props.accountScope : null, remoteCliUpdateItemId(target.machineId));
  const hasUpdate = React.useMemo(() => {
    if (!remote || !hasRemoteMachineUpdateItems(Boolean(entry.machine.metadata), entry.fleetPresence)) return false;
    const { cliItem } = buildRemoteMachineUpdateItem({
      id: target.machineId,
      online: entry.online,
      executionEligible: isMachineSelectableForFleet(props.accountScope, entry.machine, undefined, undefined, entry.fleetPresence.reachability),
      platform: entry.machine.metadata?.platform ?? null,
      happyCliVersion: happyCliVersion || null,
      cliUpdate: cliUpdate ?? null,
      guestCli: readGuestCliFacts(entry.machine),
    }, run, snapshot, home);
    return UPDATE_WAITING.has(cliItem.state);
  }, [cliUpdate, entry, happyCliVersion, home, props.accountScope, remote, run, snapshot, target.machineId]);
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
  cardQuiet: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    paddingHorizontal: theme.space.s16,
  },
}));

