import * as React from 'react';
import { usageResetStartFailureMessage } from './plans/usageResetStartFailure';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';
import { PendingResetStartCancelResultV1Schema } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { ChartDatum, HAPPIER_DATA_METRICS, IntervalTimeline, formatHappierDataExactShare, type HappierChartDatum } from '@happier-dev/plugin-ui/presentation';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { AccountUsageResetsLine } from '@/components/settings/connectedServices/usage/AccountUsageFacts';
import { useWidgetFrameBodyCaption } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { WidgetSummary } from '@/components/widgets/frame/WidgetSummary';
import { visuallyHiddenStyle } from '@/components/ui/accessibility/visuallyHiddenStyle';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { useDeviceType } from '@/utils/platform/responsive';
import { Modal } from '@/modal';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { useSessionDisplayNameSource } from '@/sync/domains/state/storage';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { t } from '@/text';
import { usageSignatureAccent } from '../usageAccent';
import {
  leadingUsageRows,
  UsageBodyInsufficient,
  UsageShowAllRows,
  useUsagePluginTheme,
  useUsagePageLayoutId,
  useUsageSessionPageHost,
  type UsageBodyProps,
} from './usageBodyKit';
import { adviseUsageBankedReset, type UsagePlanAccount, type UsagePlanEvent } from './plans/usagePlansModel';
import { UsageCalendarExportButton, useUsagePlanAction } from './plans/UsagePlanActions';
import { UsageAccountResetStartSection, UsageResetStartSection } from './plans/UsageResetStartControl';
import type { UsageCalendarExportInput } from '@happier-dev/protocol/usage/usageCalendarExport';
import {
  useUsagePlans,
  type UsagePlanAccountName,
} from './plans/useUsagePlans';
import {
  formatPlanCountdown,
  formatPlanPercent,
  planAccountNumberedLines,
  UsagePlanIdentity,
  UsagePlanAccountStates,
  UsagePlanDisclosure,
  UsagePlanSectionHead,
  UsagePlansNothingRead,
  usePlanText,
} from './plans/UsagePlanParts';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { formatResetAtTime } from '@/utils/time/formatResetAtTime';
import { summarizeConnectedServiceQuotaRecoveryCredits } from '@/sync/domains/connectedServices/connectedServiceQuotaGauge';
import { readFreshRecoveryCreditObservationTime } from '@/sync/domains/connectedServices/connectedServiceQuotaRecoveryCreditReceiptPresentation';
import { formatWithCachedDateTimeFormatter, getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';

// Resets are real future events. Advance through the reader's calendar as on the
// existing reset lanes; analytics query offsets describe fixed accounting buckets.
function resetLocalDayStart(atMs: number, daysAhead = 0): number {
  const local = new Date(atMs);
  local.setDate(local.getDate() + daysAhead);
  return local.setHours(0, 0, 0, 0);
}

function eventText(event: UsagePlanEvent): string {
  switch (event.kind) {
    case 'reset':
      return t('usage.board.plans.eventReset', { window: event.label ?? '' });
    case 'renews':
      return t('usage.board.plans.eventRenews');
    case 'ends':
      return t('usage.board.plans.eventEnds');
    case 'credit_expires':
      return t('usage.board.plans.eventCredit');
  }
}

/** The exact moment in the reader's own zone and words, to the second the row's shorter time leaves out. */
const RESET_EXACT_TIME_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({ dateStyle: 'medium', timeStyle: 'medium' });

/** The moment's exact precision and the current allowance stay in domain units, never generic milliseconds. */
function resetEventDatum(event: UsagePlanEvent, title: string): HappierChartDatum | null {
  const remaining = event.kind === 'reset' ? event.window?.remainingFraction : null;
  const percent = remaining == null ? null : formatHappierDataExactShare(remaining, getAppFormattingLocale());
  if (event.atMs % 60_000 === 0 && (percent === null || formatPlanPercent(remaining!) === percent)) return null;
  return { keyboard: false, label: [title, eventText(event)].filter(Boolean).join(' · '), value: [formatWithCachedDateTimeFormatter(event.atMs, undefined, RESET_EXACT_TIME_OPTIONS),
    percent === null ? null : t('usage.board.plans.listLeftNow', { percent })].filter(Boolean).join(' · ') };
}

/**
 * Every known reset, renewal, ending and banked-reset expiry, from the accepted B reads. The span is
 * the facts' own (now to the last known moment); waiting work and banked resets act through their
 * existing owners.
 */
export function UsageResetPlannerWidget(props: UsageBodyProps) {
  const plans = useUsagePlans(props.slice, props.model.refresh);
  const { projection, nameOf, nowMs } = plans;
  const presentation = useWidgetPresentation();
  const layoutId = useUsagePageLayoutId();
  const openedSessionId = useUsageSessionPageHost() ?? undefined;
  const useCalendarSizes = layoutId !== 'overview' && layoutId !== 'coach';
  // A tile keeps to the shared timeline, whose own rows are the exact list at that size.
  const tile = presentation?.size === 'small';
  // With room for a lane per plan the planner is the timeline across the coming days (lab `p2reset`, p2sheet-D); a
  // narrow column (a phone, lab p2sheet-P) lists the next resets first with the rest one press away.
  const width = presentation?.geometry?.width ?? null;
  const homeWeek = layoutId === null && presentation?.size === 'medium';
  const week = useCalendarSizes && presentation?.size === 'medium' && !homeWeek;
  const calendar = useCalendarSizes && (presentation?.size === 'full' || presentation?.size === 'tall' || presentation?.size === 'large');
  // Wide is the next reset beside the coming week as one strip (Home's default Resets, lab final Home), Medium on Home
  // the figure over the same strip: the size chooses it, never the card's pixel width, which on Home always has room
  // for a lane per plan.
  const strip = homeWeek || (useCalendarSizes && presentation?.size === 'wide');
  const laneRoom = width !== null && width >= HAPPIER_DATA_METRICS.laneSideLabelMinWidthPx;
  // Full is the calendar where lanes keep their side labels; a phone column is the agenda under the same lead.
  const lanes = week || (calendar && (width === null || laneRoom)) || (!tile && !strip && laneRoom);
  const stacked = useDeviceType() === 'phone' || homeWeek;
  const [expanded, setExpanded] = React.useState(false);
  const [retainedWallets, setRetainedWallets] = React.useState<ReadonlySet<string>>(() => new Set());
  const retainWallet = React.useCallback((accountKey: string, retain: boolean) => {
    setRetainedWallets(previous => {
      if (previous.has(accountKey) === retain) return previous;
      const next = new Set(previous);
      if (retain) next.add(accountKey);
      else next.delete(accountKey);
      return next;
    });
  }, []);
  const refresh = plans.refresh;
  const settle = React.useCallback(() => { void refresh(); }, [refresh]);
  // A scoped Session keeps its private queued-message list. The Account view uses metadata only.
  const sessions = props.query.session;
  const sessionId = Array.isArray(sessions) ? (sessions.length === 1 ? sessions[0]! : null) : (sessions ?? null);
  // Off the Usage page (a Home card) the reset it leads with names its account.
  useWidgetFrameBodyCaption(layoutId === null ? null : t('usage.board.plans.resetsCaption'));
  if (projection.accounts.length === 0) {
    return (
      <View style={styles.body}>
        <UsagePlansNothingRead
          testID={`${props.testID}.none`}
          slice={props.slice}
          noPlansConnected={projection.noPlansConnected}
          promise={t('usage.board.plans.resetsNoneConnected')}
          onRetry={props.model.refresh}
        />
      </View>
    );
  }
  const withCredits = projection.accounts.filter(
    (account) => (account.recoveryCredits?.availableCount ?? 0) > 0 || retainedWallets.has(account.key),
  );
  const waiting = projection.accounts.flatMap((account) =>
    account.read?.waitingWork.status === 'available'
      ? account.read.waitingWork.entries.map((entry) => ({ account, entry }))
      : [],
  );
  const selectedEvents = projection.events.flatMap<UsageCalendarExportInput['selectedEvents'][number]>(event => {
    const account = projection.accounts.find(account => account.key === event.accountKey)?.source?.ref;
    if (!account) return [];
    if (event.kind === 'renews') return [{ account, kind: 'renewal', eventKey: event.key }];
    if (event.kind === 'reset' && event.window) return [{ account, kind: 'reset', meterId: event.window.meterId, eventKey: event.key }];
    return [];
  });
  const walletRows = withCredits.length > 0 ? (
    <WalletRows accounts={withCredits} serverId={props.serverId} openedSessionId={openedSessionId}
      nameOf={nameOf} nowMs={nowMs} onApplied={settle} retainWallet={retainWallet} testID={props.testID} />
  ) : null;
  const nextReset = useCalendarSizes ? projection.events.find(event => event.kind === 'reset') : undefined;
  const dayStartMs = resetLocalDayStart(nowMs);
  const dayEndMs = resetLocalDayStart(dayStartMs, 1);
  const weekEnd = week ? resetLocalDayStart(dayStartMs, 7) : undefined;
  const stripDaybreaks = strip ? Array.from({ length: 8 }, (_, day) => resetLocalDayStart(dayStartMs, day)) : null;
  const chartEvents = weekEnd === undefined ? projection.events : projection.events.filter(event => event.atMs < weekEnd);
  // Home's Full card is one coming week with a lane per service, as every plan's own lane would no longer fit it (lab
  // home-widgets-1212 r2 `lanesPic`); up to three plans keep a lane each.
  const byService = layoutId === null && calendar && presentation?.size === 'full'
    && new Set(projection.events.map(event => event.accountKey)).size > SERVICE_LANES_ABOVE_PLANS;
  const outsideWeek = weekEnd === undefined ? [] : projection.events.slice(chartEvents.length);
  return (
    <View style={styles.body} testID={`${props.testID}.resets`}>
      {projection.hasSettledEmptySchedule ? (
        <UsageBodyInsufficient
          testID={`${props.testID}.noResets`}
          replacesContent={false}
          title={t('usage.board.plans.resetsNone')}
          reason={t('usage.board.plans.resetsNoneReason')}
        />
      ) : projection.events.length > 0 && stripDaybreaks ? (
        // Medium and a phone have no room for the strip beside the figure: the figure stands over it.
        <View style={stacked ? styles.body : styles.stripRow}>
          {nextReset ? <View style={stacked ? null : styles.stripLead}>
            <ResetSummary accounts={projection.accounts} event={nextReset} nameOf={nameOf} nowMs={nowMs} hairline={false}
              testID={`${props.testID}.next`} />
          </View> : null}
          <View style={stacked ? null : styles.stripPlot}>
            <ResetWeekStrip accounts={projection.accounts} events={projection.events} nameOf={nameOf} nowMs={nowMs}
              daybreaks={stripDaybreaks} nextKey={nextReset?.key ?? null} testID={`${props.testID}.week`} />
          </View>
        </View>
      ) : projection.events.length > 0 ? (
        <>
          {/* The summary owns the room on both sides of its hairline: what it leads follows without a second gap. */}
          <View style={nextReset ? null : styles.body}>
          {nextReset ? <ResetSummary accounts={projection.accounts} event={nextReset} nameOf={nameOf} nowMs={nowMs}
            testID={`${props.testID}.next`} /> : null}
          {tile || lanes ? <ResetTimeline
            accounts={projection.accounts}
            events={chartEvents}
            nameOf={nameOf}
            nowMs={nowMs}
            lanes={lanes}
            dayStartMs={dayStartMs}
            dayEndMs={dayEndMs}
            weekEnd={byService ? resetLocalDayStart(dayStartMs, 7) : weekEnd}
            byService={byService}
            nextKey={layoutId === null ? nextReset?.key ?? null : null}
            testID={`${props.testID}.timeline`}
          /> : (() => {
            // The summary already shows the next reset, so the visible list goes on from the one after it. The list stays the
            // exact-values path for every reset: the next one keeps its row there for assistive tech, drawn by the summary.
            const lead = leadingUsageRows(nextReset ? projection.events.filter(event => event !== nextReset) : projection.events, expanded);
            return <>
              <ResetList
                accounts={projection.accounts}
                events={nextReset ? [nextReset, ...lead.rows] : lead.rows}
                shownAbove={nextReset?.key ?? null}
                nameOf={nameOf}
                nowMs={nowMs}
                testID={`${props.testID}.list`}
              />
              <UsageShowAllRows label={t('usage.widgets.usage_resets')} testID={`${props.testID}.showAll`} total={projection.events.length}
                hidden={lead.hidden} expanded={expanded} onToggle={() => setExpanded((value) => !value)} />
            </>;
          })()}
          </View>
          {outsideWeek.length > 0 ? <>
            {expanded ? <ResetList accounts={projection.accounts} events={outsideWeek} nameOf={nameOf} nowMs={nowMs}
              testID={`${props.testID}.later`} /> : null}
            <UsageShowAllRows label={t('usage.widgets.usage_resets')} testID={`${props.testID}.showAll`}
              total={projection.events.length} hidden={outsideWeek.length} expanded={expanded}
              onToggle={() => setExpanded(current => !current)} />
          </> : null}
        </>
      ) : null}
      {/* The strip is a glance; the calendar sizes and the Usage page keep the export. */}
      {selectedEvents.length > 0 && !strip ? <UsageCalendarExportButton input={{ query: props.query, selectedEvents }}
        serverId={props.serverId} testID={`${props.testID}.calendarExport`} /> : null}
      {withCredits.length > 0 ? (
        <View style={styles.waiting} testID={`${props.testID}.wallet`}>
          <UsagePlanSectionHead title={t('usage.board.plans.walletTitle')} meta={t('usage.board.plans.walletMeta')} />
          {/* Several accounts with banked resets are one line; the account to spend one on is chosen on press (82C B5). */}
          {withCredits.length > 1 ? (
            <UsagePlanDisclosure title={walletSummary(withCredits, nowMs)} testID={`${props.testID}.wallet.summary`}>
              {walletRows}
            </UsagePlanDisclosure>
          ) : walletRows}
        </View>
      ) : null}
      {waiting.length > 0 ? (
        <View style={styles.waiting} testID={`${props.testID}.waiting`}>
          <UsagePlanSectionHead title={t('usage.board.plans.waitingTitle')} meta={String(waiting.length)} />
          {waiting.map(({ account, entry }) => (
            <WaitingRow
              key={`${entry.sessionId}:${entry.localId}`}
              sessionId={entry.sessionId}
              localId={entry.localId}
              serverId={props.serverId}
              ready={entry.readiness.status === 'ready'}
              window={
                account.windows.find(
                  (window) => window.meterId === entry.meterId,
                )?.label ?? null
              }
              onSettled={settle}
              testID={`${props.testID}.waiting.${entry.localId}`}
            />
          ))}
        </View>
      ) : null}
      {sessionId ? (
        <UsageResetStartSection
          sessionId={sessionId}
          serverId={props.serverId}
          accounts={projection.accounts}
          nameOf={nameOf}
          nowMs={nowMs}
          onSettled={settle}
          testID={`${props.testID}.resetStart`}
        />
      ) : sessions === null ? (
        <UsageAccountResetStartSection
          serverId={props.serverId}
          accounts={projection.accounts}
          nameOf={nameOf}
          nowMs={nowMs}
          onSettled={settle}
          testID={`${props.testID}.resetStart`}
        />
      ) : null}
      <UsagePlanAccountStates accounts={projection.accounts} nameOf={nameOf} slice={props.slice}
        onRetry={props.model.refresh} testID={`${props.testID}.state`} replacesContent={projection.events.length === 0}
        promise={projection.hasSettledEmptySchedule ? undefined : t('usage.board.plans.resetsNoneConnected')} />
    </View>
  );
}

function WalletRows({ accounts, serverId, openedSessionId, nameOf, nowMs, onApplied, retainWallet, testID }: Readonly<{
  accounts: readonly UsagePlanAccount[];
  serverId: string;
  openedSessionId?: string;
  nameOf: (account: UsagePlanAccount) => UsagePlanAccountName;
  nowMs: number;
  onApplied: () => void;
  retainWallet: (accountKey: string, retain: boolean) => void;
  testID: string;
}>) {
  const text = usePlanText();
  return accounts.map(account => {
    const advice = adviseUsageBankedReset(account);
    return (
      <View key={account.key} style={styles.credits} testID={`${testID}.wallet.${account.accountId}`}>
        <UsagePlanIdentity name={nameOf(account)} compact />
        <AccountUsageResetsLine
          testID={`${testID}.credits.${account.accountId}`}
          recoveryCredits={account.recoveryCredits}
          serviceId={buildQualifiedPluginContributionKey(account.service)}
          accountId={account.accountId}
          serverId={serverId}
          openedSessionId={openedSessionId}
          snapshotFetchedAtMs={account.observedAtMs}
          now={nowMs}
          onApplied={onApplied}
          recoveryCreditsObservedAtMs={readFreshRecoveryCreditObservationTime({
            recoveryCredits: account.recoveryCredits,
            fetchedAt: account.observedAtMs,
            staleSince: account.stale ? account.observedAtMs : null,
          })}
          onRetainRow={retain => retainWallet(account.key, retain)}
        />
        {advice ? (
          <Text testID={`${testID}.wallet.${account.accountId}.advice`} style={[styles.listEvent, text.detail]}>
            {t(
              advice.kind === 'expires_before_reset'
                ? 'usage.board.plans.walletExpiresFirst'
                : 'usage.board.plans.walletOutlasts',
              {
                window: advice.window.label,
                expires: formatMoment(advice.expiresAtMs, nowMs),
                reset: formatMoment(advice.resetAtMs, nowMs),
              },
            )}
          </Text>
        ) : null}
      </View>
    );
  });
}

/**
 * Several accounts' banked resets in one line: how many accounts, the resets each holds, and the first expiry, from the
 * same summary owner each account's row uses.
 */
function walletSummary(accounts: readonly UsagePlanAccount[], nowMs: number): string {
  const summaries = accounts.flatMap(account => summarizeConnectedServiceQuotaRecoveryCredits(account.recoveryCredits, nowMs) ?? []);
  const counts = summaries.map(summary => summary.availableCount);
  const each = counts.length === accounts.length && counts.every(count => count === counts[0]);
  const expiries = summaries.flatMap(summary => summary.nextExpiresAtMs ?? []);
  return t('usage.board.plans.walletSummary', { accounts: accounts.length, each,
    resets: each ? counts[0]! : counts.reduce((sum, count) => sum + count, 0),
    expires: expiries.length ? formatResetAtTime(Math.min(...expiries), nowMs) : null });
}

/** `lit`: on Home the next reset alone takes the amber, and every other moment is quiet ink. */
function ResetMarker(props: Readonly<{ kind: UsagePlanEvent['kind']; lit?: boolean }>) {
  const { theme } = useUnistyles();
  const accent = props.lit === undefined ? usageSignatureAccent(theme)
    : props.lit ? theme.colors.state.warning.foreground : theme.colors.text.tertiary;
  switch (props.kind) {
    case 'reset':
      return <View style={[styles.dot, { backgroundColor: accent }]} />;
    case 'renews':
      return (
        <View style={[styles.dot, styles.ring, { borderColor: accent }]} />
      );
    case 'ends':
      return (
        <Icon
          name="flag"
          size={12}
          color={theme.colors.state.warning.foreground}
        />
      );
    case 'credit_expires':
      return (
        <View
          style={[
            styles.diamond,
            { borderColor: theme.colors.state.warning.foreground },
          ]}
        />
      );
  }
}

function ResetTimeline(
  props: Readonly<{
    accounts: readonly UsagePlanAccount[];
    events: readonly UsagePlanEvent[];
    nameOf: (account: UsagePlanAccount) => UsagePlanAccountName;
    nowMs: number;
    /** A lane per plan across the coming days, each moment its marker (lab `p2reset`). */
    lanes?: boolean;
    dayStartMs: number;
    dayEndMs: number;
    weekEnd?: number;
    /** One lane per service, holding all its plans' moments; the plan is named by the mark's own reading. */
    byService?: boolean;
    /** On Home: the one moment that is lit. */
    nextKey?: string | null;
    testID: string;
  }>,
) {
  const theme = useUsagePluginTheme();
  const text = usePlanText();
  const presentation = useWidgetPresentation();
  const last = Math.max(props.nowMs, ...props.events.map(event => event.atMs));
  const singlePlanLane = props.lanes && props.accounts.length === 1;
  // A lone plan shows at least its current calendar day, with the name beside the marks.
  // Leave the last marker inside the plot when it extends beyond today's domain.
  const laneEnd = last + (last - props.dayStartMs) * 0.03;
  const end = props.weekEnd ?? (singlePlanLane ? Math.max(laneEnd, props.dayEndMs)
    : props.lanes ? last + (last - props.nowMs) * 0.03 : last);
  // The lanes read as days (lab p2sheet-D): the plot opens at today's midnight with now drawn across it, and each
  // coming midnight is a tick named by its day; the timeline drops ticks that would crowd.
  const start = props.lanes ? props.dayStartMs : props.nowMs;
  const ticks: number[] = [];
  if (props.lanes) {
    for (let day = 1; ; day += 1) {
      const midnight = resetLocalDayStart(start, day);
      if (midnight >= (props.weekEnd ?? last)) break;
      ticks.push(midnight);
    }
  }
  const dayLabel = (value: number) => value === start ? t('usage.today')
    : value === end ? null : formatWithCachedDateTimeFormatter(value, undefined, { weekday: 'short', day: 'numeric' });
  const byKey = new Map(props.accounts.map(account => [account.key, account]));
  const eventsByKey = new Map(props.events.map(event => [event.key, event]));
  const kinds = [...new Set(props.events.map(event => event.kind))];
  const nameOfEvent = (event: UsagePlanEvent) => {
    const account = byKey.get(event.accountKey);
    return account ? props.nameOf(account) : null;
  };
  const services = new Map<string, { plans: Set<string>; after?: string }>();
  if (props.byService) for (const event of props.events) {
    const key = nameOfEvent(event)?.serviceLabel ?? '';
    const service = services.get(key) ?? { plans: new Set<string>() };
    service.plans.add(event.accountKey);
    if (event.atMs >= end) service.after ??= `${formatMoment(event.atMs, props.nowMs)} →`;
    services.set(key, service);
  }
  return <View style={styles.timeline}><IntervalTimeline theme={theme} label={t('usage.board.plans.resetsCaption')} testID={props.testID}
    domain={{ start, end }}
    size={presentation?.size === 'small' ? 'tile' : 'full'}
    {...(props.lanes ? { layout: 'lanes' as const, ticks, laneLabel: t('usage.widgets.usage_capacity'), formatTick: dayLabel,
      ...(singlePlanLane ? { laneLabelPlacement: 'beside' as const } : {}), now: { at: props.nowMs, label: t('usage.board.plans.burnNow') } } : { geometry: presentation?.geometry })}
    startLabel={t('common.start')}
    valuesLabel={`${t('usage.widgets.usage_resets')}: ${t('usage.board.charts.showValues')}`}
    valuesCollapseLabel={t('usage.board.charts.hideValues')}
    formatValue={value => formatMoment(value, props.nowMs)}
    intervals={props.events.map(event => {
      const account = byKey.get(event.accountKey);
      const name = account ? props.nameOf(account) : null;
      const numbered = name ? planAccountNumberedLines(name) : null;
      const datum = resetEventDatum(event, name?.title ?? '');
      const service = props.byService ? services.get(name?.serviceLabel ?? '') : undefined;
      const left = event.kind === 'reset' && event.window?.remainingFraction != null
        ? t('usage.board.plans.listLeftNow', { percent: formatPlanPercent(event.window.remainingFraction) }) : null;
      return { id: event.key, kind: 'point' as const,
        label: [name?.primaryLabel ?? name?.title, name?.qualifier, eventText(event)].filter(Boolean).join(' · '),
        // A lane is the plan: its identity, never its title alone, so two "Leeroy" accounts keep their own lanes.
        ...(service ? { lane: name?.serviceLabel ?? '', laneMeta: String(service.plans.size),
          laneGlyph: <ConnectedServiceMark service={name?.service} legacyServiceId={name?.legacyServiceId ?? null} size="inline" />,
          ...(service.after ? { laneAfter: service.after } : {}) } : { lane: name ? name.identity ? `${name.primaryLabel ?? name.title} · ${name.identity}` : name.title : '',
        // Drawn as the pool cell draws an account: the name, its address beneath with the local part whole (11-22 #34).
        // Same names told apart only by a number keep it on its own line, so truncation never cuts it (r226 #64).
        ...(name?.identity ? { laneTitle: name.primaryLabel ?? name.title, laneDetail: name.identity }
          : numbered ? { laneTitle: numbered.title, laneDetail: numbered.detail } : {}) }),
        datum: datum ?? { keyboard: false, label: name?.title ?? '',
          value: [formatMoment(event.atMs, props.nowMs), service ? left : null].filter(Boolean).join(' · ') },
        annotation: datum?.value,
        // Each mark says which window it is ("Weekly", "5-hour") or what happens (lab p2sheet-D).
        ...(props.lanes && !props.byService ? { markLabel: event.kind === 'reset' && event.label ? event.label : eventText(event) } : {}),
        start: event.atMs, end: event.atMs };
    })}
    renderMarker={interval => <ResetMarker kind={eventsByKey.get(interval.id)!.kind}
      {...(props.nextKey ? { lit: interval.id === props.nextKey } : {})} />} />
    {/* A key earns its line only when marks of two kinds share the lanes; a window mark names itself ("Weekly"). */}
    {props.lanes && kinds.length > 1 ? <View style={styles.legend} testID={`${props.testID}.legend`}>
      {kinds.map(kind => <View key={kind} style={styles.legendKey}>
        <ResetMarker kind={kind} {...(props.nextKey ? { lit: false } : {})} />
        <Text style={[styles.listEvent, text.detail]}>{t(LEGEND_KEYS[kind])}</Text>
      </View>)}
    </View> : null}
  </View>;
}

/** What each marker means, said once beneath the lanes. */
const LEGEND_KEYS = {
  reset: 'usage.board.plans.legendWindowReset',
  renews: 'usage.board.plans.eventRenews',
  ends: 'usage.board.plans.eventEnds',
  credit_expires: 'usage.board.plans.eventCredit',
} as const satisfies Record<UsagePlanEvent['kind'], string>;

/** Mark rows a day can stack before the rest of that day is counted ("+2"). */
const WEEK_STRIP_MARK_LINES = 2;
/** The "×3" beside a mark: room for two digits in the detail face. */
const WEEK_STRIP_COUNT_WIDTH = 18;
/** The `inline` ConnectedServiceMark's box, which the strip stacks its marks by. */
const MARK_SIZE = 16;

/** Over this many plans with a moment ahead, Home's Full calendar gives each service one lane. */
const SERVICE_LANES_ABOVE_PLANS = 3;

/** The service a moment belongs to: what the week strip's marks gather by. */
const resetServiceKey = (name: UsagePlanAccountName | null) =>
  name?.service ? `${name.service.pluginId}/${name.service.localId}` : name?.legacyServiceId ?? name?.serviceLabel ?? '';

type WeekStripMark = { readonly key: string; readonly day: number; readonly events: UsagePlanEvent[]; readonly name: UsagePlanAccountName | null };

/**
 * Resets at Wide (lab home-widgets-1212 r2 `weekPic`, the final Home's Wide card): the coming seven days as one strip.
 * Each day holds its moments as one mark per service, with "×3" when that service starts over more than once that day;
 * a daybreak on the horizon marks each moment, the next reset lit. What falls after the week is one line: how many,
 * and the first of them.
 */
function ResetWeekStrip(
  props: Readonly<{
    accounts: readonly UsagePlanAccount[];
    events: readonly UsagePlanEvent[];
    nameOf: (account: UsagePlanAccount) => UsagePlanAccountName;
    nowMs: number;
    daybreaks: readonly number[];
    nextKey: string | null;
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  const text = usePlanText();
  const lit = theme.colors.state.warning.foreground;
  const [width, setWidth] = React.useState(0);
  const byKey = new Map(props.accounts.map(account => [account.key, account]));
  const nameOfEvent = (event: UsagePlanEvent) => {
    const account = byKey.get(event.accountKey);
    return account ? props.nameOf(account) : null;
  };
  const { daybreaks } = props;
  const days = daybreaks.slice(0, -1);
  const dayStart = daybreaks[0]!;
  const weekEnd = daybreaks[daybreaks.length - 1]!;
  const inWeek = props.events.filter(event => event.atMs < weekEnd);
  const later = props.events.filter(event => event.atMs >= weekEnd);
  // One mark per service a day, in the order its first moment comes.
  const marks: WeekStripMark[] = [];
  for (const event of inWeek) {
    const name = nameOfEvent(event);
    const day = Math.max(0, daybreaks.findIndex(midnight => midnight > event.atMs) - 1);
    const key = `${day}:${resetServiceKey(name)}`;
    const mark = marks.find(candidate => candidate.key === key);
    if (mark) mark.events.push(event);
    else marks.push({ key, day, events: [event], name });
  }
  const markSize = MARK_SIZE;
  const lineHeight = markSize + theme.space.s8;
  const plotHeight = WEEK_STRIP_MARK_LINES * lineHeight + theme.space.s12;
  const inset = theme.space.s6;
  const x = (atMs: number) => inset + ((atMs - dayStart) / (weekEnd - dayStart)) * Math.max(0, width - inset * 2);
  const nowX = x(props.nowMs);
  const placed: { mark: WeekStripMark; left: number; line: number }[] = [];
  const hiddenByDay = new Map<number, number>();
  if (width > 0) {
    for (let day = 0; day < days.length; day += 1) {
      const mine = marks.filter(mark => mark.day === day);
      if (mine.length === 0) continue;
      const end = x(daybreaks[day + 1]!) - 2;
      const widthOf = (mark: WeekStripMark) => markSize + (mark.events.length > 1 ? WEEK_STRIP_COUNT_WIDTH : 4);
      // Today's marks stand after now, but late in a narrow day they keep to their own day rather than run into tomorrow's.
      const start = day === 0
        ? Math.max(inset, Math.min(Math.max(x(mine[0]!.events[0]!.atMs) - markSize / 2, nowX + 4), end - Math.max(...mine.map(widthOf))))
        : x(days[day]!) + 4;
      let left = start;
      let line = 0;
      for (const mark of mine) {
        const markWidth = widthOf(mark);
        if (left + markWidth > end && left > start) { line += 1; left = start; }
        if (line >= WEEK_STRIP_MARK_LINES) { hiddenByDay.set(day, (hiddenByDay.get(day) ?? 0) + mark.events.length); continue; }
        placed.push({ mark, left, line });
        left += markWidth;
      }
    }
  }
  const tickColor = theme.colors.border.default;
  const quiet = theme.colors.text.tertiary;
  const dayLabel = (day: number) => day === 0 ? t('usage.today')
    : formatWithCachedDateTimeFormatter(days[day]!, undefined, { weekday: 'short' });
  const firstLater = later[0];
  const laterName = firstLater ? nameOfEvent(firstLater) : null;
  return (
    <View testID={props.testID} style={styles.week} accessibilityRole="list"
      accessibilityLabel={`${t('usage.widgets.usage_resets')}: ${t('usage.board.charts.showValues')}`}>
      {firstLater ? (
        <Text testID={`${props.testID}.later`} numberOfLines={1} style={[styles.listEvent, text.detail, styles.weekLater]}>
          {t('usage.board.plans.resetsLater', { count: later.length, name: laterName?.title ?? '',
            when: formatWithCachedDateTimeFormatter(firstLater.atMs, undefined, { day: 'numeric', month: 'short' }) })}
        </Text>
      ) : null}
      <View testID={`${props.testID}.plot`} style={{ height: plotHeight }} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
        {width > 0 ? <>
          {/* Now, across the strip, as the lanes draw it. */}
          <View pointerEvents="none" style={[styles.weekNow, { left: nowX, borderColor: quiet }]} />
          {/* The horizon, each midnight a tick on it. */}
          <View pointerEvents="none" style={[styles.weekHorizon, { left: 0, right: 0, backgroundColor: tickColor }]} />
          {days.slice(1).map(midnight => (
            <View key={midnight} pointerEvents="none"
              style={[styles.weekTick, { left: x(midnight), backgroundColor: tickColor }]} />
          ))}
          {inWeek.map(event => {
            const lead = event.key === props.nextKey;
            const radius = lead ? 6 : 3.5;
            return <View key={event.key} pointerEvents="none" style={[styles.weekDawn, {
              left: x(event.atMs) - radius, width: radius * 2, height: radius,
              borderTopLeftRadius: radius, borderTopRightRadius: radius,
              backgroundColor: lead ? lit : quiet, opacity: lead ? 1 : 0.5,
            }]} />;
          })}
          {placed.map(({ mark, left, line }) => {
            const names = [...new Set(mark.events.map(event => nameOfEvent(event)?.title).filter(Boolean))].join(', ');
            const when = mark.events.map(event => {
              const remaining = event.kind === 'reset' ? event.window?.remainingFraction : null;
              return [formatMoment(event.atMs, props.nowMs), eventText(event),
                remaining == null ? null : t('usage.board.plans.listLeftNow', { percent: formatPlanPercent(remaining) })].filter(Boolean).join(' · ');
            }).join('; ');
            const markTestID = `${props.testID}.mark.${mark.key}`;
            return (
              // The plot places the reading's hover target, never the mark inside it: the target is a box of its own.
              <View key={mark.key} style={[styles.weekMark, { left, bottom: theme.space.s8 + line * lineHeight, height: markSize }]}>
                <ChartDatum datum={{ keyboard: false, label: names, value: when }}>
                  <View testID={markTestID} accessible accessibilityLabel={`${names}, ${when}`} style={styles.weekMarkRow}>
                    <ConnectedServiceMark service={mark.name?.service} legacyServiceId={mark.name?.legacyServiceId ?? null} size="inline" />
                    {mark.events.length > 1 ? (
                      <Text testID={`${markTestID}.count`} style={[styles.listEvent, text.detail]}>{`×${mark.events.length}`}</Text>
                    ) : null}
                  </View>
                </ChartDatum>
              </View>
            );
          })}
          {[...hiddenByDay].map(([day, count]) => (
            <Text key={`hidden:${day}`} style={[styles.listEvent, text.detail, styles.weekHidden,
              { left: x(days[day]!) + 4 }]}>{`+${count}`}</Text>
          ))}
        </> : null}
      </View>
      <View style={[styles.weekDays, { height: text.detail.lineHeight }]} pointerEvents="none">
        {days.map((midnight, day) => (
          <Text key={midnight} numberOfLines={1} style={[styles.listEvent, text.detail, styles.weekDay,
            { width: x(daybreaks[day + 1]!) - x(midnight), left: x(midnight) }, day === 0 ? styles.weekToday : null]}>
            {dayLabel(day)}
          </Text>
        ))}
      </View>
    </View>
  );
}

/** The planner as a list (lab `p2reset` R4): when, whose, which window, and what it has left now. */
/**
 * A Home card's lead (Home widgets r5): how long until the next window starts over as the figure, whose plan as its
 * unit, and when, which window and what is left now as its sentence. The timeline under the hairline draws the rest.
 */
function ResetSummary(
  props: Readonly<{
    accounts: readonly UsagePlanAccount[];
    event: UsagePlanEvent;
    nameOf: (account: UsagePlanAccount) => UsagePlanAccountName;
    nowMs: number;
    /** Beside the week strip the summary has no line under it (as Daily use's figure beside its skyline). */
    hairline?: boolean;
    testID: string;
  }>,
) {
  const { event, nowMs } = props;
  const account = props.accounts.find((candidate) => candidate.key === event.accountKey);
  const name = account ? props.nameOf(account).title : null;
  const when = formatMoment(event.atMs, nowMs);
  const left = event.window?.remainingFraction != null
    ? t('usage.board.plans.listLeftNow', { percent: formatPlanPercent(event.window.remainingFraction) })
    : null;
  return (
    <WidgetSummary
      testID={props.testID}
      figure={formatPlanCountdown(event.atMs, nowMs) ?? when}
      {...(name ? { unit: t('usage.board.plans.resetsSummaryUnit', { name }) } : {})}
      sentence={[when, eventText(event), left].filter(Boolean).join(' · ')}
      {...(props.hairline === false ? { hairline: false } : {})}
    />
  );
}

function ResetList(
  props: Readonly<{
    accounts: readonly UsagePlanAccount[];
    events: readonly UsagePlanEvent[];
    /** The event a summary above already draws: its row is read, never drawn twice. */
    shownAbove?: string | null;
    nameOf: (account: UsagePlanAccount) => UsagePlanAccountName;
    nowMs: number;
    testID: string;
  }>,
) {
  const text = usePlanText();
  const byKey = new Map(props.accounts.map((account) => [account.key, account]));
  const firstDrawn = props.events[0] !== undefined && props.events[0].key === props.shownAbove ? 1 : 0;
  return (
    <View testID={props.testID} accessibilityRole="list"
      accessibilityLabel={`${t('usage.widgets.usage_resets')}: ${t('usage.board.charts.showValues')}`}>
      {props.events.map((event, index) => {
        const account = byKey.get(event.accountKey);
        const name = account ? props.nameOf(account) : null;
        const when = formatMoment(event.atMs, props.nowMs);
        // A passed renewal or credit is just its date; only a window resets.
        const countdown = event.kind === 'reset' || event.atMs > props.nowMs ? formatPlanCountdown(event.atMs, props.nowMs) : null;
        const left = event.kind === 'reset' && event.window?.remainingFraction != null
          ? t('usage.board.plans.listLeftNow', { percent: formatPlanPercent(event.window.remainingFraction) })
          : null;
        const what = [eventText(event), left].filter(Boolean).join(' · ');
        const datum = resetEventDatum(event, name?.title ?? '');
        const visual = (
          <View
            key={event.key}
            testID={`${props.testID}.${index}`}
            style={event.key === props.shownAbove ? visuallyHiddenStyle : [styles.listRow, index > firstDrawn ? styles.listDivider : null]}
            accessible
            accessibilityLabel={[when, countdown, name?.title, what, datum?.value].filter(Boolean).join(', ')}
          >
            <View style={styles.listMarker}>
              <ResetMarker kind={event.kind} />
            </View>
            <View style={styles.listText}>
              {name ? <UsagePlanIdentity name={name} compact column /> : null}
              <Text style={[styles.listEvent, text.detail, event.kind === 'ends' ? styles.warning : null]} numberOfLines={2}>
                {what}
              </Text>
            </View>
            <View style={styles.listWhen}>
              <Text style={[styles.waitingName, text.title]} numberOfLines={1}>
                {when}
              </Text>
              {countdown ? (
                <Text style={[styles.listEvent, text.detail]} numberOfLines={1}>
                  {countdown}
                </Text>
              ) : null}
            </View>
          </View>
        );
        return datum ? <ChartDatum key={event.key} testID={`${props.testID}.${index}.detail`} datum={datum}>{visual}</ChartDatum> : visual;
      })}
    </View>
  );
}

/** A queued message bound to a reset. Cancel withdraws it through the pending owner's own Action. */
function WaitingRow(
  props: Readonly<{
    sessionId: string;
    localId: string;
    serverId: string;
    ready: boolean;
    window: string | null;
    onSettled: () => void;
    testID: string;
  }>,
) {
  const session = useSessionDisplayNameSource(props.sessionId, props.serverId);
  const isSessionVisible = useSessionRecordingVisibility();
  const text = usePlanText();
  const action = useUsagePlanAction();
  const state = action.state;
  const { sessionId, localId, serverId, onSettled } = props;
  const run = action.run;
  const cancel = React.useCallback(
    () => run('session.pending.resetStart.cancel', { sessionId, localId, serverId }, (result) => {
      const { outcome } = PendingResetStartCancelResultV1Schema.parse(result);
      // The refresh can remove this row, so report unresolved cancellation through the modal host.
      switch (outcome) {
        case 'removed':
          break;
        case 'already_delivered':
          Modal.alert(t('usage.board.plans.waitingCancelFailed'), t('session.askRecord.sent'));
          break;
        case 'delivery_unknown':
          Modal.alert(t('usage.board.plans.waitingCancelFailed'), t('session.askRecord.unsureHint'));
          break;
      }
      onSettled();
    }),
    [run, sessionId, localId, serverId, onSettled],
  );
  const status =
    state === 'approval'
      ? t('usage.board.plans.waitingApproval')
      : state === 'failed'
        ? action.failureMessage ?? (action.failure?.errorCode === 'reset_start_unavailable'
          ? usageResetStartFailureMessage(action.failure) : t('usage.board.plans.waitingCancelFailed'))
        : props.ready
          ? t('usage.board.plans.waitingReady')
          : t('usage.board.plans.waitingHeld');
  return (
    <View testID={props.testID} style={styles.waitingRow}>
      <View style={styles.listText}>
        <Text style={[styles.waitingName, text.title]} numberOfLines={1}>
          {session && isSessionVisible(props)
            ? getSessionName(session, props.serverId)
            : t('usage.board.plans.waitingSession')}
        </Text>
        <Text style={[styles.listEvent, text.detail]} numberOfLines={1}>
          {[props.window, status].filter(Boolean).join(' · ')}
        </Text>
      </View>
      <RoundButton
        size="small"
        display="secondary"
        title={t('usage.board.plans.waitingCancel')}
        testID={`${props.testID}.cancel`}
        loading={state === 'pending'}
        disabled={state === 'pending' || state === 'approval'}
        onPress={() => {
          void cancel();
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.space.s16 },
  stripRow: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s24 },
  stripLead: { flex: 1, minWidth: 0 },
  stripPlot: { flex: 2, minWidth: 0 },
  week: { gap: theme.space.s4 },
  weekLater: { textAlign: 'right' },
  weekNow: { position: 'absolute', top: 0, bottom: 0, width: 0, borderLeftWidth: 1, borderStyle: 'dotted', opacity: 0.5 },
  weekHorizon: { position: 'absolute', bottom: 0, height: StyleSheet.hairlineWidth },
  weekTick: { position: 'absolute', bottom: -3, width: StyleSheet.hairlineWidth, height: 6 },
  weekDawn: { position: 'absolute', bottom: 0 },
  weekMark: { position: 'absolute', justifyContent: 'center' },
  weekMarkRow: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  weekHidden: { position: 'absolute', top: 0 },
  weekDays: { position: 'relative' },
  weekDay: { position: 'absolute', top: 0, textAlign: 'center' },
  weekToday: { color: theme.colors.text.secondary },
  timeline: { gap: theme.space.s8 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s16, rowGap: theme.space.s4 },
  legendKey: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  ring: { backgroundColor: theme.colors.surface.base, borderWidth: 1.5 },
  diamond: {
    width: 8,
    height: 8,
    borderWidth: 1.5,
    transform: [{ rotate: '45deg' }],
  },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, paddingVertical: theme.space.s8 },
  listDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
  listMarker: { width: 14, alignItems: 'center' },
  listText: { flex: 1, minWidth: 0, gap: 1 },
  listWhen: { alignItems: 'flex-end', gap: 1 },
  listEvent: {
    ...Typography.default(),
    color: theme.colors.text.tertiary,
    fontVariant: ['tabular-nums'],
  },
  warning: { color: theme.colors.state.warning.textForeground },
  credits: { gap: theme.space.s4 },
  waiting: { gap: theme.space.s8 },
  waitingRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
  waitingName: {
    ...Typography.default('medium'),
    color: theme.colors.text.primary,
    fontVariant: ['tabular-nums'],
  },
}));
