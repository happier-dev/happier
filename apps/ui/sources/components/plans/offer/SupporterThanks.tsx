import * as React from 'react';
import { Platform, Pressable, View, type PointerEvent } from 'react-native';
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
import { useRouter } from 'expo-router';

import { resolveAppIconHost } from '@/components/settings/appearance/appIcon/appIconHost';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Switch } from '@/components/ui/forms/Switch';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import { Icon } from '@/components/ui/icons/Icon';
import { resolveMotionPresentation } from '@/components/ui/motion';
import { reanimatedMotionTokens as motionTokens } from '@/components/ui/motion/reanimatedMotionTokens';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCloseButton } from '@/modal/components/card/ModalCloseButton';
import { useModalWindowStage } from '@/modal/components/useModalWindowStage';
import { putSupporterRing } from '@/sync/api/account/apiAccountPlan';
import { useAccountPlanValue, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import { t } from '@/text';

import { formatSupporterNumber } from '../planSurfaceCopy';
import { SupporterPass, type SupporterPassIdentity } from '../pass/SupporterPass';

/**
 * The Supporter thank-you (plan 04 U4): a full-screen moment, not a dialog. Over a deep frost the
 * pass assembles from gold digits and light streaming in from every edge, turns over to the person's number, then rests as an
 * object that floats and follows the pointer. The ring switch, the app icon and Done sit in one
 * glass pill under it.
 *
 * The caller owns where the ring is stored, so the purchase sheet writes the account and the
 * Developer preview only flips a local value. Shown without card chrome: this component draws its
 * own stage, sized to the window.
 *
 * Under reduced motion nothing travels: the stage, words and pass fade in, the pass cross-fades to
 * its number and then rests still.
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
/** How far past the viewport edge a flight starts, so it enters already moving. */
const EDGE_OVERSHOOT_PX = 24;
const GOLDEN_RATIO_FRACTION = 0.618034;
/** One full breath of the resting float, up and back. */
const FLOAT_HALF_MS = 3_200;
const FLOAT_RISE_PX = 5;
const TILT_MAX_DEG = { x: 7, y: 9 };
const PASS_MIN_PX = 168;
const PASS_MAX_PX = 260;
const PASS_ASPECT_RATIO = 0.72;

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
 * flight in progress. Starts are spread round all four edges of the window (a low-discrepancy walk
 * along each edge, so no edge clumps); landings gather tightly over the middle of the pass face.
 * Offsets are from the pass centre, which sits near the window centre.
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

/** The ring as it will read on an avatar: a small disc inside a circle, Supporter gold by default. */
export function RingMark(props: Readonly<{ color?: string }>) {
    const { theme } = useUnistyles();
    return (
        <View style={[stylesheet.ringMark, { borderColor: props.color ?? theme.colors.supporter.accent }]}>
            <View style={[stylesheet.ringMarkDisc, { backgroundColor: theme.colors.text.secondary }]} />
        </View>
    );
}

export function SupporterThanks(props: Readonly<{
    /** The edition the pass prints: the plan bought (Lite, Plus) or the Supporter pack. */
    editionLabel?: string;
    /** Null keeps the pass blank until the number arrives; it turns over once it has assembled. */
    identity: SupporterPassIdentity | null;
    /** Someone who already held a number and supports again: thanked again, nothing introduced. */
    returning?: boolean;
    ring: boolean;
    onRingChange: (visible: boolean) => void;
    error: string | null;
    onDone: () => void;
    /** Opens the app icon picker; the shortcut shows only where the host can change the icon. */
    onOpenAppIcon?: () => void;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const windowStage = useModalWindowStage();
    const { width, height, insets } = windowStage;
    const reducedMotion = useReducedMotionPreference();
    const animate = resolveMotionPresentation('supporterCelebration', reducedMotion) === 'animate';
    const appIconAvailable = React.useMemo(() => resolveAppIconHost() !== null, []);

    // The pass is sized by the smaller of the window's width and height, so a phone, a tablet and a
    // short landscape window all keep the pass, words and pill on one screen.
    const usableHeight = height - insets.top - insets.bottom;
    const passWidth = Math.round(Math.min(PASS_MAX_PX, Math.max(PASS_MIN_PX, Math.min(width * 0.56, usableHeight * 0.34))));
    const passHeight = passWidth / PASS_ASPECT_RATIO;
    const wide = width >= 480;

    // The number is held back while the pass assembles, so the turn reveals it.
    const [assembled, setAssembled] = React.useState(false);
    React.useEffect(() => {
        const settle = setTimeout(() => setAssembled(true), animate ? ASSEMBLE_MS : motionTokens.durationMs.slow);
        return () => clearTimeout(settle);
        // The moment plays once per opening; a later preference change does not replay it.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const shownIdentity = assembled ? props.identity : null;
    const revealed = shownIdentity !== null;

    const number = props.identity ? formatSupporterNumber(props.identity.number) : '';
    const flights = React.useMemo(
        () => (animate ? buildFlights(number.replace(/\D/g, ''), width / 2, height / 2, passWidth) : []),
        // Built once for the opening flight; resizing mid-flight keeps the paths already in the air.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [animate],
    );

    const assemble = useSharedValue(animate ? 0 : 1);
    const stage = useSharedValue(0);
    const words = useSharedValue(0);
    const numberLine = useSharedValue(0);
    const controls = useSharedValue(0);
    // 0.5 is the float's rest: level and centred. It breathes between 0 and 1 once the pass lands.
    const float = useSharedValue(0.5);
    const tiltX = useSharedValue(0);
    const tiltY = useSharedValue(0);

    React.useEffect(() => {
        const fade = { duration: motionTokens.durationMs.slow, easing: motionTokens.easing.standard };
        stage.value = withTiming(1, fade);
        if (!animate) {
            words.value = withTiming(1, fade);
            controls.value = withTiming(1, fade);
            return undefined;
        }
        assemble.value = withTiming(1, { duration: ASSEMBLE_MS, easing: Easing.linear });
        words.value = withDelay(ASSEMBLE_MS * 0.55, withTiming(1, { duration: 520, easing: motionTokens.easing.standard }));
        controls.value = withDelay(ASSEMBLE_MS + TURN_MS * 0.6, withTiming(1, { duration: 420, easing: motionTokens.easing.standard }));
        // The resting float starts once the turn has landed, and stops with the stage.
        const breathe = { duration: FLOAT_HALF_MS, easing: Easing.inOut(Easing.sin) };
        float.value = withDelay(ASSEMBLE_MS + TURN_MS, withRepeat(
            withSequence(withTiming(1, breathe), withTiming(0, breathe)),
            -1,
        ));
        return () => {
            cancelAnimation(float);
            cancelAnimation(assemble);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    React.useEffect(() => {
        if (!revealed) return;
        numberLine.value = withDelay(animate ? motionTokens.durationMs.slow : 0, withTiming(1, {
            duration: motionTokens.durationMs.slow,
            easing: motionTokens.easing.standard,
        }));
    }, [animate, numberLine, revealed]);

    // Pointer tilt: desktop and web only, where a pointer hovers without pressing. The pass leans
    // toward the pointer a few degrees and settles flat when it leaves.
    const tiltEnabled = animate && Platform.OS === 'web';
    // Each move writes the two shared values directly: no React state, no render, and no timing
    // restarted per event (a restarted follow-timing is what reads as lag). The pass is its own
    // compositor layer (`willChange`), so the browser turns it without repainting the art.
    const onPointerMove = React.useCallback((event: PointerEvent) => {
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

    const stageStyle = useAnimatedStyle(() => ({ opacity: stage.value }));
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
    });
    // A light band across the face that slides with the tilt, like a print catching the lamp.
    const sheenStyle = useAnimatedStyle(() => ({
        opacity: interpolate(Math.abs(tiltY.value) + Math.abs(tiltX.value), [0, 10], [0.08, 0.32], Extrapolation.CLAMP),
        transform: [{ translateX: tiltY.value * 7 }, { translateY: -tiltX.value * 5 }],
    }));
    const glowStyle = useAnimatedStyle(() => ({
        opacity: interpolate(assemble.value, [0.3, 1], [0, 1], Extrapolation.CLAMP) * (0.85 + float.value * 0.15),
    }));
    // Under reduced motion the words and controls only fade; nothing rises.
    const rise = animate ? 1 : 0;
    const wordsStyle = useAnimatedStyle(() => ({
        opacity: words.value,
        transform: [{ translateY: (1 - words.value) * 10 * rise }],
    }));
    const numberLineStyle = useAnimatedStyle(() => ({ opacity: numberLine.value }));
    const controlsStyle = useAnimatedStyle(() => ({
        opacity: controls.value,
        transform: [{ translateY: (1 - controls.value) * 12 * rise }],
    }));

    const gold = theme.colors.supporter.accent;
    const pillEdge = { borderColor: theme.colors.glass.border, boxShadow: theme.colors.glass.innerShadow };
    const glowSize = passWidth * 2.6;
    const passRadius = passWidth * 0.069;

    return (
        <Animated.View
            testID="supporter-thanks"
            style={[
                styles.stage,
                windowStage.style,
                stageStyle,
            ]}
            {...(tiltEnabled ? { onPointerMove, onPointerLeave } : {})}
        >
            <GlassSurface style={StyleSheet.absoluteFill} blurIntensity={95}>{null}</GlassSurface>
            {/* Native glass does not frost deeply enough to hide the page behind (Liquid Glass ignores
                the blur strength), so the stage carries its own near-opaque fill there. */}
            {Platform.OS === 'web' ? null : (
                <View testID="supporter-thanks-fill" pointerEvents="none" style={[StyleSheet.absoluteFill, styles.nativeFill]} />
            )}
            <Svg style={StyleSheet.absoluteFill} width="100%" height="100%" pointerEvents="none">
                <Defs>
                    <RadialGradient id="supporter-thanks-vignette" cx="50%" cy="46%" r="75%">
                        <Stop offset="0.45" stopColor={theme.colors.overlay.scrimSoft} stopOpacity={0} />
                        <Stop offset="1" stopColor={theme.colors.overlay.scrim} stopOpacity={0.55} />
                    </RadialGradient>
                </Defs>
                <Rect width="100%" height="100%" fill="url(#supporter-thanks-vignette)" />
            </Svg>

            <View style={[styles.column, { paddingTop: insets.top + 48, paddingBottom: insets.bottom + 24 }]}>
                <Animated.View style={[styles.words, wordsStyle]}>
                    <Animated.Text
                        allowFontScaling={false}
                        style={[styles.numberLine, { color: gold }, numberLineStyle]}
                        accessibilityElementsHidden={!revealed}
                        importantForAccessibility={revealed ? 'auto' : 'no-hide-descendants'}
                    >
                        {number ? t('planSurface.thanksNumberLine', { number }) : ' '}
                    </Animated.Text>
                    <Text accessibilityRole="header" style={[styles.headline, { fontSize: wide ? 48 : 38, lineHeight: wide ? 52 : 42 }]}>
                        {props.returning ? t('planSurface.thanksAgainTitle') : t('planSurface.thanksTitle')}
                    </Text>
                </Animated.View>

                <View style={[styles.passSlot, { width: passWidth, height: passHeight }]}>
                    <Animated.View pointerEvents="none" style={[styles.glow, { width: glowSize, height: glowSize, marginLeft: -glowSize / 2, marginTop: -glowSize / 2 }, glowStyle]}>
                        <Svg width={glowSize} height={glowSize}>
                            <Defs>
                                <RadialGradient id="supporter-thanks-glow" cx="50%" cy="50%" r="50%">
                                    <Stop offset="0" stopColor={gold} stopOpacity={0.34} />
                                    <Stop offset="0.45" stopColor={gold} stopOpacity={0.1} />
                                    <Stop offset="1" stopColor={gold} stopOpacity={0} />
                                </RadialGradient>
                            </Defs>
                            <Rect width={glowSize} height={glowSize} fill="url(#supporter-thanks-glow)" />
                        </Svg>
                    </Animated.View>
                    <Animated.View style={[styles.passLayer, passStyle]}>
                        <SupporterPass editionLabel={props.editionLabel ?? t('planSurface.passSupporterEdition')} identity={shownIdentity} width={passWidth} />
                        {animate ? (
                            <View pointerEvents="none" style={[styles.sheenClip, { borderRadius: passRadius }]}>
                                <Animated.View style={[styles.sheen, styles.passLayer, { width: passWidth * 1.8, height: passHeight * 1.6, left: -passWidth * 0.4, top: -passHeight * 0.3 }, sheenStyle]}>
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

                <Animated.View style={[styles.controlsBlock, controlsStyle]}>
                    <View style={styles.pills}>
                        {/* The ring belongs to a numbered supporter; until the number arrives there is nothing to switch. */}
                        {props.identity ? (
                            <GlassSurface blurIntensity={60} style={[styles.pill, pillEdge]}>
                                <RingMark />
                                <Text style={styles.pillLabel} numberOfLines={1}>{t('planSurface.ringTitle')}</Text>
                                <Switch
                                    testID="supporter-thanks-ring"
                                    value={props.ring}
                                    accessibilityLabel={t('planSurface.ringTitle')}
                                    accessibilityHint={t('planSurface.thanksRingHint')}
                                    onValueChange={props.onRingChange}
                                />
                            </GlassSurface>
                        ) : null}
                        {appIconAvailable && props.onOpenAppIcon ? (
                            <Pressable
                                testID="supporter-thanks-app-icon"
                                accessibilityRole="button"
                                accessibilityLabel={t('settingsAppearance.appIcon.title')}
                                onPress={props.onOpenAppIcon}
                                style={({ pressed }) => (pressed ? styles.pressed : null)}
                            >
                                <GlassSurface blurIntensity={60} style={[styles.pill, styles.pillButton, pillEdge]}>
                                    <Icon name="squares-four" size={18} color={theme.colors.text.primary} />
                                    <Text style={styles.pillLabel}>{t('settingsAppearance.appIcon.title')}</Text>
                                </GlassSurface>
                            </Pressable>
                        ) : null}
                    </View>
                    <Text style={styles.ringHint} testID="supporter-thanks-hint">
                        {props.identity ? t('planSurface.thanksRingHint') : t('planSurface.thanksNumberPending')}
                    </Text>
                    {props.error ? <Text style={styles.error} testID="supporter-offer-error">{props.error}</Text> : null}
                    <RoundButton
                        title={t('planSurface.done')}
                        size="normal"
                        display="contrast"
                        onPress={props.onDone}
                        testID="supporter-thanks-done"
                        style={styles.done}
                    />
                </Animated.View>
            </View>

            <View style={[styles.close, { top: insets.top + 14, right: insets.right + 14 }]}>
                <ModalCloseButton onPress={props.onDone} testID="supporter-thanks-close" />
            </View>
        </Animated.View>
    );
}

const APP_ICON_ROUTE = '/settings/appearance/app-icon';
const selectSupporter = (entry: AccountPlanEntry) => entry.data?.supporter ?? null;
const selectRing = (entry: AccountPlanEntry) => entry.data?.supporterRing ?? false;

/**
 * The thank-you for this account's own purchase, whichever it was: the Supporter pack from its
 * sheet, or a Lite or Plus plan from the plans page. The number and the ring come from the account
 * plan read; the buyer's own flow turns the ring on once here, and only here, so a gift by someone
 * else never marks anyone (Decided 11).
 */
export function SupporterThanksForAccount(props: Readonly<{
    editionLabel: string;
    profileName: string | null;
    /** Already a numbered supporter before this purchase: their ring choice is left as it is. */
    returning?: boolean;
    onClose: () => void;
}>) {
    const router = useRouter();
    const supporter = useAccountPlanValue(selectSupporter);
    const ring = useAccountPlanValue(selectRing);
    const [error, setError] = React.useState<string | null>(null);
    const number = supporter?.active ? supporter.number : null;
    const numbered = number !== null && number !== undefined;
    const { returning } = props;
    // The server only accepts the ring for a numbered supporter, and a store purchase can be
    // confirmed a moment after this opens: the one write waits for the number. Someone supporting
    // again keeps the ring as they set it.
    const ringWritten = React.useRef(false);
    React.useEffect(() => {
        if (returning || !numbered || ringWritten.current) return;
        ringWritten.current = true;
        void putSupporterRing(true).catch(() => setError(t('planSurface.ringFailed')));
    }, [numbered, returning]);

    const since = supporter?.since ?? null;
    const identity = React.useMemo(
        () => (number === null || number === undefined ? null : { number, name: props.profileName, sinceMs: since }),
        [number, props.profileName, since],
    );
    const { onClose } = props;
    const onRingChange = React.useCallback((visible: boolean) => {
        setError(null);
        void putSupporterRing(visible).catch(() => setError(t('planSurface.ringFailed')));
    }, []);
    const openAppIcon = React.useCallback(() => {
        onClose();
        router.push(APP_ICON_ROUTE);
    }, [onClose, router]);
    return (
        <SupporterThanks
            editionLabel={props.editionLabel}
            identity={identity}
            returning={returning}
            ring={ring}
            onRingChange={onRingChange}
            error={error}
            onDone={onClose}
            onOpenAppIcon={openAppIcon}
        />
    );
}

function SupporterThanksModal(props: CustomModalInjectedProps & Readonly<{ editionLabel: string; profileName: string | null; returning?: boolean }>) {
    return <SupporterThanksForAccount editionLabel={props.editionLabel} profileName={props.profileName} returning={props.returning} onClose={props.onClose} />;
}

/** Opens the full-screen thank-you on its own, after a purchase made outside the Supporter sheet. */
export function showSupporterThanks(params: Readonly<{ editionLabel: string; profileName: string | null; returning?: boolean }>): void {
    Modal.show({ component: SupporterThanksModal, props: params });
}

const stylesheet = StyleSheet.create((theme) => ({
    stage: {
        overflow: 'hidden',
    },
    nativeFill: {
        backgroundColor: theme.colors.surface.base,
        opacity: 0.96,
    },
    column: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 16,
        gap: 28,
    },
    words: {
        alignItems: 'center',
        gap: 6,
    },
    numberLine: {
        ...Typography.mono('semiBold'),
        fontSize: 13,
        lineHeight: 18,
        letterSpacing: 1.6,
        textTransform: 'uppercase',
        fontVariant: ['tabular-nums'],
    },
    // Editorial: one large, light line with tight tracking, the only big type on the screen.
    headline: {
        ...Typography.default(),
        letterSpacing: -1.4,
        color: theme.colors.text.primary,
        textAlign: 'center',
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
        ...StyleSheet.absoluteFillObject,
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
    // On the web the turning pass and its sheen are compositor layers: the browser rotates the
    // rasterised art instead of repainting the dense SVG on every pointer frame.
    passLayer: Platform.OS === 'web' ? { _web: { willChange: 'transform' } } : {},
    controlsBlock: {
        alignItems: 'center',
        gap: 14,
        maxWidth: 520,
    },
    pills: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'center',
        gap: 10,
    },
    // One setting per pill, balanced: the label between its mark and its switch.
    pill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        height: 48,
        paddingLeft: 16,
        paddingRight: 10,
        borderRadius: 999,
        borderWidth: StyleSheet.hairlineWidth,
        overflow: 'hidden',
    },
    pillButton: {
        paddingRight: 18,
    },
    // The one decisive action, centred under the caption: a full pill, wider than its word.
    done: {
        borderRadius: 999,
        minWidth: 168,
        marginTop: 6,
    },
    ringMark: {
        width: 20,
        height: 20,
        borderRadius: 10,
        borderWidth: 2,
        alignItems: 'center',
        justifyContent: 'center',
    },
    ringMarkDisc: {
        width: 10,
        height: 10,
        borderRadius: 5,
    },
    pillLabel: {
        ...Typography.default('semiBold'),
        fontSize: 14,
        lineHeight: 18,
        color: theme.colors.text.primary,
    },
    pressed: {
        opacity: 0.6,
    },
    ringHint: {
        ...Typography.default(),
        fontSize: 13,
        lineHeight: 18,
        color: theme.colors.text.secondary,
        textAlign: 'center',
        maxWidth: 360,
    },
    error: {
        ...Typography.default(),
        fontSize: 13,
        color: theme.colors.state.danger.foreground,
        textAlign: 'center',
    },
    close: {
        position: 'absolute',
    },
}));
