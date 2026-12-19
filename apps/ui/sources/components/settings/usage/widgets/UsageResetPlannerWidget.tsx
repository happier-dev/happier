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
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Modal } from '@/modal';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { useSessionDisplayNameSource } from '@/sync/domains/state/storage';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { getPreferredLanguage, t } from '@/text';
import { usageSignatureAccent } from '../usageAccent';
import {
  leadingUsageRows,
  UsageBodyInsufficient,
  UsageShowAllRows,
  useUsagePluginTheme,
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
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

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
  const percent = remaining == null ? null : formatHappierDataExactShare(remaining, getPreferredLanguage());
  if (event.atMs % 60_000 === 0 && (percent === null || formatPlanPercent(remaining!) === percent)) return null;
  return { keyboard: false, label: [title, eventText(event)].filter(Boolean).join(' · '), value: [formatWithCachedDateTimeFormatter(event.atMs, getPreferredLanguage(), RESET_EXACT_TIME_OPTIONS),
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
  // A tile keeps to the shared timeline, whose own rows are the exact list at that size.
  const tile = presentation?.size === 'small';
  // With room for a lane per plan the planner is the timeline across the coming days (lab `p2reset`, p2sheet-D); a
  // narrow column (a phone, lab p2sheet-P) lists the next resets first with the rest one press away.
  const width = presentation?.geometry?.width ?? null;
  const lanes = !tile && width !== null && width >= HAPPIER_DATA_METRICS.laneSideLabelMinWidthPx;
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
  useWidgetFrameBodyCaption(t('usage.board.plans.resetsCaption'));
  if (projection.accounts.length === 0) {
    return (
      <View style={styles.body}>
        <UsagePlansNothingRead
          testID={`${props.testID}.none`}
          slice={props.slice}
          noPlansConnected={projection.noPlansConnected}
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
    <WalletRows accounts={withCredits} nameOf={nameOf} nowMs={nowMs} onApplied={settle}
      retainWallet={retainWallet} testID={props.testID} />
  ) : null;
  return (
    <View style={styles.body} testID={`${props.testID}.resets`}>
      {projection.hasSettledEmptySchedule ? (
        <UsageBodyInsufficient
          testID={`${props.testID}.noResets`}
          replacesContent={false}
          title={t('usage.board.plans.resetsNone')}
          reason={t('usage.board.plans.resetsNoneReason')}
        />
      ) : projection.events.length > 0 ? (
        <>
          {tile || lanes ? <ResetTimeline
            accounts={projection.accounts}
            events={projection.events}
            nameOf={nameOf}
            nowMs={nowMs}
            lanes={lanes}
            testID={`${props.testID}.timeline`}
          /> : (() => {
            const lead = leadingUsageRows(projection.events, expanded);
            return <>
              <ResetList
                accounts={projection.accounts}
                events={lead.rows}
                nameOf={nameOf}
                nowMs={nowMs}
                testID={`${props.testID}.list`}
              />
              <UsageShowAllRows label={t('usage.widgets.usage_resets')} testID={`${props.testID}.showAll`} total={projection.events.length}
                hidden={lead.hidden} expanded={expanded} onToggle={() => setExpanded((value) => !value)} />
            </>;
          })()}
        </>
      ) : null}
      {selectedEvents.length > 0 ? <UsageCalendarExportButton input={{ query: props.query, selectedEvents }}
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

function WalletRows({ accounts, nameOf, nowMs, onApplied, retainWallet, testID }: Readonly<{
  accounts: readonly UsagePlanAccount[];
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
          snapshotFetchedAtMs={account.observedAtMs}
          now={nowMs}
          onApplied={onApplied}
          recoveryCreditsObservedAtMs={account.stale || !account.recoveryCredits ? null : account.observedAtMs}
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

function ResetMarker(props: Readonly<{ kind: UsagePlanEvent['kind'] }>) {
  const { theme } = useUnistyles();
  const accent = usageSignatureAccent(theme);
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
    testID: string;
  }>,
) {
  const theme = useUsagePluginTheme();
  const text = usePlanText();
  const presentation = useWidgetPresentation();
  const last = Math.max(props.nowMs, ...props.events.map(event => event.atMs));
  // A lane's last marker sits whole inside the plot rather than half past its edge.
  const end = props.lanes ? last + (last - props.nowMs) * 0.03 : last;
  // The lanes read as days (lab p2sheet-D): the plot opens at today's midnight with now drawn across it, and each
  // coming midnight is a tick named by its day; the timeline drops ticks that would crowd.
  const day = new Date(props.nowMs);
  const start = props.lanes ? day.setHours(0, 0, 0, 0) : props.nowMs;
  const ticks: number[] = [];
  if (props.lanes) {
    for (;;) {
      day.setDate(day.getDate() + 1);
      const midnight = day.setHours(0, 0, 0, 0);
      if (!(midnight < last)) break;
      ticks.push(midnight);
    }
  }
  const dayLabel = (value: number) => value === start ? t('usage.today')
    : value === end ? null : formatWithCachedDateTimeFormatter(new Date(value), getPreferredLanguage(), { weekday: 'short', day: 'numeric' });
  const byKey = new Map(props.accounts.map(account => [account.key, account]));
  const eventsByKey = new Map(props.events.map(event => [event.key, event]));
  const kinds = [...new Set(props.events.map(event => event.kind))];
  return <View style={styles.timeline}><IntervalTimeline theme={theme} label={t('usage.board.plans.resetsCaption')} testID={props.testID}
    domain={{ start, end }}
    size={presentation?.size === 'small' ? 'tile' : 'full'}
    {...(props.lanes ? { layout: 'lanes' as const, ticks, laneLabel: t('usage.widgets.usage_capacity'), formatTick: dayLabel,
      now: { at: props.nowMs, label: t('usage.board.plans.burnNow') } } : { geometry: presentation?.geometry })}
    startLabel={t('common.start')}
    valuesLabel={`${t('usage.widgets.usage_resets')}: ${t('usage.board.charts.showValues')}`}
    valuesCollapseLabel={t('usage.board.charts.hideValues')}
    formatValue={value => formatMoment(value, props.nowMs)}
    intervals={props.events.map(event => {
      const account = byKey.get(event.accountKey);
      const name = account ? props.nameOf(account) : null;
      const numbered = name ? planAccountNumberedLines(name) : null;
      const datum = resetEventDatum(event, name?.title ?? '');
      return { id: event.key, kind: 'point' as const,
        label: [name?.primaryLabel ?? name?.title, name?.qualifier, eventText(event)].filter(Boolean).join(' · '),
        // A lane is the plan: its identity, never its title alone, so two "Leeroy" accounts keep their own lanes.
        lane: name ? name.identity ? `${name.primaryLabel ?? name.title} · ${name.identity}` : name.title : '',
        // Drawn as the pool cell draws an account: the name, its address beneath with the local part whole (11-22 #34).
        // Same names told apart only by a number keep it on its own line, so truncation never cuts it (r226 #64).
        ...(name?.identity ? { laneTitle: name.primaryLabel ?? name.title, laneDetail: name.identity }
          : numbered ? { laneTitle: numbered.title, laneDetail: numbered.detail } : {}),
        datum: datum ?? { keyboard: false, label: name?.title ?? '', value: formatMoment(event.atMs, props.nowMs) },
        annotation: datum?.value,
        // Each mark says which window it is ("Weekly", "5-hour") or what happens (lab p2sheet-D).
        ...(props.lanes ? { markLabel: event.kind === 'reset' && event.label ? event.label : eventText(event) } : {}),
        start: event.atMs, end: event.atMs };
    })}
    renderMarker={interval => <ResetMarker kind={eventsByKey.get(interval.id)!.kind} />} />
    {/* A key earns its line only when marks of two kinds share the lanes; a window mark names itself ("Weekly"). */}
    {props.lanes && kinds.length > 1 ? <View style={styles.legend} testID={`${props.testID}.legend`}>
      {kinds.map(kind => <View key={kind} style={styles.legendKey}>
        <ResetMarker kind={kind} />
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

/** The planner as a list (lab `p2reset` R4): when, whose, which window, and what it has left now. */
function ResetList(
  props: Readonly<{
    accounts: readonly UsagePlanAccount[];
    events: readonly UsagePlanEvent[];
    nameOf: (account: UsagePlanAccount) => UsagePlanAccountName;
    nowMs: number;
    testID: string;
  }>,
) {
  const text = usePlanText();
  const byKey = new Map(props.accounts.map((account) => [account.key, account]));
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
            style={[styles.listRow, index > 0 ? styles.listDivider : null]}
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
