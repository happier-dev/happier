import * as React from 'react';
import type { ViewProps } from 'react-native';
import Animated, { type SharedValue, useAnimatedProps, useAnimatedStyle, useDerivedValue } from 'react-native-reanimated';
import Swipeable, { type SwipeableProps } from 'react-native-gesture-handler/ReanimatedSwipeable';
import { StyleSheet } from 'react-native-unistyles';

export type { SwipeableMethods as RowSwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable';

/**
 * The swipe host every list row uses. Its actions lie behind the row, and our rows draw no surface of their own, so
 * the actions are painted only once a swipe has started. The SDK's Swipeable stopped doing this in 3.1: at rest it
 * turns off their touches but keeps drawing them.
 */
export function RowSwipeable({ renderLeftActions, renderRightActions, ...props }: SwipeableProps): React.ReactElement {
  return (
    <Swipeable
      {...props}
      renderLeftActions={renderLeftActions
        ? (progress, translation, methods) => (
          <RevealedActions progress={progress}>{renderLeftActions(progress, translation, methods)}</RevealedActions>
        )
        : undefined}
      renderRightActions={renderRightActions
        ? (progress, translation, methods) => (
          <RevealedActions progress={progress}>{renderRightActions(progress, translation, methods)}</RevealedActions>
        )
        : undefined}
    />
  );
}

function RevealedActions(props: Readonly<{ progress: SharedValue<number>; children: React.ReactNode }>) {
  const { progress } = props;
  const hidden = useDerivedValue(() => progress.value === 0, [progress]);
  const revealStyle = useAnimatedStyle(() => ({ opacity: hidden.value ? 0 : 1 }), [hidden]);
  const accessibilityProps = useAnimatedProps<ViewProps>(() => ({
    accessibilityElementsHidden: hidden.value,
    importantForAccessibility: hidden.value ? 'no-hide-descendants' : 'auto',
    'aria-hidden': hidden.value,
  }), [hidden]);
  return <Animated.View animatedProps={accessibilityProps} style={[styles.actions, revealStyle]}>{props.children}</Animated.View>;
}

const styles = StyleSheet.create({
  // A row, so each action keeps filling the list row's height.
  actions: { flexDirection: 'row' },
});
