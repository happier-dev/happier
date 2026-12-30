import * as React from 'react';
import { Platform, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import { StyleSheet } from 'react-native-unistyles';

import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import { useCardExit, useSwipedCard, type CardExit } from '@/components/ui/storyDeck/useSwipedCard';
import { Text } from '@/components/ui/text/Text';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { shadowLevelStyle } from '@/shadowElevation';

/** Where a decided card goes: to the right to be fixed, to the left to stay as it is, down for later. */
export type ReviewWalkWay = 'left' | 'right' | 'down';

/** What a swipe answers, by where the card goes. */
export type ReviewWalkSwipe = Readonly<Record<'left' | 'right', Readonly<{ label: string; onPress: () => unknown }>>>;

const TILT_DEGREES = 13;
/** A finger's way before the answer it leads to is fully readable. */
const VERDICT_SHOWN_PX = 90;

type Card = Readonly<{ key: string; node: React.ReactNode }>;

/** The card in front, the edge of the next one behind it, and for a moment the one just decided on its way out. */
export function ReviewWalkDeck(props: React.PropsWithChildren<Readonly<{
    cardKey: string;
    /** How the card before this one went; `null` when the person only moved between them. */
    wentBy: ReviewWalkWay | null;
    more: boolean;
    swipe: ReviewWalkSwipe | null;
}>>) {
    const reducedMotion = useReducedMotionPreference();
    const front: Card = { key: props.cardKey, node: props.children };
    const shown = React.useRef(front);
    const [frontKey, setFrontKey] = React.useState(props.cardKey);
    const [leaving, setLeaving] = React.useState<Card & Readonly<{ way: ReviewWalkWay }> | null>(null);
    if (frontKey !== props.cardKey) {
        setFrontKey(props.cardKey);
        setLeaving(props.wentBy ? { ...shown.current, way: props.wentBy } : null);
    }
    React.useLayoutEffect(() => { shown.current = front; });
    const gone = React.useCallback(() => setLeaving(null), []);
    return <View style={styles.pile}>
        {props.more ? <View style={[styles.place, styles.behind]}><GlassSurface surfaceGroup="card" nested finishRole="card" style={styles.card}>{null}</GlassSurface></View> : null}
        {/* One list, so the card that leaves is the mounted one and not a second copy of it. */}
        {[...(leaving && leaving.key !== front.key ? [leaving] : []), front].map(card => {
            const way = card !== front && leaving ? leaving.way : null;
            return <DeckCard key={card.key} way={way} reducedMotion={reducedMotion} swipe={way ? null : props.swipe} onGone={gone}>{card.node}</DeckCard>;
        })}
    </View>;
}

function DeckCard(props: React.PropsWithChildren<Readonly<{ way: ReviewWalkWay | null; reducedMotion: boolean; swipe: ReviewWalkSwipe | null; onGone: () => void }>>) {
    const { swipe, way } = props;
    const swiped = useSwipedCard({ enabled: swipe !== null, reducedMotion: props.reducedMotion, tiltDegrees: TILT_DEGREES,
        onSwipe: direction => { void swipe?.[direction].onPress(); } });
    const [width, setWidth] = React.useState(0);
    const exit = React.useMemo((): CardExit | null => way === null ? null : way === 'down' ? { x: 0, y: 46, tiltDegrees: 0, scale: 0.86 }
        : { x: (way === 'right' ? 1.25 : -1.25) * width, y: -10, tiltDegrees: way === 'right' ? TILT_DEGREES : -TILT_DEGREES }, [way, width]);
    const leave = useCardExit({ exit, from: swiped.offset, reducedMotion: props.reducedMotion, onGone: props.onGone });
    const onLayout: typeof swiped.onLayout = event => { swiped.onLayout(event); setWidth(event.nativeEvent.layout.width); };
    return <GestureDetector gesture={swiped.gesture} touchAction={Platform.OS === 'web' ? 'pan-y' : undefined}>
        <Animated.View onLayout={onLayout} pointerEvents={way ? 'none' : 'auto'} aria-hidden={way !== null} importantForAccessibility={way ? 'no-hide-descendants' : 'auto'}
            style={[styles.place, way ? styles.leaving : null, way ? leave : swiped.style]}>
            <GlassSurface surfaceGroup="card" nested finishRole="card" style={styles.card}>{props.children}</GlassSurface>
            {swipe ? <>
                <Verdict offset={swiped.offset} side="right" label={swipe.right.label} />
                <Verdict offset={swiped.offset} side="left" label={swipe.left.label} />
            </> : null}
        </Animated.View>
    </GestureDetector>;
}

/** The answer a swipe leads to, on the corner the finger comes from. */
function Verdict(props: Readonly<{ offset: SharedValue<number>; side: 'left' | 'right'; label: string }>) {
    const { offset } = props;
    const sign = props.side === 'right' ? 1 : -1;
    const style = useAnimatedStyle(() => ({ opacity: Math.max(0, Math.min(1, (offset.value * sign) / VERDICT_SHOWN_PX)) }), [offset, sign]);
    return <Animated.View pointerEvents="none" aria-hidden style={[styles.verdict, props.side === 'right' ? styles.verdictRight : styles.verdictLeft, style]}>
        <Text variant="label" emphasis="semiBold" style={props.side === 'right' ? styles.verdictRightText : null}>{props.label}</Text>
    </Animated.View>;
}

const styles = StyleSheet.create((theme) => ({
    pile: { flex: 1, minHeight: 0 },
    // The pile stands on its lower edge: the next card shows there, and a card that goes leans from there.
    place: { ...StyleSheet.absoluteFillObject, transformOrigin: '50% 100%' },
    leaving: { zIndex: 1 },
    behind: { transform: [{ translateY: 11 }, { scale: 0.945 }] },
    card: { flex: 1, minHeight: 0, borderRadius: theme.borderRadius.xxl + theme.space.s4, overflow: 'hidden', borderWidth: 1, borderColor: theme.colors.edge.default, backgroundColor: theme.colors.edge.cardFill,
        ...shadowLevelStyle(theme.colors.shadowLevels[4]) },
    verdict: { position: 'absolute', top: theme.space.s16, height: 34, justifyContent: 'center', paddingHorizontal: theme.space.s14, borderRadius: 17 },
    verdictRight: { left: theme.space.s16, backgroundColor: theme.colors.button.primary.background, transform: [{ rotate: '-4deg' }] },
    verdictRightText: { color: theme.colors.button.primary.tint },
    verdictLeft: { right: theme.space.s16, backgroundColor: theme.colors.surface.base, borderWidth: 1, borderColor: theme.colors.border.default, transform: [{ rotate: '4deg' }] },
}));
