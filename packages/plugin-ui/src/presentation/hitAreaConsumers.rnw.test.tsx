import { act, type ReactNode } from 'react';
import { Text, View } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginUiPlatform } from '@happier-dev/plugin-sdk/ui';

import { SURFACE_CONTEXT_THEME_FIXTURE } from '../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { HappierUiPlatformProvider } from '../environment/context.js';
import { HappierListItem } from './collection/List.js';
import { resolveHappierCollectionRowHeight } from './collection/CollectionRowContent.js';
import { HappierFieldStepper } from './form/FieldStepper.js';
import { HappierDragGrip, HappierDragGripTrigger, HAPPIER_DRAG_GRIP_METRICS } from './interaction/DragGrip.js';
import { HappierComposerStatusBadge } from './status/ComposerStatusBadge.js';
import { hitAreaClippingAncestors, readHitAreaReach as hitFrame } from './interaction/hitArea.testSupport.js';
import { resolveHappierFieldTextInputMetrics, HAPPIER_FIELD_BOX_METRICS } from './form/FieldBox.js';
import { HappierSelect } from './form/Fields.js';
import { resolveHappierPageRowMetrics } from './layout/pageRowMetrics.js';
import { HAPPIER_TREE_ROW_METRICS } from './navigation/TreeRow.js';

/**
 * A touch target is the hit area, never the drawn control (DESIGN.md → Accessibility). Rows, forms and
 * data marks keep their designed size under a finger; their hit areas reach past the drawn box only into
 * the real gap beside them, so neighbours never overlap.
 */
const theme = SURFACE_CONTEXT_THEME_FIXTURE;

function mountIn(platform: PluginUiPlatform, children: ReactNode) {
  return mountThroughReactNativeWeb(
    <HappierUiPlatformProvider platform={{ platform, colorScheme: 'light' }}>{children}</HappierUiPlatformProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const px = (value: string) => Number.parseFloat(value) || 0;

function byTestId(container: HTMLElement, id: string): HTMLElement {
  const node = container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  if (node === null) throw new Error(`missing ${id}`);
  return node;
}


describe('row geometry stays designed under a finger', () => {
  it('draws every page row density at its own height on touch', () => {
    for (const density of ['comfortable', 'cozy', 'compact', 'inspector'] as const) {
      for (const shape of ['standard', 'list'] as const) {
        expect(resolveHappierPageRowMetrics({ density, shape, touch: true }).minHeightPx)
          .toBe(resolveHappierPageRowMetrics({ density, shape, touch: false }).minHeightPx);
      }
    }
    expect(resolveHappierPageRowMetrics({ density: 'compact', shape: 'list', touch: true }).minHeightPx).toBeLessThan(44);
  });

  it('keeps a compact collection row at a readable design height, not the finger target', () => {
    expect(resolveHappierCollectionRowHeight('compact', true)).toBeLessThan(44);
    expect(resolveHappierCollectionRowHeight('compact', true)).toBeGreaterThanOrEqual(resolveHappierCollectionRowHeight('compact', false));
  });

  it('draws a phone-narrow tree at the touch density rather than a finger floor', () => {
    expect((HAPPIER_TREE_ROW_METRICS as Record<string, unknown>).compactMinHeightPx).toBeUndefined();
  });

  for (const [platform] of [['ios'], ['android']] as const) {
    it(`keeps a tight ${platform} list row at its density and never reaches over the next row`, () => {
      const mount = mountIn(platform, <View>
        <HappierListItem theme={theme} density="tight" title="First" onPress={() => {}} testID="first" />
        <HappierListItem theme={theme} density="tight" title="Second" onPress={() => {}} testID="second" />
      </View>);
      try {
        const row = byTestId(mount.container, 'first');
        expect(px(getComputedStyle(row).minHeight)).toBe(36);
        const frame = hitFrame(row);
        // Flush rows have no gap to reach into: the row is its own hit area.
        expect(frame === null || (frame.top === 0 && frame.bottom === 0)).toBe(true);
      } finally { mount.unmount(); }
    });
  }
});

describe('form controls stay designed under a finger', () => {
  it('fills the field box with a single-line input instead of growing it to the target', () => {
    const metrics = resolveHappierFieldTextInputMetrics({ nativeMinimumTargetSize: 48 });
    expect(metrics.minHeight).toBeLessThanOrEqual(HAPPIER_FIELD_BOX_METRICS.minHeightPx);
  });

  it('draws stepper buttons at the field height and reaches outward only', () => {
    const mount = mountIn('ios', <HappierFieldStepper
      colors={{ borderColor: 'gray', backgroundColor: 'white' }} focusColor="blue" decreaseLabel="Less" increaseLabel="More"
      canDecrement canIncrement onStep={() => {}} renderSymbol={(symbol) => <Text>{symbol}</Text>} testID="count">
      <Text>3</Text>
    </HappierFieldStepper>);
    try {
      const minus = byTestId(mount.container, 'count.decrement');
      const plus = byTestId(mount.container, 'count.increment');
      expect(px(getComputedStyle(minus).minHeight)).toBe(HAPPIER_FIELD_BOX_METRICS.minHeightPx);
      expect(px(getComputedStyle(minus).minWidth)).toBe(HAPPIER_FIELD_BOX_METRICS.minHeightPx);
      expect(hitFrame(minus)).toMatchObject({ top: 6, bottom: 6, left: 6, right: 0 });
      expect(hitFrame(plus)).toMatchObject({ top: 6, bottom: 6, left: 0, right: 6 });
    } finally { mount.unmount(); }
  });

  it('keeps the compact stepper buttons reachable outside the shared box (nothing clips their hit area)', () => {
    const mount = mountIn('ios', <HappierFieldStepper compact
      colors={{ borderColor: 'gray', backgroundColor: 'white' }} focusColor="blue" decreaseLabel="Less" increaseLabel="More"
      canDecrement canIncrement onStep={() => {}} renderSymbol={(symbol) => <Text>{symbol}</Text>} testID="count">
      <Text>3</Text>
    </HappierFieldStepper>);
    try {
      const minus = byTestId(mount.container, 'count.decrement');
      const plus = byTestId(mount.container, 'count.increment');
      // Drawn inside the one field box (its border takes a pixel each side); the reach still meets the target.
      const inner = HAPPIER_FIELD_BOX_METRICS.minHeightPx - 2 * HAPPIER_FIELD_BOX_METRICS.borderWidthPx;
      expect(px(getComputedStyle(minus).minHeight)).toBe(inner);
      expect(hitFrame(minus)).toMatchObject({ top: (44 - inner) / 2, bottom: (44 - inner) / 2, right: 0 });
      expect(hitFrame(plus)).toMatchObject({ top: (44 - inner) / 2, bottom: (44 - inner) / 2, left: 0 });
      // The box is shorter than the hit area: a clipping box or button would cut the reach off.
      expect(hitAreaClippingAncestors(minus, mount.container)).toEqual([]);
      expect(hitAreaClippingAncestors(plus, mount.container)).toEqual([]);
    } finally { mount.unmount(); }
  });

  it('draws select options at their content size', () => {
    const mount = mountIn('android', <HappierSelect label="Plan" theme={theme} value="a" onChange={() => {}}
      options={[{ value: 'a', label: 'A', testID: 'opt-a' }, { value: 'b', label: 'B', testID: 'opt-b' }]} />);
    try {
      const option = byTestId(mount.container, 'opt-a');
      // Content-sized: its hit area is measured on layout and reaches half the gap between options.
      expect(px(getComputedStyle(option).minHeight)).toBeLessThan(48);
    } finally { mount.unmount(); }
  });
});

/** Delivers a real RNW layout event to `node` (jsdom has no layout), as the measured owner receives it. */
function layOut(node: HTMLElement, width: number, height: number) {
  const handler = Reflect.get(node, '__reactLayoutHandler');
  if (typeof handler === 'function') act(() => handler({ nativeEvent: { layout: { x: 0, y: 0, width, height } } }));
}

describe('primitives on raw platform views take their hit area from the shared owner (web ignores hitSlop)', () => {
  const gripColors = { glyph: 'gray', activeGlyph: 'black', activeFill: 'white' };
  const touchBox = HAPPIER_DRAG_GRIP_METRICS.touch.box;

  it('reaches a standalone touch grip to the finger target with a real web frame', () => {
    const mount = mountIn('ios', <HappierDragGrip density="touch" accessibilityLabel="Move Review" colors={gripColors}
      renderGlyph={() => <Text>::</Text>} testID="grip" />);
    try {
      const grip = byTestId(mount.container, 'grip');
      expect(px(getComputedStyle(grip).width)).toBe(touchBox);
      const reach = (44 - touchBox) / 2;
      expect(hitFrame(grip)).toEqual({ top: reach, bottom: reach, left: reach, right: reach });
    } finally { mount.unmount(); }
  });

  it('gives a grip trigger one hit area, on its pressable, never a second one on the grip inside it', () => {
    const mount = mountIn('ios', <HappierDragGripTrigger density="touch" accessibilityLabel="Move Review" colors={gripColors}
      renderGlyph={() => <Text>::</Text>} testID="grip" onPress={() => {}} />);
    try {
      const trigger = byTestId(mount.container, 'grip');
      layOut(trigger, touchBox, touchBox);
      const reach = (44 - touchBox) / 2;
      expect(hitFrame(trigger)).toEqual({ top: reach, bottom: reach, left: reach, right: reach });
      expect(trigger.querySelectorAll('[data-happier-hit-area="true"]')).toHaveLength(1);
    } finally { mount.unmount(); }
  });

  it('reaches a composer status item to the finger target with a real web frame', () => {
    const mount = mountIn('ios', <HappierComposerStatusBadge label="Waiting" text={<Text>Waiting</Text>} tintColor="#eee" inkColor="#111"
      onPress={() => {}} testID="status" />);
    try {
      const item = byTestId(mount.container, 'status');
      layOut(item, 80, 24);
      expect(hitFrame(item)).toMatchObject({ top: 10, bottom: 10 });
    } finally { mount.unmount(); }
  });
});
