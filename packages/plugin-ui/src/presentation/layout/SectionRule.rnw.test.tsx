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

  it('names the release as the lab does: the verb, then its joiner and the account in the quiet ink, and sits flush when first', () => {
    const view = mountThroughReactNativeWeb(
      <HappierSectionRule
        theme={theme}
        variant="connector"
        flushTop
        mark={<span data-testid="target-mark" />}
        prefix={['Release', 'on']}
        label="Vercel"
        account="fathom"
        testID="connector"
      />,
    );
    onTestFinished(() => view.unmount());
    const connector = view.container.querySelector<HTMLElement>('[data-testid="connector"]')!;
    expect(getComputedStyle(connector).marginTop).toBe('0px');
    expect(Number.parseFloat(getComputedStyle(connector).marginBottom)).toBe(HAPPIER_SECTION_RULE_METRICS.connectorGapPx);
    const words = (text: string) => Array.from(connector.querySelectorAll<HTMLElement>('div, span')).find((node) => node.textContent === text && node.children.length === 0)!;
    expect(words('Release').style.fontSize).toBe('12px');
    expect(getComputedStyle(words('on')).color).not.toBe(getComputedStyle(words('Release')).color);
    expect(connector.textContent).toContain('fathom');
    expect(connector.getAttribute('aria-label')).toBe('Release on Vercel · fathom');
  });
  it('inks a glyph mark itself, in the release words\' secondary ink at the connector\'s mark size', () => {
    const drawn: Array<Readonly<{ color: string; size: number }>> = [];
    const view = mountThroughReactNativeWeb(
      <HappierSectionRule
        theme={theme}
        variant="connector"
        mark={(ink) => {
          drawn.push(ink);
          return <span data-testid="target-mark" />;
        }}
        prefix={['Release', 'on']}
        label="vps-ams"
        testID="connector"
      />,
    );
    onTestFinished(() => view.unmount());
    expect(view.container.querySelector('[data-testid="target-mark"]')).not.toBeNull();
    expect(drawn.at(-1)).toEqual({ color: theme.colors.secondaryText, size: HAPPIER_SECTION_RULE_METRICS.connectorMarkPx });
  });
});
