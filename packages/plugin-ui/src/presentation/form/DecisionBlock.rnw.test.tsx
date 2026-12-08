import { act } from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import { HAPPIER_DECISION_BLOCK_METRICS, HappierDecisionBlock } from './DecisionBlock.js';

const theme = createSurfaceContext().theme;

describe('decision block', () => {
  it('heads one decision with its title, price and lead, then holds its facts and the consent switch in one card', () => {
    const onConsent = vi.fn();
    const view = mountThroughReactNativeWeb(
      <HappierDecisionBlock
        theme={theme}
        title="How Happier Cloud protects this token"
        price="$15"
        priceUnit="/mo"
        lead="Encrypted at rest and scoped only to this Telegram connection."
        consent={{
          label: 'Allow Happier Cloud to use this bot token',
          value: false,
          onChange: onConsent,
          testID: 'consent',
        }}
        testID="block"
      >
        <span data-testid="facts">used for · Listening</span>
      </HappierDecisionBlock>,
    );
    onTestFinished(() => view.unmount());
    const block = view.container.querySelector<HTMLElement>(
      '[data-testid="block"]',
    )!;
    expect(block.getAttribute('aria-label')).toBe(
      'How Happier Cloud protects this token',
    );
    const card = view.container.querySelector<HTMLElement>(
      '[data-testid="block:card"]',
    )!;
    expect(card.querySelector('[data-testid="facts"]')).not.toBeNull();
    const consent = card.querySelector<HTMLElement>('[data-testid="consent"]')!;
    expect(consent).not.toBeNull();
    expect(consent.getAttribute('aria-label')).toBe(
      'Allow Happier Cloud to use this bot token',
    );
    expect(block.textContent).toContain('$15/mo');
    expect(block.textContent).toContain(
      'Encrypted at rest and scoped only to this Telegram connection.',
    );
    act(() => {
      consent.click();
    });
    expect(onConsent).toHaveBeenCalledWith(true);
  });

  it('draws no card when there is nothing to hold, and a hairline above it in the divided form', () => {
    const view = mountThroughReactNativeWeb(
      <HappierDecisionBlock
        theme={theme}
        title="Billing"
        lead="Billed monthly"
        divided
        testID="billing"
      />,
    );
    onTestFinished(() => view.unmount());
    expect(
      view.container.querySelector('[data-testid="billing:card"]'),
    ).toBeNull();
    const block = view.container.querySelector<HTMLElement>(
      '[data-testid="billing"]',
    )!;
    expect(
      Number.parseFloat(getComputedStyle(block).borderTopWidth),
    ).toBeGreaterThan(0);
  });

  it('frames review facts in the card, plan facts in the quiet box, grouped lists in none, with the lead role of its kind', () => {
    const textOf = (root: HTMLElement, text: string) => Array.from(root.querySelectorAll<HTMLElement>('div, span')).find((node) => node.textContent === text && node.children.length === 0)!;
    const review = mountThroughReactNativeWeb(
      <HappierDecisionBlock theme={theme} divided title="Deploy with these?" lead="Three things Setup didn’t show yet." testID="review">
        <span>facts</span>
      </HappierDecisionBlock>,
    );
    onTestFinished(() => review.unmount());
    // A review's lead is the meta role; the card is the review frame.
    expect(textOf(review.container, 'Three things Setup didn’t show yet.').style.fontSize).toBe('12px');
    const card = review.container.querySelector<HTMLElement>('[data-testid="review:card"]')!;
    expect(getComputedStyle(card).paddingTop).toBe('10px');
    expect(getComputedStyle(card).borderTopLeftRadius).toBe('10px');

    const billing = mountThroughReactNativeWeb(
      <HappierDecisionBlock theme={theme} divided frame="quiet" title="Happier Cloud needs Pro · Always-On" price="$19" priceUnit="/mo"
        lead="Looking after servers around the clock needs Always-On." footnote="If Pro ends, Happier Cloud stops looking after it." testID="billing">
        <span>leaders</span>
      </HappierDecisionBlock>,
    );
    onTestFinished(() => billing.unmount());
    // A priced block's line under the title is the price line's body role; its unit is meta.
    expect(textOf(billing.container, 'Looking after servers around the clock needs Always-On.').style.fontSize).toBe('13px');
    expect(textOf(billing.container, '/mo').style.fontSize).toBe('12px');
    const quiet = billing.container.querySelector<HTMLElement>('[data-testid="billing:card"]')!;
    expect(getComputedStyle(quiet).paddingTop).toBe('8px');
    expect(getComputedStyle(quiet).paddingLeft).toBe('14px');
    const footnote = textOf(billing.container, 'If Pro ends, Happier Cloud stops looking after it.');
    expect(footnote.style.fontSize).toBe('12px');
    expect(getComputedStyle(footnote).marginTop).toBe('8px');

    const grouped = mountThroughReactNativeWeb(
      <HappierDecisionBlock theme={theme} divided frame="none" title="Deploy with these?" lead="What starts on vps-ams." testID="grouped">
        <span data-testid="lists">two grouped lists</span>
      </HappierDecisionBlock>,
    );
    onTestFinished(() => grouped.unmount());
    expect(grouped.container.querySelector('[data-testid="grouped:card"]')).toBeNull();
    expect(grouped.container.querySelector('[data-testid="lists"]')).not.toBeNull();
  });
  it('lists a review\'s items in its card: the mark inked by tone, the title over its quiet detail (f-d12)', () => {
    const inks: Record<string, Readonly<{ color: string; size: number }>> = {};
    const glyph = (id: string) => (ink: Readonly<{ color: string; size: number }>) => {
      inks[id] = ink;
      return <span data-testid={`glyph-${id}`} />;
    };
    const view = mountThroughReactNativeWeb(
      <HappierDecisionBlock theme={theme} title="Deploy with these?" lead="Three things Setup didn’t show yet." testID="review"
        items={[
          { id: 'access', title: 'Vercel can’t see fathom/storefront yet', detail: 'Give Vercel’s GitHub app access.', glyph: glyph('access'), tone: 'warning' },
          { id: 'branch', title: 'Deploys main', detail: 'Vercel hasn’t confirmed main as its production branch.', glyph: glyph('branch') },
        ]} />,
    );
    onTestFinished(() => view.unmount());
    const card = view.container.querySelector<HTMLElement>('[data-testid="review:card"]')!;
    expect(card.textContent).toContain('Deploys main');
    expect(card.textContent).toContain('Vercel hasn’t confirmed main as its production branch.');
    expect(card.querySelector('[data-testid="glyph-access"]')).not.toBeNull();
    expect(inks.access).toEqual({ color: theme.statusText?.warning ?? theme.colors.warning, size: HAPPIER_DECISION_BLOCK_METRICS.itemGlyphPx });
    expect(inks.branch).toEqual({ color: theme.colors.secondaryText, size: HAPPIER_DECISION_BLOCK_METRICS.itemGlyphPx });
    const words = (text: string) => Array.from(card.querySelectorAll<HTMLElement>('div, span')).find((node) => node.textContent === text && node.children.length === 0)!;
    expect(words('Deploys main').style.fontSize).toBe('13px');
    expect(words('Vercel hasn’t confirmed main as its production branch.').style.fontSize).toBe('12px');
  });
});
