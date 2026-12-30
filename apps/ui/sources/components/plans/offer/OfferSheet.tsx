import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { SupporterOfferV1 } from '@happier-dev/protocol';
import { BILLING_CHECKOUT_OPEN_ACTION_ID_V1, SUPPORTER_CODE_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/actions';

import { BillingCheckoutOpenResultV1Schema } from '@happier-dev/protocol/plans/accountPlanV1';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text, TextInput } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { CustomModalInjectedProps } from '@/modal';
import { AppIconTile } from '@/components/settings/appearance/appIcon/AppIconTile';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { useIsBottomSheet } from '@/modal/components/card/sheetDragDismiss';
import { HappierMetadata } from '@happier-dev/plugin-ui/presentation';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Icon } from '@/components/ui/icons/Icon';
import { SUPPORTER_PASS_STYLE_IDS } from '@/sync/domains/settings/registry/local/supporterPassStyleSetting';
import { useAccountPlan, useAccountPlanValue, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import { supportsHostedCheckout } from '@/sync/domains/purchases/purchaseFlow';
import { settleFirstSupporterRing, type FirstSupporterRingSettlement } from '@/sync/domains/purchases/settleFirstSupporterRing';
import type { Package } from '@/sync/domains/purchases/types';
import { shouldEnableSupporterRingForPurchase } from '@/sync/domains/plans/supporterPerks';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { openSupporterGitHubLink } from './openSupporterGitHubLink';
import { t } from '@/text';

import { formatMinorAmount, formatPlanCheckoutActionError, formatSupporterNumber, HOSTED_CHECKOUT_SELLER } from '../planSurfaceCopy';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SupporterPass } from '../pass/SupporterPass';
import { SupporterPassStylePicker } from '../pass/SupporterPassStylePicker';
import { SupporterThanksForAccount } from './SupporterThanks';
import { SUPPORTER_SHEET_PASS_WIDTH, useSupporterSheetRail } from './supporterSheetRail';
import { AmountPicker, resolveAmountMinor, type AmountChoice } from './AmountPicker';
import { PurchaseLegalFinePrint } from './PurchaseLegalFinePrint';
import { supporterCodeApplyError } from './supporterCodeApplyCopy';
import { checkCheckoutReceipt } from './checkCheckoutReceipt';

type Interval = 'monthly' | 'once';

type Step = 'choose' | 'pending' | 'thanks';

export type OfferSheetProps = CustomModalInjectedProps & Readonly<{
    offer: SupporterOfferV1;
    scope: ServerAccountScopeLifetime | null;
    actions?: ReturnType<typeof createDefaultActionExecutor>;
    loadStorePackages?: () => Promise<Package[]>;
    /** Web and desktop on a server other than Happier Cloud: "Already a supporter? Paste your code". */
    allowCodePaste: boolean;
    /** From `happier://settings/plan?supporterCode=…`: prefilled, applied only on a press. */
    prefilledCode: string | null;
    profileName?: string | null;
    /** The tab to open on, when it can be paid (Support again opens on Once). */
    initialInterval?: 'monthly' | 'once';
    /** The amount to open on, in that tab (the Company Supporter Pass opens on its one-time price). */
    initialAmountMinor?: number;
    previewIconId?: string;
}>;

const selectSupporterIdentity = (entry: AccountPlanEntry) => entry.data?.supporter ?? null;
const selectFirstRing = (entry: AccountPlanEntry) => shouldEnableSupporterRingForPurchase(entry.data);
const selectNextSupporterNumber = (entry: AccountPlanEntry) => entry.data?.nextSupporterNumber ?? null;

export function hasHostedCheckout(offer: SupporterOfferV1, interval: Interval): boolean {
    return offer.accountCheckoutAvailable?.[interval] ?? Boolean(offer.checkoutUrls?.[interval]);
}

function initialChoice(offer: SupporterOfferV1, interval: Interval, amountMinor?: number): AmountChoice {
    const presets = offer.presets[interval];
    if (amountMinor !== undefined) {
        return presets.includes(amountMinor) ? { presetMinor: amountMinor } : { otherText: String(amountMinor / 100) };
    }
    const suggested = interval === 'monthly' && presets.includes(offer.suggestedMonthlyMinor) ? offer.suggestedMonthlyMinor : presets[0];
    return suggested === undefined ? { otherText: '' } : { presetMinor: suggested };
}

/**
 * The Supporter sheet (plan 04 U4): choose monthly or once and an amount, finish in the browser,
 * then the thank-you with the pass turning to the person's number and the ring switch on.
 */
export function OfferSheet(props: OfferSheetProps) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const { offer, setChrome, scope, onClose, profileName } = props;
    const [step, setStep] = React.useState<Step>('choose');
    React.useEffect(() => {
        if (step === 'thanks') return;
        const retirement = scope?.onRetire(onClose);
        return () => retirement?.dispose();
    }, [onClose, scope, step]);
    const [interval, setInterval] = React.useState<Interval>(() =>
        hasHostedCheckout(offer, 'once') && (props.initialInterval === 'once' || !hasHostedCheckout(offer, 'monthly')) ? 'once' : 'monthly',
    );
    const [choice, setChoice] = React.useState<AmountChoice>(() =>
        initialChoice(offer, interval, interval === props.initialInterval ? props.initialAmountMinor : undefined));
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const [codeOpen, setCodeOpen] = React.useState(props.prefilledCode !== null);
    const [code, setCode] = React.useState(props.prefilledCode ?? '');
    const hosted = supportsHostedCheckout();
    const rail = useSupporterSheetRail();
    const gutter = useFlowSheetGutterPx();
    const actions = React.useMemo(() => props.actions ?? createDefaultActionExecutor(), [props.actions]);
    const [githubPending, setGithubPending] = React.useState(false);
    const claimGitHub = React.useCallback(async () => {
        setGithubPending(true);
        try {
            if (scope?.isCurrent() && await openSupporterGitHubLink(actions) === 'unavailable') setError(t('planSurface.checkFailed'));
        } finally {
            setGithubPending(false);
        }
    }, [actions, scope]);
    const { loadStorePackages } = props;
    const [storePackages, setStorePackages] = React.useState<Package[] | null>();
    const [storeAttempt, setStoreAttempt] = React.useState(0);
    React.useEffect(() => {
        if (!loadStorePackages) return;
        let current = true;
        setStorePackages(undefined);
        void loadStorePackages().then((packages) => {
            if (current) setStorePackages(packages);
        }).catch(() => {
            if (current) setStorePackages(null);
        });
        return () => { current = false; };
    }, [loadStorePackages, storeAttempt]);
    const storePricesUnavailable = storePackages === null;

    const supporter = useAccountPlan(selectSupporterIdentity, { enabled: scope?.isCurrent() === true });
    // The preview pass carries the number this purchase would give, when the server can say.
    const nextNumber = useAccountPlanValue(selectNextSupporterNumber);
    const joined = supporter?.active === true && supporter.number !== null;
    const enableRingByDefault = useAccountPlanValue(selectFirstRing);
    const [confirmedFirstSupport, setConfirmedFirstSupport] = React.useState<Readonly<{
        ringSettlement?: FirstSupporterRingSettlement;
        returning?: boolean;
    }> | null>(null);
    const confirmFirstSupport = React.useCallback((account: ServerAccountScopeLifetime, enableRing: boolean) => {
        setConfirmedFirstSupport({ ringSettlement: settleFirstSupporterRing(actions, account, enableRing) });
    }, [actions]);
    const pendingCheckout = React.useRef<{
        checkoutId?: string;
        acceptsSupporterCode: boolean;
        joinedAtStart: boolean;
        scope: ServerAccountScopeLifetime;
        enableRingByDefault: boolean;
    } | null>(null);

    // The purchase receipt confirms this flow. The Account fact supplies the pass number.
    React.useEffect(() => {
        if (scope?.isCurrent() && confirmedFirstSupport && joined) setStep('thanks');
    }, [confirmedFirstSupport, joined, scope]);

    // Paid and confirmed, with only the pass number still to arrive: nothing is left to finish in a
    // browser, and going back to the amounts would invite a second purchase.
    const paidAwaitingNumber = step === 'pending' && confirmedFirstSupport !== null;

    const amountMinor = resolveAmountMinor(choice);
    const belowMinimum = amountMinor !== null && amountMinor < offer.minimumMinor;
    const checkoutAvailable = hasHostedCheckout(offer, interval);
    const amountLabel = amountMinor !== null ? formatMinorAmount(amountMinor, offer.currency) : null;
    const minimumReason = t('planSurface.minimumAmount', { amount: formatMinorAmount(offer.minimumMinor, offer.currency) });
    const disabledReason = !checkoutAvailable
        ? t('planSurface.checkoutUnavailable')
        : amountMinor === null || belowMinimum ? minimumReason : null;

    const pay = React.useCallback(async (storeProductId?: string) => {
        if (hosted && (amountMinor === null || belowMinimum || !checkoutAvailable)) return;
        if (!scope?.isCurrent()) {
            setError(t('planSurface.checkoutUnavailable'));
            return;
        }
        setBusy(true);
        setError(null);
        const joinedAtStart = joined;
        try {
            const result = await actions.executeConfirmed(BILLING_CHECKOUT_OPEN_ACTION_ID_V1, {
                offerId: 'supporter',
                interval: hosted && interval === 'monthly' ? 'month' : 'once',
                ...(hosted && amountMinor !== null ? { amountMinor } : {}),
                ...(storeProductId === undefined ? {} : { storeProductId }),
            }, { surface: 'ui', serverId: scope.scope.serverId, expectedAccountId: scope.scope.accountId });
            if (!scope.isCurrent()) return;
            if (!result.ok) {
                setError(formatPlanCheckoutActionError(result.errorCode));
                return;
            }
            const opened = BillingCheckoutOpenResultV1Schema.parse(result.result);
            // Someone who already holds a number and buys again in the store is paid and confirmed:
            // thanked again at once, with the ring left as they set it.
            if (joinedAtStart && opened.storePurchaseCompleted) {
                setConfirmedFirstSupport({ returning: true });
                return;
            }
            if (joinedAtStart && opened.checkoutId === undefined) {
                onClose();
                return;
            }
            pendingCheckout.current = {
                checkoutId: opened.checkoutId,
                acceptsSupporterCode: !opened.storePurchaseCompleted && opened.checkoutId === undefined,
                joinedAtStart,
                enableRingByDefault,
                scope,
            };
            if (opened.storePurchaseCompleted) confirmFirstSupport(scope, enableRingByDefault);
            setStep('pending');
        } catch {
            setError(t('planSurface.checkoutOpenFailed'));
        } finally {
            setBusy(false);
        }
    }, [actions, amountMinor, belowMinimum, checkoutAvailable, confirmFirstSupport, enableRingByDefault, hosted, interval, joined, onClose, scope]);

    const { allowCodePaste } = props;
    const checkAgain = React.useCallback(async () => {
        const checkingSavedCode = step === 'choose' && allowCodePaste;
        if ((!checkingSavedCode && step !== 'pending') || busy || !scope?.isCurrent()) return;
        const pending = pendingCheckout.current;
        const checkout = checkingSavedCode
            ? { acceptsSupporterCode: true, joinedAtStart: joined, enableRingByDefault, scope }
            : pending;
        setBusy(true);
        setError(null);
        try {
            const result = await checkCheckoutReceipt(actions, checkout, () => pending === pendingCheckout.current);
            if (checkout && result.status === 'settled') {
                pendingCheckout.current = null;
                setStep('pending');
                // Someone who already supports is thanked again, with the ring left as they set it.
                if (checkout.joinedAtStart) setConfirmedFirstSupport({ returning: true });
                else confirmFirstSupport(checkout.scope, checkout.enableRingByDefault);
            } else if (result.status === 'refused') {
                pendingCheckout.current = null;
                setStep('choose');
                setError(result.message);
            } else if (result.status === 'failed') {
                setError(result.message);
            }
        } finally {
            setBusy(false);
        }
    }, [actions, allowCodePaste, busy, confirmFirstSupport, enableRingByDefault, joined, scope, step]);

    // The Home records the payment while this sheet waits: becoming a Supporter is the sign to read this checkout's receipt.
    const seenJoined = React.useRef(joined);
    React.useEffect(() => {
        if (busy) return;
        const seen = seenJoined.current;
        seenJoined.current = joined;
        if (joined && !seen && pendingCheckout.current?.checkoutId) void checkAgain();
    }, [busy, checkAgain, joined]);

    const applyCode = React.useCallback(async () => {
        if (!scope?.isCurrent()) return;
        setBusy(true);
        setError(null);
        const joinedAtStart = joined;
        try {
            const result = await actions.execute(SUPPORTER_CODE_APPLY_ACTION_ID_V1, { code: code.trim().toLowerCase() }, {
                surface: 'ui', serverId: scope.scope.serverId, expectedAccountId: scope.scope.accountId,
            });
            if (!scope.isCurrent()) return;
            if (result.ok) {
                if (!joinedAtStart) confirmFirstSupport(scope, enableRingByDefault);
            } else setError(supporterCodeApplyError(result.errorCode));
        } finally {
            setBusy(false);
        }
    }, [actions, code, confirmFirstSupport, enableRingByDefault, joined, scope]);

    // A phone sheet's footer holds only its actions, so the billing line and the legal links close the body there.
    const phoneSheet = useIsBottomSheet();
    const passStyles = SUPPORTER_PASS_STYLE_IDS.length;
    const perks = [
        { label: t('planSurface.perkKeyNumber'), value: nextNumber ? t('planSurface.perkValueNumberWith', { number: formatSupporterNumber(nextNumber) }) : t('planSurface.perkValueNumber'), icon: 'star' as const },
        { label: t('planSurface.perkKeyPass'), value: t('planSurface.perkValuePass', { count: passStyles }), icon: 'seal-check' as const },
        { label: t('planSurface.perkKeyRing'), value: t('planSurface.perkValueRing'), icon: 'user-circle' as const },
        { label: t('planSurface.perkKeyIcons'), value: t('planSurface.perkValueIcons'), icon: 'squares-four' as const },
        // A phone names both places in one row, so the whole offer stays above its button.
        ...(phoneSheet ? [
            { label: t('planSurface.perkKeyCredits'), value: t('planSurface.perkValueCreditsPhone'), icon: 'link' as const },
        ] : [
            { label: t('planSurface.perkKeyPage'), value: t('planSurface.perkValuePage'), icon: 'link' as const },
            { label: t('planSurface.perkKeyCredits'), value: t('planSurface.perkValueCredits'), icon: 'heart' as const },
        ]),
    ];
    // An amount under the minimum says so where the press would be, so the refusal needs no second line.
    const payTitle = checkoutAvailable && disabledReason ? disabledReason : amountLabel
        ? (interval === 'monthly' ? t('planSurface.payMonthly', { amount: amountLabel }) : t('planSurface.payOnce', { amount: amountLabel }))
        : t('planSurface.supportCta');
    // Only a monthly amount renews; the legal links stand under every way to pay.
    const billingNote = hosted
        ? (interval === 'monthly' ? t('planSurface.billingLine', { by: HOSTED_CHECKOUT_SELLER }) : t('planSurface.onceLine'))
        : null;

    // The live pass is what this sheet sells: beside the whole choice in the card's rail, or folded into a phone's head.
    const pass = React.useMemo(() => (
        <View style={styles.pass}>
            <SupporterPass editionLabel={t('planSurface.passSupporterEdition')} identity={null} previewNumber={nextNumber} width={rail ? SUPPORTER_SHEET_PASS_WIDTH.wide : SUPPORTER_SHEET_PASS_WIDTH.compact} />
            <SupporterPassStylePicker show={rail ? 'all' : 'swatches'} />
        </View>
    ), [nextNumber, rail]);
    React.useEffect(() => {
        // The thank-you step publishes its own head and Done.
        if (step === 'thanks') return;
        setChrome?.({
            kind: 'card',
            header: 'question',
            screenKey: step,
            title: paidAwaitingNumber ? t('planSurface.thanksTitle') : t('planSurface.sheetTitle'),
            subtitle: paidAwaitingNumber ? t('planSurface.paidPendingLine')
                : step === 'pending' ? t('planSurface.pendingLine') : t('planSurface.sheetLeadShort'),
            testID: 'supporter-offer-sheet',
            scrollHost: 'bounded',
            phonePresentation: 'sheet',
            dimensions: { size: 'md' },
            headerTop: rail ? null : pass,
            ...(rail ? { aside: pass } : {}),
            footer: (
                <View style={phoneSheet && (hosted || step === 'pending') ? styles.phoneFooter : undefined}>
                    <ModalCardFooterActions
                        lead={storePricesUnavailable && step === 'choose' ? (
                            <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
                                {t('planSurface.storePricesUnavailable')}
                            </Text>
                        ) : purchaseNote(billingNote, phoneSheet)}
                    >
                        {paidAwaitingNumber ? (
                            <RoundButton title={t('planSurface.done')} size="small" display="inverted" onPress={onClose} testID="supporter-pending-done" />
                        ) : step === 'pending' ? (
                            <RoundButton title={t('planSurface.cancel')} size="small" display="inverted" onPress={() => {
                                pendingCheckout.current = null;
                                setConfirmedFirstSupport(null);
                                setStep('choose');
                            }} />
                        ) : null}
                        {step === 'pending' ? (
                            <RoundButton title={t('planSurface.checkAgain')} size="small" loading={busy} action={checkAgain} testID="supporter-check-again" />
                        ) : hosted ? (
                            <RoundButton
                                testID="supporter-checkout-cta"
                                size="small"
                                title={payTitle}
                                disabled={disabledReason !== null || busy}
                                accessibilityHint={disabledReason ?? undefined}
                                loading={busy}
                                onPress={() => void pay()}
                            />
                        ) : storePricesUnavailable ? (
                            <RoundButton
                                size="small"
                                title={t('planSurface.retry')}
                                onPress={() => {
                                    setStorePackages(undefined);
                                    setStoreAttempt(attempt => attempt + 1);
                                }}
                            />
                        ) : null}
                    </ModalCardFooterActions>
                </View>
            ),
        });
    }, [billingNote, busy, checkAgain, disabledReason, hosted, onClose, paidAwaitingNumber, pass, pay, payTitle, phoneSheet, rail, setChrome, step, storePricesUnavailable]);

    if (step === 'thanks' && scope && confirmedFirstSupport) {
        return (
            <SupporterThanksForAccount
                scope={scope}
                ringSettlement={confirmedFirstSupport.ringSettlement}
                returning={confirmedFirstSupport.returning}
                editionLabel={t('planSurface.passSupporterEdition')}
                profileName={profileName ?? null}
                onClose={onClose}
                setChrome={setChrome}
            />
        );
    }

    // What every amount brings; it stays in place while the checkout is open in the browser.
    const pack = (
        <HappierMetadata
            presentation="leaders"
            theme={pluginTheme}
            entries={perks.map((perk) => ({
                label: perk.label,
                value: perk.value,
                glyph: <Icon name={perk.icon} size={13} color={theme.colors.text.secondary} />,
            }))}
        />
    );

    if (step === 'pending') {
        return <View style={[styles.body, { paddingHorizontal: gutter }]} testID="supporter-pending">{pack}{error ? <Text style={styles.error} testID="supporter-offer-error" accessibilityRole="alert" accessibilityLiveRegion="polite">{error}</Text> : null}</View>;
    }

    return (
        <View style={[styles.body, { paddingHorizontal: gutter }]} testID="supporter-choose">
            {pack}
            <View style={styles.choose}>
                {props.previewIconId && <AppIconTile iconId={props.previewIconId} />}
                {hosted ? <>
                    <SegmentedTabBar
                        testIDPrefix="supporter-interval"
                        tabs={[
                            { id: 'monthly', label: t('planSurface.monthly') },
                            { id: 'once', label: t('planSurface.once') },
                        ]}
                        activeTabId={interval}
                        onSelectTab={(next) => {
                            setInterval(next);
                            setChoice(initialChoice(offer, next));
                        }}
                    />
                    <AmountPicker
                        presetsMinor={offer.presets[interval]}
                        suggestedMinor={interval === 'monthly' ? offer.suggestedMonthlyMinor : null}
                        currency={offer.currency}
                        choice={choice}
                        onChange={setChoice}
                        disabled={busy}
                    />
                    {!checkoutAvailable ? <Text style={styles.reason}>{t('planSurface.checkoutUnavailable')}</Text> : null}
                </> : (
                    <View style={styles.storeTiers}>
                        {loadStorePackages && storePackages === undefined ? (
                            <Text style={styles.reason} testID="supporter-store-prices-loading" accessibilityLabel={t('common.loading')}>—</Text>
                        ) : null}
                        {!loadStorePackages || storePackages?.length === 0 ? <Text style={styles.reason}>{t('planSurface.checkoutUnavailable')}</Text> : null}
                        {storePackages?.map((tier) => (
                            <RoundButton
                                key={tier.identifier}
                                size="normal"
                                title={t('planSurface.payOnce', { amount: tier.product.priceString })}
                                disabled={busy}
                                onPress={() => void pay(tier.product.identifier)}
                            />
                        ))}
                    </View>
                )}
                {/* The quiet ways in for someone who already supports: a code from another server, a GitHub sponsorship.
                    Web and desktop only; never on iOS or Android. */}
                {hosted || props.allowCodePaste ? (
                    codeOpen && props.allowCodePaste ? (
                        <View style={styles.codeRow} testID="supporter-offer-footer">
                            <TextInput
                                testID="supporter-code-input"
                                value={code}
                                onChangeText={setCode}
                                placeholder={t('planSurface.pasteCode')}
                                accessibilityLabel={t('planSurface.pasteCode')}
                                autoCapitalize="none"
                                autoCorrect={false}
                                style={[styles.codeInput, { borderColor: theme.colors.border.default }]}
                            />
                            <RoundButton title={t('planSurface.applyCode')} size="small" loading={busy} disabled={!code.trim()} action={applyCode} testID="supporter-code-apply" />
                        </View>
                    ) : (
                        <View style={styles.alreadyLine} testID="supporter-offer-footer">
                            <Text variant="meta" style={styles.secondary}>{t('planSurface.alreadySupporter')}</Text>
                            {allowCodePaste ? (
                                <>
                                    <TextLinkButton size="meta" tone="strong" label={t('planSurface.pasteCodeShort')} onPress={() => setCodeOpen(true)} testID="supporter-code-open" />
                                    <Text variant="meta" style={styles.secondary} accessible={false} aria-hidden>·</Text>
                                    <TextLinkButton size="meta" tone="strong" label={t('planSurface.checkAgain')} disabled={busy} onPress={() => void checkAgain()} testID="supporter-offer-check-again" />
                                </>
                            ) : null}
                            {props.allowCodePaste && hosted ? (
                                <Text variant="meta" style={styles.secondary} accessible={false} aria-hidden>·</Text>
                            ) : null}
                            {hosted ? (
                                <TextLinkButton size="meta" tone="strong" label={t('planSurface.claimGitHubShort')} disabled={githubPending} onPress={() => void claimGitHub()} testID="supporter-github-claim" />
                            ) : null}
                        </View>
                    )
                ) : null}
                {error ? <Text style={styles.error} testID="supporter-offer-error" accessibilityRole="alert" accessibilityLiveRegion="polite">{error}</Text> : null}
            </View>
        </View>
    );
}

/** How the purchase bills (when it renews or is one payment) and the legal links: by the button, on every way to pay. */
function purchaseNote(billingNote: string | null, centered: boolean) {
    return (
        <View style={styles.footerNote} testID="supporter-purchase-note">
            {billingNote ? <Text variant="meta" style={[styles.secondary, centered ? styles.centered : null]}>{billingNote}</Text> : null}
            <PurchaseLegalFinePrint align={centered ? 'center' : 'start'} />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    phoneFooter: {
        borderTopColor: theme.colors.border.default,
        borderTopWidth: StyleSheet.hairlineWidth,
        paddingTop: theme.space.s8,
    },
    body: {
        gap: theme.space.s20,
    },
    pass: {
        alignItems: 'center',
        gap: theme.space.s8,
    },
    choose: {
        gap: theme.space.s12,
    },
    storeTiers: {
        gap: theme.space.s8,
    },
    alreadyLine: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'center',
        columnGap: theme.space.s8,
        rowGap: theme.space.s4,
    },
    centered: {
        textAlign: 'center',
    },
    footerNote: {
        gap: theme.space.s2,
        flexShrink: 1,
    },
    secondary: {
        color: theme.colors.text.secondary,
    },
    error: {
        ...Typography.variant('body'),
        color: theme.colors.state.danger.foreground,
    },
    reason: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    codeRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    codeInput: {
        ...Typography.variant('body'),
        ...Typography.mono(),
        flex: 1,
        borderWidth: 1,
        borderRadius: 10,
        paddingHorizontal: theme.space.s10,
        paddingVertical: theme.space.s8,
        color: theme.colors.text.primary,
    },
}));
