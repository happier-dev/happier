import * as React from 'react';
import { ActivityIndicator, Platform, View, type LayoutChangeEvent } from 'react-native';
import { useIsFocused, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { BILLING_CHECKOUT_OPEN_ACTION_ID_V1, BILLING_MANAGE_OPEN_ACTION_ID_V1, BILLING_PLAN_CANCEL_ACTION_ID_V1, BILLING_PLAN_CHANGE_ACTION_ID_V1, BILLING_RESTORE_ACTION_ID_V1 } from '@happier-dev/protocol/actions';
import { BackupVaultCheckoutIdV1Schema, BillingCheckoutOpenResultV1Schema, BillingPlanChangeResultV1Schema, BillingRestoreResultV1Schema, billingPlanChangeSourceV1, normalizePlanBillingSource, resolveAccountPlanStandingV1, withoutHostedVoiceAllowance, type AccountPlanResponseV1, type BillingPlanChangeInputV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { SUPPORTER_RING_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions';

import { buildPlanLadder, buildPlanLadderTeam, formatMinorAmount, formatPlanCancelActionError, formatPlanCheckoutError, formatPlanDate, formatPlanKeepActionError, formatPlanPeriod, formatPlanRestoreActionError, formatRetentionPeriod, formatSupporterNumber, formatSupporterTenure, billedByLabel, HOSTED_CHECKOUT_SELLER, includesHostedCustody, planCheckoutActionFailure, planColumnPrice, planCheckoutReviewFailure, planShortName, shownHostedAmount, type PlanInterval } from '@/components/plans/planSurfaceCopy';
import { CoveredGauge } from '@/components/plans/CoveredGauge';
import { hasHostedCheckout } from '@/components/plans/offer/OfferSheet';
import { canPurchaseSupporterOffer, showSupporterOfferSheet } from '@/components/plans/offer/showSupporterOfferSheet';
import { checkCheckoutReceipt } from '@/components/plans/offer/checkCheckoutReceipt';
import { showSupporterThanks } from '@/components/plans/offer/SupporterThanks';
import { openSupporterGitHubLink } from '@/components/plans/offer/openSupporterGitHubLink';
import { PlanIntervalSwitch } from '@/components/plans/offer/PlanIntervalSwitch';
import { PlanLadder, planLadderFootnote } from '@/components/plans/offer/PlanLadder';
import { showBackupVaultSheet } from '@/components/plans/offer/BackupVaultSheet';
import { showPlanUpgradeSheet, type PlanUpgradeConfirmation } from '@/components/plans/offer/PlanUpgradeSheet';
import { AccountPlanRefreshNotice } from './AccountPlanRefreshNotice';
import { CompanyPassGroup, PlanAddOns } from './PlanAddOns';
import { GoldChip } from './GoldChip';
import { PlanQuotaSection } from './PlanQuotaSection';
import { PlanReferralsSection } from './PlanReferralsSection';
import { PlanFootnote, PlanFootnotes } from './PlanFootnote';
import { PlanFundingEntry } from './PlanFundingScreen';
import { PurchaseLegalFinePrint } from '@/components/plans/offer/PurchaseLegalFinePrint';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { SUPPORTER_PACK_PERKS, SupporterOfferBlock, SupporterPackPerkGrid, type PerkGridItem } from '@/components/plans/offer/SupporterOfferBlock';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import { SupporterPass, type SupporterPassCard, type SupporterPassIdentity } from '@/components/plans/pass/SupporterPass';
import { SupporterPassStylePicker } from '@/components/plans/pass/SupporterPassStylePicker';
import { PassExportActions, type PassWalletAvailability } from '@/components/plans/pass/PassExportActions';
import { showPasteSupporterCodeModal } from '@/components/plans/offer/PasteSupporterCodeModal';
import { SettingSection, useRequestedSettingAnchor } from '@/components/settings/shell/SettingRow';
import { PLAN_SUPPORTER_SETTINGS } from './planSupporterSettings';
import { SupporterPerkRows } from './SupporterPerkRows';
import { GithubStarRow } from './GithubStarRow';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon } from '@/components/ui/icons/Icon';
import { Modal } from '@/modal';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { ItemList } from '@/components/ui/lists/ItemList';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { readCostsCovered, type CostsCovered } from '@/sync/api/supporters/readCostsCovered';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useFeatureLocalPolicySettings } from '@/hooks/server/useFeatureLocalPolicySettings';
import { fetchAccountPlanCheckoutPrice, fetchAccountPlanSwitchEstimate, fetchAccountSupporter } from '@/sync/api/account/apiAccountPlan';
import { isClipboardWriteCopied, writeClipboardStringSafeResult, writeResolvedClipboardTextFromUi } from '@/utils/ui/clipboard';
import { useHostActivelyFocusedEffect } from '@/utils/runtime/useHostActivelyViewed';
import { resolveLocalFeaturePolicyEnabled } from '@/sync/domains/features/featureLocalPolicy';
import { getAccountPlanEntry, refreshAccountPlan, useAccountPlan, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import { hasSupporterPack, hasSupporterPerks, shouldEnableSupporterRingForPurchase } from '@/sync/domains/plans/supporterPerks';
import { settleFirstSupporterRing } from '@/sync/domains/purchases/settleFirstSupporterRing';
import { useAccountSupporterRingVisible } from '@/sync/domains/plans/useAccountSupporterRingVisible';
import { canApplySupporterCode, canPurchasePlanHere, completeSupporterGitHubClaim, readAccountPlanManageSource, readNativePlanPrice, readNativeStorePlans, readWebManageSubscriptions, resolvePlanReturnUrl, supportsHostedCheckout, supportsStoreCheckout, usesAccountBilling } from '@/sync/domains/purchases/purchaseFlow';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useStorage } from '@/sync/domains/state/storage';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { StorageState } from '@/sync/store/types';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { t } from '@/text';

import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { planSurfaceSubtitle, planSurfaceTitle, resolvePlanSurfaceKind, usePlanSurfacePresentation } from './usePlanSurfaceVisibility';
import { useBackupVaultCheckoutEmailOffer } from './useBackupVaultCheckoutEmailOffer';

const PLAN_SUPPORTER_PROFILE_FIRST_NAME_SCOPE: StorageSubscriptionScope = Object.freeze({
    profile: Object.freeze(['firstName']),
});
const PROFILE_SCOPE_KEYS = { profileScope: true } as const;
const selectPlanSupporterProfileFirstName = (state: StorageState) => state.profile.firstName;

const COMPACT_BELOW_PX = 620;

const selectEntry = (entry: AccountPlanEntry) => entry;

type VaultReceipt = Awaited<ReturnType<typeof checkCheckoutReceipt>>;
type ReturnedVaultCheckout = Readonly<{
    checkoutId: string;
    routeCheckoutId?: string;
    scope: NonNullable<ReturnType<typeof captureActiveServerAccountScopeLifetime>>;
}>;

type ProjectedPlan = AccountPlanResponseV1['plan'];

type RequestedPlanChange = Readonly<{
    scope: NonNullable<ReturnType<typeof captureActiveServerAccountScopeLifetime>>;
}> & (
    | Readonly<{ kind: 'cancel' | 'resume'; subscriptionId: string }>
    | Readonly<{ kind: 'keep'; source: NonNullable<BillingPlanChangeInputV1['reviewedSource']> }>
);
type InlinePlanError = string | (RequestedPlanChange & Readonly<{ message: string }>);

function hasAppliedPlanChange(
    change: RequestedPlanChange,
    effectiveWebPlan: ProjectedPlan,
    webSubscriptions: ReturnType<typeof readWebManageSubscriptions>,
): boolean {
    if (change.kind === 'keep') {
        return effectiveWebPlan?.subscriptionId === change.source.subscriptionId
            && effectiveWebPlan.id === change.source.planId
            && (effectiveWebPlan.interval ?? 'month') === change.source.interval
            && effectiveWebPlan.nextInterval === undefined
            && effectiveWebPlan.nextPlan === undefined;
    }
    const hasRequestedRenewal = (plan: Pick<NonNullable<ProjectedPlan>, 'subscriptionId' | 'renews'>) =>
        plan.subscriptionId === change.subscriptionId && plan.renews === (change.kind === 'resume');
    return (effectiveWebPlan !== null && hasRequestedRenewal(effectiveWebPlan))
        || webSubscriptions.some(plan => plan.source === 'polar' && hasRequestedRenewal(plan));
}

function sameCheckoutPlanPublication(previous: ProjectedPlan, current: NonNullable<ProjectedPlan>): boolean {
    return previous?.id === current.id && previous.via === current.via && previous.source === current.source
        && previous.interval === current.interval && previous.endsAt === current.endsAt;
}

const CONTRIBUTORS_PAGE_URL = 'https://happier.dev/contributors';

/**
 * What a merged pull request earns, in two columns of three. The Discord role is a contributor perk
 * only: it never joins the paid Supporter pack (Polar acceptable-use rule).
 */
const CONTRIBUTOR_PERKS: ReadonlyArray<PerkGridItem> = [
    { id: 'number', icon: 'seal-check', short: 'planSurface.contributorPerkNumber' },
    { id: 'ring', icon: 'user-circle', short: 'planSurface.contributorPerkRing' },
    { id: 'styles', icon: 'palette', short: 'planSurface.contributorPerkStyles' },
    { id: 'page', icon: 'link', short: 'planSurface.contributorPerkPage' },
    { id: 'discord', icon: 'discord-logo', short: 'planSurface.contributorPerkDiscord' },
    { id: 'export', icon: 'download', short: 'planSurface.contributorPerkExport' },
];

export type PlanSupporterScreenProps = Readonly<{
    plans: boolean;
    supporter: boolean;
    /** From `happier://settings/plan?supporterCode=…`: opens the sheet prefilled, never applied by itself. */
    prefilledSupporterCode?: string | null;
    showSupporterOffer?: boolean;
    /** From `?github=…`: GitHub sent the person back here with the claim's one-use completion; the page finishes it once. */
    githubCompletion?: string;
    vaultCheckoutId?: string;
    friendReferral?: string;
}>;

/**
 * Settings › Plans, or Support Happier on self-hosted Homes with just the Supporter offer.
 *
 * Plan details come from one `GET /v1/account/plan`. A read that failed with nothing known
 * renders an error and never a plan; a later failure keeps the last-known page with a quiet line.
 */
export const PlanSupporterScreen = React.memo(function PlanSupporterScreen(props: PlanSupporterScreenProps) {
    const { paidPlans } = usePlanSurfacePresentation(props.plans);
    const { serverUrl } = useActiveServerSnapshot();
    const isOfficialCloud = isHappierCloudServerUrl(serverUrl);
    const showVoice = resolveLocalFeaturePolicyEnabled('voice', useFeatureLocalPolicySettings());
    const focused = useIsFocused();
    useBackupVaultCheckoutEmailOffer(focused ? props.vaultCheckoutId : undefined);
    // The paid Plans page shows this month's quota, so its plan read asks for it.
    const presented = useLayoutPresentationActive();
    const plan = useAccountPlan(selectEntry, { quota: paidPlans, enabled: presented });
    // The Home projects what it offers. The person's local Voice preference still controls presentation.
    const entry = React.useMemo(() => showVoice || !plan.data ? plan
        : { ...plan, data: withoutHostedVoiceAllowance(plan.data) }, [plan, showVoice]);
    const supporterRingVisible = useAccountSupporterRingVisible(props.supporter);
    const costsCovered = useCostsCovered(presented && (props.supporter || paidPlans));
    return <PlanSupporterBody {...props} entry={entry} costsCovered={costsCovered} paidPlans={paidPlans} focused={focused} isOfficialCloud={isOfficialCloud}
        supporterRingVisible={supporterRingVisible}
        loadSwitchEstimate={fetchAccountPlanSwitchEstimate} loadCheckoutPrice={fetchAccountPlanCheckoutPrice} />;
});

/** One public read each time the page opens. */
function useCostsCovered(enabled: boolean): CostsCovered | null {
    const [covered, setCovered] = React.useState<CostsCovered | null>(null);
    React.useEffect(() => {
        if (!enabled) return undefined;
        let current = true;
        void readCostsCovered().then((value) => { if (current) setCovered(value); });
        return () => { current = false; };
    }, [enabled]);
    return covered;
}

export type PlanSupporterBodyProps = PlanSupporterScreenProps & Readonly<{
    entry: AccountPlanEntry;
    /** Last approved month of `finances.json`; nothing is drawn without one. */
    costsCovered?: CostsCovered | null;
    supporterRingVisible: boolean;
    loadSwitchEstimate?: typeof fetchAccountPlanSwitchEstimate;
    loadCheckoutPrice?: typeof fetchAccountPlanCheckoutPrice;
    /** What the page's plan, billing and checkout buttons run. Without it they act on the signed-in Account. */
    actions?: ReturnType<typeof createDefaultActionExecutor>;
    /** The Home offers paid plans or Team seats. */
    paidPlans: boolean;
    focused?: boolean;
    isOfficialCloud: boolean;
}>;

/** The page over the plan read it is given: the screen binds the owners, `/dev/plans` binds fixtures. */
export function PlanSupporterBody(props: PlanSupporterBodyProps) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const { entry, paidPlans, focused = true, isOfficialCloud } = props;
    const requestedSetting = useRequestedSettingAnchor();
    const accountActions = React.useMemo(() => createDefaultActionExecutor(), []);
    const actions = props.actions ?? accountActions;
    const firstName = useStorage(selectPlanSupporterProfileFirstName, PLAN_SUPPORTER_PROFILE_FIRST_NAME_SCOPE);
    const hostedCheckout = supportsHostedCheckout();
    const vaultCheckoutId = hostedCheckout && BackupVaultCheckoutIdV1Schema.safeParse(props.vaultCheckoutId).success
        ? props.vaultCheckoutId : undefined;
    const returnedVaultSheet = React.useRef<string | undefined>(undefined);
    React.useEffect(() => {
        if (!focused || !vaultCheckoutId) return;
        return () => {
            if (returnedVaultSheet.current) Modal.hide(returnedVaultSheet.current);
            returnedVaultSheet.current = undefined;
        };
    }, [focused, vaultCheckoutId]);

    const checkedVault = React.useRef<ReturnedVaultCheckout | null>(null);
    const [vaultReceipt, setVaultReceipt] = React.useState<{ checkout: ReturnedVaultCheckout; result: VaultReceipt } | null>(null);
    const profileScope = useStorage(state => vaultCheckoutId || vaultReceipt ? state.profileScope : null, PROFILE_SCOPE_KEYS);
    const publishVaultReceipt = React.useCallback((checkout: ReturnedVaultCheckout, result: VaultReceipt) => {
        if (checkedVault.current === checkout && checkout.scope.isCurrent() && result.status !== 'stale') {
            setVaultReceipt({ checkout, result });
        }
    }, []);
    React.useEffect(() => {
        if (!focused || !vaultCheckoutId || !profileScope) return;
        const scope = captureActiveServerAccountScopeLifetime();
        if (!scope || (checkedVault.current?.routeCheckoutId === vaultCheckoutId && checkedVault.current.scope === scope)) return;
        const checkout = { checkoutId: vaultCheckoutId, routeCheckoutId: vaultCheckoutId, scope };
        checkedVault.current = checkout;
        void checkCheckoutReceipt(actions, checkout, () => checkedVault.current === checkout)
            .then(result => publishVaultReceipt(checkout, result));
    }, [actions, focused, profileScope, publishVaultReceipt, vaultCheckoutId]);

    const storeCheckout = supportsStoreCheckout();
    const purchasable = hostedCheckout || storeCheckout;
    const accountBilling = usesAccountBilling(entry.data);
    const [width, setWidth] = React.useState(0);
    const compact = width > 0 && width < COMPACT_BELOW_PX;
    const [pendingCheckout, setPendingCheckout] = React.useState<({
        kind: 'plan';
        checkoutId?: string;
        nativeStore?: true;
        storePlanAtOpen?: ReturnType<typeof readNativeStorePlans>[number];
        planId: string;
        interval: PlanInterval;
        planAtOpen: AccountPlanResponseV1['plan'];
        editionLabel: string;
        enableRingByDefault: boolean;
    } | {
        kind: 'restore';
        acceptsSupporterCode: true;
    }) & { scope: NonNullable<ReturnType<typeof captureActiveServerAccountScopeLifetime>> } | null>(null);
    const currentCheckout = React.useRef(pendingCheckout);
    currentCheckout.current = pendingCheckout;
    const [busyPlanId, setBusyPlanId] = React.useState<string | null>(null);
    const [inlineError, setInlineError] = React.useState<InlinePlanError | null>(null);
    /** The error of the header's "Manage billing", which reads beside that button instead of at the page's foot. */
    const [headerError, setHeaderError] = React.useState<InlinePlanError | null>(null);
    const [checking, setChecking] = React.useState(false);
    const [chosenInterval, setChosenInterval] = React.useState<PlanInterval | null>(null);

    const data = entry.data;
    const returnedVault = vaultReceipt && vaultReceipt.checkout.routeCheckoutId === vaultCheckoutId && vaultReceipt.checkout.scope.isCurrent()
        ? vaultReceipt : null;
    const vaultSubscription = data?.backupVaultSubscription;
    React.useEffect(() => {
        const checkout = vaultReceipt?.checkout;
        if (!checkout || checkout !== checkedVault.current || checkout.checkoutId === checkout.routeCheckoutId
            || (checkout.scope.isCurrent() && !vaultSubscription)) return;
        checkedVault.current = null;
        setVaultReceipt(null);
    }, [profileScope, vaultReceipt, vaultSubscription]);
    const vaultReceiptStatus = returnedVault?.result.status;
    const vaultWaiting = Boolean(vaultCheckoutId || returnedVault) && !vaultSubscription
        && vaultReceiptStatus !== 'refused' && vaultReceiptStatus !== 'ended';
    const openVault = () => {
        let modalId: string | undefined;
        const onCheckoutSettled = (opened: Pick<ReturnedVaultCheckout, 'checkoutId' | 'scope'>) => {
            const checkout = { ...opened, routeCheckoutId: vaultCheckoutId };
            checkedVault.current = checkout;
            publishVaultReceipt(checkout, { status: 'settled' });
            return (result: VaultReceipt) => publishVaultReceipt(checkout, result);
        };
        if (vaultWaiting) {
            if (!returnedVault?.checkout.scope.isCurrent()) return;
            const { checkout, result } = returnedVault;
            modalId = showBackupVaultSheet({
                actions,
                returnedCheckout: { checkoutId: checkout.checkoutId, onResult: receipt => publishVaultReceipt(checkout, receipt) },
                initialError: result.status === 'failed' ? result.message : undefined,
            });
        } else {
            modalId = showBackupVaultSheet({
                actions,
                onCheckoutSettled,
                initialError: !vaultSubscription && returnedVault?.result.status === 'refused'
                    ? returnedVault.result.message : undefined,
            });
        }
        if (vaultCheckoutId) returnedVaultSheet.current = modalId;
    };
    const projectedPlan = data?.plan ?? null;
    const planId = projectedPlan?.id ?? null;
    // The upgrade sheet that opened the checkout waits for it, so it leaves with it.
    const upgradeSheet = React.useRef<string | null>(null);
    const clearPendingCheckout = React.useCallback(() => {
        currentCheckout.current = null;
        setPendingCheckout(null);
        if (upgradeSheet.current) Modal.hide(upgradeSheet.current);
        upgradeSheet.current = null;
    }, []);

    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        setWidth(event.nativeEvent.layout.width);
    }, []);

    const openSupporterSheet = React.useCallback((prefilledCode: string | null) => {
        const offer = data?.offers?.supporter;
        if (!offer) return;
        showSupporterOfferSheet({ offer, prefilledCode, actions });
    }, [actions, data?.offers?.supporter]);

    // Anyone who already supports can chip in again; the one-time amount is the natural ask, and
    // their number stays theirs.
    const supportAgain = React.useCallback(() => {
        const offer = data?.offers?.supporter;
        if (offer) showSupporterOfferSheet({ offer, initialInterval: 'once', actions });
    }, [actions, data?.offers?.supporter]);

    const openedPrefill = React.useRef(false);
    React.useEffect(() => {
        if (openedPrefill.current || !data) return;
        if (props.prefilledSupporterCode && !canApplySupporterCode(data)) {
            openedPrefill.current = true;
            // Opening the purchase sheet here would ask someone who already paid to pay again.
            Modal.alert(t('planSurface.alreadySupporter'), t('planSurface.codeUnsupported'));
            return;
        }
        if (!(props.prefilledSupporterCode || props.showSupporterOffer) || !data.offers?.supporter) return;
        if (!canPurchaseSupporterOffer(data.offers.supporter)) return;
        openedPrefill.current = true;
        openSupporterSheet(props.prefilledSupporterCode ?? null);
    }, [data, openSupporterSheet, props.prefilledSupporterCode, props.showSupporterOffer]);

    const startCheckout = React.useCallback(async (
        chosenId: string, interval: PlanInterval, scope = captureActiveServerAccountScopeLifetime(), changeSubscription = false, expectedStorePrice?: string, renewalShown?: true,
        intervalChange?: BillingPlanChangeInputV1['intervalChange'], reviewedSource?: BillingPlanChangeInputV1['reviewedSource'],
        moveToLowerPlan = false,
    ): Promise<PlanUpgradeConfirmation> => {
        if (!scope?.isCurrent()) return 'unavailable';
        setBusyPlanId(chosenId);
        setInlineError(null);
        try {
            const context = { surface: 'ui', serverId: scope.scope.serverId, expectedAccountId: scope.scope.accountId } as const;
            const editionLabel = data?.offers?.plans.find(plan => plan.id === chosenId)?.name ?? chosenId;
            if (changeSubscription) {
                if (!reviewedSource && intervalChange !== 'keep') return 'plan_changed';
                const result = await actions.executeConfirmed(BILLING_PLAN_CHANGE_ACTION_ID_V1, {
                    offerId: chosenId, ...(interval === 'year' ? { interval } : {}), ...(renewalShown ? { renewalShown } : {}),
                    ...(intervalChange && { intervalChange }), ...(reviewedSource && { reviewedSource }),
                }, context);
                if (!scope.isCurrent()) return 'unavailable';
                if (!result.ok) return planCheckoutActionFailure(result.errorCode);
                if (BillingPlanChangeResultV1Schema.parse(result.result).status === 'changed' && chosenId !== planId && !moveToLowerPlan) {
                    showSupporterThanks({ editionLabel, profileName: firstName ?? null, scope });
                }
                return 'changed';
            }
            const enableRingByDefault = shouldEnableSupporterRingForPurchase(data);
            const result = await actions.executeConfirmed(BILLING_CHECKOUT_OPEN_ACTION_ID_V1, {
                offerId: chosenId, interval, ...(expectedStorePrice !== undefined ? { expectedStorePrice } : {}),
            }, context);
            if (!scope.isCurrent()) return 'unavailable';
            if (!result.ok) return planCheckoutReviewFailure(result.errorCode, result.details);
            const opened = BillingCheckoutOpenResultV1Schema.parse(result.result);
            const nativeStore = opened.storePurchaseCompleted || opened.storeRedemptionPending;
            setPendingCheckout({ kind: 'plan', checkoutId: opened.checkoutId, planId: chosenId, interval, planAtOpen: projectedPlan,
                ...(nativeStore ? { nativeStore: true, storePlanAtOpen: readNativeStorePlans(data).find(plan => plan.id === chosenId) } : {}),
                editionLabel, scope, enableRingByDefault });
            return nativeStore ? 'store_pending' : 'opened';
        } finally {
            setBusyPlanId(null);
        }
    }, [actions, data, firstName, planId, projectedPlan]);

    /** Resolves to what went wrong, for the sheet that asked; null while the checkout is still open or once it is done. */
    const checkCheckout = React.useCallback(async (refreshPlan: boolean): Promise<string | null> => {
        if (pendingCheckout && !pendingCheckout.scope.isCurrent()) {
            clearPendingCheckout();
            return null;
        }
        setChecking(true);
        setInlineError(null);
        try {
            const result = await checkCheckoutReceipt(actions, pendingCheckout, () => currentCheckout.current === pendingCheckout, refreshPlan);
            if (result.status === 'failed') {
                setInlineError(result.message);
                return result.message;
            }
            if (pendingCheckout && result.status === 'settled') {
                clearPendingCheckout();
                if (pendingCheckout.kind === 'plan') showSupporterThanks({
                    editionLabel: pendingCheckout.editionLabel, profileName: firstName ?? null,
                    scope: pendingCheckout.scope,
                    ringSettlement: settleFirstSupporterRing(actions, pendingCheckout.scope, pendingCheckout.enableRingByDefault),
                });
            } else if (result.status === 'refused') {
                clearPendingCheckout();
                setInlineError(result.message);
            }
            return null;
        } finally {
            setChecking(false);
        }
    }, [actions, clearPendingCheckout, firstName, pendingCheckout]);
    const checkAgain = React.useCallback(() => checkCheckout(true), [checkCheckout]);
    // The sheet keeps the props it opened with, so it reaches the page's latest checkout through stable callbacks.
    const checkAgainFromSheet = useEventCallback(checkAgain);
    const sheetCheckout = React.useMemo(() => ({ checkAgain: checkAgainFromSheet, cancel: clearPendingCheckout }), [checkAgainFromSheet, clearPendingCheckout]);

    const effectiveWebPlan = projectedPlan?.via === 'account' && projectedPlan.source === 'polar' ? projectedPlan : null;
    const webSubscriptions = paidPlans ? readWebManageSubscriptions(data) : [];
    const planChangeError = typeof inlineError === 'string' ? null : inlineError;
    const retirePlanChangeError = planChangeError !== null && (!planChangeError.scope.isCurrent()
        || (entry.status === 'ready' && hasAppliedPlanChange(planChangeError, effectiveWebPlan, webSubscriptions)));
    React.useEffect(() => {
        if (retirePlanChangeError) setInlineError(error => error === planChangeError ? null : error);
    }, [planChangeError, retirePlanChangeError]);
    const inlineErrorMessage = typeof inlineError === 'string' ? inlineError
        : retirePlanChangeError ? null : inlineError?.message;
    const inlineErrorLine = inlineErrorMessage ? (
        <Text style={styles.inlineError} testID="plan-inline-error" accessibilityRole="alert" accessibilityLiveRegion="polite">{inlineErrorMessage}</Text>
    ) : null;
    const errorInHeader = inlineError !== null && inlineError === headerError;
    // A Vault without another web plan is managed in its own sheet.
    const vaultManagesPolar = Boolean(data?.backupVaultSubscription) && hostedCheckout
        && !effectiveWebPlan && !webSubscriptions.some(plan => plan.source === 'polar');
    const defaultManageSource = paidPlans && data ? readAccountPlanManageSource(data) : null;
    const manageSource = vaultManagesPolar && defaultManageSource === 'polar' ? null : defaultManageSource;
    const manage = React.useCallback(async (
        target?: NonNullable<typeof manageSource>,
        subscription?: ReturnType<typeof readWebManageSubscriptions>[number],
        fromHeader = false,
    ) => {
        const scope = captureActiveServerAccountScopeLifetime();
        const report = (error: InlinePlanError | null) => {
            setInlineError(error);
            setHeaderError(fromHeader ? error : null);
        };
        report(null);
        const result = await actions.execute(BILLING_MANAGE_OPEN_ACTION_ID_V1, target ? { target } : {}, { surface: 'ui' });
        if (result.ok) return;
        const noCustomer = result.errorCode === 'billing_portal_customer_not_found';
        // A web subscription missing a signed-in portal can still be cancelled, or kept once it is set to end, using the Account's reference.
        const webPlan = subscription ?? (effectiveWebPlan?.graceEndsAt === null ? effectiveWebPlan : null);
        const subscriptionId = webPlan?.subscriptionId;
        const offers = data?.offers?.plans;
        const currentInterval = webPlan?.interval ?? 'month';
        const pending = webPlan?.nextPlan ?? (webPlan?.nextInterval
            ? { planId: webPlan.id, interval: webPlan.nextInterval } : undefined);
        const renewalOffer = offers?.find(offer => offer.id === (pending?.planId ?? webPlan?.id));
        // A legacy yearly product can differ from the current offer. Only a reviewed pending change
        // explicitly asks the Home to resume that subscription. "Move to" never asks to keep it.
        const keepable = target !== undefined && webPlan?.renews === false && webPlan.endsAt !== null
            && (currentInterval === 'month' || pending !== undefined)
            && offers?.some(offer => offer.id === webPlan.id && offer.prices.some(price => price.interval === currentInterval))
            && renewalOffer?.prices.some(price => price.interval === (pending?.interval ?? currentInterval));
        if (!noCustomer || !webPlan || !subscriptionId || !(webPlan.renews || keepable) || !scope?.isCurrent()) {
            report(t(noCustomer ? 'planSurface.manageNoBillingPage' : 'planSurface.manageOpenFailed'));
            return;
        }
        if (!webPlan.renews) {
            const keep = await Modal.confirm(t('planSurface.keepPlanTitle', { plan: webPlan.name }), [
                t('planSurface.keepPlanBody'),
                formatPlanPeriod({ ...webPlan, via: 'account', graceEndsAt: null, renews: true }, renewalOffer),
            ].filter(Boolean).join('\n\n'), { confirmText: t('planSurface.keepPlan'), cancelText: t('common.close') });
            if (!keep || !scope.isCurrent()) return;
            const kept = await actions.executeConfirmed(BILLING_PLAN_CHANGE_ACTION_ID_V1, {
                offerId: webPlan.id, ...(currentInterval === 'year' && { interval: currentInterval }), renewalShown: true,
                reviewedSource: { subscriptionId, planId: webPlan.id, interval: currentInterval, endsAt: webPlan.endsAt,
                    renews: false, ...(pending && { nextPlan: pending }) },
            }, { surface: 'ui', serverId: scope.scope.serverId, expectedAccountId: scope.scope.accountId });
            if (!scope.isCurrent()) return;
            if (!kept.ok) report({ kind: 'resume', subscriptionId, scope, message: formatPlanKeepActionError(kept.errorCode) });
            await refreshAccountPlan();
            return;
        }
        const confirmed = await Modal.confirm(t('planSurface.cancelPlanTitle', { plan: webPlan.name }), [
            t('planSurface.cancelPlanBody'),
            webPlan.endsAt === null ? null : t('planSurface.planEndsLine', { date: formatPlanDate(webPlan.endsAt) }),
        ].filter(Boolean).join('\n\n'), {
            confirmText: t('planSurface.cancelPlan'), cancelText: t('planSurface.keepPlan'), destructive: true,
        });
        if (!confirmed || !scope.isCurrent()) return;
        const cancelled = await actions.executeConfirmed(BILLING_PLAN_CANCEL_ACTION_ID_V1, { subscriptionId }, {
            surface: 'ui', serverId: scope.scope.serverId, expectedAccountId: scope.scope.accountId,
        });
        if (!scope.isCurrent()) return;
        if (!cancelled.ok) report({ kind: 'cancel', subscriptionId, scope, message: formatPlanCancelActionError(cancelled.errorCode) });
        // Also after a refusal: the subscription shown may be gone and another one running.
        await refreshAccountPlan();
    }, [actions, data?.offers?.plans, effectiveWebPlan]);

    // Restore is the `billing.restore` Action, so the control says the same typed outcome the CLI and agents get.
    const restore = React.useCallback(async () => {
        const scope = captureActiveServerAccountScopeLifetime();
        if (!scope?.isCurrent()) return;
        setChecking(true);
        setInlineError(null);
        try {
            const result = await actions.execute(BILLING_RESTORE_ACTION_ID_V1, {}, {
                surface: 'ui', serverId: scope.scope.serverId, expectedAccountId: scope.scope.accountId,
            });
            if (!scope.isCurrent()) return;
            if (!result.ok) {
                setInlineError(formatPlanRestoreActionError(result.errorCode));
            } else {
                const outcome = BillingRestoreResultV1Schema.parse(result.result);
                if (!outcome.restored && outcome.supporterCodeStatus === 'pending') {
                    setPendingCheckout({ kind: 'restore', acceptsSupporterCode: true, scope });
                } else if (!outcome.restored) {
                    setInlineError(t('planSurface.restoreNothingFound'));
                }
            }
        } catch {
            if (scope.isCurrent()) setInlineError(t('planSurface.checkFailed'));
        } finally {
            setChecking(false);
        }
    }, [actions]);

    // A GitHub claim opened from this page finishes in the browser; the page waits for its pass like a checkout.
    const [githubClaimPending, setGithubClaimPending] = React.useState(false);
    const [githubReturnNotice, setGitHubReturnNotice] = React.useState<string>();
    const markGitHubClaimOpened = React.useCallback(() => {
        setGitHubReturnNotice(undefined);
        setGithubClaimPending(true);
    }, []);
    const contributorNumber = data?.contributor?.number ?? null;
    const supporterNumber = data?.supporter.active ? data.supporter.number : null;
    React.useEffect(() => {
        if (contributorNumber !== null || supporterNumber !== null) setGithubClaimPending(false);
    }, [contributorNumber, supporterNumber]);

    // Each distinct matching Plan publication can prompt a receipt read. The exact receipt decides settlement.
    const pendingPlan = pendingCheckout?.kind === 'plan' ? pendingCheckout : null;
    const publishedPlan = entry.status === 'ready' && pendingPlan?.checkoutId !== undefined
        && projectedPlan?.id === pendingPlan.planId && projectedPlan.via === 'account' && projectedPlan.source === 'polar'
        && (projectedPlan.interval === undefined || projectedPlan.interval === pendingPlan.interval)
        && !sameCheckoutPlanPublication(pendingPlan.planAtOpen, projectedPlan) ? projectedPlan : null;
    const matchingNativePlan = entry.status === 'ready' && pendingPlan?.nativeStore === true
        && readNativeStorePlans(data).some(plan => plan.id === pendingPlan.planId
            && (plan.source !== pendingPlan.storePlanAtOpen?.source || plan.endsAt !== pendingPlan.storePlanAtOpen?.endsAt));
    React.useEffect(() => {
        if (!pendingPlan?.nativeStore) return;
        const retirement = pendingPlan.scope.onRetire(clearPendingCheckout);
        if (matchingNativePlan && pendingPlan.scope.isCurrent()) {
            clearPendingCheckout();
            showSupporterThanks({
                editionLabel: pendingPlan.editionLabel,
                profileName: firstName ?? null,
                scope: pendingPlan.scope,
                ringSettlement: settleFirstSupporterRing(actions, pendingPlan.scope, pendingPlan.enableRingByDefault),
            });
        }
        return () => retirement.dispose();
    }, [actions, clearPendingCheckout, firstName, matchingNativePlan, pendingPlan]);
    const awaitingGitHub = pendingCheckout === null && githubClaimPending;
    const leftForBrowser = React.useRef(false);
    const checkedPlanPublication = React.useRef<{
        checkout: NonNullable<typeof pendingPlan>;
        plan: NonNullable<ProjectedPlan>;
    } | null>(null);
    useHostActivelyFocusedEffect((hostFocused) => {
        if (!hostFocused) {
            if (awaitingGitHub) leftForBrowser.current = true;
            return;
        }
        if (checking || !focused) return;
        const lastCheck = checkedPlanPublication.current;
        if (pendingPlan && publishedPlan && (lastCheck?.checkout !== pendingPlan || !sameCheckoutPlanPublication(lastCheck.plan, publishedPlan))) {
            checkedPlanPublication.current = { checkout: pendingPlan, plan: publishedPlan };
            void checkCheckout(false);
        } else if (awaitingGitHub && leftForBrowser.current) {
            leftForBrowser.current = false;
            void checkAgain();
        }
    }, [awaitingGitHub, checkAgain, checkCheckout, checking, focused, pendingPlan, publishedPlan]);

    // GitHub's way back lands on this page; once the plan is known, finish the claim with this Account's proof and check once.
    const checkedGitHubReturn = React.useRef<string | null>(null);
    const planKnown = Boolean(data);
    const githubCompletion = props.githubCompletion;
    React.useEffect(() => {
        if (!githubCompletion || !planKnown) return;
        // The Account whose page this is, like every other Account-bound call here; the profile may load later.
        const scope = captureActiveServerAccountScopeLifetime();
        if (!scope?.isCurrent()) return;
        const key = JSON.stringify([scope.scope.serverId, scope.scope.accountId, githubCompletion]);
        if (checkedGitHubReturn.current === key) return;
        checkedGitHubReturn.current = key;
        setGitHubReturnNotice(undefined);
        void (async () => {
            const linked = await completeSupporterGitHubClaim(scope.scope.accountId, githubCompletion);
            if (!scope.isCurrent() || checkedGitHubReturn.current !== key) return;
            await checkAgainFromSheet();
            if (!scope.isCurrent() || checkedGitHubReturn.current !== key) return;
            setGithubClaimPending(false);
            if (linked === 'none') setGitHubReturnNotice(t('planSurface.githubClaimNoMatch'));
            if (linked === 'failed') {
                // A lost answer after a successful link shows up as a new pass in the refreshed plan.
                const refreshed = getAccountPlanEntry().data;
                const newContributor = refreshed?.contributor && refreshed.contributor.number !== contributorNumber;
                const newSupporter = refreshed?.supporter.active && refreshed.supporter.number !== supporterNumber;
                if (!newContributor && !newSupporter) {
                    setGitHubReturnNotice(t('planSurface.checkFailed'));
                    return;
                }
            }
            // An answered completion is spent; a page reload must not send it again.
            router.setParams({ github: undefined });
        })();
    }, [checkAgainFromSheet, contributorNumber, githubCompletion, planKnown, router, supporterNumber]);

    const setRing = React.useCallback(async (visible: boolean) => {
        setInlineError(null);
        const result = await actions.execute(SUPPORTER_RING_SET_ACTION_ID_V1, { visible }, { surface: 'ui' });
        if (!result.ok) setInlineError(t('planSurface.ringFailed'));
    }, [actions]);

    const presentation = resolvePlanSurfaceKind({ paidPlans, supporter: props.supporter, isOfficialCloud });
    const title = planSurfaceTitle(presentation);
    // An ended plan is still in the read while its history limits last; the page treats it as over.
    const planStanding = resolveAccountPlanStandingV1(projectedPlan);
    const currentPlan = planStanding.state === 'current' ? planStanding.plan : null;
    const renewalOffer = (renewalPlanId: string) =>
        data?.offers?.plans.find((offer) => offer.id === renewalPlanId);
    const planPeriod = projectedPlan
        ? formatPlanPeriod(projectedPlan, renewalOffer(projectedPlan.nextPlan?.planId ?? projectedPlan.id)) : null;
    // Its receipts and payment details stay with the billing provider after a plan ends.
    const manageablePlan = manageSource !== null;
    const managesEffectivePlan = manageablePlan && projectedPlan?.via === 'account'
        && manageSource === normalizePlanBillingSource(projectedPlan.source);
    // Each web subscription keeps its row; every Store opens one page for all its subscriptions, and the member card has the effective one.
    const personalManageRows = webSubscriptions.filter((plan, index) => plan.source === 'polar'
        || (!(managesEffectivePlan && plan.source === manageSource)
            && webSubscriptions.findIndex(other => other.source === plan.source) === index));
    const managesInHeader = manageablePlan && (managesEffectivePlan || !personalManageRows.some(plan => plan.source === manageSource));
    let overdueNotice: string | null = null;
    if (currentPlan?.overdue) {
        if (currentPlan.via === 'team') {
            overdueNotice = t('planSurface.teamPaymentUnconfirmed');
        } else {
            // A failure reported before the paid period ends may still be retried.
            const providerMayRetry = manageablePlan && currentPlan.endsAt !== null && currentPlan.endsAt > Date.now();
            overdueNotice = t(providerMayRetry ? 'planSurface.paymentRetrying' : 'planSurface.overdue');
        }
    }
    const manageableSupporter = !manageablePlan && hostedCheckout && data?.supporter.active === true && data.supporter.recurringSince !== null
        && (accountBilling || Boolean(data.offers?.portalUrl));
    const alwaysOn = data?.offers?.alwaysOn;
    const manageableExtras = hostedCheckout && accountBilling
        && !effectiveWebPlan && !vaultManagesPolar && !webSubscriptions.some(plan => plan.source === 'polar')
        && ((alwaysOn?.managedServers.addOnUnits ?? 0) > 0 || (alwaysOn?.serverMonitors.addOnUnits ?? 0) > 0);
    const hero = paidPlans ? (
        <SettingsPageHeader
            title={title}
            description={t('planSurface.philosophyShort')}
            detailsPlacement="column"
            details={data ? (
                <View style={styles.statusLines} testID="plan-status-line">
                    <Text style={styles.statusLine}>
                        {planStanding.state === 'ended'
                            ? t('planSurface.planEnded', { plan: planShortName(planStanding.plan.name) })
                            : currentPlanSentence(currentPlan?.name ?? t('planSurface.free'))}
                        {planPeriod ? ` · ${planPeriod}` : null}
                    </Text>
                    {overdueNotice ? <Text style={styles.overdue}>{overdueNotice}</Text> : null}
                    {errorInHeader ? inlineErrorLine : null}
                </View>
            ) : undefined}
            primaryAction={managesInHeader || manageableSupporter || manageableExtras ? {
                title: t('planSurface.manageBilling'), presentation: 'secondary',
                // A Store plan has its own control on the page, so extras billed on the web lead here.
                onPress: () => void manage(manageableExtras && (currentPlan || !managesInHeader) ? 'polar' : manageSource ?? 'polar', undefined, true), testID: 'plan-manage-billing',
            } : undefined}
        />
    ) : (
        <SettingsPageHeader
            title={title}
            titleAccessory={data ? <PlanChip data={data} planName={currentPlan?.name ?? null} selfHosted={!isOfficialCloud} /> : undefined}
            description={presentation === 'supporter' ? t('planSurface.supportLede') : planSurfaceSubtitle(presentation)}
            primaryAction={presentation === 'limits' ? {
                title: t('artifacts.browser.storageView.title'),
                presentation: 'secondary',
                onPress: () => router.push(SETTINGS_ROUTES.storage),
                testID: 'plan-account-storage',
            } : undefined}
        />
    );

    if (!data) {
        return (
            <ItemList pageColumn={paidPlans ? 'wide' : 'reading'} style={styles.list} testID="plan-supporter-screen">
                <View onLayout={onLayout}>{hero}</View>
                {entry.status === 'error' || entry.status === 'unavailable' ? (
                    <ItemGroup>
                        <View style={styles.stateBody} testID="plan-supporter-error">
                            <Text style={styles.stateTitle}>{t('planSurface.readFailedTitle')}</Text>
                            <Text style={styles.stateText}>{t('planSurface.readFailedBody')}</Text>
                            <RoundButton size="small" title={t('planSurface.retry')} action={() => refreshAccountPlan()} testID="plan-supporter-retry" />
                        </View>
                    </ItemGroup>
                ) : (
                    <ItemGroup>
                        <View style={styles.stateBody}>
                            <ActivityIndicator color={theme.colors.text.secondary} />
                        </View>
                    </ItemGroup>
                )}
            </ItemList>
        );
    }

    const offers = data.offers;
    // An Account subscription bought here changes in place, even on a desktop without yearly checkout.
    const changeSubscription = hostedCheckout && accountBilling
        && data.plan?.source === 'polar' && data.plan.via === 'account' && data.plan.graceEndsAt === null;
    const ladder = paidPlans && offers
        ? buildPlanLadder({ baseLimits: offers.baseLimits, plans: offers.plans, currentPlanId: currentPlan?.id ?? null, canChangeSubscription: changeSubscription })
        : [];
    const currentColumn = ladder.find((column) => column.current) ?? null;
    const endedOwnPlanId = planStanding.state === 'ended' && planStanding.plan.via === 'account' ? planStanding.plan.id : null;
    const endedColumn = ladder.find((column) => column.id === endedOwnPlanId);
    const reportCheckout = (result: PlanUpgradeConfirmation, change?: RequestedPlanChange) => {
        if (result !== 'opened' && result !== 'changed' && result !== 'store_pending') {
            const message = formatPlanCheckoutError(typeof result === 'object' ? result.kind : result);
            setInlineError(change ? { ...change, message } : message);
        }
    };
    // The switch exists only where a plan has a yearly price; it opens on how the person already pays.
    const yearlyOffered = ladder.some((column) => column.yearlyPrice);
    const billedInterval = data.plan?.interval ?? 'month';
    const interval = chosenInterval ?? billedInterval;
    const reviewedSource = changeSubscription && data.plan
        ? billingPlanChangeSourceV1({ ...data.plan, planId: data.plan.id })
        : undefined;
    // The store sheet quotes the selected plan even if the Home offers no comparison column.
    const choosePlan = (chosenId: string, chosenPeriod: PlanInterval, moveToLowerPlan = false) => {
        const target = ladder.find((column) => column.id === chosenId);
        const loadCheckoutPrice = hostedCheckout && accountBilling && !changeSubscription && data.customerReferralsAvailable
            ? props.loadCheckoutPrice : undefined;
        if (!target || (!currentColumn && hostedCheckout && !loadCheckoutPrice)) {
            void startCheckout(chosenId, target ? chosenPeriod : 'month').then(reportCheckout);
            return;
        }
        const loadEstimate = props.loadSwitchEstimate;
        const checkoutScope = captureActiveServerAccountScopeLifetime();
        upgradeSheet.current = showPlanUpgradeSheet({
            intent: changeSubscription ? 'change' : 'purchase',
            moveToLowerPlan,
            current: currentColumn,
            target,
            interval: chosenPeriod,
            billedInterval,
            ...(typeof data.plan?.endsAt === 'number' ? { periodEnds: formatPlanDate(data.plan.endsAt) } : {}),
            ending: data.plan?.renews === false,
            billedBy: storeCheckout && !hostedCheckout ? billedByLabel(Platform.OS === 'android' ? 'play' : 'app_store')
                : hostedCheckout ? HOSTED_CHECKOUT_SELLER : null,
            ...(checkoutScope && reviewedSource ? {
                reviewedChange: { scope: checkoutScope, subscriptionId: reviewedSource.subscriptionId },
            } : {}),
            ...(checkoutScope && loadEstimate && changeSubscription ? {
                estimateScope: checkoutScope,
                loadSwitchEstimate: (period: PlanInterval, signal: AbortSignal) => loadEstimate(chosenId, period, signal),
            } : {}),
            ...(checkoutScope && loadCheckoutPrice ? {
                estimateScope: checkoutScope,
                loadCheckoutPrice: (period: PlanInterval, signal: AbortSignal) => loadCheckoutPrice(chosenId, period, resolvePlanReturnUrl(), signal),
            } : {}),
            ...(storeCheckout && !hostedCheckout && checkoutScope ? {
                loadStorePrice: (period: PlanInterval, signal: AbortSignal) => readNativePlanPrice(chosenId, period, checkoutScope, signal),
            } : {}),
            onConfirm: (period, expectedStorePrice, renewalShown) => startCheckout(
                chosenId, period, checkoutScope, changeSubscription, expectedStorePrice, renewalShown,
                changeSubscription && chosenId === planId && period !== billedInterval ? 'reviewed' : undefined,
                reviewedSource, moveToLowerPlan,
            ),
            checkout: sheetCheckout,
        });
    };
    const switchInterval = (period: PlanInterval) => {
        if (!planId) return;
        // Keeping the billed plan and period clears the waiting change.
        if (period === billedInterval) {
            const scope = captureActiveServerAccountScopeLifetime();
            const change: RequestedPlanChange | undefined = scope && reviewedSource
                ? { kind: 'keep', source: reviewedSource, scope }
                : undefined;
            void startCheckout(planId, period, scope, true, undefined, undefined, 'keep', reviewedSource)
                .then(result => reportCheckout(result, change));
        } else {
            choosePlan(planId, period);
        }
    };
    const planBilling = {
        interval: billedInterval,
        ...(data.plan?.renews && data.plan.nextPlan ? { nextPlan: {
            ...data.plan.nextPlan,
            ...(data.plan.endsAt !== null ? { date: formatPlanDate(data.plan.endsAt) } : {}),
        } } : {}),
        ...(data.plan?.renews && data.plan.nextInterval && data.plan.nextInterval !== billedInterval && data.plan.endsAt !== null
            ? { next: { interval: data.plan.nextInterval, date: formatPlanDate(data.plan.endsAt) } } : {}),
    };
    const isMember = currentPlan !== null;
    const isSupporter = data.supporter.active && data.supporter.number !== null;
    const supporterOffer = props.supporter ? offers?.supporter ?? null : null;
    const canSupportAgain = Boolean(supporterOffer && canPurchaseSupporterOffer(supporterOffer));
    // The Company / Self-Hosted Server Supporter Pass is the Supporter Pack bought once at Happier Cloud's catalog price,
    // through the same hosted once checkout; App Store and Play builds never offer it (PlanAddOns, Guideline 3.1.1).
    const companyPassPrice = HAPPIER_CLOUD_PLANS_CATALOG_V1.addOns.companySupporterPass;
    const companyPass = supporterOffer && supportsHostedCheckout() && hasHostedCheckout(supporterOffer, 'once')
        && supporterOffer.currency === companyPassPrice.currency
        ? {
            amount: formatMinorAmount(companyPassPrice.amountMinor, companyPassPrice.currency),
            onPress: () => showSupporterOfferSheet({ offer: supporterOffer, initialInterval: 'once', initialAmountMinor: companyPassPrice.amountMinor, actions }),
        }
        : null;
    // Contributor passes are their own card (`contributor`), so this pass is always the Supporter edition.
    const supporterEdition = t('planSurface.passSupporterEdition');
    const identity = isSupporter
        ? { number: data.supporter.number!, name: firstName ?? null, sinceMs: data.supporter.since }
        : null;
    const supporterTenure = identity ? formatSupporterTenure(data.supporter) : null;
    const hasPack = hasSupporterPack(data);
    const hasPerks = hasSupporterPerks(data);
    const requestedPerkUnavailable = (requestedSetting === PLAN_SUPPORTER_SETTINGS.settings.supporterRing.anchor && !hasPerks)
        || (requestedSetting === PLAN_SUPPORTER_SETTINGS.settings.supporterCredits.anchor && identity === null);
    // A Contributor pass has its own number, beside (never instead of) a financial supporter's.
    const contributorIdentity = data.contributor
        ? { number: data.contributor.number, name: firstName ?? null, sinceMs: parseSinceMs(data.contributor.since) }
        : null;
    const passWidth = compact ? 220 : 230;
    const sessionsPeriod = data.limits.sessionRetentionDays;

    // The Supporter minimum, where this app may show it; native store sheets price the pack themselves.
    const supporterFrom = supporterOffer ? shownHostedAmount(supporterOffer.minimumMinor, supporterOffer.currency) : null;
    const serverAddOn = accountBilling ? alwaysOn : undefined;
    const serverPrice = serverAddOn?.managedServers.unitPriceCents && serverAddOn.alwaysOn.currency
        ? shownHostedAmount(serverAddOn.managedServers.unitPriceCents, serverAddOn.alwaysOn.currency)
        : null;
    const extraServerPrice = serverPrice ? `+${serverPrice}${t('planSurface.perMonthShort')}` : null;
    // Support Happier for anyone without a pass of their own. Its preview pass is styled in the Supporter
    // sheet, the one picker for a pass not yet owned (owner 12-09, PL1).
    const supportBlock = supporterOffer && !paidPlans && !isMember && !isSupporter ? (
        <ItemGroup header="none">
            <SupporterOfferBlock
                compact={compact}
                previewNumber={data.nextSupporterNumber ?? null}
                primary={!paidPlans}
                fromLabel={supporterFrom ? t('planSurface.fromAmount', { amount: supporterFrom }) : null}
                onSupport={canPurchaseSupporterOffer(supporterOffer) ? () => openSupporterSheet(null) : null}
            />
        </ItemGroup>
    ) : null;
    // Whether a Supporter, plan or Support Happier block stands above the Contributor block.
    const passBlockAbove = isMember || isSupporter || supportBlock !== null;
    // A contributor without a financial pass wears the silver Contributor ring and styles their own pass.
    const contributorOnly = contributorIdentity !== null && !hasPack;
    const contributorPerks = data.discordAvailable ? CONTRIBUTOR_PERKS : CONTRIBUTOR_PERKS.filter((perk) => perk.id !== 'discord');

    const manageButton = (
        <RoundButton
            size="normal"
            display="secondary"
            leading={<Icon name="arrow-square-out" size={16} color={theme.colors.text.primary} />}
            title={t('planSurface.manage')}
            action={() => manage(manageSource ?? 'polar')}
            testID="plan-manage"
        />
    );
    return (
        <ItemList pageColumn={paidPlans ? 'wide' : 'reading'} style={styles.list} testID="plan-supporter-screen">
            <View onLayout={onLayout}>{hero}</View>

            <AccountPlanRefreshNotice status={entry.status} readAtMs={entry.readAtMs} />

            {personalManageRows.length > 0 ? (
                <ItemGroup header="none">
                    {personalManageRows.map((subscription, index) => (
                        <Item
                            key={index}
                            title={t('planSurface.manageBilling')}
                            subtitle={[
                                subscription.name,
                                billedByLabel(subscription.source),
                                subscription.overdue ? t('planSurface.overdue') : null,
                                subscription.overdue && subscription.renews
                                    ? null
                                    : formatPlanPeriod({ ...subscription, via: 'account', graceEndsAt: null },
                                        subscription.nextPlan || subscription.nextInterval
                                            ? renewalOffer(subscription.nextPlan?.planId ?? subscription.id) : undefined),
                            ].filter(Boolean).join(' · ')}
                            onPress={() => void manage(subscription.source, subscription)}
                            testID={`plan-manage-personal-${subscription.source === 'polar' ? 'web' : subscription.source}-${subscription.id}`}
                        />
                    ))}
                </ItemGroup>
            ) : null}

            {paidPlans ? <PlanQuotaSection data={data} /> : null}

            {paidPlans && offers ? (
                <ItemGroup surface="none" title={t('planSurface.titlePlans')} testID="plan-print-group"
                    action={yearlyOffered ? <PlanIntervalSwitch value={interval} onChange={setChosenInterval} /> : undefined} actionLayout="trailing">
                    <PlanLadder
                        columns={ladder}
                        team={buildPlanLadderTeam(offers)}
                        showSupporter={props.supporter}
                        compact={compact}
                        purchasable={purchasable}
                        canChoosePlan={hostedCheckout ? undefined : (id, period) => {
                            const plan = offers.plans.find((candidate) => candidate.id === id);
                            return plan !== undefined && canPurchasePlanHere(plan, period);
                        }}
                        busyPlanId={busyPlanId}
                        interval={interval}
                        billing={planBilling}
                        onSwitchInterval={changeSubscription ? switchInterval : null}
                        onChoosePlan={choosePlan}
                        onMovePlan={managesEffectivePlan ? (column, period) => {
                            if (changeSubscription && planColumnPrice(column, period)) choosePlan(column.id, period, true);
                            else void manage();
                        } : null}
                        resubscribe={endedColumn ? {
                            planId: endedColumn.id,
                            onPress: (period) => hostedCheckout
                                ? void startCheckout(endedColumn.id, period).then(reportCheckout)
                                : choosePlan(endedColumn.id, period),
                        } : null}
                        onSetUpTeam={() => router.push(SETTINGS_ROUTES.teams)}
                    />
                    <PlanFootnotes>
                        {ladder.some((column) => includesHostedCustody(column.limits)) ? (
                            <PlanFootnote icon="lock" testID="plan-custody-line">{t('planSurface.custodyLine')}</PlanFootnote>
                        ) : null}
                        {/* How the plans bill, and the terms that govern buying one (+ Apple's EULA in the iOS app). */}
                        <PlanFootnote>
                            <PurchaseLegalFinePrint lead={planLadderFootnote({ purchasable, yearly: yearlyOffered })} />
                        </PlanFootnote>
                    </PlanFootnotes>
                    {pendingPlan?.scope.isCurrent() ? (
                        <PendingCheckoutLine browserCheckout={!pendingPlan.nativeStore} checking={checking} onCheckAgain={checkAgain} onCancel={clearPendingCheckout} />
                    ) : null}
                </ItemGroup>
            ) : null}

            {paidPlans ? (
                <PlanAddOns
                    showSupporter={props.supporter}
                    supporterIncluded={hasPack}
                    supporterFrom={supporterFrom}
                    onSupporter={supporterOffer && canPurchaseSupporterOffer(supporterOffer) && !hasPack ? () => openSupporterSheet(null) : null}
                    extraServerPrice={extraServerPrice}
                    companyPass={companyPass}
                    voicePacks={offers?.voicePacks}
                    backupVault={accountBilling ? offers?.backupVault : undefined}
                    backupVaultReplacement={accountBilling ? data.backupVaultReplacement : undefined}
                    backupVaultSubscription={data.backupVaultSubscription}
                    backupVaultWaiting={vaultWaiting}
                    onBackupVault={vaultWaiting && !returnedVault ? null : openVault}
                />
            ) : null}

            {paidPlans && data.customerReferralsAvailable
                ? <PlanReferralsSection referralCode={props.friendReferral} /> : null}

            {currentPlan ? (
                <ItemGroup title={t('planSurface.memberTitle')}>
                    <View style={[styles.offerRow, compact ? styles.offerRowCompact : null]} testID="plan-member-block">
                        {hasPack ? <PassColumn
                            compact={compact}
                            width={passWidth}
                            card="supporter"
                            editionLabel={currentPlan.name}
                            identity={identity}
                            tenure={supporterTenure}
                            walletAvailable={data.walletAvailable}
                        /> : null}
                        <View style={styles.memberContent}>
                            {/* The plan leads the column by name, with where it stands right under it. */}
                            <View style={styles.planHeading} testID="plan-member-name">
                                <Text style={styles.planName} accessibilityRole="header">
                                    {t('planSurface.planHeading', { plan: currentPlan.name.replace(/^Happier\s+/i, '') })}
                                </Text>
                                {planPeriod ? <Text style={styles.planStatus}>{planPeriod}</Text> : null}
                            </View>
                            <Text style={styles.thanksLine}>
                                {firstName ? t('planSurface.thankYouName', { name: firstName }) : t('planSurface.thankYou')}
                            </Text>
                            <Text style={styles.body}>
                                {t('planSurface.memberBody', { plan: currentPlan.name, period: formatRetentionPeriod(sessionsPeriod) })}
                            </Text>
                            {overdueNotice ? <Text style={styles.overdue}>{overdueNotice}</Text> : null}
                            <View style={[styles.facts, { borderColor: theme.colors.border.default }]}>
                                <MemberFact label={t('planSurface.billedBy')} value={billedByLabel(currentPlan.source)} />
                                {offers && currentPlan.via === 'account' ? <MemberFact label={t('planSurface.ifYouCancel')} value={t('planSurface.nothingLeavesFor', { days: offers.graceDays })} /> : null}
                            </View>
                            <View style={styles.grow} />
                            <View style={styles.ctaRow}>
                                {managesEffectivePlan ? manageButton : null}
                                {currentPlan.overdue ? (
                                    <RoundButton size="normal" display="inverted" title={t('planSurface.checkAgain')} loading={checking} action={checkAgain} />
                                ) : null}
                                {canSupportAgain && hasPack ? (
                                    <RoundButton size="normal" display="secondary" title={t('planSurface.supportAgain')} onPress={supportAgain} testID="plan-support-again" />
                                ) : null}
                            </View>
                            {hasPack ? <SupporterPassStylePicker /> : null}
                        </View>
                    </View>
                </ItemGroup>
            ) : null}

            {!isMember && isSupporter && identity ? (
                <ItemGroup title={supporterEdition}>
                    <View style={[styles.offerRow, compact ? styles.offerRowCompact : null]} testID="plan-supporter-block">
                        <PassColumn
                            compact={compact}
                            width={passWidth}
                            card="supporter"
                            editionLabel={supporterEdition}
                            identity={identity}
                            tenure={supporterTenure}
                            walletAvailable={data.walletAvailable}
                        />
                        <View style={styles.memberContent}>
                            <Text style={styles.headline}>
                                {firstName ? t('planSurface.thankYouName', { name: firstName }) : t('planSurface.thankYou')}
                            </Text>
                            <Text style={styles.body}>{t('planSurface.thanksBody', { number: formatSupporterNumber(identity.number) })}</Text>
                            <View style={styles.grow} />
                            {manageableSupporter || canSupportAgain ? (
                                <View style={styles.ctaRow}>
                                    {manageableSupporter ? manageButton : null}
                                    {canSupportAgain ? (
                                        <RoundButton size="normal" display="secondary" title={t('planSurface.supportAgain')} onPress={supportAgain} testID="plan-support-again" />
                                    ) : null}
                                </View>
                            ) : null}
                            <SupporterPassStylePicker />
                        </View>
                    </View>
                </ItemGroup>
            ) : null}

            {/* Support Happier leads the passes, so a contributor's own card follows it rather than standing above an offer. */}
            {contributorIdentity ? supportBlock : null}

            {/* A Contributor pass is its own card in its own block, right under a Supporter, plan or Support Happier block. */}
            {contributorIdentity ? (
                <ItemGroup title={t('planSurface.passContributorEdition')}>
                    {/* Under another pass block the Contributor pass sits on the right, so two cards alternate sides on a wide page. */}
                    <View
                        style={[styles.offerRow, compact ? styles.offerRowCompact : passBlockAbove ? styles.offerRowMirrored : null]}
                        testID="plan-contributor-block"
                    >
                        <PassColumn
                            compact={compact}
                            width={passWidth}
                            card="contributor"
                            editionLabel={t('planSurface.passContributorEdition')}
                            identity={contributorIdentity}
                            tenure={null}
                            walletAvailable={data.walletAvailable}
                        />
                        <View style={styles.memberContent}>
                            <Text style={styles.headline}>{t('planSurface.contributorHeadline')}</Text>
                            <Text style={styles.body}>{t('planSurface.contributorIntro')}</Text>
                            <SupporterPackPerkGrid stacked={compact} perks={contributorPerks} />
                            <View style={styles.grow} />
                            {/* One picker styles every pass: here unless a Supporter or plan pass above carries it. */}
                            {contributorOnly ? <SupporterPassStylePicker align="start" /> : null}
                            {/* Last, so it lines up with the export row under the pass beside it. */}
                            <View style={styles.contributorsLink}>
                                <TextLinkButton
                                    testID="plan-contributors-page"
                                    label={t('planSurface.contributorsPageLink')}
                                    onPress={() => void requestOpenExternalUrl(CONTRIBUTORS_PAGE_URL)}
                                />
                            </View>
                        </View>
                    </View>
                </ItemGroup>
            ) : null}


            {storeCheckout ? (
                <ItemGroup>
                    {pendingCheckout?.kind === 'restore' && pendingCheckout.scope.isCurrent() ? (
                        <PendingCheckoutLine browserCheckout={false} checking={checking} onCheckAgain={checkAgain} onCancel={clearPendingCheckout} />
                    ) : (
                        <Item testID="plan-restore-purchases" title={t('planSurface.restorePurchases')} onPress={checking ? undefined : restore} />
                    )}
                </ItemGroup>
            ) : null}
            {inlineErrorLine && !errorInHeader ? (
                <ItemGroup surface="none" header="none"><BareSectionContent>{inlineErrorLine}</BareSectionContent></ItemGroup>
            ) : null}

            {props.supporter && hasPack ? (
                <ItemGroup title={t('planSurface.packTitle')} columns={compact ? 1 : 2}>
                    {SUPPORTER_PACK_PERKS.map((perk) => (
                        <Item
                            key={perk.id}
                            mode="info"
                            icon={<Icon name={perk.icon} size={22} color={theme.colors.text.secondary} />}
                            title={t(perk.title)}
                            subtitle={perkSubtitle(perk.id, data)}
                            subtitleLines={0}
                            showChevron={false}
                        />
                    ))}
                </ItemGroup>
            ) : null}

            {props.supporter ? (
                <SettingSection section={PLAN_SUPPORTER_SETTINGS.sectionRefs.supporterPerks}>
                    {hasPerks ? (
                    <ItemGroup>
                        <SupporterPerkRows
                            ring={props.supporterRingVisible}
                            onRingChange={setRing}
                            contributorOnly={contributorOnly}
                            credits={identity !== null}
                            settingsPage
                        />
                        {/* The code carries a Cloud Supporter pack to a self-hosted server, so it is a browser and desktop task. */}
                        {identity && accountBilling && Platform.OS === 'web' ? <SupporterCodeCopyRow /> : null}
                    </ItemGroup>
                    ) : null}
                    {contributorIdentity ? null : supportBlock}
                    {requestedPerkUnavailable && (contributorIdentity || !supportBlock) ? (
                        <ItemGroup header="none">
                            <Item
                                testID="plan-supporter-perks-availability"
                                title={t('planSurface.supportTitle')}
                                subtitle={canSupportAgain ? t('planSurface.sheetSubtitle') : t('planSurface.checkoutUnavailable')}
                                subtitleLines={0}
                                onPress={canSupportAgain ? () => openSupporterSheet(null) : undefined}
                            />
                        </ItemGroup>
                    ) : null}
                </SettingSection>
            ) : contributorIdentity ? null : supportBlock}

            {paidPlans ? null : <CompanyPassGroup companyPass={companyPass} />}

            {/* Bringing an existing code or a GitHub sponsorship is a browser and desktop task, never on a phone. */}
            {props.supporter && Platform.OS === 'web' ? (
                <AlreadySupporterGroup
                    onPasteCode={canApplySupporterCode(entry.data) && !isSupporter ? showPasteSupporterCodeModal : null}
                    showGitHub={Boolean(githubReturnNotice) || !isSupporter || !contributorIdentity}
                    githubReturnNotice={githubReturnNotice}
                    onGitHubOpened={markGitHubClaimOpened}
                    pending={githubClaimPending ? (
                        <PendingCheckoutLine checking={checking} onCheckAgain={checkAgain} onCancel={() => setGithubClaimPending(false)} />
                    ) : null}
                />
            ) : null}

            {props.supporter || paidPlans ? (
                <ItemGroup>
                    {props.supporter && !isOfficialCloud && !accountBilling ? (
                        <Item
                            testID="plan-show-supporters"
                            title={t('planSurface.showSupporters')}
                            onPress={() => router.push(SETTINGS_ROUTES.credits)}
                        />
                    ) : null}
                    {props.supporter ? <GithubStarRow /> : null}
                    {paidPlans ? <PlanFundingEntry onPress={() => router.push(SETTINGS_ROUTES.planFunding)} /> : null}
                </ItemGroup>
            ) : null}

            {/* Below every control, so it moves nothing a person may be pressing when the public file answers. */}
            {props.costsCovered ? (
                <ItemGroup surface="none" header="none"><BareSectionContent><View style={styles.covered}>
                    <CoveredGauge covered={props.costsCovered} />
                </View></BareSectionContent></ItemGroup>
            ) : null}

            {paidPlans ? (
                <ItemGroup surface="none" header="none"><BareSectionContent><View style={styles.foot} testID="plan-philosophy-foot">
                    <Text style={styles.trustText} testID="plan-trust-line">{t('planSurface.trustLine')}</Text>
                    <Text style={styles.footText}>{t('planSurface.philosophyFull')}</Text>
                </View></BareSectionContent></ItemGroup>
            ) : null}
        </ItemList>
    );
}

function perkSubtitle(id: (typeof SUPPORTER_PACK_PERKS)[number]['id'], data: AccountPlanResponseV1): string {
    switch (id) {
        case 'number': return t('planSurface.perkNumberBody');
        case 'pass': return t('planSurface.perkPassBody');
        case 'listed': return t('planSurface.perkListedBody', { number: data.supporter.number ? formatSupporterNumber(data.supporter.number) : '····' });
        case 'credits': return t('planSurface.perkCreditsBody');
    }
}

/** What this Account holds here: its current plan and Supporter number, or that the Home is the person's own server. */
function PlanChip(props: Readonly<{ data: AccountPlanResponseV1; planName: string | null; selfHosted: boolean }>) {
    const number = props.data.supporter.active && props.data.supporter.number ? formatSupporterNumber(props.data.supporter.number) : null;
    if (props.planName !== null) {
        return <GoldChip label={number ? t('planSurface.chipPlanNumber', { plan: props.planName, number }) : props.planName} />;
    }
    if (number) return <GoldChip label={t('planSurface.chipSupporterNumber', { number })} />;
    return props.selfHosted
        ? <StatusPill variant="neutral" label={t('planSurface.selfHosted')} labelVariant="phrase" />
        : null;
}

/** "You're on Plus" with the plan's name in ink, wherever the language places it (plans-system r2 page head). */
function currentPlanSentence(plan: string): React.ReactNode[] {
    const sentence = t('planSurface.youreOn', { plan });
    const at = sentence.indexOf(plan);
    return [sentence.slice(0, at), <Text key="plan" style={styles.statusPlan}>{plan}</Text>, sentence.slice(at + plan.length)];
}

function parseSinceMs(since: string): number | null {
    const ms = Date.parse(since);
    return Number.isFinite(ms) ? ms : null;
}

/** The pass beside a block, with its tenure line and the export and wallet row once it is numbered. */
function PassColumn(props: Readonly<{
    compact: boolean;
    width: number;
    card: SupporterPassCard;
    editionLabel: string;
    identity: SupporterPassIdentity | null;
    tenure: string | null;
    walletAvailable: PassWalletAvailability;
}>) {
    const passRef = React.useRef<View>(null);
    return (
        <View style={[styles.passColumn, props.compact ? styles.centerSelf : null]}>
            <View ref={passRef} collapsable={false}>
                <SupporterPass card={props.card} editionLabel={props.editionLabel} identity={props.identity} width={props.width} />
            </View>
            {props.tenure ? <Text style={styles.supporterTenure}>{props.tenure}</Text> : null}
            {props.identity ? (
                <PassExportActions
                    card={props.card}
                    editionLabel={props.editionLabel}
                    identity={props.identity}
                    captureTarget={passRef}
                    walletAvailable={props.walletAvailable}
                    width={props.width}
                />
            ) : null}
        </View>
    );
}

/**
 * Already a supporter: paste a supporter code bought elsewhere (self-hosted, opens the Supporter
 * sheet on its code field) or claim a GitHub sponsorship or merged pull request. Nothing when
 * neither applies. Once GitHub opens, the claim waits under its row (`pending`).
 */
function AlreadySupporterGroup(props: Readonly<{
    onPasteCode: (() => void) | null;
    showGitHub: boolean;
    onGitHubOpened: () => void;
    githubReturnNotice?: string;
    pending: React.ReactNode;
}>) {
    const { onGitHubOpened } = props;
    const actions = React.useMemo(() => createDefaultActionExecutor(), []);
    const [githubPending, setGithubPending] = React.useState(false);
    const [githubFailed, setGithubFailed] = React.useState(false);
    const claimGitHub = React.useCallback(async () => {
        setGithubPending(true);
        setGithubFailed(false);
        try {
            const result = await openSupporterGitHubLink(actions);
            if (result === 'opened') onGitHubOpened();
            if (result === 'unavailable') setGithubFailed(true);
        } catch {
            setGithubFailed(true);
        } finally {
            setGithubPending(false);
        }
    }, [actions, onGitHubOpened]);
    const { theme } = useUnistyles();
    if (!props.onPasteCode && !props.showGitHub) return null;
    return (
        <ItemGroup title={t('planSurface.alreadySupporter')}>
            {props.onPasteCode ? (
                <Item
                    testID="plan-already-paste-code"
                    title={t('planSurface.pasteCode')}
                    icon={<Icon name="key" size={22} color={theme.colors.text.secondary} />}
                    onPress={props.onPasteCode}
                />
            ) : null}
            {props.showGitHub ? (
                <Item
                    testID="plan-already-github"
                    title={t('planSurface.claimGitHubSponsor')}
                    subtitle={githubFailed ? t('planSurface.checkFailed') : props.githubReturnNotice}
                    icon={<Icon name="github-logo" size={22} color={theme.colors.text.secondary} />}
                    showChevron={false}
                    rightElement={<Icon name="arrow-square-out" size={16} color={theme.colors.text.secondary} />}
                    loading={githubPending}
                    onPress={githubPending ? undefined : () => void claimGitHub()}
                />
            ) : null}
            {props.showGitHub ? props.pending : null}
        </ItemGroup>
    );
}

/** How long "Copied" stays under the row before it reads as the plain action again. */
const COPIED_FEEDBACK_MS = 2_000;

/** A quiet row that copies the Account's own supporter code (`POST /v1/supporter/code`). */
function SupporterCodeCopyRow() {
    const [status, setStatus] = React.useState<'idle' | 'copied' | 'failed'>('idle');
    React.useEffect(() => {
        if (status !== 'copied') return undefined;
        const reset = setTimeout(() => setStatus('idle'), COPIED_FEEDBACK_MS);
        return () => clearTimeout(reset);
    }, [status]);
    const copy = React.useCallback(async () => {
        // The clipboard write starts in the press itself (WebKit), and takes the code once the server answers.
        const outcome = await writeResolvedClipboardTextFromUi(
            () => fetchAccountSupporter().then(({ record }) => record?.code).catch(() => undefined),
            writeClipboardStringSafeResult,
        );
        setStatus(isClipboardWriteCopied(outcome) ? 'copied' : 'failed');
    }, []);
    return (
        <Item
            testID="plan-supporter-copy-code"
            title={t('planSurface.copySupporterCode')}
            subtitle={status === 'copied' ? t('common.copied') : status === 'failed' ? t('planSurface.copySupporterCodeFailed') : undefined}
            showChevron={false}
            onPress={() => void copy()}
        />
    );
}

function MemberFact(props: Readonly<{ label: string; value: string | null }>) {
    if (props.value === null) return null;
    return (
        <View style={styles.fact}>
            <Text style={styles.factLabel}>{props.label}</Text>
            <Text style={styles.factValue}>{props.value}</Text>
        </View>
    );
}

function PendingCheckoutLine(props: Readonly<{ browserCheckout?: boolean; checking: boolean; onCheckAgain: () => Promise<unknown>; onCancel: () => void }>) {
    return (
        <SectionContentRow showDivider={false} testID="plan-checkout-pending"><View style={styles.pending}>
            <Text style={styles.pendingText}>
                {t(props.browserCheckout === false ? 'planSurface.restorePendingLine' : 'planSurface.pendingLine')}
            </Text>
            <View style={styles.ctaRow}>
                <RoundButton size="small" title={t('planSurface.checkAgain')} loading={props.checking} action={props.onCheckAgain} testID="plan-check-again" />
                <RoundButton size="small" display="inverted" title={t('planSurface.cancel')} onPress={props.onCancel} />
            </View>
        </View></SectionContentRow>
    );
}

const styles = StyleSheet.create((theme) => ({
    list: {
        paddingTop: 0,
    },
    passColumn: {
        alignItems: 'center',
        gap: 14,
    },
    supporterTenure: {
        ...Typography.variant('label'),
        color: theme.colors.text.secondary,
        maxWidth: 230,
        textAlign: 'center',
    },
    stateBody: {
        padding: 24,
        gap: 10,
        alignItems: 'flex-start',
    },
    stateTitle: {
        ...Typography.variant('heading'),
        color: theme.colors.text.primary,
    },
    stateText: {
        ...Typography.variant('reading'),
        color: theme.colors.text.secondary,
    },
    grow: {
        flex: 1,
    },
    offerRow: {
        flexDirection: 'row',
        gap: 36,
        padding: 28,
    },
    offerRowCompact: {
        flexDirection: 'column',
        gap: 24,
        padding: 20,
    },
    offerRowMirrored: {
        flexDirection: 'row-reverse',
    },
    contributorsLink: {
        alignItems: 'flex-start',
    },
    centerSelf: {
        alignSelf: 'center',
    },
    memberContent: {
        flex: 1,
        gap: 12,
    },
    headline: {
        ...Typography.variant('title'),
        color: theme.colors.text.primary,
    },
    planHeading: {
        gap: theme.space.s2,
    },
    planName: {
        ...Typography.variant('display'),
        color: theme.colors.text.primary,
    },
    planStatus: {
        ...Typography.variant('reading'),
        color: theme.colors.text.secondary,
        fontVariant: ['tabular-nums'],
    },
    thanksLine: {
        ...Typography.variant('heading'),
        color: theme.colors.text.primary,
    },
    body: {
        ...Typography.variant('reading'),
        color: theme.colors.text.secondary,
    },
    overdue: {
        ...Typography.variant('reading'),
        color: theme.colors.state.danger.foreground,
    },
    facts: {
        borderWidth: 1,
        borderRadius: 14,
        marginTop: 4,
    },
    // Wraps instead of squeezing: on a phone the value drops under its label whole rather than
    // breaking both into two-line fragments.
    fact: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'space-between',
        columnGap: 16,
        rowGap: 2,
        paddingHorizontal: 18,
        paddingVertical: 14,
    },
    factLabel: {
        ...Typography.variant('reading'),
        flexShrink: 0,
        color: theme.colors.text.secondary,
    },
    factValue: {
        ...Typography.variant('reading'),
        flexShrink: 1,
        textAlign: 'right',
        color: theme.colors.text.primary,
        fontVariant: ['tabular-nums'],
    },
    ctaRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 12,
    },
    pending: {
        gap: 10,
    },
    pendingText: {
        ...Typography.variant('reading'),
        color: theme.colors.text.primary,
    },
    statusLines: {
        gap: theme.space.s4,
    },
    statusLine: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    statusPlan: {
        ...Typography.variant('body', 'medium'),
        color: theme.colors.text.primary,
    },
    // The plans' notes: under the print, on its text edge, a glyph column so the lines share one edge.
    covered: {
        width: '100%',
        maxWidth: 300,
        paddingTop: theme.space.s8,
        paddingBottom: theme.space.s16,
    },
    // The full philosophy closes the page: a quiet paragraph on the page's text edge.
    foot: {
        paddingTop: theme.space.s8,
        paddingBottom: theme.space.s32,
    },
    footText: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
        maxWidth: 620,
    },
    trustText: {
        ...Typography.variant('body', 'medium'),
        color: theme.colors.text.primary,
        maxWidth: 620,
        marginBottom: theme.space.s8,
    },
    inlineError: {
        ...Typography.variant('body'),
        color: theme.colors.state.danger.foreground,
    },
}));
