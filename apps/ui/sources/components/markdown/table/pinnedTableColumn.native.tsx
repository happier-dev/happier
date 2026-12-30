import * as React from 'react';
import type { ScrollView, StyleProp, ViewStyle } from 'react-native';
import Animated, { useAnimatedRef, useAnimatedStyle, useScrollOffset, type AnimatedRef, type SharedValue } from 'react-native-reanimated';

export type PinnedTableColumn = Readonly<{ scrollRef: AnimatedRef<ScrollView>; offset: SharedValue<number> }>;

/** Follows the horizontal scroller on the UI thread, so the column never trails behind the finger. */
export function usePinnedTableColumn(): PinnedTableColumn {
    const scrollRef = useAnimatedRef<ScrollView>();
    const offset = useScrollOffset(scrollRef);
    return React.useMemo(() => ({ scrollRef, offset }), [offset, scrollRef]);
}

export function PinnedTableCell({ pin, style, children }: Readonly<{ pin: PinnedTableColumn; style: StyleProp<ViewStyle>; children: React.ReactNode }>) {
    const { offset } = pin;
    // A pull past the start moves the whole table; only what scrolled away is made up for.
    const pinned = useAnimatedStyle(() => ({ transform: [{ translateX: Math.max(0, offset.value) }] }), [offset]);
    return <Animated.View style={[style, { zIndex: 1 }, pinned]}>{children}</Animated.View>;
}
