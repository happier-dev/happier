import * as React from 'react';
import { Pressable, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';

import { START_SCENE_COMPACT_WIDTH_PX, START_SCENE_HEIGHT_PX, StartSceneArt, type StartScene } from './StartScenes';

/** Three pictures beside each other need this much; below it each card lies down. */
const SIDE_BY_SIDE_PX = 720;
const CARD_GAP_PX = 20;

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
}>;

/** The ways to begin, each shown under way. */
export const StartQuestion = React.memo(function StartQuestion({ ways }: Readonly<{ ways: readonly StartWay[] }>) {
    const [width, setWidth] = React.useState(0);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    const compact = width < SIDE_BY_SIDE_PX;
    return (
        <View style={[styles.ways, compact ? null : styles.waysWide]} onLayout={onLayout}>
            {width === 0 ? null : ways.map((way) => <WayCard key={way.id} way={way} compact={compact} cardWidth={(width - CARD_GAP_PX * (ways.length - 1)) / ways.length} />)}
        </View>
    );
});

const WayCard = React.memo(function WayCard({ way, compact, cardWidth }: Readonly<{ way: StartWay; compact: boolean; cardWidth: number }>) {
    const { theme } = useUnistyles();
    const { onPress } = way;
    const content = (<>
        <View style={[compact ? styles.pictureCompact : styles.picture, onPress ? null : styles.dimmed]}><StartSceneArt scene={way.scene} compact={compact} cardWidth={cardWidth} /></View>
        <View style={[styles.words, compact ? styles.wordsCompact : null]}>
            <Text variant="heading" emphasis="semiBold" style={onPress ? styles.title : styles.quiet}>{way.title}</Text>
            <Text variant="body" style={styles.quiet}>{way.body}</Text>
            {way.ready && onPress ? (
                <View style={styles.ready}>
                    <Icon name="check-circle" size={15} color={theme.colors.state.success.foreground} />
                    <Text variant="body" emphasis="semiBold" style={styles.readyWords}>{way.ready}</Text>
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
    ways: { gap: theme.space.s12, paddingTop: theme.space.s20, paddingBottom: theme.space.s40, minHeight: 420 },
    waysWide: { flexDirection: 'row', gap: CARD_GAP_PX },
    card: { borderRadius: theme.borderRadius.xxl, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.edge.cardFill, overflow: 'hidden' },
    cardWide: { flex: 1, minWidth: 0 },
    cardCompact: { flexDirection: 'row', minHeight: 172 },
    cardHovered: { borderColor: theme.colors.text.tertiary },
    cardOff: { backgroundColor: 'transparent' },
    picture: { height: START_SCENE_HEIGHT_PX, borderBottomWidth: 1, borderColor: theme.colors.border.default },
    pictureCompact: { width: START_SCENE_COMPACT_WIDTH_PX, borderRightWidth: 1, borderColor: theme.colors.border.default },
    dimmed: { opacity: 0.4 },
    words: { padding: theme.space.s20, paddingBottom: theme.space.s24, gap: theme.space.s6 },
    wordsCompact: { flex: 1, minWidth: 0, justifyContent: 'center', padding: theme.space.s14 },
    title: { color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
    ready: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, marginTop: theme.space.s4 },
    readyWords: { color: theme.colors.state.success.foreground },
}));
