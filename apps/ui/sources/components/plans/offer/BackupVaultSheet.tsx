import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { HappierMetadata, type HappierMetadataEntry } from '@happier-dev/plugin-ui/presentation';
import { BILLING_CHECKOUT_OPEN_ACTION_ID_V1, BILLING_MANAGE_OPEN_ACTION_ID_V1, BILLING_PLAN_CHANGE_ACTION_ID_V1 } from '@happier-dev/protocol/actions';
import { BillingCheckoutOpenResultV1Schema, BillingPlanChangeResultV1Schema, type AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useIsBottomSheet } from '@/modal/components/card/sheetDragDismiss';
import { readCurrentAccountPlan, useAccountPlan, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import { usesAccountBilling } from '@/sync/domains/purchases/purchaseFlow';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { t } from '@/text';
import { useWindowWidthAtLeast } from '@/utils/platform/useViewportClass';

import { PlanLimitCell } from '../PlanLimitCell';
import { buildBackupVaultUsageRow } from '../planQuotaRows';
import {
  backupVaultNotice,
  backupVaultSizes,
  formatBackupVaultStanding,
  formatBackupVaultSubscription,
  formatMinorAmount,
  formatPlanCheckoutActionError,
  formatStorageBytes,
  HOSTED_CHECKOUT_SELLER,
  plannedBackupVaultBytes,
} from '../planSurfaceCopy';
import { checkCheckoutReceipt } from './checkCheckoutReceipt';
import { PurchaseLegalFinePrint } from './PurchaseLegalFinePrint';

/** The lab's 704 pt sheet stands its two offers side by side; narrower windows stack them. */
const SHEET_WIDTH_PX = 704;
const SPLIT_MIN_WINDOW_PX = 760;

type Actions = ReturnType<typeof createDefaultActionExecutor>;
type VaultOffer = NonNullable<NonNullable<AccountPlanResponseV1['offers']>['backupVault']>[number];

type VaultError = Readonly<{
  message: string;
  resolvedBy?: 'activation' | Readonly<{ storageBytes: number; subscriptionId?: string; mustRenew: boolean }>;
}>;

const selectPlan = (entry: AccountPlanEntry) => entry.data;

/** The size, and where the Home names it, the region of the dedicated bucket. */
const storageFact = (offer: VaultOffer): string =>
  `${formatStorageBytes(offer.storageBytes)}${offer.region ? ` · B2 ${offer.region}` : ''}`;

const monthlyPrice = (offer: VaultOffer): string =>
  `${formatMinorAmount(offer.amountMinor, offer.currency)}${t('planSurface.perMonthShort')}`;

type ReturnedCheckout = Readonly<{
  checkoutId: string;
  onResult: (result: Awaited<ReturnType<typeof checkCheckoutReceipt>>) => void;
}>;

export type BackupVaultSheetProps = CustomModalInjectedProps & Readonly<{
  actions: Actions;
  scope: ServerAccountScopeLifetime;
  returnedCheckout?: ReturnedCheckout;
  onCheckoutSettled?: (checkout: Readonly<{ checkoutId: string; scope: ServerAccountScopeLifetime }>) => ReturnedCheckout['onResult'];
  initialError?: string;
}>;

/**
 * Backup Vault (plans-system `vault` r2): a person's own storage beside the Vault with its size chosen in place, or,
 * once subscribed, how full it is and the same size control. It reads the live plan, so a finished checkout turns the
 * offer into the Vault while the sheet is open.
 */
export function BackupVaultSheet(props: BackupVaultSheetProps) {
  const { actions, scope, onClose, setChrome } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const phoneSheet = useIsBottomSheet();
  const split = useWindowWidthAtLeast(SPLIT_MIN_WINDOW_PX) && !phoneSheet;
  const data = useAccountPlan(selectPlan, { quota: true });
  const accountBilling = usesAccountBilling(data);
  const offers = backupVaultSizes(accountBilling ? data?.offers?.backupVault : undefined);
  const subscription = data?.backupVaultSubscription;
  const [chosenId, setChosenId] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState<Readonly<{
    checkoutId?: string;
    onReturnReceipt?: ReturnedCheckout['onResult'];
  }> | null>(() => props.returnedCheckout ? {
    checkoutId: props.returnedCheckout.checkoutId,
    onReturnReceipt: props.returnedCheckout.onResult,
  } : null);
  const [busy, setBusy] = React.useState<'pay' | 'manage' | null>(null);
  const [error, setError] = React.useState<VaultError | null>(() => props.initialError ? {
    message: props.initialError,
    resolvedBy: props.returnedCheckout ? 'activation' : undefined,
  } : null);
  const planned = plannedBackupVaultBytes(subscription);
  const resolvedBy = error?.resolvedBy;
  if (subscription && resolvedBy && (resolvedBy === 'activation' || (
    (planned ?? subscription.storageBytes) === resolvedBy.storageBytes
    && (!resolvedBy.subscriptionId || subscription.subscriptionId === resolvedBy.subscriptionId)
    && (!resolvedBy.mustRenew || subscription.renews === true)
  ))) {
    setError(null);
  }
  const errorMessage = error?.message;

  // Another Account's plan is not this sheet's.
  React.useEffect(() => {
    const retirement = scope.onRetire(onClose);
    return () => retirement.dispose();
  }, [onClose, scope]);

  const heldOffer = subscription ? offers.find((offer) => offer.storageBytes === subscription.storageBytes) : undefined;
  const plannedOffer = offers.find((offer) => offer.storageBytes === planned);
  // The size this Vault goes on with: the planned one, else the one it has.
  const nextOffer = planned === undefined ? heldOffer : plannedOffer;
  const offer = offers.find((candidate) => candidate.offerId === chosenId) ?? (subscription ? nextOffer : offers[0]);
  const keeps = offer !== undefined && offer === heldOffer && planned !== undefined;
  const screen = pending && !subscription ? 'pending' : subscription ? 'active' : 'offer';
  // That size is nothing to press for, unless its subscription ends and choosing it renews it.
  const changes = Boolean(subscription && offer && (offer !== nextOffer || subscription.renews === false));

  const pickSize = React.useCallback((id: string) => {
    setChosenId(id);
    setError(null);
  }, []);

  const pay = useEventCallback(async () => {
    if (!offer || !scope.isCurrent()) return;
    const { offerId } = offer;
    const context = { surface: 'ui', serverId: scope.scope.serverId, expectedAccountId: scope.scope.accountId } as const;
    setBusy('pay');
    setError(null);
    try {
      if (!subscription) {
        const checkout = await actions.executeConfirmed(BILLING_CHECKOUT_OPEN_ACTION_ID_V1, { offerId, interval: 'month' }, context);
        if (!scope.isCurrent()) return;
        if (checkout.ok) {
          const { checkoutId } = BillingCheckoutOpenResultV1Schema.parse(checkout.result);
          setPending(checkoutId ? { checkoutId } : {});
          return;
        }
        if (checkout.errorCode !== 'polar_subscription_active') {
          setError({ message: formatPlanCheckoutActionError(checkout.errorCode) });
          return;
        }
      }
      const plan = subscription ? data : await readCurrentAccountPlan();
      if (!scope.isCurrent()) return;
      const current = keeps ? subscription : plan?.backupVaultSubscription;
      const next = keeps ? offer : plan?.offers?.backupVault?.find((item) => item.offerId === offerId);
      if (!current || !next) {
        setError({ message: t('planSurface.checkFailed') });
        return;
      }
      const confirmed = keeps || await Modal.confirm(
        t('planSurface.addOnVaultTitle'),
        [
          t('planSurface.nowColumn', { plan: formatBackupVaultSubscription(current) }),
          `${formatStorageBytes(next.storageBytes)} · ${monthlyPrice(next)}`,
          t('planSurface.vaultChangeNote'),
        ].join('\n'),
      );
      if (!confirmed || !scope.isCurrent()) return;
      // The note above says that a subscription set to end renews again.
      const vaultSubscriptionId = current.subscriptionId;
      const result = await actions.executeConfirmed(BILLING_PLAN_CHANGE_ACTION_ID_V1, {
        offerId, ...(keeps ? { intervalChange: 'keep' } : { renewalShown: true }), ...(vaultSubscriptionId && { vaultSubscriptionId }),
      }, context);
      if (!scope.isCurrent()) return;
      if (!result.ok) {
        if (keeps && result.errorCode === 'plan_changed') setChosenId(null);
        setError({
          message: formatPlanCheckoutActionError(result.errorCode),
          resolvedBy: result.errorCode === 'plan_change_unconfirmed'
            ? { storageBytes: next.storageBytes, subscriptionId: vaultSubscriptionId, mustRenew: current.renews === false }
            : undefined,
        });
        return;
      }
      const change = BillingPlanChangeResultV1Schema.parse(result.result);
      // The Keep action has already refreshed the plan.
      if (!keeps) await readCurrentAccountPlan();
      if (!scope.isCurrent()) return;
      setChosenId(null);
      if (keeps) return;
      const message = change.vaultChange === 'resumed' ? 'vaultChangeResumed'
        : change.vaultChange === 'scheduled' ? 'vaultChangeScheduled'
        : change.status === 'unchanged' ? 'vaultChangeUnchanged' : 'vaultChangeChanged';
      Modal.alert(t('planSurface.addOnVaultTitle'), t(`planSurface.${message}`));
    } catch {
      if (scope.isCurrent()) setError({ message: t('planSurface.checkoutOpenFailed') });
    } finally {
      setBusy(null);
    }
  });

  const currentPending = React.useRef(pending);
  currentPending.current = pending;
  const checkAgain = useEventCallback(async () => {
    if (!pending || !scope.isCurrent()) return;
    setBusy('pay');
    setError(null);
    const result = await checkCheckoutReceipt(actions, { ...pending, scope }, () => currentPending.current === pending);
    setBusy(null);
    if (result.status === 'settled' && pending.checkoutId && !pending.onReturnReceipt && props.onCheckoutSettled) {
      const onReturnReceipt = props.onCheckoutSettled({ checkoutId: pending.checkoutId, scope });
      setPending({ checkoutId: pending.checkoutId, onReturnReceipt });
    } else {
      pending.onReturnReceipt?.(result);
    }
    if (result.status === 'refused' || result.status === 'ended') setPending(null);
    // A first Vault awaiting plan publication stays pending.
    if (result.status === 'refused' || result.status === 'failed') {
      setError({ message: result.message, resolvedBy: result.status === 'failed' ? 'activation' : undefined });
    }
  });

  const manage = useEventCallback(async () => {
    if (!scope.isCurrent()) return;
    setBusy('manage');
    setError(null);
    const result = await actions.execute(BILLING_MANAGE_OPEN_ACTION_ID_V1, { target: 'polar' }, { surface: 'ui' });
    setBusy(null);
    if (!scope.isCurrent() || result.ok) return;
    setError({
      message: t(result.errorCode === 'billing_portal_customer_not_found' ? 'planSurface.manageNoBillingPage' : 'planSurface.manageOpenFailed'),
    });
  });

  const vaultTitle = t('planSurface.addOnVaultTitle');
  // Someone back from the checkout has paid: nothing is left to finish in a browser.
  const returned = pending?.onReturnReceipt !== undefined;
  const title = screen === 'pending' ? returned ? t('planSurface.vaultSheet.confirming') : t('planSurface.checkoutPendingTitle')
    : screen === 'active' ? vaultTitle : t('planSurface.vaultSheet.title');
  const subtitle = screen === 'pending' ? returned ? t('planSurface.vaultSheet.confirmingLead') : t('planSurface.checkoutPendingLead', { plan: vaultTitle })
    : screen === 'active' && subscription ? formatBackupVaultStanding(subscription) : t('planSurface.vaultSheet.lead');
  const price = offer ? monthlyPrice(offer) : '';
  const primaryTitle = !offer ? ''
    : screen === 'offer' ? t('planSurface.vaultSheet.get', { price })
      : offer === heldOffer ? keeps ? t('planSurface.vaultSheet.keepSize', { size: formatStorageBytes(offer.storageBytes) })
        : t('planSurface.vaultSheet.renew', { price })
        : t('planSurface.vaultSheet.changeTo', { size: formatStorageBytes(offer.storageBytes), price });

  React.useEffect(() => {
    const align = phoneSheet ? styles.centered : null;
    setChrome?.({
      kind: 'card',
      header: 'question',
      screenKey: screen,
      title,
      subtitle,
      testID: 'backup-vault-sheet',
      scrollHost: 'bounded',
      bodyScroll: 'auto',
      phonePresentation: 'sheet',
      dimensions: { width: SHEET_WIDTH_PX, size: 'lg' },
      footer: (
        <ModalCardFooterActions
          lead={(
            <View style={styles.footerNote}>
              {errorMessage ? (
                <Text variant="body" style={[styles.error, align]} testID="backup-vault-error" accessibilityRole="alert" accessibilityLiveRegion="polite">
                  {errorMessage}
                </Text>
              ) : null}
              <Text variant="meta" style={[styles.secondary, align]}>
                {screen === 'pending' ? t('planSurface.checkoutPendingNote') : t('planSurface.billingLine', { by: HOSTED_CHECKOUT_SELLER })}
              </Text>
              <PurchaseLegalFinePrint align={phoneSheet ? 'center' : 'start'} />
            </View>
          )}
        >
          {screen === 'pending' ? (
            <RoundButton size="small" display="inverted" title={returned ? t('common.close') : t('planSurface.cancel')} onPress={returned ? onClose : () => setPending(null)} testID="backup-vault-pending-cancel" />
          ) : null}
          {screen === 'pending' ? (
            <RoundButton size="small" title={t('planSurface.checkAgain')} loading={busy === 'pay'} onPress={() => void checkAgain()} testID="backup-vault-check-again" />
          ) : null}
          {screen === 'active' ? (
            <RoundButton size="small" display="secondary" title={t('planSurface.manageBilling')} loading={busy === 'manage'} onPress={() => void manage()} testID="plan-manage-vault" />
          ) : null}
          {offer && (screen === 'offer' || (screen === 'active' && changes)) ? (
            <RoundButton
              size="small"
              title={primaryTitle}
              {...(screen === 'offer' ? { trailing: <Icon name="arrow-square-out" size={14} color={theme.colors.button.primary.tint} /> } : {})}
              loading={busy === 'pay'}
              onPress={() => void pay()}
              testID="backup-vault-confirm"
            />
          ) : null}
        </ModalCardFooterActions>
      ),
    });
  }, [busy, changes, checkAgain, errorMessage, manage, offer, onClose, pay, phoneSheet, primaryTitle, returned, screen, setChrome, subtitle, theme.colors.button.primary.tint, title]);

  const fact = (icon: IconName, label: string, value: string): HappierMetadataEntry => ({
    label, value, glyph: <Icon name={icon} size={13} color={theme.colors.text.secondary} />,
  });
  const encryption = fact('lock', t('planSurface.vaultSheet.encryption'), t('planSurface.vaultSheet.encryptionValue'));
  const unreadable = fact('eye', 'happier', t('planSurface.vaultSheet.unreadableValue'));
  const restore = fact('arrows-clockwise', t('planSurface.vaultSheet.restore'), t('planSurface.vaultSheet.restoreValue'));
  const sizes = offers.length > 1 ? (
    <SegmentedTabBar
      testIDPrefix="backup-vault-size"
      tabs={offers.map((candidate) => ({
        id: candidate.offerId,
        label: formatStorageBytes(candidate.storageBytes),
        ...(candidate === plannedOffer ? { badge: t('planSurface.vaultSheet.planned') } : {}),
      }))}
      activeTabId={offer?.offerId ?? ''}
      onSelectTab={pickSize}
    />
  ) : null;
  const notice = backupVaultNotice(accountBilling ? data?.backupVaultReplacement : undefined);
  const noticeLine = notice ? <Text variant="body" style={styles.notice} testID="backup-vault-notice">{notice}</Text> : null;

  if (screen === 'pending') {
    return offer && !returned ? (
      <View style={styles.activeBody} testID="backup-vault-pending">
        <HappierMetadata
          presentation="leaders"
          theme={pluginTheme}
          entries={[fact('archive', formatStorageBytes(offer.storageBytes), monthlyPrice(offer))]}
        />
      </View>
    ) : null;
  }

  if (screen === 'active' && subscription) {
    const usage = buildBackupVaultUsageRow(data?.quota?.live, subscription.storageBytes);
    return (
      <View style={styles.activeBody} testID="backup-vault-active">
        {noticeLine}
        {usage ? <PlanLimitCell row={usage} testID="backup-vault-usage" /> : null}
        {sizes ? (
          <View style={styles.sizeBlock}>
            <Text variant="label" style={styles.ink}>{t('planSurface.vaultSheet.size')}</Text>
            {sizes}
          </View>
        ) : null}
        <HappierMetadata
          presentation="leaders"
          theme={pluginTheme}
          testID="backup-vault-facts"
          entries={[
            ...(heldOffer?.region ? [fact('database', t('planSurface.vaultSheet.storage'), storageFact(heldOffer))] : []),
            encryption,
            unreadable,
            restore,
            fact('calendar', t('planSurface.vaultSheet.afterCancel'), t('planSurface.vaultSheet.afterCancelValue')),
          ]}
        />
      </View>
    );
  }

  return (
    <View testID="backup-vault-offer">
      {notice ? <View style={styles.noticeBand}>{noticeLine}</View> : null}
      <View style={[styles.cells, split ? styles.cellsSplit : null]}>
        <View style={[styles.cell, split ? styles.cellSplit : null]} testID="backup-vault-own-storage">
          <Text style={styles.cellTitle}>{t('planSurface.vaultSheet.ownTitle')}</Text>
          <View>
            <Text style={[styles.price, styles.secondary]}>{t('planSurface.free')}</Text>
            <Text variant="body" style={styles.secondary}>{t('planSurface.vaultSheet.ownBody')}</Text>
          </View>
          <HappierMetadata
            presentation="leaders"
            theme={pluginTheme}
            entries={[
              fact('database', t('planSurface.vaultSheet.storage'), 'B2 · S3 · R2 · SFTP'),
              encryption,
              fact('key', t('planSurface.vaultSheet.setup'), t('planSurface.vaultSheet.setupValue')),
              restore,
            ]}
          />
        </View>
        <View style={[styles.cell, styles.cellVault, split ? styles.cellSplit : styles.cellStacked, split ? styles.cellDivided : null]} testID="backup-vault-cell">
          <Text style={styles.cellTitle}>{vaultTitle}</Text>
          <View>
            {offer ? (
              <View style={styles.priceLine} testID="backup-vault-price">
                <Text style={[styles.price, styles.ink]}>{formatMinorAmount(offer.amountMinor, offer.currency)}</Text>
                <Text variant="meta" style={styles.secondary}>{t('planSurface.perMonthShort')}</Text>
              </View>
            ) : null}
            <Text variant="body" style={styles.secondary}>
              {offer ? t('planSurface.vaultSheet.vaultBody') : t('planSurface.checkoutUnavailable')}
            </Text>
          </View>
          {sizes}
          <HappierMetadata
            presentation="leaders"
            theme={pluginTheme}
            entries={[
              ...(offer ? [fact('database', t('planSurface.vaultSheet.storage'), storageFact(offer))] : []),
              encryption,
              unreadable,
              restore,
            ]}
          />
        </View>
      </View>
    </View>
  );
}

/** The one opener for Backup Vault: the Plans row, for someone with a Vault and without. */
export function showBackupVaultSheet(params: Pick<BackupVaultSheetProps, 'actions' | 'returnedCheckout' | 'onCheckoutSettled' | 'initialError'>): string | undefined {
  const scope = captureActiveServerAccountScopeLifetime();
  if (!scope?.isCurrent()) return;
  return Modal.show({
    component: BackupVaultSheet,
    webPlacement: 'top',
    chrome: {
      kind: 'card',
      header: 'question',
      phonePresentation: 'sheet',
      scrollHost: 'bounded',
      bodyScroll: 'auto',
      dimensions: { width: SHEET_WIDTH_PX, size: 'lg' },
    },
    props: { ...params, scope },
  });
}

const styles = StyleSheet.create((theme) => ({
  activeBody: {
    paddingHorizontal: theme.space.s24,
    gap: theme.space.s20,
  },
  sizeBlock: {
    gap: theme.space.s8,
  },
  noticeBand: {
    paddingHorizontal: theme.space.s24,
    paddingBottom: theme.space.s16,
  },
  notice: {
    color: theme.colors.text.primary,
  },
  cells: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.default,
  },
  cellsSplit: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  cell: {
    paddingVertical: theme.space.s16,
    paddingHorizontal: theme.space.s24,
    gap: theme.space.s12,
  },
  cellSplit: {
    flex: 1,
    minWidth: 0,
  },
  cellVault: {
    backgroundColor: theme.colors.surface.selected,
  },
  cellStacked: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
  },
  cellDivided: {
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: theme.colors.border.default,
  },
  cellTitle: {
    ...Typography.variant('label', 'semiBold'),
    color: theme.colors.text.primary,
  },
  price: {
    ...Typography.variant('title', 'semiBold'),
    fontVariant: ['tabular-nums'],
  },
  priceLine: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: theme.space.s2,
  },
  ink: {
    color: theme.colors.text.primary,
  },
  secondary: {
    color: theme.colors.text.secondary,
  },
  error: {
    color: theme.colors.state.danger.foreground,
  },
  centered: {
    textAlign: 'center',
  },
  footerNote: {
    gap: theme.space.s2,
    flexShrink: 1,
  },
}));
