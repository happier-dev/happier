import { useWindowWidth } from '@/utils/platform/useWindowWidth';
import { USAGE_SOURCE_DISCOVER_ACTION_ID, USAGE_SOURCE_ROOT_SET_ACTION_ID, USAGE_SOURCE_GET_ACTION_ID } from '@happier-dev/protocol/usage/usageSourcesActionIdsV1';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import * as React from 'react';
import { useRouter } from 'expo-router';
import { useAddMachineAction } from '@/components/settings/machines/collection/useAddMachineAction';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { isUsageSourceMissing, selectUsageSourceDiscoveryInventory, matchesUsageSourceAccountingScope, USAGE_SOURCE_CONSENT_DISCLOSURE, type UsageSourceImportV1, type UsageSourceV1 } from '@happier-dev/protocol/usage/usageSources';
import { UsageSourceInventoryScopeSchema, type UsageSourceInventoryScope } from '@happier-dev/protocol/inputs/usageQuery';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { isDeferredApprovalResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { isJsonObject, projectNativeJsonValueForTransport, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { areSameAgentRoutingIdentity, normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import { Modal } from '@/modal';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Switch } from '@/components/ui/forms/Switch';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { NoticeLine } from '@/components/ui/lists/NoticeLine';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useWidgetFrameBodyCaption } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { isMachineUnreachableFailureCode, presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { resolveMachineAvailabilityReasonCopy, resolveReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import {
    useActiveServerAccountScope,
    useMachineField,
    useMachineListStatusForServer,
} from '@/sync/domains/state/storage';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';
import { MiddleEllipsisText } from '@/components/ui/text/MiddleEllipsisText';
import { useReportUsageBodySettled } from './usageBodyHeightMemory';
import { describeMachineLockedReason, getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { resolveFleetMachineAvailability } from '@/sync/domains/machines/administration/fleetUnion';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { usePlanText } from './plans/UsagePlanParts';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { UsageAgentMark, UsageShowAllRows, usageAgentTitle } from './usageBodyKit';
import { formatUsageCalendarDate, formatUsageObservedAt } from '@/sync/domains/usage/usageCalendarPresentation';
import { getPreferredLanguage } from '@/text/i18n';
import type {
  UsageSourcesController,
  UsageSourcesSnapshot,
} from './usageSourcesController';
import { useChosenUsageMachines, useOfflineUsageImports, useUsageSourcesController, type UsageSourcesHookOptions } from './useUsageSources';
import { readUsageSourcesLastKnown } from './usageSourcesController';
import { OutsideBrowsePage, UsageExternalSessionCandidates } from './UsageExternalSessionCandidates';
import { useOptionalPluginUiScrollActivityTracker } from '@happier-dev/plugin-ui/advanced';
import { useMeasuredNearViewport } from '@/components/widgets/nearViewport';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useUsageDisclosureCommand } from './usageMountedControls';
import { useCurrentUiContextCommandBridge, useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { projectActionResultForCurrentUiCommand } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import type { CurrentUiContextVoiceInvocationOutcome } from '@/components/appShell/currentUiContext/currentUiContextVoiceToolPort';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';

/**
 * Sources (lab d2src/usrc): agent usage already on your machines, found by reading metadata only.
 * Each source is consented per machine with the exact server-disclosure copy, then reads in place;
 * Stop keeps counted history and Delete history is its own confirmed operation. Every effect is the
 * machine's `usage.sources.*` Action through the mounted controller. Offline coverage reads accepted Account records.
 */
export function UsageSourcesWidget(
  props: Readonly<{ input: Readonly<Record<string, JsonValue>>; serverId: string; testID: string }>,
): React.ReactElement {
  const viewer = useActiveServerAccountScope();
  const lifetime = React.useMemo(() => {
    const captured = captureActiveServerAccountScopeLifetime();
    return captured?.scope.serverId === props.serverId ? captured : null;
  }, [viewer?.serverId, viewer?.accountId, props.serverId]);
  const inventory = React.useMemo(() => UsageSourceInventoryScopeSchema.safeParse(props.input), [props.input]);
  const { current, machines, nowMs, reachabilityRevision } = useChosenUsageMachines(lifetime?.scope ?? null,
    inventory.success ? inventory.data.machines : NO_MACHINE_IDS);
  const presentation = useWidgetPresentation();
  // Online machines first (they can answer now), then by name; offline ones wait quietly.
  const ordered = React.useMemo(() => projectUsageSourcesMachines(machines, current, nowMs, lifetime?.isCurrent() ? lifetime.scope : null), [machines, current, nowMs, lifetime, reachabilityRevision]);
  // No definition beside the title: each found folder's Add and the "to add" counts already say native usage waits
  // for its source (82E: one quiet system).
  useWidgetFrameBodyCaption(false);
  if (!inventory.success) return <SurfaceStateCard testID={`${props.testID}.invalid`} kind="unavailable"
    replacesContent title={t('usage.board.page.queryInvalidTitle')} reason={t('usage.board.page.queryInvalidReason')} />;
  if (!lifetime)
    return (
      <SurfaceStateCard
        testID={`${props.testID}.unavailable`}
        kind="unavailable"
        replacesContent
        title={t('usage.board.page.signedOutTitle')}
      />
    );
  return (
    <UsageSourcesMachines
      lifetime={lifetime}
      machines={ordered}
      hasOtherMachines={current.length > ordered.length}
      serverId={props.serverId}
      testID={props.testID}
      input={inventory.data}
      compact={presentation !== undefined && presentation.size !== 'large'}
    />
  );
}

/** One machine as Sources reads it: identity, reachability now, and its home for path display. */
export type UsageSourcesMachine = Readonly<{
  id: string;
  name: string;
  /** `null`: not known yet (its presence has not arrived), which is never offline. */
  online: boolean | null;
  /** Why this device can't open its content: its sources can't be read whether it is online or not. */
  locked?: string;
  homeDir?: string;
}>;

/**
 * The chosen machines through the canonical presence and display-name owners. `inventory` is every current machine: a
 * chosen one keeps the suffix that tells it from a same-named machine nobody chose.
 */
export function projectUsageSourcesMachines(machines: readonly UsageSourcesInventoryMachine[], inventory: readonly UsageSourcesInventoryMachine[], nowMs: number, scope: ServerAccountScope | null): readonly UsageSourcesMachine[] {
  return machines.map((machine): UsageSourcesMachine => {
    const availability = resolveFleetMachineAvailability(scope, machine, nowMs);
    return { id: machine.id, online: availability === 'unknown' || availability === 'locked' ? null : availability === 'online', name: getMachineDisplayName(machine, inventory),
      ...(availability === 'locked' ? { locked: describeMachineLockedReason(machine) ?? t('usage.board.sources.machinesUnreadable') } : {}),
      ...(machine.metadata?.homeDir ? { homeDir: machine.metadata.homeDir } : {}) };
  })
    .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
}

type UsageSourcesInventoryMachine = Pick<Machine, 'id' | 'metadata' | 'active' | 'activeAt' | 'revokedAt' | 'replacedByMachineId' | 'availability'>;
const NO_MACHINE_IDS: readonly string[] = [];

/** The machine list beneath the live owners; the executor is the ordinary default unless supplied. */
export function UsageSourcesMachines(
  props: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    /** The chosen machines. */
    machines: readonly UsageSourcesMachine[];
    /** Machines exist that the selection leaves out, so an empty list is not an empty fleet. */
    hasOtherMachines?: boolean;
    serverId: string;
    executor?: UsageSourcesHookOptions['executor'];
    testID: string;
    input: UsageSourceInventoryScope;
    compact?: boolean;
  }>,
): React.ReactElement {
  const text = usePlanText();
  // No machine yet: the empty state leads to the one connect-machine flow (VISUAL-344 D14).
  const addMachine = useAddMachineAction(useRouter());
  // Source membership comes from metadata discovery, never an Agent or capture-path guess.
  const inventoryStatus = useMachineListStatusForServer(props.serverId);
  const machines = React.useMemo(() => [...new Map(props.machines.map(machine => [machine.id, machine])).values()], [props.machines]);
  const noMachines = machines.length === 0 && !props.hasOtherMachines;
  const online = machines.filter(machine => machine.online === true);
  const offlineCount = machines.filter(machine => machine.online === false).length;
  const locked = machines.filter(machine => machine.locked);
  const waiting = machines.some(machine => machine.online === null && !machine.locked);
  const offlineById = React.useMemo(() => new Map(machines.filter(machine => machine.online === false)
    .map(machine => [machine.id, machine])), [machines]);
  // The Account read takes the selected scope once. Presence only chooses which
  // rows replace disconnected Machine RPCs, so a reconnect does not query again.
  const readsImports = offlineCount > 0 && !props.compact;
  const importCoverage = useOfflineUsageImports(readsImports ? props.lifetime : null, props.input, props.executor);
  // Their imported records are this card's rows too: until they answer the card holds its room like any other read.
  const importsLooking = readsImports && importCoverage === null;
  const [widthPx, setWidthPx] = React.useState<number | null>(null);
  // Below the row-stack width a source's status moves beneath its folder (phones recompose). Before the body measures
  // itself the frame's width decides, or else the window's (the body is never wider), so a phone draws stacked rows
  // from its first frame instead of wide rows that re-stack 536 px taller one layout later (#6 at 390).
  const frameWidthPx = useWidgetPresentation()?.geometry?.width ?? null;
  const windowWidthPx = useWindowWidth();
  const wide = (widthPx ?? frameWidthPx ?? windowWidthPx) >= HAPPIER_PAGE_METRICS.rowStackBelowWidthPx;
  // Only a derived per-machine state leaves each controller (counted content, nothing found, still
  // looking, or unreadable). Inventory, source state and demand stay at the mounted leaf; the grouped
  // lines cannot label a previous Account or selection as current.
  const projectionKey = JSON.stringify([props.input.agents, props.input.sources, online.map(machine => machine.id)]);
  const [stateProjection, setStateProjection] = React.useState<Readonly<{
    lifetime: ServerAccountScopeLifetime; key: string; states: ReadonlyMap<string, UsageSourcesMachineReport>;
  }> | null>(null);
  const [retries] = React.useState(() => ({ current: new Map<string, UsageSourcesController['discover']>() }));
  const reportState = React.useCallback((machineId: string, report: UsageSourcesMachineReport, retry?: UsageSourcesController['discover']) => {
    if (retry) retries.current.set(machineId, retry); else retries.current.delete(machineId);
    setStateProjection(previous => {
      const current = previous?.lifetime === props.lifetime && previous.key === projectionKey ? previous : null;
      const known = current?.states.get(machineId);
      if (current && known?.state === report.state && known.consentable === report.consentable && known.reason === report.reason) return previous;
      const states = new Map(current?.states);
      states.set(machineId, report);
      return { lifetime: props.lifetime, key: projectionKey, states };
    });
  }, [props.lifetime, projectionKey]);
  const states = stateProjection?.lifetime === props.lifetime && stateProjection.key === projectionKey ? stateProjection.states : null;
  const countIn = (state: UsageSourcesMachineState) => online.filter(machine => (states?.get(machine.id)?.state ?? 'looking') === state).length;
  const emptyCount = countIn('none');
  // Every online machine has answered (or failed): the dispatch's cold-load room gives way to the drawn list and
  // remembers its height. A machine inventory still loading is not an empty fleet: settling on it recorded a 104 px
  // room that the next cold load held before growing by the whole list (#6).
  const inventoryLoading = noMachines && inventoryStatus === 'loading';
  useReportUsageBodySettled(!inventoryLoading && !waiting && !importsLooking && (online.length === 0 || states !== null && countIn('looking') === 0));
  const unreadable = online.filter(machine => states?.get(machine.id)?.state === 'unreadable');
  // The server disclosure is said once for the page, beside the sources it governs.
  const consentable = online.some(machine => states?.get(machine.id)?.consentable === true);
  const unreadableCount = unreadable.length + locked.length;
  // Machines that share one known reason say it; mixed or unknown reasons keep the general line.
  const unreadableReasons = new Set([...locked.map(machine => machine.locked), ...unreadable.map(machine => states?.get(machine.id)?.reason)]);
  const unreadableReason = (unreadableReasons.size === 1 ? [...unreadableReasons][0] : null) ?? t('usage.board.sources.machinesUnreadable');
  const commands = useCurrentUiContextLocalCommands(!props.compact && unreadableCount ? [{ key: 'retry',
    title: `${t('usage.board.sources.machinesUnreadable')}: ${t('common.retry')}`,
    invoke: async (_input, context) => {
      if (locked.length) await sync.refreshMachines({ serverId: props.serverId, machineIds: locked.map(machine => machine.id) });
      const results = await Promise.all(unreadable.map(machine => retries.current.get(machine.id)?.(context)));
      const unsettled = results.find(result => result !== undefined && (!result.ok || isDeferredApprovalResult(result)));
      if (unsettled) return projectActionResultForCurrentUiCommand(unsettled);
      return results.every(result => result?.ok === true) ? { ok: true, result: { status: 'refreshed' } } : false;
    } }] : []);
  const emptyMachines = machines.length > 0 ? null
    : inventoryLoading ? <ItemLoadStateRows state={{ kind: 'loading' }} testID={`${props.testID}.loading`} />
    : noMachines && inventoryStatus !== 'idle'
      ? <SurfaceStateCard testID={`${props.testID}.unavailable`} kind="unavailable" replacesContent
          title={t('sidebarFooter.availableWhenHomeAnswers')} />
      : <SurfaceStateCard
          testID={`${props.testID}.empty`}
          kind="empty"
          replacesContent
          scene={noMachines ? 'noMachines' : undefined}
          title={t(noMachines ? 'usage.board.sources.noMachinesTitle' : 'usage.board.sources.emptyScopedTitle')}
          reason={t(noMachines ? 'usage.board.sources.noMachinesReason' : 'usage.board.sources.emptyScopedReason')}
          action={noMachines ? { ...addMachine, testID: `${props.testID}.addMachine` } : undefined}
        />;
  if (props.compact) return emptyMachines ?? <View testID={`${props.testID}.summary`} style={styles.machines}>
    <Text style={[styles.machineName, text.title]}>{t('projects.identity.machineCount', { count: machines.length })}</Text>
    {offlineCount > 0 ? <Text style={[styles.note, text.detail]}>{t('machines.widgets.body.fleet.offlineGroup', { count: offlineCount })}</Text> : null}
  </View>;
  const groupLine = (testID: string, count: number, status: string) => (
    <Text testID={`${props.testID}.${testID}`} style={[styles.note, text.detail]}
      accessibilityLabel={`${t('projects.identity.machineCount', { count })} · ${status}`}>
      {t('projects.identity.machineCount', { count })} · {status}
    </Text>
  );
  // What is counted leads (lab d2src "Happier usage first"): Happier sessions are always live, then
  // every machine's sources. Machines with nothing to show are grouped once below, one status each.
  return (
    <View testID={props.testID} style={styles.machines}
      onLayout={event => { const next = Math.round(event.nativeEvent.layout.width); setWidthPx(previous => previous === next ? previous : next); }}>
      <HappierSessionsSource wide={wide} offlineCount={offlineCount} testID={`${props.testID}.happier`} />
      {/* One Browse request opens every waiting source's outside sessions, as Work's page does, not a link per row. */}
      {emptyMachines ?? <OutsideBrowsePage testID={`${props.testID}.browse`}>
        {online.map((machine) => (
          <MachineSources
            key={machine.id}
            machineId={machine.id}
            machineName={machine.name}
            online
            homeDir={machine.homeDir}
            lifetime={props.lifetime}
            serverId={props.serverId}
            executor={props.executor}
            agentIds={props.input.agents}
            accountingSources={props.input.sources}
            onState={reportState}
            wide={wide}
            testID={`${props.testID}.machine.${machine.id}`}
          />
        ))}
      </OutsideBrowsePage>}
      {waiting ? <ItemLoadStateRows state={{ kind: 'loading' }} testID={`${props.testID}.machinesLoading`} /> : null}
      {importsLooking ? <ItemLoadStateRows state={{ kind: 'loading' }} rows={3} lines={2} testID={`${props.testID}.importsLoading`} /> : null}
      {importCoverage === 'unavailable'
        ? <SurfaceFreshnessLine testID={`${props.testID}.importCoverageUnavailable`} tone="warning"
            reason={t('usage.board.sources.importCoverageUnavailable')} />
        : importCoverage?.imports.map(row => {
          const machine = offlineById.get(row.machineId);
          if (!machine) return null;
          const label = t('usage.board.sources.importedRecords', {
            count: formatWithCachedNumberFormatter(row.recordCount, getPreferredLanguage()), records: row.recordCount,
          });
          return <View key={JSON.stringify([row.machineId, row.agentId])} style={[styles.source, styles.imported]}>
            <View style={styles.sourceMark}><UsageAgentMark agentId={row.agentId} serverId={props.serverId} /></View>
            <View style={styles.sourceBody}>
              <Text style={[styles.sourceTitle, text.title]}>{usageAgentTitle(row.agentId)} · {machine.name}</Text>
              <Text style={[styles.sourceSubtitle, text.detail]}>{formatUsageImportRange(label, row.firstObservedAtMs, row.lastObservedAtMs)}</Text>
              <Text style={[styles.sourceSubtitle, text.detail]}>{t('usage.board.sources.importReceivedAt', {
                time: formatUsageObservedAt(row.lastReceivedAtMs),
              })}</Text>
            </View>
          </View>;
        })}
      {unreadableCount + emptyCount > 0 ? <View style={styles.groups}>
        {unreadableCount > 0 ? (
          <SurfaceFreshnessLine
            testID={`${props.testID}.unreadableMachines`}
            tone="warning"
            reason={`${t('projects.identity.machineCount', { count: unreadableCount })} · ${unreadableReason}`}
            action={{ label: t('common.retry'), onPress: () => { void commands.invoke('retry'); } }}
          />
        ) : null}
        {emptyCount > 0 ? groupLine('emptyMachines', emptyCount, t('usage.board.sources.machineNone')) : null}
      </View> : null}
      {consentable ? <ConsentDisclosure testID={`${props.testID}.disclosure`} /> : null}
    </View>
  );
}

/** How a mounted machine reads in the grouped lines: its sources, or the one status it shares with others. */
type UsageSourcesMachineState = 'content' | 'none' | 'looking' | 'unreadable';
type UsageSourcesMachineReport = Readonly<{ state: UsageSourcesMachineState; consentable: boolean;
  /** Why it could not be read, when a person can act on it. */
  reason?: string }>;

/** A failed Machine read in the words other pages use for it; `undefined` for a fault nobody can act on. */
function usageSourceMachineReadReason(errorCode: string | undefined): string | undefined {
  if (errorCode === 'MACHINE_ENCRYPTION_UNAVAILABLE') return t('machine.lockedReason.missingKey');
  return isMachineUnreachableFailureCode(errorCode) ? resolveMachineAvailabilityReasonCopy('machine_offline') ?? undefined : undefined;
}

/** The one status a source shows, decided once: what it is, what to say, and how loudly. */
export type UsageSourceRowStatus = Readonly<{
  kind: 'found' | 'missing' | 'reading' | 'counted' | 'stopped' | 'failed' | 'unsupported';
  label: string;
  tone: 'ok' | 'active' | 'quiet' | 'warning';
  /** Records the Machine read that this Home has not counted: the usage numbers are short by them. */
  notCounted: number;
}>;

/**
 * One status per source from the Machine's source record. A source whose folder was never found and
 * that holds no counted history is `missing` (grouped quietly per machine); a source that cannot be
 * read says only that, never also "not readable yet" or an offer to resume.
 */
function usageSourceFailureLabel(errorCode: string | undefined, fallback: 'failed' | 'unavailable'): string {
  switch (errorCode) {
    case 'not_authorized': return t('usage.board.sources.permissionDenied');
    case 'source_invalid': return t('usage.board.sources.invalidSource');
    case 'source_unreachable':
    case 'source_unavailable': return t('usage.board.sources.folderUnavailable');
    case 'agent_error': return t('usage.board.sources.readerFailed');
    case 'timeout': return t('usage.board.sources.readTimedOut');
    case 'format_unsupported': return t('usage.board.sources.formatUnsupported');
    case 'native_ingest_unavailable': return t('usage.board.sources.importHomeUnavailable');
    case 'cancelled': return t('usage.board.sources.importCancelled');
    case 'plugin_activation_failed': return resolveReasonCopy({ kind: 'pluginRuntime', reasonCode: errorCode }).message;
    default: return t(fallback === 'failed' ? 'usage.board.sources.failed' : 'usage.board.sources.unavailable');
  }
}

export function resolveUsageSourceRowStatus(source: Pick<UsageSourceV1, 'consent' | 'status' | 'coverage' | 'root' | 'pendingCount' | 'asOfMs' | 'errorCode'>): UsageSourceRowStatus {
  if (source.consent === 'disabled' && source.status === 'found') return { kind: 'found', label: '', tone: 'quiet', notCounted: 0 };
  if (isUsageSourceMissing(source)) return { kind: 'missing', label: '', tone: 'quiet', notCounted: 0 };
  const notCounted = source.pendingCount;
  // A read in progress says how many are left in its own words.
  if (source.status === 'reading') return { kind: 'reading', tone: 'active', notCounted: 0, label: notCounted > 0
    ? t('usage.board.sources.reading', { count: formatWithCachedNumberFormatter(notCounted, getPreferredLanguage()), records: notCounted })
    : t('usage.board.sources.readingStarted') };
  if (source.status === 'error' || source.status === 'unavailable') return { kind: 'failed', tone: 'warning', notCounted,
    label: usageSourceFailureLabel(source.errorCode, source.status === 'error' ? 'failed' : 'unavailable') };
  if (source.status === 'unsupported' || source.coverage === 'unsupported')
    return { kind: 'unsupported', tone: 'quiet', notCounted, label: t('usage.board.sources.unsupported') };
  if (source.status === 'stopped' || source.consent === 'disabled') return { kind: 'stopped', tone: 'quiet', notCounted, label: t('usage.board.sources.stopped') };
  return { kind: 'counted', tone: 'ok', notCounted, label: source.coverage === 'partial' ? t('usage.board.sources.countedPartial')
    : source.asOfMs !== null ? t('usage.board.sources.countedAsOf', { time: formatUsageObservedAt(source.asOfMs) })
      // Nothing read yet is counted while records wait: their number is the whole status, never "up to date".
      : notCounted > 0 ? '' : t('usage.board.sources.counted') };
}

/** A status in words: what it is, then how many records the usage numbers are still short by. */
function usageSourceStatusText(label: string | null, notCounted: number): string {
  return [label, notCounted > 0 ? t('usage.board.sources.recordsNotCounted', {
    count: formatWithCachedNumberFormatter(notCounted, getPreferredLanguage()), records: notCounted,
  }) : null].filter(Boolean).join(' · ');
}

/**
 * Happier's own sessions are counted as they run on every machine: the first counted source, always live. Machines
 * that are offline are its meta (design clarity 1203 #18): their native sources are read when they are back.
 */
function HappierSessionsSource(props: Readonly<{ wide: boolean; offlineCount: number; testID: string }>) {
  const text = usePlanText();
  const { theme } = useUnistyles();
  const meta = [t('usage.board.sources.happierLive'),
    props.offlineCount > 0 ? t('usage.board.sources.machinesOffline', { count: props.offlineCount }) : null].filter(Boolean).join(' · ');
  const status = (
    <View style={[styles.stateLine, props.wide && styles.stateColumn]}>
      <Text testID={props.offlineCount > 0 ? `${props.testID}.offline` : undefined} style={[styles.stateText, text.detail]}
        numberOfLines={props.wide ? 1 : 2}>{meta}</Text>
    </View>
  );
  return (
    <View testID={props.testID} style={[styles.source, styles.happier]}>
      <View style={styles.sourceMark}>
        <Icon name="chats-circle" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
      </View>
      <View style={styles.sourceBody}>
        <Text style={[styles.sourceTitle, text.title]} numberOfLines={1}>{t('usage.board.sources.happierTitle')}</Text>
        <Text style={[styles.sourceSubtitle, text.detail]} numberOfLines={1}>{t('usage.board.sources.happierSubtitle')}</Text>
        {props.wide ? null : status}
      </View>
      {props.wide ? status : null}
    </View>
  );
}

function usageSourceImportLabel(run: UsageSourceImportV1): string {
  const count = formatWithCachedNumberFormatter(run.sessionCount, getPreferredLanguage());
  if (run.status === 'reading') return t('usage.board.sources.importReading', { count, sessions: run.sessionCount });
  if (run.status === 'failed') return usageSourceFailureLabel(run.errorCode, 'failed');
  const label = t('usage.board.sources.importComplete', { count, sessions: run.sessionCount });
  const start = run.dateRange?.startMs;
  const end = run.dateRange?.endMs;
  return start === undefined || end === undefined ? label : formatUsageImportRange(label, start, end);
}

function formatUsageImportRange(label: string, start: number, end: number): string {
  const day = (ms: number) => formatUsageCalendarDate(ms, -new Date(ms).getTimezoneOffset(),
    { month: 'short', day: 'numeric', ...(new Date(start).getFullYear() === new Date(end).getFullYear() ? {} : { year: 'numeric' }) });
  const from = day(start);
  const to = day(end);
  return t('usage.board.sources.importRange', { result: label, range: from === to ? from : `${from} – ${to}` });
}

/**
 * What leaves the machine, said in one line; the server's exact disclosure (what Stop and Delete history keep) is one
 * press away, as the page header's Details are (81 R9).
 */
function ConsentDisclosure(props: Readonly<{ testID: string }>) {
  const [expanded, setExpanded] = React.useState(false);
  const detailsLabel = t('common.details');
  const onToggle = React.useCallback(() => setExpanded(open => !open), []);
  useUsageDisclosureCommand(detailsLabel, expanded, onToggle);
  return <SurfaceFreshnessLine testID={props.testID} tone="neutral" glyph="lock"
    reason={expanded ? USAGE_SOURCE_CONSENT_DISCLOSURE : t('usage.board.sources.privacyShort')}
    action={{ label: expanded ? t('usage.showLess') : detailsLabel, testID: `${props.testID}.detail`, onPress: onToggle }} />;
}

const quotaAutomationReasonLabels = {
  invalid_local_usage_source: 'usage.board.sources.quotaAutomationPartial',
  account_settings_unavailable: 'usage.board.sources.quotaAutomationSettingsUnavailable',
  usage_hydration_failed: 'usage.board.sources.quotaAutomationHydrationFailed',
  quota_start_failed: 'usage.board.sources.quotaAutomationStartFailed',
} as const;

const MachineSources = React.memo(function MachineSources(
  props: Readonly<{
    machineId: string;
    machineName: string;
    online: boolean;
    homeDir?: string;
    lifetime: ServerAccountScopeLifetime;
    executor?: UsageSourcesHookOptions['executor'];
    serverId: string;
    testID: string;
    agentIds: readonly string[];
    accountingSources: readonly string[];
    wide: boolean;
    onState(machineId: string, report: UsageSourcesMachineReport, retry?: UsageSourcesController['discover']): void;
  }>,
) {
  const text = usePlanText();
  const { theme } = useUnistyles();
  const tracker = useOptionalPluginUiScrollActivityTracker();
  const shellRef = React.useRef<View | null>(null);
  const placement = useMeasuredNearViewport(tracker, shellRef, true, props.machineId);
  const { measure } = placement;
  // Until its place is measured a machine draws its rows: hiding them first drew a body short by every found row, which
  // grew once the page measured it (#6: +536 px on a warm revisit at 390). A far machine then holds its drawn height.
  const near = placement.near || !placement.measured;
  const [bodyHeight, setBodyHeight] = React.useState(0);
  const { controller, snapshot } = useUsageSourcesController({
    machineId: props.machineId,
    lifetime: props.lifetime,
    discoverWhileOnline: props.online,
    ...(props.executor ? { executor: props.executor } : {}),
  });
  const inScope = (source: UsageSourceV1) => matchesUsageSourceAccountingScope(source, props.accountingSources)
    && (!props.agentIds.length || props.agentIds.some(agentId =>
      areSameAgentRoutingIdentity(agentId, buildQualifiedPluginContributionKey(source.agent))));
  const scoped = selectUsageSourceDiscoveryInventory(snapshot.sources).filter(inScope);
  const dismissedSources = selectUsageSourceDiscoveryInventory(snapshot.dismissedSources).filter(inScope);
  const deletion = snapshot.historyDeletion;
  const partialDelete = deletion && 'local' in deletion ? deletion : null;
  const deleteSource = partialDelete && scoped.find(source => source.sourceId === partialDelete.sourceId);
  const rows = scoped.map(source => ({ source, status: resolveUsageSourceRowStatus(source) }));
  const tracked = rows.filter(row => row.status.kind !== 'found' && row.status.kind !== 'missing');
  const found = rows.filter(row => row.status.kind === 'found');
  // One Agent's folders sit together (what is counted first), so a name never repeats across separate status groups.
  const allListed = [...tracked, ...found].map(row => ({ ...row, agent: usageAgentTitle(usageSourceAgentKey(row.source)) }))
    .sort((a, b) => a.agent.localeCompare(b.agent));
  // An Agent with nothing readable here yet has nothing to act on: such Agents fold into one line, as missing ones do
  // (82B Sources #1, 82C B5), and each opens with its folder on demand. One whose outside sessions can be browsed folds
  // too: its browse stays mounted under the fold, so the page's Browse still lists those sessions.
  const unreadableAgents = new Set(groupUsageSourceRows(allListed)
    .filter(group => group.rows.every(row => row.status.kind === 'unsupported' && row.source.consent !== 'enabled'))
    .map(group => group.agentId));
  const listed = allListed.filter(row => !unreadableAgents.has(usageSourceAgentKey(row.source)));
  const unreadable = allListed.filter(row => unreadableAgents.has(usageSourceAgentKey(row.source)));
  const missing = rows.filter(row => row.status.kind === 'missing').map(row => row.source);
  const counted = scoped.filter(source => source.consent === 'enabled').length;
  const discovering = snapshot.pending.some(operation => operation.actionId === USAGE_SOURCE_DISCOVER_ACTION_ID);
  const machineQuota = useMachineField(props.machineId, 'daemonState', 'quotaAutomation', { serverId: props.serverId });
  // A plan account the daemon could not read is Limits' to say (Plans counts it as not read yet, 82C Sources #3);
  // Sources keeps only the Machine faults no other view reports.
  const quotaAutomation = machineQuota?.reason === 'invalid_local_usage_source' ? null : machineQuota;
  const quotaAutomationWarning = quotaAutomation ? (
    <SurfaceFreshnessLine testID={`${props.testID}.quotaAutomation`} tone="warning"
      reason={t(quotaAutomationReasonLabels[quotaAutomation.reason])} />
  ) : null;
  // One status per machine: an unreadable machine is never also "looking", and a machine with
  // nothing to show joins its group's single line instead of drawing a header of its own.
  const state: UsageSourcesMachineState = snapshot.approval
    || (snapshot.loaded && scoped.length + dismissedSources.length > 0)
    || snapshot.error
    || (quotaAutomation && (snapshot.loaded || snapshot.machineReadError)) ? 'content'
    : snapshot.machineReadError && !snapshot.loaded ? 'unreadable'
      : snapshot.loaded ? 'none' : 'looking';
  // Consent is asked where a source can be added or resumed (or is counted and can be stopped).
  const consentable = state === 'content' && [...tracked, ...found].some(row => row.status.kind !== 'unsupported' && row.status.kind !== 'failed'
    || row.source.consent === 'enabled');
  const retry = controller?.discover;
  const readReason = usageSourceMachineReadReason(snapshot.machineReadError?.errorCode);
  React.useEffect(() => { props.onState(props.machineId, { state, consentable, ...(state === 'unreadable' && readReason ? { reason: readReason } : {}) },
    state === 'unreadable' ? retry : undefined); }, [props.onState, props.machineId, state, consentable, readReason, retry]);
  React.useEffect(() => { if (state === 'content') measure(); }, [state, measure]);
  // A machine still being read holds a section's room (its header and the shared loading rows), so the page does not
  // move when its sources arrive (R138); a machine with nothing to show later joins its group's single line.
  if (state === 'looking') return (
    <View testID={`${props.testID}.looking`} style={[styles.machine, styles.machineDivided]}>
      <View style={styles.machineHeader}>
        <Icon name="desktop" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
        <Text style={[styles.machineName, text.title]} numberOfLines={1}>{props.machineName}</Text>
        <ActivitySpinner size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
      </View>
      {quotaAutomationWarning}
      {/* A revisit's controller opens on the last-known sources a frame later; until then the rows hold their count. */}
      <ItemLoadStateRows state={{ kind: 'loading' }} rows={readUsageSourcesLastKnown(props.lifetime, props.machineId)?.sources.length || 3} lines={2}
        accessibilityLabel={`${props.machineName} · ${t('usage.board.sources.machineLooking')}`} />
    </View>
  );
  if (state !== 'content') return null;
  const actionFailure = snapshot.error && snapshot.error !== partialDelete?.error
    ? presentActionExecutionFailure(snapshot.error, undefined, { closedCodesOnly: true }) : null;
  const rowProps = (source: UsageSourceV1) => ({
    source, snapshot, machineName: props.machineName,
    homeDir: props.homeDir, serverId: props.serverId, testID: `${props.testID}.source.${source.sourceId}`,
  });
  return (
    <View ref={shellRef} testID={props.testID} style={[styles.machine, styles.machineDivided]} onLayout={measure}>
      <View style={styles.machineHeader}>
        <Icon name="desktop" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
        <Text style={[styles.machineName, text.title]} numberOfLines={1}>{props.machineName}</Text>
        {counted > 0 ? (
          <Text style={[styles.machineStatus, text.detail]} numberOfLines={1}>{t('usage.board.sources.machineCounted', { count: counted })}</Text>
        ) : null}
        {discovering ? <ActivitySpinner size={ICON_SIZE.xs} color={theme.colors.text.tertiary} /> : null}
      </View>
      {quotaAutomationWarning}
      {/* A failed re-read is the machine's, said once here; each source below keeps its own last-known status (R140). */}
      {snapshot.machineReadError ? (
        <SurfaceFreshnessLine testID={`${props.testID}.readFailed`} tone="warning" reason={[t('usage.board.sources.machineReadFailed'), readReason].filter(Boolean).join(' ')}
          action={{ label: t('common.retry'), onPress: () => { void retry?.(); }, testID: `${props.testID}.readFailed.retry` }} />
      ) : null}
      {actionFailure ? <>
        <View accessibilityRole="alert">
          <NoticeLine testID={`${props.testID}.actionFailed`} iconName="warning" wrap
            iconColor={theme.colors.state.danger.foreground} title={actionFailure.reason} />
        </View>
        <TechnicalDetailsDisclosure title={t('approvals.technicalDetails')}
          testID={`${props.testID}.actionFailed.technicalDetails`} lines={actionFailure.technicalDetails} />
      </> : null}
      {snapshot.dismissalReadWarning ? (
        <SurfaceFreshnessLine testID={`${props.testID}.dismissalReadWarning`} tone="warning"
          reason={t('usage.board.sources.dismissalsUnreadable')} />
      ) : null}
      {snapshot.approval || (controller && allListed.length + missing.length + dismissedSources.length > 0) ? <View style={styles.machineBody}
        onLayout={event => { if (near) { const height = event.nativeEvent.layout.height; setBodyHeight(previous => previous === height ? previous : height); } }}>
      {!near ? <View style={{ height: bodyHeight }} /> : null}
      {near && snapshot.approval ? <Text style={[styles.note, text.detail]}>{t('usage.board.sources.approvalPending')}</Text> : null}
      {near && partialDelete && deleteSource ? (
        <SurfaceFreshnessLine testID={`${props.testID}.deleteSettlement`} tone="warning"
          reason={t(partialDelete.error.errorCode === 'usage_source_mutation_outcome_unknown'
            ? 'usage.board.sources.deleteUnconfirmed' : 'usage.board.sources.deleteRefused', {
            source: deleteSource.root.path ? formatPathRelativeToHome(deleteSource.root.path, props.homeDir)
              : usageAgentTitle(usageSourceAgentKey(deleteSource)),
            count: partialDelete.local.discardedPendingCount,
          })} />
      ) : null}
      {controller ? groupUsageSourceRows(listed).map(group => {
        const groupTestID = `${props.testID}.agent.${group.agentId}`;
        const renderImport = (testID: string) => near && group.latestImport
          ? <Text style={[styles.note, text.detail]} testID={`${testID}.import`}>{usageSourceImportLabel(group.latestImport)}</Text>
          : null;
        const renderListed = (row: UsageSourceListedRow, grouped?: UsageSourceGroupedRow) => {
          const rowIdentity = rowProps(row.source);
          const sourceProps = { ...rowIdentity, controller, importLine: grouped ? null : renderImport(rowIdentity.testID) };
          const renderRow = (outside: React.ReactNode) => row.status.kind === 'found'
            ? (near ? <FoundSourceRow {...sourceProps} wide={props.wide} outside={outside} grouped={grouped} /> : null)
            : <TrackedSourceRow {...sourceProps} status={row.status} wide={props.wide} visible={near} outside={outside} grouped={grouped} />;
          return row.source.externalSessionSource ? (
            <UsageExternalSessionCandidates key={row.source.sourceId} source={row.source} lifetime={props.lifetime}
              online={props.online} homeDir={props.homeDir} testID={`${sourceProps.testID}.outside`} visible={near}>{renderRow}</UsageExternalSessionCandidates>
          ) : <React.Fragment key={row.source.sourceId}>{renderRow(null)}</React.Fragment>;
        };
        return group.rows.length === 1 ? renderListed(group.rows[0]!)
          : <UsageSourceAgentGroup key={group.agentId} agentId={group.agentId} agent={group.agent} rows={group.rows}
            serverId={props.serverId} visible={near} renderRow={renderListed} testID={groupTestID} importLine={renderImport(groupTestID)} />;
      }) : null}
      {controller && unreadable.length > 0 ? (
        <NotReadableSources rows={unreadable} testID={`${props.testID}.notReadable`} visible={near}>
          {open => unreadable.map(row => {
            const sourceProps = { ...rowProps(row.source), controller, importLine: null };
            // Folded, a row draws only the outside sessions someone browsed; open, it is the source row with them under it.
            const renderRow = (outside: React.ReactNode) => open
              ? <TrackedSourceRow {...sourceProps} status={row.status} wide={props.wide} visible={near} outside={outside}
                grouped={{ statusSaid: true }} />
              : <SourceOutside>{outside}</SourceOutside>;
            return row.source.externalSessionSource ? (
              <UsageExternalSessionCandidates key={row.source.sourceId} source={row.source} lifetime={props.lifetime}
                online={props.online} homeDir={props.homeDir} testID={`${sourceProps.testID}.outside`} visible={near}>{renderRow}</UsageExternalSessionCandidates>
            ) : open ? <React.Fragment key={row.source.sourceId}>{renderRow(null)}</React.Fragment> : null;
          })}
        </NotReadableSources>
      ) : null}
      {controller && missing.length > 0 ? (
        <MissingSources sources={missing} controller={controller} machineName={props.machineName} serverId={props.serverId}
          busy={snapshot.pending} testID={`${props.testID}.missing`} visible={near} />
      ) : null}
      {controller && dismissedSources.length > 0 ? (
        <DismissedSources testID={`${props.testID}.dismissed`} visible={near}>
          {dismissedSources.map(source => (
            <FoundSourceRow key={source.sourceId} {...rowProps(source)} controller={controller} dismissed />
          ))}
        </DismissedSources>
      ) : null}
      </View> : null}
    </View>
  );
});

type UsageSourceListedRow = Readonly<{ source: UsageSourceV1; status: UsageSourceRowStatus; agent: string }>;
/** A root shown inside its Agent's group: the group names the Agent, and says the status its quiet roots share. */
type UsageSourceGroupedRow = Readonly<{ statusSaid: boolean }>;

/** One machine's roots per Agent, in the listed order (Agents by name). */
function groupUsageSourceRows(rows: readonly UsageSourceListedRow[]) {
  const groups = new Map<string, { agentId: string; agent: string; rows: UsageSourceListedRow[]; latestImport?: UsageSourceImportV1 }>();
  for (const row of rows) {
    const agentId = usageSourceAgentKey(row.source);
    const group = groups.get(agentId) ?? { agentId, agent: row.agent, rows: [], latestImport: undefined };
    group.rows.push(row);
    const run = row.source.latestImport;
    const previous = group.latestImport;
    if (run && (!previous || (run.status === 'reading' && previous.status !== 'reading')
        || (run.startedAtMs > previous.startedAtMs && (run.status === 'reading' || previous.status !== 'reading')))) {
      group.latestImport = run;
    }
    groups.set(agentId, group);
  }
  return [...groups.values()];
}

/** Roots that need the person (one failed to read, one waits to be added, one is reading) stay out of the fold. */
const USAGE_SOURCE_ACTIONABLE_KINDS: ReadonlySet<UsageSourceRowStatus['kind']> = new Set(['failed', 'found', 'reading']);
/** The order an Agent's summary counts its roots in: what needs the person first. */
const USAGE_SOURCE_GROUP_COUNTS = [
  ['failed', 'usage.board.sources.groupFailed'], ['found', 'usage.board.sources.groupToAdd'],
  ['reading', 'usage.board.sources.groupReading'], ['counted', 'usage.board.sources.groupCounted'],
  ['stopped', 'usage.board.sources.groupStopped'], ['unsupported', 'usage.board.sources.groupNotReadable'],
] as const satisfies readonly (readonly [UsageSourceRowStatus['kind'], string])[];

/**
 * One Agent's roots on one machine (a fleet can hold dozens): the Agent once, one line that counts its roots by state,
 * the roots that need the person, and the rest behind Show all when it hides more than one. A status every quiet root shares is said once, in the
 * summary, not under each root.
 */
function UsageSourceAgentGroup(props: Readonly<{
  agentId: string;
  agent: string;
  rows: readonly UsageSourceListedRow[];
  serverId: string;
  visible: boolean;
  importLine: React.ReactNode;
  renderRow: (row: UsageSourceListedRow, grouped: UsageSourceGroupedRow) => React.ReactNode;
  testID: string;
}>) {
  const text = usePlanText();
  const [open, setOpen] = React.useState(false);
  const actionable = props.rows.filter(row => USAGE_SOURCE_ACTIONABLE_KINDS.has(row.status.kind));
  const quiet = props.rows.filter(row => !USAGE_SOURCE_ACTIONABLE_KINDS.has(row.status.kind));
  // One quiet root is a row, not a fold: Show all would take the same room to hide it.
  const folds = quiet.length > 1;
  const quietLabels = new Set(quiet.map(row => row.status.label));
  const oneStatus = new Set(props.rows.map(row => row.status.kind)).size === 1 && quietLabels.size === 1;
  // The folded roots' uncounted records are said here; a root outside the fold says its own.
  const summary = usageSourceStatusText([t('usage.board.sources.folderCount', { count: props.rows.length }),
    ...(oneStatus ? [quiet[0]!.status.label] : USAGE_SOURCE_GROUP_COUNTS.flatMap(([kind, key]) => {
      const count = props.rows.filter(row => row.status.kind === kind).length;
      return count ? [t(key, { count })] : [];
    }))].filter(Boolean).join(' · '), folds ? quiet.reduce((total, row) => total + row.status.notCounted, 0) : 0);
  const statusSaid = folds && quietLabels.size === 1;
  if (!props.visible) return null;
  return (
    <View testID={props.testID} style={styles.agentGroup}>
      <View style={styles.source}>
        <View style={styles.sourceMark}><UsageAgentMark agentId={props.agentId} serverId={props.serverId} /></View>
        <View style={styles.sourceBody}>
          <Text style={[styles.sourceTitle, text.title]} numberOfLines={1}>{props.agent}</Text>
          <Text testID={`${props.testID}.summary`} style={[styles.sourceSubtitle, text.detail]}>{summary}</Text>
          {props.importLine}
        </View>
      </View>
      {actionable.map(row => props.renderRow(row, { statusSaid: false }))}
      {open || !folds ? quiet.map(row => props.renderRow(row, { statusSaid })) : null}
      {folds ? <View style={styles.textEdge}>
        <UsageShowAllRows label={props.agent} total={props.rows.length} hidden={open ? 0 : quiet.length} expanded={open}
          onToggle={() => setOpen(value => !value)} testID={`${props.testID}.more`} />
      </View> : null}
    </View>
  );
}

function DismissedSources(props: Readonly<{ testID: string; visible: boolean; children: React.ReactNode }>) {
  const [open, setOpen] = React.useState(false);
  const label = t('usage.board.sources.dismissedSources');
  const toggle = useUsageDisclosureCommand(label, open, () => setOpen(value => !value), props.visible);
  if (!props.visible) return null;
  return (
    <View testID={props.testID} style={styles.missing}>
      <View style={styles.missingLine}>
        <RoundButton size="small" display="inverted" title={open ? t('common.done') : label}
          onPress={toggle} testID={`${props.testID}.toggle`} />
      </View>
      {open ? props.children : null}
    </View>
  );
}

const usageSourceAgentKey = (source: UsageSourceV1) =>
  normalizeBundledAgentRoutingId(buildQualifiedPluginContributionKey(source.agent));

type SourceRowProps = Readonly<{
  source: UsageSourceV1;
  /** Shown inside its Agent's group (`UsageSourceAgentGroup`). */
  grouped?: UsageSourceGroupedRow;
  snapshot: UsageSourcesSnapshot;
  controller: UsageSourcesController;
  machineName: string;
  outside?: React.ReactNode;
  importLine?: React.ReactNode;
  homeDir?: string;
  serverId: string;
  testID: string;
}>;

function useSourceFolderPrompt(controller: UsageSourcesController, sourceId: string, root: string | null, agent: string, machineName: string) {
  const Bridge = useCurrentUiContextCommandBridge();
  return React.useCallback(async (context: ActionExecutorContext): Promise<CurrentUiContextVoiceInvocationOutcome> => {
    let confirmedContext: ActionExecutorContext | undefined;
    const next = await Modal.prompt(
      t('usage.board.sources.folderPromptTitle'),
      t('usage.board.sources.folderPromptMessage', { agent, machine: machineName }),
      { defaultValue: root ?? '', placeholder: root ?? '~', commandBridge: Bridge,
        onConfirmContext: confirming => { confirmedContext = confirming; } },
    );
    if (next === null) return { ok: false, code: 'cancelled', errorCode: 'cancelled' };
    const proposed = next.trim();
    if (!proposed || proposed === root) return { ok: true, result: { status: 'unchanged' } };

    // The Machine expands and validates the path with its own home-directory owner.
    const settled = await controller.setRoot(sourceId, proposed, confirmedContext ?? context);
    if (!settled.ok || isDeferredApprovalResult(settled)) return projectActionResultForCurrentUiCommand(settled);
    // The confirming person updates the mounted row. The caller receives the root Action's observation.
    const project = getActionSpec(USAGE_SOURCE_ROOT_SET_ACTION_ID).projectObservationOutput;
    const observed = projectNativeJsonValueForTransport(project?.(settled.result) ?? {});
    return projectActionResultForCurrentUiCommand({
      ...settled,
      result: { ...(isJsonObject(observed) ? observed : {}), status: 'changed' },
    });
  }, [controller, sourceId, root, agent, machineName, Bridge]);
}

/** Shared identity and effects of one source row: its name, folder and the Actions behind its controls. */
function useSourceRow(props: SourceRowProps, visible = true) {
  const { source, controller } = props;
  const agentId = usageSourceAgentKey(source);
  const agent = usageAgentTitle(agentId);
  const busy = props.snapshot.pending.some(operation => operation.sourceId === source.sourceId && operation.actionId !== USAGE_SOURCE_GET_ACTION_ID);
  const folder = source.root.path ? formatPathRelativeToHome(source.root.path, props.homeDir) : t('usage.board.sources.defaultFolder');
  const accessibilityContext = `${folder}, ${props.machineName}`;
  const changeFolder = useSourceFolderPrompt(controller, source.sourceId, source.root.path, agent, props.machineName);
  const commands = useCurrentUiContextLocalCommands(visible && !busy ? [{ key: 'change-folder',
    title: t('usage.board.sources.changeFolder'), description: `${props.testID}.folder`,
    invoke: (_input, context) => changeFolder(context) }] : []);
  return { agentId, agent, busy, folder, accessibilityContext, changeFolder: async () => { await commands.invoke('change-folder'); } };
}

function SourceIdentity(props: Readonly<{ agentId: string; agent: string; folder: string; serverId: string; grouped?: boolean;
  children?: React.ReactNode }>) {
  const text = usePlanText();
  return (
    <>
      {/* In its Agent's group the group names the Agent: the root is its folder, on the group title's edge. */}
      <View style={styles.sourceMark}>{props.grouped ? <View style={styles.groupedMark} />
        : <UsageAgentMark agentId={props.agentId} serverId={props.serverId} />}</View>
      <View style={styles.sourceBody}>
        {props.grouped ? null : <Text style={[styles.sourceTitle, text.title]} numberOfLines={1}>{props.agent}</Text>}
        {/* Same-name folders differ at their end ("…-acct-a", "…-acct-b"): the path gives up its middle. */}
        <MiddleEllipsisText style={[styles.sourceSubtitle, text.detail]} value={props.folder} />
        {props.children}
      </View>
    </>
  );
}

/**
 * A Source's outside sessions sit under its row on the text edge, across the row's whole width: beside the row's
 * controls the list had a phone's narrowest column and cut every title short (80B B1).
 */
function SourceOutside(props: Readonly<{ children: React.ReactNode }>) {
  return props.children ? <View style={styles.textEdge}>{props.children}</View> : null;
}

/** A source the machine reads or has read: one status, the Counted switch (consent) and its options menu. */
function TrackedSourceRow(props: SourceRowProps & Readonly<{ status: UsageSourceRowStatus; wide: boolean; visible: boolean }>) {
  const text = usePlanText();
  const { theme } = useUnistyles();
  const { source, controller, status } = props;
  const { agentId, agent, busy, folder, accessibilityContext, changeFolder } = useSourceRow(props, props.visible);
  const deletion = props.snapshot.historyDeletion?.sourceId === source.sourceId ? props.snapshot.historyDeletion : null;
  const enabled = source.consent === 'enabled';
  const retained = enabled || source.status === 'stopped' || source.pendingCount > 0 || source.asOfMs !== null;
  // Counting can be switched off whenever it is on; it can be switched on only where the source is readable.
  const switchable = enabled || status.kind === 'stopped';
  const actions: ItemAction[] = [
    ...folderActions(props.testID, source, controller, busy, changeFolder),
    ...(retained ? [{ id: `${props.testID}.delete`, title: t('usage.board.sources.deleteHistory'), icon: 'trash' as const, destructive: true,
      disabled: busy, onPress: () => { void controller.deleteHistory(source.sourceId); } }] : []),
  ];
  // In its Agent's group a shared status is the group's to say; the records this root has not counted stay its own.
  const statusText = usageSourceStatusText(props.grouped?.statusSaid ? null : status.label, status.notCounted);
  // Retry says that it runs and, when the same failure comes back, when it last tried.
  const [retry, setRetry] = React.useState<Readonly<{ running: boolean; triedAtMs: number | null }>>({ running: false, triedAtMs: null });
  const retryRead = async () => {
    setRetry(current => ({ ...current, running: true }));
    const answered = (await controller.refresh(source.sourceId)).ok;
    setRetry(current => ({ running: false, triedAtMs: answered ? Date.now() : current.triedAtMs }));
  };
  const stateLine = status.kind === 'failed' ? (
    <SurfaceFreshnessLine testID={`${props.testID}.failed`} tone="warning" asOf={source.asOfMs} busy={retry.running}
      reason={[statusText, retry.triedAtMs === null ? null : t('usage.board.sources.triedAgain', { time: formatUsageObservedAt(retry.triedAtMs) })]
        .filter(Boolean).join(' · ')}
      action={{ label: t('common.retry'), busy: retry.running, onPress: retryRead }} />
  ) : (
    <View style={[styles.stateLine, props.wide && styles.stateColumn]}>
      {status.kind === 'reading' ? <ActivitySpinner size={ICON_SIZE.xs} color={theme.colors.text.link} /> : null}
      <Text style={[styles.stateText, text.detail]}>{statusText}</Text>
    </View>
  );
  const inlineState = props.wide && status.kind !== 'failed';
  const shownState = statusText ? stateLine : null;
  return props.visible ? <>
    <View testID={props.testID} style={styles.source} accessibilityState={{ busy }}>
      <SourceIdentity agentId={agentId} agent={agent} folder={folder} serverId={props.serverId} grouped={props.grouped !== undefined}>
        {props.importLine}
        {inlineState ? null : shownState}
        {deletion && 'deletedEventCount' in deletion
          ? <Text style={[styles.note, text.detail]}>{t('usage.board.sources.deleted', { count: deletion.deletedEventCount })}</Text> : null}
      </SourceIdentity>
      {inlineState ? shownState : null}
      <View style={styles.controls}>
        <Switch testID={`${props.testID}.counted`} value={enabled} disabled={busy || !switchable}
          accessibilityLabel={`${t('usage.board.sources.countedToggle', { agent })}, ${accessibilityContext}`}
          onValueChange={next => { void (next ? controller.setConsent(source.sourceId, true) : controller.stop(source.sourceId)); }} />
        <SourceOptions testID={props.testID} agent={agent} accessibilityContext={accessibilityContext} actions={actions} />
      </View>
    </View>
    <SourceOutside>{props.outside}</SourceOutside>
  </> : null;
}

/** A source found on the machine and not counted yet: what it is, where it is, Add; Not now waits in its menu. */
function FoundSourceRow(props: SourceRowProps & Readonly<{ dismissed?: boolean; wide?: boolean }>) {
  const { source, controller } = props;
  const { agentId, agent, busy, folder, accessibilityContext, changeFolder } = useSourceRow(props, !props.dismissed);
  if (props.dismissed) return (
    <View testID={props.testID} style={styles.source} accessibilityState={{ busy }}>
      <SourceIdentity agentId={agentId} agent={agent} folder={folder} serverId={props.serverId} />
      <View style={styles.controls}>
        <RoundButton size="small" display="secondary" title={t('common.restore')} loading={busy}
          accessibilityLabel={`${t('common.restore')}: ${agent}, ${accessibilityContext}`}
          onPress={() => { void controller.restore(source.sourceId); }} testID={`${props.testID}.restore`} />
      </View>
    </View>
  );
  const actions: ItemAction[] = [
    ...folderActions(props.testID, source, controller, busy, changeFolder),
    { id: `${props.testID}.notNow`, title: t('usage.board.sources.notNow'), icon: 'eye-slash', disabled: busy,
      onPress: () => { void controller.notNow(source.sourceId); } },
  ];
  const add = (
    <RoundButton size="small" display="secondary" title={t('usage.board.sources.add')} loading={busy}
      accessibilityLabel={`${t('usage.board.sources.add')}: ${agent}, ${accessibilityContext}`}
      onPress={() => { void controller.setConsent(source.sourceId, true); }} testID={`${props.testID}.add`} />
  );
  // Phones recompose: only one action stays beside the label, so Add moves beneath the folder and the menu keeps the
  // row's end (lab d2src-P, VISUAL-344 D15).
  const addBeneath = props.wide === false;
  return (<>
    <View testID={props.testID} style={styles.source} accessibilityState={{ busy }}>
      <SourceIdentity agentId={agentId} agent={agent} folder={folder} serverId={props.serverId} grouped={props.grouped !== undefined}>
        {props.importLine}
        {addBeneath ? <View style={styles.addBeneath}>{add}</View> : null}
      </SourceIdentity>
      <View style={styles.controls}>
        {addBeneath ? null : add}
        <SourceOptions testID={props.testID} agent={agent} accessibilityContext={accessibilityContext} actions={actions} />
      </View>
    </View>
    <SourceOutside>{props.outside}</SourceOutside>
    </>
  );
}

/** Folder choices every source row offers behind its options menu. */
function folderActions(testID: string, source: UsageSourceV1, controller: UsageSourcesController, busy: boolean,
  changeFolder: () => Promise<void>): ItemAction[] {
  return [
    { id: `${testID}.folder`, title: t('usage.board.sources.changeFolder'), icon: 'folder', disabled: busy, onPress: () => { void changeFolder(); } },
    ...(source.root.kind === 'override' ? [{ id: `${testID}.defaultFolder`, title: t('usage.board.sources.useDefaultFolder'), icon: 'folder-open' as const,
      disabled: busy, onPress: () => { void controller.setRoot(source.sourceId, null); } }] : []),
  ];
}

function SourceOptions(props: Readonly<{ testID: string; agent: string; accessibilityContext: string; actions: ItemAction[] }>) {
  const label = `${t('usage.board.sources.sourceOptions', { agent: props.agent })}, ${props.accessibilityContext}`;
  const [open, setOpen] = React.useState(false);
  const toggle = useUsageDisclosureCommand(label, open, () => setOpen(value => !value));
  return <ItemRowActions title={label} actions={props.actions} overflowOnly
    overflowOpen={open} onOverflowOpenChange={next => { if (next !== open) toggle(); }}
    overflowTriggerTestID={`${props.testID}.options`} overflowTriggerAccessibilityLabel={label} />;
}

const MISSING_NAMED = 2;

/** One line however many Agents it names: the first two by name, the rest counted (82 #14). */
function nameUsageSourceAgents(agents: readonly string[]): string {
  return agents.length > MISSING_NAMED + 1 ? `${agents.slice(0, MISSING_NAMED).join(', ')} +${agents.length - MISSING_NAMED}`
    : agents.join(', ');
}

/** Agents with nothing readable on this machine yet: one quiet line with what they leave uncounted, their folders behind Show all. */
function NotReadableSources(props: Readonly<{ rows: readonly UsageSourceListedRow[]; testID: string; visible: boolean;
  children: (open: boolean) => React.ReactNode }>) {
  const text = usePlanText();
  const [open, setOpen] = React.useState(false);
  const line = t('usage.board.sources.notReadableAgents', { agents: nameUsageSourceAgents([...new Set(props.rows.map(row => row.agent))]) });
  // Open, each folder says its own.
  const said = open ? line : usageSourceStatusText(line, props.rows.reduce((total, row) => total + row.status.notCounted, 0));
  const toggle = useUsageDisclosureCommand(line, open, () => setOpen(value => !value), props.visible);
  if (!props.visible) return null;
  return (
    <View testID={props.testID} style={styles.missing}>
      <View style={styles.missingLine}>
        <Text style={[styles.note, text.detail, styles.missingText]} accessibilityLabel={said}>{said}</Text>
        <RoundButton size="small" display="inverted" title={t(open ? 'common.done' : 'usage.showAll')}
          onPress={toggle} testID={`${props.testID}.toggle`} />
      </View>
      {props.children(open)}
    </View>
  );
}

/** Agents whose folder was not found on this machine: one quiet line, with a folder choice per Agent on demand. */
function MissingSources(props: Readonly<{
  sources: readonly UsageSourceV1[];
  controller: UsageSourcesController;
  machineName: string;
  serverId: string;
  busy: UsageSourcesSnapshot['pending'];
  testID: string;
  visible: boolean;
}>) {
  const text = usePlanText();
  const [open, setOpen] = React.useState(false);
  const toggle = useUsageDisclosureCommand(t('usage.board.sources.chooseFolders'), open, () => setOpen(value => !value), props.visible);
  if (!props.visible) return null;
  const agents = [...new Set(props.sources.map(source => usageAgentTitle(usageSourceAgentKey(source))))];
  // Each is named under Choose folders.
  const line = t('usage.board.sources.notFoundAgents', { agents: nameUsageSourceAgents(agents) });
  return (
    <View testID={props.testID} style={styles.missing}>
      <View style={styles.missingLine}>
        <Text style={[styles.note, text.detail, styles.missingText]} accessibilityLabel={line}>{line}</Text>
        <RoundButton size="small" display="inverted" title={t(open ? 'common.done' : 'usage.board.sources.chooseFolders')}
          onPress={toggle} testID={`${props.testID}.toggle`} />
      </View>
      {open ? props.sources.map(source => (
        <MissingSourceRow key={source.sourceId} source={source} controller={props.controller} machineName={props.machineName}
          serverId={props.serverId} busy={props.busy.some(operation => operation.sourceId === source.sourceId)}
          testID={`${props.testID}.${source.sourceId}`} />
      )) : null}
    </View>
  );
}

function MissingSourceRow(props: Readonly<{ source: UsageSourceV1; controller: UsageSourcesController; machineName: string;
  serverId: string; busy: boolean; testID: string }>) {
  const text = usePlanText();
  const agentId = usageSourceAgentKey(props.source);
  const agent = usageAgentTitle(agentId);
  const choose = useSourceFolderPrompt(props.controller, props.source.sourceId, null, agent, props.machineName);
  const commands = useCurrentUiContextLocalCommands(!props.busy ? [{ key: 'choose-folder',
    title: t('usage.board.sources.changeFolder'), description: `${props.testID}.folder`,
    invoke: (_input, context) => choose(context) }] : []);
  return (
    <View testID={props.testID} style={styles.missingRow}>
      <UsageAgentMark agentId={agentId} serverId={props.serverId} />
      <Text style={[styles.sourceSubtitle, text.detail, styles.missingText]} numberOfLines={1}>{agent}</Text>
      <RoundButton size="small" display="inverted" title={t('usage.board.sources.changeFolder')} disabled={props.busy}
        onPress={() => { void commands.invoke('choose-folder'); }} testID={`${props.testID}.folder`} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  machines: {
    gap: theme.space.s4,
  },
  happier: {
    paddingVertical: theme.space.s12,
  },
  groups: {
    gap: theme.space.s4,
    paddingTop: theme.space.s8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
  },
  machine: {
    gap: theme.space.s12,
    paddingVertical: theme.space.s12,
  },
  machineDivided: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
  },
  // Two-line facts under each name: room between sources keeps a source's own lines together.
  imported: {
    paddingVertical: theme.space.s4,
  },
  machineBody: {
    gap: theme.space.s12,
  },
  machineHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    minWidth: 0,
  },
  machineName: {
    ...Typography.default('semiBold'),
    color: theme.colors.text.primary,
    flexShrink: 1,
  },
  machineStatus: {
    ...Typography.default(),
    color: theme.colors.text.secondary,
    flexShrink: 1,
  },
  source: {
    flexDirection: 'row',
    gap: theme.space.s12,
    alignItems: 'flex-start',
    paddingLeft: theme.space.s4,
  },
  // Wide rows read as the lab's table: identity, then the status in the row's trailing meta column (right-aligned, beside
  // Counted and its menu), never floating mid-row where the identity ends (USAGE-DESIGN-PASS-57 #16).
  stateColumn: {
    flexShrink: 1,
    marginTop: 0,
    alignSelf: 'center',
    justifyContent: 'flex-end',
  },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
    alignSelf: 'center',
  },
  addBeneath: {
    alignSelf: 'flex-start',
    paddingTop: theme.space.s8,
  },
  missing: {
    gap: theme.space.s8,
    paddingLeft: theme.space.s4,
  },
  missingLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    minWidth: 0,
  },
  missingText: {
    flex: 1,
    minWidth: 0,
  },
  missingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
  },
  sourceMark: {
    paddingTop: theme.space.s2,
  },
  // A grouped root keeps the mark's column empty, so its folder starts on the group title's edge.
  groupedMark: {
    width: ICON_SIZE.sm,
  },
  agentGroup: {
    gap: theme.space.s12,
  },
  // The text edge of a source row (mark column and its gap): a group's footer and a source's outside sessions start here.
  textEdge: {
    paddingLeft: theme.space.s4 + ICON_SIZE.sm + theme.space.s12,
  },
  sourceBody: {
    flex: 1,
    minWidth: 0,
    gap: theme.space.s2,
  },
  sourceTitle: {
    ...Typography.default('semiBold'),
    color: theme.colors.text.primary,
  },
  sourceSubtitle: {
    ...Typography.default(),
    color: theme.colors.text.secondary,
  },
  stateLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    marginTop: theme.space.s6,
  },
  stateText: {
    ...Typography.default(),
    color: theme.colors.text.secondary,
    flexShrink: 1,
    fontVariant: ['tabular-nums'],
  },
  note: {
    ...Typography.default(),
    color: theme.colors.text.tertiary,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.space.s8,
    marginTop: theme.space.s10,
  },
}));
