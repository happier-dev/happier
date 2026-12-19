import * as React from 'react';
import { View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { StyleSheet } from 'react-native-unistyles';
import { SUPPORTER_RING_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
// Reanimated timings need its own worklet easing; the plain token holds React Native's.
import { reanimatedMotionTokens as motionTokens } from '@/components/ui/motion/reanimatedMotionTokens';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useAccountPlanValue, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import { useAccountSupporterRingVisible } from '@/sync/domains/plans/useAccountSupporterRingVisible';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { t } from '@/text';
import { SupporterPerkRows } from '@/components/settings/plans/SupporterPerkRows';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { resolveAppIconHost } from '@/components/settings/appearance/appIcon/appIconHost';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { hasSupporterPerks } from '@/sync/domains/plans/supporterPerks';

import { formatSupporterNumber } from '../planSurfaceCopy';
import type { SupporterPassIdentity } from '../pass/SupporterPass';
import { PASS_ASSEMBLE_MS, PASS_TURN_MS, SupporterPassMoment } from '../pass/SupporterPassMoment';
import { SUPPORTER_SHEET_PASS_WIDTH, useSupporterSheetRail } from './supporterSheetRail';

/** On a phone the thank-you's pass leads the sheet, larger than the one the purchase folded into its head. */
const SUPPORTER_THANKS_PHONE_PASS_WIDTH_PX = 156;

/**
 * The Supporter thank-you (plan 04 `sp2Sup.done`): the last step of the Supporter sheet, and a
 * one-step sheet of its own after a paid plan. The head thanks the person by name with their number;
 * the pass turns over to that number in the rail the purchase showed it in (`SupporterPassMoment`, the
 * flow's signature moment), or over the words on a phone. Beside it, the perks the person controls
 * (the ring, on, and the credits opt-in); Done ends the flow in the footer.
 *
 * The caller owns where the ring is stored, so the purchase flow writes the account and the
 * Developer preview only flips a local value.
 */
export function SupporterThanks(props: Readonly<{
    /** The edition the pass prints: the plan bought (Plus, Pro) or the Supporter pack. */
    editionLabel?: string;
    /** Null keeps the pass blank until the number arrives; it turns over once it has assembled. */
    identity: SupporterPassIdentity | null;
    /** Someone who already held a number and supports again: thanked again. */
    returning?: boolean;
    ring: boolean;
    /** The ring also shows on the Account's published public profile, so the hint says so. */
    hasPublishedPublicProfile?: boolean;
    onRingChange: (visible: boolean) => void;
    /** The credits opt-in (name on the supporters page): the Account's own thank-you; a preview leaves it out. */
    credits?: boolean;
    error: string | null;
    onDone: () => void;
    onOpenAppIcon?: () => void;
    /** The hosting sheet's chrome: the thank-you names its question head, its pass's rail and its Done footer. */
    setChrome?: CustomModalInjectedProps['setChrome'];
}>) {
    const styles = stylesheet;
    const animate = !useReducedMotionPreference();
    // The rail the Supporter sheet showed the pass in is where it turns over; without one it leads the body.
    const rail = useSupporterSheetRail() && props.setChrome !== undefined;
    const number = props.identity ? formatSupporterNumber(props.identity.number) : '';
    const name = props.identity?.name?.trim() || null;
    const editionLabel = props.editionLabel ?? t('planSurface.passSupporterEdition');
    const { identity, setChrome, onDone, onOpenAppIcon, returning } = props;
    const moment = React.useMemo(() => (
        <SupporterPassMoment
            editionLabel={editionLabel}
            identity={identity}
            digits={number}
            width={rail ? SUPPORTER_SHEET_PASS_WIDTH.wide : SUPPORTER_THANKS_PHONE_PASS_WIDTH_PX}
        />
    ), [editionLabel, identity, number, rail]);

    // A result step: the head says thank you by name and the number; Done ends the flow.
    React.useEffect(() => {
        setChrome?.({
            kind: 'card',
            header: 'question',
            headerTop: null,
            screenKey: 'thanks',
            title: returning
                ? (name ? t('planSurface.thanksAgainTitleNamed', { name }) : t('planSurface.thanksAgainTitle'))
                : name ? t('planSurface.thanksTitleNamed', { name }) : t('planSurface.thanksTitle'),
            subtitle: number ? t('planSurface.thanksBody', { number }) : null,
            testID: 'supporter-thanks-sheet',
            scrollHost: 'bounded',
            phonePresentation: 'sheet',
            ...(rail ? { aside: moment } : {}),
            footer: (
                <ModalCardFooterActions>
                    {onOpenAppIcon && (
                        <RoundButton title={t('settingsAppearance.appIcon.title')} size="small"
                            onPress={onOpenAppIcon} testID="supporter-thanks-app-icon" />
                    )}
                    <RoundButton title={t('planSurface.done')} size="small" onPress={onDone} testID="supporter-thanks-done" />
                </ModalCardFooterActions>
            ),
        });
    }, [moment, name, number, onDone, onOpenAppIcon, rail, returning, setChrome]);

    // The rows settle in as the pass turns over to its number. Under reduced motion they only fade; nothing rises.
    const controls = useSharedValue(0);
    React.useEffect(() => {
        controls.value = animate
            ? withDelay(PASS_ASSEMBLE_MS + PASS_TURN_MS * 0.6, withTiming(1, { duration: 420, easing: motionTokens.easing.standard }))
            : withTiming(1, { duration: motionTokens.durationMs.slow, easing: motionTokens.easing.standard });
        // The moment plays once per opening; a later preference change does not replay it.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const rise = animate ? 1 : 0;
    const controlsStyle = useAnimatedStyle(() => ({
        opacity: controls.value,
        transform: [{ translateY: (1 - controls.value) * 12 * rise }],
    }), [controls, rise]);

    return (
        <View testID="supporter-thanks" style={[styles.body, rail ? null : styles.bodyWithPass]}>
            {rail ? null : moment}
            <Animated.View style={[styles.rows, controlsStyle]}>
                <ItemGroup header="none" testID="supporter-thanks-perks">
                    <SupporterPerkRows
                        ring={props.ring}
                        onRingChange={props.onRingChange}
                        hasPublishedPublicProfile={props.hasPublishedPublicProfile}
                        credits={props.credits === true}
                    />
                </ItemGroup>
                {props.error ? <Text style={styles.error} testID="supporter-offer-error">{props.error}</Text> : null}
            </Animated.View>
        </View>
    );
}

const selectSupporter = (entry: AccountPlanEntry) => entry.data?.supporter ?? null;
const selectIconPerks = (entry: AccountPlanEntry) => hasSupporterPerks(entry.data);

/**
 * The thank-you for this account's own purchase, whichever it was: the Supporter pack from its
 * sheet, or a paid plan from the plans page. The number and the ring come from the account
 * plan read. A first purchase can enable the ring. Later thank-yous keep the existing preference.
 */
type SupporterThanksPurchase = Readonly<{
    editionLabel: string;
    profileName: string | null;
    scope: ServerAccountScopeLifetime;
    enableRingByDefault: boolean;
    /** Already a numbered supporter before this purchase. */
    returning?: boolean;
}>;

export function SupporterThanksForAccount(props: SupporterThanksPurchase & Readonly<{
    onClose: () => void;
    setChrome?: CustomModalInjectedProps['setChrome'];
}>) {
    const supporter = useAccountPlanValue(selectSupporter);
    const ring = useAccountSupporterRingVisible();
    const iconPerks = useAccountPlanValue(selectIconPerks);
    const router = useRouter();
    const { onClose, scope, enableRingByDefault } = props;
    React.useEffect(() => {
        const retirement = scope.onRetire(onClose);
        return () => retirement.dispose();
    }, [onClose, scope]);
    const onOpenAppIcon = React.useCallback(() => {
        onClose();
        router.push(SETTINGS_ROUTES.appearanceAppIcon);
    }, [onClose, router]);
    const [error, setError] = React.useState<string | null>(null);
    const [hasPublishedPublicProfile, setHasPublishedPublicProfile] = React.useState(false);
    const actions = React.useMemo(createDefaultActionExecutor, []);
    // The server accepts the ring only for a numbered supporter, and a store purchase can be
    // confirmed a moment after this opens: the one write waits for the number.
    const numbered = supporter?.active === true && supporter.number !== null && supporter.number !== undefined;
    const ringWritten = React.useRef(false);
    React.useEffect(() => {
        if (ringWritten.current || !enableRingByDefault || !numbered || !scope.isCurrent()) return;
        ringWritten.current = true;
        void actions.execute(SUPPORTER_RING_SET_ACTION_ID_V1, { visible: true, includePublicProfile: true }, {
            surface: 'ui', serverId: scope.scope.serverId, expectedAccountId: scope.scope.accountId,
        }).then((execution) => {
            if (!scope.isCurrent()) return;
            if (!execution.ok) {
                setError(t('planSurface.ringFailed'));
                return;
            }
            const result = execution.result;
            if (typeof result === 'object' && result !== null && 'hasPublishedPublicProfile' in result) {
                setHasPublishedPublicProfile(result.hasPublishedPublicProfile === true);
            }
        }).catch(() => { if (scope.isCurrent()) setError(t('planSurface.ringFailed')); });
    }, [actions, enableRingByDefault, numbered, scope]);

    const number = supporter?.active ? supporter.number : null;
    const since = supporter?.since ?? null;
    const identity = React.useMemo(
        () => (number === null || number === undefined ? null : { number, name: props.profileName, sinceMs: since }),
        [number, props.profileName, since],
    );
    const onRingChange = React.useCallback(async (visible: boolean) => {
        if (!scope.isCurrent()) return;
        setError(null);
        const result = await actions.execute(SUPPORTER_RING_SET_ACTION_ID_V1, { visible }, {
            surface: 'ui', serverId: scope.scope.serverId, expectedAccountId: scope.scope.accountId,
        });
        if (scope.isCurrent() && !result.ok) setError(t('planSurface.ringFailed'));
    }, [actions, scope]);
    return (
        <SupporterThanks
            editionLabel={props.editionLabel}
            identity={identity}
            returning={props.returning}
            ring={ring}
            hasPublishedPublicProfile={hasPublishedPublicProfile}
            onRingChange={onRingChange}
            credits
            error={error}
            onDone={props.onClose}
            onOpenAppIcon={iconPerks && resolveAppIconHost() ? onOpenAppIcon : undefined}
            setChrome={props.setChrome}
        />
    );
}

function SupporterThanksModal(props: CustomModalInjectedProps & SupporterThanksPurchase) {
    return <SupporterThanksForAccount {...props} />;
}

/**
 * Opens the thank-you as its own one-step sheet, after a purchase made outside the Supporter sheet
 * (a paid plan from the plans page). The Supporter sheet shows the same step in place instead.
 */
export function showSupporterThanks(params: SupporterThanksPurchase): void {
    Modal.show({
        component: SupporterThanksModal,
        props: params,
        webPlacement: 'top',
        chrome: {
            kind: 'card',
            header: 'question',
            title: t('planSurface.thanksTitle'),
            phonePresentation: 'sheet',
            scrollHost: 'bounded',
            dimensions: { size: 'md' },
        },
    });
}

const stylesheet = StyleSheet.create((theme) => ({
    body: {
        alignItems: 'center',
        gap: theme.space.s24,
    },
    // Without a rail the pass leads the step, centred; the perk rows run the sheet's width under it.
    bodyWithPass: {
        paddingTop: theme.space.s8,
    },
    rows: {
        alignSelf: 'stretch',
        gap: theme.space.s8,
    },
    error: {
        ...Typography.variant('body'),
        color: theme.colors.state.danger.foreground,
        textAlign: 'center',
    },
}));
