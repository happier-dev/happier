import * as React from 'react';
import { Platform, Pressable, View, type LayoutChangeEvent, type TextStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';

import { BALANCED, START_SCENE_COMPACT_WIDTH_PX, START_SCENE_HEIGHT_PX, StartSceneArt, type StartScene } from './StartScenes';

/** Three pictures beside each other need this much; below it each card lies down. */
const SIDE_BY_SIDE_PX = 720;
const CARD_GAP_PX = 20;
const CARD_MAX_PX = 326;

export type StartWay = Readonly<{
    id: string;
    scene: StartScene;
    title: string;
    /** What happens after the press. A way that is not possible here says why instead. */
    body: string;
    /** What already waits behind this card. */
    ready?: string;
    /** Absent when this way is not possible here. */
    onPress?: () => void;
    /** The press leads to what is missing first: the picture stays dimmed. */
    notYet?: boolean;
}>;

const PRETTY: (TextStyle & { textWrap: 'pretty' }) | null = Platform.OS === 'web' ? { textWrap: 'pretty' } : null;

/** The ways to begin, each shown under way. */
export const StartQuestion = React.memo(function StartQuestion({ ways }: Readonly<{ ways: readonly StartWay[] }>) {
    const [width, setWidth] = React.useState(0);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    const compact = width < SIDE_BY_SIDE_PX;
    return (
        <View style={[styles.ways, compact ? null : styles.waysWide]} onLayout={onLayout}>
            {width === 0 ? null : ways.map((way) => <WayCard key={way.id} way={way} compact={compact} cardWidth={Math.min(CARD_MAX_PX, (width - CARD_GAP_PX * (ways.length - 1)) / ways.length)} />)}
        </View>
    );
});

const WayCard = React.memo(function WayCard({ way, compact, cardWidth }: Readonly<{ way: StartWay; compact: boolean; cardWidth: number }>) {
    const { theme } = useUnistyles();
    const { onPress } = way;
    const content = (<>
        <View style={[compact ? styles.pictureCompact : styles.picture, onPress && !way.notYet ? null : styles.dimmed]}><StartSceneArt scene={way.scene} compact={compact} cardWidth={cardWidth} /></View>
        <View style={[styles.words, compact ? styles.wordsCompact : null]}>
            <Text variant="heading" emphasis="semiBold" style={[styles.title, compact ? styles.titleCompact : null, BALANCED, onPress ? null : styles.quiet]}>{way.title}</Text>
            <Text variant="body" style={[styles.body, PRETTY]}>{way.body}</Text>
            {way.ready && onPress ? (
                <View style={styles.ready}>
                    <Icon name="check-circle" size={14} color={theme.colors.state.success.foreground} />
                    <Text variant="body" emphasis="medium" style={styles.readyWords}>{way.ready}</Text>
                </View>
            ) : null}
        </View>
    </>);
    const card = [styles.card, compact ? styles.cardCompact : styles.cardWide];
    if (!onPress) return <View testID={`new-change.${way.id}`} style={[card, styles.cardOff]} accessible accessibilityLabel={`${way.title}. ${way.body}`}>{content}</View>;
    return (
        <Pressable testID={`new-change.${way.id}`} accessibilityRole="button" accessibilityLabel={`${way.title}. ${way.body}${way.ready ? ` ${way.ready}` : ''}`}
            onPress={onPress} style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => [card, hovered || pressed ? styles.cardHovered : null]}>
            {content}
        </Pressable>
    );
});

const styles = StyleSheet.create((theme) => ({
    ways: { gap: theme.space.s10, minHeight: 420 },
    waysWide: { flexDirection: 'row', justifyContent: 'center', gap: CARD_GAP_PX },
    card: { borderRadius: 18, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.edge.cardFill, overflow: 'hidden' },
    cardWide: { flex: 1, minWidth: 0, maxWidth: CARD_MAX_PX },
    cardCompact: { flexDirection: 'row', minHeight: 170, borderRadius: 16 },
    cardHovered: { transform: [{ translateY: -2 }], boxShadow: '0 12px 34px rgba(40, 25, 10, 0.12)' },
    cardOff: { backgroundColor: 'transparent' },
    picture: { height: START_SCENE_HEIGHT_PX, borderBottomWidth: 1, borderColor: theme.colors.border.default },
    pictureCompact: { width: START_SCENE_COMPACT_WIDTH_PX, borderRightWidth: 1, borderColor: theme.colors.border.default },
    dimmed: { opacity: 0.4 },
    words: { paddingHorizontal: theme.space.s20, paddingTop: 18, paddingBottom: theme.space.s20, gap: 5 },
    wordsCompact: { flex: 1, minWidth: 0, justifyContent: 'center', paddingHorizontal: theme.space.s14, paddingVertical: theme.space.s12 },
    title: { fontSize: 17, lineHeight: 23, letterSpacing: -0.3, color: theme.colors.text.primary },
    titleCompact: { fontSize: 16, lineHeight: 21 },
    quiet: { color: theme.colors.text.secondary },
    body: { color: theme.colors.text.secondary, lineHeight: 20 },
    ready: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, marginTop: 5 },
    readyWords: { color: theme.colors.state.success.foreground },
}));
