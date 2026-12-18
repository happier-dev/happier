import { act } from 'react';
import { describe, expect, it } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { HappierSwitch } from './Switch.js';

const colors = {
  trackOn: '#111111',
  trackOff: '#cccccc',
  thumb: '#ffffff',
  focusRing: 'rgb(10, 132, 255)',
};

function ringed(container: HTMLElement): boolean {
  return [...container.querySelectorAll<HTMLElement>('*')].some(
    (node) => node.style.outlineColor === colors.focusRing,
  );
}

describe('HappierSwitch focus ring', () => {
  it('drops the keyboard ring when the person then flips the switch with the pointer (R6 L-R6-2)', () => {
    // Tab out of a field lands on the switch with a ring; a click on it was keeping that ring on screen.
    const mounted = mountThroughReactNativeWeb(
      <HappierSwitch
        value={false}
        onValueChange={() => undefined}
        colors={colors}
        accessibilityLabel="Include"
        testID="switch"
      />,
    );
    try {
      const control = mounted.container.querySelector<HTMLElement>(
        '[data-testid="switch"]',
      )!;
      act(() => {
        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }),
        );
        control.focus();
      });
      expect(ringed(mounted.container)).toBe(true);
      act(() => {
        control.dispatchEvent(
          new MouseEvent('pointerdown', { bubbles: true }),
        );
      });
      expect(ringed(mounted.container)).toBe(false);
    } finally {
      mounted.unmount();
    }
  });
});
