import * as React from 'react';
import { View } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { shadowLevelStyle } from '@/shadowElevation';

const SLATS = 11;
const PAPER = {
    light: { bezel: '#cfccc6', foot: '#b9b5ae', slatTop: '#f3f1ed', slatEnd: '#dcd8d1' },
    dark: { bezel: '#4a4845', foot: '#35332f', slatTop: '#44413d', slatEnd: '#312f2c' },
} as const;

/** Somebody's computer with the blinds down: they work on it, and only what they bring back is seen. The card on it is theirs. */
export function ClosedScreen(props: React.PropsWithChildren<Readonly<{ testID?: string; height: number }>>) {
    const { theme } = useUnistyles();
    const paper = theme.dark ? PAPER.dark : PAPER.light;
    const slat = `slat-${React.useId().replace(/[^\w-]/g, '')}`;
    return <View testID={props.testID} style={styles.computer}>
        <View style={[styles.screen, { minHeight: props.height, borderColor: paper.bezel }]}>
            <View style={styles.blinds} pointerEvents="none" aria-hidden>
                <Svg width="100%" height="100%" viewBox={`0 0 100 ${SLATS * 20}`} preserveAspectRatio="none">
                    <Defs><LinearGradient id={slat} x1="0" y1="0" x2="0" y2="1">
                        <Stop offset="0" stopColor={paper.slatTop} /><Stop offset="1" stopColor={paper.slatEnd} />
                    </LinearGradient></Defs>
                    <Rect width={100} height={SLATS * 20} fill={paper.foot} />
                    {Array.from({ length: SLATS }, (_, index) =>
                        <Rect key={index} y={index * 20} width={100} height={index === SLATS - 1 ? 16 : 19.2} fill={`url(#${slat})`} />)}
                </Svg>
            </View>
            <View style={styles.card}>{props.children}</View>
        </View>
        <Base bezel={paper.bezel} foot={paper.foot} />
    </View>;
}

/** The same computer with the blinds up: what happens on it can be seen. */
export function OpenScreen(props: React.PropsWithChildren<Readonly<{ testID?: string; height: number }>>) {
    const { theme } = useUnistyles();
    const paper = theme.dark ? PAPER.dark : PAPER.light;
    return <View testID={props.testID} style={styles.computer}>
        <View style={[styles.screen, styles.open, { minHeight: props.height, borderColor: paper.bezel }]}>{props.children}</View>
        <Base bezel={paper.bezel} foot={paper.foot} />
    </View>;
}

function Base({ bezel, foot }: Readonly<{ bezel: string; foot: string }>) {
    return <View style={[styles.base, { backgroundColor: bezel }]}><View style={[styles.notch, { backgroundColor: foot }]} /></View>;
}

const styles = StyleSheet.create(theme => ({
    computer: { width: '100%' },
    screen: { marginHorizontal: 14, paddingVertical: 18, paddingHorizontal: 18, alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
        borderWidth: 7, borderBottomWidth: 9, borderTopLeftRadius: 13, borderTopRightRadius: 13, borderBottomLeftRadius: 3, borderBottomRightRadius: 3 },
    open: { paddingVertical: 0, paddingHorizontal: 0, alignItems: 'stretch', justifyContent: 'flex-start', backgroundColor: theme.colors.surface.base },
    blinds: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
    card: { width: '100%', maxWidth: 286, borderRadius: 12, backgroundColor: theme.colors.surface.base, ...shadowLevelStyle(theme.colors.shadowLevels[3]) },
    base: { height: 11, borderTopLeftRadius: 2, borderTopRightRadius: 2, borderBottomLeftRadius: 12, borderBottomRightRadius: 12, alignItems: 'center' },
    notch: { width: 56, height: 4, borderBottomLeftRadius: 5, borderBottomRightRadius: 5 },
}));
