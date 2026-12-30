import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { fitWidgetBodyRows, useWidgetPresentation } from '@happier-dev/plugin-ui';
import { ChartDatum, formatHappierDataExactShare, HAPPIER_DATA_METRICS, HappierDataMetric, HappierDataRows, HappierDataValuesToggle, HappierSkeletonBlock, resolveHappierWidgetSummaryHeightPx } from '@happier-dev/plugin-ui/presentation';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useWidgetFrameBodyCaption, useWidgetFrameBodyMeta } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { WidgetFrameBodyRowsContext } from '@/components/widgets/frame/widgetFrameBody';
import { WidgetSummary } from '@/components/widgets/frame/WidgetSummary';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { useConnectedAccountUsageOff } from '@/components/settings/connectedServices/consent/connectedAccountUsageReads';
import { useConnectedServicesAgents } from '@/components/settings/connectedServices/model/useConnectedServicesAgents';
import { useUsageOpenView } from '../usageDrill';
import { useUsageWidgetPageHasCoverageDetail } from './usageWidgetBatch';
import { MeterBar, type MeterTone } from '@/components/ui/lists/MeterBar';
import { Text } from '@/components/ui/text/Text';
import { useResolvedUiTextScale } from '@/components/ui/text/resolvedUiTextScale';
import { visuallyHiddenStyle } from '@/components/ui/accessibility/visuallyHiddenStyle';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { Typography } from '@/constants/Typography';
import { wasConnectedServiceQuotaObserved } from '@happier-dev/protocol/connect/quotaObservationTime';
import { getPreferredLanguage, t } from '@/text';
import {
  UsageResetCelebration,
  type UsageResetCelebrationWindow,
} from './UsageResetCelebration';
import {
  useUsagePageLayoutId,
  useUsagePluginTheme,
  UsageShowAllRows,
  type UsageBodyProps,
  isUsageCoverageFailure,
} from './usageBodyKit';
import { capacityMeterTone as capacityTone, type UsagePlanAccount, type UsagePlanPool, type UsagePlanWindow } from './plans/usagePlansModel';
import {
  accountKeyOf,
  useUsagePlans,
  useUsagePooledHeadline,
  useUsagePoolSelections,
  type UsagePlanAccountName,
  type UsagePoolSelectionState,
} from './plans/useUsagePlans';
import {
  formatPlanCountdown,
  formatPlanResetPhrase,
  formatPlanPercent,
  planExclusionText,
  UsagePlanRank,
  UsagePlansNothingRead,
  UsagePlanIdentity,
  UsagePlanAccountStates,
  isUsagePlanAccountDrawn,
  isUsagePlanAccountSettledUnread,
  readPendingPlanAccountCount,
  readPlanAccountsStatement,
  planAccountStatesMode,
  usePlanText,
  UsagePlanDisclosure,
} from './plans/UsagePlanParts';
import {
  readUsagePoolAccount, readUsagePoolExhaustion, readUsagePoolMembers, UsagePoolHead, UsagePoolQueue, UsagePoolSteps,
  type UsagePoolExhaustion,
} from './plans/UsagePoolOrder';
import { formatLimitReset } from '@/utils/datetime/formatLimitReset';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { formatConnectedServiceQuotaAllowance } from '@/sync/domains/connectedServices/accountUsage/formatProviderUsageAmount';
import { resolveBundledAgentIdFromPluginId } from '@/agents/catalog/resolveBundledAgentIdFromContributionIdentity';
import { useUsageAgentColor } from '../usageAccent';
import { usageChartValuesLabels } from './usageChartHost';
import { UsagePlanFocusedAllowance } from './plans/UsagePlanFocusedAllowance';

/**
 * A cell of the per-account grid at this width holds an ordinary address beside its mark ("aligned-a@example.test").
 * Runs narrower than their cells at this width take the next line, and a run too long for one line wraps its cells in
 * equal columns.
 */
const CELL_READABLE_MIN_WIDTH_PX = 188;
/** Beside other widgets a segment of the one pooled bar keeps this much room for its label beneath it. */
const POOLED_SEGMENT_MIN_WIDTH_PX = 64;
/**
 * Under the pooled bar each account's label takes its segment's column. Below this much width per account (a
 * phone with four accounts, seven accounts beside Daily) a column cannot hold a name, its figure and a note, so
 * Limits says the tightest account's figure and meter and the rest in one line, as it does for the next account.
 */
const POOLED_COLUMN_LABEL_MIN_WIDTH_PX = 120;
/**
 * Beside other widgets (Overview, Settings › Overview, a Home tile or band) Capacity is one pooled bar with each
 * account's figure under its segment (lab `d2top-A`, `wgusage-CD`, `surf-HOME`); only a view of its own (large: the
 * Plans view) keeps each account's cell in the per-account grid and the switching order. A full band on Home ran
 * ~600 px as the whole Plans body (acceptance 11-18 #20).
 */
const POOLED_SIZES: ReadonlySet<string> = new Set(['small', 'medium', 'tall', 'wide', 'full']);



type Cell = Readonly<{
  account: UsagePlanAccount;
  /** The window this cell meters: the pooled headline's window for its members, else the account's own headline. */
  window?: UsagePlanWindow;
  quotaExhausted: boolean;
  quotaBlocked: boolean;
  rank: number | null;
  selected: boolean;
  excluded: string | null;
}>;
type Run = Readonly<{ pool: UsagePlanPool | null; cells: readonly Cell[]; /** Accounts outside every pool, joined under one label. */ outside?: boolean }>;

/** A run of two or more members, or the accounts outside every pool, is a group worth an outline. */
const isGroupRun = (run: Run) => (run.pool !== null && run.cells.length > 1) || run.outside === true;

/**
 * A member meter's colour means one thing: whose account it is (lab p2pool A1: "colour is the agent … low cells keep
 * their identity colour; status lives in the words"). Two accounts of one Agent never differ in hue because one is
 * low (C93-2): the figure's words carry amber. An account whose service no bundled Agent contributes keeps the ink fill.
 */
function useCapacityFill(): (account: UsagePlanAccount) => string | undefined {
  const agentColor = useUsageAgentColor();
  return React.useCallback((account) => {
    const agentId = resolveBundledAgentIdFromPluginId(account.service.pluginId);
    return agentId === null ? undefined : agentColor(agentId);
  }, [agentColor]);
}

/**
 * An account that answered and reported no allowance at all: no comparable window and no amount. It has nothing to
 * meter, so no track is drawn for it anywhere (an empty track reads as 0% left).
 */
function reportedNoAllowance(cell: Cell): boolean {
  const current = cell.account.read?.current;
  return ((cell.window ?? cell.account.headline)?.remainingFraction ?? null) === null
    // An old reading of "nothing" is still nothing to meter: how old it is belongs to the read-state line (reload 308).
    && cell.excluded === null
    && !cell.account.windows.some((entry) => formatConnectedServiceQuotaAllowance(entry.reportedAmount) != null)
    && current != null && wasConnectedServiceQuotaObserved(current);
}

/**
 * Every account shown reported no allowance: that one fact is said once, on the line above them, and each cell is its
 * name and its place (C93-10: the same sentence under every member, cut to "no allowance report…" on a phone).
 */
const everyCellUnreported = (cells: readonly Cell[]) => cells.length > 1 && cells.every(reportedNoAllowance);

/**
 * Whether a run is drawn in its own outline. A pool of one reads as its account does, until another run on the widget
 * is outlined: then it is outlined and named like the others, never a loose cell between two outlines (r226 #63).
 */
function isFramedRun(run: Run, runs: readonly Run[]): boolean {
  return isGroupRun(run) || run.pool !== null && runs.some(isGroupRun);
}

/** Beside an outlined pool the accounts outside it read as one labelled group, not loose unlabelled cells. */
function joinRunsOutsidePools(runs: readonly Run[]): Run[] {
  const outside = runs.filter(run => run.pool === null);
  if (outside.length < 2 || outside.length === runs.length) return [...runs];
  const joined: Run = { pool: null, outside: true, cells: outside.flatMap(run => run.cells) };
  return [...runs.filter(run => run.pool !== null), joined];
}

/**
 * The bar keeps the Account's own order. A pool's members sit together where its first member is, in
 * the selector's own preference order when that read answered; nothing is ranked across pools.
 */
function indexPoolsByAccountKey(pools: readonly UsagePlanPool[]): Map<string, UsagePlanPool[]> {
  const byAccountKey = new Map<string, UsagePlanPool[]>();
  for (let p = 0; p < pools.length; p += 1) {
    const pool = pools[p]!;
    const keys = pool.accountKeys;
    for (let k = 0; k < keys.length; k += 1) {
      const accountKey = keys[k]!;
      let list = byAccountKey.get(accountKey);
      if (list === undefined) {
        list = [];
        byAccountKey.set(accountKey, list);
      }
      if (list[list.length - 1] !== pool) list.push(pool);
    }
  }
  return byAccountKey;
}

export function buildUsageCapacityRuns(
  accounts: readonly UsagePlanAccount[],
  pools: readonly UsagePlanPool[],
  selections: ReadonlyMap<string, UsagePoolSelectionState> | null,
  poolExhaustion: ReadonlyMap<string, UsagePoolExhaustion>,
  nowMs: number,
  poolsByAccountKeyInput?: ReadonlyMap<string, readonly UsagePlanPool[]>,
): Run[] {
  const byKey = new Map(accounts.map((account) => [account.key, account]));
  const poolsByAccountKey = poolsByAccountKeyInput ?? indexPoolsByAccountKey(pools);
  const emitted = new Set<string>();
  const runs: Run[] = [];
  for (const account of accounts) {
    const memberships = poolsByAccountKey.get(account.key);
    if (!memberships || memberships.length === 0) {
      runs.push({
        pool: null,
        cells: [{ account, quotaExhausted: account.quotaExhausted, quotaBlocked: account.quotaExhausted,
          rank: null, selected: false, excluded: null }],
      });
      continue;
    }
    for (const pool of memberships) {
      if (emitted.has(pool.key)) continue;
      const selection = selections?.get(pool.key);
      const poolBlocked = poolExhaustion.has(pool.key);
      // A member that is not drawn (never read) is said once in the collapsed line, not as a segment.
      const members = pool.accountKeys.flatMap((key) => byKey.get(key) ?? []);
      if (members.length === 0) continue;
      const plainCell = (member: UsagePlanAccount): Cell => ({
        account: member,
        quotaExhausted: member.quotaExhausted,
        quotaBlocked: member.quotaExhausted && poolBlocked,
        rank: null,
        selected: false,
        excluded: null,
      });
      let cells = members.map(plainCell);
      if (
        selection &&
        typeof selection === 'object' &&
        !('status' in selection)
      ) {
        const ordered = readUsagePoolMembers(pool, members, selection.selection, selection.activeAccountRef);
        cells = ordered.flatMap(member => {
          if (!member.account) return [];
          const quotaExhausted = member.quotaExhausted ?? member.account.quotaExhausted;
          return [{ account: member.account, quotaExhausted, quotaBlocked: quotaExhausted && poolBlocked,
            rank: member.rank, selected: member.selected, excluded: member.exclusion
              ? planExclusionText(member.exclusion.reason, member.exclusion.retryAtMs ?? null, nowMs) : null }];
        });
        const traced = new Set(ordered.map(member => member.accountId));
        cells.push(...members.filter(member => !traced.has(member.accountId)).map(plainCell));
      }
      emitted.add(pool.key);
      runs.push({ pool, cells });
    }
  }
  return runs;
}

function readPoolRouting(
  pool: UsagePlanPool,
  state: UsagePoolSelectionState | undefined,
  exhaustion: UsagePoolExhaustion | undefined,
  accounts: readonly UsagePlanAccount[],
) {
  const selected = state && typeof state === 'object' && !('status' in state) ? state.selection.selected : null;
  const retry = exhaustion?.nextQuotaRetry;
  const retryAccount = retry ? readUsagePoolAccount(pool, accounts, retry.profileId) : null;
  return {
    next: selected ? readUsagePoolAccount(pool, accounts, selected.profileId) : null,
    firstBack: retry && retryAccount ? { account: retryAccount, retryAtMs: retry.retryAtMs } : null,
    reading: state === 'loading',
  };
}

/** A run's identity as a list key: an account can belong to several pools, so the account's own key alone repeats across runs. */
function runKey(run: Run): string {
  return run.pool ? `pool:${run.pool.key}` : `account:${run.cells[0]!.account.key}`;
}

export function UsageCapacityWidget(props: UsageBodyProps) {
  const layoutId = useUsagePageLayoutId();
  const isPlans = layoutId === 'plans';
  const bodyRows = React.useContext(WidgetFrameBodyRowsContext);
  // Limits is one list of equal rows wherever it has a frame: Home, Overview and Plans alike (plan 07 row 6). A card leads
  // with the frame's summary; the Usage page keeps its own hero above the rows.
  const equalRows = bodyRows !== null;
  const cardLead = equalRows && layoutId === null;
  const chartTheme = useUsagePluginTheme();
  const { theme } = useUnistyles();
  const [valuesOpen, setValuesOpen] = React.useState(false);
  const valuesLabels = usageChartValuesLabels();
  const presentation = useWidgetPresentation();
  const width = presentation?.geometry?.width ?? null;
  // A tile says the order as Now → Next → Then (lab `p2pool` U2); the full body lists it with reasons (U1).
  const tile = presentation?.size === 'small';
  const text = usePlanText();
  const textScale = useResolvedUiTextScale();
  const fillOf = useCapacityFill();
  const pooled = POOLED_SIZES.has(presentation?.size ?? '');
  // The pooled percentage owns its expiry. Its measured window has no countdown while capacity remains.
  const admittedHeadline = props.slice.pooledHeadline;
  const pooledClockOwnsWindow = pooled && admittedHeadline?.kind === 'available' && admittedHeadline.remainingFraction > 0;
  const plans = useUsagePlans(props.slice, props.model.refresh, !pooledClockOwnsWindow);
  const { projection, selectionPools, nameOf, nowMs } = plans;
  const qualifiedPooledHeadline = useUsagePooledHeadline(props.slice, projection.pooledHeadline);
  const selections = useUsagePoolSelections(props.slice, projection.accounts);
  const router = useRouter();
  // Beside other widgets the next move is Plans: the full view is one press from the figure (lab d2views-OV).
  const openPlans = useUsageOpenView('plans');
  const plansLink = React.useMemo(() => pooled && !tile
    ? <TextLinkButton label={t('usage.board.plans.plansAndResets')} tone="accent" size="meta" onPress={openPlans} testID={`${props.testID}.plansLink`} />
    : null, [pooled, tile, openPlans, props.testID]);
  useWidgetFrameBodyMeta(plansLink);
  // Only an account with a reading is a segment: never-read accounts collapse into one quiet line, and a first read
  // still in flight is said by the reading line.
  const drawn = React.useMemo(() => projection.accounts.filter(isUsagePlanAccountDrawn), [projection.accounts]);
  const unreadNames = projection.accounts.filter(isUsagePlanAccountSettledUnread).map(account => nameOf(account).title);
  const { runs, exhaustedByAccount, poolExhaustion, everyUnreported, unreportedPools } = React.useMemo(
    () => {
      const poolExhaustion = new Map<string, UsagePoolExhaustion>();
      for (const pool of selectionPools) {
        const state = selections?.get(pool.key);
        if (!state || typeof state === 'string' || 'status' in state) continue;
        const exhaustion = readUsagePoolExhaustion(pool, projection.accounts, state.selection, nowMs);
        if (exhaustion) poolExhaustion.set(pool.key, exhaustion);
      }
      // Plans keeps counted pool members visible even where no allowance was read.
      // Compact meters continue to draw the measured accounts only.
      const poolsByAccountKey = indexPoolsByAccountKey(projection.pools);
      const accounts = pooled ? drawn : projection.accounts.filter(account => isUsagePlanAccountDrawn(account)
        || (account.source === null && poolsByAccountKey.has(account.key)));
      const built = buildUsageCapacityRuns(accounts, projection.pools, selections, poolExhaustion, nowMs, poolsByAccountKey);
      const exhaustedByAccount = new Map<string, boolean>();
      for (const { cells } of built) {
        for (const cell of cells) {
          const key = cell.account.key;
          // An account may appear in more than one pool. Count it once, and only when every represented pool agrees.
          exhaustedByAccount.set(key, (exhaustedByAccount.get(key) ?? true) && cell.quotaExhausted);
        }
      }
      const runs = pooled ? built : joinRunsOutsidePools(built);
      const everyUnreported = everyCellUnreported(runs.flatMap(run => run.cells));
      const unreportedPools = new Set(everyUnreported ? [] : runs.flatMap(run =>
        run.pool && everyCellUnreported(run.cells) ? [run.pool.key] : []));
      return { runs, exhaustedByAccount, poolExhaustion, everyUnreported, unreportedPools };
    },
    [drawn, projection.accounts, projection.pools, selectionPools, selections, nowMs, pooled],
  );
  // Every window's latest reading, for the one witnessed-reset moment (lab `kitmotion` reset).
  const resetWindows = React.useMemo(
    (): readonly UsageResetCelebrationWindow[] =>
      projection.accounts.flatMap((account) => {
        const snapshot = account.read?.current;
        if (!snapshot) return [];
        const name = nameOf(account).title;
        return account.windows.map((window) => ({
          key: window.key,
          meterId: window.meterId,
          snapshot,
          resetAtMs: window.resetAtMs,
          remainingFraction: window.remainingFraction,
          name,
          window: window.label,
        }));
      }),
    [projection.accounts, nameOf],
  );
  const routing = React.useMemo(() => new Map(projection.pools.map(pool => [pool.key,
    readPoolRouting(pool, selections?.get(pool.key), poolExhaustion.get(pool.key), projection.accounts)])),
  [projection.pools, selections, poolExhaustion, projection.accounts]);
  const singlePool = projection.pools.length === 1 ? routing.get(projection.pools[0]!.key) : undefined;
  const nextPoolAccount = singlePool?.next ?? null;
  const solo = projection.accounts.length === 1 ? projection.accounts[0] : undefined;
  const next = nextPoolAccount ?? (selections !== null && solo
    && !selectionPools.some(pool => pool.accountKeys.includes(solo.key))
    && (solo.headline?.remainingFraction ?? 0) > 0 ? solo : null);
  const nextLine = (account: UsagePlanAccount, showPoolQualifier = false) => {
    const fraction = account.headline?.remainingFraction;
    // "Next: Studio" reads as a sentence; what the accounts line already says for every account is not said again.
    return [t('usage.board.plans.capacityNextAccount', { name: nameOf(account).title }), fraction != null
      ? t('usage.board.plans.cellLeft', { percent: formatPlanPercent(fraction) })
      : everyUnreported || showPoolQualifier ? null : t('usage.board.plans.cellUnknown')].filter(Boolean).join(' · ');
  };
  const retryLine = (retry: NonNullable<ReturnType<typeof readPoolRouting>['firstBack']>) =>
    [t('usage.board.plans.capacityNextKnownRetry', { account: nameOf(retry.account).title }),
      formatMoment(retry.retryAtMs, nowMs)].join(' · ');
  // Until the selector answers, which account leads is not known: the headline's room is held and no caption is said,
  // so the tightest standing in never turns into the next account after arrival (acceptance 11-13 #2).
  // A pool of one has one possible next account, so its order being read decides nothing (VISUAL-344 D13).
  const deciding = singlePool?.reading === true && next === null && (projection.pools[0]?.accountKeys.length ?? 0) > 1;
  const spentRetry = next === null && !deciding ? singlePool?.firstBack ?? null : null;
  // Beside other widgets the headline account is one figure and one meter and the rest one line: the next account
  // always, the tightest standing in when the pooled bar has no room for a label per segment. Listing them instead
  // grew the column ~240 px past the Daily chart beside it (R6 N12); their figures are Plans' to compare.
  // A pool whose members' allowances share a window leads with what the pool has left together (owner 12-05, lab
  // `d2top-A` "47% left across 7 accounts"): the figure, then one segment per counted member. The selector's pick does
  // not change the pooled figure, so it leads before the selector answers too. Only "first back at" (every route used
  // up) says more than it.
  const pooledHeadline = qualifiedPooledHeadline?.kind === 'available' && spentRetry === null ? qualifiedPooledHeadline : null;
  // Quota can arrive before switching order. Plans keeps Next in place while the selector for this headline answers.
  const nextReading = isPlans && pooledHeadline !== null && deciding;
  const nextWindow = next?.headline ?? null;
  const tightest = deciding ? null : next === null ? projection.tightest
    : nextWindow !== null && nextWindow.remainingFraction !== null
      ? { account: next, window: nextWindow, provisional: projection.tightest?.provisional === true } : null;
  // Allowances that cannot be combined still lead with a figure: the next account's, else the tightest. Only when no
  // account has one does the headline count them, and then it counts the accounts drawn below it.
  // With nothing drawn there is nothing to count: the account states say the accounts once.
  const memberCount = qualifiedPooledHeadline?.kind === 'member_count' && tightest === null && !deciding && drawn.length > 0
    ? new Set(runs.flatMap(run => run.cells.map(cell => cell.account.key))).size || qualifiedPooledHeadline.accountCount : null;
  // Plans compares the members of a pool it cannot add up, so their meters stay under its headline.
  const comparesMembers = isPlans && qualifiedPooledHeadline?.kind === 'member_count';
  const compact = pooled && pooledHeadline === null && memberCount === null && !comparesMembers && (next !== null || deciding
    || width !== null && width / Math.max(1, drawn.length) < POOLED_COLUMN_LABEL_MIN_WIDTH_PX);
  // The caption says what the headline is: the pool's shared window, the next session's account, or the tightest of
  // every plan standing in. Off the Usage page (a Home card) the headline itself says it, so the card is only named.
  useWidgetFrameBodyCaption(layoutId === null ? null : pooledHeadline !== null ? pooledHeadline.windowLabel : deciding ? null
    : t(next !== null || spentRetry !== null ? 'usage.board.plans.limitsCaption' : 'usage.board.plans.capacityCaption'));
  // The next account answered without a figure for its window: the headline says "not reported", never 0%.
  const nextUnreported = next !== null && tightest === null;
  // Every other account in one line ("6 more · 2 used up · 5 not read"); their figures are Plans' to compare. An
  // account whose allowance was never read is not one more figure: it is said apart.
  const lead = deciding ? null : next ?? projection.tightest?.account ?? null;
  // The accounts the headline already says: the pooled headline's counted members, or the one account it names.
  const saidKeys = pooledHeadline !== null ? new Set(pooledHeadline.segments.map(segment => accountKeyOf(pooledHeadline.service, segment.accountId)))
    : compact && lead !== null ? new Set([lead.key]) : null;
  const othersLine = saidKeys === null || (pooledHeadline !== null && !pooled) ? null : (() => {
    const others = projection.accounts.filter((account) => !saidKeys.has(account.key));
    const read = others.filter(isUsagePlanAccountDrawn);
    const notRead = others.filter(isUsagePlanAccountSettledUnread).length;
    const usedUp = read.filter((account) => exhaustedByAccount.get(account.key) === true).length;
    const parts = [
      read.length > 0 ? t('usage.board.plans.limitsOthers', { count: read.length, usedUp }) : null,
      notRead > 0 ? t('usage.board.plans.limitsNotRead', { count: notRead }) : null,
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(' · ') : null;
  })();
  const tightestName = tightest ? nameOf(tightest.account) : null;
  const cellCount = drawn.length;
  const accountsLine = (count: number) => [t('connectedServices.purposeTargets.poolAccounts', { count }),
    everyUnreported ? t('usage.board.plans.cellNoAllowance') : null].filter(Boolean).join(' · ');
  // One cause is said once: when every drawn account's reading is old, "last read" joins the headline's line (the
  // oldest reading) instead of repeating under each segment or cell (acceptance 11-18 #15).
  const everyStale = drawn.length > 1 && drawn.every((account) => account.stale && account.observedAtMs !== null);
  // The compact meter has no pool label. A tightest account that belongs to several pools marks a block only
  // when each of its routes is blocked. A selector-chosen next account can still run.
  const tightestBlocked = compact && tightest !== null && next === null && runs.every(run =>
    run.cells.every(cell => cell.account.key !== tightest.account.key || cell.quotaBlocked));
  // The read time is said once: by the read-state line under the body when that line shows (Home: "As of 3:09 AM ·
  // Retry"), else in the headline (acceptance 11-22 #24). The line's own owner decides whether it shows.
  const pageHasDetail = useUsageWidgetPageHasCoverageDetail();
  const accountsStatement = readPlanAccountsStatement(projection.accounts, nameOf);
  const timeInStateLine = accountsStatement?.asOf != null && planAccountStatesMode(accountsStatement.kind, pageHasDetail,
    drawn.length === 0, projection.accounts.map((account) => account.state)) === 'line';
  const tightestReadAt = pooledHeadline === null && next === null && tightest?.account.stale
    ? tightest.account.observedAtMs : null;
  const oldestReadMs = everyStale
    ? timeInStateLine ? null : Math.min(...drawn.map((account) => account.observedAtMs!))
    : tightestReadAt;
  // Until the first allowance answers there is no tightest to name, but the headline's room is held: the
  // figure it will be and one quiet line ("Reading 5 accounts…"), so its arrival moves nothing below it.
  const pendingAccounts = readPendingPlanAccountCount(projection.accounts);
  const reading = pooledHeadline === null && tightest === null && (pendingAccounts > 0 || deciding);
  // The pooled figure counts what has answered; an account still on its first read may change it.
  const provisionalReading = (pooledHeadline !== null || tightest?.provisional === true) && pendingAccounts > 0;
  // One account: the headline says its figure and reset, and its cell under the bar names it (mark, name, plan),
  // so neither says the other's fact again. An old reading is said once, by the read-state line under the body;
  // a state only the cell says (left out of a pool) keeps the ordinary cell.
  const lone = drawn.length === 1 && tightest !== null && tightest.account.key === drawn[0]!.key
    && runs.every((run) => run.cells.every((cell) => cell.excluded === null));
  // The only plan is used up: one next step, the sign-in Capacity offers when nothing is connected, so work has
  // another account to go to before the reset.
  const loneUsedUp = lone && tightest !== null && exhaustedByAccount.get(tightest.account.key) === true;
  const nextStep = useCurrentUiContextLocalCommands(loneUsedUp ? [{ key: 'addAccount',
    title: t('usage.board.plans.capacityAddAccount'),
    invoke: () => router.push(SETTINGS_ROUTES.connectedServicesAgentSignIn as Parameters<typeof router.push>[0]),
  }] : []);
  if (projection.accounts.length === 0) {
    return (
      <View style={styles.body}>
        <UsagePlansNothingRead
          testID={`${props.testID}.none`}
          slice={props.slice}
          noPlansConnected={projection.noPlansConnected}
          ownsCause
          promise={t('usage.board.plans.capacityNoneConnectedPromise')}
          onRetry={props.model.refresh}
        />
      </View>
    );
  }
  const heroUnit = !tightestName ? ''
    // The headline names the next account even when it is the only one: beside other widgets no cell repeats it.
    : next !== null && (pooled || !lone) ? t('usage.board.plans.limitsNextUnit', { name: tightestName.title })
    : lone ? t('usage.board.plans.capacityLoneUnit')
    : t('usage.board.plans.capacityTightestUnit', { name: tightestName.title });
  // The only account is named once: by the headline when it says "left on <account>", else on the line under it.
  const heroNamesAccount = lone && heroUnit !== t('usage.board.plans.capacityLoneUnit');
  const loneIdentity = lone && !heroNamesAccount;
  // "38% left · next: Work" already says who is next; the line under it is for a headline that names nobody.
  const heroNamesNext = next !== null && pooledHeadline === null && tightest !== null;
  const retryTime = spentRetry ? formatMoment(spentRetry.retryAtMs, nowMs) : null;
  const heroPercent = tightest ? Math.round(tightest.window.remainingFraction! * 100) : null;
  const shownReset = tightest?.window.resetAtMs ?? null;
  // A used-up allowance always answers "until when", also when the provider gave no time.
  const heroReset = shownReset !== null ? shownReset <= nowMs ? t('usage.board.plans.resetPassed')
    : formatLimitReset(shownReset, nowMs)
    : heroPercent === 0 ? t('usage.board.plans.resetNotGiven') : null;
  // Beside other widgets one line under the meter says the rest: the reset (or, when every reading is old, only how old
  // it is: a reset read days ago is the hover's detail), then the other accounts (82D Limits: one line, not three).
  const heroLine = compact && tightest !== null && spentRetry === null && !provisionalReading;
  const compactLine = !compact ? null : [
    heroLine && oldestReadMs === null ? heroReset : null,
    heroLine && oldestReadMs !== null ? t('usage.board.plans.cellStale', { time: formatMoment(oldestReadMs, nowMs) }) : null,
    othersLine,
  ].filter(Boolean).join(' · ') || null;
  // Meter the pooled window in the same switching order as the account rows.
  const pooledWindows = new Map(pooledHeadline?.segments.map(({ accountId, meterId }) =>
    [accountKeyOf(pooledHeadline.service, accountId), meterId]));
  const pooledCells = pooledHeadline === null ? null : runs.flatMap(run => run.cells.flatMap((cell): Cell[] => {
    const meterId = pooledWindows.get(cell.account.key);
    const window = cell.account.windows.find(window => window.meterId === meterId);
    if (!window) return [];
    pooledWindows.delete(cell.account.key);
    return [{ ...cell, window }];
  }));
  const pooledUnlabelled = pooledCells !== null && width !== null && width / Math.max(1, pooledCells.length) < POOLED_COLUMN_LABEL_MIN_WIDTH_PX;
  const pooledPercent = pooledHeadline === null ? null : Math.round(pooledHeadline.remainingFraction * 100);
  const pooledUnit = pooledHeadline === null ? null : t('usage.board.plans.capacityPooledUnit', { count: pooledHeadline.accountCount });
  // Under the pooled bar one line says the rest: how old the readings are when every one is old, then the accounts the
  // figure does not count.
  const pooledLine = pooledHeadline === null || !pooled ? null : [
    oldestReadMs !== null ? t('usage.board.plans.cellStale', { time: formatMoment(oldestReadMs, nowMs) }) : null,
    othersLine,
  ].filter(Boolean).join(' · ') || null;
  // Equal cells in readable columns (runs and long runs wrap to lines); a frame with no room for two readable columns
  // (a phone) lists every account a row each rather than shrinking them. The account total never decides it: eleven
  // accounts at 994 px keep their pools' tiles (r226 #63).
  // Accounts outside any outline share one line, so they count together.
  const looseCells = runs.filter(run => !isFramedRun(run, runs)).reduce((count, run) => count + run.cells.length, 0);
  const listed = !pooled && width !== null && [...runs.filter(run => isFramedRun(run, runs)).map(run => run.cells.length), looseCells]
    .some(count => count > 1 && width < 2 * CELL_READABLE_MIN_WIDTH_PX);
  // Pools whose outline carries their head (name, rule, Why): the order below lists only the others.
  const headedPools = new Set(pooled || equalRows ? [] : runs.flatMap(run => run.pool && run.pool.name && isFramedRun(run, runs) ? [run.pool.key] : []));
  // A run longer than one line keeps one column width for every cell, the last line's included.
  const columnWidth = (run: Run) => {
    if (listed || width === null || run.cells.length * CELL_READABLE_MIN_WIDTH_PX <= width) return undefined;
    const inner = width - (isFramedRun(run, runs) && runs.length > 1 ? 2 * theme.space.s12 + 2 : 0);
    const columns = Math.max(1, Math.floor((inner + theme.space.s12) / (CELL_READABLE_MIN_WIDTH_PX + theme.space.s12)));
    return run.cells.length <= columns ? undefined : Math.floor((inner - (columns - 1) * theme.space.s12) / columns);
  };
  const renderCells = (run: Run, showPoolQualifier: boolean) => run.cells.map((cell) => (
    <CapacityCell
      columnWidth={columnWidth(run)}
      key={cell.account.key}
      cell={cell}
      name={nameOf(cell.account)}
      nowMs={nowMs}
      lone={lone}
      staleSaidOnce={everyStale}
      unreportedSaidOnce={everyUnreported || showPoolQualifier}
      {...(listed ? { listed } : {})}
      testID={`${props.testID}.cell.${cell.account.accountId}`}
    />
  ));
  const nextStepButton = loneUsedUp ? (
    <View style={styles.nextStep}>
      <RoundButton testID={`${props.testID}.nextStep`} size="small" display="inverted"
        title={t('usage.board.plans.capacityAddAccount')}
        onPress={() => { void nextStep.invoke('addAccount'); }} />
    </View>
  ) : null;
  // A card leads with the frame's one summary owner, as every Home card does (plan 07 M1): the same fact the hero
  // says on the Usage page, with the reset and the read state in its sentence.
  // The card's sentence speaks only when the person needs it: an old or pending reading, or when work resumes. Each row
  // says its own reset, so a healthy card adds nothing (review 9.2). It starts as a sentence.
  const cardSentence = (parts: readonly (string | null)[]) => {
    const said = parts.filter(Boolean).join(' · ');
    return said === '' ? undefined : said.charAt(0).toLocaleUpperCase(getPreferredLanguage()) + said.slice(1);
  };
  // A card holds the rows that fit and says how many it leaves out: a short card at the end of the figure's line, a taller
  // one under the rows (lab home-widgets-1212 r3 `limits3`). The page its title opens has the whole list.
  const cardFit = !cardLead || drawn.length === 0 ? null : resolveLimitsCardFit({ accounts: orderLimitsAccounts(projection.accounts),
    widthPx: width, heightPx: presentation?.bodyAllowance ?? null, rows: bodyRows, textScale, space: theme.space,
    short: presentation?.footprint?.rowSpan === 1, rowLinePx: text.title.lineHeight, moreLinePx: text.detail.lineHeight + theme.space.s4,
    // The read-state line under the rows ("As of 3:09 AM") takes its own.
    stateLinePx: accountsStatement === null ? 0 : text.detail.lineHeight + theme.space.s12,
    sentence: oldestReadMs !== null || provisionalReading || spentRetry !== null || pooledLine !== null });
  const summaryPlacement = cardFit === null || !cardFit.short ? {} : { sentenceBeside: true,
    ...(cardFit.more === null ? {} : { aside: cardFit.more }) };
  const cardSummary = !cardLead ? null : spentRetry !== null && retryTime !== null ? (
    <WidgetSummary {...summaryPlacement} firstBodyInsetPx={LIMITS_ROW_INSET_PX} testID={`${props.testID}.firstBack`} figure={retryTime}
      unit={t('usage.board.plans.capacityNextKnownRetry', { account: nameOf(spentRetry.account).title })}
      sentence={cardSentence([formatPlanCountdown(spentRetry.retryAtMs, nowMs),
        oldestReadMs !== null ? t('usage.board.plans.cellStale', { time: formatMoment(oldestReadMs, nowMs) }) : null])} />
  ) : pooledHeadline !== null && pooledPercent !== null && pooledUnit !== null ? (
    <ChartDatum testID={`${props.testID}.pooledHeadline.datum`}
      datum={{ keyboard: false, label: pooledHeadline.windowLabel,
        value: formatHappierDataExactShare(pooledHeadline.remainingFraction, getAppFormattingLocale()), subtitle: pooledUnit }}>
      <WidgetSummary {...summaryPlacement} firstBodyInsetPx={LIMITS_ROW_INSET_PX} testID={`${props.testID}.pooledHeadline`} figure={`${pooledPercent}%`} unit={pooledUnit}
        sentence={cardSentence([provisionalReading ? t('usage.board.plans.capacityReading', { count: pendingAccounts }) : null, pooledLine])} />
    </ChartDatum>
  ) : tightest && tightestName && heroPercent !== null ? (
    <ChartDatum testID={`${props.testID}.tightest-datum`}
      datum={{ keyboard: false, label: `${tightestName.title} · ${tightest.window.label}`,
        value: formatHappierDataExactShare(tightest.window.remainingFraction!, getAppFormattingLocale()),
        subtitle: tightest.window.resetAtMs === null ? undefined : formatPlanResetPhrase(tightest.window.resetAtMs, nowMs) ?? undefined }}>
      <WidgetSummary {...summaryPlacement} firstBodyInsetPx={LIMITS_ROW_INSET_PX} testID={`${props.testID}.tightest`} figure={`${heroPercent}%`} unit={heroUnit}
        {...(capacityTone(tightest.window, tightestBlocked) === 'warning' ? { tone: 'warning' as const } : {})}
        sentence={cardSentence([
          provisionalReading ? t('usage.board.plans.capacityReading', { count: pendingAccounts }) : null,
          oldestReadMs !== null ? t('usage.board.plans.cellStale', { time: formatMoment(oldestReadMs, nowMs) }) : null,
        ])} />
    </ChartDatum>
  ) : null;
  const limitsRows = equalRows && drawn.length > 0 ? <LimitsAccountRows accounts={projection.accounts} groups={plans.groups} nameOf={nameOf} nowMs={nowMs} rows={bodyRows} cardFit={cardFit}
    widthPx={width} testID={`${props.testID}.accounts`} instanceTestID={props.testID} /> : null;
  // A failed read with nothing drawn is said once, by the states line: the names under it then need no second count.
  const nothingRead = drawn.length === 0 && projection.accounts.some(account => isUsageCoverageFailure(account.state));
  const accountStates = (
    <UsagePlanAccountStates
      accounts={projection.accounts}
      nameOf={nameOf}
      slice={props.slice}
      onRetry={props.model.refresh}
      testID={`${props.testID}.state`}
      pendingInHeadline={reading || provisionalReading}
      replacesContent={drawn.length === 0}
      leadsAccountStates
      promise={t('usage.board.plans.capacityNoneConnectedPromise')}
    />
  );
  return (
    <View style={styles.body} testID={`${props.testID}.capacity`}>
      <UsageResetCelebration
        windows={resetWindows}
        burst={!tile}
        testID={`${props.testID}.resetBurst`}
      />
      {isPlans ? <UsagePlanFocusedAllowance accounts={projection.accounts} nameOf={nameOf} nowMs={nowMs} testID={`${props.testID}.focus`} /> : null}
      {/* The summary owns the room on both sides of its hairline, so the rows follow it without a second gap. */}
      {cardSummary !== null ? <View>{cardSummary}{nextStepButton}{limitsRows}</View> : spentRetry !== null && retryTime !== null ? (
        <View style={styles.hero} testID={`${props.testID}.firstBack`}>
          {/* The hero is the fact (when work can resume), one line at every width; the account is its caption, as
              "4% left on <account>" is (acceptance 11-22 #29). */}
          <View style={styles.heroLine}>
            <Text style={visuallyHiddenStyle}>{retryTime}</Text>
            <HappierDataMetric testID={`${props.testID}.firstBack.time`} theme={chartTheme} size="hero" decorative
              label={t('usage.board.plans.capacityNextKnownRetry', { account: nameOf(spentRetry.account).title })}
              value={retryTime} />
            <Text style={[styles.heroUnit, text.title]} numberOfLines={2}>
              {t('usage.board.plans.capacityNextKnownRetry', { account: nameOf(spentRetry.account).title })}
            </Text>
          </View>
          <Text style={[styles.subline, text.detail]}>
            {[
              formatPlanCountdown(spentRetry.retryAtMs, nowMs),
              compact ? null : t('usage.board.plans.capacityAccounts', { count: projection.readAccountCount }),
              oldestReadMs !== null ? t('usage.board.plans.cellStale', { time: formatMoment(oldestReadMs, nowMs) }) : null,
            ].filter(Boolean).join(' · ')}
          </Text>
        </View>
      ) : pooledHeadline !== null && pooledPercent !== null && pooledUnit !== null ? (
        <View style={styles.hero} testID={`${props.testID}.pooledHeadline`}>
          <View style={styles.heroLine}>
            <Text style={visuallyHiddenStyle}>{`${pooledPercent}%`}</Text>
            <ChartDatum testID={`${props.testID}.pooledHeadline.datum`}
              datum={{ keyboard: false, label: pooledHeadline.windowLabel,
                value: formatHappierDataExactShare(pooledHeadline.remainingFraction, getAppFormattingLocale()), subtitle: pooledUnit }}>
              <HappierDataMetric testID={`${props.testID}.pooledHeadline.figure`} theme={chartTheme} size="hero" label={pooledUnit}
                decorative value={pooledPercent} valueFormatter={(value) => `${value}%`} />
            </ChartDatum>
            <Text style={[styles.heroUnit, text.title]} numberOfLines={2}>{pooledUnit}</Text>
          </View>
          {/* A first read still in flight may change the figure; said under it, as the tightest headline says it. In a
              view of its own (Plans) an old reading is said here too, where no line follows the bar. */}
          {provisionalReading || (!pooled && oldestReadMs !== null) ? (
            <Text style={[styles.subline, text.detail]} testID={provisionalReading ? `${props.testID}.reading` : undefined}>
              {[provisionalReading ? t('usage.board.plans.capacityReading', { count: pendingAccounts }) : null,
                !pooled && oldestReadMs !== null ? t('usage.board.plans.cellStale', { time: formatMoment(oldestReadMs, nowMs) }) : null]
                .filter(Boolean).join(' · ')}
            </Text>
          ) : null}
        </View>
      ) : memberCount !== null ? (
        <View style={styles.hero}>
          <Text style={[styles.heroUnit, text.title]} testID={`${props.testID}.accountsLine`}>
            {accountsLine(memberCount)}
          </Text>
        </View>
      ) : tightest && tightestName && heroPercent !== null ? (
        <View style={styles.hero}>
          <View style={styles.heroLine}>
            <Text style={visuallyHiddenStyle}>{`${heroPercent}%`}</Text>
            <ChartDatum testID={`${props.testID}.tightest-datum`}
              datum={{ keyboard: false, label: `${tightestName.title} · ${tightest.window.label}`,
                value: formatHappierDataExactShare(tightest.window.remainingFraction!, getAppFormattingLocale()),
                subtitle: tightest.window.resetAtMs === null ? undefined : formatPlanResetPhrase(tightest.window.resetAtMs, nowMs) ?? undefined }}>
            <HappierDataMetric
              testID={`${props.testID}.tightest`}
              theme={chartTheme}
              size="hero"
              label={heroUnit}
              decorative
              value={heroPercent}
              valueFormatter={(value) => `${value}%`}
            /></ChartDatum>
            {/* The meter keeps the account's colour, so a low or blocked allowance is said by its words (C93-2). */}
            <Text style={[styles.heroUnit, text.title, capacityTone(tightest.window, tightestBlocked) === 'warning' ? styles.warning : null]}
              numberOfLines={layoutId === 'plans' && next === null && !lone ? undefined : 2}>
              {heroUnit}
            </Text>
          </View>
          <View style={loneIdentity ? styles.heroMeta : null}>
          {loneIdentity ? <UsagePlanIdentity name={tightestName} compact /> : null}
          {/* Beside other widgets the reset and the read time join the others' line under the meter: one line under
              the figure, never three (82D Limits). */}
          {compact && !provisionalReading ? null : <Text style={[styles.subline, text.detail]} testID={provisionalReading ? `${props.testID}.reading` : undefined}>
            {[
              compact ? null : heroReset,
              provisionalReading
                ? t('usage.board.plans.capacityReading', { count: pendingAccounts })
                : tightest.provisional || lone || compact ? null : t('usage.board.plans.capacityAccounts', { count: projection.readAccountCount }),
              oldestReadMs !== null && !compact ? t('usage.board.plans.cellStale', { time: formatMoment(oldestReadMs, nowMs) }) : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>}
          </View>
          {nextStepButton}
        </View>
      ) : reading ? (
        <CapacityHeroReading count={pendingAccounts} testID={`${props.testID}.reading`} />
      ) : everyUnreported ? (
        <View style={styles.hero}>
          <Text style={[styles.heroUnit, text.title]} testID={`${props.testID}.accountsLine`}>
            {accountsLine(runs.reduce((count, run) => count + run.cells.length, 0))}
          </Text>
        </View>
      ) : nextUnreported && next !== null ? (
        <View style={styles.hero} testID={`${props.testID}.nextUnreported`}>
          <Text style={[styles.heroUnit, text.title]} numberOfLines={2}>
            {`${nameOf(next).title} · ${t('usage.board.plans.cellUnknown')}`}
          </Text>
        </View>
      ) : null}
      {isPlans && (nextPoolAccount && !heroNamesNext || nextReading) ? (
        <Text style={[styles.subline, text.detail]} testID={`${props.testID}.nextAccount`}>
          {nextPoolAccount ? nextLine(nextPoolAccount) : `${t('common.next')} · ${t('usage.board.plans.hintLoading')}`}
        </Text>
      ) : null}
      {/* With no allowance read the account states below say the failure and its retry alone (U7b D-3). */}
      {limitsRows !== null ? cardSummary === null ? limitsRows : null : pooledCells !== null && pooled ? (
        // Beside other widgets the bar is the pool's counted members, one segment each, so the figure and the bar say
        // the same accounts. In a view of its own (Plans) the per-account grid below already meters each member.
        <CapacityPooledBar runs={[{ pool: null, cells: pooledCells }]} nameOf={nameOf} nowMs={nowMs} staleSaidOnce={everyStale}
          lone={false} unlabelled={pooledUnlabelled} testID={props.testID} />
      ) : compact ? (
        tightest !== null && spentRetry === null ? <View style={styles.nextMeter} testID={`${props.testID}.nextMeter`}>
          <CapacityMeter window={tightest.window} fillColor={fillOf(tightest.account)}
            stale={tightest.account.stale} testID={`${props.testID}.nextMeter.bar`} />
        </View> : null
      ) : pooled && runs.length > 0 ? (
        <CapacityPooledBar runs={runs} nameOf={nameOf} nowMs={nowMs} staleSaidOnce={everyStale}
          everyUnreported={everyUnreported} unreportedPools={unreportedPools} lone={lone} testID={props.testID} />
      ) : runs.length > 0 ? (
      <View style={listed ? styles.list : styles.bar} accessibilityRole="list" testID={listed ? `${props.testID}.accounts` : undefined}>
        {runs.map((run) => {
          const route = singlePool === undefined && run.pool ? routing.get(run.pool.key) : undefined;
          const showPoolQualifier = run.pool !== null && unreportedPools.has(run.pool.key);
          const summary = route?.next ? nextLine(route.next, showPoolQualifier) : route?.firstBack ? retryLine(route.firstBack) : undefined;
          return (
            <View
              key={runKey(run)}
              testID={run.pool && isFramedRun(run, runs) ? `${props.testID}.pool.${run.pool.groupId}` : undefined}
              style={[
                // The outline only parts a pool from what sits beside it; a lone pool is the card's whole content, so a
                // second box inside the card would say nothing (M33; lab p2pool A4 groups by its head alone).
                isFramedRun(run, runs) ? runs.length > 1 ? styles.pool : styles.poolAlone : listed ? styles.list : styles.run,
                // A run keeps room for every cell's name and address; when the runs cannot all hold it on one line
                // (nine accounts beside a sidebar) a pool takes the next line instead of cutting each address to a
                // fragment (acceptance 11-21 #4).
                listed ? null : { flexGrow: run.cells.length, flexBasis: 0, minWidth: Math.min(run.cells.length * CELL_READABLE_MIN_WIDTH_PX, width ?? Infinity) },
              ]}
            >
              {/* An outline says which pool it holds, so the cells beside it read as accounts outside it. A pool's head
                  also says the rule it picks by and opens Why; its cells carry their places (82C B5). */}
              {isFramedRun(run, runs) && (run.outside || run.pool!.name) ? (
                <View testID={`${props.testID}.pool.${run.outside ? 'outside' : run.pool!.groupId}.label`}>
                  {run.pool && selections !== null ? (
                    <UsagePoolHead serverId={props.serverId} query={props.query} pools={projection.pools} accounts={projection.accounts}
                      selections={selections} nameOf={nameOf} nowMs={nowMs} pool={run.pool} title={run.pool.name!} routingSummary={summary}
                      loadingInHeadline={nextReading}
                      testID={`${props.testID}.usedFirst.${run.pool.groupId}`} />
                  ) : (
                    <Text style={[styles.poolLabel, text.detail]} numberOfLines={1}>
                      {run.outside ? t('usage.board.plans.poolOutside') : run.pool!.name}
                    </Text>
                  )}
                </View>
              ) : null}
              {showPoolQualifier ? <Text style={[styles.subline, text.detail]}>
                {t('usage.board.plans.cellNoAllowance')}
              </Text> : null}
              {isFramedRun(run, runs) ? <View style={listed ? styles.list : styles.run}>{renderCells(run, showPoolQualifier)}</View>
                : renderCells(run, showPoolQualifier)}
            </View>
          );
        })}
      </View>
      ) : null}
      {!equalRows && (compactLine ?? pooledLine) ? (
        <Text style={[styles.subline, text.detail]} testID={`${props.testID}.others`}>{compactLine ?? pooledLine}</Text>
      ) : null}
      {/* With nothing drawn the states line is the body: it leads, the unread accounts one press under it. */}
      {drawn.length === 0 ? accountStates : null}
      {/* The count at rest, the names one press away: a long list of unread accounts ran two lines inside the hero
          (acceptance 11-22 #45). Under the pooled bar the count joins its one line. With nothing else to draw it is the body at every size. */}
      {unreadNames.length > 0 && (drawn.length === 0 && !nothingRead || !equalRows && !compact && !(pooledHeadline !== null && pooled)) ? (
        <UsagePlanDisclosure title={nothingRead ? t('common.details') : t('usage.board.plans.capacityNotRead', { count: unreadNames.length })} testID={`${props.testID}.unread`}>
          <Text style={[styles.subline, text.detail]}>{unreadNames.join(', ')}</Text>
        </UsagePlanDisclosure>
      ) : null}
      {/* Exact values open from the card's ⋯ like every chart's (82B #7); off a frame the toggle stays here. */}
      {projection.accounts.some(account => account.windows.length > 0) ? (
        <HappierDataValuesToggle theme={chartTheme} expanded={valuesOpen} onPress={() => setValuesOpen(open => !open)}
          label={valuesOpen ? valuesLabels.hide : valuesLabels.show}
          accessibilityLabel={`${t('usage.widgets.usage_capacity')}: ${valuesOpen ? valuesLabels.hide : valuesLabels.show}`}
          style={styles.valuesToggle} testID={`${props.testID}.values`} />
      ) : null}
      {valuesOpen && projection.accounts.some(account => account.windows.length > 0) ? (
        <CapacityExactValues accounts={projection.accounts} nameOf={nameOf} nowMs={nowMs} testID={`${props.testID}.values.rows`} />
      ) : null}
      {/* Beside other widgets the meters are said once; the switching order lives with the full view (Plans). */}
      {/* A tile says the order as Now → Next → Then; a full view keeps the order's rows at every width, a phone included,
          so the skipped accounts never fold into one cut sentence (acceptance 11-22 #43). */}
      {selections === null || (pooled && (!tile || next !== null)) ? null : tile ? (
        <UsagePoolSteps
          serverId={props.serverId}
          query={props.query}
          pools={projection.pools}
          accounts={projection.accounts}
          selections={selections}
          nameOf={nameOf}
          nowMs={nowMs}
          testID={`${props.testID}.steps`}
        />
      ) : (
        <UsagePoolQueue
          headed={headedPools}
          serverId={props.serverId}
          query={props.query}
          pools={projection.pools}
          accounts={projection.accounts}
          selections={selections}
          nameOf={nameOf}
          nowMs={nowMs}
          testID={`${props.testID}.usedFirst`}
        />
      )}
      {drawn.length === 0 ? null : accountStates}
    </View>
  );
}

/** A weekday and its clock time whole ("Wed 12:00 AM") at the default text size, one width so the resets line up. */
const LIMITS_RESET_WIDTH_PX = 96;
/** Above and below a Limits row's one line; the card's summary counts it into the room under its hairline. */
const LIMITS_ROW_INSET_PX = 6;
/** Under this a name is only its mark and a letter or two. */
const LIMITS_NAME_MIN_WIDTH_PX = 72;
const LIMITS_METER_HEIGHT_PX = 5;

const LIMIT_RISK_ORDER: Readonly<Record<MeterTone, number>> = { danger: 0, warning: 1, neutral: 2, success: 2 };

/** An allowance nearly used up leads, then the least left. */
const orderLimitsAccounts = (accounts: readonly UsagePlanAccount[]) => accounts.map(account => ({ account, tone: account.headline?.tone ?? 'neutral' as const,
  remaining: account.headline?.remainingFraction ?? Infinity })).sort((left, right) =>
  LIMIT_RISK_ORDER[left.tone] - LIMIT_RISK_ORDER[right.tone] || left.remaining - right.remaining);

type LimitsCardFit = Readonly<{ count: number; columns: number; short: boolean; more: string | null }>;

/** The accounts a Home card draws: two columns where two readable rows stand side by side, as many lines as its room holds. */
function resolveLimitsCardFit(input: Readonly<{
  accounts: ReturnType<typeof orderLimitsAccounts>;
  widthPx: number | null;
  /** The card's own body room; without one the frame's row count stands in. */
  heightPx: number | null;
  rows: number;
  textScale: number;
  short: boolean;
  rowLinePx: number;
  moreLinePx: number;
  stateLinePx: number;
  sentence: boolean;
  space: Readonly<{ s4: number; s32: number }>;
}>): LimitsCardFit {
  const { accounts, textScale, short } = input;
  const rowWidth = 2 * CELL_READABLE_MIN_WIDTH_PX * textScale;
  const columns = input.widthPx !== null && input.widthPx >= 2 * rowWidth + input.space.s32 ? 2 : 1;
  // A phone's row puts its meter on a line of its own (see the rows below).
  const meterLine = input.widthPx !== null && input.widthPx < rowWidth ? LIMITS_METER_HEIGHT_PX + input.space.s4 : 0;
  const summary = resolveHappierWidgetSummaryHeightPx({ unit: true, sentence: input.sentence && !short, textScale,
    firstBodyInsetPx: LIMITS_ROW_INSET_PX, ...(input.widthPx === null ? {} : { widthPx: input.widthPx }) });
  const lines = short ? 1 : fitWidgetBodyRows({ count: Math.ceil(accounts.length / columns), overflowHeight: input.heightPx === null ? 1 : input.moreLinePx * textScale,
    ...(input.heightPx === null ? { allowance: input.rows, rowHeight: 1, leadingHeight: 1 }
      : { allowance: input.heightPx - input.stateLinePx * textScale, rowHeight: input.rowLinePx * textScale + 2 * LIMITS_ROW_INSET_PX + meterLine, leadingHeight: summary }) }).count;
  const count = Math.min(accounts.length, lines * columns);
  const rest = accounts.slice(count);
  const lowest = Math.min(...rest.map(({ remaining }) => remaining));
  // An account with no known share left is counted, never called above or below anything.
  const said = !short && rest.length > 1 && rest.every(({ remaining }) => Number.isFinite(remaining))
    ? lowest >= 0.5 ? t('usage.board.plans.limitsMoreAboveHalf', { count: rest.length })
      : t('usage.board.plans.limitsMoreLowest', { count: rest.length, percent: formatPlanPercent(lowest) })
    : null;
  return { count, columns, short, more: rest.length === 0 ? null : said ?? t('homeWidgets.yourHomeMore', { count: rest.length }) };
}

function LimitsAccountRows(props: Readonly<{
  accounts: readonly UsagePlanAccount[];
  groups: ReturnType<typeof useUsagePlans>['groups'];
  nameOf: ReturnType<typeof useUsagePlans>['nameOf'];
  nowMs: number;
  rows: number;
  /** On a Home card: the rows it holds and what it says of the others. A page unfolds them in place instead. */
  cardFit: LimitsCardFit | null;
  widthPx: number | null;
  testID: string;
  instanceTestID: string;
}>) {
  const [expanded, setExpanded] = React.useState(false);
  const { agentEntries, agentsKnown } = useConnectedServicesAgents({ agents: 'cached' });
  const isUsageOff = useConnectedAccountUsageOff(agentsKnown ? agentEntries : null);
  const text = usePlanText();
  const { theme } = useUnistyles();
  // The columns grow with the text they hold.
  const textScale = useResolvedUiTextScale();
  const narrow = props.widthPx !== null && props.widthPx < 2 * CELL_READABLE_MIN_WIDTH_PX * textScale;
  const figureWidth = HAPPIER_DATA_METRICS.intervalRowValueWidthPx * textScale;
  const resetWidth = LIMITS_RESET_WIDTH_PX * textScale;
  const ordered = React.useMemo(() => orderLimitsAccounts(props.accounts), [props.accounts]);
  const { cardFit } = props;
  const fit = cardFit ?? fitWidgetBodyRows({ count: ordered.length, allowance: props.rows, rowHeight: 1, leadingHeight: 1, overflowHeight: 1 });
  const shown = expanded && cardFit === null ? ordered : ordered.slice(0, fit.count);
  const columns = cardFit?.columns ?? 1;
  const perColumn = Math.ceil(shown.length / columns);
  return <>
    <View testID={props.testID} accessibilityRole="list" style={columns > 1 ? { flexDirection: 'row', gap: theme.space.s32 } : undefined}>
      {Array.from({ length: columns }, (_, column) => <View key={column} role="presentation" style={columns > 1 ? { flex: 1, minWidth: 0 } : undefined}>
      {shown.slice(column * perColumn, (column + 1) * perColumn).map(({ account, tone }) => {
        const remaining = account.headline?.remainingFraction;
        const risk = tone === 'danger' || tone === 'warning';
        const name = props.nameOf(account);
        const resetAtMs = account.headline?.resetAtMs ?? null;
        // A passed reset waits for a new reading: its clock time alone would read as still to come.
        const passed = resetAtMs !== null && resetAtMs <= props.nowMs;
        const notGiven = resetAtMs === null && remaining === 0;
        const resetAt = notGiven ? t('usage.board.plans.resetNotGiven') : resetAtMs === null ? '' : passed ? t('usage.board.plans.resetPassed') : formatMoment(resetAtMs, props.nowMs);
        const amount = remaining == null ? readCapacityAmounts(account, account.headline).figure?.amount : undefined;
        const left = remaining != null ? formatPlanPercent(remaining)
          : amount ?? (account.source && isUsageOff(account.source.ref, props.groups) ? t('connectedServicesSettings.usageOff')
          : t('usage.board.plans.cellUnknown'));
        // One line per account, columns shared down the list: identity, meter, what is left, when it starts over. Without
        // room for two readable columns (a phone) the meter moves under its line, which keeps the name whole.
        // At risk is one tone, amber, said by the meter and the figure alike (U7b D-4); the order above keeps danger first.
        const meter = <CapacityMeter window={account.headline} stale={account.stale} fillColor={undefined} tone={risk ? 'warning' : 'neutral'} height={LIMITS_METER_HEIGHT_PX} />;
        // The two columns share an amount-only reading or its unavailable value.
        const figures = remaining == null ? <Text style={[text.detail, styles.limitsCell, styles.limitsReset, { width: figureWidth + theme.space.s12 + resetWidth }]} numberOfLines={1}>{left}</Text> : <>
          <Text style={[text.title, styles.limitsCell, styles.limitsFigure, { width: figureWidth }, risk ? styles.warning : null]} numberOfLines={1}>{left}</Text>
          <Text testID={`${props.instanceTestID}.account.${account.accountId}.reset`} style={[text.detail, styles.limitsCell, styles.limitsReset, { width: resetWidth }]} numberOfLines={passed || notGiven ? 2 : 1}>
            {resetAt}
          </Text>
        </>;
        return <View key={account.key} testID={`${props.instanceTestID}.account.${account.accountId}`} role="listitem" accessible
          accessibilityLabel={[name.title, remaining == null ? left : t('usage.board.plans.cellLeft', { percent: left }),
            passed || notGiven ? resetAt : resetAtMs === null ? resetAt : formatLimitReset(resetAtMs, props.nowMs)]
            .filter(Boolean).join(' · ')}
          style={narrow ? { gap: theme.space.s4, minWidth: 0, paddingVertical: LIMITS_ROW_INSET_PX }
            : { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, minWidth: 0, paddingVertical: LIMITS_ROW_INSET_PX }}>
          {narrow ? <>
            {/* Where large text leaves the name no room, the figures take the next line. */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s12, minWidth: 0 }}>
              <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: LIMITS_NAME_MIN_WIDTH_PX, minWidth: 0 }}><UsagePlanIdentity name={name} compact /></View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, marginLeft: 'auto' }}>{figures}</View>
            </View>
            {meter}
          </> : <>
            <View style={{ flex: 1, minWidth: 0 }}><UsagePlanIdentity name={name} compact /></View>
            <View style={{ flex: 1, minWidth: 0 }}>{meter}</View>
            {figures}
          </>}
        </View>;
      })}
      </View>)}
    </View>
    {cardFit !== null ? cardFit.more === null || cardFit.short ? null
      : <Text testID={`${props.testID}.more`} numberOfLines={1} style={[text.detail, styles.limitsMore]}>{cardFit.more}</Text>
    : <UsageShowAllRows label={t('usage.widgets.usage_capacity')} total={ordered.length} hidden={ordered.length - fit.count}
      expanded={expanded} onToggle={() => setExpanded(current => !current)} testID={`${props.testID}.overflow`} />}
  </>;
}

/**
 * A Limits meter: what is left, plain (lab d2top-A "Capacity left"). A window's even-pace tick and projected remainder are
 * Projections' to draw, so one window is never metered twice on a page (82E N2).
 */
const CAPACITY_METER_HEIGHT = 8;

function CapacityMeter(props: Readonly<{ window: UsagePlanWindow | null; fillColor: string | undefined;
  stale: boolean; tone?: MeterTone; height?: number; testID?: string }>) {
  const remaining = props.window?.remainingFraction ?? null;
  if (remaining === null) return null;
  return <MeterBar height={props.height ?? CAPACITY_METER_HEIGHT} tone={props.tone ?? 'neutral'} fillColor={props.fillColor}
    fillFraction={remaining} {...(props.stale ? { fillOpacity: 0.45 } : {})} {...(props.testID ? { testID: props.testID } : {})} />;
}

/** The disclosure mounts its exact rows on demand, using the same admitted windows as the bars. */
function CapacityExactValues(props: Readonly<{
  accounts: readonly UsagePlanAccount[];
  nameOf: (account: UsagePlanAccount) => UsagePlanAccountName;
  nowMs: number;
  testID: string;
}>) {
  const theme = useUsagePluginTheme();
  return <HappierDataRows theme={theme} label={t('usage.board.charts.showValues')} testID={props.testID}
    columns={[{ label: t('usage.widgets.usage_capacity') }, { label: t('usage.board.charts.showValues') }]}
    rows={props.accounts.flatMap(account => account.windows.map(window => [
      `${props.nameOf(account).title} · ${window.label}`,
      [formatConnectedServiceQuotaAllowance(window.reportedAmount)
        ?? (window.remainingFraction === null ? t('usage.board.plans.cellUnknown')
          : t('usage.board.plans.cellLeft', { percent: formatHappierDataExactShare(window.remainingFraction, getAppFormattingLocale()) })),
        window.resetAtMs === null ? null : formatPlanResetPhrase(window.resetAtMs, props.nowMs)].filter(Boolean).join(' · '),
    ]))} />;
}

/**
 * The one pooled bar (lab `d2top-A`): a segment per account side by side, a pool's members outlined together,
 * and under each segment its figure and plan. Only a state that changes what the viewer can do (excluded,
 * stale, used up) adds a line under the plan.
 */
function CapacityPooledBar(props: Readonly<{
  runs: readonly Run[]; nameOf: (account: UsagePlanAccount) => UsagePlanAccountName; nowMs: number;
  /** Every reading is old and the headline says so once; no segment repeats "last read". */
  staleSaidOnce: boolean; testID: string;
  everyUnreported?: boolean;
  unreportedPools?: ReadonlySet<string>;
  /** The only account: the headline says its figure and reset (see {@link CapacityCell}). */
  lone: boolean;
  /**
   * Too narrow for a label per segment (a phone): the bar alone, each segment saying its account on press, and the
   * exact values one press away under Show values (lab `d2top` at 390).
   */
  unlabelled?: boolean;
}>) {
  const fillOf = useCapacityFill();
  const cells = props.runs.flatMap((run) => run.cells);
  const text = usePlanText();
  // One state, one rendering (C93-1): an account with nothing to meter gets no track here either, as on Plans. When
  // no account has one the bar is not drawn at all; beside metered accounts its segment keeps its room, empty, so
  // every label stays under its own column.
  const metered = cells.some((cell) => (cell.window ?? cell.account.headline)?.remainingFraction != null);
  const label = (run: Run, cell: Cell, showPoolQualifier: boolean) => (
    <CapacityCell key={`${runKey(run)}:${cell.account.key}`} cell={cell} name={props.nameOf(cell.account)} nowMs={props.nowMs}
      pooled staleSaidOnce={props.staleSaidOnce} unreportedSaidOnce={props.everyUnreported || showPoolQualifier} lone={props.lone} testID={`${props.testID}.cell.${cell.account.accountId}`} />
  );
  return (
    <View style={styles.pooledBar} accessibilityRole={props.unlabelled ? undefined : 'list'} testID={`${props.testID}.pooled`}>
      {props.runs.map((run) => {
        const showPoolQualifier = run.pool !== null && props.unreportedPools?.has(run.pool.key) === true;
        return <View key={runKey(run)}
          testID={run.pool && isFramedRun(run, props.runs) ? `${props.testID}.pool.${run.pool.groupId}` : undefined}
          style={[styles.pooledRun, { flexGrow: run.cells.length, minWidth: props.unlabelled ? 0 : run.cells.length * POOLED_SEGMENT_MIN_WIDTH_PX }]}>
          {/* A pool's outline joins its members' meters; around a member with none it drew an empty outlined track
              again (D308-4), so a pool with an unreported member keeps each meter on its own, as Plans does. */}
          {!metered ? null : <View style={[styles.pooledTrack, isFramedRun(run, props.runs)
            && run.cells.every((cell) => (cell.window ?? cell.account.headline)?.remainingFraction != null) ? styles.pooledTrackPool : null]}
            testID={`${props.testID}.pooled.track`}
            {...(props.unlabelled ? {} : { accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' as const })}>
            {run.cells.map((cell) => {
              const window = cell.window ?? cell.account.headline;
              const fillColor = fillOf(cell.account);
              const meter = window?.remainingFraction == null ? <View style={styles.meterRoom} />
                : <MeterBar height={CAPACITY_METER_HEIGHT} tone="neutral" fillColor={fillColor}
                  fillFraction={window.remainingFraction} {...(cell.account.stale ? { fillOpacity: 0.45 } : {})} />;
              const name = props.nameOf(cell.account);
              return (
                <View key={cell.account.key} style={styles.pooledSegment}
                  testID={props.unlabelled ? `${props.testID}.segment.${cell.account.accountId}` : undefined}>
                  {props.unlabelled && window?.remainingFraction != null ? (
                    <ChartDatum testID={`${props.testID}.segment.${cell.account.accountId}.datum`}
                      datum={{ label: `${name.title} · ${window.label}`, ...(fillColor ? { color: fillColor } : {}),
                        value: formatHappierDataExactShare(window.remainingFraction, getAppFormattingLocale()),
                        subtitle: [name.qualifier || null, window.resetAtMs === null ? null : formatPlanResetPhrase(window.resetAtMs, props.nowMs)]
                          .filter(Boolean).join(' · ') || undefined }}>
                      {meter}
                    </ChartDatum>
                  ) : meter}
                </View>
              );
            })}
          </View>}
          {showPoolQualifier ? <Text style={[styles.subline, text.detail]}>
            {t('usage.board.plans.cellNoAllowance')}
          </Text> : null}
          {props.unlabelled ? null : <View style={styles.pooledLabels}>{run.cells.map((cell) => label(run, cell, showPoolQualifier))}</View>}
        </View>;
      })}
    </View>
  );
}

/** The headline's room while the first allowance is still being read: its figure's height and its line. */
function CapacityHeroReading(props: Readonly<{ count: number; testID: string }>) {
  const { theme } = useUnistyles();
  const text = usePlanText();
  const reducedMotion = useReducedMotionPreference();
  return (
    <View style={styles.hero} testID={props.testID}>
      <View style={[styles.heroReading, { height: HAPPIER_DATA_METRICS.heroValue.lineHeight }]}>
        <HappierSkeletonBlock color={theme.colors.surface.skeleton} width={84} height={HAPPIER_DATA_METRICS.heroValue.fontSize * 0.7}
          radius={8} reducedMotion={reducedMotion} />
      </View>
      {/* The line's room is held; only a count of accounts still reading is said, never a bare "Loading…" (VISUAL-344 D13). */}
      <Text style={[styles.subline, text.detail, props.count > 0 ? null : styles.undrawn]}>
        {props.count > 0 ? t('usage.board.plans.capacityReading', { count: props.count }) : '\u00a0'}
      </Text>
    </View>
  );
}

/** A secondary window in one quiet line: its name and what is left of it. */
function windowNote(window: UsagePlanWindow): string {
  return `${window.label} · ${
    window.remainingFraction === null
      ? t('usage.board.plans.cellUnknown')
      : t('usage.board.plans.cellLeft', { percent: formatPlanPercent(window.remainingFraction) })
  }`;
}

/** Amount-only readings can still show a figure without entering percentage comparisons. */
function readCapacityAmounts(account: UsagePlanAccount, window: UsagePlanWindow | null) {
  const amountWindows = account.windows.flatMap((entry) => {
    const amount = formatConnectedServiceQuotaAllowance(entry.reportedAmount);
    return amount == null ? [] : [{ window: entry, amount }];
  });
  const figure = window ? amountWindows.find((entry) => entry.window === window) : amountWindows[0];
  return { amountWindows, figure };
}

function CapacityCell(
  props: Readonly<{
    cell: Cell;
    name: UsagePlanAccountName;
    nowMs: number;
    /** Under a segment of the pooled bar: the bar is drawn above it by the pooled track. */
    pooled?: boolean;
    /** One row of the list under a narrow pooled bar: the account and its note at the start, its figure at the end. */
    listed?: boolean;
    /** Its run wraps: the cell takes this column instead of an equal share of one line. */
    columnWidth?: number;
    staleSaidOnce?: boolean;
    /** Every account shown reported no allowance and the line above says so once: the cell is its name and its place. */
    unreportedSaidOnce?: boolean;
    /** The only account: the headline above already says its figure and reset, so the cell keeps its bar and name. */
    lone?: boolean;
    testID: string;
  }>,
) {
  const { cell, nowMs } = props;
  const text = usePlanText();
  const fillOf = useCapacityFill();
  const window = cell.window ?? cell.account.headline;
  const tone = capacityTone(window, cell.quotaBlocked);
  const { amountWindows, figure } = readCapacityAmounts(cell.account, window);
  // An amount-only tile has one figure. The values disclosure keeps its other reported windows.
  const secondaryAmounts = window ? amountWindows
    .filter((entry) => entry !== figure || props.lone)
    .map((entry) => `${entry.window.label} · ${entry.amount}`) : [];
  const otherWindows = cell.account.windows.filter((other) => other !== window
    && !amountWindows.some((entry) => entry.window === other));
  const remaining = window?.remainingFraction ?? null;
  const resetPhrase = window?.resetAtMs == null ? null : formatPlanResetPhrase(window.resetAtMs, nowMs);
  const countdown =
    window?.resetAtMs != null
      ? formatPlanCountdown(window.resetAtMs, nowMs)
      : null;
  // Only a state that changes what the viewer can do speaks under the segment (excluded, stale, used
  // up); the ordinary reset is the headline's job (lab ucap/wgusage-CD: one figure, one plan label).
  const staleDetail =
    cell.excluded === null && cell.account.stale && cell.account.observedAtMs !== null && !props.staleSaidOnce
      ? t('usage.board.plans.cellStale', {
          time: formatMoment(cell.account.observedAtMs, nowMs),
        })
      : null;
  // An older reading keeps its freshness note and the last observed amount.
  const comesBack = countdown ?? (window?.resetAtMs === null ? t('usage.board.plans.resetNotGiven') : null);
  const usedUpDetail = cell.excluded === null && staleDetail === null && cell.quotaExhausted && comesBack
    ? `${t('usage.board.plans.cellUsedUp')} · ${comesBack}`
    : null;
  // An account that answered with no comparable window (a mailbox, a service without an allowance) says
  // so; an unwitnessed amount has no figure.
  // A `not_loaded` placeholder is not an answer: only an observed empty result gets the negative caption.
  const current = cell.account.read?.current;
  const noAllowance = remaining === null && !figure && current != null && wasConnectedServiceQuotaObserved(current);
  // A record with no observation (never read, not in flight) says so in the cell; the page header owns
  // "still reading", and no date is invented for it.
  const unread = !isUsagePlanAccountDrawn(cell.account) && cell.account.state.status !== 'pending' && !noAllowance;
  const statusDetail = cell.excluded ?? staleDetail ?? usedUpDetail
    ?? (noAllowance ? t('usage.board.plans.cellNoAllowance') : unread ? t('usage.board.plans.paceNotLoaded') : null);
  const sharedWindow = cell.account.source === null ? window : null;
  const detail = [sharedWindow?.label, sharedWindow && usedUpDetail === null ? resetPhrase : null,
    statusDetail, ...secondaryAmounts].filter(Boolean).join(' · ') || null;
  // A percent-only reading (a percentage and a reset, no absolute used or limit) says what it is: "92% left".
  const percentLeft = remaining === null ? null : t('usage.board.plans.cellLeft', { percent: formatPlanPercent(remaining) });
  const value = figure?.amount ?? percentLeft;
  // A figure beside a caption that names another window names its own the same way ("Weekly · 64 of 100 left"):
  // a bare figure over "5-hour · 38 of 100 left" reads as the 5-hour's.
  const shownValue = figure && (secondaryAmounts.length > 0 && !props.lone || !window && amountWindows.length > 1)
    ? `${figure.window.label} · ${figure.amount}`
    : value;
  const valueInk = shownValue === null ? null : (
    <Text
      style={[
        styles.cellValue,
        text.title,
        remaining === null ? styles.cellValueUnknown : null,
        tone === 'warning' ? styles.warning : null,
      ]}
      numberOfLines={1}
    >
      {shownValue}
    </Text>
  );
  const valueText = remaining === null || !window ? valueInk : <ChartDatum testID={`${props.testID}.datum`}
    datum={{ keyboard: false, label: `${props.name.title} · ${window.label}`, value: figure?.amount ?? formatHappierDataExactShare(remaining, getAppFormattingLocale()),
      subtitle: [resetPhrase,
        ...otherWindows.map(other => windowNote(other))].filter(Boolean).join(' · ') }}>{valueInk}</ChartDatum>;
  const detailLine = detail === null && props.listed ? null : (
    <Text
      style={[
        styles.cellDetail,
        text.detail,
        props.pooled ? null : { minHeight: text.detail.lineHeight },
        usedUpDetail !== null && tone === 'warning' ? styles.warning : null,
      ]}
      // A narrow segment wraps its note ("last read 07:31") rather than cutting the time off.
      numberOfLines={2}
    >
      {detail}
    </Text>
  );
  // A left-out account says why in words on its caption line; an unnumbered badge would only repeat it.
  const rank = cell.rank !== null ? <UsagePlanRank rank={cell.rank} selected={cell.selected} /> : null;
  // A full allowance is its bar and name: a figure appears only below full, where it tells the accounts apart (82C B5).
  const figureShown = sharedWindow || props.lone || remaining !== 1 || secondaryAmounts.length > 0 ? valueText : null;
  // A cell with no figure says its one short qualifier ("no allowance reported") where its neighbours say their figure
  // ("On-demand spend · No allowance"), so every cell in a row is bar, figure-or-qualifier, name (82F F6).
  const qualifierAsFigure = !props.lone && !props.listed && figureShown === null && valueText === null
    && cell.excluded === null && staleDetail === null && usedUpDetail === null && statusDetail !== null && secondaryAmounts.length === 0;
  // The line above already says the one thing every cell would: no bar's room, no figure's line and no caption are
  // kept for it (an empty stat gets no slot), so the cell is the account and its place in the order.
  const nameOnly = props.unreportedSaidOnce === true && noAllowance && !props.lone;
  return (
    <View
      testID={props.testID}
      // Every cell sits in a meter list (the bar, the pooled bar, the listed accounts): it is that list's item.
      role="listitem"
      style={[
        styles.cell,
        // A listed row stacks in a column: it takes its content's height (a "used up" note under the name),
        // never an equal share of the list that lets the note run into the next row.
        props.listed ? styles.cellListed : null,
        props.columnWidth === undefined ? null : { flexGrow: 0, flexShrink: 0, flexBasis: props.columnWidth },
      ]}
      accessibilityLabel={[
        props.name.primaryLabel ?? props.name.title,
        props.name.qualifier,
        // The badge's place and the one in use are spoken: the pool's order lives on its cells (82C B5).
        cell.rank !== null ? t('usage.board.plans.queuePlace', { place: cell.rank }) : null,
        cell.selected ? t('usage.board.plans.usedFirstInUse') : null,
        window?.label ?? figure?.window.label,
        value,
        resetPhrase,
        statusDetail,
        ...secondaryAmounts,
        // Every other window stays readable here and in Projections; none is stacked into the bar.
        ...otherWindows.map((other) => windowNote(other)),
      ]
        .filter(Boolean)
        .join(', ')}
    >
      {/* The bar leads (lab `ucap`): side by side the cells read as one all-accounts bar. */}
      {/* Every cell in a row keeps one anatomy (82F F6): an account with no reading keeps its bar's room, empty, so its
          figure and name sit on the same lines as its neighbours'; no track is drawn for a width nobody reported. */}
      {props.pooled || nameOnly ? null : remaining === null ? <View style={styles.meterRoom} testID={`${props.testID}.meterRoom`} />
        : <CapacityMeter window={window} fillColor={fillOf(cell.account)}
          stale={cell.account.stale} testID={`${props.testID}.meter`} />}
      {nameOnly ? (
        <View style={styles.cellHead}>
          <View style={styles.cellIdentity}><UsagePlanIdentity name={props.name} compact column /></View>
          {rank}
        </View>
      ) : props.listed ? (
        <View style={styles.listedRow}>
          <View style={styles.listedIdentity}>
            <View style={styles.cellIdentity}><UsagePlanIdentity name={props.name} compact column /></View>
            {(!props.lone || secondaryAmounts.length > 0) ? detailLine : null}
          </View>
          {/* The order badge rides with the figure at the row's end, never against the name (acceptance 11-21 #4). */}
          {props.lone ? rank : <View style={styles.cellHead}>{figureShown}{rank}</View>}
        </View>
      ) : (
        <>
          {/* The figure and the order badge share the cell's first line (lab p2pool A1: "69% ①"), so the name and the
              address under it keep the whole width (acceptance 11-21 #4). */}
          {/* A full cell keeps its figure's line, so the names in one row stay on one line. */}
          {/* The badge follows the figure it ranks ("69% ①"), never the far end of a wide cell (C93-15). */}
          {/* Beside metered neighbours an unreported cell says its state in the figure's place, as a sentence that wraps
              rather than "no allowance report…" (C93-10, C93-14); its badge then rides with the name, as when the line
              above says the state once (C93-15). */}
          {props.lone ? null : <View style={[styles.cellHead, { minHeight: text.title.lineHeight }]}>
            {figureShown ?? (qualifierAsFigure && statusDetail !== null
              ? <Text style={[styles.cellDetail, text.detail, styles.cellQualifier]}>
                {`${statusDetail.charAt(0).toLocaleUpperCase()}${statusDetail.slice(1)}`}</Text>
              : null)}{qualifierAsFigure ? null : rank}</View>}
          {/* The only account is named by the headline above the bar (lab p2pool A6: "Max 20× 36% left · resets"),
              so the bar is never followed by a name that reads as a second fact (review 77B V16). */}
          {/* In the cell's column the badge keeps its own size, never the column's width (VISUAL-344 D14). */}
          {props.lone ? rank === null ? null : <View style={styles.cellHead}>{rank}</View> : (
            <View style={styles.cellHead}>
              <View style={styles.cellIdentity}><UsagePlanIdentity name={props.name} compact column /></View>
              {qualifierAsFigure ? rank : null}
            </View>
          )}
          {/* The caption's line is held for every account from the first frame, the one that never answers
              included: "last read" or "used up" arrives into it, and settling never resizes the bar. Under the
              pooled bar a label is its figure and plan (lab `d2top-A`); only a state that changes what the viewer
              can do takes a line there. */}
          {(props.lone && secondaryAmounts.length === 0) || (props.pooled || props.staleSaidOnce) && detail === null ? null
            : qualifierAsFigure ? <View style={{ minHeight: text.detail.lineHeight }} /> : detailLine}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  valuesToggle: { alignSelf: 'flex-start' },
  body: { gap: 18 },
  hero: { gap: theme.space.s2 },
  nextMeter: { alignSelf: 'stretch' },
  // The words beside the figure sit on its last line, as a baseline would: the figure is wrapped (its exact-value
  // datum), so a row baseline resolved to the wrapper's top and floated the caption (acceptance 11-22 #24).
  heroLine: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    flexWrap: 'wrap',
    columnGap: theme.space.s10,
  },
  heroReading: { justifyContent: 'center' },
  nextStep: { alignItems: 'flex-start', paddingTop: theme.space.s4 },
  heroUnit: {
    ...Typography.default(),
    color: theme.colors.text.secondary,
    flexShrink: 1,
  },
  subline: {
    ...Typography.default(),
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
  },
  // The gap keeps one cell's account name clear of the next cell's mark; the bars still read as one row.
  bar: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s12, rowGap: theme.space.s12 },
  run: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s12, rowGap: theme.space.s12, minWidth: 0 },
  // A pool is a nested surface: it keeps the gap its own cells keep from each other, so the bars and figures sit
  // inside its outline with air, never against it.
  pool: {
    gap: theme.space.s8,
    minWidth: 0,
    borderRadius: theme.borderRadius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.default,
    padding: theme.space.s12,
  },
  poolAlone: { gap: theme.space.s8, minWidth: 0 },
  poolLabel: { ...Typography.default('semiBold'), color: theme.colors.text.secondary },
  cell: { flex: 1, minWidth: 0, gap: theme.space.s6 },
  cellListed: { flexGrow: 0, flexShrink: 0, flexBasis: 'auto' },
  meterRoom: { height: CAPACITY_METER_HEIGHT },
  cellHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
    minWidth: 0,
  },
  cellIdentity: { flexShrink: 1, minWidth: 0 },
  // The only account's name leads the line under its figure, its reset beside it.
  heroMeta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s8, rowGap: theme.space.s2 },
  cellQualifier: { flexShrink: 1, minWidth: 0 },
  // A phone's list (under the pooled bar, or in place of the per-account grid): a row per account, its figure at the end.
  list: { gap: theme.space.s16 },
  listedRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', columnGap: theme.space.s12 },
  listedIdentity: { flex: 1, minWidth: 0, gap: theme.space.s2 },
  cellValue: {
    ...Typography.default('semiBold'),
    color: theme.colors.text.primary,
    fontVariant: ['tabular-nums'],
  },
  cellValueUnknown: {
    ...Typography.default(),
    color: theme.colors.text.tertiary,
  },
  cellDetail: {
    ...Typography.default(),
    color: theme.colors.text.tertiary,
    fontVariant: ['tabular-nums'],
  },
  // The pooled bar: its runs sit side by side (wrapping only when segments would become slivers), each run's
  // segments touch at a hairline gap so they read as one bar, and its labels share the segments' columns.
  pooledBar: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s4, rowGap: theme.space.s12 },
  pooledRun: { flexBasis: 0, gap: theme.space.s8 },
  pooledTrack: { flexDirection: 'row', gap: theme.space.s4 },
  // A pool's members share one outline around their segments, as in the lab; the labels stay outside it.
  pooledTrackPool: {
    borderRadius: theme.borderRadius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.default,
    padding: theme.space.s2,
    margin: -theme.space.s2 - StyleSheet.hairlineWidth,
  },
  pooledSegment: { flex: 1, minWidth: 0 },
  pooledLabels: { flexDirection: 'row', gap: theme.space.s4 },
  warning: { color: theme.colors.state.warning.textForeground },
  undrawn: { opacity: 0 },
  // A Limits row's figure and reset share one right-aligned column down the list.
  limitsCell: { textAlign: 'right', fontVariant: ['tabular-nums'] },
  // The figure a person compares is ink; when the plan starts over stays quiet.
  limitsFigure: { color: theme.colors.text.primary },
  limitsReset: { color: theme.colors.text.secondary },
  limitsMore: { color: theme.colors.text.secondary, marginTop: theme.space.s4 },
}));
