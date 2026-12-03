import { Dimensions } from 'react-native';
import { describe, expect, it, onTestFinished } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import { HAPPIER_PAGE_METRICS } from './pageMetrics.js';
import { resolveHappierViewportClass } from './viewportClass.js';
import {
  HAPPIER_SECTION_RULE_METRICS,
  HappierSectionRule,
} from './SectionRule.js';

const theme = createSurfaceContext().theme;

describe('section rule', () => {
  it('parts page groups with a plain hairline and the same room above and below it', () => {
    const view = mountThroughReactNativeWeb(
      <HappierSectionRule theme={theme} testID="rule" />,
    );
    onTestFinished(() => view.unmount());
    const rule = view.container.querySelector<HTMLElement>(
      '[data-testid="rule"]',
    )!;
    const style = getComputedStyle(rule);
    // A compact (phone) viewport takes the phone room; every other the wide one.
    const expected = resolveHappierViewportClass(Dimensions.get('window')) === 'compact'
      ? HAPPIER_PAGE_METRICS.sectionRuleGapPx.phone
      : HAPPIER_PAGE_METRICS.sectionRuleGapPx.wide;
    expect(Number.parseFloat(style.marginTop)).toBe(expected);
    expect(Number.parseFloat(style.marginBottom)).toBe(expected);
    // A separator, not content: announced as one, with no words of its own.
    expect(rule.getAttribute('role')).toBe('separator');
    expect(rule.textContent).toBe('');
  });

  it('draws the sheet connector on one axis: hairline, release words, bare target mark and label, hairline', () => {
    const view = mountThroughReactNativeWeb(
      <HappierSectionRule
        theme={theme}
        variant="connector"
        mark={<span data-testid="target-mark" />}
        prefix="Release on"
        label="Vercel · fathom"
        testID="connector"
      />,
    );
    onTestFinished(() => view.unmount());
    const connector = view.container.querySelector<HTMLElement>(
      '[data-testid="connector"]',
    )!;
    expect(Number.parseFloat(getComputedStyle(connector).marginTop)).toBe(
      HAPPIER_SECTION_RULE_METRICS.connectorGapPx,
    );
    expect(Number.parseFloat(getComputedStyle(connector).marginBottom)).toBe(
      HAPPIER_SECTION_RULE_METRICS.connectorGapPx,
    );
    expect(
      connector.querySelector('[data-testid="target-mark"]'),
    ).not.toBeNull();
    const mark = connector.querySelector('[data-testid="target-mark"]')!;
    const content = mark.parentElement!.parentElement!;
    expect(content.textContent).toContain('Release on');
    expect(content.textContent).toContain('Vercel · fathom');
    expect(getComputedStyle(content).flexDirection).toBe('row');
    expect(getComputedStyle(content).alignItems).toBe('center');
    // Two hairline halves meet the entire inline label from either side.
    expect(connector.querySelector('[data-testid="connector:line:start"]')).not.toBeNull();
    expect(connector.querySelector('[data-testid="connector:line:end"]')).not.toBeNull();
  });
});
