import * as React from 'react';
import { View, type ViewStyle } from 'react-native';
import Svg, { Circle, Defs, Pattern, Rect } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import { MiniPage, type MiniPageArt } from './MiniPage';

const SITE_PAPER = '#fbf6ee';

/** What each way of starting looks like when it is under way. */
export type StartScene = 'versions' | 'build' | 'have' | 'value';

/** The drawing's own room; the card centres it and cuts what stands past its edge. */
const WIDE = { width: 326, height: 280 } as const;
const COMPACT = { width: 148, height: 168 } as const;
export const START_SCENE_HEIGHT_PX = WIDE.height;
export const START_SCENE_COMPACT_WIDTH_PX = COMPACT.width;

type Place = Readonly<{ left: number; top: number; width: number; turn?: number }>;

function Paper({ art, place, mark, compact }: Readonly<{ art: MiniPageArt; place: Place; mark?: string; compact: boolean }>) {
    return (
        <View style={[styles.paper, { left: place.left, top: place.top, width: place.width, transform: [{ rotate: `${place.turn ?? 0}deg` }] }]}>
            <View style={styles.paperClip}><MiniPage art={art} width={place.width} /></View>
            {mark ? <View style={[styles.mark, compact ? styles.markCompact : null]}><Text style={styles.markWords} disableUiFontScaling>{mark}</Text></View> : null}
        </View>
    );
}

function Wish({ words, compact }: Readonly<{ words: string; compact: boolean }>) {
    return (
        <View style={[styles.wishRow, { top: compact ? 20 : 26 }]}>
            <View style={[styles.wish, compact ? styles.wishCompact : null]}>
                <Text style={[styles.wishWords, compact ? styles.wishWordsCompact : null]} numberOfLines={2} disableUiFontScaling>{words}</Text>
            </View>
        </View>
    );
}

const Versions = ({ compact }: SceneProps) => (<>
    <Paper compact={compact} art="address" place={compact ? { left: -14, top: 84, width: 97, turn: -5 } : { left: 16, top: 119, width: 163, turn: -5 }} mark="A" />
    <Paper compact={compact} art="letter" place={compact ? { left: 66, top: 84, width: 97, turn: 5 } : { left: 147, top: 119, width: 163, turn: 5 }} mark="C" />
    <Paper compact={compact} art="shelf" place={compact ? { left: 26, top: 75, width: 97 } : { left: 82, top: 108, width: 163 }} mark="B" />
    <Wish words={t('pageChanges.sceneWish')} compact={compact} />
</>);

const Build = ({ compact }: SceneProps) => (<>
    <Paper compact={compact} art="oldCheckout" place={compact ? { left: 4, top: 78, width: 97, turn: -4 } : { left: 30, top: 116, width: 163, turn: -4 }} mark={t('visitorVersions.today')} />
    <Paper compact={compact} art="newCheckout" place={compact ? { left: 46, top: 78, width: 97, turn: 4 } : { left: 133, top: 116, width: 163, turn: 4 }} mark={t('pageChanges.sceneNew')} />
    <Wish words={t('pageChanges.sceneBuildWish')} compact={compact} />
</>);

/** The same basket twice, cut before its sums: only the amount differs. */
const Have = ({ compact }: SceneProps) => {
    const half = compact ? 60 : 107;
    return (<>
        <Paper compact={compact} art="letter" place={compact ? { left: 33, top: 17, width: 109, turn: 4 } : { left: 124, top: 29, width: 183, turn: 4 }} />
        <View style={[styles.paper, styles.halves, compact ? { left: 9, bottom: 15 } : { left: 26, bottom: 29 }]}>
            {[0, 1].map((side) => <View key={side} style={{ width: half, height: half * 1.32, overflow: 'hidden', backgroundColor: SITE_PAPER }}><MiniPage art="basket" width={half * 1.78} /></View>)}
            <View style={[styles.pillRow, { bottom: compact ? 6 : 13 }]}>
                <View style={[styles.pill, compact ? styles.pillCompact : null]}>
                    <Text style={[styles.pillWords, compact ? styles.pillWordsCompact : null]} disableUiFontScaling>€80</Text>
                    <View style={[styles.toggle, compact ? styles.toggleCompact : null]}><View style={[styles.toggleKnob, compact ? styles.toggleKnobCompact : null]} /></View>
                    <Text style={[styles.pillWords, compact ? styles.pillWordsCompact : null]} disableUiFontScaling>€50</Text>
                </View>
            </View>
        </View>
    </>);
};

const Value = ({ compact }: SceneProps) => {
    const { theme } = useUnistyles();
    const glyph = compact ? 11 : 16;
    return (<>
        <Paper compact={compact} art="basket" place={compact ? { left: 20, top: 16, width: 109 } : { left: 43, top: 34, width: 240 }} />
        <View style={[styles.pillRow, { bottom: compact ? 13 : 29 }]}>
            <View style={[styles.pill, styles.stepper, compact ? styles.stepperCompact : null]}>
                <Icon name="minus" size={glyph} color={theme.colors.text.secondary} />
                <Text style={[styles.stepperWords, compact ? styles.stepperWordsCompact : null]} disableUiFontScaling>€40</Text>
                <Icon name="plus" size={glyph} color={theme.colors.text.secondary} />
            </View>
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
    paper: { position: 'absolute', borderRadius: 8, boxShadow: '0 5px 20px rgba(40, 25, 10, 0.18)' },
    paperClip: { borderRadius: 8, overflow: 'hidden', borderWidth: 1, borderColor: 'rgba(0, 0, 0, 0.1)' },
    halves: { flexDirection: 'row', gap: 1, overflow: 'hidden', backgroundColor: 'rgba(0, 0, 0, 0.16)' },
    mark: { position: 'absolute', left: 8, bottom: 8, minWidth: 22, height: 22, paddingHorizontal: 6, borderRadius: 7, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.button.primary.background },
    markCompact: { left: undefined, right: 3, bottom: 3 },
    markWords: { ...Typography.default('semiBold'), fontSize: 12, lineHeight: 16, color: theme.colors.button.primary.tint },
    wishRow: { position: 'absolute', left: 8, right: 8, alignItems: 'center' },
    wish: { maxWidth: '100%', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, borderBottomRightRadius: 5, backgroundColor: theme.colors.text.primary },
    wishCompact: { maxWidth: 116, paddingHorizontal: 12, paddingVertical: 4, borderRadius: 13 },
    wishWords: { ...Typography.default('medium'), fontSize: 15, lineHeight: 20, color: theme.colors.surface.base, textAlign: 'center' },
    wishWordsCompact: { fontSize: 13, lineHeight: 18 },
    pillRow: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
    pill: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 99, backgroundColor: theme.colors.edge.cardFill, boxShadow: '0 3px 13px rgba(40, 25, 10, 0.22)' },
    pillCompact: { gap: 4, paddingHorizontal: 6, paddingVertical: 2 },
    pillWords: { ...Typography.default('semiBold'), fontSize: 14, lineHeight: 18, color: theme.colors.text.primary },
    pillWordsCompact: { fontSize: 11.5, lineHeight: 15 },
    toggle: { width: 29, height: 18, padding: 2, borderRadius: 10, backgroundColor: theme.colors.text.primary },
    toggleCompact: { width: 13, height: 8, padding: 1, borderRadius: 4 },
    toggleKnob: { width: 14, height: 14, borderRadius: 7, backgroundColor: theme.colors.surface.base },
    toggleKnobCompact: { width: 6, height: 6, borderRadius: 3 },
    stepper: { gap: 18, paddingHorizontal: 18, paddingVertical: 8 },
    stepperCompact: { gap: 8, paddingHorizontal: 8, paddingVertical: 4 },
    stepperWords: { ...Typography.default('semiBold'), fontSize: 26, lineHeight: 32, letterSpacing: -0.6, color: theme.colors.text.primary },
    stepperWordsCompact: { fontSize: 16, lineHeight: 20 },
}));
