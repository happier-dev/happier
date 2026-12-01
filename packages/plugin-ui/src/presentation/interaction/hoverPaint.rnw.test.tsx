import * as React from 'react';
import { describe, expect, it } from 'vitest';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { HAPPIER_MOTION_V1 } from './motion.js';
import { HappierPressable } from './Pressable.js';
import {
  happierHoverPaintTransitionStyle,
  happierInteractionTransitionStyle,
} from './pressFeedback.js';

const fadeOut = `${HAPPIER_MOTION_V1.hoverMs}ms`;

describe('hover paint timing (instant in, eased out)', () => {
  it('paints a hover at once and lets it fade when the pointer leaves', () => {
    expect(happierHoverPaintTransitionStyle(true)).toMatchObject({
      transitionProperty: 'background-color',
      transitionDuration: '0ms',
    });
    expect(happierHoverPaintTransitionStyle(false)).toMatchObject({
      transitionProperty: 'background-color',
      transitionDuration: fadeOut,
    });
    expect(HAPPIER_MOTION_V1.hoverMs).toBeGreaterThan(0);
  });

  it('drops the fade under reduced motion', () => {
    expect(happierHoverPaintTransitionStyle(false, true)).toBeUndefined();
  });

  it('keeps a control’s press timing beside the hover fade, property by property', () => {
    expect(
      happierInteractionTransitionStyle({ pressed: false, hovered: false }, [
        'transform',
        'opacity',
      ]),
    ).toMatchObject({
      transitionProperty: 'transform, opacity, background-color',
      transitionDuration: `180ms, 180ms, ${fadeOut}`,
    });
    expect(
      happierInteractionTransitionStyle({ pressed: true, hovered: true }, [
        'opacity',
      ]),
    ).toMatchObject({
      transitionProperty: 'opacity, background-color',
      transitionDuration: '120ms, 0ms',
    });
  });

  it('gives every stateful shared pressable the hover fade without the caller asking', () => {
    const mounted = mountThroughReactNativeWeb(
      <HappierPressable
        testID="row"
        accessibilityLabel="Row"
        onPress={() => {}}
        style={(state) => ({
          backgroundColor: state.hovered ? 'rgb(1, 2, 3)' : 'transparent',
        })}
      />,
    );
    try {
      const row = mounted.container.querySelector<HTMLElement>(
        '[data-testid="row"]',
      )!;
      expect(row.style.transitionProperty).toBe('background-color');
      expect(row.style.transitionDuration).toBe(fadeOut);
    } finally {
      mounted.unmount();
    }
  });
});
