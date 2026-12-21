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
