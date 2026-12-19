import * as React from 'react';
import { Platform, View, type PointerEvent, type ViewStyle } from 'react-native';
import { useWindowWidth } from '@/utils/platform/useWindowWidth';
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

// Reanimated timings need its own worklet easing; the plain token holds React Native's.
import { reanimatedMotionTokens as motionTokens } from '@/components/ui/motion/reanimatedMotionTokens';
import { Typography } from '@/constants/Typography';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useHostActivelyViewedEffect } from '@/utils/runtime/useHostActivelyViewed';

import { SupporterPass, type SupporterPassIdentity } from './SupporterPass';

/** The flight into the pass; the turn to the number starts as the last arrivals land. */
export const PASS_ASSEMBLE_MS = 760;
/** The pass's turn (two halves in `SupporterPass`) before the words and controls settle around it. */
export const PASS_TURN_MS = motionTokens.durationMs.slow * 2;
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

/**
 * The signature moment of a Supporter thank-you: the pass assembles from gold digits and light, turns over to the
 * person's number, then rests as an object that floats and leans toward the pointer. It owns its whole timeline, so
 * the sheet can stand it in its rail or, on a phone, over the words. Under reduced motion nothing travels: the pass
 * fades in, cross-fades to its number and rests still.
 */
export function SupporterPassMoment(props: Readonly<{
    editionLabel: string;
    /** Null keeps the pass blank until the number arrives; it turns over once it has assembled. */
    identity: SupporterPassIdentity | null;
    /** The person's number as printed: its digits are what assembles the pass. */
    digits: string;
    width: number;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const width = useWindowWidth();
    const animate = !useReducedMotionPreference();
    const passWidth = props.width;
    const passHeight = passWidth / PASS_ASPECT_RATIO;

    // The number is held back while the pass assembles, so the turn reveals it.
    const [assembled, setAssembled] = React.useState(false);
    React.useEffect(() => {
        const settle = setTimeout(() => setAssembled(true), animate ? PASS_ASSEMBLE_MS : motionTokens.durationMs.slow);
        return () => clearTimeout(settle);
        // The moment plays once per opening; a later preference change does not replay it.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const shownIdentity = assembled ? props.identity : null;

    // The flights start just outside the sheet's sides and above and below the pass; the card clips them.
    const flights = React.useMemo(
        () => (animate ? buildFlights(props.digits.replace(/\D/g, ''), Math.min(width, SHEET_FLIGHT_HALF_WIDTH_MAX_PX * 2) / 2, passHeight * 0.9, passWidth) : []),
        // Built once for the opening flight; resizing mid-flight keeps the paths already in the air.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [animate],
    );

    const assemble = useSharedValue(animate ? 0 : 1);
    const stage = useSharedValue(0);
    // 0.5 is the float's rest: level and centred. It breathes between 0 and 1 once the pass lands.
    const float = useSharedValue(0.5);
    const tiltX = useSharedValue(0);
    const tiltY = useSharedValue(0);

    const floatStartedRef = React.useRef(false);
    React.useEffect(() => {
        stage.value = withTiming(1, { duration: motionTokens.durationMs.slow, easing: motionTokens.easing.standard });
        if (!animate) return undefined;
        assemble.value = withTiming(1, { duration: PASS_ASSEMBLE_MS, easing: Easing.linear });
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
        const delayMs = floatStartedRef.current ? 0 : PASS_ASSEMBLE_MS + PASS_TURN_MS;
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

    // Pointer tilt: desktop and web only, where a pointer hovers without pressing. The pass leans toward the pointer a
    // few degrees and settles flat when it leaves. Its place is read once as the pointer arrives, and each move writes
    // the two shared values directly: no React state, no layout read and no timing restarted per event (a restarted
    // follow-timing is what reads as lag). The pass is its own compositor layer (`willChange`), so the browser turns it
    // without repainting the art.
    const tiltEnabled = animate && Platform.OS === 'web';
    const centre = React.useRef<Readonly<{ x: number; y: number }> | null>(null);
    const onPointerEnter = React.useCallback((event: PointerEvent) => {
        const rect = (event.currentTarget as unknown as HTMLElement).getBoundingClientRect();
        centre.current = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }, []);
    const onPointerMove = React.useCallback((event: PointerEvent) => {
        if (event.nativeEvent.pointerType !== 'mouse' || centre.current === null) return;
        const dx = Math.max(-1, Math.min(1, (event.nativeEvent.clientX - centre.current.x) / passWidth));
        const dy = Math.max(-1, Math.min(1, (event.nativeEvent.clientY - centre.current.y) / passHeight));
        tiltY.value = dx * TILT_MAX_DEG.y;
        tiltX.value = -dy * TILT_MAX_DEG.x;
    }, [passHeight, passWidth, tiltX, tiltY]);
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
    const gold = theme.colors.supporter.accent;
    const glowSize = passWidth * 2;
    const passRadius = passWidth * 0.069;

    return (
        <Animated.View
            testID="supporter-pass-moment"
            style={[styles.passSlot, { width: passWidth, height: passHeight }, stageStyle]}
            {...(tiltEnabled ? { onPointerEnter, onPointerMove, onPointerLeave } : {})}
        >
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
                <SupporterPass editionLabel={props.editionLabel} identity={shownIdentity} width={passWidth} />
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
        </Animated.View>
    );
}

const stylesheet = StyleSheet.create({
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
});
