import { act } from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import { HappierDecisionBlock } from './DecisionBlock.js';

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
});
