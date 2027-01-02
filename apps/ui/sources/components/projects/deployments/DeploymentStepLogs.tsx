import * as React from 'react';
import { machineServiceLogReadFailureReason } from '@/components/machines/services/machineServicesPresentation';
import { Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { DeploymentReadControllerV1, DeploymentReadDemandV1, DeploymentReceiptFactsV1 } from '@happier-dev/deployments';
import type { DeploymentStepV1 } from '@happier-dev/deployments/contracts/v1';

import { formatElapsedDuration } from '@/components/machines/durationWords';
import {
  createNativeLogView,
  NativeLogLines,
  NativeLogTailSpacer,
  isNativeLogBlank,
  settledLogCauseLine,
} from '@/components/machines/services/MachineServiceLogs';
import { NativeLogToolbar } from '@/components/machines/services/NativeLogToolbar';
import { PlanChecklistCard } from '@/components/systemTasks/planChecklist/PlanChecklistCard';
import type {
  PlanChecklistItem,
  PlanChecklistItemStatus,
  PlanChecklistLogEntry,
} from '@/components/systemTasks/planChecklist/types';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import {
  SegmentedTabBar,
  type SegmentedTab,
} from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { Typography } from '@/constants/Typography';
import { useFindSurfaceRegistration } from '@/keyboard/KeyboardShortcutProvider';
import { isFindSurfaceTarget } from '@/keyboard/findSurfaceTarget';
import { Modal } from '@/modal';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useMachinePresenceSummaries } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { t } from '@/text';
import { resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { WorkStatusGlyph } from '@/components/work/status/WorkStatusGlyph';
import { useDeviceType } from '@/utils/platform/responsive';

import {
  useDeploymentStepLog,
  type DeploymentLogReference,
  type DeploymentReadLogs,
} from './useDeploymentStepLog';
import { useReceiptRead } from './useDeploymentReads';
import { deploymentStepLabel } from './deploymentPresentation';
import { readDeploymentRefusalRecoveryText } from './deploymentRecoveryText';

type Row = Readonly<{ id: string; label: string; step: DeploymentStepV1 | null; log: DeploymentLogReference | null }>;
type Filter = 'all' | 'failed';

/** Log lines that report an error or failure: tinted with the theme's danger ink in the log band (f-e9, f-e6, f-e12). */
export const DEPLOYMENT_LOG_ERROR_LINE =
  /^\s*(?:\d{2}:\d{2}:\d{2}(?:\.\d+)?\s+)?(?:✘|✗|×|\[ERROR\]|ERR!|at\s+\S+:\d+:\d+|(?:[A-Za-z]*Error|Type error|error|ERROR|fatal|FATAL|FAIL)(?:\[[^\]]+\]|\s+TS\d+)?(?::|\s))|\b(?:error TS\d+|ERR!|ECONNREFUSED|unhealthy|database unreachable|Command failed|exited with (?:(?:code|status)\s+)?[1-9]|connection\b[^.\n]*\b(?:lost|refused|reset|timed out)|not answering)\b/iu;

const ADMISSION_CODES = new Set([
  'service_admission_unavailable',
  'admission_unavailable',
]);
/** What "Failed only" keeps: the steps the receipt recorded as failed or left unresolved. */
const isFailedStep = (step: DeploymentStepV1 | null | undefined) =>
  step?.state === 'failed' || step?.state === 'outcome_unknown';

/** The open log can still grow: the running step's, or the whole deploy log of a deploy that records no steps. */
const isGrowingLog = (running: boolean, row: Row | null) =>
  running && row !== null && (row.step === null || row.step.state === 'running');

/** A receipt's step rows with the log each opens, then the operation logs no step recorded (the whole deploy log). */
function deploymentStepLogRows(
  steps: readonly DeploymentStepV1[] | undefined,
  facts: DeploymentReceiptFactsV1,
  machineId: string | undefined,
  machineNames: Readonly<Record<string, string>>,
): readonly Row[] {
  const source: readonly (DeploymentStepV1 & { stageLogs?: DeploymentReceiptFactsV1['stageLogs'] })[] = steps ?? facts.steps;
  const recorded: Row[] = source.map((step) => {
    const stageLogs = step.stageLogs
      ?? facts.steps.find((candidate) => candidate.id === step.id && candidate.machineId === machineId)?.stageLogs;
    return { id: step.id, label: deploymentStepLabel(step), step, log: stageLogs?.[0]?.reference ?? null };
  });
  return [...recorded, ...facts.logs.filter(({ reference }) =>
    (machineId === undefined || reference.machineId === machineId) &&
    // A step without its own stage log has no reference to match; a platform log carries no Machine.
    !recorded.some(({ log }) => log !== null && log.machineId === reference.machineId && log.installationId === reference.installationId),
  ).map(({ reference }) => ({ id: `build-log.${reference.machineId}.${reference.installationId}`,
    // Beside steps it is the whole deploy log; with no steps, sibling logs differ only by their Machine.
    label: recorded.length > 0 || facts.placement === 'platform' ? t('projects.deployments.deployLog')
      : reference.machineId ? machineNames[reference.machineId] ?? t('projects.deployments.aMachine')
        : t('projects.deployments.deployLog'),
    step: null, log: reference }))];
}

/** The log a receipt opens by itself: the running step's while it runs, the failed step's after, else a stepless log. */
function automaticStepLogRow(rows: readonly Row[], running: boolean, stepless: boolean): Row | undefined {
  return rows.find(
    (row) =>
      row.log &&
      (row.step ? (running ? row.step.state === 'running' : isFailedStep(row.step) || row.step.state === 'cancelled') : stepless),
  );
}

const NO_MACHINE_NAMES: Readonly<Record<string, string>> = {};

/**
 * The live log band on the Environment's deploy card (lab siaR3 Q8 `r3-log`): the newest lines of the log the receipt
 * opens by itself (the running step's, following while it grows; the failed step's after), on the inset band, full
 * bleed. When no step recorded its own log, the whole deploy log stands in. Its states (reading, refused, offline,
 * empty) are the step log's own; the whole log with Find, copy and download is the receipt's, one press away.
 */
export function DeploymentLogBand(
  props: Readonly<{
    testID: string;
    serverId: string;
    facts: DeploymentReceiptFactsV1;
    running: boolean;
    readLogs: DeploymentReadLogs | null;
    /** The newest lines it holds. */
    lines: number;
    /** Starting 1-based line number for the log band gutter (defaults to 1). */
    logLineStart?: number;
    /** The card is presented (mounted, visible, focused): only then does a running log follow. */
    active: boolean;
    /** Where the band sits in its card (full bleed), applied only when there is a log to show. */
    style?: StyleProp<ViewStyle>;
  }>,
) {
  const { facts } = props;
  const { binding: lifetime } = useServerCredentialAccountScopeBinding(props.serverId);
  const rows = React.useMemo(() => deploymentStepLogRows(undefined, facts, undefined, NO_MACHINE_NAMES), [facts]);
  const open = automaticStepLogRow(rows, props.running, facts.steps.length === 0)
    ?? rows.find((row) => row.step === null && row.log) ?? null;
  const view = React.useMemo(() => createNativeLogView(), [open?.id]);
  const logs = useDeploymentStepLog({
    serverId: props.serverId,
    lifetime,
    reference: open?.log ?? null,
    controllerMachineId: facts.controllerMachineId,
    readLogs: props.readLogs,
    followable: isGrowingLog(props.running, open),
    ended: !isGrowingLog(props.running, open),
    active: props.active && open !== null,
    fileName: `deploy-${open?.log?.deploymentId ?? ''}-${open?.id ?? 'step'}.log`,
    view,
    surfaceId: `deployment-log-band:${open?.log?.deploymentId ?? ''}:${open?.id ?? ''}`,
    containsFocus: alwaysFalse,
    isInputFocused: alwaysFalse,
  });
  if (!props.readLogs) return null;
  // A running deploy keeps its band even before it has written a log of its own: the card says it is at work
  // instead of standing still (DR4 D3: an image-only Compose deploy records no steps and few lines).
  if (!open) return props.running ? <DeploymentLogBandWaiting testID={props.testID} style={props.style} lines={props.lines} /> : null;
  return (
    <View testID={props.testID} style={[styles.band, props.style]}>
      {/* With steps, the running step's track says it is at work; a deploy that records none says it on its log. */}
      {/* Settled, a failed step's cause wraps so it reads whole; any other band keeps one row per line (R8-P1 P3-2). */}
      <StepLogBody testID={props.testID} logs={logs} machineName={null} offlineLogMachine={null} tail={props.lines}
        failedStep={isFailedStep(open.step)} logLineStart={props.logLineStart} working={props.running && facts.steps.length === 0} running={props.running} />
    </View>
  );
}

/** The band of a running deploy whose log is not readable yet: the same place, one quiet working line. */
function DeploymentLogBandWaiting(props: Readonly<{ testID: string; style?: StyleProp<ViewStyle>; lines: number }>) {
  return (
    <View testID={props.testID} style={[styles.band, props.style]}>
      <View style={styles.bandBody}><BandWaiting testID={`${props.testID}.log`} lines={props.lines} /></View>
    </View>
  );
}

/**
 * A running band with no lines to show yet (its log unread, unreadable for now, or empty): the place of the lines to
 * come, then the one working line, so the card neither grows as they arrive nor changes its words before they do (R9 D4).
 */
function BandWaiting(props: Readonly<{ testID: string; lines: number }>) {
  return <View><NativeLogTailSpacer count={props.lines - 1} /><BandWorkingLine testID={props.testID} /></View>;
}

/**
 * The band's last line while a deploy that records no steps runs: the running glyph where the next line will stand,
 * then the words, quiet, on the log lines' own edge. It says the deploy is at work whether or not it wrote anything new.
 */
function BandWorkingLine(props: Readonly<{ testID: string }>) {
  const label = t('projects.deployments.overviewStatus.runLogWaiting');
  const status = React.useMemo(() => resolveWorkStatusTone({ kind: 'deployment', facts: { state: 'running', word: label } }), [label]);
  // It takes exactly one log line's row, so the band keeps its height when a line takes its place (R9 D4).
  return (
    <View testID={`${props.testID}.working`}>
      <NativeLogTailSpacer count={1} />
      <View style={styles.bandWorking}>
        <WorkStatusGlyph status={status} testIDSuffix="deployment-log-band-working" />
        <Text variant="meta" numberOfLines={1} style={styles.bandWorkingText}>{label}</Text>
      </View>
    </View>
  );
}

const alwaysFalse = () => false;

/**
 * The Environment card's log band uses the receipt already opened by Overview History. If that entry is missing
 * or unopened, it requests the exact receipt while the card shows it.
 */
export function DeploymentReceiptLogBand(
  props: Readonly<{
    testID: string;
    serverId: string;
    controller: DeploymentReadControllerV1;
    environmentId: string;
    deploymentId: string;
    demand: DeploymentReadDemandV1;
    running: boolean;
    readLogs: DeploymentReadLogs | null;
    lines: number;
    /** Starting 1-based line number for the log band gutter (defaults to 1). */
    logLineStart?: number;
    /** Facts opened by the current History snapshot for this exact receipt. */
    facts?: DeploymentReceiptFactsV1 | null;
    style?: StyleProp<ViewStyle>;
  }>,
) {
  const value = useReceiptRead(props.facts ? null : props.controller, props.environmentId, props.deploymentId, props.demand).snapshot.value;
  const facts = props.facts ?? (value?.content ? value.facts : null);
  if (!facts) return props.running && props.readLogs
    ? <DeploymentLogBandWaiting testID={props.testID} style={props.style} lines={props.lines} /> : null;
  return (
    <DeploymentLogBand testID={props.testID} serverId={props.serverId} facts={facts}
      running={props.running} readLogs={props.readLogs} lines={props.lines} logLineStart={props.logLineStart}
      active={props.demand.mounted && props.demand.visible && props.demand.focused} style={props.style} />
  );
}

/**
 * A receipt's steps with their own logs (lab d3 `live|failed`): each step that recorded a stage-log ref opens into
 * its masked log. One log is open at a time, so Find, copy, download and Follow above the steps always act on the
 * log you are reading. While the deploy runs, the running step opens itself and follows until you pick another;
 * a failed receipt opens its failed step. Steps without refs stay plain rows. Operation log references without
 * corresponding step entries open the same viewer. A receipt that recorded no steps is its log: the section is the
 * deploy log, the first log opens on arrival, and a lone log shows with no row to open it.
 */
export function DeploymentStepLogs(
  props: Readonly<{
    testID: string;
    title: string;
    machineName: string;
    /** Machine names by id, for the rows of a receipt that recorded several logs and no steps. */
    machineNames: Readonly<Record<string, string>>;
    /** What happened on this Machine (restored, its health), when the receipt has several. */
    outcome?: string;
    /** The Machine whose results these steps are, or undefined for the deployment's own step list. */
    machineId: string | undefined;
    steps: readonly DeploymentStepV1[];
    facts: DeploymentReceiptFactsV1;
    /** The receipt is still running: a running step's log can grow and be followed. */
    running: boolean;
    followLog?: boolean;
    serverId: string;
    readLogs: DeploymentReadLogs | null;
    fileStem: string;
    /** Hears the line that says what stopped a failed step, once its log reads (null until then, or when none says it). */
    onCause?: (cause: string | null) => void;
  }>,
) {
  useUnistyles();
  const { facts, machineId, steps, machineNames } = props;
  const stepless = steps.length === 0;
  // The follow Resource binds to this Home's current Account, as every native log read does.
  const { binding: lifetime } = useServerCredentialAccountScopeBinding(props.serverId);
  const rows = React.useMemo(() => deploymentStepLogRows(steps, facts, machineId, machineNames),
    [facts, machineId, steps, machineNames]);
  const hasFailed = rows.some((row) => row.step && isFailedStep(row.step));
  const [filter, setFilter] = React.useState<Filter>('all');
  // Undefined until the person picks: the open log then follows the receipt (the running or failed step).
  const [chosen, setChosen] = React.useState<string | null | undefined>(
    undefined,
  );
  const failedOnly = filter === 'failed' && hasFailed;
  const visible = failedOnly ? rows.filter((row) => row.step && isFailedStep(row.step)) : rows;
  // The chosen log stays selected when it is visible again. While filtered, the toolbar follows a visible step.
  const selected = chosen === undefined ? undefined : visible.find((row) => row.id === chosen && row.log);
  const open = chosen === null ? null : selected ?? automaticStepLogRow(visible, props.running && !failedOnly, stepless) ?? null;
  const openId = open?.id ?? null;
  const openFailed = isFailedStep(open?.step);
  const machineName = facts.placement === 'machine' ? props.machineName : null;
  const logMachineId = machineName !== null && props.readLogs ? open?.log?.machineId : undefined;
  const [logMachine] = useMachinePresenceSummaries(props.serverId, logMachineId ? [logMachineId] : [], lifetime);
  const offlineLogMachine = logMachine?.presenceOnline === false
    ? logMachine.sentenceName ?? (logMachineId ? machineNames[logMachineId] : undefined) ?? machineName
    : null;
  const growing = isGrowingLog(props.running, open);
  const followable = growing && props.followLog !== false;

  const view = React.useMemo(() => createNativeLogView(), [openId]);
  const root = React.useRef<View>(null);
  const inputFocused = React.useRef(false);
  const containsFocus = React.useCallback(() => {
    if (Platform.OS !== 'web') return true;
    const node = root.current as unknown as HTMLElement | null;
    return Boolean(
      node &&
      typeof document !== 'undefined' &&
      document.activeElement &&
      node.contains(document.activeElement),
    );
  }, []);
  const isInputFocused = React.useCallback(() => inputFocused.current, []);
  const logs = useDeploymentStepLog({
    serverId: props.serverId,
    lifetime,
    reference: open?.log ?? null,
    controllerMachineId: facts.controllerMachineId,
    readLogs: props.readLogs,
    followable,
    ended: !growing,
    active: open !== null,
    fileName: `${props.fileStem}-${open?.id ?? 'step'}.log`,
    view,
    surfaceId: `deployment-step-log:${open?.log?.deploymentId ?? ''}:${openId ?? ''}`,
    containsFocus,
    isInputFocused,
  });
  const viewer = logs.viewer;
  const shared = viewer?.findRegistration ?? null;
  const registration = React.useMemo(
    () =>
      shared
        ? {
            ...shared,
            containsTarget: (target: unknown) =>
              isFindSurfaceTarget(
                root.current as unknown as Element | null,
                target,
              ),
          }
        : null,
    [shared],
  );
  useFindSurfaceRegistration(registration);
  const findOpen = viewer?.findSnapshot.isOpen === true;
  const filterTabs = React.useMemo(
    (): ReadonlyArray<SegmentedTab<Filter>> => [
      { id: 'all', label: t('projects.deployments.allSteps') },
      { id: 'failed', label: t('projects.deployments.failedOnly') },
    ],
    [],
  );

  // A receipt with no steps and one log is that log: no row to open, nothing else to choose.
  const lone = stepless && rows.length === 1 ? rows[0]! : null;
  const download = async () => {
    const outcome = await logs.download();
    if (outcome === 'failed')
      Modal.alert(
        t('common.error'),
        t('projects.deployments.stepLogSaveFailed'),
      );
  };
  const renderLog = React.useCallback(
    () => <StepLogBody testID={props.testID} logs={logs} machineName={machineName} offlineLogMachine={offlineLogMachine}
      failedStep={openFailed} />,
    [logs, machineName, props.testID, offlineLogMachine, openFailed],
  );
  // Report only settled reads so closing the log keeps the last explanation.
  const logLines = logs.index?.lines;
  const logSettled = logs.projection?.kind === 'unavailable' || (logs.first.kind !== 'idle' && logs.first.kind !== 'reading');
  const causeText = React.useMemo(() => {
    if (!openFailed) return chosen === undefined ? null : undefined;
    if (!logSettled) return undefined;
    return (logLines && settledLogCauseLine(logLines)?.plainText.trim()) || null;
  }, [openFailed, chosen, logSettled, logLines]);
  const { onCause } = props;
  React.useEffect(() => {
    if (causeText !== undefined) onCause?.(causeText);
  }, [onCause, causeText]);
  // Beside the steps, the whole deploy log is a link under them, never a step of its own with an unfinished glyph (R9 D6).
  const checklist = React.useMemo(() => ({
    items: visible.filter((row) => stepless || row.step !== null).map((row): PlanChecklistItem => ({
      ...(row.step ? stepChecklistItem(row.step) : { id: row.id, satisfied: false, disabled: true }),
      id: row.id,
      title: row.label,
      ...(row.log ? { renderDetails: renderLog } : {}),
    })),
    execution: Object.fromEntries(visible.flatMap((row) => row.step ? [[row.id, stepExecution(row.step, props.running)]] : [])),
  }), [visible, renderLog, props.running, stepless]);
  const logLinks = stepless ? NO_ROWS : visible.filter((row) => row.step === null && row.log !== null);
  if (!props.readLogs || !rows.some((row) => row.log)) {
    // A receipt that recorded no steps and no log has nothing here: the block is left out (lab d3).
    if (steps.length === 0) return null;
    return (
      <ItemGroup
        testID={props.testID}
        title={props.title}
        description={props.outcome ?? machineName ?? undefined}
        surface="none"
      >
        <StepRows steps={steps} running={props.running} />
      </ItemGroup>
    );
  }
  return (
    <View ref={root} style={styles.section}>
      <ItemGroup
        testID={props.testID}
        title={stepless ? t('projects.deployments.deployLog') : props.title}
        description={machineName === null ? props.outcome : [
          props.outcome,
          t(stepless ? 'projects.deployments.logWhole' : 'projects.deployments.stepLogsDescription', { machine: machineName }),
        ].filter(Boolean).join(' · ')}
        surface="none"
      >
        <NativeLogToolbar
          findOpen={findOpen}
          viewer={viewer}
          context={logs.context}
          testID={`${props.testID}.toolbar`}
          partTestID={(part) => `${props.testID}.${part === 'save' ? 'download' : part}`}
          inputFocused={inputFocused}
          filter={hasFailed ? (
            <SegmentedTabBar
              tabs={filterTabs}
              activeTabId={filter}
              onSelectTab={setFilter}
              testIDPrefix={`${props.testID}.filter`}
              compact
              segmentSizing="content"
              role="radiogroup"
            />
          ) : null}
          follow={followable ? { on: logs.follow, toggle: () => logs.setFollow((value) => !value) } : null}
          navigation={followable ? logs.navigation : null}
          onCopy={() => {
            void logs.copyLoaded();
          }}
          copyDisabled={logs.index === null}
          onSave={() => {
            void download();
          }}
          saveDisabled={open === null}
        />
      </ItemGroup>
      {lone ? (
        <ItemGroup header="none" testID={`${props.testID}.list`}>
          <View style={styles.lone}>
            {renderLog()}
          </View>
        </ItemGroup>
      ) : (
        // The canonical execution checklist (Plan 40): each step's state and duration, and the open step's
        // native log in the row's own details slot. A row without a log ref of its own has nothing to open.
        // The group gives the card the page column's inset, as every other checklist consumer has.
        <ItemGroup header="none" surface="none">
          <PlanChecklistCard
            testID="project-deployments.receipt.step"
            items={checklist.items}
            phase="execute"
            selectedIds={NO_IDS}
            executionById={checklist.execution}
            expandedIds={open ? [open.id] : NO_IDS}
            onToggleExpanded={(id) => {
              if (visible.some((row) => row.id === id && row.log)) setChosen(open?.id === id ? null : id);
            }}
            footer={logLinks.length > 0 ? (
              <View style={styles.links}>
                {logLinks.map((row) => (
                  <React.Fragment key={row.id}>
                    <View style={styles.link}>
                      <TextLinkButton testID={`${props.testID}.link.${row.id}`} label={row.label} tone="strong"
                        expanded={open?.id === row.id} onPress={() => setChosen(open?.id === row.id ? null : row.id)} />
                    </View>
                    {open?.id === row.id ? renderLog() : null}
                  </React.Fragment>
                ))}
              </View>
            ) : undefined}
          />
        </ItemGroup>
      )}
    </View>
  );
}

const NO_IDS: readonly string[] = [];
const NO_ROWS: readonly Row[] = [];
const NO_LOG_ENTRIES: readonly PlanChecklistLogEntry[] = [];

/** A deploy step's state in the checklist's own vocabulary. */
function checklistStatus(step: DeploymentStepV1, running: boolean): PlanChecklistItemStatus {
  switch (step.state) {
    case 'pending':
      return 'queued';
    case 'running':
      // Retained step records cannot keep activity alive after the receipt has settled.
      return running ? 'running' : 'idle';
    case 'succeeded':
      return 'done';
    case 'failed':
      return 'error';
    case 'skipped':
    case 'cancelled':
    case 'outcome_unknown':
      return 'idle';
  }
}

/** One recorded step as a checklist row: its label, its duration, and a word for states without a glyph. */
function stepChecklistItem(step: DeploymentStepV1): PlanChecklistItem {
  return {
    id: step.id,
    title: deploymentStepLabel(step),
    subtitle: stepStateNote(step),
    badge: step.durationMs !== undefined ? formatElapsedDuration(step.durationMs) : undefined,
    satisfied: false,
    disabled: true,
  };
}

function stepExecution(step: DeploymentStepV1, running: boolean) {
  return { status: checklistStatus(step, running), logs: NO_LOG_ENTRIES };
}

/** The states the checklist has no glyph of its own for say themselves under the step. */
function stepStateNote(step: DeploymentStepV1): string | undefined {
  if (step.state === 'cancelled') return t('projects.deployments.stateCancelled');
  if (step.state === 'outcome_unknown') return t('projects.deployments.stateUnknown');
  if (step.state === 'skipped') return t('projects.deployments.stateSkipped');
  return undefined;
}

/** The open step's log in its states: reading, refused, changed, stale but retained, empty, or its lines. */
function StepLogBody(
  props: Readonly<{
    testID: string;
    logs: ReturnType<typeof useDeploymentStepLog>;
    machineName: string | null;
    offlineLogMachine: string | null;
    /** The deploy card's band: only the newest lines, no scroll. */
    tail?: number;
    /** Starting 1-based line number for the log band gutter (defaults to 1). */
    logLineStart?: number;
    /** The band's deploy is still running: its last row says so, in the place of one log line. */
    working?: boolean;
    /** The band's deploy has not settled: its log may not be readable yet, and its follow may lag a step behind. */
    running?: boolean;
    /** The open log is a failed step's: it opens on the line that says what stopped it (R10 D8). */
    failedStep?: boolean;
  }>,
) {
  const { logs, machineName } = props;
  const phone = useDeviceType() === 'phone';
  const effectiveTail = props.tail !== undefined ? (phone ? Math.min(props.tail, 4) : props.tail) : undefined;
  // A running deploy's band says it is at work rather than an unread or lagging log (DESIGN-ACCEPT-OWNED-1202 §1 a): the
  // step strip above it already shows where the deploy is, and the receipt keeps the whole log with its freshness. Once
  // the deploy settles, the band reads its final tail and a failure to read it is said.
  const bandRunning = effectiveTail !== undefined && props.running === true;
  const id = `${props.testID}.log`;
  const projection = logs.projection;
  const viewer = logs.viewer;
  // Tint error lines in the card's log band with the theme's danger ink via AnsiText's standard danger mapping (f-e9, f-e6),
  // and offset line numbers from the log's real start line (Fix 6).
  const lineNumberOffset = Math.max(0, (props.logLineStart ?? 1) - 1);
  const viewerLinesForBand = projection?.kind === 'unavailable' ? null : (viewer?.lines ?? null);
  const bandLines = React.useMemo(() => {
    if (effectiveTail === undefined || !viewerLinesForBand) return viewerLinesForBand;
    let changed = false;
    const mapped = viewerLinesForBand.map((line) => {
      const shiftedNumber = lineNumberOffset > 0 ? line.number + lineNumberOffset : line.number;
      const numberChanged = shiftedNumber !== line.number;
      const isError = DEPLOYMENT_LOG_ERROR_LINE.test(line.plainText)
        && !line.tokens.some((token) => token.style.foreground !== undefined);
      if (!numberChanged && !isError) return line;
      changed = true;
      const tokens = isError
        ? (line.tokens.length > 0
            ? line.tokens.map((token) => ({ ...token, style: { ...token.style, foreground: '#ff0000' } }))
            : [{ text: line.plainText, start: 0, end: line.plainText.length, style: { foreground: '#ff0000' } }])
        : line.tokens;
      return { ...line, number: shiftedNumber, tokens };
    });
    return changed ? mapped : viewerLinesForBand;
  }, [effectiveTail, lineNumberOffset, viewerLinesForBand]);
  const retry = {
    label: t('common.retry'),
    onPress: () => {
      void logs.readAgain();
    },
  };
  if (projection?.kind === 'unavailable') {
    return (
      <View style={styles.body}>
        <SurfaceStateCard
          testID={`${id}.unavailable`}
          kind={projection.reason === 'denied' ? 'denied' : 'unavailable'}
          size="line"
          title={
            machineName === null
              ? t('machineServices.logs.error.title')
              : projection.reason === 'admission_unavailable'
              ? t('projects.deployments.stepLogAdmission', {
                  machine: machineName,
                })
              : t(`machineServices.logs.unavailable.${projection.reason}`, {
                  machine: machineName,
                })
          }
          diagnosticCode={projection.reason}
          action={projection.reason === 'unsupported' ? undefined : retry}
        />
      </View>
    );
  }
  if (!logs.index || !viewer) {
    const first = logs.first;
    let state: React.ReactNode;
    if (props.offlineLogMachine !== null) {
      state = <SurfaceStateCard testID={`${id}.offline`} kind="unavailable" size="line"
        title={t('machineServices.logs.needMachineOnline', { machine: props.offlineLogMachine })} />;
    } else if (bandRunning && first.kind !== 'approval' && projection?.kind !== 'sourceChanged') {
      // Unread, or not readable yet, while it runs: one working line in the band's reserved place.
      state = <BandWaiting testID={id} lines={props.tail!} />;
    } else if (first.kind === 'failed') {
      state = ADMISSION_CODES.has(first.error.code) ? (
        <SurfaceStateCard
          testID={`${id}.unavailable`}
          kind="unavailable"
          size="line"
          title={machineName === null ? t('machineServices.logs.error.title')
            : t('projects.deployments.stepLogAdmission', { machine: machineName })}
          diagnosticCode={first.error.code}
          action={retry}
        />
      ) : (
        <SurfaceStateCard
          testID={`${id}.error`}
          kind="error"
          size="line"
          title={t('machineServices.logs.error.title')}
          reason={machineName === null
            ? readDeploymentRefusalRecoveryText(first.error.code, undefined, { buildLogRead: true })?.remedy
            : machineServiceLogReadFailureReason(first.error, machineName)}
          diagnosticCode={first.error.code === 'deployment_access_denied' ? undefined : first.error.code}
          action={retry}
        />
      );
    } else if (first.kind === 'approval') {
      state = (
        <SurfaceStateCard
          testID={`${id}.approval`}
          kind="warning"
          size="line"
          title={t('machineServices.logs.approval')}
        />
      );
    } else if (projection?.kind === 'sourceChanged') {
      state = <SourceChanged testID={id} onReadAgain={logs.readAgain} />;
    } else {
      state = (
        <SurfaceStateCard
          testID={`${id}.reading`}
          kind="loading"
          size="line"
          title={t('machineServices.logs.reading')}
        />
      );
    }
    return <View style={props.tail !== undefined ? styles.bandBody : styles.body}>{state}</View>;
  }
  // A lagging follow, or a log with nothing in it yet, under a running deploy takes the band's working row, as a deploy
  // that records no steps does: one message until lines arrive (R9 D4).
  const blank = isNativeLogBlank(viewer.lines);
  const working = props.working === true || bandRunning && (logs.stale || blank);
  // The card's band only ever holds the newest lines: saying earlier ones are missing would be noise there.
  const truncated = props.tail === undefined && projection?.kind === 'index' && projection.truncated;
  const lines = (
    <NativeLogLines
      testID={`${id}.lines`}
      lines={bandLines ?? viewer.lines}
      getLineRanges={viewer.getLineRanges}
      revealedLine={viewer.viewState?.revealedLine ?? null}
      navigation={logs.navigation}
      {...(effectiveTail !== undefined ? { tail: working ? Math.max(1, effectiveTail - 1) : effectiveTail, tailSettled: !working,
        tailReserved: false, tailClampLines: bandRunning || phone || !props.failedStep, tailTone: 'secondary' as const, tailDimOldest: false }
        : { openAtCause: props.failedStep === true })}
    />
  );
  return (
    <View style={props.tail !== undefined ? styles.bandBody : styles.body} testID={id}>
      {projection?.kind === 'sourceChanged' ? (
        <SourceChanged testID={id} onReadAgain={logs.readAgain} />
      ) : logs.stale && !bandRunning ? (
        <SurfaceFreshnessLine
          testID={`${id}.stale`}
          asOf={logs.first.kind === 'read' ? logs.first.readAt : null}
          tone="warning"
          reason={machineName === null ? '' : t('machineServices.logs.stale', { machine: machineName })}
          busy={
            logs.followed?.pending !== undefined &&
            logs.followed.pending !== 'idle'
          }
          action={{
            label: t('common.retry'),
            onPress: () => {
              void logs.followed?.refresh();
            },
          }}
        />
      ) : null}
      {truncated ? (
        <Text style={styles.note} testID={`${id}.truncated`}>
          {t('machineServices.logs.truncated')}
        </Text>
      ) : null}
      {blank && bandRunning ? <BandWaiting testID={id} lines={props.tail!} /> : blank ? (
        <SurfaceStateCard
          testID={`${id}.empty`}
          kind="empty"
          size="line"
          title={t('projects.deployments.stepLogEmpty')}
        />
      ) : working ? (
        // The newest lines and the working row are one block, row against row, so the band keeps its height.
        <View>{lines}<BandWorkingLine testID={id} /></View>
      ) : lines}
    </View>
  );
}

function SourceChanged(
  props: Readonly<{ testID: string; onReadAgain: () => void | Promise<void> }>,
) {
  return (
    <SurfaceStateCard
      testID={`${props.testID}.sourceChanged`}
      kind="warning"
      size="line"
      title={t('projects.deployments.stepLogRestarted')}
      action={{
        label: t('machineServices.logs.readAgain'),
        onPress: () => {
          void props.onReadAgain();
        },
      }}
    />
  );
}

/** The plain step list, for receipts whose steps recorded no log refs of their own (never empty). */
export const StepRows = React.memo(function StepRows(
  props: Readonly<{ steps: readonly DeploymentStepV1[]; running: boolean }>,
) {
  return (
    <PlanChecklistCard
      testID="project-deployments.receipt.step"
      items={props.steps.map(stepChecklistItem)}
      phase="execute"
      selectedIds={NO_IDS}
      executionById={Object.fromEntries(props.steps.map((step) => [step.id, stepExecution(step, props.running)]))}
    />
  );
});

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.space.s8 },
  body: {
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s12,
    paddingBottom: theme.space.s12,
  },
  note: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
  // Without a disclosure row above it, the log keeps the same inset on every edge.
  lone: { paddingTop: theme.space.s12 },
  links: { gap: theme.space.s12 },
  link: { alignSelf: 'flex-start' },
  // The card's floor (lab siaR3 `r3-log`): the inset surface edge to edge under the strip.
  band: { backgroundColor: theme.colors.surface.inset },
  bandBody: { gap: theme.space.s8, paddingHorizontal: PAGE_LIST_METRICS.cardPaddingPx, paddingVertical: theme.space.s12 },
  bandWorking: { ...StyleSheet.absoluteFill, flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, minWidth: 0 },
  bandWorkingText: { color: theme.colors.text.tertiary, flexShrink: 1 },
}));
