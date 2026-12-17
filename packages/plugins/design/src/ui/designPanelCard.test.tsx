// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createPricingHeroResult } from '../testkit/designResults.js';
import { DesignPanelCard, DESIGN_PANEL_CARD_PREVIEW_HEIGHT, type DesignPanelVariant } from './designPanelCard.js';

beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
const containers: HTMLElement[] = [];
afterEach(() => {
    for (const container of containers.splice(0)) container.remove();
});

const VARIANTS: DesignPanelVariant[] = [
    { id: 'v1', index: 1, title: 'Centered', frameId: 'f1', status: 'ready' },
    { id: 'v2', index: 2, title: 'Split', frameId: 'f2', status: 'ready' },
    { id: 'v3', index: 3, title: 'Bold band', frameId: 'f3', status: 'failed', error: 'The model stopped.' },
];

async function mount(density: 'A' | 'B', inDetails: boolean, variants = VARIANTS) {
    const container = document.createElement('div');
    document.body.append(container);
    containers.push(container);
    const calls = { open: vi.fn(), implement: vi.fn(), mix: vi.fn(), regenerate: vi.fn(), restore: vi.fn(), focus: vi.fn(), retry: vi.fn() };
    const root = createRoot(container);
    await act(async () => {
        root.render(
            <DesignPanelCard work={createPricingHeroResult()} title="Designed 3 variants" variants={variants} density={density} inDetails={inDetails}
                focusVariantId="v2" onFocusVariant={calls.focus} onOpenInDetails={calls.open} onImplement={calls.implement} onSelectToMix={calls.mix}
                onRegenerate={calls.regenerate} onRestoreTurn={calls.restore} onRetry={calls.retry} />,
        );
    });
    const button = (name: string) => [...container.querySelectorAll('button')].find((candidate) => (candidate.getAttribute('aria-label') ?? candidate.textContent)?.includes(name))!;
    return { container, calls, button, unmount: () => act(async () => root.unmount()) };
}

describe('Design panel card', () => {
    it('B: tabs for every variant, the focused variant live in a fixed 420 px preview, one filled Implement', async () => {
        const card = await mount('B', false);
        const tabs = [...card.container.querySelectorAll('[role=tab]')].map((tab) => tab.textContent);
        // ORCH 2026-12-16 D3: Work names identify tabs; numbers remain references.
        expect(tabs).toEqual(VARIANTS.map((variant) => `${variant.title} #${variant.index}`));
        expect(card.container.querySelector<HTMLElement>('.dpc-live')?.style.height).toBe(`${DESIGN_PANEL_CARD_PREVIEW_HEIGHT}px`);
        expect(card.container.querySelector('.dpc-host')?.shadowRoot?.textContent).toContain('Pricing that grows with your team');
        expect(card.container.querySelectorAll('.dce-btn.primary')).toHaveLength(1);
        await act(async () => card.button('Implement #2').click());
        await act(async () => card.button('Open in Details').click());
        await act(async () => card.button('Select to Mix').click());
        await act(async () => card.button('Restore turn').click());
        await act(async () => card.button(VARIANTS[2]!.title).click());
        expect(card.calls.implement).toHaveBeenCalledWith('v2');
        expect(card.calls.open).toHaveBeenCalledWith('v2');
        expect(card.calls.mix).toHaveBeenCalledTimes(1);
        expect(card.calls.restore).toHaveBeenCalledTimes(1);
        expect(card.calls.focus).toHaveBeenCalledWith('v3');
        await card.unmount();
    });

    it('renders the focused artifact when separate Works use the same frame id', async () => {
        const work = createPricingHeroResult();
        const separateWork = { ...work, frames: { ...work.frames, f1: { ...work.frames.f2!, frameId: 'f1' } } };
        const card = await mount('B', false, [
            { ...VARIANTS[0]!, work },
            { ...VARIANTS[1]!, frameId: 'f1', work: separateWork },
        ]);
        expect(card.container.querySelector('.dpc-host')?.shadowRoot?.textContent).toContain('Pricing that grows with your team');
        await card.unmount();
    });

    it('A in Details: the boxed strip keeps the header, rings the open variant and reads In Details; a failed variant says why', async () => {
        const card = await mount('A', true);
        expect(card.container.querySelector('.dpc-fold')?.textContent).toContain('Designed 3 variants');
        const thumbs = [...card.container.querySelectorAll('.dpc-thumb')];
        expect(thumbs.map((thumb) => thumb.querySelector('.lab')?.textContent)).toEqual(['1Centered', '2Split', '3Bold band']);
        expect(thumbs.map((thumb) => thumb.classList.contains('on'))).toEqual([false, true, false]);
        expect(thumbs[2]?.querySelector('[role=alert]')?.textContent).toContain('The model stopped.');
        const inDetails = card.button('In Details');
        expect(inDetails.getAttribute('aria-pressed')).toBe('true');
        expect(card.container.querySelectorAll('.dce-btn.primary')).toHaveLength(0);
        await act(async () => thumbs[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        expect(card.calls.open).toHaveBeenCalledWith('v1');
        await card.unmount();
    });
});
