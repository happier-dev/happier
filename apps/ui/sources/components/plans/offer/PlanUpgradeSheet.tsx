import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierMetadata } from '@happier-dev/plugin-ui/presentation';
import type { AccountPlanQuotaV1, AccountPlanSwitchEstimateV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { log } from '@/log';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useIsBottomSheet } from '@/modal/components/card/sheetDragDismiss';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { CheckoutOpenResult } from '@/sync/domains/purchases/purchaseFlow';
import type { PlanResetRedeemOutcome } from '@/sync/ops/plans/planResetRedeem';
import { getPreferredLanguage, t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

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
  formatPrice,
  includesHostedCustody,
  planAudienceLine,
  planShortName,
  shownPlanPrice,
  type PlanLadderColumn,
} from '../planSurfaceCopy';
import { PlanChanges } from './PlanChanges';
import { PurchaseLegalFinePrint } from './PurchaseLegalFinePrint';

type SwitchEstimate = AccountPlanSwitchEstimateV1['estimate'];
type LoadSwitchEstimate = (signal: AbortSignal) => Promise<SwitchEstimate>;

type PlanUpgradeInput = Readonly<{
    mode?: 'upgrade';
    current: PlanLadderColumn;
    target: PlanLadderColumn;
    /** Who bills the purchase ("Polar", "App Store"); null where the platform does not say. */
    billedBy: string | null;
    loadSwitchEstimate?: LoadSwitchEstimate;
    estimateScope?: ServerAccountScopeLifetime;
    /** Opens a new checkout or submits the confirmed change to an existing subscription. */
    onConfirm: () => Promise<CheckoutOpenResult | 'changed'>;
    /** The checkout `onConfirm` opened in the browser. Its owner closes the sheet once it settles or is refused. */
    checkout: Readonly<{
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

/**
 * Upgrade to a plan (plans-system r2/r3): the question head, "What changes" as two aligned columns (Now | With, through {@link PlanChanges}),
 * the custody line where the plan runs hosted Voice or Always-On, then the price lines: the plan's price (and what
 * it replaces), and Due today above one hairline. The footer carries how it bills, the legal links and one primary.
 * A hosted checkout finishes in the browser: the same sheet then waits for it, holding only what will be paid.
 */
export function PlanUpgradeSheet(props: PlanUpgradeSheetProps) {
  return props.mode === 'reset' ? <PlanResetBody {...props} /> : <PlanUpgradeBody {...props} />;
}

function PlanUpgradeBody(props: CustomModalInjectedProps & PlanUpgradeInput) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const { current, target, setChrome, onClose, onConfirm } = props;
  const { checkout } = props;
  const [pending, setPending] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // Native apps show no web price: the store's own sheet, opened by the primary, says what it costs.
  const price = shownPlanPrice(target.price)?.amount ?? null;
  const replacing = current.price !== null && current.price.amountMinor > 0;
  const { loadSwitchEstimate, estimateScope } = props;
  const [quote, setQuote] = React.useState<{ load: LoadSwitchEstimate; amount: NonNullable<SwitchEstimate> } | null>(null);
  const estimate = quote && quote.load === loadSwitchEstimate && (!estimateScope || estimateScope.isCurrent())
    ? quote.amount : null;
  React.useEffect(() => {
    if (!price || !replacing || !loadSwitchEstimate || (estimateScope && !estimateScope.isCurrent())) return;
    const controller = new AbortController();
    const retirement = estimateScope?.onRetire(() => {
      controller.abort();
      setQuote(null);
    });
    void loadSwitchEstimate(controller.signal).then((amount) => {
      if (!controller.signal.aborted) setQuote(amount ? { load: loadSwitchEstimate, amount } : null);
    }).catch(() => {
      if (!controller.signal.aborted) log.log('Plan switch estimate request failed');
    });
    return () => {
      retirement?.dispose();
      controller.abort();
    };
  }, [estimateScope, loadSwitchEstimate, price, replacing]);
  const total = replacing ? (estimate ? {
    label: t('planSurface.estimatedBeforeTax'),
    value: formatMinorAmount(estimate.amountMinor, estimate.currency),
    testID: 'plan-upgrade-due-today',
  } : null) : price ? {
    label: t('planSurface.dueToday'),
    value: price,
    description: t('planSurface.thenEveryMonth', { price }),
    testID: 'plan-upgrade-due-today',
  } : null;

  // A phone sheet's footer holds only its actions, so the billing line and the legal links close the body there.
  const phoneSheet = useIsBottomSheet();
  const purchaseNote = React.useMemo(() => (
    <View style={styles.footerNote} testID="plan-upgrade-purchase-note">
      <Text variant="meta" style={styles.secondary}>
        {pending ? t('planSurface.checkoutPendingNote')
          : props.billedBy ? t('planSurface.billingLine', { by: props.billedBy }) : t('planSurface.billedMonthlyCancel')}
      </Text>
      <PurchaseLegalFinePrint />
    </View>
  ), [pending, props.billedBy]);
  const confirm = React.useCallback(async () => {
    setBusy(true);
    setError(null);
    const result = await onConfirm();
    setBusy(false);
    if (result === 'opened') setPending(true);
    else if (result === 'changed') onClose();
    else setError(formatPlanCheckoutError(result));
  }, [onClose, onConfirm]);
  const checkAgain = React.useCallback(async () => {
    setBusy(true);
    setError(null);
    const failure = await checkout.checkAgain();
    setBusy(false);
    setError(failure);
  }, [checkout]);

  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      header: 'question',
      screenKey: pending ? 'pending' : 'review',
      title: pending ? t('planSurface.checkoutPendingTitle') : t('planSurface.upgradeToPlan', { plan: planShortName(target.name) }),
      subtitle: pending ? t('planSurface.checkoutPendingLead', { plan: planShortName(target.name) })
        : planAudienceLine(target) ?? t('planSurface.upgradeLead'),
      testID: 'plan-upgrade-sheet',
      scrollHost: 'bounded',
      phonePresentation: 'sheet',
      dimensions: { size: 'md' },
      footer: (
        <ModalCardFooterActions
          {...(phoneSheet ? {} : { lead: purchaseNote })}
        >
          {/* The way out stands beside the primary, the note keeps the footer's start (flow footer). */}
          <RoundButton
            size="small"
            display="inverted"
            title={pending ? t('planSurface.cancel') : t('planSurface.notNow')}
            onPress={pending ? checkout.cancel : onClose}
            testID="plan-upgrade-not-now"
          />
          {pending ? (
            <RoundButton
              size="small"
              testID="plan-upgrade-check-again"
              title={t('planSurface.checkAgain')}
              loading={busy}
              onPress={() => void checkAgain()}
            />
          ) : target.full ? (
            // A full plan takes no new subscriptions: it says so where its purchase would be, as the ladder does.
            <Text variant="meta" emphasis="semiBold" testID="plan-upgrade-full">{t('planSurface.planFull')}</Text>
          ) : (
            <RoundButton
              size="small"
              testID="plan-upgrade-confirm"
              title={price ? t('planSurface.upgradeCta', { price }) : t('planSurface.upgradeToPlan', { plan: planShortName(target.name) })}
              loading={busy}
              onPress={() => void confirm()}
            />
          )}
        </ModalCardFooterActions>
      ),
    });
  }, [
    busy,
    checkAgain,
    checkout.cancel,
    confirm,
    onClose,
    pending,
    phoneSheet,
    price,
    purchaseNote,
    setChrome,
    target,
  ]);

  // The failure stays in the sheet, right above the way to try again (the footer's note holds the legal links).
  const failure = error ? (
    <Text variant="body" style={styles.error} testID="plan-upgrade-error">
      {error}
    </Text>
  ) : null;
  if (pending) {
    const dueToday = replacing ? (estimate ? formatMinorAmount(estimate.amountMinor, estimate.currency) : null) : price;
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
                  label: t('planSurface.dueToday'),
                  value: dueToday,
                  glyph: <Icon name="calendar" size={13} color={theme.colors.text.secondary} />,
                }] : []),
                { label: t('planSurface.thenMonthly'), value: price },
              ]}
            />
          </View>
        ) : null}
        {failure}
        {phoneSheet ? purchaseNote : null}
      </View>
    );
  }

  return (
    <View style={styles.body} testID="plan-upgrade-body">
      <PlanChanges
        from={current}
        to={target}
        columns={[
          t('planSurface.nowColumn', { plan: current.name }),
          t('planSurface.withColumn', { plan: planShortName(target.name) }),
        ]}
        testID="plan-upgrade-changes"
      />
      {includesHostedCustody(target.limits) ? (
        <View style={styles.custody} testID="plan-upgrade-custody">
          <Icon name="lock" size={13} color={theme.colors.text.secondary} />
          <Text variant="meta" style={[styles.secondary, styles.custodyText]}>
            {t('planSurface.custodyLine')}
          </Text>
        </View>
      ) : null}
      {price ? (
        <HappierMetadata
          presentation="prices"
          theme={pluginTheme}
          testID="plan-upgrade-prices"
          entries={[
            {
              label: target.name,
              value: price,
              unit: t('planSurface.perMonthShort'),
              // The footer says how it bills, so a first plan's line stands on its price alone.
              ...(replacing ? { description: t('planSurface.replacesFromToday', {
                plan: current.name,
                price: formatPrice(current.price),
              }) } : {}),
            },
          ]}
          {...(total ? { total } : {})}
        />
      ) : null}
      {failure}
      {phoneSheet ? purchaseNote : null}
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
  const locale = getPreferredLanguage();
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
      else setMessage(outcome.kind === 'approvalPending' ? t('planSurface.reset.pending') : t('planSurface.reset.failed'));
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
): string {
  return Modal.show({
    component: PlanUpgradeSheet,
    webPlacement: 'top',
    chrome: {
      kind: 'card',
      header: 'question',
      phonePresentation: 'sheet',
      scrollHost: 'bounded',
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
  footerNote: {
    gap: theme.space.s2,
    flexShrink: 1,
  },
}));
