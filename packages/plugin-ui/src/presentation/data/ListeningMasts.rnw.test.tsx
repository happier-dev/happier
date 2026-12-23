import { describe, expect, it, vi } from 'vitest';
import { act } from 'react';

import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { ListeningMasts, type ListeningMast } from './ListeningMasts.js';

const masts = (count: number, onPress?: (key: string) => void): ListeningMast[] => Array.from({ length: count }, (_, index) => ({
  key: `s${index}`, name: `Service ${index}`, detail: `:${5170 + index}`, accessibilityLabel: `Open Service ${index}`,
  ...(onPress ? { onPress: () => onPress(`s${index}`) } : {}), testID: `mast.s${index}`,
}));

describe('ListeningMasts', () => {
  it('stands one mast per service with its name and address, each a button that opens it', () => {
    const pressed = vi.fn();
    const view = mountThroughReactNativeWeb(<ListeningMasts theme={theme} masts={masts(3, pressed)} width={460} height={110} testID="masts" />);
    try {
      const buttons = [...view.container.querySelectorAll('[role="button"]')];
      expect(buttons.map((node) => node.getAttribute('aria-label'))).toEqual(['Open Service 0', 'Open Service 1', 'Open Service 2']);
      expect(view.container.textContent).toContain('Service 1');
      expect(view.container.textContent).toContain(':5171');
      act(() => { (buttons[2] as HTMLElement).click(); });
      expect(pressed).toHaveBeenCalledWith('s2');
    } finally { view.unmount(); }
  });

  it('stands only as many masts as the width holds and says how many more there are', () => {
    const view = mountThroughReactNativeWeb(<ListeningMasts theme={theme} masts={masts(9)} width={300} height={110}
      moreLabel={(count) => `${count} more`} testID="masts" />);
    try {
      const shown = view.container.querySelectorAll('[data-testid^="mast.s"]').length;
      expect(shown).toBeGreaterThan(0);
      expect(shown).toBeLessThan(9);
      expect(view.container.textContent).toContain(`${9 - shown} more`);
    } finally { view.unmount(); }
    const onMore = vi.fn();
    const pressable = mountThroughReactNativeWeb(<ListeningMasts theme={theme} masts={masts(9)} width={300} height={110}
      moreLabel={(count) => `${count} more`} onMore={onMore} testID="masts" />);
    try {
      act(() => { (pressable.container.querySelector('[data-testid="masts.more"]') as HTMLElement).click(); });
      expect(onMore).toHaveBeenCalledTimes(1);
    } finally { pressable.unmount(); }
  });
});
