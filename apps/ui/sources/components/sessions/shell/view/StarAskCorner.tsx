import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';

import type { StarAskPresentation } from './StarAskCard';

/**
 * The card's width per ask: each is sized so its subtitle sets as a clean block beside the button,
 * with no dead zone and no orphan word. A narrower surface shrinks it to its own width less both insets.
 */
const CORNER_CARD_MAX_PX = {
  star: 490,
  supporter_prompt: 580,
} as const satisfies Record<StarAskPresentation['kind'], number>;
const CORNER_INSET_PX = 24;

/**
 * Pins a Star Ask card to the bottom-right corner of the surface it is placed in (the transcript
 * column, or the window for the developer preview), clear of the safe area, floating over it like a
 * toast. Only the card takes touches; the rest of the surface stays interactive.
 */
export function StarAskCorner(
  props: Readonly<{
    kind: StarAskPresentation['kind'];
    children: React.ReactNode;
  }>,
): React.ReactElement {
  const insets = useChromeSafeAreaInsets();
  return (
    <View
      pointerEvents="box-none"
      testID="star-ask-corner"
      style={[
        styles.lane,
        {
          left: insets.left + CORNER_INSET_PX,
          right: insets.right + CORNER_INSET_PX,
          bottom: insets.bottom + CORNER_INSET_PX,
        },
      ]}
    >
      <View
        pointerEvents="box-none"
        style={[styles.card, { maxWidth: CORNER_CARD_MAX_PX[props.kind] }]}
      >
        {props.children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create(() => ({
  // The lane spans the surface between both insets so the card can shrink on a narrow one; it
  // passes every touch through and the card keeps to the right edge.
  lane: {
    position: 'absolute',
    alignItems: 'flex-end',
  },
  card: {
    width: '100%',
  },
}));
