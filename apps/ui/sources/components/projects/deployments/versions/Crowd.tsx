import * as React from 'react';
import { Platform, View, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';

const VISITORS = 100;

/** The order in which visitors move over, spread across the crowd: whoever has the new one keeps it when it becomes more. */
const RANKS: readonly number[] = (() => {
    const at = (index: number) => (index * 61.803 + 17) % VISITORS;
    const ranks: number[] = [];
    Array.from({ length: VISITORS }, (_, index) => index).sort((a, b) => at(a) - at(b)).forEach((index, rank) => { ranks[index] = rank; });
    return ranks;
})();

/** How a visitor, or one of us, walks from one side to the other. */
export const crowdWalk = (index: number) => ({
    transitionProperty: 'left, margin-left, background-color', transitionDuration: '700ms', transitionTimingFunction: 'cubic-bezier(0.35, 0.7, 0.2, 1)', transitionDelay: `${(index * 37 % VISITORS) * 3}ms`,
}) as object;

/** A hundred visitors under the two sides. Whoever changes sides walks over and keeps their place. */
export const Crowd = React.memo(function Crowd({ count, gapPx, phone }: Readonly<{
    /** How many of the hundred have the side at the end. */
    count: number;
    /** The room between the two sides. */
    gapPx: number;
    phone: boolean;
}>) {
    const still = useReducedMotionPreference();
    const columns = phone ? 20 : 25;
    const rowPx = phone ? 12 : 15, dotPx = phone ? 6.5 : 9;
    // In parts of the width, so a window that changes its size moves nobody.
    const place = (index: number, end: boolean): ViewStyle => {
        const part = (index % columns + 0.5) / columns;
        return { width: dotPx, height: dotPx, borderRadius: dotPx / 2, top: Math.floor(index / columns) * rowPx,
            left: `${part * 50 + (end ? 50 : 0)}%`, marginLeft: gapPx * (end ? 1 - part : -part) / 2 - dotPx / 2 };
    };
    return (
        <View style={{ height: Math.ceil(VISITORS / columns) * rowPx }} pointerEvents="none" importantForAccessibility="no-hide-descendants" aria-hidden>
            {RANKS.flatMap((_, index) => [false, true].map((end) => <View key={`${index}${end}`} style={[styles.place, place(index, end)]} />))}
            {RANKS.map((rank, index) => <View key={index} style={[styles.visitor, rank < count ? styles.visitorNew : null, place(index, rank < count), Platform.OS === 'web' && !still ? crowdWalk(index) : null]} />)}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    place: { position: 'absolute', borderWidth: 1, borderColor: theme.colors.border.strong },
    visitor: { position: 'absolute', backgroundColor: theme.colors.text.secondary },
    visitorNew: { backgroundColor: theme.colors.text.primary },
}));
