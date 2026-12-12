import * as React from 'react';
import { Platform, useWindowDimensions, View, type PointerEvent, type ViewStyle } from 'react-native';
import Animated, {
    cancelAnimation,
    Easing,
    Extrapolation,
    interpolate,
    useAnimatedStyle,
    useSharedValue,
    withDelay,
    withRepeat,
    withSequence,
    withTiming,
    type SharedValue,
} from 'react-native-reanimated';
import Svg, { Defs, LinearGradient, RadialGradient, Rect, Stop } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { SUPPORTER_RING_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
// Reanimated timings need its own worklet easing; the plain token holds React Native's.
import { reanimatedMotionTokens as motionTokens } from '@/components/ui/motion/reanimatedMotionTokens';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useHostActivelyViewedEffect } from '@/utils/runtime/useHostActivelyViewed';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { putSupporterRing } from '@/sync/api/account/apiAccountPlan';
import { useAccountPlanValue, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { t } from '@/text';
import { useWindowWidthAtLeast } from '@/utils/platform/useViewportClass';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { resolveAppIconHost } from '@/components/settings/appearance/appIcon/appIconHost';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { hasSupporterPerks } from '@/sync/domains/plans/supporterPerks';
import { SupporterPerkRows } from '@/components/settings/plans/SupporterPerkRows';

import { formatSupporterNumber } from '../planSurfaceCopy';
import { SupporterPass, type SupporterPassIdentity } from '../pass/SupporterPass';

/**
 * The Supporter thank-you (plan 04 `sp2Sup.done`): the last step of the Supporter sheet, and a
 * one-step sheet of its own after Lite or Plus. The head thanks the person by name with their number;
 * in the body the pass assembles from gold digits and light, turns over to that number, then rests
 * as an object that floats and follows the pointer: the flow's signature moment. Under it, the perks
 * the person controls (the ring, on, and the credits opt-in); Done ends the flow in the footer.
 *
 * The caller owns where the ring is stored, so the purchase flow writes the account and the
 * Developer preview only flips a local value.
 *
 * Under reduced motion nothing travels: the pass fades in, cross-fades to its number and then rests
 * still.
 */

/** The flight into the pass; the turn to the number starts as the last arrivals land. */
const ASSEMBLE_MS = 760;
/** The pass's turn (two halves in `SupporterPass`) before the words and controls settle around it. */
const TURN_MS = motionTokens.durationMs.slow * 2;
/** Gold digits from the person's number, and smaller points of light streaming with them. */
const DIGIT_COUNT = 24;
const MOTE_COUNT = 28;
/** Departures spread over the first 40% of the flight, so they arrive as a stream, not a wall. */
const FLIGHT_STAGGER = 0.4;
/** Every flight ends inside the last 10% of the timeline: the stream closes right as the pass lands. */
const FLIGHT_TAIL = 0.1;
/** How far past the stage edge a flight starts, so it enters already moving. */
const EDGE_OVERSHOOT_PX = 24;
const GOLDEN_RATIO_FRACTION = 0.618034;
/** One full breath of the resting float, up and back. */
const FLOAT_HALF_MS = 3_200;
const FLOAT_RISE_PX = 5;
const TILT_MAX_DEG = { x: 7, y: 9 };
/** How far either side of the pass the flights start; a wider sheet clips them at its own edge. */
const SHEET_FLIGHT_HALF_WIDTH_MAX_PX = 380;
const PASS_ASPECT_RATIO = 0.72;
/**
 * On the web the turning pass and its sheen are compositor layers: the browser rotates the rasterised
 * art instead of repainting the dense SVG on every pointer frame. A web-only style, so not in the sheet.
 */
const PASS_LAYER = Platform.OS === 'web' ? ({ willChange: 'transform' } as unknown as ViewStyle) : null;

type Flight = Readonly<{
    /** A digit is drawn as text; a mote is a small glowing point. */
    char: string | null;
    fromX: number;
    fromY: number;
    toX: number;
    toY: number;
    /** Departure and travel time, as fractions of the shared timeline. */
    delay: number;
    span: number;
    size: number;
    /** How much the path curls on its way in, in radians. */
    turn: number;
}>;

/**
 * Where each flight starts and lands. Deterministic for a number, so a re-render never reshuffles a
 * flight in progress. Starts are spread round all four edges of the sheet's stage (a low-discrepancy walk
 * along each edge, so no edge clumps); landings gather tightly over the middle of the pass face.
 * Offsets are from the pass centre.
 */
function buildFlights(digits: string, halfWidth: number, halfHeight: number, passWidth: number): readonly Flight[] {
    const passHeight = passWidth / PASS_ASPECT_RATIO;
    const source = digits.length > 0 ? digits : '0000';
    const reachX = halfWidth + EDGE_OVERSHOOT_PX;
    const reachY = halfHeight + EDGE_OVERSHOOT_PX;
    const total = DIGIT_COUNT + MOTE_COUNT;
    return Array.from({ length: total }, (_, index) => {
        const digit = index % 2 === 0 && index / 2 < DIGIT_COUNT;
        const along = ((index * GOLDEN_RATIO_FRACTION) % 1) * 2 - 1;
        const edge = index % 4;
        const fromX = edge === 1 ? reachX : edge === 3 ? -reachX : along * reachX;
        const fromY = edge === 0 ? -reachY : edge === 2 ? reachY : along * reachY;
        const jitter = (index * 0.754877) % 1;
        const delay = (index / total) * FLIGHT_STAGGER;
        const landX = ((index * 0.381966) % 1) - 0.5;
        const landY = ((index * 0.569840) % 1) - 0.5;
        // Digits settle onto the face; motes sink into its centre.
        const gather = digit ? 0.42 : 0.18;
        return {
            char: digit ? source[(index / 2) % source.length]! : null,
            fromX,
            fromY,
            toX: landX * passWidth * gather,
            toY: landY * passHeight * gather,
            delay,
            span: 1 - delay - jitter * FLIGHT_TAIL,
            size: digit ? 15 + Math.round(jitter * 15) : 2.5 + jitter * 3.5,
            turn: (jitter - 0.5) * 0.9,
        };
    });
}

const AssemblingFlight = React.memo(function AssemblingFlight(props: Readonly<{ flight: Flight; progress: SharedValue<number>; color: string }>) {
    const { fromX, fromY, toX, toY, delay, span, turn, char } = props.flight;
    const mote = char === null;
    const style = useAnimatedStyle(() => {
        const local = Math.min(1, Math.max(0, (props.progress.value - delay) / span));
        // Digits ease in and out, lifting off and settling onto the card. Motes leave fast and
        // decelerate into it, which reads as light being drawn in rather than thrown.
        const eased = mote
            ? 1 - Math.pow(1 - local, 3)
            : local < 0.5 ? 4 * local * local * local : 1 - Math.pow(-2 * local + 2, 3) / 2;
        // The path curls inward: the start vector turns as it shortens.
        const swirl = (1 - eased) * turn;
        const cos = Math.cos(swirl);
        const sin = Math.sin(swirl);
        const startX = fromX * cos - fromY * sin;
        const startY = fromX * sin + fromY * cos;
        const x = startX + (toX - startX) * eased;
        const y = startY + (toY - startY) * eased;
        const opacity = interpolate(local, [0, 0.12, 0.8, 1], [0, 1, 0.95, 0], Extrapolation.CLAMP);
        return {
            opacity,
            transform: [{ translateX: x }, { translateY: y }, { scale: (mote ? 1.4 : 1.25) - eased * 0.75 }],
        };
    });
    if (mote) {
        const size = props.flight.size;
        return (
            <Animated.View
                style={[
                    stylesheet.mote,
                    { width: size, height: size, borderRadius: size / 2, marginLeft: -size / 2, marginTop: -size / 2, backgroundColor: props.color, shadowColor: props.color, shadowRadius: size * 1.6 },
                    style,
                ]}
            />
        );
    }
    return (
        <Animated.Text
            allowFontScaling={false}
            style={[
                stylesheet.glyph,
                { fontSize: props.flight.size, lineHeight: props.flight.size * 1.1, color: props.color, textShadowColor: props.color },
                style,
            ]}
        >
            {char}
        </Animated.Text>
    );
});

/** The pass's width in the Supporter sheet, so the thank-you turns over the same pass the sheet showed. */
export const SUPPORTER_SHEET_PASS_WIDTH = { wide: 210, compact: 156 } as const;
/** The sheet sets the pass beside its story from this window width; the thank-you sizes its pass the same way. */
export const SUPPORTER_SHEET_WIDE_MIN_WINDOW_PX = 840;

export function SupporterThanks(props: Readonly<{
    /** The edition the pass prints: the plan bought (Lite, Plus) or the Supporter pack. */
    editionLabel?: string;
    /** Null keeps the pass blank until the number arrives; it turns over once it has assembled. */
    identity: SupporterPassIdentity | null;
    ring: boolean;
    /** The ring also shows on the Account's published public profile, so the hint says so. */
    hasPublishedPublicProfile?: boolean;
    onRingChange: (visible: boolean) => void;
    /** The credits opt-in (name on the supporters page): the Account's own thank-you; a preview leaves it out. */
    credits?: boolean;
    error: string | null;
    onDone: () => void;
    onOpenAppIcon?: () => void;
    /** The hosting sheet's chrome: the thank-you names its question head and its Done footer. */
    setChrome?: CustomModalInjectedProps['setChrome'];
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { width, height } = useWindowDimensions();
    // Travel and perpetual drift: under reduced motion the pass and its rows simply fade in and the
    // pass rests still. The thank-you and the number are all there, without the flight.
    const animate = !useReducedMotionPreference();

    const wide = useWindowWidthAtLeast(SUPPORTER_SHEET_WIDE_MIN_WINDOW_PX);
    const passWidth = wide ? SUPPORTER_SHEET_PASS_WIDTH.wide : SUPPORTER_SHEET_PASS_WIDTH.compact;
    const passHeight = passWidth / PASS_ASPECT_RATIO;

    // The number is held back while the pass assembles, so the turn reveals it.
    const [assembled, setAssembled] = React.useState(false);
    React.useEffect(() => {
        const settle = setTimeout(() => setAssembled(true), animate ? ASSEMBLE_MS : motionTokens.durationMs.slow);
        return () => clearTimeout(settle);
        // The moment plays once per opening; a later preference change does not replay it.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const shownIdentity = assembled ? props.identity : null;

    const number = props.identity ? formatSupporterNumber(props.identity.number) : '';
    const name = props.identity?.name?.trim() || null;
    // The flights start just outside the sheet's sides and above and below the pass; the card clips them.
    const flights = React.useMemo(
        () => (animate ? buildFlights(number.replace(/\D/g, ''), Math.min(width, SHEET_FLIGHT_HALF_WIDTH_MAX_PX * 2) / 2, passHeight * 0.9, passWidth) : []),
        // Built once for the opening flight; resizing mid-flight keeps the paths already in the air.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [animate],
    );

    // A result step: the head says thank you by name and the number; Done ends the flow.
    const { setChrome, onDone, onOpenAppIcon } = props;
    React.useEffect(() => {
        setChrome?.({
            kind: 'card',
            header: 'question',
            screenKey: 'thanks',
            title: name ? t('planSurface.thanksTitleNamed', { name }) : t('planSurface.thanksTitle'),
            subtitle: number ? t('planSurface.thanksBody', { number }) : null,
            testID: 'supporter-thanks-sheet',
            scrollHost: 'bounded',
            phonePresentation: 'sheet',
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
    }, [name, number, onDone, onOpenAppIcon, setChrome]);

    const assemble = useSharedValue(animate ? 0 : 1);
    const stage = useSharedValue(0);
    const controls = useSharedValue(0);
    // 0.5 is the float's rest: level and centred. It breathes between 0 and 1 once the pass lands.
    const float = useSharedValue(0.5);
    const tiltX = useSharedValue(0);
    const tiltY = useSharedValue(0);

    const floatStartedRef = React.useRef(false);
    React.useEffect(() => {
        const fade = { duration: motionTokens.durationMs.slow, easing: motionTokens.easing.standard };
        stage.value = withTiming(1, fade);
        if (!animate) {
            controls.value = withTiming(1, fade);
            return undefined;
        }
        assemble.value = withTiming(1, { duration: ASSEMBLE_MS, easing: Easing.linear });
        controls.value = withDelay(ASSEMBLE_MS + TURN_MS * 0.6, withTiming(1, { duration: 420, easing: motionTokens.easing.standard }));
        return () => {
            cancelAnimation(assemble);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Pause the perpetual resting float whenever the app is backgrounded or inactive, without re-rendering.
    useHostActivelyViewedEffect((viewed) => {
        if (!animate || !viewed) {
            cancelAnimation(float);
            return undefined;
        }
        const delayMs = floatStartedRef.current ? 0 : ASSEMBLE_MS + TURN_MS;
        floatStartedRef.current = true;
        const breathe = { duration: FLOAT_HALF_MS, easing: Easing.inOut(Easing.sin) };
        const loop = withRepeat(
            withSequence(withTiming(1, breathe), withTiming(0, breathe)),
            -1,
        );
        float.value = delayMs > 0 ? withDelay(delayMs, loop) : loop;
        return () => {
            cancelAnimation(float);
        };
    }, [animate, float]);

    // Pointer tilt: desktop and web only, where a pointer hovers without pressing. The pass leans
    // toward the pointer a few degrees and settles flat when it leaves.
    const tiltEnabled = animate && Platform.OS === 'web';
    // Each move writes the two shared values directly: no React state, no render, and no timing
    // restarted per event (a restarted follow-timing is what reads as lag). The pass is its own
    // compositor layer (`willChange`), so the browser turns it without repainting the art.
    const onPointerMove = React.useCallback((event: PointerEvent) => {
        // The sheet is centred in the window, so the window's centre stands for the pass's.
        if (event.nativeEvent.pointerType !== 'mouse' || width <= 0 || height <= 0) return;
        const dx = Math.max(-1, Math.min(1, (event.nativeEvent.clientX / width - 0.5) * 2));
        const dy = Math.max(-1, Math.min(1, (event.nativeEvent.clientY / height - 0.5) * 2));
        tiltY.value = dx * TILT_MAX_DEG.y;
        tiltX.value = -dy * TILT_MAX_DEG.x;
    }, [height, tiltX, tiltY, width]);
    const onPointerLeave = React.useCallback(() => {
        const settle = { duration: 480, easing: motionTokens.easing.standard };
        tiltX.value = withTiming(0, settle);
        tiltY.value = withTiming(0, settle);
    }, [tiltX, tiltY]);

    const stageStyle = useAnimatedStyle(() => ({ opacity: stage.value }), [stage]);
    const passStyle = useAnimatedStyle(() => {
        const materialize = interpolate(assemble.value, [0.4, 0.95], [0, 1], Extrapolation.CLAMP);
        const breath = float.value * 2 - 1;
        return {
            opacity: materialize,
            transform: [
                { perspective: 1100 },
                { translateY: -breath * FLOAT_RISE_PX },
                { rotateX: `${tiltX.value + breath * 1.4}deg` },
                { rotateY: `${tiltY.value}deg` },
                { rotateZ: `${breath * 0.6}deg` },
                { scale: 0.9 + materialize * 0.1 },
            ],
        };
    }, [assemble, float, tiltX, tiltY]);
    // A light band across the face that slides with the tilt, like a print catching the lamp.
    const sheenStyle = useAnimatedStyle(() => ({
        opacity: interpolate(Math.abs(tiltY.value) + Math.abs(tiltX.value), [0, 10], [0.08, 0.32], Extrapolation.CLAMP),
        transform: [{ translateX: tiltY.value * 7 }, { translateY: -tiltX.value * 5 }],
    }), [tiltX, tiltY]);
    const glowStyle = useAnimatedStyle(() => ({
        opacity: interpolate(assemble.value, [0.3, 1], [0, 1], Extrapolation.CLAMP) * (0.85 + float.value * 0.15),
    }), [assemble, float]);
    // Under reduced motion the rows only fade; nothing rises.
    const rise = animate ? 1 : 0;
    const controlsStyle = useAnimatedStyle(() => ({
        opacity: controls.value,
        transform: [{ translateY: (1 - controls.value) * 12 * rise }],
    }), [controls, rise]);

    const gold = theme.colors.supporter.accent;
    const glowSize = passWidth * 2;
    const passRadius = passWidth * 0.069;

    return (
        <Animated.View
            testID="supporter-thanks"
            style={[styles.body, stageStyle]}
            {...(tiltEnabled ? { onPointerMove, onPointerLeave } : {})}
        >
            <View style={[styles.passSlot, { width: passWidth, height: passHeight }]}>
                <Animated.View pointerEvents="none" style={[styles.glow, { width: glowSize, height: glowSize, marginLeft: -glowSize / 2, marginTop: -glowSize / 2 }, glowStyle]}>
                    <Svg width={glowSize} height={glowSize}>
                        <Defs>
                            <RadialGradient id="supporter-thanks-glow" cx="50%" cy="50%" r="50%">
                                <Stop offset="0" stopColor={gold} stopOpacity={0.3} />
                                <Stop offset="0.45" stopColor={gold} stopOpacity={0.08} />
                                <Stop offset="1" stopColor={gold} stopOpacity={0} />
                            </RadialGradient>
                        </Defs>
                        <Rect width={glowSize} height={glowSize} fill="url(#supporter-thanks-glow)" />
                    </Svg>
                </Animated.View>
                <Animated.View style={[PASS_LAYER, passStyle]}>
                    <SupporterPass editionLabel={props.editionLabel ?? t('planSurface.passSupporterEdition')} identity={shownIdentity} width={passWidth} />
                    {tiltEnabled ? (
                        <View pointerEvents="none" style={[styles.sheenClip, { borderRadius: passRadius }]}>
                            <Animated.View style={[styles.sheen, PASS_LAYER, { width: passWidth * 1.8, height: passHeight * 1.6, left: -passWidth * 0.4, top: -passHeight * 0.3 }, sheenStyle]}>
                                <Svg width="100%" height="100%">
                                    <Defs>
                                        <LinearGradient id="supporter-thanks-sheen" x1="0" y1="0" x2="1" y2="1">
                                            <Stop offset="0.38" stopColor={theme.colors.overlay.foreground} stopOpacity={0} />
                                            <Stop offset="0.5" stopColor={theme.colors.overlay.foreground} stopOpacity={0.55} />
                                            <Stop offset="0.62" stopColor={theme.colors.overlay.foreground} stopOpacity={0} />
                                        </LinearGradient>
                                    </Defs>
                                    <Rect width="100%" height="100%" fill="url(#supporter-thanks-sheen)" />
                                </Svg>
                            </Animated.View>
                        </View>
                    ) : null}
                </Animated.View>
                {/* The flights unmount once the pass has assembled, so no animated style outlives them. */}
                {flights.length > 0 && !assembled ? (
                    <View pointerEvents="none" style={styles.glyphOrigin} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
                        {flights.map((flight, index) => (
                            <AssemblingFlight key={index} flight={flight} progress={assemble} color={gold} />
                        ))}
                    </View>
                ) : null}
            </View>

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
        </Animated.View>
    );
}

const selectSupporter = (entry: AccountPlanEntry) => entry.data?.supporter ?? null;
const selectRing = (entry: AccountPlanEntry) => entry.data?.supporterRing ?? false;
const selectIconPerks = (entry: AccountPlanEntry) => hasSupporterPerks(entry.data);

/**
 * The thank-you for this account's own purchase, whichever it was: the Supporter pack from its
 * sheet, or a Lite or Plus plan from the plans page. The number and the ring come from the account
 * plan read; the buyer's own flow turns the ring on once here, and only here, so a gift by someone
 * else never marks anyone (Decided 11).
 */
export function SupporterThanksForAccount(props: Readonly<{
    editionLabel: string;
    profileName: string | null;
    onClose: () => void;
    setChrome?: CustomModalInjectedProps['setChrome'];
}>) {
    const supporter = useAccountPlanValue(selectSupporter);
    const ring = useAccountPlanValue(selectRing);
    const iconPerks = useAccountPlanValue(selectIconPerks);
    const router = useRouter();
    const { onClose } = props;
    const onOpenAppIcon = React.useCallback(() => {
        onClose();
        router.push(SETTINGS_ROUTES.appearanceAppIcon);
    }, [onClose, router]);
    const [error, setError] = React.useState<string | null>(null);
    const [hasPublishedPublicProfile, setHasPublishedPublicProfile] = React.useState(false);
    const ringWritten = React.useRef(false);
    React.useEffect(() => {
        if (ringWritten.current) return;
        ringWritten.current = true;
        void putSupporterRing(true, { includePublicProfile: true }).then((result) => {
            setHasPublishedPublicProfile(result.hasPublishedPublicProfile === true);
        }).catch(() => setError(t('planSurface.ringFailed')));
    }, []);

    const number = supporter?.active ? supporter.number : null;
    const since = supporter?.since ?? null;
    const identity = React.useMemo(
        () => (number === null || number === undefined ? null : { number, name: props.profileName, sinceMs: since }),
        [number, props.profileName, since],
    );
    const actions = React.useMemo(createDefaultActionExecutor, []);
    const onRingChange = React.useCallback(async (visible: boolean) => {
        setError(null);
        const result = await actions.execute(SUPPORTER_RING_SET_ACTION_ID_V1, { visible }, { surface: 'ui' });
        if (!result.ok) setError(t('planSurface.ringFailed'));
    }, [actions]);
    return (
        <SupporterThanks
            editionLabel={props.editionLabel}
            identity={identity}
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

function SupporterThanksModal(props: CustomModalInjectedProps & Readonly<{ editionLabel: string; profileName: string | null }>) {
    return <SupporterThanksForAccount editionLabel={props.editionLabel} profileName={props.profileName} onClose={props.onClose} setChrome={props.setChrome} />;
}

/**
 * Opens the thank-you as its own one-step sheet, after a purchase made outside the Supporter sheet
 * (Lite or Plus from the plans page). The Supporter sheet shows the same step in place instead.
 */
export function showSupporterThanks(params: Readonly<{ editionLabel: string; profileName: string | null }>): void {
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
    // The pass leads the step, centred; the perk rows run the sheet's width under it.
    body: {
        alignItems: 'center',
        gap: theme.space.s24,
        paddingTop: theme.space.s8,
    },
    passSlot: {
        alignItems: 'center',
        justifyContent: 'center',
    },
    glow: {
        position: 'absolute',
        left: '50%',
        top: '50%',
    },
    sheenClip: {
        ...StyleSheet.absoluteFill,
        overflow: 'hidden',
    },
    sheen: {
        position: 'absolute',
    },
    // Glyphs fly relative to the pass centre.
    glyphOrigin: {
        position: 'absolute',
        left: '50%',
        top: '50%',
        width: 0,
        height: 0,
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'visible',
    },
    glyph: {
        ...Typography.mono('semiBold'),
        position: 'absolute',
        textShadowOffset: { width: 0, height: 0 },
        textShadowRadius: 10,
    },
    mote: {
        position: 'absolute',
        shadowOpacity: 0.9,
        shadowOffset: { width: 0, height: 0 },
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
