import * as React from 'react';
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { HappierSelectionActionBar, type HappierSelectionActionBarHost } from './SelectionActionBar.js';
const host: HappierSelectionActionBarHost = {
 Text: ({children}) => <span>{children}</span>, renderGlyph: () => null,
 OverflowMenu: () => null,
};
const COLORS = { foreground: 'white', primary: { background: 'white', foreground: 'black' } };
const glyph = (id: string) => () => <i data-glyph={id} />;
const buttonNamed = (container: HTMLElement, name: string) => Array.from(container.querySelectorAll<HTMLElement>('[role="button"]')).find(node => node.getAttribute('aria-label') === name);
  it('reveals wrapped-hint verbs across Right x6, End and Left without snapping back', async () => {
    vi.useFakeTimers();
    const observed = new Set<HTMLElement>();
    let resized: (entries: readonly { target: HTMLElement }[]) => void = () => {};
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: typeof resized) { resized = callback; }
      observe(node: HTMLElement) { observed.add(node); }
      unobserve(node: HTMLElement) { observed.delete(node); }
      disconnect() { observed.clear(); }
    });
    let scrollX = 0;
    const wrappedHost: HappierSelectionActionBarHost = { ...host,
      ActionHint: ({ children }) => <div>{children}</div>,
      VerbStrip: ({ children, scrollerRef, onLayout }) => {
        React.useLayoutEffect(() => {
          if (scrollerRef) scrollerRef.current = { scrollTo: ({ x }: { x: number }) => { scrollX = x; } } as import('react-native').ScrollView;
          onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: 163, height: 36 } } });
        });
        return <div data-testid="measured-strip">{children}</div>;
      },
    };
    const verbs = Array.from({ length: 7 }, (_, index) => ({ id: String(index), label: `Verb ${index}`, renderIcon: glyph(String(index)), onPress() {} }));
    const mounted = mountThroughReactNativeWeb(<HappierSelectionActionBar visible count={2} label="2 selected" actions={verbs} colors={COLORS} host={wrappedHost} reducedMotion />);
    try {
      const strip = mounted.container.querySelector('[data-testid="measured-strip"]')!;
      for (const node of observed) {
        const directIndex = Array.from(strip.children).indexOf(node);
        Object.defineProperties(node, {
          offsetParent: { configurable: true, get: () => node.parentElement },
          offsetLeft: { configurable: true, value: directIndex < 0 ? 0 : directIndex * 38 },
          offsetTop: { configurable: true, value: 0 },
          offsetWidth: { configurable: true, value: 36 }, offsetHeight: { configurable: true, value: 36 },
        });
      }
      await act(async () => { resized([...observed].map(target => ({ target }))); vi.runOnlyPendingTimers(); });
      await act(async () => { buttonNamed(mounted.container, 'Verb 0')!.focus(); });
      const expectedOffsets = [0, 0, 0, 25, 63, 101, 101, 101];
      for (const [step, key] of [...Array<string>(6).fill('ArrowRight'), 'End', 'ArrowLeft'].entries()) {
        await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
        const index = Number(document.activeElement!.getAttribute('aria-label')!.split(' ')[1]);
        expect(index * 38).toBeGreaterThanOrEqual(scrollX);
        expect(index * 38 + 36).toBeLessThanOrEqual(scrollX + 163);
        expect(scrollX).toBe(expectedOffsets[step]);
      }
    } finally { mounted.unmount(); vi.unstubAllGlobals(); vi.useRealTimers(); }
  });
