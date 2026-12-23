import * as React from 'react';
import { StyleSheet } from 'react-native';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});

const { AnchoredTooltipBubble } = await import('./AnchoredTooltip');

// Owner 2026-11-11 (OWNER-1334-ROWS/04, the 'Look' tooltip): a full hairline boxes a label this small. Every tooltip
// keeps only the corner light the rim catches at its top left.
describe('tooltip edge', () => {
  it('draws no full hairline around the bubble, only the rim’s light', async () => {
    const screen = await renderScreen(
      <AnchoredTooltipBubble label="Look" testID="tooltip" />,
    );
    const rims = screen
      .findAll((node) => typeof node.type === 'string')
      .map((node) => StyleSheet.flatten(node.props.style) as Readonly<Record<string, unknown>> | undefined)
      .filter((style) => typeof style?.boxShadow === 'string' && style.boxShadow.includes('inset'));
    // The rim is one layer of inset light; an inset ring or a border on it would be the full hairline.
    expect(rims).toHaveLength(1);
    expect(rims[0]!.boxShadow).not.toMatch(/inset 0 0 0 [\d.]+px/);
    expect(rims[0]!.borderWidth).toBeUndefined();
    const bubble = screen.findAll((node) => node.props.testID === 'tooltip');
    expect(bubble.length).toBeGreaterThan(0);
    for (const node of bubble) expect(Number(StyleSheet.flatten(node.props.style)?.borderWidth ?? 0)).toBe(0);
  });
});
