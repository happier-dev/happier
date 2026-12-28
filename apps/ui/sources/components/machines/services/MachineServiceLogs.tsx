import * as React from 'react';
import { machineServiceLogReadFailureReason } from './machineServicesPresentation';
import { Platform, View } from 'react-native';
import Reanimated, { FadeIn, withTiming } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { LogLine } from '@happier-dev/plugin-ui';
import { HAPPIER_PAGE_METRICS, type FindTextRange } from '@happier-dev/plugin-ui/presentation';
import type {
  MachineServiceRowV1,
  ManagedServiceUnavailableReasonV1,
} from '@happier-dev/protocol';
import { ManagedServiceUnavailableReasonV1Schema } from '@happier-dev/protocol/local/services/nativeLogsV1';
import type { ForgeCiLogLineV1 } from '@happier-dev/forge-ci/runtime';
import type { LogViewerControlsV1 } from '@happier-dev/forge-ci/ui';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { VirtualizedList, type VirtualizedListRef } from '@/components/ui/lists/virtualized';
import { NativeLogToolbar } from './NativeLogToolbar';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { reanimatedMotionTokens } from '@/components/ui/motion/reanimatedMotionTokens';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useFindSurfaceRegistration } from '@/keyboard/KeyboardShortcutProvider';
import { isFindSurfaceTarget } from '@/keyboard/findSurfaceTarget';
import { t } from '@/text';
import { isSameActionInputOptionValue } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import type { MachineRecipeReferenceV1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useMachineSetupRecipeOptions } from '@/components/store/catalog/storeSoftware';
import { buildStoreListingRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { describeActionExecutionPrerequisite, presentActionExecutionFailure, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';

import { useServiceOccurrenceLogViewer, type useNativeLogViewer } from './useMachineServiceLogViewer';

/** The viewer model's tail state (SOS-GAP-LOGS): the viewport reports where the reader is, the model counts arrivals. */
export type NativeLogNavigation = Pick<ReturnType<typeof useNativeLogViewer>['navigation'], 'following' | 'setAtLatest' | 'newLineCount' | 'jumpToLatest'>;

/** Codes for a log read the Machine refused because this device's Account can't be admitted there yet. */
const ADMISSION_CODES = new Set([
  'service_admission_unavailable',
  'admission_unavailable',
]);

type LogViewState = NonNullable<
  ReturnType<LogViewerControlsV1['view']['getSnapshot']>
>;

/**
 * A native log's presentation state for the shared log viewer: which lines are shown and the line Find revealed.
 * Native logs (a Machine service, a deployment step) have no steps or groups, so only the shared operations apply.
 */
export function createNativeLogView(): LogViewerControlsV1['view'] {
  let state: LogViewState = {
    selection: { kind: 'all' },
    groupExpanded: {},
    revealedLine: null,
    timestampsVisible: true,
  };
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    invoke(operation) {
      if (operation.kind === 'setSelection')
        state = { ...state, selection: operation.selection };
      else if (operation.kind === 'revealLine')
        state = { ...state, revealedLine: operation.line };
      else
        state = {
          ...state,
          groupExpanded: {
            ...state.groupExpanded,
            [operation.groupId]: operation.expanded,
          },
        };
      for (const listener of listeners) listener();
    },
  };
}

/**
 * A service's logs (lab `machine/services/detail` → Logs) in the shared log viewer: Find, copy and save work on the
 * admitted, redacted lines; Follow keeps reading while the page is shown. Opening the page asks for the latest lines
 * once (`machines.services.logs.read`); the canonical Resource follows from there.
 * Last-known lines stay on screen through a stale or failing follow and through a source change.
 */
export function MachineServiceLogs(
  props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    service: MachineServiceRowV1;
    active: boolean;
    /** Opens the service's Environment, where its Deploy lives: the one action of a redeploy remedy. */
    onOpenEnvironment?: (() => void) | null;
  }>,
) {
  const { service, ...presentation } = props;
  if (!service.capabilities.logs || service.generation === null) {
    return (
      <SurfaceStateCard
        testID="machine-service-logs-none"
        kind="unavailable"
        size="line"
        title={t('machineServices.logs.none', { service: service.name })}
      />
    );
  }
  return <ServiceOccurrenceLogs {...presentation} serviceId={service.serviceId} name={service.name}
    expectedGeneration={service.generation} />;
}

export function ServiceOccurrenceLogs(props: Readonly<{
  serverId: string;
  machineId: string;
  machineName: string;
  serviceId: string;
  expectedGeneration: string;
  name: string;
  active: boolean;
  onOpenEnvironment?: (() => void) | null;
  /**
   * The occurrence's own failure card stands where this read would say it keeps no history: its host decides that
   * once, so a failed server gets one answer instead of two. Any other refusal still shows.
   */
  quietWhenUnsupported?: boolean;
}>) {
  const { machineName } = props;
  const { theme } = useUnistyles();
  const [view] = React.useState(createNativeLogView);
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
  const logs = useServiceOccurrenceLogViewer({
    serverId: props.serverId,
    machineId: props.machineId,
    serviceId: props.serviceId,
    expectedGeneration: props.expectedGeneration,
    name: props.name,
    active: props.active,
    view,
    surfaceId: `machine-service-logs:${props.machineId}:${props.serviceId}`,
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
  const findOpen = viewer?.findSnapshot.isOpen === true && props.active;

  const projection = logs.projection;
  if (projection?.kind === 'unavailable') {
    if (props.quietWhenUnsupported && projection.reason === 'unsupported') return null;
    return (
      <UnavailableLogs
        reason={projection.reason}
        machineName={machineName}
        code={projection.reason}
        recipeRemedy={projection.recipeRemedy ? { serverId: props.serverId, machineId: props.machineId,
          ref: projection.recipeRemedy, presented: props.active } : null}
      />
    );
  }
  const first = logs.first;
  if (!logs.index || !viewer) {
    if (first.kind === 'approval') {
      return (
        <SurfaceStateCard
          testID="machine-service-logs-approval"
          kind="warning"
          size="line"
          title={t('machineServices.logs.approval')}
        />
      );
    }
    if (first.kind === 'failed') {
      const { code, message: _privateError, ...metadata } = first.error;
      const diagnosticDetail = presentActionExecutionFailure({ ...metadata, ok: false, errorCode: code },
        undefined, { closedCodesOnly: true }).technicalDetails.filter(line => line.key !== 'code')
        .map(line => line.label + ': ' + line.value).join('\n');
      const unavailable = ManagedServiceUnavailableReasonV1Schema.safeParse(
        ADMISSION_CODES.has(first.error.code) ? 'admission_unavailable' : first.error.code,
      );
      if (unavailable.success && props.quietWhenUnsupported && unavailable.data === 'unsupported') return null;
      if (unavailable.success)
        return (
          <UnavailableLogs
            reason={unavailable.data}
            machineName={machineName}
            code={code}
            details={first.error.details}
            diagnosticDetail={diagnosticDetail}
            onOpenEnvironment={props.onOpenEnvironment ?? null}
          />
        );
      return (
        <SurfaceStateCard
          testID="machine-service-logs-error"
          kind="error"
          size="line"
          title={t('machineServices.logs.error.title')}
          reason={machineServiceLogReadFailureReason(first.error, machineName)}
          diagnosticCode={code}
          diagnosticDetail={diagnosticDetail}
          action={describeActionExecutionPrerequisite(first.error.code) ? undefined : {
            label: t('common.retry'),
            onPress: () => {
              void logs.readAgain();
            },
          }}
        />
      );
    }
    if (projection?.kind === 'sourceChanged')
      return <SourceChanged onReadAgain={logs.readAgain} />;
    return (
      <SurfaceStateCard
        testID="machine-service-logs-reading"
        kind="loading"
        size="line"
        title={t('machineServices.logs.reading')}
      />
    );
  }

  const truncated = projection?.kind === 'index' && projection.truncated;
  return (
    <View ref={root} style={styles.logs} testID="machine-service-logs">
      <NativeLogToolbar
        findOpen={findOpen}
        viewer={viewer}
        context={logs.context}
        partTestID={(part) => `machine-service-logs-${part}`}
        inputFocused={inputFocused}
        follow={{ on: logs.follow, toggle: () => logs.setFollow((value) => !value) }}
        navigation={logs.navigation}
        onCopy={() => {
          void logs.copyLoaded();
        }}
        onSave={() => {
          void logs.exportLoaded();
        }}
      />
      {projection?.kind === 'index' && projection.secretMasking ? (
        <Text variant="meta" testID="machine-service-logs-masking" style={{ color: theme.colors.state.warning.textForeground }}>
          {t('machineServices.logs.maskingIncomplete')}
        </Text>
      ) : null}
      {projection?.kind === 'sourceChanged' ? (
        <SourceChanged onReadAgain={logs.readAgain} />
      ) : logs.stale ? (
        <SurfaceFreshnessLine
          testID="machine-service-logs-stale"
          asOf={logs.readAt}
          tone="warning"
          reason={resolveActionExecutionErrorMessage(logs.refreshError, t('machineDetailPage.security.staleFailed'), { safeToRetry: true })}
          busy={
            first.kind === 'reading' ||
            logs.followed?.pending !== undefined && logs.followed.pending !== 'idle'
          }
          action={describeActionExecutionPrerequisite(logs.refreshError?.code) ? undefined : {
            label: t('common.retry'),
            onPress: () => {
              void (logs.followed?.subscription === 'ended' || logs.followUnavailable !== null
                ? logs.readAgain()
                : logs.followed?.refresh());
            },
          }}
        />
      ) : null}
      {isNativeLogBlank(viewer.lines) ? (
        <SurfaceStateCard
          testID="machine-service-logs-empty"
          kind="empty"
          size="line"
          title={t('machineServices.logs.empty')}
        />
      ) : (
        <NativeLogLines
          testID="machine-service-logs-lines"
          lines={viewer.lines}
          getLineRanges={viewer.getLineRanges}
          revealedLine={viewer.viewState?.revealedLine ?? null}
          navigation={logs.navigation}
        />
      )}
      {/* Only a cut-off page adds a note under the lines. */}
      {truncated ? (
        <Text style={styles.note} testID="machine-service-logs-truncated">
          {t('machineServices.logs.truncated')}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * Whether a native log has nothing to show yet: no lines, or only blank ones (a program that has
 * printed nothing but line breaks). Every native log shows its empty state instead of numbered blanks.
 */
export function isNativeLogBlank(lines: readonly ForgeCiLogLineV1[]): boolean {
  return lines.every((line) => line.plainText.trim().length === 0);
}

/**
 * The admitted lines on the log's inset band: a quiet number column, then the line as the program wrote it.
 * Every native log (a Machine service, a deployment step) shows its lines through this one band: a bounded,
 * virtualized viewport (a long reading block's height) that keeps the newest line in view while following, holds
 * the reader's place when they scroll up (new lines still arrive and are counted by the viewer model) and scrolls
 * a revealed line (a Find hit, Jump to latest) into view.
 */
export function NativeLogLines(
  props: Readonly<{
    testID: string;
    lines: readonly ForgeCiLogLineV1[];
    getLineRanges: (lineId: string) => readonly FindTextRange[];
    revealedLine: number | null;
    /** Absent where the log never grows past its first read (a finished command): it only scrolls. */
    navigation?: NativeLogNavigation | null;
    /**
     * A live band of the newest lines only (the Environment's deploy card, lab siaR3 Q8): that many lines, no scroll,
     * the oldest one quieter, the newest rising into place as it arrives. The whole log stays one press away.
     */
    tail?: number;
    /** The band's run has ended (it failed): the lines that say what stopped it lead (R7 #7). */
    tailSettled?: boolean;
    /** The band keeps the height of `tail` lines while fewer have arrived, so its card never grows as they come (R9 D4). */
    tailReserved?: boolean;
    /** Clamp each tail line to 1 row (`numberOfLines={1}`) even when the band is sized to its lines. */
    tailClampLines?: boolean;
    /** Ink tone for non-error tail lines (defaults to `'neutral'`). */
    tailTone?: 'neutral' | 'secondary';
    /** Whether to dim the oldest line in a full tail (defaults to `true`). */
    tailDimOldest?: boolean;
    /** A failed, finished log opens on its cause line (R10 D8). */
    openAtCause?: boolean;
  }>,
) {
  if (props.tail !== undefined) {
    return <NativeLogTail testID={props.testID} lines={props.lines} count={props.tail} settled={props.tailSettled === true}
      reserved={props.tailReserved === true} clampLines={props.tailClampLines ?? props.tailReserved === true}
      tone={props.tailTone} dimOldest={props.tailDimOldest !== false} />;
  }
  return <NativeLogScroller {...props} />;
}

function NativeLogScroller(
  props: Readonly<{
    testID: string;
    lines: readonly ForgeCiLogLineV1[];
    getLineRanges: (lineId: string) => readonly FindTextRange[];
    revealedLine: number | null;
    navigation?: NativeLogNavigation | null;
    /** A finished log that failed opens on the line that says what stopped it, not on its first line (R10 D8). */
    openAtCause?: boolean;
  }>,
) {
  const { theme } = useUnistyles();
  const { lines, getLineRanges, revealedLine } = props;
  const list = React.useRef<VirtualizedListRef>(null);
  const digits = String(lines[lines.length - 1]?.number ?? 1).length;
  const setAtLatest = props.navigation?.setAtLatest;
  const following = props.navigation ? props.navigation.following : true;
  const followingRef = React.useRef(following);
  const initialScrollAtEnd = React.useRef(following).current;
  const previousOffset = React.useRef<number | null>(null);
  const wasFollowing = React.useRef(following);
  const maintainScrollAtEnd = React.useCallback(() => followingRef.current, []);
  followingRef.current = following;
  const linesRef = React.useRef(lines);
  linesRef.current = lines;
  const tolerance = theme.space.s8;
  const renderItem = React.useCallback(({ item }: { item: ForgeCiLogLineV1 }) => (
    <NativeLogLine line={item} digits={digits} ranges={getLineRanges(item.id)} revealed={revealedLine === item.number} />
  ), [digits, getLineRanges, revealedLine]);
  // Where the reader is is the viewport's fact; whether lines are unseen is the viewer model's.
  const onScroll = React.useCallback((event: Readonly<{ nativeEvent: Readonly<{
    contentOffset: Readonly<{ y: number }>; layoutMeasurement: Readonly<{ height: number }>; contentSize: Readonly<{ height: number }>;
  }> }>) => {
    const { contentOffset, layoutMeasurement, contentSize } = event.nativeEvent;
    const previous = previousOffset.current;
    previousOffset.current = contentOffset.y;
    if (contentOffset.y + layoutMeasurement.height >= contentSize.height - tolerance) {
      setAtLatest?.(true);
    } else if (previous === null || contentOffset.y < previous) {
      // A late scroll report at the same offset after rows grow does not release the tail.
      followingRef.current = false;
      setAtLatest?.(false);
    }
  }, [setAtLatest, tolerance]);
  React.useEffect(() => {
    if (following && !wasFollowing.current) list.current?.scrollToEnd?.({ animated: false });
    wasFollowing.current = following;
  }, [following]);
  const openAtCause = props.openAtCause === true && !following;
  React.useEffect(() => {
    if (!openAtCause) return;
    const cause = settledLogCauseLine(linesRef.current);
    const index = cause ? linesRef.current.indexOf(cause) : -1;
    if (index > 0) list.current?.scrollToIndex({ index, animated: false, viewPosition: 0 });
  }, [openAtCause]);
  React.useEffect(() => {
    if (revealedLine === null || (followingRef.current && revealedLine === linesRef.current.at(-1)?.number)) return;
    const index = linesRef.current.findIndex((line) => line.number === revealedLine);
    if (index >= 0) list.current?.scrollToIndex({ index, animated: false, viewPosition: 0.5 });
  }, [revealedLine]);
  return (
    <CorePluginUiPresentationScope>
      <VirtualizedList
        ref={list}
        testID={props.testID}
        data={lines}
        keyExtractor={logLineKey}
        renderItem={renderItem}
        style={styles.block}
        contentContainerStyle={styles.blockContent}
        initialScrollAtEnd={initialScrollAtEnd}
        maintainScrollAtEnd={following ? maintainScrollAtEnd : undefined}
        maintainVisibleContentPosition={!following}
        scrollEventThrottle={16}
        onScroll={setAtLatest ? onScroll : undefined}
      />
    </CorePluginUiPresentationScope>
  );
}

const logLineKey = (line: ForgeCiLogLineV1) => line.id;
const NO_RANGES: readonly FindTextRange[] = [];

/** The newest `count` lines, drawn as the scroller draws them; a line that arrives after the first paint rises 4 px. */
function NativeLogTail(props: Readonly<{ testID: string; lines: readonly ForgeCiLogLineV1[]; count: number; settled: boolean;
  reserved: boolean; clampLines: boolean; tone?: 'neutral' | 'secondary'; dimOldest: boolean }>) {
  const reducedMotion = useReducedMotionPreference();
  const shown = React.useMemo(() => newestWrittenLines(props.lines, props.count, props.settled),
    [props.lines, props.count, props.settled]);
  const digits = String(props.lines[props.lines.length - 1]?.number ?? 1).length;
  // Lines present at the first paint simply show; only later arrivals move.
  const firstIds = React.useRef<ReadonlySet<string> | null>(null);
  if (firstIds.current === null) firstIds.current = new Set(shown.map(logLineKey));
  return (
    <CorePluginUiPresentationScope>
    <View testID={props.testID} style={styles.tail}>
      {props.reserved ? <NativeLogTailSpacer count={props.count - shown.length} /> : null}
      {shown.map((line, index) => (
        <Reanimated.View key={line.id} style={props.dimOldest && index === 0 && shown.length === props.count ? styles.tailOldest : null}
          entering={firstIds.current!.has(line.id) ? undefined : reducedMotion
            ? FadeIn.duration(motionTokens.inPlaceMorph.reducedCrossFadeMs) : logLineRise}>
          {/* While the run goes on, each line keeps one row (lab dt10): the band never grows as long lines arrive. Once
              it has ended, the lines that say what stopped it wrap so they can be read whole. */}
          <LogLine style={styles.tailLine} gutter={{ value: String(line.number), minChars: digits }}
            message={{ tokens: line.tokens, plainText: line.plainText, ranges: NO_RANGES,
              ...(props.tone ? { tone: props.tone } : {}),
              ...(props.clampLines ? { numberOfLines: 1 } : {}) }} />
        </Reanimated.View>
      ))}
    </View>
    </CorePluginUiPresentationScope>
  );
}

/**
 * The height of `count` band lines with nothing drawn in them: a live band holds the place of the lines still to come,
 * measured by the line itself rather than a number, so it neither grows as they arrive nor shifts when they do.
 */
export function NativeLogTailSpacer(props: Readonly<{ count: number }>) {
  if (props.count <= 0) return null;
  return (
    <CorePluginUiPresentationScope>
      <View aria-hidden importantForAccessibility="no-hide-descendants" pointerEvents="none" style={styles.tailSpacer}>
        {Array.from({ length: props.count }, (_, index) => (
          <LogLine key={index} style={styles.tailLine} gutter={{ value: ' ', minChars: 1 }}
            message={{ tokens: NO_TOKENS, plainText: ' ', ranges: NO_RANGES }} />
        ))}
      </View>
    </CorePluginUiPresentationScope>
  );
}

const NO_TOKENS: ForgeCiLogLineV1['tokens'] = [];

/**
 * The band's newest `count` lines that carry text: a blank line spends a numbered row on nothing in a six-line
 * preview (DR4 D6). A runtime's stack frames and version footer ("    at ModuleJob.run (node:internal/…)", "Node.js
 * v24") would fill the preview with its internals, so it keeps the error they belong to instead (R6 D13); so would a
 * tool's help block fences, the path its own log was written to, and the throw site's source line (R7 #7). Once the run
 * has ended, the lines that say what stopped it ("✘ [ERROR] Missing entry-point…", "Error: …") are the preview when
 * there are any. The whole log, every line included, stays one press away.
 */
function newestWrittenLines(lines: readonly ForgeCiLogLineV1[], count: number, settled: boolean): readonly ForgeCiLogLineV1[] {
  const written: ForgeCiLogLineV1[] = [];
  const errors: ForgeCiLogLineV1[] = [];
  // Newest first, stopping once the preview is full; a settled run reads on for the error lines, once, since it no
  // longer grows.
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (written.length >= count && (!settled || errors.length >= count)) break;
    const text = lines[index]!.plainText;
    if (text.trim().length === 0 || RUNTIME_INTERNALS.test(text) || TOOL_NOISE.test(text)) continue;
    // The throw site's source line is the one a runtime prints right above its caret.
    const next = lines[index + 1]?.plainText;
    if (next !== undefined && CARET_LINE.test(next)) continue;
    if (written.length < count) written.push(lines[index]!);
    // A service that keeps restarting writes the same error at each start: once says it.
    if (settled && errors.length < count && ERROR_LINE.test(text)
      && !errors.some(line => line.plainText === text)) errors.push(lines[index]!);
  }
  return (errors.length > 0 ? errors : written).reverse();
}
/**
 * The line that says what stopped a finished log, as the deploy card's band leads with it (R7 #7): the oldest of the
 * newest error lines the band would show. Null when the log names no error.
 */
export function settledLogCauseLine(lines: readonly ForgeCiLogLineV1[]): ForgeCiLogLineV1 | null {
  const lead = newestWrittenLines(lines, SETTLED_CAUSE_LINES, true)[0];
  return lead && ERROR_LINE.test(lead.plainText) ? lead : null;
}
/** The deploy card band's height in lines, so the receipt's log opens where the card's band starts. */
const SETTLED_CAUSE_LINES = 6;
/**
 * What a runtime prints around an uncaught error rather than what failed: stack frames, its version footer, and the
 * throw site's location and caret lines (Node's `file:///…:9` / `^` header).
 */
const RUNTIME_INTERNALS = /^\s+at\s|^Node\.js v\d|^(?:file|node):\S*:\d+$|^\s*\^+\s*$/u;
const CARET_LINE = /^\s*\^+\s*$/u;
/** A Markdown fence around a tool's help example, and the line naming where the tool wrote its own log. */
const TOOL_NOISE = /^\s*```|\blogs? (?:were |was )?written to\b/iu;
/** A line that says what failed: a tool's error marker ("✘ [ERROR]", "error:", "error[E0425]:") or a thrown Error. */
const ERROR_LINE = /^\s*(?:✘|\[ERROR\]|(?:[A-Za-z]*Error|error|ERROR|fatal|FATAL)(?:\[[^\]]+\])?:\s)/u;

/** The newest line rises 4 px as it fades in (lab siaR3 `r3-log`), on the owner's fast duration and standard curve. */
function logLineRise() {
  'worklet';
  return {
    initialValues: { opacity: 0, transform: [{ translateY: 4 }] },
    animations: {
      opacity: withTiming(1, { duration: motionTokens.durationMs.fast, easing: reanimatedMotionTokens.easing.standard }),
      transform: [{ translateY: withTiming(0, { duration: motionTokens.durationMs.fast, easing: reanimatedMotionTokens.easing.standard }) }],
    },
  };
}

/** One row per admitted line; an unchanged line keeps its row through a followed page. */
const NativeLogLine = React.memo(function NativeLogLine(
  props: Readonly<{
    line: ForgeCiLogLineV1;
    digits: number;
    ranges: readonly FindTextRange[];
    revealed: boolean;
  }>,
) {
  return (
    <LogLine
      style={[styles.line, props.revealed ? styles.revealed : null]}
      gutter={{ value: String(props.line.number), minChars: props.digits }}
      message={{ tokens: props.line.tokens, plainText: props.line.plainText, ranges: props.ranges }}
    />
  );
});

function SourceChanged(
  props: Readonly<{ onReadAgain: () => void | Promise<void> }>,
) {
  return (
    <SurfaceStateCard
      testID="machine-service-logs-restarted"
      kind="warning"
      size="line"
      title={t('machineServices.logs.restarted')}
      action={{
        label: t('machineServices.logs.readAgain'),
        onPress: () => {
          void props.onReadAgain();
        },
      }}
    />
  );
}

function UnavailableLogs(
  props: Readonly<{
    reason: ManagedServiceUnavailableReasonV1;
    machineName: string;
    code: string;
    details?: unknown;
    diagnosticDetail?: string;
    onOpenEnvironment?: (() => void) | null;
    /** The source's named recipe that would let it read; its Store listing on this Machine owns inputs and review. */
    recipeRemedy?: LogRecipeRemedyInput | null;
  }>,
) {
  const remedy = useLogRecipeRemedy(props.recipeRemedy ?? null, props.machineName);
  const redeploy = props.reason === 'secret_redaction_unavailable'
    && props.details !== null && typeof props.details === 'object'
    && 'remedy' in props.details && props.details.remedy === 'redeploy_environment';
  return (
    <SurfaceStateCard
      testID={`machine-service-logs-unavailable-${props.reason}`}
      kind={props.reason === 'denied' ? 'denied' : 'unavailable'}
      size="line"
      title={t(`machineServices.logs.unavailable.${props.reason}`, {
        machine: props.machineName,
      })}
      reason={redeploy ? t('machineServices.logs.remedy.redeployEnvironment') : remedy?.reason}
      {...(redeploy && props.onOpenEnvironment ? { action: { label: t('machineServices.groups.openEnvironment'),
        onPress: props.onOpenEnvironment, testID: 'machine-service-logs-open-environment' } }
        : remedy ? { action: remedy.action } : {})}
      diagnosticCode={props.code}
      diagnosticDetail={props.diagnosticDetail}
    />
  );
}

type LogRecipeRemedyInput = Readonly<{ serverId: string; machineId: string; ref: MachineRecipeReferenceV1; presented: boolean }>;

/**
 * A refused read that names its recipe (the journal reader for a refused journal) leads to that recipe's Store listing
 * on this Machine, the same door Setup's Add recipe opens: the listing asks for its inputs and runs the one review.
 * Its name comes from the Account's recipe declarations, read only while this state is shown.
 */
function useLogRecipeRemedy(input: LogRecipeRemedyInput | null, machineName: string) {
  const router = useRouter();
  const { binding } = useServerCredentialAccountScopeBinding(input?.serverId);
  const homeId = input ? getServerProfileById(input.serverId)?.serverIdentityId ?? null : null;
  const machineId = input?.machineId;
  const target = React.useMemo(() => binding && homeId && machineId
    ? { scope: binding.scope, machine: { serverIdentityId: homeId, machineId } } : null, [binding, homeId, machineId]);
  const demand = React.useMemo(() => ({ presented: input?.presented === true }), [input?.presented]);
  const recipes = useMachineSetupRecipeOptions(input ? target : null, demand);
  if (!input) return null;
  const recipe = recipes.state.options.find(option => isSameActionInputOptionValue(option.value, input.ref))?.label;
  return {
    reason: recipe ? t('machineServices.logs.remedy.recipe', { recipe, machine: machineName })
      : t('machineServices.logs.remedy.recipeUnnamed', { machine: machineName }),
    action: { label: t('managedMachines.add.action.setUp'), testID: 'machine-service-logs-set-up-recipe',
      disabled: target === null,
      onPress: () => { if (target) router.push(buildStoreListingRoute({ type: 'software', value: input.ref, target }) as never); } },
  };
}

const styles = StyleSheet.create((theme) => ({
  logs: {
    gap: theme.space.s8,
  },
  block: {
    maxHeight: HAPPIER_PAGE_METRICS.readingClipHeightPx,
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface.inset,
  },
  blockContent: {
    paddingVertical: theme.space.s8,
  },
  line: {
    paddingHorizontal: theme.space.s12,
  },
  tail: {
    minWidth: 0,
  },
  tailLine: {
    paddingHorizontal: 0,
  },
  tailSpacer: {
    opacity: 0,
  },
  // The band's top fades into the card: the oldest line it holds is quieter than the rest.
  tailOldest: {
    opacity: 0.55,
  },
  revealed: {
    backgroundColor: theme.colors.surface.selected,
  },
  note: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
}));
