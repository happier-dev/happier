import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import {
  resolveHappierMenuSelection,
  useHappierMenuInteraction,
} from './Menu.js';

describe('Menu hot-path cost contracts (W53-E)', () => {
  it('defers typeahead label indexing until a typeahead key is actually pressed and skips it when disabled', () => {
    const items = Array.from({ length: 2000 }, (_, i) => ({
      id: `item-${i}`,
      label: `Action ${String(i).padStart(4, '0')}`,
    }));
    const itemIndexById = new Map(items.map((item, idx) => [item.id, idx] as const));
    const getItemLabel = vi.fn((item: (typeof items)[number]) => item.label);
    let latestHandleKeyPress!: ReturnType<typeof useHappierMenuInteraction<(typeof items)[number]>>['handleKeyPress'];
    let latestSelectedIndex = -1;

    function Harness(props: Readonly<{ enableTypeahead: boolean; items: readonly (typeof items)[number][] }>) {
      const interaction = useHappierMenuInteraction({
        items: props.items,
        itemIndexById,
        open: true,
        enableTypeahead: props.enableTypeahead,
        onRequestClose: () => {},
        getItemLabel,
      });
      latestHandleKeyPress = interaction.handleKeyPress;
      latestSelectedIndex = interaction.selectedIndex;
      return null;
    }

    // 1. Searchable menus / command palettes pass enableTypeahead: false — zero eager label extraction.
    const disabledMount = mountThroughReactNativeWeb(<Harness enableTypeahead={false} items={items} />);
    try {
      expect(getItemLabel).toHaveBeenCalledTimes(0);
      expect(latestSelectedIndex).toBe(0);
      // Arrow navigation still works without touching typeahead.
      act(() => {
        expect(latestHandleKeyPress('ArrowDown', () => {})).toBe(true);
      });
      expect(latestSelectedIndex).toBe(1);
      expect(getItemLabel).toHaveBeenCalledTimes(0);
      // Printable keys are declined when typeahead is disabled.
      act(() => {
        expect(latestHandleKeyPress('a', () => {})).toBe(false);
      });
      expect(getItemLabel).toHaveBeenCalledTimes(0);
    } finally {
      disabledMount.unmount();
    }

    // 2. When enableTypeahead is true, mounting without typing builds nothing eagerly; first typeahead key builds once and reuses.
    getItemLabel.mockClear();
    const enabledMount = mountThroughReactNativeWeb(<Harness enableTypeahead items={items} />);
    try {
      expect(getItemLabel).toHaveBeenCalledTimes(0);
      act(() => {
        expect(latestHandleKeyPress('ArrowDown', () => {})).toBe(true);
      });
      expect(getItemLabel).toHaveBeenCalledTimes(0);

      // First typeahead keypress builds the index once (2,000 reads) and jumps to the next match.
      act(() => {
        expect(latestHandleKeyPress('a', () => {})).toBe(true);
      });
      expect(getItemLabel).toHaveBeenCalledTimes(items.length);
      expect(latestSelectedIndex).toBe(2);

      // Second typeahead keypress reuses the cached index without re-reading labels.
      act(() => {
        expect(latestHandleKeyPress('c', () => {})).toBe(true);
      });
      expect(getItemLabel).toHaveBeenCalledTimes(items.length);
      expect(latestSelectedIndex).toBe(3);
    } finally {
      enabledMount.unmount();
    }
  });

  it('resolves directional menu selection in O(1) without scanning or allocating all enabled indices', () => {
    const raw = Array.from({ length: 2000 }, (_, i) => ({
      id: `item-${i}`,
      disabled: i % 10 === 5,
    }));
    let elementReads = 0;
    const proxied = new Proxy(raw, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/u.test(prop)) {
          elementReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    // Stepping forward from 500 -> 501 should inspect only O(1) neighbours, not all 2,000 items.
    elementReads = 0;
    expect(resolveHappierMenuSelection({ items: proxied, selectedIndex: 500, direction: 1, wrap: false })).toBe(501);
    expect(elementReads).toBeLessThanOrEqual(4);

    // Stepping across a disabled item (504 -> 506) reads only O(1) neighbours.
    elementReads = 0;
    expect(resolveHappierMenuSelection({ items: proxied, selectedIndex: 504, direction: 1, wrap: false })).toBe(506);
    expect(elementReads).toBeLessThanOrEqual(6);

    // Stepping backward across a disabled item (506 -> 504).
    elementReads = 0;
    expect(resolveHappierMenuSelection({ items: proxied, selectedIndex: 506, direction: -1, wrap: false })).toBe(504);
    expect(elementReads).toBeLessThanOrEqual(6);

    // Boundary & edge parity checks.
    const small = [
      { id: '0', disabled: true },
      { id: '1' },
      { id: '2', disabled: true },
      { id: '3' },
      { id: '4', disabled: true },
    ] as const;
    expect(resolveHappierMenuSelection({ items: small, selectedIndex: -1, direction: 1, wrap: false })).toBe(1);
    expect(resolveHappierMenuSelection({ items: small, selectedIndex: -1, direction: -1, wrap: false })).toBe(3);
    expect(resolveHappierMenuSelection({ items: small, selectedIndex: 1, direction: -1, wrap: false })).toBe(1);
    expect(resolveHappierMenuSelection({ items: small, selectedIndex: 1, direction: -1, wrap: true })).toBe(3);
    expect(resolveHappierMenuSelection({ items: small, selectedIndex: 3, direction: 1, wrap: false })).toBe(3);
    expect(resolveHappierMenuSelection({ items: small, selectedIndex: 3, direction: 1, wrap: true })).toBe(1);
    expect(resolveHappierMenuSelection({ items: small, selectedIndex: 2, direction: 1, wrap: false })).toBe(1);
    expect(resolveHappierMenuSelection({ items: small, selectedIndex: 2, direction: -1, wrap: false })).toBe(3);
    expect(resolveHappierMenuSelection({ items: [{ id: 'x', disabled: true }], selectedIndex: 0, direction: 1, wrap: true })).toBe(-1);
    expect(resolveHappierMenuSelection({ items: [], selectedIndex: -1, direction: 1, wrap: true })).toBe(-1);
  });
});
