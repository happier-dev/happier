// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { installHostedWebPluginUiHostApiClientBootstrap, type HostedWebPluginUiClientRealm } from '../../../../plugin-sdk/src/ui/hostedWebClientBootstrapCore.js';

import { createFillTemplate } from '../testkit/fillTemplate.js';
import { DESIGN_LAYER_ATTRIBUTE } from '../render/renderDesignFrame.js';
import { createPricingHeroResult } from '../testkit/designResults.js';
import { DesignFramePreview, DesignPanelCard, type DesignPanelVariant } from './designPanelCard.js';
import { designMixPart, type DesignMixPart } from './editor/designNavigation.js';

beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
const containers: HTMLElement[] = [];
afterEach(() => {
    for (const container of containers.splice(0)) container.remove();
});

const WORK = createPricingHeroResult();
const VARIANTS: DesignPanelVariant[] = [
    { id: 'v1', index: 1, title: 'Centered', frameId: 'f1', status: 'ready' },
    { id: 'v2', index: 2, title: 'Split', frameId: 'f2', status: 'ready' },
    { id: 'v3', index: 3, title: 'Bold band', frameId: 'f3', status: 'failed', error: 'The model stopped.' },
];

type CardProps = Parameters<typeof DesignPanelCard>[0];

async function mount(props: Partial<CardProps> = {}) {
    const container = document.createElement('div');
    document.body.append(container);
    containers.push(container);
    const calls = {
        open: vi.fn(), implement: vi.fn(), refine: vi.fn(), select: vi.fn(), restore: vi.fn(), focus: vi.fn(), retry: vi.fn(),
        openAgain: vi.fn(), drawn: vi.fn(),
    };
    const root = createRoot(container);
    const render = (next: Partial<CardProps>) => act(async () => {
        root.render(
            <DesignPanelCard work={WORK} title="Designed 3 variants" variants={VARIANTS} density="B"
                focusVariantId="v2" onFocusVariant={calls.focus} onOpenInDetails={calls.open} onImplement={calls.implement} onRefine={calls.refine}
                onSelectToMix={calls.select} onRestoreTurn={calls.restore} onRetry={calls.retry} onOpenAgain={calls.openAgain}
                onShowDrawn={calls.drawn} {...next} />,
        );
    });
    await render(props);
    const button = (name: string) => [...document.querySelectorAll('button')].find((candidate) =>
        (candidate.getAttribute('aria-label') ?? candidate.textContent ?? '').includes(name))!;
    const press = (name: string) => act(async () => button(name).click());
    const key = (element: Element, value: string) => act(async () => {
        element.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
    });
    return { container, calls, render, button, press, key, unmount: () => act(async () => root.unmount()) };
}

const tabs = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[role=tab]')];
const drawnText = (container: HTMLElement) => container.querySelector('.dpc-host')?.shadowRoot?.textContent;

describe('Design panel card', () => {
    it('builds every design of a visitor test together, once none is still being drawn', async () => {
        const buildThese = vi.fn();
        const card = await mount({ visitorTest: true, variants: [VARIANTS[0]!, VARIANTS[1]!, { id: 'v3', index: 3, title: 'Bold band', status: 'building' }] });
        expect(card.button('Build these').disabled).toBe(true);
        await card.render({ visitorTest: true, variants: VARIANTS, onBuildThese: buildThese });
        await card.press('Build these');
        expect(buildThese).toHaveBeenCalledTimes(1);
        expect(card.calls.implement).not.toHaveBeenCalled();
    });

    it('says how the designs get to visitors in the Agent’s words, and lets the person choose the other way until they are handed over', async () => {
        const onReach = vi.fn();
        const reachReason = 'This form talks to your server, so it goes out with your next release.';
        const card = await mount({ visitorTest: true, variants: VARIANTS, reach: 'release', reachReason, onReach });
        expect(card.container.textContent).toContain(reachReason);
        await card.press('Change');
        const ways = [...document.querySelectorAll<HTMLElement>('[role=menuitemradio]')];
        expect(ways.map(way => way.getAttribute('aria-checked'))).toEqual(['false', 'true']);
        await act(async () => ways[0]!.click());
        expect(onReach).toHaveBeenCalledWith('page');
        await card.render({ visitorTest: true, variants: VARIANTS, reach: 'page' });
        expect(card.container.textContent).not.toContain(reachReason);
        expect(card.button('Change')).toBeUndefined();
    });

    it('fits a portrait variant and Mix inside the resized card while keeping the bottom layer selectable', async () => {
        const receivers = new Map<Element, (width: number, height: number) => void>();
        vi.stubGlobal('ResizeObserver', class {
            private observed?: Element;
            constructor(private readonly callback: ResizeObserverCallback) {}
            observe(target: Element) {
                this.observed = target;
                receivers.set(target, (width, height) => this.callback(
                    [{ target, contentRect: { width, height } } as ResizeObserverEntry], this as unknown as ResizeObserver,
                ));
            }
            disconnect() { if (this.observed) receivers.delete(this.observed); }
        });
        const work = createFillTemplate();
        const variants: DesignPanelVariant[] = [{ id: 'story', index: 1, title: 'Story', frameId: 'story', status: 'ready' }];
        const onToggle = vi.fn();
        const selecting = { onToggle, onCancel: vi.fn(), onMix: vi.fn(), onExplore: vi.fn() };
        const card = await mount({ work, variants, focusVariantId: 'story', selecting });
        const preview = () => card.container.querySelector('.dpc-live .dpc-preview')!;
        const resize = (width: number, height: number) => act(async () => receivers.get(preview())!(width, height));
        const paintedHeight = () => {
            const stage = preview().querySelector<HTMLElement>('.dpc-stage')!;
            const scale = Number(/scale\(([^)]+)\)/u.exec(stage.style.transform)?.[1]);
            return Number.parseFloat(stage.style.height) * scale;
        };
        try {
            await resize(200, 420);
            expect(paintedHeight()).toBeCloseTo(1920 * 200 / 1080);
            await resize(330, 420);
            expect(paintedHeight()).toBeCloseTo(420);
            const layerId = Object.entries(work.frames.story!.layerTree.nodes).find(([, node]) =>
                node.kind === 'element' && node.attributes['data-name'] === 'Hero image')![0];
            const hero = preview().querySelector('.dpc-host')!.shadowRoot!.querySelector(`[${DESIGN_LAYER_ATTRIBUTE}="${layerId}"]`)!;
            await act(async () => hero.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true })));
            expect(onToggle).toHaveBeenCalledWith(expect.objectContaining({ frameId: 'story', layerId }));
            await card.render({ work, variants, focusVariantId: 'story', mix: {
                work, frameId: 'story', destination: 'Story', parts: [], onBack: vi.fn(), onImplement: vi.fn(),
            } });
            await resize(330, 420);
            expect(paintedHeight()).toBeCloseTo(420);
            await card.render({ work, variants, focusVariantId: 'story', inDetails: true });
            await resize(330, 420);
            expect(paintedHeight()).toBeCloseTo(1920 * 330 / 1080);
        } finally {
            await card.unmount();
            vi.unstubAllGlobals();
        }
    });

    it('draws the explicit Export viewport while a card draws the same frame at its own size', async () => {
        const card = await mount({ focusVariantId: 'v1' });
        const exportPreview = document.createElement('div');
        document.body.append(exportPreview);
        containers.push(exportPreview);
        const root = createRoot(exportPreview);
        try {
            await act(async () => root.render(<DesignFramePreview work={WORK} frameId="f1" modeId="light"
                height={420} viewportId="mobile" />));
            const drawing = (container: HTMLElement) => container.querySelector<HTMLElement>('.dpc-host');
            expect(drawing(exportPreview)?.shadowRoot?.textContent).toContain('Your agents keep working.');
            expect(drawing(card.container)?.style.width).toBe('1280px');
            expect(drawing(exportPreview)?.style.width).toBe('390px');
        } finally {
            await act(async () => root.unmount());
            await card.unmount();
        }
    });

    it('acts on the design in view and recovers each kind of failure its own way', async () => {
        const card = await mount();
        expect(drawnText(card.container)).toContain('Pricing that grows with your team');
        await card.press('Build this');
        await card.press('Refine');
        await card.press('Open in Details');
        await card.press('Select parts');
        await card.press('More');
        await card.press('Restore turn');
        expect(card.calls.implement).toHaveBeenCalledWith('v2');
        expect(card.calls.refine).toHaveBeenCalledWith('v2');
        expect(card.calls.open).toHaveBeenCalledWith('v2');
        expect(card.calls.select).toHaveBeenCalledTimes(1);
        expect(card.calls.restore).toHaveBeenCalledTimes(1);

        await card.render({ focusVariantId: 'v3' });
        expect(card.container.querySelector('[role=alert]')?.textContent).toContain('The model stopped.');
        expect(card.button('Build this').disabled).toBe(true);
        await card.press('Try Bold band again');
        expect(card.calls.retry).toHaveBeenCalledWith('v3');
        // A saved design that couldn't be read is opened again, never drawn again.
        await card.render({ focusVariantId: 'v3', variants: [VARIANTS[0]!, VARIANTS[1]!, { ...VARIANTS[2]!, status: 'unopenable' }] });
        await card.press('Open Bold band again');
        expect(card.calls.openAgain).toHaveBeenCalledWith('v3');
        expect(card.calls.retry).toHaveBeenCalledTimes(1);
        await card.unmount();
    });

    it('moves between designs from the keyboard, with one tab in the page order', async () => {
        const card = await mount();
        // Work names identify the tabs; the numbers stay visible as references.
        expect(tabs(card.container).map((tab) => tab.textContent)).toEqual(VARIANTS.map((variant) => `${variant.title} #${variant.index}`));
        expect(tabs(card.container).map((tab) => tab.tabIndex)).toEqual([-1, 0, -1]);
        await card.key(tabs(card.container)[1]!, 'ArrowRight');
        expect(card.calls.focus).toHaveBeenLastCalledWith('v3');
        expect(document.activeElement).toBe(tabs(card.container)[2]);
        await card.key(tabs(card.container)[2]!, 'Home');
        expect(card.calls.focus).toHaveBeenLastCalledWith('v1');
        await card.unmount();
    });

    it('changes preview mode from the arrow keys without switching designs', async () => {
        const card = await mount();
        try {
            const [light, dark] = card.container.querySelectorAll<HTMLButtonElement>('[aria-label="Preview mode"] [role=radio]');
            expect(light?.getAttribute('aria-checked')).toBe('true');
            light!.focus();
            await card.key(light!, 'ArrowRight');
            expect(dark?.getAttribute('aria-checked')).toBe('true');
            expect(document.activeElement).toBe(dark);
            expect([light!.tabIndex, dark!.tabIndex]).toEqual([-1, 0]);
            expect(card.calls.focus).not.toHaveBeenCalled();
        } finally {
            await card.unmount();
        }
    });

    it('keeps the open design’s tab whole in a narrow strip when its count of selected parts appears', async () => {
        const selecting = { onToggle: vi.fn(), onCancel: vi.fn(), onMix: vi.fn(), onExplore: vi.fn() };
        const card = await mount({ selecting });
        const strip = card.container.querySelector<HTMLElement>('.dpc-tabs')!;
        const layout = (element: Element, values: Record<string, number>) => {
            for (const [name, value] of Object.entries(values)) Object.defineProperty(element, name, { configurable: true, value });
        };
        layout(strip, { clientWidth: 200, scrollWidth: 320 });
        layout(tabs(card.container)[1]!, { offsetLeft: 90, offsetWidth: 134 });
        await card.render({ selecting, mixParts: [designMixPart(WORK, 'f2', WORK.frames.f2!.layerTree.roots[0]!, 2)] });
        expect(strip.scrollLeft).toBe(24);
        await card.unmount();
    });

    it('picks parts in the preview from the keyboard and keeps them between designs', async () => {
        const onToggle = vi.fn();
        const selecting = { onToggle, onCancel: vi.fn(), onMix: vi.fn(), onExplore: vi.fn() };
        const card = await mount();
        card.button('Select parts').focus();
        await card.render({ selecting });
        const picker = card.container.querySelector<HTMLElement>('[role=application]')!;
        expect(document.activeElement).toBe(picker);
        expect(card.button('Explore again').disabled).toBe(true);
        await card.key(picker, 'ArrowDown');
        await card.key(picker, 'ArrowDown');
        await card.key(picker, ' ');
        const picked = onToggle.mock.calls[0]![0] as DesignMixPart;
        expect(picked).toMatchObject({ variantIndex: 2, frameId: 'f2' });
        expect(WORK.frames.f2!.layerTree.nodes[picked.layerId]).toBeDefined();

        await card.render({ selecting, mixParts: [picked] });
        expect(card.button('Explore again').disabled).toBe(false);
        // One design has nothing to mix with.
        expect(card.button('Mix').disabled).toBe(true);
        const other = designMixPart(WORK, 'f1', WORK.frames.f1!.layerTree.roots[0]!, 1);
        await card.render({ selecting, mixParts: [picked, other], focusVariantId: 'v1' });
        await card.press('Mix');
        expect(selecting.onMix).toHaveBeenCalledTimes(1);

        await card.render({});
        expect(document.activeElement).toBe(card.button('Select parts'));
        await card.unmount();
    });

    it('restores the design hypothesis reference when keyboard selection ends', async () => {
        const variants = VARIANTS.map(row => ({ ...row, hypothesis: 'Lead with the plans' }));
        const card = await mount({ variants });
        try {
            const tab = tabs(card.container)[1]!;
            const description = () => tab.getAttribute('aria-describedby');
            expect(document.getElementById(description()!)?.textContent).toBe(variants[1]!.hypothesis);
            const selecting = { onToggle: vi.fn(), onCancel: vi.fn(), onMix: vi.fn(), onExplore: vi.fn() };
            card.button('Select parts').focus();
            await card.render({ variants, selecting });
            expect(description()).toBeNull();
            await card.render({ variants });
            expect(document.getElementById(description()!)?.textContent).toBe(variants[1]!.hypothesis);
        } finally {
            await card.unmount();
        }
    });

    it('opens a part’s menu on the design and returns the keyboard to it', async () => {
        const root = WORK.frames.f2!.layerTree.roots[0]!;
        const keep = (locked: boolean) => ({ ...WORK, frames: { ...WORK.frames, f2: { ...WORK.frames.f2!, layerTree: { ...WORK.frames.f2!.layerTree, nodes: {
            ...WORK.frames.f2!.layerTree.nodes,
            [root]: { ...WORK.frames.f2!.layerTree.nodes[root]!, attributes: locked ? { 'data-design-lock': 'full' } : {} },
        } } } } }) as typeof WORK;
        const onLockPart = vi.fn();
        const onFeedbackPart = vi.fn();
        const card = await mount({ work: keep(true), onLockPart, onFeedbackPart });
        const design = card.container.querySelector<HTMLElement>('[role=application]')!;
        const openMenu = async () => {
            design.focus();
            await card.key(design, 'ArrowDown');
            await card.key(design, 'Enter');
        };
        await openMenu();
        expect(document.activeElement).toBe(card.button('Ask the agent about this'));
        // The lock shown is the one in the design on screen.
        expect(card.button('Keep unchanged').getAttribute('aria-checked')).toBe('true');
        await card.key(document.activeElement!, 'Escape');
        expect(card.container.querySelector('[role=menu]')).toBeNull();
        expect(document.activeElement).toBe(design);

        await card.render({ work: keep(false), onLockPart, onFeedbackPart });
        await openMenu();
        expect(card.button('Keep unchanged').getAttribute('aria-checked')).toBe('false');
        await card.press('Keep unchanged');
        expect(onLockPart).toHaveBeenCalledWith('v2', expect.objectContaining({ layerId: root, frameId: 'f2', variantIndex: 2 }), true);
        await openMenu();
        await card.press('Comment');
        expect(onFeedbackPart).toHaveBeenCalledWith('v2', expect.objectContaining({ layerId: root }), 'discussion');
        await openMenu();
        await card.press('Select this part');
        expect(card.calls.select).toHaveBeenLastCalledWith(expect.objectContaining({ layerId: root }));
        await card.unmount();
    });

    it('opens the sheet at 390px only with a coarse primary pointer', async () => {
        const identity = { instanceId: 'panel-part', mountNonce: 'phone' };
        vi.stubGlobal('parent', { postMessage() {} });
        vi.stubGlobal('__HAPPIER_UI_FRAME_BOOTSTRAP_V1__', { identity, frameOrigin: window.location.origin, hostOrigin: 'https://host.test' });
        expect(installHostedWebPluginUiHostApiClientBootstrap(window as unknown as HostedWebPluginUiClientRealm)).toBe(true);
        let pointer: 'fine' | 'coarse' = 'fine';
        vi.stubGlobal('matchMedia', (media: string) => ({
            media,
            matches: media === `(pointer: ${pointer})` || media === (pointer === 'coarse' ? '(hover: none)' : '(hover: hover)'),
            addEventListener() {},
            removeEventListener() {},
        }));
        const width = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(390);
        const height = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(844);
        window.dispatchEvent(new Event('resize'));
        // jsdom has no dialog top layer. The production presenter still owns the modal.
        const dialog = HTMLDialogElement.prototype;
        const saved = ['showModal', 'close'].map(key => [key, Object.getOwnPropertyDescriptor(dialog, key)] as const);
        Object.defineProperties(dialog, {
            showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
            close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
        });
        let cleanup = async () => {};
        onTestFinished(async () => {
            try { await cleanup(); }
            finally {
                width.mockRestore();
                height.mockRestore();
                window.dispatchEvent(new Event('resize'));
                vi.unstubAllGlobals();
                for (const [key, descriptor] of saved) {
                    if (descriptor) Object.defineProperty(dialog, key, descriptor);
                    else Reflect.deleteProperty(dialog, key);
                }
            }
        });
        const ui = await createPluginUiTestkit({
            identity, authorPlugin: { id: 'happier.design', version: '0.0.0' }, surface: () => null,
            surfaceContext: createSurfaceContextFixture({ reducedMotion: true }),
            adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        });
        cleanup = () => ui.dispose();
        const onLockPart = vi.fn();
        const onFeedbackPart = vi.fn();
        const props = { onLockPart, onFeedbackPart, partPresentation: ui.context };
        const card = await mount(props);
        cleanup = async () => {
            try { await card.unmount(); }
            finally { await ui.dispose(); }
        };
        const layerId = WORK.frames.f2!.layerTree.roots[0]!;
        const layer = card.container.querySelector('.dpc-host')!.shadowRoot!.querySelector(`[${DESIGN_LAYER_ATTRIBUTE}="${layerId}"]`)!;
        const pressPart = () => act(async () => layer.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true })));
        await pressPart();
        expect(card.container.querySelector('[role=menu]')).not.toBeNull();
        expect(card.container.querySelector('dialog[open]')).toBeNull();
        await card.press('Keep unchanged');
        expect(onLockPart).toHaveBeenCalledWith('v2', expect.objectContaining({ frameId: 'f2', layerId }), true);
        onLockPart.mockClear();
        pointer = 'coarse';
        const open = async () => {
            await pressPart();
            const sheet = card.container.querySelector<HTMLDialogElement>('dialog[open]');
            expect(sheet).not.toBeNull();
            expect(sheet!.style.alignItems).toBe('flex-end');
            expect(card.container.querySelector('[role=menu]')).toBeNull();
            return sheet!;
        };
        const sheet = await open();
        expect(sheet.textContent).toContain('Ask the agent about this');
        expect(sheet.textContent).toContain('Select this part');
        expect(sheet.querySelector('[role=switch][aria-checked=false]')).not.toBeNull();
        await act(async () => [...sheet.querySelectorAll<HTMLElement>('[role=button],button')].find(button => button.textContent === 'Done')!.click());
        expect(card.container.querySelector('dialog[open]')).toBeNull();
        expect(onLockPart).not.toHaveBeenCalled();
        await open();
        await card.press('Keep unchanged');
        expect(onLockPart).toHaveBeenCalledWith('v2', expect.objectContaining({ frameId: 'f2', layerId }), true);
        await open();
        await card.press('Comment');
        expect(onFeedbackPart).toHaveBeenCalledWith('v2', expect.objectContaining({ layerId }), 'discussion');
    });

    it('leaves the Mix preview when the person opens one of the designs', async () => {
        const mix = { work: WORK, frameId: 'f2', destination: 'Split', parts: [], onBack: vi.fn(), onApply: vi.fn(), onImplement: vi.fn() };
        const card = await mount({ mix });
        expect(tabs(card.container).filter((tab) => tab.getAttribute('aria-selected') === 'true').map((tab) => tab.textContent)).toEqual(['MixPreview']);
        await card.press('Build this');
        expect(mix.onImplement).toHaveBeenCalledTimes(1);
        // The Mix isn't one of the designs, so its Implement never sends the design underneath.
        expect(card.calls.implement).not.toHaveBeenCalled();
        await act(async () => tabs(card.container)[0]!.click());
        expect(mix.onBack).toHaveBeenCalledTimes(1);
        expect(card.calls.focus).toHaveBeenCalledWith('v1');
        await card.unmount();
    });

    it('says what became of the Mix once it is applied or waiting for acceptance', async () => {
        const mix = { work: WORK, frameId: 'f2', destination: 'Split', parts: [], onBack: vi.fn(), onApply: vi.fn(), onImplement: vi.fn() };
        const card = await mount({ mix });
        expect(card.container.querySelector('.dpc-live [role=status]')).toBeNull();
        for (const outcome of ['applied', 'proposed'] as const) {
            await card.render({ mix: { ...mix, outcome, onApply: undefined } });
            expect(card.container.querySelector('.dpc-live [role=status]')).not.toBeNull();
            // Only a Mix still waiting is a preview; once saved, its tab says so.
            expect(tabs(card.container).at(-1)?.textContent).toBe(outcome === 'applied' ? 'MixApplied' : 'MixPreview');
            expect(card.button('Apply to Split')).toBeUndefined();
        }
        await card.unmount();
    });

    it('shows the design as it was drawn and back again', async () => {
        const variants = (showing: 'refined' | 'drawn') => [VARIANTS[0]!, { ...VARIANTS[1]!, refinement: { revision: 4, showing } }, VARIANTS[2]!];
        const card = await mount({ variants: variants('refined') });
        await card.press('As drawn');
        expect(card.calls.drawn).toHaveBeenLastCalledWith('v2', true);
        await card.render({ variants: variants('drawn') });
        await card.press('Your refinement');
        expect(card.calls.drawn).toHaveBeenLastCalledWith('v2', false);
        await card.unmount();
    });

    it('renders the focused artifact when separate Works use the same frame id', async () => {
        const separateWork = { ...WORK, frames: { ...WORK.frames, f1: { ...WORK.frames.f2!, frameId: 'f1' } } };
        const card = await mount({ variants: [
            { ...VARIANTS[0]!, work: WORK },
            { ...VARIANTS[1]!, frameId: 'f1', work: separateWork },
        ] });
        expect(drawnText(card.container)).toContain('Pricing that grows with your team');
        await card.unmount();
    });

    it('opens a design from the thumbnail strip and explains a failed design', async () => {
        const card = await mount({ density: 'A' });
        const thumbs = [...card.container.querySelectorAll<HTMLElement>('.dpc-thumb')];
        expect(thumbs[2]?.querySelector('[role=alert]')?.textContent).toContain('The model stopped.');
        await act(async () => thumbs[0]!.click());
        expect(card.calls.open).toHaveBeenCalledWith('v1');
        await card.unmount();
    });

    it('shows the review of the design in view, and a pinned note shows its part on the design', async () => {
        const layerId = WORK.frames.f2!.layerTree.roots[0]!;
        const name = designMixPart(WORK, 'f2', layerId, 2).name;
        const reviewed = [
            { ...VARIANTS[0]!, review: { basis: 'structure' as const, machine: 'dev-box-2', notes: [{ id: 'n0', text: 'Two buttons of the same kind.' }] } },
            { ...VARIANTS[1]!, review: { basis: 'rendered' as const, notes: [
                { id: 'n1', text: 'The row looks chosen but never says why.', anchor: { frameId: 'f2', nodeId: layerId } },
                { id: 'n2', text: 'The headline runs to three lines.' },
                // A part this design doesn't draw stays a plain note.
                { id: 'n3', text: 'The trial button competes.', anchor: { frameId: 'f2', nodeId: 'gone' } },
            ] } },
            VARIANTS[2]!,
        ];
        const card = await mount({ variants: reviewed });
        const review = () => card.container.querySelector<HTMLElement>('[role=group][aria-label="Design review"]');
        expect(review()?.textContent).toContain('The row looks chosen but never says why.');
        expect(review()?.textContent).toContain('The trial button competes.');
        expect(review()?.querySelectorAll('button[aria-pressed]')).toHaveLength(1);
        const ring = () => card.container.querySelector('.dpc-live .dpc-pick')?.textContent ?? null;
        expect(ring()).toBeNull();

        await card.press(`Show ${name}`);
        expect(card.button(`Show ${name}`).getAttribute('aria-pressed')).toBe('true');
        expect(ring()).toContain(name);
        await card.key(card.button(`Show ${name}`), 'Escape');
        expect(ring()).toBeNull();
        await card.press(`Show ${name}`);
        await card.press(`Show ${name}`);
        expect(ring()).toBeNull();

        // Each tab shows its own design's review; without a renderer it says it read the markup.
        await card.render({ variants: reviewed, focusVariantId: 'v1' });
        expect(review()?.textContent).toContain('Two buttons of the same kind.');
        expect(review()?.textContent).toContain('dev-box-2');
        expect(review()?.textContent).not.toContain('The row looks chosen');
        await card.unmount();
    });

    it('keeps improving the design in view from the review head and from the first item in its menu', async () => {
        const onKeepImproving = vi.fn();
        const variants = [VARIANTS[0]!, { ...VARIANTS[1]!, review: { basis: 'rendered' as const, notes: [] } }, VARIANTS[2]!];
        const card = await mount({ variants, onKeepImproving });
        expect(card.button('Keep improving')?.textContent).toContain('Keep improving');
        await card.press('Keep improving');
        expect(onKeepImproving).toHaveBeenLastCalledWith('v2');
        await card.press('More');
        const first = document.querySelector<HTMLElement>('[role=menuitem]');
        expect(first?.textContent).toContain('Keep improving');
        await act(async () => first!.click());
        expect(onKeepImproving).toHaveBeenCalledTimes(2);
        expect(onKeepImproving).toHaveBeenLastCalledWith('v2');
        await card.unmount();
    });

    it('runs rounds with only Stop, then acts on the round on screen and goes on from the last round drawn when one fails', async () => {
        const onStop = vi.fn();
        const onKeepImproving = vi.fn();
        const round = (id: string, title: string, status: DesignPanelVariant['status'], index: number): DesignPanelVariant =>
            ({ id, index, title, frameId: 'f2', status, ...(status === 'failed' ? { error: 'Codex reached its usage limit.' } : {}) });
        const rounds = [round('r0', 'As drawn', 'ready', 1), round('r1', 'Round 1', 'ready', 2), round('r2', 'Round 2', 'building', 3)];
        const card = await mount({ variants: rounds, focusVariantId: 'r1', onKeepImproving,
            rounds: { name: 'Plan picker', running: { text: 'Round 2 of 3 · Improving with Codex…', onStop } } });
        expect(tabs(card.container).map(tab => tab.getAttribute('aria-label'))).toEqual(['As drawn', 'Round 1', 'Round 2']);
        expect(card.button('Build this')).toBeUndefined();
        expect(card.button('Refine')).toBeUndefined();
        await card.press('Stop');
        expect(onStop).toHaveBeenCalledTimes(1);

        const failed = [rounds[0]!, rounds[1]!, round('r2', 'Round 2', 'failed', 3)];
        await card.render({ variants: failed, focusVariantId: 'r1', onKeepImproving,
            rounds: { name: 'Plan picker', ended: { tone: 'failed', text: 'Keep improving stopped' } } });
        await card.press('Build this');
        expect(card.calls.implement).toHaveBeenLastCalledWith('r1');
        await card.render({ variants: failed, focusVariantId: 'r2', onKeepImproving,
            rounds: { name: 'Plan picker', ended: { tone: 'failed', text: 'Keep improving stopped' } } });
        expect(card.button('Build this').disabled).toBe(true);
        expect(card.button('Refine').disabled).toBe(true);
        await card.press('Keep improving from round 1');
        expect(onKeepImproving).toHaveBeenLastCalledWith('r1');
        await card.unmount();
    });
});
