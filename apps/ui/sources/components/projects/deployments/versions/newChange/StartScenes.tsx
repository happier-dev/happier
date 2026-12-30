import * as React from 'react';
import { View, type ViewStyle } from 'react-native';
import Svg, { Circle, Defs, Pattern, Rect } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import { MiniPage, type MiniPageArt } from './MiniPage';

/** What each way of starting looks like when it is under way. */
export type StartScene = 'versions' | 'build' | 'have' | 'value';

/** The drawing's own room; the card centres it and cuts what stands past its edge. */
const WIDE = { width: 326, height: 280 } as const;
const COMPACT = { width: 148, height: 172 } as const;
export const START_SCENE_HEIGHT_PX = WIDE.height;
export const START_SCENE_COMPACT_WIDTH_PX = COMPACT.width;
/** The pressed part of a page, in the Browser's own selection blue. */

type Place = Readonly<{ left: number; top: number; width: number; turn?: number }>;

function Paper({ art, place, mark }: Readonly<{ art: MiniPageArt; place: Place; mark?: string }>) {
    return (
        <View style={[styles.paper, { left: place.left, top: place.top, width: place.width, transform: [{ rotate: `${place.turn ?? 0}deg` }] }]}>
            <View style={styles.paperClip}><MiniPage art={art} width={place.width} /></View>
            {mark ? <View style={styles.mark}><Text style={styles.markWords} disableUiFontScaling>{mark}</Text></View> : null}
        </View>
    );
}

function Wish({ words, compact }: Readonly<{ words: string; compact: boolean }>) {
    return (
        <View style={[styles.wishRow, { top: compact ? 14 : 26 }]}>
            <View style={[styles.wish, compact ? styles.wishCompact : null]}>
                <Text style={[styles.wishWords, compact ? styles.wishWordsCompact : null]} numberOfLines={2} disableUiFontScaling>{words}</Text>
            </View>
        </View>
    );
}

const Versions = ({ compact }: SceneProps) => compact ? (<>
    <Paper art="form" place={{ left: -22, top: 84, width: 104, turn: -6 }} />
    <Paper art="letter" place={{ left: 62, top: 86, width: 104, turn: 6 }} />
    <Paper art="shelf" place={{ left: 19, top: 78, width: 110 }} mark="B" />
    <Wish words={t('pageChanges.sceneWish')} compact />
</>) : (<>
    <Paper art="form" place={{ left: 14, top: 124, width: 160, turn: -6 }} mark="A" />
    <Paper art="letter" place={{ left: 152, top: 124, width: 160, turn: 6 }} mark="C" />
    <Paper art="shelf" place={{ left: 78, top: 108, width: 170 }} mark="B" />
    <Wish words={t('pageChanges.sceneWish')} compact={false} />
</>);

const Build = ({ compact }: SceneProps) => compact ? (<>
    <Paper art="form" place={{ left: -14, top: 82, width: 108, turn: -6 }} />
    <Paper art="checkout" place={{ left: 40, top: 84, width: 112, turn: 4 }} mark={t('pageChanges.sceneNew')} />
    <Wish words={t('pageChanges.sceneBuildWish')} compact />
</>) : (<>
    <Paper art="form" place={{ left: 28, top: 122, width: 158, turn: -5 }} mark={t('visitorVersions.today')} />
    <Paper art="checkout" place={{ left: 134, top: 116, width: 172, turn: 4 }} mark={t('pageChanges.sceneNew')} />
    <Wish words={t('pageChanges.sceneBuildWish')} compact={false} />
</>);

const Have = ({ compact }: SceneProps) => (<>
    <Paper art="letter" place={compact ? { left: 34, top: 18, width: 108, turn: 5 } : { left: 126, top: 30, width: 178, turn: 5 }} />
    <Paper art="basket" place={compact ? { left: 10, top: 78, width: 122 } : { left: 28, top: 108, width: 208 }} />
    <View style={[styles.pill, compact ? { left: 12, top: 134 } : { left: 58, top: 208 }]}>
        <Text style={[styles.pillWords, compact ? styles.pillWordsCompact : null]} disableUiFontScaling>€80</Text>
        <View style={styles.toggle}><View style={styles.toggleKnob} /></View>
        <Text style={[styles.pillWords, compact ? styles.pillWordsCompact : null]} disableUiFontScaling>€50</Text>
    </View>
</>);

const Value = ({ compact }: SceneProps) => {
    const { theme } = useUnistyles();
    const glyph = compact ? 11 : 16;
    return (<>
        <Paper art="basket" place={compact ? { left: 14, top: 26, width: 122 } : { left: 43, top: 34, width: 240 }} />
        <View style={[styles.pill, styles.stepper, compact ? { left: 24, top: 110 } : { left: 92, top: 196 }]}>
            <Icon name="minus" size={glyph} color={theme.colors.text.secondary} />
            <Text style={[styles.stepperWords, compact ? styles.stepperWordsCompact : null]} disableUiFontScaling>€40</Text>
            <Icon name="plus" size={glyph} color={theme.colors.text.secondary} />
        </View>
    </>);
};

type SceneProps = Readonly<{ compact: boolean }>;
const SCENES: Record<StartScene, React.ComponentType<SceneProps>> = { versions: Versions, build: Build, have: Have, value: Value };

/** A drawing on dotted ground. It says nothing to a screen reader: the card's words do. */
export const StartSceneArt = React.memo(function StartSceneArt({ scene, compact, cardWidth }: Readonly<{ scene: StartScene; compact: boolean; cardWidth: number }>) {
    const { theme } = useUnistyles();
    const Scene = SCENES[scene];
    const stage: ViewStyle = compact ? COMPACT : { ...WIDE, transform: [{ scale: Math.min(1, cardWidth / WIDE.width) }] };
    const dots = `start-dots-${scene}`;
    return (
        <View style={styles.ground} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none">
            <Svg width="100%" height="100%" style={StyleSheet.absoluteFill}>
                <Defs><Pattern id={dots} width={14} height={14} patternUnits="userSpaceOnUse"><Circle cx={7} cy={7} r={0.9} fill={theme.colors.border.strong} /></Pattern></Defs>
                <Rect width="100%" height="100%" fill={`url(#${dots})`} />
            </Svg>
            <View style={[styles.stage, stage]}><Scene compact={compact} /></View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    ground: { flex: 1, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', backgroundColor: theme.colors.surface.inset },
    stage: { position: 'relative' },
    paper: { position: 'absolute', borderRadius: 8, boxShadow: '0 8px 24px rgba(40, 26, 14, 0.18)' },
    paperClip: { borderRadius: 8, overflow: 'hidden', borderWidth: 1, borderColor: 'rgba(60, 42, 31, 0.14)' },
    mark: { position: 'absolute', left: 8, bottom: 8, minWidth: 26, height: 26, paddingHorizontal: 7, borderRadius: 7, alignItems: 'center', justifyContent: 'center', backgroundColor: '#111111' },
    markWords: { ...Typography.default('semiBold'), fontSize: 13, lineHeight: 16, color: '#FFFFFF' },
    wishRow: { position: 'absolute', left: 8, right: 8, alignItems: 'center' },
    wish: { maxWidth: '100%', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, borderBottomRightRadius: 5, backgroundColor: theme.colors.button.primary.background },
    wishCompact: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 13 },
    wishWords: { ...Typography.default('medium'), fontSize: 15, lineHeight: 20, color: theme.colors.button.primary.tint, textAlign: 'center' },
    wishWordsCompact: { fontSize: 12, lineHeight: 16 },
    pill: { position: 'absolute', flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 99, backgroundColor: theme.colors.edge.cardFill, boxShadow: '0 4px 16px rgba(40, 26, 14, 0.2)' },
    pillWords: { ...Typography.default('semiBold'), fontSize: 15, lineHeight: 19, color: theme.colors.text.primary },
    pillWordsCompact: { fontSize: 12, lineHeight: 15 },
    toggle: { width: 28, height: 17, padding: 2, borderRadius: 9, backgroundColor: theme.colors.text.primary },
    toggleKnob: { width: 13, height: 13, borderRadius: 7, backgroundColor: theme.colors.edge.cardFill },
    stepper: { gap: 14, paddingHorizontal: 18, paddingVertical: 8 },
    stepperWords: { ...Typography.default('semiBold'), fontSize: 26, lineHeight: 32, letterSpacing: -0.6, color: theme.colors.text.primary },
    stepperWordsCompact: { fontSize: 16, lineHeight: 20 },
}));
