import { describe, expect, it } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { SURFACE_THEME_FIXTURE } from '../../surfaceFixture.testSupport.js';
import { HappierWidgetSummary } from './WidgetSummary.js';

const byId = (root: HTMLElement, id: string) => root.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe('a widget summary still being read', () => {
  it('holds the figure and sentence lines as quiet bars, says it is busy, and draws no figure', () => {
    const view = mountThroughReactNativeWeb(
      <HappierWidgetSummary theme={SURFACE_THEME_FIXTURE} testID="summary" figure="Loading" unit="for the slowest visitors" pending />,
    );
    try {
      expect(byId(view.container, 'summary.pending.figure')).not.toBeNull();
      expect(byId(view.container, 'summary.pending.sentence')).not.toBeNull();
      expect(view.container.querySelector('[aria-busy="true"]')?.getAttribute('aria-label')).toBe('Loading');
      expect(view.container.textContent).not.toContain('for the slowest visitors');
    } finally { view.unmount(); }
  });

  it('draws its figure, unit and sentence once answered', () => {
    const view = mountThroughReactNativeWeb(
      <HappierWidgetSummary theme={SURFACE_THEME_FIXTURE} testID="summary" figure="1.42 s" unit="for the slowest visitors" sentence="Over your 1.2 s limit" />,
    );
    try {
      expect(byId(view.container, 'summary.pending.figure')).toBeNull();
      expect(view.container.textContent).toContain('1.42 s');
      expect(view.container.querySelector('[aria-busy="true"]')).toBeNull();
    } finally { view.unmount(); }
  });
});

describe('a widget summary on a phone', () => {
  // Plans at 390 px, December 23: "1h 59m" read "1h 5…" while its caption "until Plans QA compatible starts…" kept the room.
  it('gives the room to the figure and lets the unit be cut instead', () => {
    const view = mountThroughReactNativeWeb(
      <HappierWidgetSummary theme={SURFACE_THEME_FIXTURE} testID="summary" widthPx={326} figure="1h 59m" unit="until Plans QA compatible starts over" />,
    );
    try {
      const shrink = (text: string) => {
        const node = [...view.container.querySelectorAll<HTMLElement>('*')].find(el => el.childElementCount === 0 && el.textContent === text)!;
        return Number(getComputedStyle(node).flexShrink || '0');
      };
      expect(shrink('1h 59m')).toBe(0);
      expect(shrink('until Plans QA compatible starts over')).toBeGreaterThan(0);
    } finally { view.unmount(); }
  });
});
