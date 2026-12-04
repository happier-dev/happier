import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierMetadata } from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useIsBottomSheet } from '@/modal/components/card/sheetDragDismiss';
import type { CheckoutOpenResult } from '@/sync/domains/purchases/purchaseFlow';
import { t } from '@/text';

import {
  formatPrice,
  includesHostedCustody,
  planCompareRows,
  planShortName,
  type PlanFactId,
  type PlanLadderColumn,
} from '../planSurfaceCopy';
import { PurchaseLegalFinePrint } from './PurchaseLegalFinePrint';

const FACT_GLYPHS: Readonly<Record<PlanFactId, IconName>> = {
  history: 'clock-counter-clockwise',
  subagents: 'robot',
  toolOutputs: 'wrench',
  pins: 'push-pin',
  files: 'file',
  machines: 'laptop',
  agents: 'cpu',
  servers: 'hard-drives',
  monitors: 'pulse',
  voice: 'microphone',
  voiceSessions: 'microphone',
  automationRuns: 'lightning',
  alwaysOnEvents: 'plug',
  analytics: 'chart-line',
};

export type PlanUpgradeSheetProps = CustomModalInjectedProps &
  Readonly<{
    current: PlanLadderColumn;
    target: PlanLadderColumn;
    /** Who bills the purchase ("Polar", "App Store"); null where the platform does not say. */
    billedBy: string | null;
    /** Opens the plan's checkout; the page's pending line takes over once it opened. */
    onConfirm: () => Promise<CheckoutOpenResult>;
  }>;

/**
 * Upgrade to a plan (plans-system r2/r3): the question head, "What changes" as two aligned columns (Now | With),
 * the custody line where the plan runs hosted Voice or Always-On, then the price lines: the plan's price (and what
 * it replaces), and Due today above one hairline. The footer carries how it bills, the legal links and one primary.
 */
export function PlanUpgradeSheet(props: PlanUpgradeSheetProps) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const { current, target, setChrome, onClose, onConfirm } = props;
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const price = formatPrice(target.price);
  // Switching from a paid plan: the checkout settles the part of this month already paid, so the sheet states
  // only what replaces what. A first plan is due in full today.
  const replacing = current.price !== null && current.price.amountMinor > 0;

  // A phone sheet's footer holds only its actions, so the billing line and the legal links close the body there.
  const phoneSheet = useIsBottomSheet();
  const purchaseNote = React.useMemo(() => (
    <View style={styles.footerNote} testID="plan-upgrade-purchase-note">
      <Text variant="meta" style={styles.secondary}>
        {props.billedBy ? t('planSurface.billingLine', { by: props.billedBy }) : t('planSurface.billedMonthlyCancel')}
      </Text>
      <PurchaseLegalFinePrint />
    </View>
  ), [props.billedBy]);
  const confirm = React.useCallback(async () => {
    setBusy(true);
    setError(null);
    const result = await onConfirm();
    setBusy(false);
    if (result === 'opened') onClose();
    else
      setError(
        result === 'unavailable'
          ? t('planSurface.checkoutUnavailable')
          : t('planSurface.checkoutOpenFailed'),
      );
  }, [onClose, onConfirm]);

  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      header: 'question',
      title: t('planSurface.upgradeToPlan', { plan: planShortName(target.name) }),
      subtitle: t('planSurface.upgradeLead'),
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
            title={t('planSurface.notNow')}
            onPress={onClose}
            testID="plan-upgrade-not-now"
          />
          <RoundButton
            size="small"
            testID="plan-upgrade-confirm"
            title={t('planSurface.upgradeCta', { price })}
            loading={busy}
            onPress={() => void confirm()}
          />
        </ModalCardFooterActions>
      ),
    });
  }, [
    busy,
    confirm,
    onClose,
    phoneSheet,
    price,
    purchaseNote,
    setChrome,
    target.name,
  ]);

  const rows = planCompareRows([current, target]);
  return (
    <View style={styles.body} testID="plan-upgrade-body">
      <View style={styles.block}>
        <Text style={styles.blockTitle}>{t('planSurface.whatChanges')}</Text>
        <HappierMetadata
          presentation="compare"
          theme={pluginTheme}
          title={t('planSurface.whatChanges')}
          columns={[
            t('planSurface.nowColumn', { plan: current.name }),
            t('planSurface.withColumn', { plan: planShortName(target.name) }),
          ]}
          entries={rows.map((row) => ({
            label: row.key,
            value: row.value(current.limits),
            nextValue: row.value(target.limits),
            glyph: (
              <Icon
                name={FACT_GLYPHS[row.id]}
                size={13}
                color={theme.colors.text.secondary}
              />
            ),
            testID: `plan-upgrade-fact-${row.id}`,
          }))}
        />
      </View>
      {includesHostedCustody(target.limits) ? (
        <View style={styles.custody} testID="plan-upgrade-custody">
          <Icon name="lock" size={13} color={theme.colors.text.secondary} />
          <Text variant="meta" style={[styles.secondary, styles.custodyText]}>
            {t('planSurface.custodyLine')}
          </Text>
        </View>
      ) : null}
      <HappierMetadata
        presentation="prices"
        theme={pluginTheme}
        testID="plan-upgrade-prices"
        entries={[
          {
            label: target.name,
            value: price,
            unit: t('planSurface.perMonthShort'),
            description: replacing
              ? t('planSurface.replacesFromToday', {
                  plan: current.name,
                  price: formatPrice(current.price),
                })
              : t('planSurface.billedMonthlyCancel'),
          },
        ]}
        {...(replacing
          ? {}
          : {
              total: {
                label: t('planSurface.dueToday'),
                value: price,
                description: t('planSurface.thenEveryMonth', { price }),
                testID: 'plan-upgrade-due-today',
              },
            })}
      />
      {/* The failure stays in the sheet, right above the way to try again (the footer's note holds the legal links). */}
      {error ? (
        <Text variant="body" style={styles.error} testID="plan-upgrade-error">
          {error}
        </Text>
      ) : null}
      {phoneSheet ? purchaseNote : null}
    </View>
  );
}

/** Opens the upgrade sheet for the plan above the person's. */
export function showPlanUpgradeSheet(
  params: Omit<PlanUpgradeSheetProps, keyof CustomModalInjectedProps>,
): void {
  Modal.show({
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
  secondary: {
    color: theme.colors.text.secondary,
  },
  footerNote: {
    gap: theme.space.s2,
    flexShrink: 1,
  },
}));
