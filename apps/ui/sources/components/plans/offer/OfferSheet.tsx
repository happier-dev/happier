import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { SupporterOfferV1 } from '@happier-dev/protocol';
import { BILLING_CHECKOUT_OPEN_ACTION_ID_V1, BILLING_REFRESH_ACTION_ID_V1, SUPPORTER_CODE_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/actions';
import { SUPPORTER_GITHUB_LINK_ACTION_ID_V1 } from '@happier-dev/protocol/actions';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text, TextInput } from '@/components/ui/text/Text';
import { AppIconTile } from '@/components/settings/appearance/appIcon/AppIconTile';
import { Typography } from '@/constants/Typography';
import type { CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useIsBottomSheet } from '@/modal/components/card/sheetDragDismiss';
import { HappierMetadata } from '@happier-dev/plugin-ui/presentation';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Icon } from '@/components/ui/icons/Icon';
import { SUPPORTER_PASS_STYLE_IDS } from '@/sync/domains/settings/registry/local/supporterPassStyleSetting';
import { useAccountPlanValue, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import { supportsHostedCheckout } from '@/sync/domains/purchases/purchaseFlow';
import type { Package } from '@/sync/domains/purchases/types';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { t } from '@/text';
import { useWindowWidthAtLeast } from '@/utils/platform/useViewportClass';

import { formatMinorAmount, formatPlanCheckoutActionError, formatSupporterNumber } from '../planSurfaceCopy';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SupporterPass } from '../pass/SupporterPass';
import { SupporterPassStylePicker } from '../pass/SupporterPassStylePicker';
import { SUPPORTER_SHEET_PASS_WIDTH, SUPPORTER_SHEET_WIDE_MIN_WINDOW_PX, SupporterThanksForAccount } from './SupporterThanks';
import { AmountPicker, resolveAmountMinor, type AmountChoice } from './AmountPicker';
import { PurchaseLegalFinePrint } from './PurchaseLegalFinePrint';
import { supporterCodeApplyError } from './supporterCodeApplyCopy';

type Interval = 'monthly' | 'once';

type Step = 'choose' | 'pending' | 'thanks';

export type OfferSheetProps = CustomModalInjectedProps & Readonly<{
    offer: SupporterOfferV1;
    accountId: string;
    storePackages?: Promise<Package[]> | null;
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
const selectNextSupporterNumber = (entry: AccountPlanEntry) => entry.data?.nextSupporterNumber ?? null;

function hasHostedCheckout(offer: SupporterOfferV1, interval: Interval): boolean {
    return offer.accountCheckoutAvailable?.[interval] === true || Boolean(offer.checkoutUrls?.[interval]);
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
    const { offer, setChrome } = props;
    const [step, setStep] = React.useState<Step>('choose');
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
    // The pass and its story sit side by side on a dialog-wide sheet and stack on a phone.
    // Side by side needs the whole 760 pt dialog and its window margins: the pass beside the choice.
    const wide = useWindowWidthAtLeast(SUPPORTER_SHEET_WIDE_MIN_WINDOW_PX);
    const actions = React.useMemo(() => createDefaultActionExecutor(), []);
    const [githubPending, setGithubPending] = React.useState(false);
    const claimGitHub = React.useCallback(async () => {
        setGithubPending(true);
        try {
            const result = await actions.execute(SUPPORTER_GITHUB_LINK_ACTION_ID_V1, {}, { surface: 'ui' });
            if (!result.ok) setError(t('planSurface.checkFailed'));
        } finally {
            setGithubPending(false);
        }
    }, [actions]);
    const [storePackages, setStorePackages] = React.useState<Package[] | null>(() => props.storePackages ? null : []);
    React.useEffect(() => {
        if (!props.storePackages) return;
        let current = true;
        void props.storePackages.then((packages) => {
            if (current) setStorePackages(packages);
        });
        return () => { current = false; };
    }, [props.storePackages]);

    const supporter = useAccountPlanValue(selectSupporterIdentity);
    // The preview pass carries the number this purchase would give, when the server can say.
    const nextNumber = useAccountPlanValue(selectNextSupporterNumber);
    const joined = supporter?.active === true && supporter.number !== null;
    const [confirmedFirstSupport, setConfirmedFirstSupport] = React.useState(false);
    const pendingCheckout = React.useRef<{
        checkoutId?: string;
        joinedAtStart: boolean;
        scope: NonNullable<ReturnType<typeof captureActiveServerAccountScopeLifetime>>;
    } | null>(null);

    // The purchase receipt confirms this flow. The Account fact supplies the pass number.
    const { onClose, profileName } = props;
    React.useEffect(() => {
        if (confirmedFirstSupport && joined) setStep('thanks');
    }, [confirmedFirstSupport, joined]);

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
        const scope = captureActiveServerAccountScopeLifetime();
        if (!scope?.isCurrent() || scope.scope.accountId !== props.accountId) {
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
            if (result.result.storePurchaseCompleted) setConfirmedFirstSupport(!joinedAtStart);
            else pendingCheckout.current = { checkoutId: result.result.checkoutId, joinedAtStart, scope };
            setStep('pending');
        } catch {
            setError(t('planSurface.checkoutOpenFailed'));
        } finally {
            setBusy(false);
        }
    }, [actions, amountMinor, belowMinimum, checkoutAvailable, hosted, interval, joined, props.accountId]);

    const checkAgain = React.useCallback(async () => {
        if (step !== 'pending' || busy) return;
        const checkout = pendingCheckout.current;
        if (checkout && !checkout.scope.isCurrent()) return;
        setBusy(true);
        setError(null);
        try {
            const result = await actions.execute(BILLING_REFRESH_ACTION_ID_V1, checkout?.checkoutId ? { checkoutId: checkout.checkoutId } : {}, {
                surface: 'ui', serverId: checkout?.scope.scope.serverId, expectedAccountId: checkout?.scope.scope.accountId,
            });
            if (checkout && (checkout !== pendingCheckout.current || !checkout.scope.isCurrent())) return;
            if (!result.ok) {
                setError(t('planSurface.checkFailed'));
                return;
            }
            const receipt = result.result.checkoutReceipt;
            if (checkout && receipt?.status === 'settled') {
                pendingCheckout.current = null;
                if (checkout.joinedAtStart) setStep('choose');
                else setConfirmedFirstSupport(true);
            } else if (receipt?.status === 'refused') {
                pendingCheckout.current = null;
                setStep('choose');
                setError(formatPlanCheckoutActionError(receipt.reason));
            }
        } catch {
            setError(t('planSurface.checkFailed'));
        } finally {
            setBusy(false);
        }
    }, [actions, busy, step]);

    const applyCode = React.useCallback(async () => {
        setBusy(true);
        setError(null);
        const joinedAtStart = joined;
        try {
            const result = await actions.execute(SUPPORTER_CODE_APPLY_ACTION_ID_V1, { code: code.trim().toLowerCase() }, { surface: 'ui' });
            if (result.ok) setConfirmedFirstSupport(!joinedAtStart);
            else setError(supporterCodeApplyError(result.errorCode));
        } finally {
            setBusy(false);
        }
    }, [actions, code, joined]);

    const passStyles = SUPPORTER_PASS_STYLE_IDS.length;
    const perks = [
        { label: t('planSurface.perkKeyNumber'), value: nextNumber ? t('planSurface.perkValueNumberWith', { number: formatSupporterNumber(nextNumber) }) : t('planSurface.perkValueNumber'), icon: 'star' as const },
        { label: t('planSurface.perkKeyPass'), value: t('planSurface.perkValuePass', { count: passStyles }), icon: 'user-circle' as const },
        { label: t('planSurface.perkKeyRing'), value: t('planSurface.perkValueRing'), icon: 'heart' as const },
        { label: t('planSurface.perkKeyPage'), value: t('planSurface.perkValuePage'), icon: 'link' as const },
        { label: t('planSurface.perkKeyCredits'), value: t('planSurface.perkValueCredits'), icon: 'list' as const },
    ];
    const payTitle = amountLabel
        ? (interval === 'monthly' ? t('planSurface.payMonthly', { amount: amountLabel }) : t('planSurface.payOnce', { amount: amountLabel }))
        : t('planSurface.supportCta');
    // Only a monthly amount renews; the legal links stand under every way to pay.
    const billingNote = hosted
        ? (interval === 'monthly' ? t('planSurface.billedMonthlyCancel') : t('planSurface.onceLine'))
        : null;

    // A phone sheet's footer holds only its actions, so the billing line and the legal links close the body there.
    const phoneSheet = useIsBottomSheet();
    React.useEffect(() => {
        // The thank-you step publishes its own head and Done.
        if (step === 'thanks') return;
        setChrome?.({
            kind: 'card',
            header: 'question',
            screenKey: step,
            title: t('planSurface.sheetTitle'),
            subtitle: step === 'pending' ? t('planSurface.pendingLine') : t('planSurface.sheetLeadShort'),
            testID: 'supporter-offer-sheet',
            scrollHost: 'bounded',
            phonePresentation: 'sheet',
            dimensions: { width: 760, maxHeightRatio: 0.9, size: 'dialog' },
            footer: (
                <View style={phoneSheet && (hosted || step === 'pending') ? styles.phoneFooter : undefined}>
                    <ModalCardFooterActions
                        {...(phoneSheet ? {} : { lead: purchaseNote(billingNote) })}
                    >
                        {step === 'pending' ? (
                            <RoundButton title={t('planSurface.cancel')} size="small" display="inverted" onPress={() => {
                                pendingCheckout.current = null;
                                setConfirmedFirstSupport(false);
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
                        ) : null}
                    </ModalCardFooterActions>
                </View>
            ),
        });
    }, [billingNote, busy, checkAgain, disabledReason, hosted, pay, payTitle, phoneSheet, setChrome, step]);

    const pass = (
        <View style={[styles.passColumn, wide ? styles.passColumnWide : null]}>
            <SupporterPass editionLabel={t('planSurface.passSupporterEdition')} identity={null} previewNumber={nextNumber} width={wide ? SUPPORTER_SHEET_PASS_WIDTH.wide : SUPPORTER_SHEET_PASS_WIDTH.compact} />
            {step === 'choose' ? <SupporterPassStylePicker /> : null}
        </View>
    );

    if (step === 'thanks') {
        return (
            <SupporterThanksForAccount
                editionLabel={t('planSurface.passSupporterEdition')}
                profileName={profileName ?? null}
                onClose={onClose}
                setChrome={setChrome}
            />
        );
    }

    if (step === 'pending') {
        return <View style={styles.body} testID="supporter-pending">{pass}{error ? <Text style={styles.error} testID="supporter-offer-error">{error}</Text> : null}{phoneSheet ? purchaseNote(billingNote) : null}</View>;
    }

    return (
        <View style={[styles.body, wide ? styles.bodyWide : null]} testID="supporter-choose">
            {pass}
            <View style={styles.choose} testID="supporter-offer-hero">
                {props.previewIconId && <AppIconTile iconId={props.previewIconId} />}
                <HappierMetadata
                    presentation="leaders"
                    theme={pluginTheme}
                    title={t('planSurface.packTitle')}
                    entries={perks.map((perk) => ({
                        label: perk.label,
                        value: perk.value,
                        glyph: <Icon name={perk.icon} size={13} color={theme.colors.text.secondary} />,
                    }))}
                />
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
                    {disabledReason && 'otherText' in choice ? <Text style={styles.reason}>{disabledReason}</Text> : null}
                    {!checkoutAvailable ? <Text style={styles.reason}>{t('planSurface.checkoutUnavailable')}</Text> : null}
                </> : (
                    <View style={styles.storeTiers}>
                        {storePackages?.length === 0 ? <Text style={styles.reason}>{t('planSurface.checkoutUnavailable')}</Text> : null}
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
                            {props.allowCodePaste ? (
                                <TextLinkButton size="meta" tone="strong" label={t('planSurface.pasteCodeShort')} onPress={() => setCodeOpen(true)} testID="supporter-code-open" />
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
                {error ? <Text style={styles.error} testID="supporter-offer-error">{error}</Text> : null}
                {phoneSheet ? purchaseNote(billingNote) : null}
            </View>
        </View>
    );
}

/** How the purchase bills (when it renews or is one payment) and the legal links: on every way to pay. */
function purchaseNote(billingNote: string | null) {
    return (
        <View style={styles.footerNote} testID="supporter-purchase-note">
            {billingNote ? <Text variant="meta" style={styles.secondary}>{billingNote}</Text> : null}
            <PurchaseLegalFinePrint />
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
        paddingHorizontal: theme.space.s24,
        gap: theme.space.s20,
        alignItems: 'stretch',
    },
    // Wide: the pass stands beside the choice, its top level with the facts.
    bodyWide: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s24,
    },
    passColumn: {
        alignItems: 'center',
        gap: theme.space.s12,
    },
    // Beside the choice the column holds the seven swatches on one line; the finish wraps under them.
    passColumnWide: {
        width: 260,
    },
    choose: {
        flex: 1,
        minWidth: 0,
        gap: theme.space.s16,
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
