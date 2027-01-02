import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierMetadata, HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';
import type { AccountPlanQuotaV1, AccountPlanSwitchEstimateV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { log } from '@/log';
import { Modal, type CustomModalInjectedProps, type CustomModalShowConfig } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useIsBottomSheet } from '@/modal/components/card/sheetDragDismiss';
import { useAccountPlanValue, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { CheckoutOpenResult } from '@/sync/domains/purchases/purchaseFlow';
import type { StorePriceChanged } from '@/sync/domains/purchases/types';
import type { PlanResetRedeemOutcome } from '@/sync/ops/plans/planResetRedeem';
import { t } from '@/text';
import { getAppFormattingLocale, formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

const RESET_PERCENT_FORMAT_OPTIONS: Intl.NumberFormatOptions = Object.freeze({
  style: 'percent',
  maximumFractionDigits: 0,
});

import { PlanLimitCell } from '../PlanLimitCell';
import {
  buildMonthRow,
  formatQuotaLastDay,
  type PlanQuotaMetric,
} from '../planQuotaRows';

import {
  formatMinorAmount,
  formatPlanCheckoutError,
  formatPlanDate,
  formatPrice,
  includesHostedCustody,
  planColumnInterval,
  planColumnPrice,
  planShortName,
  planUpgradeLead,
  shownPlanPrice,
  yearlyPricePerMonth,
  yearlySaving,
  type PlanInterval,
  type PlanLadderColumn,
} from '../planSurfaceCopy';
import { PlanChanges } from './PlanChanges';
import { PurchaseLegalFinePrint } from './PurchaseLegalFinePrint';

type SwitchEstimate = AccountPlanSwitchEstimateV1['estimate'];
type CheckoutPrice = NonNullable<AccountPlanSwitchEstimateV1['checkout']> | null;
type LoadSwitchEstimate = (interval: PlanInterval, signal: AbortSignal) => Promise<SwitchEstimate>;
type LoadCheckoutPrice = (interval: PlanInterval, signal: AbortSignal) => Promise<CheckoutPrice>;

export type PlanUpgradeConfirmation = CheckoutOpenResult | 'changed' | 'store_pending' | StorePriceChanged;

type PlanUpgradeInput = Readonly<{
    mode?: 'upgrade';
    intent: 'purchase' | 'change';
    current: PlanLadderColumn | null;
    /** The plan to move to; the current one itself to bill it by the other period. */
    target: PlanLadderColumn;
    /** The period the page showed. A plan with both prices asks for it again here. */
    interval?: PlanInterval;
    /** How the current plan bills. */
    billedInterval?: PlanInterval;
    /** When the period already paid for ends, formatted: a change of plan is charged for the time until then. */
    periodEnds?: string;
    /** The current plan is set to end; changing it keeps it going. */
    ending?: boolean;
    /** Who bills the purchase ("Polar", "App Store"); null where the platform does not say. */
    billedBy: string | null;
    loadSwitchEstimate?: LoadSwitchEstimate;
    loadCheckoutPrice?: LoadCheckoutPrice;
    requireSwitchEstimate?: boolean;
    moveToLowerPlan?: boolean;
    loadStorePrice?: (interval: PlanInterval, signal: AbortSignal) => Promise<string | null>;
    estimateScope?: ServerAccountScopeLifetime;
    reviewedChange?: Readonly<{ scope: ServerAccountScopeLifetime; subscriptionId: string }>;
    /** Opens a new checkout or submits the confirmed change to an existing subscription. */
    onConfirm: (interval: PlanInterval, expectedStorePrice?: string, renewalShown?: true) => Promise<PlanUpgradeConfirmation>;
    /** The confirmed purchase owner closes the sheet once the signed result settles or is refused. */
    checkout?: Readonly<{
      /** Asks whether it is done; resolves to what went wrong, or null while it is still open. */
      checkAgain: () => Promise<string | null>;
      cancel: () => void;
    }>;
  }>;

/**
 * The reset mode (lab up-resettoken): a month meter near or at its cap, and the resets the person holds for it.
 * Nothing is bought, so every platform shows the same sheet and no legal line.
 */
type PlanResetInput = Readonly<{
  mode: 'reset';
  /** The plan the limit comes from ("Pro"); null for a limit without a named plan. */
  planName: string | null;
  meter: AccountPlanQuotaV1['meters'][number];
  /** The UTC month end the month's allowance and a reset last until. */
  expiresAt: string;
  /** This meter's resets, the soonest to lapse first. */
  resets: readonly NonNullable<AccountPlanQuotaV1['resets']>[number][];
  onRedeem: (grantId: string) => Promise<PlanResetRedeemOutcome>;
}>;

export type PlanUpgradeSheetProps = CustomModalInjectedProps & (PlanUpgradeInput | PlanResetInput);

/** A sentence label as a leader key: keys start lowercase, like every other leader ("history", "files"). */
function leaderKey(label: string): string {
  return label.charAt(0).toLowerCase() + label.slice(1);
}

/**
 * Upgrade to a plan (plans-system r2/r3): the question head, "What changes" as two aligned columns (Now | With, through {@link PlanChanges}),
 * the custody line where the plan runs hosted Voice or Always-On, then the price lines: the plan's price (and what
 * it replaces), and Due today above one hairline. The footer carries how it bills, the legal links and one primary.
 * A plan sold by the month and the year asks which. Changing how the same plan bills has no "What changes": the sheet
 * holds what it costs and from when, and a change of period is never confirmed before that is on screen.
 * A hosted checkout finishes in the browser: the same sheet then waits for it, holding only what will be paid.
 */
export function PlanUpgradeSheet(props: PlanUpgradeSheetProps) {
  return props.mode === 'reset' ? <PlanResetBody {...props} /> : <PlanUpgradeBody {...props} />;
}

function PlanUpgradeBody(props: CustomModalInjectedProps & PlanUpgradeInput) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const { current, target, setChrome, onClose, onConfirm } = props;
  const { checkout, moveToLowerPlan, reviewedChange } = props;
  const [pending, setPending] = React.useState<'browser' | 'store' | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | { interval: PlanInterval; renews: boolean } | null>(null);
  const [chosen, setChosen] = React.useState<PlanInterval>(props.interval ?? 'month');
  const interval = planColumnInterval(target, chosen);
  const billedInterval = props.billedInterval ?? 'month';
  const samePlan = current?.id === target.id;
  const targetPrice = planColumnPrice(target, interval);
  const { loadStorePrice } = props;
  const [storeQuote, setStoreQuote] = React.useState<{ load: typeof loadStorePrice; interval: PlanInterval; price: string | null } | null>(null);
  const quotedStorePrice = storeQuote && storeQuote.load === loadStorePrice && storeQuote.interval === interval ? storeQuote.price : undefined;
  const price = loadStorePrice ? quotedStorePrice ?? null : targetPrice && (shownPlanPrice(targetPrice)?.amount ?? null);
  const unit = interval === 'year' ? t('planInterval.perYear') : t('planSurface.perMonthShort');
  // A new period moves the date and the amount, so it waits until the person has seen both.
  const { loadSwitchEstimate, loadCheckoutPrice, estimateScope } = props;
  const reviewingSwitch = props.intent === 'change';
  const needsEstimate = reviewingSwitch && (props.requireSwitchEstimate || moveToLowerPlan || interval !== billedInterval);
  const loadPrice = loadStorePrice ? undefined : reviewingSwitch ? loadSwitchEstimate : interval === 'month' ? loadCheckoutPrice : undefined;
  const [quote, setQuote] = React.useState<{ load: LoadSwitchEstimate | LoadCheckoutPrice; interval: PlanInterval; amount: SwitchEstimate | CheckoutPrice } | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  const answered = quote && quote.load === loadPrice && quote.interval === interval && (!estimateScope || estimateScope.isCurrent())
    ? quote : null;
  const amount = answered?.amount;
  const quotedAmount = amount && 'amountMinor' in amount ? amount : null;
  const estimate: SwitchEstimate = reviewingSwitch ? quotedAmount : null;
  const estimatePending = Boolean(loadPrice) && price !== null && !answered;
  const estimateFailed = needsEstimate && (!loadSwitchEstimate || (answered !== null && estimate === null));
  const firstPrice = !reviewingSwitch && quotedAmount ? formatMinorAmount(quotedAmount.amountMinor, quotedAmount.currency) : price;
  const referralNote = amount && 'friendDiscountAtCheckout' in amount ? t('planSurface.referrals.friendDiscountAtCheckout') : null;
  React.useEffect(() => {
    if (!price || !loadPrice || (estimateScope && !estimateScope.isCurrent())) return;
    const controller = new AbortController();
    const retirement = estimateScope?.onRetire(() => {
      controller.abort();
      setQuote(null);
    });
    setQuote(null);
    void loadPrice(interval, controller.signal).then((amount) => {
      if (!controller.signal.aborted) setQuote({ load: loadPrice, interval, amount });
    }).catch(() => {
      if (controller.signal.aborted) return;
      log.log('Plan price estimate request failed');
      setQuote({ load: loadPrice, interval, amount: null });
    });
    return () => {
      retirement?.dispose();
      controller.abort();
    };
  }, [attempt, estimateScope, interval, loadPrice, price]);
  React.useEffect(() => {
    if (!loadStorePrice || target.full) return;
    const controller = new AbortController();
    setStoreQuote(null);
    void loadStorePrice(interval, controller.signal).then(price => {
      if (!controller.signal.aborted) setStoreQuote({ load: loadStorePrice, interval, price });
    }).catch(() => {
      if (!controller.signal.aborted) setStoreQuote({ load: loadStorePrice, interval, price: null });
    });
    return () => controller.abort();
  }, [attempt, interval, loadStorePrice, target.full]);
  const storeQuoteUnavailable = Boolean(loadStorePrice) && quotedStorePrice === null;
  const startsOn = estimate?.startsAt ? formatPlanDate(Date.parse(estimate.startsAt)) : null;
  const replacedPrice = current ? planColumnPrice(current, billedInterval) : null;
  const replacementDescription = !current || !reviewingSwitch || moveToLowerPlan ? undefined : startsOn
    ? samePlan ? t('planInterval.yearlyUntil', { date: startsOn }) : undefined
    : replacedPrice
      ? t(billedInterval === 'year' ? 'planInterval.replacesYearly' : 'planSurface.replacesFromToday', {
        plan: current.name, price: formatPrice(replacedPrice),
      })
      : undefined;
  const thenLine = !price ? undefined : interval === 'year'
    ? [startsOn && t('planInterval.startsOn', { date: startsOn }), t('planInterval.thenEveryYear', { price })].filter(Boolean).join(' · ')
    : startsOn ? t('planInterval.thenMonthlyFrom', { date: startsOn, price }) : t('planSurface.thenEveryMonth', { price });
  const credit = estimate?.creditMinor ? t('planInterval.creditLeft', { amount: formatMinorAmount(estimate.creditMinor, estimate.currency) }) : null;
  const total = !firstPrice || loadStorePrice ? null : !reviewingSwitch ? {
    label: t('planSurface.dueToday'),
    value: estimatePending ? '…' : firstPrice,
    description: thenLine,
    testID: 'plan-upgrade-due-today',
  } : estimate ? {
    // Nothing is charged before a later start, so there is nothing to estimate.
    label: startsOn ? t('planSurface.dueToday') : t('planSurface.estimatedBeforeTax'),
    value: formatMinorAmount(estimate.amountMinor, estimate.currency),
    description: interval === 'month' && billedInterval === 'month' && !startsOn && props.periodEnds && price
      ? t('planSurface.proratedThenEveryMonth', { date: props.periodEnds, price })
      : [credit, thenLine].filter(Boolean).join(' '),
    testID: 'plan-upgrade-due-today',
  } : needsEstimate && !estimateFailed ? {
    // Its place is held while the amount is worked out, so the sheet keeps its size.
    label: t('planSurface.estimatedBeforeTax'),
    value: '…',
    description: thenLine,
  } : null;
  const asksInterval = !samePlan && Boolean(target.price && target.yearlyPrice) && price !== null;

  // How it bills and the legal links stand by the button in every layout: in a phone's scrolled body they began out of view.
  // A failure stands there too: the scrolled body could end with it out of view.
  const phoneSheet = useIsBottomSheet();
  const storeOfferFull = loadStorePrice !== undefined && target.full;
  const unconfirmed = typeof error === 'string' ? null : error;
  const changePublished = useAccountPlanValue(React.useCallback(({ data }: AccountPlanEntry) => {
    if (!unconfirmed || !reviewedChange?.scope.isCurrent() || !data) return false;
    const matchesPayer = (plan: Pick<NonNullable<typeof data.plan>, 'source' | 'subscriptionId'>) =>
      plan.source === 'polar' && plan.subscriptionId === reviewedChange.subscriptionId;
    const payer = data.plan && matchesPayer(data.plan) ? data.plan : data.personalSubscriptions?.find(matchesPayer);
    if (!payer || (unconfirmed.renews && !payer.renews)) return false;
    if (payer.id === target.id && (payer.interval ?? 'month') === unconfirmed.interval) return true;
    return payer.renews && ((payer.id === target.id && payer.nextInterval === unconfirmed.interval)
      || (payer.nextPlan?.planId === target.id && payer.nextPlan.interval === unconfirmed.interval));
  }, [reviewedChange, target.id, unconfirmed]));
  const closeWithPlanNotice = React.useCallback((result: 'plan_ending' | 'plan_changed') => {
    onClose();
    Modal.alert(formatPlanCheckoutError(result));
  }, [onClose]);
  React.useEffect(() => {
    if (!changePublished) return;
    setError(null);
    closeWithPlanNotice('plan_changed');
  }, [changePublished, closeWithPlanNotice]);
  const problem = (error && typeof error !== 'string' ? formatPlanCheckoutError('plan_change_unconfirmed') : error) ?? (storeOfferFull ? t('planSurface.planFullRefusal')
    : estimateFailed || storeQuoteUnavailable ? t('planInterval.effectUnavailable') : null);
  const showsChangeNote = !pending && reviewingSwitch && !loadStorePrice && Boolean(loadSwitchEstimate);
  const renewalShown = showsChangeNote && props.ending === true;
  const changeNote = showsChangeNote ? [
    // A discount or a missing billing fact leaves no amount to show; the charge itself is never a surprise.
    !estimatePending && !estimate && !needsEstimate ? t('planSurface.differenceToday') : null,
    renewalShown ? t('planSurface.renewsAgain') : null,
  ].filter(Boolean).join(' ') || null : null;
  const purchaseNote = React.useMemo(() => (
    <View style={styles.footerNote} testID="plan-upgrade-purchase-note">
      {problem ? (
        <Text variant="body" style={[styles.error, phoneSheet ? styles.centered : null]} testID="plan-upgrade-error"
          accessibilityRole="alert" accessibilityLiveRegion="polite">
          {problem}
        </Text>
      ) : null}
      {referralNote ? <Text variant="meta" style={[styles.secondary, phoneSheet ? styles.centered : null]}>{referralNote}</Text> : null}
      {changeNote ? (
        <Text variant="body" style={phoneSheet ? styles.centered : null} testID="plan-upgrade-change-note">{changeNote}</Text>
      ) : null}
      <Text variant="meta" style={[styles.secondary, phoneSheet ? styles.centered : null]}>
        {pending ? t('planSurface.checkoutPendingNote')
          : !props.billedBy ? t('planSurface.billedMonthlyCancel')
            : interval === 'year' ? t('planInterval.billingLine', { by: props.billedBy }) : t('planSurface.billingLine', { by: props.billedBy })}
      </Text>
      <PurchaseLegalFinePrint align={phoneSheet ? 'center' : 'start'} />
    </View>
  ), [changeNote, interval, pending, phoneSheet, problem, props.billedBy, referralNote]);
  const confirm = React.useCallback(async () => {
    if (loadStorePrice && !quotedStorePrice) return;
    setBusy(true);
    setError(null);
    const result = await (renewalShown ? onConfirm(interval, undefined, true)
      : quotedStorePrice ? onConfirm(interval, quotedStorePrice) : onConfirm(interval));
    setBusy(false);
    if (typeof result === 'object') setStoreQuote({ load: loadStorePrice, interval, price: result.price });
    else if (result === 'opened' || result === 'store_pending') {
      if (checkout) setPending(result === 'opened' ? 'browser' : 'store');
      else onClose();
    } else if (result === 'changed') onClose();
    else if (result === 'plan_ending' || result === 'plan_changed') closeWithPlanNotice(result);
    else if (result === 'plan_change_unconfirmed') setError({ interval, renews: renewalShown });
    else setError(formatPlanCheckoutError(result));
  }, [checkout, closeWithPlanNotice, interval, loadStorePrice, onClose, onConfirm, quotedStorePrice, renewalShown]);
  const checkAgain = React.useCallback(async () => {
    if (!checkout) return;
    setBusy(true);
    setError(null);
    const failure = await checkout.checkAgain();
    setBusy(false);
    setError(failure);
  }, [checkout]);

  const saving = yearlySaving(target);
  const title = samePlan ? interval === 'year' ? t('planInterval.switchToYearly') : t('planInterval.switchToMonthly')
    : t(moveToLowerPlan ? 'planSurface.moveToPlan' : 'planSurface.upgradeToPlan', { plan: planShortName(target.name) });
  const keptUntil = startsOn ?? props.periodEnds;
  const lead = moveToLowerPlan ? current && keptUntil
    ? t('planSurface.moveToPlanLead', { from: planShortName(current.name), to: planShortName(target.name), date: keptUntil }) : null
    : !samePlan ? planUpgradeLead(target)
    : interval === 'month' ? t('planInterval.monthlyLead')
      : saving ? t('planInterval.yearlyLead', { saving }) : t('planInterval.yearlyLeadPlain');
  const cta = moveToLowerPlan || samePlan || !price || (!reviewingSwitch && estimatePending) ? title
    : firstPrice && firstPrice !== price ? `${title} · ${firstPrice}`
      : interval === 'year' ? t('planInterval.upgradeCta', { price }) : t('planSurface.upgradeCta', { price });
  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      header: 'question',
      screenKey: pending ? 'pending' : 'review',
      title: pending === 'store' ? t('planSurface.restorePendingLine')
        : pending === 'browser' ? t('planSurface.checkoutPendingTitle') : title,
      subtitle: pending === 'store' ? null
        : pending === 'browser' ? t('planSurface.checkoutPendingLead', { plan: planShortName(target.name) }) : lead,
      // The body scrolls: on a phone the plan facts, the choice rows and the legal links outgrow the sheet.
      testID: 'plan-upgrade-sheet',
      scrollHost: 'bounded',
      bodyScroll: 'auto',
      phonePresentation: 'sheet',
      dimensions: { size: 'md' },
      footer: (
        <ModalCardFooterActions
          lead={purchaseNote}
          // Not now only closes the sheet, as a phone's X does; stopping an open checkout stays an action everywhere.
          {...(pending ? {} : { cancel: { title: t('planSurface.notNow'), onPress: onClose, testID: 'plan-upgrade-not-now' } })}
        >
          {pending ? (
            <RoundButton
              size="small"
              display="inverted"
              title={t('planSurface.cancel')}
              onPress={checkout?.cancel}
              testID="plan-upgrade-not-now"
            />
          ) : null}
          {pending ? (
            <RoundButton
              size="small"
              testID="plan-upgrade-check-again"
              title={t('planSurface.checkAgain')}
              loading={busy}
              onPress={() => void checkAgain()}
            />
          ) : storeOfferFull ? null : storeQuoteUnavailable || (estimateFailed && loadSwitchEstimate) ? (
            <RoundButton
              size="small"
              testID="plan-upgrade-estimate-retry"
              title={t('planSurface.retry')}
              onPress={() => setAttempt((count) => count + 1)}
            />
          ) : (
            <RoundButton
              size="small"
              testID="plan-upgrade-confirm"
              title={cta}
              loading={busy}
              disabled={estimatePending || (needsEstimate && !estimate) || (loadStorePrice !== undefined && quotedStorePrice === undefined)}
              onPress={() => void confirm()}
            />
          )}
        </ModalCardFooterActions>
      ),
    });
  }, [
    busy,
    checkAgain,
    checkout?.cancel,
    confirm,
    cta,
    estimate,
    estimateFailed,
    estimatePending,
    lead,
    loadSwitchEstimate,
    needsEstimate,
    onClose,
    pending,
    purchaseNote,
    loadStorePrice,
    quotedStorePrice,
    storeOfferFull,
    storeQuoteUnavailable,
    samePlan,
    setChrome,
    target,
    title,
  ]);

  if (pending) {
    const dueToday = loadStorePrice ? null : reviewingSwitch
      ? (estimate ? formatMinorAmount(estimate.amountMinor, estimate.currency) : null) : firstPrice;
    return (
      <View style={styles.body} testID="plan-upgrade-pending">
        {price ? (
          <View style={styles.receipt}>
            <HappierMetadata
              presentation="leaders"
              theme={pluginTheme}
              testID="plan-upgrade-receipt"
              entries={[
                ...(dueToday ? [{
                  label: leaderKey(t('planSurface.dueToday')),
                  value: dueToday,
                  glyph: <Icon name="calendar" size={13} color={theme.colors.text.secondary} />,
                }] : []),
                { label: leaderKey(interval === 'year' ? t('planInterval.thenYearly') : t('planSurface.thenMonthly')), value: price },
              ]}
            />
          </View>
        ) : null}
      </View>
    );
  }

  return (
    <View style={styles.body} testID="plan-upgrade-body">
      {samePlan || !current ? null : <PlanChanges
        from={current}
        to={target}
        columns={[
          t('planSurface.nowColumn', { plan: current.name }),
          t('planSurface.withColumn', { plan: planShortName(target.name) }),
        ]}
        testID="plan-upgrade-changes"
      />}
      {!samePlan && includesHostedCustody(target.limits) ? (
        <View style={styles.custody} testID="plan-upgrade-custody">
          <Icon name="lock" size={13} color={theme.colors.text.secondary} />
          <Text variant="meta" style={[styles.secondary, styles.custodyText]}>
            {t('planSurface.custodyLine')}
          </Text>
        </View>
      ) : null}
      {asksInterval ? (
        <HappierRadioChoiceList<PlanInterval>
          presentation="rows"
          theme={pluginTheme}
          accessibilityLabel={t('planInterval.title')}
          testIDPrefix="plan-upgrade-interval"
          value={interval}
          onChange={setChosen}
          disabled={busy}
          options={[
            {
              id: 'year',
              title: t('planInterval.yearly'),
              ...(saving ? { description: t('planInterval.yearlyOption', { monthly: formatPrice(yearlyPricePerMonth(target.yearlyPrice!)), saving }) } : {}),
              trailing: formatPrice(target.yearlyPrice!),
              trailingUnit: t('planInterval.perYear'),
            },
            {
              id: 'month',
              title: t('planInterval.monthly'),
              description: t('planInterval.monthlyOption'),
              trailing: formatPrice(target.price),
              trailingUnit: t('planSurface.perMonthShort'),
            },
          ]}
        />
      ) : null}
      {price ? (
        <HappierMetadata
          presentation="prices"
          theme={pluginTheme}
          testID="plan-upgrade-prices"
          entries={asksInterval && !reviewingSwitch ? [] : [
            {
              label: target.name,
              value: price,
              unit,
              ...(replacementDescription ? { description: replacementDescription } : {}),
            },
          ]}
          {...(total ? { total } : {})}
        />
      ) : null}
    </View>
  );
}

const RESET_NOUN_KEYS = {
  hosted_ingress_events: 'planSurface.reset.nounInbound',
  analytics_events: 'planSurface.reset.nounAnalytics',
  voice_seconds: 'planSurface.reset.nounVoice',
  growth_crawl_pages: 'planSurface.reset.nounCrawl',
  growth_gsc_syncs: 'planSurface.reset.nounSearchConsole',
  growth_social_jobs: 'planSurface.reset.nounSocial',
} as const satisfies Record<PlanQuotaMetric, string>;

function PlanResetBody(props: CustomModalInjectedProps & PlanResetInput) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const { meter, expiresAt, resets, setChrome, onClose, onRedeem } = props;
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState<string | null>(null);
  const phoneSheet = useIsBottomSheet();
  const locale = getAppFormattingLocale();
  const row = React.useMemo(() => buildMonthRow(meter, expiresAt, locale), [expiresAt, locale, meter]);
  const next = resets[0];
  const voice = meter.metric === 'voice_seconds';
  // What the person reads: whole minutes for voice, a count for everything else.
  const units = (value: number) => {
    const shown = formatWithCachedNumberFormatter(voice ? Math.floor(value / 60) : value, locale);
    return voice ? `${shown} ${t('planSurface.quota.minutesUnit')}` : shown;
  };
  const planLimit = meter.baseLimit ?? meter.limit ?? 0;
  const noun = t(RESET_NOUN_KEYS[meter.metric]);
  const lastDay = formatQuotaLastDay(expiresAt, locale);
  const atLimit = meter.limit !== null && meter.used >= meter.limit;
  const title = atLimit || meter.limit === null || meter.limit <= 0
    ? t('planSurface.reset.titleAtLimit', { meter: noun })
    : t('planSurface.reset.titleNear', {
        meter: noun,
        percent: formatWithCachedNumberFormatter(
          Math.floor((meter.used / meter.limit) * 100) / 100,
          locale,
          RESET_PERCENT_FORMAT_OPTIONS,
        ),
      });
  const amount = next ? units(next.amount) : '';
  const limitText = units(planLimit);
  const count = String(resets.length);

  const redeem = React.useCallback(async () => {
    if (!next || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const outcome = await onRedeem(next.grantId);
      if (outcome.kind === 'applied') onClose();
      else if (outcome.kind === 'approvalPending') setMessage(t('planSurface.reset.pending'));
      else if (outcome.code === 'reset_meter_team_paid') setMessage(t('planSurface.reset.teamPaid'));
      else setMessage(t('planSurface.reset.failed'));
    } catch {
      // No answer came back. Asking again is safe: the Home spends a reset once however often it is asked.
      setMessage(t('planSurface.reset.failed'));
    } finally {
      setBusy(false);
    }
  }, [busy, next, onClose, onRedeem]);

  const note = React.useMemo(() => (
    <Text variant="meta" style={styles.secondary} testID="plan-reset-note">{t('planSurface.reset.noCharge')}</Text>
  ), []);
  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      header: 'question',
      title,
      subtitle: t('planSurface.reset.lead', {
        plan: props.planName ?? t('planSurface.reset.yourPlan'),
        limit: limitText,
        amount,
        date: lastDay,
      }),
      testID: 'plan-reset-sheet',
      scrollHost: 'bounded',
      bodyScroll: 'auto',
      phonePresentation: 'sheet',
      dimensions: { size: 'md' },
      footer: (
        <ModalCardFooterActions {...(phoneSheet ? {} : { lead: note })}>
          <RoundButton size="small" display="inverted" title={t('planSurface.notNow')} onPress={onClose} testID="plan-reset-not-now" />
          <RoundButton
            size="small"
            testID="plan-reset-confirm"
            title={t('planSurface.reset.use', { count })}
            loading={busy}
            disabled={!next}
            onPress={() => void redeem()}
          />
        </ModalCardFooterActions>
      ),
    });
  }, [amount, busy, count, lastDay, limitText, next, note, onClose, phoneSheet, props.planName, redeem, setChrome, title]);

  const glyph = (name: IconName) => <Icon name={name} size={13} color={theme.colors.text.secondary} />;
  return (
    <View style={styles.body} testID="plan-reset-body">
      <View style={[styles.limitCard, { borderColor: theme.colors.border.default }]}>
        <PlanLimitCell row={row} testID="plan-reset-limit" />
      </View>
      <HappierMetadata
        presentation="leaders"
        theme={pluginTheme}
        testID="plan-reset-leaders"
        entries={[
          { label: t('planSurface.reset.adds'), value: `+${amount}`, glyph: glyph('arrows-clockwise') },
          { label: t('planSurface.reset.lastsUntil'), value: t('planSurface.reset.lastsUntilValue', { date: lastDay }), glyph: glyph('calendar') },
          ...(next ? [{
            label: t('planSurface.reset.left'),
            value: t('planSurface.reset.leftValue', { count, date: formatQuotaLastDay(next.claimExpiresAt, locale) }),
            glyph: glyph('clock-counter-clockwise'),
          }] : []),
        ]}
      />
      <View style={styles.block} testID="plan-reset-once">
        <Text style={styles.blockTitle}>{t('planSurface.reset.onceTitle')}</Text>
        <Text variant="body" style={styles.secondary}>{t('planSurface.reset.onceBody')}</Text>
      </View>
      {message ? (
        <Text variant="body" style={styles.error} testID="plan-reset-message">{message}</Text>
      ) : null}
      {phoneSheet ? note : null}
    </View>
  );
}

/**
 * Opens the upgrade sheet for the plan above the person's, or its reset mode for a capped month meter. Returns the
 * sheet's modal id: the owner of the pending checkout closes it when that checkout settles.
 */
export function showPlanUpgradeSheet(
  params: PlanUpgradeInput | PlanResetInput,
  lifecycle?: Pick<CustomModalShowConfig<typeof PlanUpgradeSheet>, 'onDismissRequest' | 'onHostUnmount'>,
): string {
  return Modal.show({
    ...lifecycle,
    component: PlanUpgradeSheet,
    webPlacement: 'top',
    chrome: {
      kind: 'card',
      header: 'question',
      phonePresentation: 'sheet',
      scrollHost: 'bounded',
      bodyScroll: 'auto',
      dimensions: { size: 'md' },
    },
    props: params,
  });
}

const styles = StyleSheet.create((theme) => ({
  body: {
    paddingHorizontal: theme.space.s24,
    gap: theme.space.s20,
  },
  block: {
    gap: theme.space.s6,
  },
  blockTitle: {
    ...Typography.variant('label'),
    color: theme.colors.text.primary,
  },
  custody: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.s6,
  },
  custodyText: {
    flex: 1,
  },
  error: {
    color: theme.colors.state.danger.foreground,
  },
  limitCard: {
    borderWidth: 1,
    borderRadius: theme.borderRadius.md,
    paddingVertical: theme.space.s12,
    paddingHorizontal: theme.space.s16,
  },
  receipt: {
    borderWidth: 1,
    borderColor: theme.colors.border.default,
    borderRadius: theme.borderRadius.md,
    paddingVertical: theme.space.s12,
    paddingHorizontal: theme.space.s16,
  },
  secondary: {
    color: theme.colors.text.secondary,
  },
  centered: {
    textAlign: 'center',
  },
  footerNote: {
    gap: theme.space.s2,
    flexShrink: 1,
  },
}));
