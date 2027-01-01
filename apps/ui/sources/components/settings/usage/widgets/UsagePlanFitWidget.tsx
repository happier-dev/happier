import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';
import { ChartDatum, formatHappierDataExactShare, formatHappierDataExactValue, HappierDataMetric, HappierMetadata } from '@happier-dev/plugin-ui/presentation';
import { useWidgetFrameBodyCaption } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { Text } from '@/components/ui/text/Text';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { Typography } from '@/constants/Typography';
import { formatUsageCost } from '@/utils/format/usageNumbers';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter, formatWithCachedNumberFormatter, getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import { useConnectedMetadataCatalog } from '@/hooks/server/connectedServices/useConnectedMetadataCatalog';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { projectProviderAccountSubscriptionMonetaryFacts } from '@happier-dev/protocol/connect/accountSubscription';
import { readConnectedSubscriptionMonthlyPriceV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { isConnectedPresentationCatalogUsableV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationSchemasV1';
import type { UsagePlanInsights } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { usageSeriesColor } from '../usageAccent';
import { UsageBodyReading, UsagePageDependencyNoticeContext, usageDimensionLabel, useUsagePluginTheme, type UsageBodyProps } from './usageBodyKit';
import { WidgetFrameInstanceIdContext } from '@/components/widgets/frame/widgetFrameDemand';
import { isUsagePlanAccountFirstReading, projectUsagePlanFitRows, readUsagePlanFitAccountInsight, readUsagePlanFitVerdict, summarizeUsagePlanFit, USAGE_PLAN_FIT_ZONES, usagePlanFitHasOnlyPriceDisclosure, type UsagePlanAccount, type UsagePlanFit, type UsagePlanFitRow } from './plans/usagePlansModel';
import { readUsagePersonalPaceTarget } from './plans/usagePacingTarget';
import { UsageBillingButton, UsageSubscriptionPriceEditor } from './plans/UsagePlanActions';
import {
  useUsagePlans,
  type UsagePlanAccountName,
} from './plans/useUsagePlans';
import {
  formatPlanPercent,
  planPaceReasonText,
  UsagePlanIdentity,
  UsagePlanAccountStates,
  UsagePlanSectionHead,
  UsagePlansNothingRead,
  usePlanText,
  UsagePlanDisclosure,
} from './plans/UsagePlanParts';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { UsagePooledValueDetails } from './plans/UsagePooledValueDetails';
import { useUsageDisclosureCommand } from './usageMountedControls';

/**
 * What each plan costs and how it ends, from the connected-account producer's own facts: paid versus
 * dated list price, renewal or ending, what the current pace leaves unused, and how the plan's ended
 * windows actually finished. The shared query owner also supplies qualified weather, model-meter
 * headroom, recorded-reset prices and recorded weeks. Unsupported account value remains explicit.
 */
export function UsagePlanFitWidget(props: UsageBodyProps) {
  const { projection, nameOf, nowMs } = useUsagePlans(props.slice, props.model.refresh);
  const text = usePlanText();
  // A tile keeps every plan's facts on two lines and says the unrecorded comparisons once.
  const tile = useWidgetPresentation()?.size === 'small';
  // The viewer's own advice target, as echoed by the same allowance read; never a default.
  const target = readUsagePersonalPaceTarget(props.slice.quota?.[0]?.targets ?? []);
  useWidgetFrameBodyCaption(t('usage.board.plans.planFitCaption'));
  const [caveatsOpen, setCaveatsOpen] = React.useState(false);
  const planFitGaps = readPlanFitGaps(props.slice.planInsights);
  // Why plan value can't be worked out is a mechanism, not a plan fact: on the Usage page it is said once under the
  // header's Details, naming this card (82F F7); off the page the card keeps its own line.
  const registerDependency = React.useContext(UsagePageDependencyNoticeContext);
  const cardId = React.useContext(WidgetFrameInstanceIdContext);
  const attributionInDetails = planFitGaps.attribution && registerDependency !== null;
  React.useLayoutEffect(() => attributionInDetails ? registerDependency?.('planValueUnattributed', cardId) : undefined,
    [attributionInDetails, registerDependency, cardId]);
  const pooledValueDetails = projection.pools.length > 0
    ? <UsagePooledValueDetails value={props.slice.planInsights?.pooledUnusedValue} testID={`${props.testID}.pooledValueDetails`} />
    : null;
  if (projection.accounts.length === 0) {
    return (
      <View style={styles.body}>
        <UsagePlansNothingRead
          testID={`${props.testID}.none`}
          replacesContent={props.slice.planInsights?.recordedWeek.status !== 'available'}
          slice={props.slice}
          noPlansConnected={projection.noPlansConnected}
          promise={t('usage.board.plans.planFitNoneConnected')}
          onRetry={props.model.refresh}
        />
        {props.slice.planInsights?.recordedWeek.status === 'available'
          ? <RecordedWeek value={props.slice.planInsights.recordedWeek} compact={tile} testID={`${props.testID}.recordedWeek`} /> : null}
        {pooledValueDetails}
      </View>
    );
  }
  // The rows are revealed together once every first read has answered: added one at a time, a first visit stepped the
  // page down ten times (R6 #7: 116 → 567 over 11 s). The placeholder holds space for those rows while settled
  // failures remain visible. A re-read of a drawn account keeps its row.
  if (projection.accounts.some(isUsagePlanAccountFirstReading)) {
    return <View style={styles.body}>
      <UsageBodyReading testID={`${props.testID}.reading`} shape={{ kind: 'meters', rows: projection.accounts.length }}
        waitingOn={{ slice: props.slice, sources: ['quota'] }} />
      <UsagePlanAccountStates accounts={projection.accounts} nameOf={nameOf} slice={props.slice}
        onRetry={props.model.refresh} testID={`${props.testID}.state`} pendingInHeadline />
    </View>;
  }
  // Quota comparisons use the observed plans; an accepted empty account can still have a monthly price.
  const drawn = projection.readAccounts;
  const rows = projectUsagePlanFitRows(projection.accounts);
  const noPriceOnce = usagePlanFitHasOnlyPriceDisclosure(drawn, props.slice.planInsights);
  // Rows with no ended window yet say so once under the list, not on every row (sweep 1110 item 19).
  const noneEndedOnce = drawn.filter((account) => account.read?.current
    && summarizeUsagePlanFit(account, target).reason === 'none_ended').length > 1;
  // While no plan has a price, an ended window or known terms, every row would say only that it has nothing yet:
  // the widget says it once and keeps the plans (price editor, billing) one press away (acceptance 11-18 #7).
  const nothingYet = noPriceOnce && drawn.every((account) => summarizeUsagePlanFit(account, target).observed === 0 && !isPlanRenewalKnown(account));
  // The one line names why there is nothing to compare: ended windows not loaded or unavailable, else none ended yet.
  const sharedFitReason = nothingYet
    ? drawn.map((account) => summarizeUsagePlanFit(account, target).reason)
      .find((reason) => reason !== 'none_ended') ?? 'none_ended'
    : noneEndedOnce ? 'none_ended' : null;
  // A gap more readings cure is one quiet promise; attribution says what it needs. (No price anywhere collapses the
  // widget to its one line below, so it is never a caveat here.)
  const caveats = [noneEndedOnce ? t('usage.board.plans.fitNoneEndedOnce') : null,
    planFitGaps.attribution && !attributionInDetails ? t('usage.board.plans.attributionNote') : null,
    planFitGaps.history ? t('usage.board.plans.moreDetailLater') : null].filter((line): line is string => line !== null);
  const planRows = <PlanFitRows rows={rows} nameOf={nameOf} nowMs={nowMs} target={target} compact={tile}
    serverId={props.serverId} planInsights={props.slice.planInsights}
    noPriceSaidOnce={noPriceOnce} sharedFitReason={sharedFitReason} testID={`${props.testID}.plan`} />;
  // The recorded week and the pace target do not depend on plan prices or ended windows: every state keeps them.
  const recordedWeek = props.slice.planInsights?.recordedWeek.status === 'available'
    ? <RecordedWeek value={props.slice.planInsights.recordedWeek} compact={tile} testID={`${props.testID}.recordedWeek`} /> : null;
  // The pace these rows are read against is set here: the one route from a plan's value to its target.
  // A quiet link under the rows, like the planner's export (lab p2fit): a settings row with a glyph and a chevron read as
  // a second list inside the card (review 77B V15).
  const paceTargetLink = tile ? null : <UsagePlanFitPaceTargetLink testID={`${props.testID}.paceTarget`} />;
  // Plan fit answers "what does each plan cost"; while no plan has a price, a row per plan only repeats that it has
  // none (nine rows on a pooled Account, and again on Costs). The widget says so once and keeps every plan, with its
  // ended windows and its price editor, one press away (acceptance 11-21 #3).
  // The card is then its one line (82B Costs #1): the line itself opens the plans, their price editors and the pace
  // target, so nothing else stands at rest under it.
  if (nothingYet || noPriceOnce) {
    return (
      <View style={styles.body} testID={`${props.testID}.planFit`}>
        {/* With no price anywhere the line is the price editor's entry, named as the control it is; the explainer went
            (ruling 1204 22:18Z: controls stay as one line, the sentence goes). */}
        <UsagePlanDisclosure testID={`${props.testID}.plans`} dependency={nothingYet}
          title={nothingYet ? t(sharedFitReason === 'not_loaded' ? 'usage.board.plans.pastCyclesNotLoaded'
            : sharedFitReason === 'unavailable' ? 'usage.board.plans.pastCyclesUnavailable' : 'usage.board.plans.fitNoneEndedOnce')
            : t('usage.board.plans.planPricesAdd')}>
          {nothingYet ? <Text style={[styles.note, text.detail]}>{t('usage.board.plans.fitNoneEndedReason')}</Text> : null}
          {planRows}
          {paceTargetLink}
        </UsagePlanDisclosure>
        {recordedWeek}
        {pooledValueDetails}
        <UsagePlanAccountStates accounts={projection.accounts} nameOf={nameOf} slice={props.slice}
          onRetry={props.model.refresh} testID={`${props.testID}.state`} promise={t('usage.board.plans.planFitNoneConnected')} />
      </View>
    );
  }
  return (
    <View style={styles.body} testID={`${props.testID}.planFit`}>
      {rows.length > 0 ? planRows : null}
      {/* The list's caveats are one quiet line: the first, with the rest one press away, never a run-on line plus
          a sentence (USAGE-ACCEPT #7). */}
      {caveats.length > 0 ? (
        <UsagePlanFitCaveatLine testID={`${props.testID}.once`} caveats={caveats} expanded={caveatsOpen}
          onToggle={() => setCaveatsOpen(open => !open)} />
      ) : null}
      {recordedWeek}
      {pooledValueDetails}
      <UsagePlanAccountStates accounts={projection.accounts} nameOf={nameOf} slice={props.slice}
        onRetry={props.model.refresh} testID={`${props.testID}.state`} replacesContent={rows.length === 0}
        showStandaloneUnreadCount
        promise={rows.length === 0 && caveats.length > 0 ? undefined : t('usage.board.plans.planFitNoneConnected')} />
      {paceTargetLink}
    </View>
  );
}

function UsagePlanFitPaceTargetLink({ testID }: Readonly<{ testID: string }>) {
  const router = useRouter();
  const title = t('usage.board.plans.paceTargetLink');
  const label = t('usage.board.plans.paceTargetLinkSubtitle');
  const open = () => router.push(SETTINGS_ROUTES.sessionProviderLimits as Parameters<typeof router.push>[0]);
  useCurrentUiContextLocalCommands([{ key: 'paceTarget', title, invoke: open }]);
  return <View style={styles.paceTarget}>
    <TextLinkButton testID={testID} tone="quiet" size="meta" label={label}
      accessibilityLabel={`${title}: ${label}`} onPress={open} />
  </View>;
}

function UsagePlanFitCaveatLine({ testID, caveats, expanded, onToggle }: Readonly<{
  testID: string;
  caveats: readonly string[];
  expanded: boolean;
  onToggle: () => void;
}>) {
  const hasDetails = caveats.length > 1;
  const detailsLabel = t('common.details');
  useUsageDisclosureCommand(detailsLabel, expanded, onToggle, hasDetails);
  return <SurfaceFreshnessLine testID={testID} tone="neutral" glyph="info"
    reason={expanded ? caveats.join('\n') : caveats[0]!}
    {...(hasDetails ? { action: { label: expanded ? t('usage.showLess') : detailsLabel,
      testID: `${testID}.detail`, onPress: onToggle } } : {})} />;
}

/** The plan says when it renews or ends. */
function isPlanRenewalKnown(account: UsagePlanAccount): boolean {
  const subscription = account.subscription;
  return subscription?.status === 'subscribed' && subscription.currentPeriodEndAtMs !== undefined && subscription.renewal !== 'unknown';
}

function PlanFitRows({ rows, nameOf, planInsights, testID, ...rowProps }: Readonly<{
  rows: readonly UsagePlanFitRow[];
  nameOf(account: UsagePlanAccount): UsagePlanAccountName;
  planInsights?: UsagePlanInsights;
  testID: string;
  nowMs: number;
  target: number | null;
  compact: boolean;
  serverId: string;
  noPriceSaidOnce: boolean;
  sharedFitReason: UsagePlanFit['reason'];
}>) {
  return (
    <View style={styles.rows} accessibilityRole="list">
      {rows.map(({ kind, account }) => kind === 'price' ? (
        <PlanPriceOnlyRow key={account.key} account={account} name={nameOf(account)}
          serverId={rowProps.serverId} testID={`${testID}.${account.accountId}`} />
      ) : <PlanRow key={account.key} {...rowProps} account={account} name={nameOf(account)}
        insights={readUsagePlanFitAccountInsight(account, planInsights)} testID={`${testID}.${account.accountId}`} />)}
    </View>
  );
}

function PlanPriceOnlyRow(props: Readonly<{
  account: Extract<UsagePlanFitRow, { kind: 'price' }>['account'];
  name: UsagePlanAccountName;
  serverId: string;
  testID: string;
}>) {
  const text = usePlanText();
  return <View style={styles.row} testID={props.testID}>
    <UsagePlanDisclosure title={`${props.name.title}, ${t('common.details')}`} testID={`${props.testID}.details`}
      label={<><UsagePlanIdentity name={props.name} compact />
        <Text style={[styles.quiet, text.detail]}>{t('usage.board.plans.monthlyPrice')}</Text></>}>
      <PlanPriceOnlyDetails account={props.account} serverId={props.serverId} testID={props.testID} />
    </UsagePlanDisclosure>
  </View>;
}

function PlanPriceOnlyDetails({ account, serverId, testID }: Pick<React.ComponentProps<typeof PlanPriceOnlyRow>, 'account' | 'serverId' | 'testID'>) {
  const text = usePlanText();
  const viewer = useActiveServerAccountScope();
  const scope = viewer?.serverId === serverId ? viewer : null;
  // The Plans account-identity read already acquires presentation metadata for the owning Profile.
  const entered = useConnectedMetadataCatalog(scope, catalog => {
    const { presentation } = catalog;
    if (presentation.status === 'loading' && scope) return undefined;
    return isConnectedPresentationCatalogUsableV1(presentation)
      ? readConnectedSubscriptionMonthlyPriceV1(presentation, account.source.ref) ?? null : null;
  }, { enabled: false });
  if (entered === undefined) return <UsageBodyReading testID={`${testID}.priceReading`} />;
  return <View style={styles.details}>
    {entered ? <Text style={text.detail} testID={`${testID}.enteredPrice`}>
      {t('usage.board.plans.planEntered', { amount: formatUsageCost(entered.amount, entered.currency) })}
    </Text> : null}
    <UsageSubscriptionPriceEditor account={account} serverId={serverId} testID={`${testID}.priceEditor`} enteredMonthlyPrice={entered} />
  </View>;
}

function PlanRow(
  props: Readonly<{
    account: UsagePlanAccount;
    name: UsagePlanAccountName;
    nowMs: number;
    target: number | null;
    compact: boolean;
    testID: string;
    serverId: string;
    insights?: UsagePlanInsights['accounts'][number];
    /** Every row lacks a price and the list says so once; the row stays quiet about it. */
    noPriceSaidOnce?: boolean;
    /** The shared history message covers rows with this same reason. */
    sharedFitReason: UsagePlanFit['reason'];
  }>,
) {
  const { account, nowMs } = props;
  const text = usePlanText();
  const presentation = useWidgetPresentation();
  const chartTheme = useUsagePluginTheme();
  const fit = summarizeUsagePlanFit(account, props.target);
  if (!account.read?.current) {
    return <View testID={props.testID} style={styles.row}>
      <UsagePlanIdentity name={props.name} compact />
      {/* The read's state is said once under the list; the row stays calm. */}
      <Text style={[styles.quiet, text.detail]}>{t('usage.board.plans.cellUnknown')}</Text>
    </View>;
  }
  const fitWindow = fit.window?.label ?? null;
  const fitFacts = fit.observed === 0
    ? t(fit.reason === 'not_loaded' ? 'usage.board.plans.pastCyclesNotLoaded'
        : fit.reason === 'unavailable' ? 'usage.board.plans.pastCyclesUnavailable'
          : 'usage.board.plans.fitNoneEnded')
    : [
        t('usage.board.plans.fitUsedUp', { count: fit.usedUp, total: fit.observed }),
        t('usage.board.plans.fitLeftUnused', { count: fit.leftUnused, total: fit.observed }),
        fit.aboveTarget !== null && props.target !== null
          ? t('usage.board.plans.fitAboveTarget', { count: fit.aboveTarget, total: fit.observed, percent: Math.round(props.target * 100) })
          : null,
        fit.partial ? t('usage.board.plans.endedUnusedPartial') : null,
      ].filter(Boolean).join(' · ');
  const fitText = [fitWindow, fitFacts].filter(Boolean).join(' · ');
  // Today's pace in the meter's own words (lab `p2budget`): what is left beside what an even pace leaves.
  const headline = account.headline;
  const paceText = headline?.remainingFraction != null
    ? headline.pace
      ? t('usage.board.plans.fitPace', {
          window: headline.label,
          left: formatPlanPercent(headline.remainingFraction),
          even: formatPlanPercent(headline.pace.evenPaceRemainingFraction),
        })
      : `${headline.label} · ${planPaceReasonText(headline.paceUnavailable ?? 'not_derived')}`
    : null;
  const price = projectProviderAccountSubscriptionMonetaryFacts({ subscription: account.subscription, nowMs, tier: account.planLabel });
  // The person's monthly amount is displayable without provider period evidence;
  // period-qualified value/fit still comes from the monetary-facts owner above.
  const entered = account.subscription?.enteredMonthlyPrice;
  const priceText = entered
    ? t('usage.board.plans.planEntered', { amount: formatUsageCost(entered.amount, entered.currency) })
    : price.paid
    ? t('usage.board.plans.planPaid', {
        amount: formatUsageCost(price.paid.amount, price.paid.currency),
      })
    : price.list
      ? t('usage.board.plans.planList', {
          amount: formatUsageCost(price.list.amount, price.list.currency),
          date: formatWithCachedDateTimeFormatter(price.list.asOfMs, undefined, {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
          }),
        })
      : t('usage.board.plans.planNoPrice');
  const subscription = account.subscription;
  const end = subscription?.currentPeriodEndAtMs;
  const headlinePace = account.headline?.pace ?? null;
  const unused =
    headlinePace &&
    account.headline?.resetAtMs != null &&
    end !== undefined &&
    account.headline.resetAtMs === end
      ? headlinePace.projectedRemainingFraction
      : null;
  const periodText =
    !subscription || subscription.status !== 'subscribed' || end === undefined
      ? t('usage.board.plans.planRenewalUnknown')
      : subscription.renewal === 'off'
        ? end <= nowMs
          ? t('usage.board.plans.planEnded', { time: formatMoment(end, nowMs) })
          : unused !== null && unused > 0
          ? t('usage.board.plans.planEndsUnused', {
              time: formatMoment(end, nowMs),
              percent: formatPlanPercent(unused),
            })
          : t('usage.board.plans.planEnds', {
              time: formatMoment(end, nowMs),
            })
        : subscription.renewal === 'on'
          ? t('usage.board.plans.planRenews', {
              time: formatMoment(end, nowMs),
            })
          : t('usage.board.plans.planRenewalUnknown');
  const ending = subscription?.renewal === 'off';
  // One row per plan (lab p2sheet-D "Plan value"): who, the one figure, a verdict, and one quiet line;
  // the rest (pace, value basis, weather, headroom, billing, your price) waits behind Details.
  const value = props.insights?.value;
  const multiple = value?.status === 'available' && value.priceMultiple.status === 'available' ? value.priceMultiple.multiple : null;
  const known = Boolean(entered || price.paid || price.list);
  const shownMultiple = multiple === null ? undefined : formatWithCachedNumberFormatter(multiple, undefined, { maximumFractionDigits: 1 });
  const selectedPrice = entered ?? price.paid ?? price.list;
  // The row's end holds one short figure ("4×", "$17.00"); what kind of price it is joins the line under the name,
  // so a dated list price never squeezes the name to a sliver on a phone (review 77B V3).
  const amountText = selectedPrice ? formatUsageCost(selectedPrice.amount, selectedPrice.currency) : null;
  const keyFact = shownMultiple !== undefined ? `${shownMultiple}×` : known ? amountText : null;
  const priceLabel = entered ? t('usage.board.plans.planEnteredBasis')
    : price.paid ? t('usage.board.plans.planPaidBasis')
      : price.list ? t('usage.board.plans.planListBasis', { date: formatWithCachedDateTimeFormatter(price.list.asOfMs,
        undefined, { day: 'numeric', month: 'short', year: 'numeric' }) }) : null;
  const priceBasis = multiple === null ? priceLabel : null;
  const exactPrice = selectedPrice ? formatHappierDataExactValue(selectedPrice.amount, getAppFormattingLocale()) : null;
  const exactFigure = multiple !== null ? `${formatHappierDataExactValue(multiple, getAppFormattingLocale())}×`
    : selectedPrice && exactPrice && !(amountText ?? '').includes(exactPrice) ? `${selectedPrice.currency} ${exactPrice}` : null;
  const wide = !props.compact && (presentation?.geometry?.width ?? 0) >= FIT_ONE_LINE_FROM_PX;
  const figure = keyFact === null ? null : (
    <Text style={[styles.price, wide ? styles.priceWide : null, text.title]} numberOfLines={1}>
      {keyFact}
    </Text>
  );
  // The verdict reads the drawn peaks ("Right size · capped 2 of 10 weeks"); every counted window stays in Details.
  const fitVerdict = readUsagePlanFitVerdict(fit.peaks);
  const verdict = planFitVerdictText(fit, fitVerdict);
  const renewalKnown = isPlanRenewalKnown(account);
  // An unknown value is a quiet reason right under the plan's name, never a lone dash at the far edge.
  const secondary = [
    keyFact === null && !props.noPriceSaidOnce ? t('usage.board.plans.planNoPriceShort') : priceBasis,
    renewalKnown ? periodText : null,
    verdict || fit.reason === props.sharedFitReason ? null : fitText,
  ].filter(Boolean).join(' · ');
  const figureNode = exactFigure !== null ? <ChartDatum testID={`${props.testID}.figure`}
    datum={{ keyboard: false, label: props.name.title, value: exactFigure, subtitle: [priceText, periodText, fitText].join(' · ') }}>{figure}</ChartDatum> : figure;
  const identity = <UsagePlanIdentity name={props.name} compact />;
  // Wide: who, the peaks and the verdict on one line (lab `p2fit`), the price's quiet line under the name. Narrower the
  // peaks and the verdict stand under them.
  const fitTrack = verdict === null ? null : <>
    <PlanFitTrack peaks={fit.peaks} wide={wide} testID={`${props.testID}.peaks`} />
    <Text style={[styles.verdict, wide ? styles.verdictWide : null, text.detail,
      // A plan with more room than it needs is worth a look, one far too big is money lost (lab `p2fit`); one that ends anyway is neither.
      ending ? null : fitVerdict?.size === 'too_big' ? styles.danger : fitVerdict?.size === 'roomy' ? styles.warning : null]} testID={`${props.testID}.fit`}
      accessibilityLabel={`${t('usage.board.plans.fitTitle')}: ${verdict} · ${fitText}`}>
      {[fit.weekly ? null : fitWindow, verdict].filter(Boolean).join(' · ')}
    </Text>
  </>;
  const secondaryLine = secondary === '' ? null : (
    <Text
      testID={fit.observed === 0 ? `${props.testID}.fit.insufficient` : `${props.testID}.terms`}
      accessibilityLabel={fit.observed === 0 ? `${t('usage.board.plans.fitTitle')}: ${fitText}` : undefined}
      style={[styles.secondary, text.detail, ending ? styles.warning : null]}
      // A tile keeps two lines; the full view wraps whole, so the verdict is never cut after the price's basis.
      numberOfLines={props.compact ? 2 : undefined}
    >
      {secondary}
    </Text>
  );
  return (
    <View
      testID={props.testID}
      style={styles.row}
    >
      {/* The plan row itself opens its exact values and details at every widget size. */}
        <UsagePlanDisclosure loadExactHistory title={`${props.name.title}, ${t('usage.board.charts.showValues')}`} testID={`${props.testID}.details`}
          meta={[multiple !== null || keyFact === null ? priceText : null, periodText, paceText, verdict].filter(Boolean).join(', ')}
          label={wide && fitTrack ? <View style={styles.oneLine}><View style={styles.who}>{identity}{secondaryLine}</View>{fitTrack}</View>
            : <>{identity}{secondaryLine}{fitTrack}</>} trailing={keyFact === null ? null : (
            <HappierDataMetric testID={`${props.testID}.metric`} theme={chartTheme} label={t('usage.board.plans.planValueTitle')}
              value={shownMultiple === undefined ? priceText : t('usage.board.plans.planValueMultiple', { multiple: shownMultiple })}>
              {figureNode}
            </HappierDataMetric>
          )}>
          <View style={styles.details}>
            {/* What the row above doesn't already say: its price and renewal are there, so they return here only when
                the row leads with the multiple, hides precision, or had nothing to say. */}
            <PlanFacts insights={props.insights} testID={props.testID} facts={[
              ...(multiple !== null && priceLabel && amountText ? [{ label: priceLabel, value: amountText }]
                : exactFigure !== null && priceLabel ? [{ label: priceLabel, value: exactFigure }] : []),
              ...(known ? [] : [{ label: priceText, value: '' }]),
              ...(renewalKnown ? [] : [{ label: periodText, value: '' }]),
              ...(headline?.remainingFraction != null ? [{ label: headline.label, accessibilityLabel: paceText ?? undefined,
                value: [t('usage.board.plans.cellLeft', { percent: formatPlanPercent(headline.remainingFraction) }),
                  headline.pace ? t(headline.remainingFraction >= headline.pace.evenPaceRemainingFraction
                    ? 'usage.board.plans.paceWithin' : 'usage.board.plans.paceFaster')
                    : planPaceReasonText(headline.paceUnavailable ?? 'not_derived')].join(' · ') }] : []),
              { label: [t('usage.board.plans.fitTitle'), fitWindow].filter(Boolean).join(' · '), value: fitFacts },
            ]} />
            {account.source ? <View style={styles.actions}>
              <UsageBillingButton account={{ ...account, source: account.source }} serverId={props.serverId} testID={`${props.testID}.billing`} />
              <UsageSubscriptionPriceEditor account={{ ...account, source: account.source }} serverId={props.serverId}
                testID={`${props.testID}.priceEditor`} />
            </View> : null}
          </View>
        </UsagePlanDisclosure>
    </View>
  );
}

/** From this width a plan's name, its peaks and its verdict share one line: half a wide page's card has it (lab `p2fit`). */
const FIT_ONE_LINE_FROM_PX = 600;

const planFitPercent = (fraction: number) => Math.min(100, Math.ceil(fraction * 100 - 1e-6));

/** "Right size · capped 2 of 10 weeks", "Roomy · never above 45%", "Too big · peak 10%": the advice, then the fact it rests on. */
function planFitVerdictText(fit: UsagePlanFit, verdict: ReturnType<typeof readUsagePlanFitVerdict>): string | null {
  if (!verdict) return null;
  const percent = `${planFitPercent(verdict.peak)}%`;
  const fact = verdict.usedUp > 0
    ? fit.weekly ? t('usage.board.plans.fitCappedWeeks', { count: verdict.usedUp, total: verdict.total })
      : t('usage.board.plans.fitRanOut', { count: verdict.usedUp, total: verdict.total })
    : verdict.size === 'roomy' ? t('usage.board.plans.fitNeverAbove', { percent }) : t('usage.board.plans.fitPeak', { percent });
  // Without an advice the fact opens the line, so it takes the line's capital.
  if (verdict.size === null) return fact.charAt(0).toLocaleUpperCase() + fact.slice(1);
  return [t(verdict.size === 'too_big' ? 'usage.board.plans.fitTooBig'
    : verdict.size === 'roomy' ? 'usage.board.plans.fitRoomy' : 'usage.board.plans.fitRightSize'), fact].join(' · ');
}

/** Each ended window's peak as a dot over the roomy, right and nearly full zones, the newest darkest (lab `p2fit`). */
function PlanFitTrack({ peaks, wide, testID }: Readonly<{ peaks: readonly number[]; wide: boolean; testID: string }>) {
  const { theme } = useUnistyles();
  const dot = usageSeriesColor(theme, 0);
  return (
    // The verdict beside it is the reading; the dots repeat it for the eye.
    <View style={[styles.track, wide ? styles.trackWide : null]} testID={testID} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={[styles.zone, styles.zoneRoomy, { width: `${USAGE_PLAN_FIT_ZONES.roomyBelow * 100}%` }]} />
      <View style={[styles.zone, styles.zoneRight, { width: `${(USAGE_PLAN_FIT_ZONES.fullFrom - USAGE_PLAN_FIT_ZONES.roomyBelow) * 100}%` }]} />
      <View style={[styles.zone, styles.zoneFull, { flexGrow: 1 }]} />
      {peaks.map((peak, index) => (
        <View key={index} testID={`${testID}.${index}`} style={[styles.dot, {
          left: `${Math.min(1, Math.max(0, peak)) * 100}%`,
          backgroundColor: peak >= 1 ? theme.colors.state.danger.foreground : dot,
          opacity: peaks.length === 1 ? 1 : 0.35 + 0.65 * index / (peaks.length - 1),
        }]} />
      ))}
    </View>
  );
}

/** The opened plan's facts, one label and value each; the exact readings stay one hover or a screen reader away. */
function PlanFacts(props: Readonly<{ facts: React.ComponentProps<typeof HappierMetadata>['entries'];
  insights?: UsagePlanInsights['accounts'][number]; testID: string }>) {
  const theme = useUsagePluginTheme();
  const { testID, insights } = props;
  const exactValue = (amount: number) => formatHappierDataExactValue(amount, getAppFormattingLocale());
  const percent = (fraction: number) => formatHappierDataExactShare(fraction, getAppFormattingLocale());
  const money = (amount: number, currency: string) => `${currency} ${exactValue(amount)}`;
  const value = insights?.value.status === 'available' ? insights.value : null;
  const multiple = value?.priceMultiple.status === 'available' ? value.priceMultiple : null;
  const weather = insights?.weather.flatMap(row => row.status === 'available' ? [row] : []) ?? [];
  const headroom = insights?.modelHeadroom.flatMap(row => row.status === 'available' ? [row] : []) ?? [];
  const perReset = insights?.pricePerReset.flatMap(row => row.status === 'available' ? [row] : []) ?? [];
  const multipleText = value && (multiple ? t('usage.board.plans.planValueMultiple', { multiple: exactValue(multiple.multiple) })
    : t('usage.board.plans.insightUnavailable'));
  const partialText = value?.coverage === 'partial' ? t('usage.board.plans.planValuePartial') : null;
  const entries = [
    ...props.facts,
    ...(value ? [{ label: t('usage.board.plans.planValueTitle'), testID: `${testID}.value`,
      value: [formatUsageCost(value.amountUsd, value.currency), t('usage.board.page.basisApiEquivalent'), multipleText, partialText].filter(Boolean).join(' · '),
      accessibilityLabel: [t('usage.board.plans.planValueApiEquivalent', { amount: formatUsageCost(value.amountUsd, value.currency) }),
        multipleText, partialText].filter(Boolean).join(' · ') }] : []),
    ...weather.map(row => ({ label: `${t('usage.board.plans.weatherTitle')} · ${row.label}`, testID: `${testID}.weather.${row.meterId}`,
      value: [t('usage.board.plans.weatherResult', { percent: formatPlanPercent(row.projectedUsedFraction) }),
        t('usage.board.plans.estimatedFrom', { count: row.sampleCount })].join(' · ') })),
    ...headroom.map(row => ({ label: `${t('usage.board.plans.modelHeadroomTitle')} · ${usageDimensionLabel('model', row.modelId)}`,
      testID: `${testID}.modelHeadroom.${row.meterId}`,
      value: t('usage.board.plans.cellLeft', { percent: formatPlanPercent(row.remainingFraction) }) })),
    // The price it divides is the plan's own, stated with the plan.
    ...perReset.map(row => ({ label: `${t('usage.board.plans.pricePerResetTitle')} · ${row.label}`, testID: `${testID}.pricePerReset.${row.meterId}`,
      value: t('usage.board.plans.pricePerResetResult', { amount: formatUsageCost(row.amount, row.currency), count: row.recordedResetCount }) })),
  ];
  const exactFacts = [
    ...(value ? [{ label: t('usage.board.plans.planValueTitle'), exact: money(value.amountUsd, value.currency),
      hidden: !formatUsageCost(value.amountUsd, value.currency).includes(exactValue(value.amountUsd)) }] : []),
    ...weather.map(row => ({ label: `${t('usage.board.plans.weatherTitle')} · ${row.label}`,
      exact: `${percent(row.projectedUsedFraction)} · ${t('usage.board.plans.estimatedFrom', { count: row.sampleCount })}`,
      hidden: formatPlanPercent(row.projectedUsedFraction) !== percent(row.projectedUsedFraction) })),
    ...headroom.map(row => ({ label: `${t('usage.board.plans.modelHeadroomTitle')} · ${usageDimensionLabel('model', row.modelId)}`,
      exact: percent(row.remainingFraction), hidden: formatPlanPercent(row.remainingFraction) !== percent(row.remainingFraction) })),
    ...perReset.map(row => ({ label: `${t('usage.board.plans.pricePerResetTitle')} · ${row.label}`,
      exact: `${money(row.amount, row.currency)} · ${row.recordedResetCount} · ${money(row.priceAmount, row.currency)}`,
      hidden: !formatUsageCost(row.amount, row.currency).includes(exactValue(row.amount))
        || !formatUsageCost(row.priceAmount, row.currency).includes(exactValue(row.priceAmount)) })),
  ];
  const exactText = exactFacts.map(fact => `${fact.label}: ${fact.exact}`).join(' · ');
  const rows = <HappierMetadata theme={theme} entries={entries} />;
  if (!exactFacts.length) return rows;
  const named = <View testID={`${testID}.values.exact`} accessibilityLabel={exactText}>{rows}</View>;
  return exactFacts.some(fact => fact.hidden)
    ? <ChartDatum testID={`${testID}.values.detail`} datum={{ keyboard: false, label: t('usage.board.plans.planDetails'), value: exactText }}>{named}</ChartDatum>
    : named;
}

/** Only reasons more recorded history cures earn the "after a few weeks" promise. */
const PLAN_HISTORY_REASONS: ReadonlySet<string> = new Set(['recorded_resets_unavailable', 'recorded_activity_unavailable']);

function readPlanFitGaps(insights: UsagePlanInsights | undefined): Readonly<{ attribution: boolean; history: boolean }> {
  const accounts = insights?.accounts ?? [];
  const reasonOf = (row: { status: string; reason?: string }) => row.status === 'insufficient_basis' ? row.reason : undefined;
  const attribution = accounts.some(entry => reasonOf(entry.value) === 'account_attribution_unavailable');
  const history = accounts.some(entry => [...entry.pricePerReset, entry.value].some(row => PLAN_HISTORY_REASONS.has(reasonOf(row) ?? '')))
    || PLAN_HISTORY_REASONS.has(insights ? reasonOf(insights.recordedWeek) ?? '' : '');
  return { attribution, history };
}

function RecordedWeek(props: Readonly<{ value: UsagePlanInsights['recordedWeek']; compact: boolean; testID: string }>) {
  const text = usePlanText();
  const value = props.value;
  return <View style={styles.notRecorded}>
    <UsagePlanSectionHead title={t('usage.board.plans.recordedWeekTitle')} />
    <Text style={[styles.note, text.detail]} numberOfLines={props.compact ? 2 : undefined}
      testID={`${props.testID}${value.status === 'available' ? '' : '.insufficient'}`}>
      {value.status === 'available'
        ? [t('usage.board.plans.recordedWeekResult', { days: value.recordedActiveDays, events: value.recordedEvents }),
          value.coverage === 'partial' ? t('usage.board.plans.insightPartial') : null].filter(Boolean).join(' · ')
        : t('usage.board.plans.recordedWeekRequires')}
    </Text>
  </View>;
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: 14 },
  rows: { gap: 0 },
  row: {
    gap: theme.space.s4,
    paddingVertical: theme.space.s10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border.default,
  },
  secondary: { ...Typography.default(), color: theme.colors.text.tertiary },
  oneLine: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16, minWidth: 0 },
  who: { flex: 3, minWidth: 0 },
  verdict: { ...Typography.default(), color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
  // One width for every row's price, so that the peaks share one scale.
  priceWide: { minWidth: 64, textAlign: 'right' },
  verdictWide: { flex: 3, minWidth: 0 },
  // The inset keeps the first and the last dot whole at 0% and 100%.
  track: { flexDirection: 'row', height: 16, marginHorizontal: 5, borderRadius: theme.borderRadius.sm },
  trackWide: { flex: 4, minWidth: 0 },
  zone: { height: '100%' },
  zoneRoomy: { backgroundColor: theme.colors.surface.inset, borderTopLeftRadius: 4, borderBottomLeftRadius: 4 },
  zoneRight: { backgroundColor: theme.colors.state.success.background },
  zoneFull: { backgroundColor: theme.colors.state.danger.background, borderTopRightRadius: 4, borderBottomRightRadius: 4 },
  dot: { position: 'absolute', top: 3, width: 10, height: 10, marginLeft: -5, borderRadius: 5 },
  details: { gap: theme.space.s12 },
  actions: {
    gap: theme.space.s8,
    paddingTop: theme.space.s12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
  },
  rowFacts: {
    flexGrow: 1,
    flexBasis: 200,
    minWidth: 0,
    alignItems: 'flex-end',
  },
  fit: {
    ...Typography.default(),
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
  },
  notRecorded: { gap: theme.space.s4 },
  paceTarget: { alignSelf: 'flex-start' },
  noteTitle: { ...Typography.default('medium'), color: theme.colors.text.secondary },
  price: {
    ...Typography.default('semiBold'),
    color: theme.colors.text.primary,
    fontVariant: ['tabular-nums'],
    textAlign: 'right',
  },
  period: {
    ...Typography.default(),
    color: theme.colors.text.tertiary,
    textAlign: 'right',
  },
  quiet: { ...Typography.default(), color: theme.colors.text.tertiary },
  warning: { color: theme.colors.state.warning.textForeground },
  danger: { color: theme.colors.state.danger.foreground },
  note: {
    ...Typography.default(),
    color: theme.colors.text.tertiary,
  },
}));
