import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type {
  MachineProcessesAnswerV1,
  MachineProcessesScopedDetailV1,
  OwnerRowV1,
  ProcessRowV1,
  ScopedProcessOwnerV1,
  ScopedProcessRowV1,
  SessionProcessTotalV1,
} from '@happier-dev/protocol/machines/processes/machineProcessesV1';

import {
  usePaneHeaderSlotContent,
  type PaneHeaderLine,
  type PaneHeaderLineSegment,
} from '@/components/appShell/panes/paneHeaderSlot';
import { PaneHeaderLineView } from '@/components/appShell/panes/PaneHeader';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { MachinePortActionsProvider } from '@/components/machines/localServices/MachinePortActions';
import { MachineOfflineNotice } from '@/components/machines/page/MachineOfflineNotice';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { MachineTabSubHead } from '@/components/machines/page/MachineTabSubHead';
import { OwnerMeters } from '@/components/machines/processes/OwnerMeters';
import {
  ProcessesCollection,
  useProcessesCollectionModel,
} from '@/components/machines/processes/ProcessesCollection';
import { ProcessesDetailView } from '@/components/machines/processes/ProcessesDetailView';
import { ProcessesShowDetailsContext } from '@/components/machines/processes/ProcessRowMenu';
import { ProcessesStateCard } from '@/components/machines/processes/ProcessesStateCard';
import {
  describeProcessListIdentity,
  useProcessOwnerTitles,
} from '@/components/machines/processes/processOwnerIdentity';
import {
  useProcessesCollectionAnatomy,
} from '@/components/machines/processes/processesCollectionAnatomy';
import {
  buildMachineProcessesView,
  type ProcessesItem,
  type ProcessRowReadings,
  type ProcessesSort,
} from '@/components/machines/processes/processesPresentation';
import {
  ProcessesControllerContext,
  useProcessesController,
} from '@/components/machines/processes/useProcessesController';
import { useStableProcessOrder } from '@/components/machines/processes/useStableProcessOrder';
import { readMachinePublishedResources } from '@/components/machines/summary/machineResourceSentences';
import { resolveMachineCpuCapacityCores } from '@/components/machines/vitals/machineVitalsPresentation';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SidePaneInspectorSections } from '@/components/ui/lists/SidePaneInspectorSections';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { MachineDaemonRpcFailure } from '@/sync/domains/machines/machineDaemonRpcErrors';
import { useScopedMachineProcesses, type SessionResourcesConnection } from '@/sync/domains/machines/processes/useMachineProcesses';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { Session } from '@/sync/domains/state/storageTypes';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { nextMessageStartsSession } from '@/sync/domains/session/control/sessionStartAccess';
import { canSendUserMessageToSession } from '@/sync/domains/session/input/sessionMessageSendEligibility';
import { useServerScopedMachine, useSessionSelector, useSetting } from '@/sync/store/hooks';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

const EMPTY_METRICS = { processCount: 0, memoryBytes: null };
const EMPTY_ITEMS: readonly ProcessesItem[] = [];

function processNumbers(total: SessionProcessTotalV1) {
  return total.state === 'empty'
    ? EMPTY_METRICS
    : {
        processCount: total.processCount,
        memoryBytes:
          total.memoryBytes.state === 'known' ? total.memoryBytes.value : null,
        ...(total.cpuPercent.state === 'known'
          ? { cpuPercent: total.cpuPercent.value }
          : {}),
      };
}

/** `held`: the answer is last-known, so it carries no CPU rate as current. */
function toProcessRow({ cpuPercent, memoryBytes, browserGroup, ...presentation }: ScopedProcessRowV1, held = false): ProcessRowV1 {
  return { ...presentation, ...(!held && cpuPercent.state === 'known' ? { cpuPercent: cpuPercent.value } : {}),
    memoryBytes: memoryBytes.state === 'known' ? memoryBytes.value : null,
    ...(browserGroup ? { browserGroup: { memberRefs: browserGroup.memberRefs, totals: processNumbers(browserGroup.total) } } : {}) };
}

type LiveDetail = Extract<MachineProcessesScopedDetailV1, { state: 'live' }>;

/**
 * The scoped answer in the shared Processes shape, in one pass: the Machine answer the list builder reads, and each
 * row's own reading (measured 0, measuring, couldn't be measured), which the builder carries onto its process item.
 */
function toProcessesInput(machineId: string, detail: LiveDetail) {
  const readings = new Map<string, ProcessRowReadings>();
  const toOwnerRow = (owner: ScopedProcessOwnerV1, total: SessionProcessTotalV1): OwnerRowV1 => ({ ...owner, totals: processNumbers(total),
    members: owner.members.map(row => { readings.set(row.ref, { cpu: row.cpuPercent, memory: row.memoryBytes }); return toProcessRow(row); }) });
  const answer: MachineProcessesAnswerV1 = { v: 1, state: 'live', machineId, platform: detail.platform, evidenceModel: detail.evidenceModel,
    capturedAtMs: detail.observedAtMs, leftBehind: [], totals: { happier: processNumbers(detail.total), leftBehind: EMPTY_METRICS },
    owners: [...(detail.sessionOwner ? [toOwnerRow(detail.sessionOwner, detail.total)] : []),
      ...detail.associatedOwners.map(({ total, ...owner }) => toOwnerRow(owner, total))] };
  return { answer, readings };
}


const groupOf = (item: ProcessesItem) => item.group;

/**
 * What the body draws, decided once from the answer and the connection (labs r3, r3b): a cause card, loading, an
 * answered empty (nothing runs for this Session nor anything it linked, never drawn as loading), or the answer.
 */
export function resolveSessionResourcesBodyState(detail: MachineProcessesScopedDetailV1 | null,
  connection: SessionResourcesConnection, failure: MachineDaemonRpcFailure | undefined): 'unavailable' | 'loading' | 'empty' | 'answer' {
  const live = detail?.state === 'live' ? detail : null;
  if (detail?.state === 'unavailable' || connection === 'refused' || (!live && (!!failure || connection === 'offline' || connection === 'stale'))) return 'unavailable';
  if (detail?.state === 'empty') return 'empty';
  // The Machine stopped answering: "nothing is running" is no longer known, and the cause card offers Retry.
  if (live && live.total.state === 'empty' && live.associatedOwners.length === 0 && !live.sessionOwner?.hostedSession) return connection === 'stale' ? 'unavailable' : 'empty';
  return live ? 'answer' : 'loading';
}

/**
 * Whether the empty state may say that the next message starts the Session: the composer's own two facts. A Session
 * that ended and can't be resumed takes no message, so nothing may promise that one starts it.
 */
export function resourcesMessageStartsSession(session: Session, serverId: string,
  policy: Parameters<typeof nextMessageStartsSession>[1], machine?: Parameters<typeof nextMessageStartsSession>[3]): boolean {
  return nextMessageStartsSession(session, policy, undefined, machine) && canSendUserMessageToSession(session, { serverId });
}
const selectSessionAgentId = (session: Session | null) => session ? readSessionPresentationAgentId(session) : null;

type Presentation = Readonly<{
  /** `page`: the phone's pushed Resources, with its own head and Back to Session Info. */
  presentation?: 'pane' | 'page';
  onBack?: () => void;
}>;

/** The drilled-in process when the host owns it (the phone route pushes Process Detail, so its native Back returns here). */
type DrillIn = Readonly<{ processRef?: string | null; onProcessRefChange?: (ref: string | null) => void }>;

/**
 * The Session's Resources (plan Session Resources F1, labs r3 and r3b): reads the scoped detail for the Session and its
 * Machine's facts, and hands them to {@link SessionResourcesBody}.
 */
export const SessionResourcesView = React.memo(function SessionResourcesView(props: Readonly<{
  serverId: string; machineId: string; sessionId: string; active?: boolean;
}> & Presentation & DrillIn) {
  const { machineId, serverId, sessionId } = props;
  const presence = useMachinePresenceSummary(serverId, machineId);
  // Select the published state by reference and read it once per change; a parsed object in the selector never settles.
  const daemonState = useServerScopedMachine(serverId, machineId, React.useCallback(machine => machine?.daemonState, []));
  const host = React.useMemo(() => readMachinePublishedResources(daemonState)?.host ?? null, [daemonState]);
  const agentId = useSessionSelector(sessionId, serverId, selectSessionAgentId);
  const resumePolicy = useSetting('sessionInactiveResumePolicy');
  const managedInputRuntime = useServerScopedMachine(serverId, machineId, React.useCallback(machine => machine?.managedInputRuntime, []));
  const messageStartsSession = useSessionSelector(sessionId, serverId, React.useCallback((session: Session | null) =>
    session !== null && resourcesMessageStartsSession(session, serverId, resumePolicy, { managedInputRuntime }), [managedInputRuntime, resumePolicy, serverId]));
  const [ownRef, setOwnRef] = React.useState<string | null>(null);
  const controlled = props.onProcessRefChange !== undefined;
  const processRef = controlled ? props.processRef ?? null : ownRef;
  const setProcessRef = props.onProcessRefChange ?? setOwnRef;
  const selector = React.useMemo(() => ({ kind: 'detail' as const, sessionId, ...(processRef ? { process: { ref: processRef } } : {}) }),
    [processRef, sessionId]);
  const reading = useScopedMachineProcesses({ machineId, serverId, selector, active: props.active });
  const detail = reading.answer?.kind === 'detail' ? reading.answer : null;
  return (
    <SessionResourcesBody serverId={serverId} machineId={machineId} sessionId={sessionId}
      presentation={props.presentation} onBack={props.onBack}
      machineName={presence.name ?? t('common.unknown')} machineNamePending={!presence.name} homeDir={presence.homeDir ?? undefined}
      agentId={agentId} messageStartsSession={messageStartsSession} memoryTotal={host?.memoryTotalBytes ?? null} cores={host ? resolveMachineCpuCapacityCores(host) : null}
      detail={detail} failure={reading.failure} connection={reading.connection} active={reading.active} processPending={reading.processPending}
      binding={reading.accountBinding} onRetry={reading.retry} processRef={processRef} onProcessRefChange={setProcessRef} />
  );
});

export type SessionResourcesBodyProps = Readonly<{
  serverId: string; machineId: string; sessionId: string;
  machineName: string;
  /** The Machine list hasn't answered yet: the facts line leaves the name out. */
  machineNamePending?: boolean;
  homeDir?: string; memoryTotal: number | null; cores: number | null;
  /** The Session's Agent, so its Agent process wears that Agent's catalog mark. */
  agentId?: string | null;
  /** The next message starts this Session, so its empty state may say so. */
  messageStartsSession?: boolean;
  /** The scoped detail answer as the wire delivers it; null while the first read is on its way. */
  detail: MachineProcessesScopedDetailV1 | null;
  failure?: MachineDaemonRpcFailure;
  connection: SessionResourcesConnection;
  active: boolean;
  binding: ServerCredentialAccountScopeBinding | null | undefined;
  onRetry: () => void;
  /** The drilled-in process (Process Detail), owned by the host so its selector follows it. */
  processRef: string | null;
  processPending?: boolean;
  onProcessRefChange: (ref: string | null) => void;
}> & Presentation;

/**
 * The Resources composition: the facts line, the Session's two meters, its actions, then what it runs as the shared
 * Processes list, with what it linked kept apart and out of the total. One body for the details pane (its header band
 * carries the facts line and the drilled-in process) and the phone's pushed page (which draws its own head).
 */
export const SessionResourcesBody = React.memo(function SessionResourcesBody(props: SessionResourcesBodyProps) {
  const { machineId, serverId, sessionId, machineName, memoryTotal, cores, detail, connection, processRef: ref } = props;
  const page = props.presentation === 'page';
  const { theme } = useUnistyles();
  const router = useRouter();
  const language = usePreferredLanguage();
  const [sort, setSort] = React.useState<ProcessesSort>({ key: 'memory', direction: 'descending' });
  const [focusRequest, setFocusRequest] = React.useState<{ key: string }>();
  const processOpener = React.useRef<string | null>(null);
  const presented = useLayoutPresentationActive();
  const [unfolded, setUnfolded] = React.useState<ReadonlySet<string>>(() => new Set());
  const [branchChoice, setBranchChoice] = React.useState<ReadonlyMap<string, boolean>>(() => new Map());
  const live = detail?.state === 'live' ? detail : null;
  const held = connection !== 'live' && live !== null;
  const bodyState = resolveSessionResourcesBodyState(detail, connection, props.failure);
  const unavailable = bodyState === 'unavailable';
  const scoped = React.useMemo(() => live ? toProcessesInput(machineId, live) : null, [live, machineId]);
  const answer = scoped?.answer ?? null;
  const titles = useProcessOwnerTitles(answer?.owners, serverId);
  // Owner D1: the CPU total says Measuring… only until this view has read it once.
  const [cpuSettled, setCpuSettled] = React.useState(false);
  const cpu = live?.total.state === 'measured' ? live.total.cpuPercent : null;
  const settlesCpu = cpu?.state === 'known' && cpu.warmingCount === 0;
  React.useEffect(() => { if (settlesCpu) setCpuSettled(true); }, [settlesCpu]);
  const focusAfter = React.useCallback((key: string) => setFocusRequest({ key }), []);
  const controller = useProcessesController({ machineId, serverId, machineName, answer, titles, listIdentity: true, focusAfter,
    presentedSessionId: sessionId,
    binding: props.binding,
    unavailableReason: live && props.active && connection === 'live' ? null
      : connection === 'offline' ? t('machineProcesses.states.offlineTitle', { machine: machineName })
      : t('machineProcesses.menu.unavailable', { machine: machineName }),
  });
  const view = React.useMemo(() => scoped
    ? buildMachineProcessesView({ answer: scoped.answer, readings: scoped.readings, scope: 'happier', sort, sessionId,
      hidden: controller.hidden, unfolded })
    : null, [controller.hidden, scoped, sessionId, sort, unfolded]);
  const { items, onPointerMove } = useStableProcessOrder(view?.items ?? EMPTY_ITEMS, `${sort.key}:${sort.direction}`);
  // The Session's own owner is not drawn as a row (its processes are), but Stop and Kill tree act on it.
  const sessionOwner = view?.sessionOwner ?? null;
  // From a confirmed Stop until an answer that is newer than its end, or while the computer itself says it is ending.
  const sessionKey = live?.sessionOwner ? `o:${live.sessionOwner.rowId}` : null;
  const stopping = bodyState === 'answer' && connection === 'live' && sessionKey !== null && (live?.sessionOwner?.state === 'stopping'
    || controller.stopping.has(sessionKey) || controller.leaving.has(sessionKey) || controller.hidden.has(sessionKey));
  const openBranches = React.useMemo(() => new Set(items.flatMap(item =>
    (branchChoice.get(item.key) ?? (item.kind === 'process' && item.hasChildren)) ? [item.key] : [])), [branchChoice, items]);
  const changeBranch = React.useCallback((key: string, open: boolean) => setBranchChoice(previous => new Map(previous).set(key, open)), []);
  const { onProcessRefChange } = props;
  const openRow = React.useCallback((key: string | null) => {
    const item = items.find(row => row.key === key);
    // A compact linked owner opens its root process's detail, and remains the focus target on return.
    const processRef = item?.kind === 'process' ? item.row.ref : item?.kind === 'owner' ? item.rootRef : null;
    if (item && processRef) {
      processOpener.current = item.key;
      onProcessRefChange(processRef);
    } else if (item?.kind === 'fold') {
      setUnfolded(previous => new Set(previous).add(item.key));
    }
  }, [items, onProcessRefChange]);
  const groups = React.useMemo(() => ({ groupOf, axis: [
    { key: 'happier', title: '' },
    // Its own part of the pane, its explanation whole under its title and no count (lab r3b `tab-linked`).
    { key: 'linked', title: t('session.rightPanel.resources.linked'), description: t('session.rightPanel.resources.linkedDescription'),
      heading: 'section' as const },
  ] }), [language]);
  const model = useProcessesCollectionModel({ items, groups, openKey: null, onOpenChange: openRow,
    branches: { open: openBranches, onOpenChange: changeBranch } });
  // The rows say CPU as the meters do: no rate from a held answer, and no per-row "Measuring…" before the first total.
  const anatomy = useProcessesCollectionAnatomy(React.useMemo(() => ({ machineId, serverId, machineName, titles,
    compact: false, measuredStage: true, cpuCapacityCores: cores, sessionAgentId: props.agentId ?? null,
    rowCpu: { held, settled: cpuSettled } }),
    [cores, cpuSettled, held, machineId, machineName, props.agentId, serverId, titles]));
  const onSortChange = React.useCallback((key: string) => {
    if (key !== 'cpu' && key !== 'memory') return;
    setSort(previous => ({ key, direction: previous.key === key && previous.direction === 'descending' ? 'ascending' : 'descending' }));
  }, []);
  // Inline detail clears its selection. A pushed detail reveals the retained list again.
  React.useEffect(() => {
    if (!presented || ref || processOpener.current === null) return;
    setFocusRequest({ key: processOpener.current });
    processOpener.current = null;
  }, [presented, ref]);
  const back = React.useCallback(() => onProcessRefChange(null), [onProcessRefChange]);
  const openInProcesses = React.useCallback(() => router.push(machinePageHref({ door: 'rail', target: { machineId, serverId },
    tab: { id: 'processes', page: 'owner', owner: `session:${sessionId}` } }) as never), [machineId, router, serverId, sessionId]);
  const openMachineSettings = React.useCallback(() => router.push(machinePageHref({ door: 'rail', target: { machineId, serverId },
    tab: { id: 'settings' } }) as never), [machineId, router, serverId]);
  const openMachine = React.useCallback(() => router.push(machinePageHref({ door: 'rail', target: { machineId, serverId } }) as never),
    [machineId, router, serverId]);

  const selected = ref && live?.process ? live.process : null;
  const processCount = live?.total.state === 'measured' ? live.total.processCount : null;
  const { onRetry } = props;
  const line = React.useMemo((): PaneHeaderLine => {
    const machine: readonly PaneHeaderLineSegment[] = props.machineNamePending ? [] : [{ text: machineName, shrink: true }];
    const count = processCount === null ? [] : [t('machineProcesses.owners.processCount', { count: processCount })];
    if (selected && connection === 'live') {
      // The band's title names the process; its facts say what it is and where ("Test runner · build-box").
      const { identity } = describeProcessListIdentity(selected.row);
      return { segments: [...(identity ? [identity] : []), ...machine] };
    }
    if (connection === 'reconnecting')
      return { leading: <ActivitySpinner size={12} color={theme.colors.text.tertiary} />,
        segments: [t('session.rightPanel.resources.reconnecting'), ...machine, ...count] };
    if (!live) return !detail && !unavailable
      ? { leading: <ActivitySpinner size={12} color={theme.colors.text.tertiary} />, segments: [t('machineProcesses.states.loading'), ...machine] }
      : { segments: machine };
    if (stopping)
      return { leading: <ActivitySpinner size={12} color={theme.colors.text.tertiary} />,
        segments: [t('machineProcesses.owners.stopping'), ...machine, ...count] };
    if (connection === 'live')
      return { leading: <StatusDot color={theme.colors.state.success.foreground} size={6} />,
        segments: [t('machineProcesses.live'), ...machine, ...count] };
    const asOf = t('surfaceState.asOf', { time: formatAsOfTime(live.observedAtMs) });
    return { segments: [asOf, ...machine, ...count,
      ...(connection === 'stale' ? [{ text: t('common.retry'), icon: 'arrow-clockwise' as const, onPress: onRetry,
        testID: 'session-resources-retry' }] : [])] };
  }, [connection, detail, language, live, machineName, props.machineNamePending, onRetry, processCount, selected, stopping, theme.colors, unavailable]);
  const selectedIdentity = selected ? describeProcessListIdentity(selected.row) : null;
  const processTitle = selectedIdentity?.title ?? null;
  usePaneHeaderSlotContent({ line, ...(ref && !page ? { subpage: { title: processTitle ?? t('machineProcesses.phone.back'), onBack: back, backGlyphOnly: true } } : {}) });

  const pageFacts = page ? <View style={styles.pageFacts}><PaneHeaderLineView line={line} testID="session-resources-facts" /></View> : null;
  const head = page && !ref ? (
    <MachineTabSubHead placement="page" title={t('session.rightPanel.tabs.resources')}
      back={props.onBack ? { label: t('sessionInfo.title'), onPress: props.onBack, testID: 'session-resources-route-back' } : null}>
      {pageFacts}
    </MachineTabSubHead>
  ) : null;

  const unavailableCard = detail?.state === 'unavailable' && detail.reason === 'monitoring_off' ? (
    <SurfaceStateCard testID="session-resources-monitoring-off" kind="unavailable"
      title={t('session.rightPanel.resources.monitoringOffTitle', { machine: machineName })}
      reason={detail.canChangeMonitoring === true ? t('session.rightPanel.resources.monitoringOffReason')
        : t('session.rightPanel.resources.monitoringOffReasonOwner')}
      /* G6: only a person who may change the Machine's monitoring policy is offered its setting. */
      {...(detail.canChangeMonitoring === true ? { action: { label: t('session.rightPanel.resources.openMachineSettings', { machine: machineName }),
        onPress: openMachineSettings } } : {})} />
  ) : props.failure?.reason === 'older_happier' ? (
    <SurfaceStateCard testID="session-resources-older" kind="unavailable" iconName="arrow-clockwise"
      title={t('session.rightPanel.resources.olderTitle', { machine: machineName })}
      reason={t('session.rightPanel.resources.olderReason')}
      action={{ label: t('session.rightPanel.resources.openMachine', { machine: machineName }), onPress: openMachine }} />
  ) : (
    <ProcessesStateCard machineName={machineName} online={connection !== 'offline'} namesMachine
      status={unavailable || connection === 'stale' ? 'unavailable' : 'loading'}
      reason={detail?.state === 'unavailable' ? detail.reason : undefined} failure={props.failure} onRetry={onRetry} />
  );

  if (ref) {
    const owner = answer?.owners.find(group => group.members.some(row => row.ref === ref));
    return (
      <ItemList testID="session-resources-detail">
        <MachinePortActionsProvider serverId={serverId} machineId={machineId}>
          {selected && live && !unavailable ? (
            <ProcessesDetailView row={toProcessRow(selected.row, held)} owner={owner?.owner ?? null}
              ownerTitle={owner ? titles.get(owner.rowId) ?? null : null} machineName={machineName}
              platform={live.platform} homeDir={props.homeDir} samples={selected.history}
              ceiling={owner?.ceiling} onCopyCommand={selected.row.level === 'proven' ? controller.copy : null}
              onOpenSession={null} {...(page ? { onBack: back, backLabel: t('session.rightPanel.tabs.resources'),
                // One Back (lab r3 `tab-detail` at 390), named for the Resources page it returns to.
                head: { title: processTitle ?? t('machineProcesses.phone.back'), ...(connection === 'live' ? { facts: pageFacts }
                  : { description: [selectedIdentity?.identity, machineName].filter(Boolean).join(' · ') }) },
                notice: connection === 'live' ? undefined : pageFacts } : { contained: true })} />
          ) : (
            <>
              {page ? <MachineTabSubHead placement="page" title={null}
                back={{ label: t('session.rightPanel.tabs.resources'), onPress: back, testID: 'machine-processes-back' }}
                notice={connection === 'live' ? undefined : pageFacts} /> : null}
              {detail && !props.processPending && !unavailable ? <SurfaceStateCard kind="empty" title={t('machineProcesses.kill.recheckedGone')} /> : unavailableCard}
            </>
          )}
        </MachinePortActionsProvider>
      </ItemList>
    );
  }

  const loading = bodyState === 'loading';
  const sessionEmpty = live?.total.state === 'empty';
  // It runs in the shared process, which holds nothing that is this Session's alone: no figures, and Stop still ends it.
  const sharedOnly = sessionEmpty && !!live?.sessionOwner?.hostedSession;
  if (bodyState === 'unavailable') return <ItemList testID="session-resources">{head}{unavailableCard}</ItemList>;
  if (bodyState === 'empty') {
    return (
      <ItemList testID="session-resources">
        {head}
        <SurfaceStateCard testID="session-resources-empty" kind="empty" iconName="pulse"
          title={t('session.rightPanel.resources.emptyTitle')} reason={props.messageStartsSession ? t('session.rightPanel.resources.emptyReason') : null} />
      </ItemList>
    );
  }
  const actionsLive = connection === 'live' && props.active;
  return (
    <ItemList testID="session-resources">
      {head}
      <SidePaneInspectorSections>
        <ProcessesControllerContext.Provider value={controller}>
          <MachinePortActionsProvider serverId={serverId} machineId={machineId}>
            <ProcessesShowDetailsContext.Provider value={openRow}>
                <ItemGroup header="none" surface="none">
                  {connection === 'offline' && live ? (
                    <View style={styles.offline}>
                      <MachineOfflineNotice testID="session-resources-offline" iconName="cloud-slash"
                        title={t('session.rightPanel.resources.offlineTitle', { machine: machineName })}
                        description={t('session.rightPanel.resources.offlineReason')} />
                    </View>
                  ) : null}
                  <BareSectionContent>
                    {sessionEmpty && !sharedOnly ? (
                      <Text style={styles.quiet}>{t('session.rightPanel.resources.emptyTitle')}</Text>
                    ) : (
                      <>
                        {sharedOnly ? stopping ? null : <Text style={styles.quiet}>{t('session.rightPanel.resources.sharedProcess')}</Text>
                          : <OwnerMeters total={live?.total ?? null} memoryTotal={memoryTotal} cores={cores} cpuSettled={cpuSettled}
                          held={held && live ? { at: connection === 'reconnecting' ? live.observedAtMs : null } : null} />}
                        {/* The link ends the line while all three fit; on a narrow pane it wraps under the buttons, on their
                            edge (lab r3 tab-w340): space-between puts a lone wrapped item at the start. */}
                        <View style={styles.actions}>
                          <View style={styles.buttons}>
                            <RoundButton size="small" display="secondary" title={t('machineProcesses.menu.stopSession')}
                              disabled={!actionsLive || stopping || !sessionOwner || !controller.canStop(sessionOwner)} testID="session-resources-stop"
                              onPress={() => { if (sessionOwner) controller.stop(sessionOwner); }} />
                            {/* A Session in the shared host has no tree of its own to kill, as on its Processes page. Until the
                                answer says which, its place is held (lab r3 `tab-loading`). */}
                            {loading || sessionOwner?.rootRef ? <RoundButton size="small" display="destructive" title={t('machineProcesses.menu.killTree')}
                              disabled={!actionsLive || !sessionOwner} testID="session-resources-kill-tree"
                              onPress={() => { if (sessionOwner) controller.killTree(sessionOwner); }} /> : null}
                          </View>
                          {/* Its own box, so the words stand on the buttons' centre line. */}
                          <View>
                            <TextLinkButton label={t('session.rightPanel.resources.openInProcesses')} tone="strong"
                              onPress={openInProcesses} testID="session-resources-open-processes" />
                          </View>
                        </View>
                      </>
                    )}
                  </BareSectionContent>
                  {loading || items.length > 0 ? <View testID="session-resources-list" onPointerMove={onPointerMove} onTouchStart={onPointerMove}>
                    <ProcessesCollection testID="machine-processes-table" model={model} anatomy={anatomy}
                      accessibilityLabel={t('machineProcesses.tableLabel', { machine: machineName })}
                      presentation="table" detail="none" scroll="page" preferredListRatio={1}
                      loading={loading} sort={{ ...sort, onChange: onSortChange }} selection={focusRequest ? { focusRequest } : {}} />
                  </View> : null}
                </ItemGroup>
            </ProcessesShowDetailsContext.Provider>
          </MachinePortActionsProvider>
        </ProcessesControllerContext.Provider>
      </SidePaneInspectorSections>
      {controller.startAgainReview}
    </ItemList>
  );
});

/**
 * The phone's Resources page before there is anything to read: a hostless Session (a vendor cloud) has no Machine, so
 * one quiet notice and the way back (owner M9, lab r3 `tab-cloud`); otherwise the Session's target is still resolving.
 */
export function SessionResourcesUnreadPage(props: Readonly<{ hostless: boolean; onBack?: () => void }>) {
  return (
    <ItemList testID="session-resources">
      <MachineTabSubHead placement="page" title={t('session.rightPanel.tabs.resources')}
        back={props.onBack ? { label: t('sessionInfo.title'), onPress: props.onBack, testID: 'session-resources-route-back' } : null} />
      {props.hostless ? (
        <SurfaceStateCard testID="session-resources-not-applicable" kind="unavailable" iconName="cloud"
          title={t('session.rightPanel.resources.notApplicable')} reason={t('session.rightPanel.resources.cloudReason')} />
      ) : (
        <SurfaceStateCard kind="loading" title={t('common.loading')} />
      )}
    </ItemList>
  );
}

const styles = StyleSheet.create(theme => ({
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between',
    columnGap: theme.space.s8, rowGap: theme.space.s12, paddingBottom: theme.space.s16 },
  buttons: { flexDirection: 'row', gap: theme.space.s8 },
  offline: { paddingBottom: theme.space.s12 },
  // Under the page title, on its text edge.
  pageFacts: { paddingBottom: theme.space.s12, paddingHorizontal: PAGE_LIST_METRICS.headingOpticalInsetPx },
  quiet: { ...Typography.variant('meta'), color: theme.colors.text.secondary, paddingBottom: theme.space.s16 },
}));
