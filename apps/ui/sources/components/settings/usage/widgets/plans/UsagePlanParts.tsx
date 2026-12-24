import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { WidgetFrameInstanceIdContext } from '@/components/widgets/frame/widgetFrameDemand';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { UsageExactHistoryDemandContext } from '../usageMountedControls';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { ConnectedAccountIdentityText } from '@/components/settings/connectedServices/ConnectedAccountIdentityText';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { ACCOUNT_BLOCK_GAUGE_LABEL_FORMATTER } from '@/components/settings/connectedServices/account/accountBlockFormatters';
import { Text } from '@/components/ui/text/Text';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { usePageRowMetrics } from '@/components/ui/lists/useResolvedItemDensity';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import {
  HAPPIER_PRESS_FEEDBACK_V1,
  HAPPIER_FRESHNESS_LINE_METRICS,
  HappierDisclosureChevron,
  HappierPressable,
} from '@happier-dev/plugin-ui/presentation';
import { Typography } from '@/constants/Typography';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { formatResetCountdown, formatResetCountdownPhrase } from '@/sync/domains/connectedServices/formatResetCountdown';
import { t } from '@/text';
import { connectedServicePoolExclusionText } from '@/components/sessions/connectedServices/diagnostics/poolExclusionPresentation';
import type { UsageQueryResultSlice, UsageQuerySourceState } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import {
  UsageBodyInsufficient,
  UsageBodyPageLine,
  UsageCoverageLine,
  canRetryUsageCoverageFailure,
  isUsageCoverageFailure,
  isUsageQuotaOwnershipUnproven,
  isUsageReadOutstanding,
  usageCoverageLineMode,
  usagePartialHistoryLabel,
  usageSourceTitle,
  UsageBodyReading,
  UsagePagePlanOwnershipNoticeContext,
} from '../usageBodyKit';
import { useUsageWidgetPageHasCoverageDetail } from '../usageWidgetBatch';
import { useUsageDisclosureCommand, useUsageRetryCommand, type UsageRetryRead } from '../usageMountedControls';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { isUsagePlanAccountDrawn, type UsagePlanAccount, type UsagePlanWindow } from './usagePlansModel';
export { isUsagePlanAccountDrawn } from './usagePlansModel';
import type { UsagePlanAccountName } from './useUsagePlans';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { formatUsagePaceDepletion } from '@/components/settings/connectedServices/usage/UsageMeterRow';

type PlanAccountReadKind = 'failed' | 'pending' | 'partial';

type HeldPlanAccount = Readonly<{ name: string; source: string; canRetry: boolean }>;
const NO_HELD_ACCOUNTS: readonly HeldPlanAccount[] = [];

function isOwnershipUnproven(account: UsagePlanAccount): boolean {
  return isUsageQuotaOwnershipUnproven(account.state);
}

function hasPartialQuotaHistory(account: UsagePlanAccount): boolean {
  return account.read?.pageFacts?.historyStatus === 'partial';
}

/** One account's read; a current, complete read says nothing. */
function planAccountReadKind(account: UsagePlanAccount): PlanAccountReadKind | null {
  const status = account.state.status;
  if (isUsageCoverageFailure(account.state)) return 'failed';
  if (status === 'pending') return 'pending';
  if (hasPartialQuotaHistory(account)) return 'partial';
  if (account.read?.current && account.observedAtMs !== null && status !== 'stale') return null;
  return 'partial';
}

/** The same outstanding-account count for a plan headline and its read-state line. */
export function readPendingPlanAccountCount(accounts: readonly UsagePlanAccount[]): number {
  return accounts.filter(account => planAccountReadKind(account) === 'pending').length;
}

/**
 * A plan body's accounts usually share one read: four columns each saying "Partial … Retry" say one
 * thing four times. This folds every affected account into one statement: a failure leads, "Still
 * reading" while any is unanswered, and partial coverage only after all accounts answer.
 */
export function readPlanAccountsStatement(
  accounts: readonly UsagePlanAccount[],
  nameOf: (account: UsagePlanAccount) => UsagePlanAccountName,
): Readonly<{
  kind: PlanAccountReadKind;
  asOf: number | null;
  accounts: number;
  unreadCount: number;
  heldAccounts: readonly HeldPlanAccount[];
  other: Readonly<{ kind: PlanAccountReadKind; reason: string; retryableFailure: boolean }> | null;
}> | null {
  const heldAccounts: HeldPlanAccount[] = [];
  let unreadCount = 0;
  const affected: { account: UsagePlanAccount; kind: PlanAccountReadKind }[] = [];
  for (const account of accounts) {
    if (isOwnershipUnproven(account)) {
      heldAccounts.push({ name: nameOf(account).title, source: account.state.source,
        canRetry: canRetryUsageCoverageFailure(account.state) });
      continue;
    }
    if (isUsagePlanAccountSettledUnread(account)) unreadCount++;
    const kind = planAccountReadKind(account);
    if (kind) affected.push({ account, kind });
  }
  if (affected.length === 0 && heldAccounts.length === 0) return null;

  const kind: PlanAccountReadKind = affected.some((entry) => entry.kind === 'failed') ? 'failed'
    : affected.some((entry) => entry.kind === 'pending') ? 'pending' : 'partial';
  let otherReason = '';
  if (affected.length > 0) {
    const sources = kind === 'pending' ? t('connectedServices.purposeTargets.poolAccounts', { count: readPendingPlanAccountCount(accounts) })
      : affected.length === accounts.length && accounts.length > 1
      ? usageSourceTitle('quota')
      : affected.map((entry) => nameOf(entry.account).title).join(', ');
    // The head's time still describes its freshness. Retained coverage is a separate fact.
    const partialHistory = affected.some(({ account }) => !account.read?.current || hasPartialQuotaHistory(account));
    if (kind !== 'partial') otherReason = t(kind === 'failed' ? 'usage.board.page.coverageFailed' : 'usage.board.page.coveragePending', { sources });
    else if (partialHistory) otherReason = usagePartialHistoryLabel();
  }
  const times = affected
    .map((entry) => entry.account.read?.current ? entry.account.state.asOfMs ?? entry.account.observedAtMs : null)
    .filter((time): time is number => typeof time === 'number');
  return {
    kind: heldAccounts.length > 0 ? 'failed' : kind,
    asOf: times.length ? Math.min(...times) : null,
    accounts: affected.length + heldAccounts.length,
    unreadCount,
    heldAccounts,
    other: affected.length ? { kind, reason: otherReason,
      retryableFailure: kind === 'failed' && affected.some(({ account }) => canRetryUsageCoverageFailure(account.state)) } : null,
  };
}

/**
 * The header states the page's shared read. A first read still in flight can use
 * a skeleton to hold the body's room while the header says what it is waiting for.
 */
export function planAccountStatesMode(
  kind: PlanAccountReadKind,
  pageHasDetail: boolean,
  replacesContent: boolean,
  sources: readonly UsageQuerySourceState[],
): 'line' | 'reading' | 'reason' | 'hidden' {
  if (!pageHasDetail || usageCoverageLineMode(sources, pageHasDetail) !== 'hidden') return 'line';
  if (!replacesContent) return 'hidden';
  // Nothing else in the body: a pending read holds its room, and a settled failure still says why in one line (the
  // header's reason, its Retry staying in the header), never a title over nothing (acceptance 11-22 #21).
  return kind === 'pending' ? 'reading' : kind === 'failed' ? 'reason' : 'hidden';
}

/**
 * A plan body's read state, said once: one quiet line under the content with one Retry, for every
 * account whose read is not current, else the body's source coverage. Columns keep their data or a calm
 * placeholder; none repeats the state.
 */
/** An account never read and not being read now: one collapsed "not read yet" line, never a row or segment (R1). */
export function isUsagePlanAccountSettledUnread(account: UsagePlanAccount): boolean {
  return !isUsagePlanAccountDrawn(account) && account.state.status !== 'pending' && !isOwnershipUnproven(account);
}

export function UsagePlanAccountStates(props: Readonly<{
  accounts: readonly UsagePlanAccount[];
  nameOf(account: UsagePlanAccount): UsagePlanAccountName;
  slice: UsageQueryResultSlice;
  testID: string;
  onRetry: UsageRetryRead;
  /** True when nothing else is drawn in the body: a pending read then holds the body's room. */
  replacesContent?: boolean;
  /** The headline already names this pending read; hold the footer's room quietly. */
  pendingInHeadline?: boolean;
  /**
   * This body says why accounts are held back for the whole sheet (Limits): the count with the names one press
   * away. Every other body says it in one short line, so a sheet never repeats a list of names (acceptance 11-22 #31).
   */
  leadsAccountStates?: boolean;
  /**
   * What an empty body will show when the page assigned its cause elsewhere (USAGE-DESIGN-PASS-57 #2).
   */
  promise?: string;
  showStandaloneUnreadCount?: boolean;
}>) {
  const pageHasDetail = useUsageWidgetPageHasCoverageDetail();
  const text = usePlanText();
  const { accounts, nameOf } = props;
  const statement = React.useMemo(() => readPlanAccountsStatement(accounts, nameOf), [accounts, nameOf]);
  const ownershipNotice = React.useContext(UsagePagePlanOwnershipNoticeContext);
  const instanceId = React.useContext(WidgetFrameInstanceIdContext);
  const presented = useLayoutPresentationActive();
  const states = React.useMemo(() => accounts.map(account => account.state), [accounts]);
  const heldAccounts = statement?.heldAccounts ?? NO_HELD_ACCOUNTS;
  // Register source identity independently of translated names or whether this card wins the assignment.
  const ownershipSources = useShallow((held: readonly HeldPlanAccount[]) => held.map(account => account.source))(heldAccounts);
  const registerLimits = ownershipNotice?.registerLimits;
  const replacesContent = props.replacesContent === true;
  const candidateMode = statement ? planAccountStatesMode(statement.kind, pageHasDetail, replacesContent, states) : 'hidden';
  const eligible = presented && pageHasDetail && props.leadsAccountStates === true
    && (candidateMode === 'line' || candidateMode === 'reason');
  React.useLayoutEffect(() => {
    if (eligible && instanceId !== null && ownershipSources.length > 0)
      return registerLimits?.(instanceId, ownershipSources);
  }, [eligible, instanceId, ownershipSources, registerLimits]);

  const visibleHeld = ownershipNotice && pageHasDetail && heldAccounts.length
    ? heldAccounts.filter(account => ownershipNotice.leaderBySource.get(account.source) === instanceId) : heldAccounts;
  const other = statement?.other;
  const kind = visibleHeld.length > 0 ? 'failed' : other?.kind;
  const mode = kind === statement?.kind ? candidateMode
    : kind ? planAccountStatesMode(kind, pageHasDetail, replacesContent, states) : 'hidden';
  const showsLine = mode === 'line' || (mode === 'reason' && props.leadsAccountStates === true);
  const showPageNotRead = mode === 'reason' && pageHasDetail && visibleHeld.length === 0;
  const canRetry = showsLine && !showPageNotRead && (visibleHeld.some(account => account.canRetry)
    || other?.retryableFailure === true || kind === 'partial');
  const retry = useUsageRetryCommand(props.onRetry, canRetry);
  if (kind === 'pending' && props.pendingInHeadline) {
    // Holds the room the settled coverage line takes. The Usage page names coverage once in its header and
    // draws no such line when settled, so it holds none (else the body would shrink by the line at settle).
    return pageHasDetail ? null : <View style={{ minHeight: HAPPIER_FRESHNESS_LINE_METRICS.minHeightPx }} />;
  }
  // An empty body says what it will show whether its plans were never read or answered with nothing to draw.
  const promise = replacesContent && props.promise
    ? <UsagePlanPromiseLine testID={`${props.testID}.promise`} promise={props.promise} /> : null;
  if (!statement) {
    return <>{promise}<UsageCoverageLine slice={props.slice} sources={['quota']} onRetry={props.onRetry} testID={`${props.testID}.coverage`} /></>;
  }
  if (mode === 'reading') return <UsageBodyReading testID={`${props.testID}.loading`} />;
  if (mode === 'hidden') return heldAccounts.length > visibleHeld.length || !props.leadsAccountStates ? promise : null;
  // A body with no locally presented cause says what it will show.
  if (!showsLine)
    return props.promise ? <UsagePlanPromiseLine testID={`${props.testID}.promise`} promise={props.promise} /> : null;
  const held = visibleHeld.length;
  const ownershipReason = held > 0 ? props.leadsAccountStates
    ? t('connectedServices.errors.quotaOwnershipUnproven', { accounts: t('connectedServices.purposeTargets.poolAccounts', { count: held }) })
    : t('usage.board.plans.heldBackOwnership') : null;
  const reason = [ownershipReason, other?.reason].filter(Boolean).join(' · ');
  const names = held > 0 && props.leadsAccountStates ? (
    <UsagePlanDisclosure title={t('common.details')} testID={`${props.testID}.heldBack`}>
      <Text style={[styles.identityQualifier, text.detail]}>{visibleHeld.map(account => account.name).join(', ')}</Text>
    </UsagePlanDisclosure>
  ) : null;
  const unread = !pageHasDetail && !props.leadsAccountStates
    && (props.showStandaloneUnreadCount || props.promise) && statement.unreadCount > 0
    ? t('usage.board.plans.capacityNotRead', { count: statement.unreadCount }) : null;
  const lineReason = unread && kind === 'partial' && statement.unreadCount === statement.accounts
    ? unread : [reason, unread].filter(Boolean).join(' · ');
  const pending = kind === 'pending';
  // On the Usage page a body whose read failed says it as its siblings do: one "Not read" line, the header keeping the
  // cause and its one Retry (USAGE 346 D15). A held-back ownership reason stays its own words.
  if (showPageNotRead)
    return <UsageBodyPageLine testID={`${props.testID}.notRead`} title={t('usage.board.page.notReadTitle')} />;
  // A denial or failed read keeps its text and glyph (DESIGN "failures and denials keep their text and glyph"), with the
  // Retry the statement exposes; never the empty state's scene (USAGE-DESIGN-PASS-57 #3).
  const line = mode === 'reason' ? <SurfaceStateCard testID={`${props.testID}.reason`} kind="unavailable" layout="inline"
      size="line" replacesContent title={reason}
      {...(canRetry ? { action: { label: t('common.retry'), onPress: retry } } : {})} />
    : <SurfaceFreshnessLine testID={props.testID} asOf={statement.asOf} reason={lineReason} busy={pending}
      tone={kind === 'failed' ? 'warning' : 'neutral'}
      {...(canRetry ? { action: { label: t('common.retry'), onPress: retry } } : {})} />;
  return names ? <View style={styles.heldBack}>{line}{names}</View> : line;
}

export function formatPlanPercent(fraction: number): string {
  return `${Math.round(Math.max(0, fraction) * 100)}%`;
}

// A plan window whose reset has passed says so; "Outdated" never said what had happened to it.
const PLAN_COUNTDOWN_FORMATTER = { ...ACCOUNT_BLOCK_GAUGE_LABEL_FORMATTER, durationOutdated: () => t('usage.board.plans.resetPassed') };

/** "2h 15m" through the one countdown owner. */
export function formatPlanCountdown(
  atMs: number | null,
  nowMs: number,
): string | null {
  return formatResetCountdown(nowMs, atMs, PLAN_COUNTDOWN_FORMATTER);
}

/** "resets in 2h 15m" while the reset is ahead; a passed one reads "already reset". */
export function formatPlanResetPhrase(atMs: number | null, nowMs: number): string | null {
  return formatResetCountdownPhrase(nowMs, atMs, PLAN_COUNTDOWN_FORMATTER,
    (time) => t('usage.board.plans.capacityResets', { time: t('connectedServicesCollection.meterResetsIn', { time }) }));
}

const PACE_REASON_KEYS = {
  not_derived: 'usage.board.plans.paceNotDerived',
  not_loaded: 'usage.board.plans.paceNotLoaded',
  stale: 'usage.board.plans.paceStale',
  unknown_window: 'usage.board.plans.paceUnknownWindow',
  zero_elapsed: 'usage.board.plans.paceJustStarted',
  // The reading belongs to a window that has since reset (or not begun): the next reading brings the projection back.
  outside_window: 'usage.board.plans.paceAwaitingReading',
  unknown_utilization: 'usage.board.plans.paceUnknownUsage',
  inconsistent_counters: 'usage.board.plans.paceCountersDisagree',
  counter_reset: 'usage.board.plans.paceCounterReset',
  reset_changed: 'usage.board.plans.paceResetMoved',
  denominator_changed: 'usage.board.plans.paceLimitChanged',
  entitlement_changed: 'usage.board.plans.pacePlanChanged',
  non_renewing_end: 'usage.board.plans.pacePlanEnds',
} as const;

/** A pace or ended-window reason in words; the owners' vocabularies share these keys. */
export function planPaceReasonText(reason: string, window: 'current' | 'ended' = 'current'): string {
  // No reading to come can fill a window that has ended.
  if (window === 'ended' && reason === 'outside_window') return t('usage.board.plans.paceOutsideWindow');
  if (reason === 'unknown_denominator') return t('usage.board.plans.paceLimitUnknown');
  const key = (PACE_REASON_KEYS as Readonly<Record<string, (typeof PACE_REASON_KEYS)[keyof typeof PACE_REASON_KEYS]>>)[reason];
  return key ? t(key) : t('usage.board.plans.endedUnusedInsufficient');
}

/** Use the available reading for a forecast or exhaustion, and report a reset independently. */
export function planWindowStatement(
  window: UsagePlanWindow,
  nowMs: number,
): Readonly<{ kind: 'used_up' | 'depletes' | 'at_reset' | 'reset_only' | 'unavailable'; text: string; tone: 'quiet' | 'warning' }> {
  const unavailable = window.paceUnavailable ?? 'not_derived';
  // Used up is the value's fact: nothing comes back before the reset, so an older 0% whose reset is still ahead is used
  // up too. Only once that reset has passed (or none was reported) does an old reading say nothing about now (r230 #75).
  const spentUntilReset = unavailable !== 'stale' || (window.resetAtMs !== null && window.resetAtMs > nowMs);
  if (spentUntilReset && window.remainingFraction !== null && window.remainingFraction <= 0) {
    return {
      kind: 'used_up',
      text: [t('usage.board.plans.cellUsedUp'), window.resetAtMs === null ? t('usage.board.plans.resetNotGiven')
        : t('usage.board.plans.excludedBack', { time: formatMoment(window.resetAtMs, nowMs) })].join(' · '),
      tone: 'warning',
    };
  }
  if (window.pace) {
    if (window.pace.depletesAtMs !== null) {
      return {
        kind: 'depletes',
        text: formatUsagePaceDepletion(window.pace.depletesAtMs, nowMs, window.resetAtMs),
        tone: 'warning',
      };
    }
    return {
      kind: 'at_reset',
      text: t('usage.board.plans.projectionAtReset', {
        percent: formatPlanPercent(window.pace.projectedRemainingFraction),
      }),
      tone: 'quiet',
    };
  }
  if (unavailable === 'unknown_window' && window.resetAtMs !== null) {
    return {
      kind: 'reset_only',
      text: formatPlanResetPhrase(window.resetAtMs, nowMs) ?? formatMoment(window.resetAtMs, nowMs),
      tone: 'quiet',
    };
  }
  return {
    kind: 'unavailable',
    text: t(PACE_REASON_KEYS[unavailable]),
    tone: 'quiet',
  };
}


export function planExclusionText(
  reason: Parameters<typeof connectedServicePoolExclusionText>[0],
  retryAtMs: number | null,
  nowMs: number,
): string {
  const base = connectedServicePoolExclusionText(reason);
  return retryAtMs !== null && retryAtMs > nowMs
    ? `${base} · ${t('usage.board.plans.excludedBack', { time: formatMoment(retryAtMs, nowMs) })}`
    : base;
}

/** An account as people know it: the service's bare mark, its plan or name, and the identity beside it. */
/**
 * Same names told apart only by a trailing number: the shared name, then the number on a line of its own ("Muse
 * account 2"), so a cut at the end of the name never takes the number with it. One presenter for every narrow place
 * that names an account (Resets lanes, Limits tiles; r226 #64, r229 #80).
 */
export function planAccountNumberedLines(name: UsagePlanAccountName): Readonly<{ title: string; detail: string }> | null {
  return name.numbered ? { title: name.numbered.label, detail: t('connectedServicesCollection.accountLabelNumbered',
    { service: name.serviceLabel, number: name.numbered.number }) } : null;
}

export function UsagePlanIdentity(
  props: Readonly<{
    name: UsagePlanAccountName;
    detail?: string | null;
    testID?: string;
    compact?: boolean;
    /**
     * A narrow column (a Capacity cell): the name and the identity that tells same-name accounts apart take a
     * line each, so "Leeroy · codex3@happier.dev" never breaks across three lines mid-address.
     */
    column?: boolean;
  }>,
) {
  const text = usePlanText();
  // The name and the identity that tells same-name accounts apart ("Leeroy Brun", "leeroy@batiplus.ch") each keep one
  // line: in a narrow column the identity goes under the name, elsewhere it follows it on the same line and gives way
  // first. Cut at its end, an address keeps its local part whole and gives up its domain (acceptance 11-21 #4: a middle
  // cut left "c…ier.dev", a wrap broke every address at "@").
  const numbered = props.column ? planAccountNumberedLines(props.name) : null;
  const split = (props.column || props.compact) && props.name.primaryLabel && props.name.identity
    ? { primary: props.name.primaryLabel, identity: props.name.identity }
    : numbered ? { primary: numbered.title, identity: numbered.detail } : null;
  const qualifier = [props.name.qualifier, props.detail]
    .filter(Boolean)
    .join(' · ');
  // A title with an address in it ("we-are@happier.dev", "leeroy@gmail.com's Account") keeps one line for the same
  // reason; a name of words wraps at a space instead of being cut, so "ChatGPT account 2" never reads as "ChatGPT account".
  const addressTitle = !split && props.name.title.includes('@');
  const title = (
    <ConnectedAccountIdentityText
      value={split ? split.primary : props.compact ? props.name.title : props.name.primaryLabel ?? props.name.title}
      style={[styles.identityTitle, text.title, split && !props.column ? styles.identityLead : null]}
      numberOfLines={split || addressTitle ? 1 : props.compact ? 3 : 2}
    />
  );
  const mark = (
    <View style={[styles.identityMark, { height: text.title.lineHeight }]}>
      <ConnectedServiceMark
        service={props.name.service}
        legacyServiceId={props.name.legacyServiceId}
        size="inline"
      />
    </View>
  );
  if (split && props.column) {
    // A narrow cell: the mark and the name, then the address on its own line from the cell's edge, so the whole cell
    // width goes to the part that tells same-name accounts apart.
    return (
      <View testID={props.testID} style={styles.identityStack}>
        <View style={styles.identity}>{mark}<View style={[styles.identityText, styles.identityColumn]}>{title}</View></View>
        <ConnectedAccountIdentityText value={split.identity} style={[styles.identityQualifier, text.detail]} numberOfLines={1} />
      </View>
    );
  }
  return (
    <View testID={props.testID} style={styles.identity}>
      {mark}
      <View style={[styles.identityText, split || addressTitle && (props.column || props.compact) ? styles.identityColumn : null]}>
        {split ? (
          <View style={styles.identityLine}>
            {title}
            <Text style={[styles.identityTitle, text.title, styles.identitySeparator]}>·</Text>
            <ConnectedAccountIdentityText value={split.identity} style={[styles.identityTitle, text.title, styles.identityTrail]}
              numberOfLines={1} />
          </View>
        ) : title}
        {qualifier && !props.compact ? (
          <ConnectedAccountIdentityText
            value={qualifier}
            style={[styles.identityQualifier, text.detail]}
            numberOfLines={1}
          />
        ) : null}
      </View>
    </View>
  );
}

/**
 * No allowance to show. While the allowance read is still outstanding that is all this says, on one
 * held line: an unanswered read is not "none". Only an answered read with nothing in it invites the
 * viewer to connect an account.
 */
export function UsagePlansNothingRead(
  props: Readonly<{
    testID: string;
    slice?: UsageQueryResultSlice;
    /** False when other witnessed facts remain beside this allowance notice. */
    replacesContent?: boolean;
    /** Unsupported secondary insights share one quiet statement, without another empty card. */
    missing?: readonly string[];
    /** The admitted quota projection settled with zero connected plans. */
    noPlansConnected?: boolean;
    promise?: string;
    ownsCause?: boolean;
    onRetry?: UsageRetryRead;
  }>,
) {
  const router = useRouter();
  const text = usePlanText();
  const pageHasDetail = useUsageWidgetPageHasCoverageDetail();
  const signInVisible = !props.missing && !!props.slice && props.replacesContent !== false && !!props.ownsCause
    && props.noPlansConnected === true;
  const commands = useCurrentUiContextLocalCommands(signInVisible ? [{ key: 'signIn', title: t('usage.board.plans.capacitySignIn'),
    invoke: () => router.push(SETTINGS_ROUTES.connectedServicesAgentSignIn as Parameters<typeof router.push>[0]) }] : []);
  if (props.missing) return props.missing.length ? (
    <Text testID={props.testID} style={[styles.legend, text.detail]}>
      {t('usage.board.plans.insufficientSummary', { items: [...new Set(props.missing)].join(', ') })}
    </Text>
  ) : null;
  if (!props.slice) return null;
  const outstanding = isUsageReadOutstanding(props.slice, ['quota']);
  const coverage = (
    <UsageCoverageLine
      slice={props.slice}
      sources={['quota']}
      {...(props.onRetry ? { onRetry: props.onRetry } : {})}
      testID={`${props.testID}.coverage`}
    />
  );
  // The body holds its room with the first-load skeleton (lab kitstates "Loading · first time"), never a
  // blank card under a header. Once the Usage page's own detail has arrived its header says what is still
  // being read; before that (and on Home, a Board) the quiet line under the skeleton says it.
  const reading = <UsageBodyReading testID={`${props.testID}.loading`} />;
  if (outstanding && pageHasDetail) return reading;
  if (outstanding) return <>{reading}{coverage}</>;
  if (props.noPlansConnected) {
    // Where Limits is not beside it to say the cause, a card keeps its one line rather than standing title-only (82B B2).
    if (!props.ownsCause && props.replacesContent !== false && props.promise)
      return <UsagePlanPromiseLine testID={props.testID} promise={props.promise} />;
    if (!props.ownsCause || props.replacesContent === false) return null;
    return (
      <SurfaceStateCard
        testID={props.testID}
        kind="empty"
        replacesContent
        scene="connectAccount"
        title={t('usage.board.plans.capacitySignInTitle')}
        reason={props.promise}
        action={{
          label: t('usage.board.plans.capacitySignIn'),
          testID: `${props.testID}.signIn`,
          onPress: () => { void commands.invoke('signIn'); },
        }}
      />
    );
  }
  return (
    <View style={styles.nothingRead}>
      <UsageBodyInsufficient
        testID={props.testID}
        replacesContent={props.replacesContent}
        title={t('usage.board.plans.capacityNoReads')}
        reason={t('usage.board.plans.capacityNoReadsReason')}
        action={{
          label: t('usage.board.plans.openConnectedServices'),
          onPress: () =>
            router.push(
              SETTINGS_ROUTES.connectedServices as Parameters<
                typeof router.push
              >[0],
            ),
        }}
      />
      {coverage}
    </View>
  );
}

/**
 * What a body derived from the allowances will show, in one quiet line, when the cause is said by Capacity (Limits) and
 * the sheet's header: the scene and the reason belong to the cause, so a sheet never repeats either (Plans ×4).
 */
export function UsagePlanPromiseLine(props: Readonly<{ testID: string; promise: string }>) {
  return <SurfaceStateCard testID={props.testID} kind="empty" layout="inline" size="line" replacesContent title={props.promise} />;
}

/** One quiet legend line, said once under the meters it explains. */
export function UsagePlanLegend(
  props: Readonly<{ parts: readonly string[]; testID?: string }>,
) {
  const text = usePlanText();
  return (
    <Text testID={props.testID} style={[styles.legend, text.detail]}>
      {props.parts.join(' · ')}
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  nothingRead: { gap: theme.space.s12 },
  identity: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.s8,
    minWidth: 0,
    // In a wrapping row (a Used-first title) the name and its detail wrap inside the row instead of running under the value.
    maxWidth: '100%',
  },
  // Centred on the first line, so a name that wraps keeps its mark beside its start.
  identityMark: { flexShrink: 0, justifyContent: 'center' },
  identityStack: { minWidth: 0, gap: theme.space.s2 },
  heldBack: { gap: theme.space.s4 },
  identityText: {
    flexShrink: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    columnGap: theme.space.s6,
  },
  // One stretched, unwrapped column: a wrapping column sizes its line to the widest child, so a one-line address
  // overflowed the cell instead of giving up its middle.
  identityColumn: { flexDirection: 'column', alignItems: 'stretch', flexWrap: 'nowrap' },
  // The name, then its address on the same line: both one line, the address giving way first.
  identityLine: { flexDirection: 'row', alignItems: 'baseline', minWidth: 0, columnGap: theme.space.s4 },
  identityLead: { flexShrink: 1, minWidth: 0 },
  identitySeparator: { flexShrink: 0 },
  identityTrail: { flexShrink: 100, minWidth: 0 },
  identityTitle: {
    ...Typography.default('semiBold'),
    color: theme.colors.text.primary,
  },
  identityQualifier: {
    ...Typography.default(),
    color: theme.colors.text.tertiary,
  },
  legend: {
    ...Typography.default(),
    color: theme.colors.text.tertiary,
  },
  sectionHead: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    columnGap: theme.space.s8,
    rowGap: theme.space.s2,
  },
  sectionTitle: {
    ...Typography.default('semiBold'),
    color: theme.colors.text.primary,
  },
  sectionMeta: {
    ...Typography.default(),
    color: theme.colors.text.tertiary,
    flexShrink: 1,
  },
  sectionAction: { marginLeft: 'auto' },
  disclosureHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    alignSelf: 'flex-start',
    borderRadius: theme.borderRadius.sm,
  },
  disclosureLabel: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: theme.space.s6, flexShrink: 1, minWidth: 0 },
  disclosureTitle: { flexShrink: 0 },
  dependencyLine: { ...Typography.default(), color: theme.colors.text.secondary, flexShrink: 1 },
  disclosureRow: { alignSelf: 'stretch', flex: 1, minWidth: 0, alignItems: 'flex-start' },
  disclosureMark: { justifyContent: 'center' },
  disclosureRowLabel: { flex: 1, minWidth: 0, gap: theme.space.s4 },
  disclosureRowHead: { flexDirection: 'row-reverse', alignItems: 'flex-start', gap: theme.space.s16 },
  disclosureBody: { paddingTop: theme.space.s8 },
  rank: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: theme.space.s4,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.default,
  },
  rankSelected: {
    backgroundColor: theme.colors.text.primary,
    borderColor: theme.colors.text.primary,
  },
  rankText: {
    ...Typography.default('semiBold'),
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
  },
  rankTextSelected: { color: theme.colors.surface.base },
}));

/**
 * The Plans bodies' two text steps, from the shared page-row owner at the viewer's density: a row's
 * title and its quiet second line. No body carries its own point sizes.
 */
export function usePlanText(): Readonly<{
  title: Readonly<{ fontSize: number; lineHeight: number }>;
  detail: Readonly<{ fontSize: number; lineHeight: number }>;
}> {
  const metrics = usePageRowMetrics('list');
  return React.useMemo(
    () => ({
      title: { fontSize: metrics.title.fontSize, lineHeight: metrics.title.lineHeight },
      detail: { fontSize: metrics.subtitle.fontSize, lineHeight: metrics.subtitle.lineHeight },
    }),
    [metrics],
  );
}

/** A section inside one body: its name, one quiet qualifier, and at most one action at the far end. */
export function UsagePlanSectionHead(
  props: Readonly<{ title: string; meta?: string | null; action?: React.ReactNode; testID?: string }>,
) {
  const text = usePlanText();
  return (
    <View testID={props.testID} style={styles.sectionHead}>
      <Text accessibilityRole="header" style={[styles.sectionTitle, text.title]}>
        {props.title}
      </Text>
      {props.meta ? (
        <Text style={[styles.sectionMeta, text.detail]} numberOfLines={2}>
          {props.meta}
        </Text>
      ) : null}
      {props.action ? <View style={styles.sectionAction}>{props.action}</View> : null}
    </View>
  );
}

/**
 * Detail behind one quiet line, on the shared disclosure contract. The body mounts only while open, so
 * a closed disclosure builds none of its rows.
 */
export function UsagePlanDisclosure(
  props: Readonly<{
    title: string;
    /** What assistive tech and commands call it when the drawn title leans on its widget ("Exact values"). */
    name?: string;
    meta?: string | null;
    /**
     * The row this disclosure opens from (a plan's identity and its quiet line), drawn in place of the title, which
     * then names it for assistive tech. A row's figure stays beside it in `trailing`, outside the press target.
     */
    label?: React.ReactNode;
    trailing?: React.ReactNode;
    /**
     * A dependency line ("Appears when you set your night hours", "No plan prices reported yet"): one regular,
     * secondary sentence that wraps on a phone, never a title cut mid-word (82C N-H).
     */
    dependency?: boolean;
    testID: string;
    children: React.ReactNode;
    loadExactHistory?: boolean;
  }>,
) {
  const { theme } = useUnistyles();
  const text = usePlanText();
  const reducedMotion = useReducedMotionPreference();
  const [expanded, setExpanded] = React.useState(false);
  const acquireExactHistory = React.useContext(UsageExactHistoryDemandContext);
  React.useEffect(() => expanded && props.loadExactHistory ? acquireExactHistory?.() : undefined,
    [expanded, props.loadExactHistory, acquireExactHistory]);
  const name = props.name ?? props.title;
  const toggle = () => setExpanded(value => !value);
  useUsageDisclosureCommand(name, expanded, toggle);
  return (
    <ExpandableItem
      testID={props.testID}
      expanded={expanded}
      onExpandedChange={toggle}
      showDivider={false}
      bodyStyle={styles.disclosureBody}
      header={({ headerProps }) => {
        const pressable = (
        <HappierPressable
          testID={`${props.testID}-header`}
          onPress={headerProps.onPress}
          accessibilityRole="button"
          accessibilityLabel={[name, props.meta].filter(Boolean).join(', ')}
          expanded={expanded}
          style={(state) => [
            styles.disclosureHeader,
            props.label ? styles.disclosureRow : null,
            state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null,
            focusRingStyle({ focused: state.focused, color: theme.colors.border.focus }),
          ]}
        >
          {/* Beside a row of several lines the chevron centres on the first one, its title. */}
          <View style={props.label ? [styles.disclosureMark, { height: text.title.lineHeight }] : null}>
            <HappierDisclosureChevron
              expanded={expanded}
              color={theme.colors.text.secondary}
              size={12}
              reducedMotion={reducedMotion}
            />
          </View>
          {/* The title never wraps beside its meta: where both do not fit (a phone) the meta moves beneath it. */}
          {props.label ? <View style={styles.disclosureRowLabel}>{props.label}</View> : <View style={styles.disclosureLabel}>
            {props.dependency
              ? <Text style={[styles.dependencyLine, text.detail]}>{props.title}</Text>
              : <Text style={[styles.sectionTitle, styles.disclosureTitle, text.title]} numberOfLines={1}>{props.title}</Text>}
            {props.meta ? <Text style={[styles.sectionMeta, text.detail]}>{props.meta}</Text> : null}
          </View>}
        </HappierPressable>
        );
        // Read a plan's figure before its account caption while keeping the figure on the trailing edge.
        return props.trailing ? <View style={styles.disclosureRowHead}>{props.trailing}{pressable}</View> : pressable;
      }}
    >
      {props.children}
    </ExpandableItem>
  );
}

/** A member's place in its pool's own order; filled for the member in use, a dash for a skipped one. */
export function UsagePlanRank(props: Readonly<{ rank: number | null; selected?: boolean }>) {
  const text = usePlanText();
  return (
    <View style={[styles.rank, props.selected ? styles.rankSelected : null]} accessibilityElementsHidden importantForAccessibility="no">
      <Text style={[styles.rankText, { fontSize: text.detail.fontSize - 1, lineHeight: text.detail.lineHeight - 2 }, props.selected ? styles.rankTextSelected : null]}>
        {props.rank ?? '–'}
      </Text>
    </View>
  );
}
