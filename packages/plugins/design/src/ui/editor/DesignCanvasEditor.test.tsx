// @vitest-environment jsdom
import { addDesignGrading, DESIGN_NEUTRAL_LEVELS } from './designGrading.js';
import { act, Profiler, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import { openZipEntriesV1 } from '@happier-dev/plugin-sdk/resources';

import {
  createCheckoutFlowResult,
  createPricingHeroResult,
} from '../../testkit/designResults.js';
import { insertChoice, openInsertPanel } from '../../testkit/insertPanel.js';
import { createPricingWork, layerIdByName } from '../../testkit/pricingWork.js';
import german from '../../i18n/de.json';
import { setDesignTranslations } from '../designText.js';
import {
  DesignCanvasEditor,
  type DesignCanvasEditorProps,
} from './DesignCanvasEditor.js';
import { duplicateDesignLayers } from './designLayerCommands.js';
import { DESIGN_EDITOR_CSS } from './designEditorCss.js';
import { DESIGN_CODE_EXPORT_FORMATS, exportDesignCode } from '../../artifacts/designExport.js';
import { importDesignHtml } from '../../artifacts/designMarkup.js';
import { DesignWorkV1Schema, editDesignWorkLayers, type DesignLayerEditV1, type DesignLayerTreeV1, type DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import { addDesignProgressiveBlur, designMaskFadeOf, designProgressiveBlurOf } from './designEffects.js';
import { designFramePlacements } from './designWorkProjection.js';
import { parseDesignCssLines } from './designEditorParts.js';

beforeAll(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});
const containers: HTMLElement[] = [];
// A desktop Studio window: at jsdom's 1024 px the Inspector folds to its strip beside the Insert dock.
const jsdomWidth = window.innerWidth;
beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
});
afterEach(() => {
  for (const container of containers.splice(0)) container.remove();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: jsdomWidth });
});

async function zoomToActualSize(container: HTMLElement) {
  await act(async () => container.querySelector('.dce')!.dispatchEvent(
    new KeyboardEvent('keydown', { key: '1', ctrlKey: true, bubbles: true, cancelable: true }),
  ));
}

async function mount(
  props: Partial<DesignCanvasEditorProps> &
    Pick<DesignCanvasEditorProps, 'work' | 'chrome'>,
) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const onEdit = vi.fn();
  const commits = vi.fn();
  const root = createRoot(container);
  const render = (overrides: Partial<DesignCanvasEditorProps> = {}) => act(async () => {
    root.render(
      <Profiler id="Design canvas" onRender={commits}><DesignCanvasEditor
        title="Pricing hero"
        onEdit={onEdit}
        readCode={async () => ''}
        {...props}
        {...overrides}
      /></Profiler>,
    );
  });
  await render();
  const button = (name: string) =>
    [...container.querySelectorAll('button')].find((candidate) =>
      (
        candidate.getAttribute('aria-label') ??
        candidate.textContent ??
        ''
      ).includes(name),
    );
  return {
    container,
    root,
    onEdit,
    commits,
    render,
    button,
    unmount: () => act(async () => root.unmount()),
  };
}

describe('DesignCanvasEditor', () => {
  it('keeps Details setup and its refusal visible when Escape is pressed during start', async () => {
    const pending = Promise.withResolvers<void>();
    const start = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValueOnce(undefined);
    const editor = await mount({
      work: createPricingWork(), chrome: 'details',
      keepImproving: {
        setup: () => ({ name: 'Pricing hero', start }),
        listEngines: async () => [{ value: 'agent:happier.agent.codex/codex', label: 'Codex' }],
        watchReconnect: undefined,
      },
    });
    const dialog = () => editor.container.querySelector<HTMLElement>('.dce-improve');
    try {
      await act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-dfoot [aria-label=More]')!.click());
      await act(async () => editor.container.querySelector<HTMLButtonElement>('[role=menuitem]')!.click());
      await act(async () => editor.button('Start 3 rounds')!.click());
      expect(start).toHaveBeenCalledTimes(1);
      await act(async () => dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      expect.soft(dialog()?.textContent ?? '').toContain('Pricing hero');
      await act(async () => pending.reject(new Error('Details could not start.')));
      expect(dialog()?.querySelector('[role=alert]')?.textContent ?? '').toContain('Details could not start.');
      await act(async () => editor.button('Start 3 rounds')!.click());
      expect(dialog()).toBeNull();
    } finally { await editor.unmount(); }
  });

  it('keeps canvas shortcuts out of Keep improving and restores them on dismissal', async () => {
    const work = createPricingWork();
    const frameId = 'pricing-page';
    const layerId = layerIdByName(work, frameId, 'Headline');
    const undo = vi.fn();
    const editor = await mount({
      work, chrome: 'details', canEdit: true, canUndo: true, onUndo: undo,
      initialSelection: { frameId, layerId },
      keepImproving: {
        setup: () => ({ name: 'Pricing hero', start: async () => {} }),
        listEngines: async () => [{ value: 'agent:happier.agent.codex/codex', label: 'Codex' }],
        watchReconnect: undefined,
      },
    });
    const focusKey = (key: string, ctrlKey = false) => act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey, bubbles: true, cancelable: true }));
    });
    const dialog = () => editor.container.querySelector('.dce-improve');
    const more = editor.container.querySelector<HTMLButtonElement>('.dce-dfoot [aria-label=More]')!;
    try {
      await act(async () => more.click());
      await act(async () => editor.container.querySelector<HTMLButtonElement>('[role=menuitem]')!.click());
      await focusKey('Delete');
      await act(async () => dialog()!.querySelector<HTMLButtonElement>('[aria-label=Close]')!.focus());
      await focusKey('Delete');
      await focusKey('d', true);
      await focusKey('z', true);
      expect.soft(editor.onEdit).not.toHaveBeenCalled();
      expect.soft(undo).not.toHaveBeenCalled();
      await focusKey('Escape');
      expect(dialog()).toBeNull();
      expect(document.activeElement).toBe(more);
      await focusKey('Delete');
      expect(editor.onEdit).toHaveBeenLastCalledWith(frameId, [{ op: 'delete', nodeId: layerId }]);
    } finally { await editor.unmount(); }
  });

  it('leaves Space to the export pane button and temporarily pans from the canvas', async () => {
    const editor = await mount({ work: createPricingWork(), chrome: 'studio', canEdit: true });
    const tool = () => editor.container.querySelector('.dce-tools .tb[aria-pressed=true]')?.getAttribute('aria-label');
    const space = (target: EventTarget, type = 'keydown') => target.dispatchEvent(
      new KeyboardEvent(type, { key: ' ', bubbles: true, cancelable: true, composed: true }),
    );
    try {
      await act(async () => editor.button('Export / Code')!.click());
      const image = editor.container.querySelector<HTMLButtonElement>('button[aria-label="Image"][role="radio"]')!;
      const current = tool();
      await act(async () => {
        image.focus();
        // jsdom does not synthesize the native click for a Space keypress.
        if (space(image)) image.click();
      });
      expect(image.getAttribute('aria-checked')).toBe('true');
      expect(tool()).toBe(current);
      const canvas = editor.container.querySelector('.dce-canvas')!;
      await act(async () => { space(canvas); });
      expect(tool()).toBe('Hand');
      await act(async () => { space(canvas, 'keyup'); });
      expect(tool()).toBe(current);
    } finally { await editor.unmount(); }
  });

  it('fits on the first measurable viewport notification and preserves a manual zoom', async () => {
    let resize: ResizeObserverCallback | undefined;
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) { resize = callback; }
      observe() {}
      disconnect() {}
    });
    const work = createPricingWork();
    const editor = await mount({ work, chrome: 'studio' });
    try {
      const canvas = editor.container.querySelector<HTMLElement>('.dce-canvas')!;
      const world = editor.container.querySelector<HTMLElement>('.dce-world')!;
      const initial = world.style.transform;
      vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1100, 840));
      const reportSize = () => resize?.([{ contentRect: canvas.getBoundingClientRect() } as ResizeObserverEntry], {} as ResizeObserver);
      await act(async () => reportSize());
      expect(world.style.transform).not.toBe(initial);
      await act(async () => canvas.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -120, cancelable: true })));
      const zoomed = world.style.transform;
      expect(zoomed).not.toBe(initial);
      vi.mocked(canvas.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 950, 700));
      await act(async () => reportSize());
      expect(world.style.transform).toBe(zoomed);
    } finally {
      await editor.unmount();
      vi.unstubAllGlobals();
    }
  });

  it('refits an untouched phone canvas after its width settles and preserves manual zoom', async () => {
    let resize: ResizeObserverCallback | undefined;
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) { resize = callback; }
      observe() {}
      disconnect() {}
    });
    const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 62, 844));
    const work = createPricingWork();
    const editor = await mount({ work, chrome: 'touch' });
    try {
      const canvas = editor.container.querySelector<HTMLElement>('.dce-canvas')!;
      const world = editor.container.querySelector<HTMLElement>('.dce-world')!;
      const reportSize = async (width: number, height: number) => {
        const rect = new DOMRect(0, 0, width, height);
        bounds.mockReturnValue(rect);
        await act(async () => resize?.([{ contentRect: rect } as ResizeObserverEntry], {} as ResizeObserver));
      };
      await reportSize(390, 844);
      const fitted = world.style.transform;
      const [, x, scale] = /translate3d\((-?[\d.]+)px, [^)]+\) scale\(([\d.]+)\)/u.exec(fitted)!;
      const mobile = designFramePlacements(work, work.roots[0]!).find(({ viewport }) => viewport.width === 390)!;
      expect(mobile.viewport.width * Number(scale)).toBeCloseTo(240);
      expect(Number(x) + mobile.x * Number(scale)).toBeCloseTo(75);
      await reportSize(390, 470);
      expect(world.style.transform).toBe(fitted);
      await act(async () => canvas.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -120, cancelable: true })));
      const zoomed = world.style.transform;
      expect(zoomed).not.toBe(fitted);
      await reportSize(420, 844);
      expect(world.style.transform).toBe(zoomed);
    } finally {
      await editor.unmount();
      bounds.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('preserves a manually moved canvas when the window switches to phone chrome', async () => {
    const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 580, 840));
    const editor = await mount({ work: createPricingWork(), chrome: 'studio' });
    try {
      const worldTransform = () => editor.container.querySelector<HTMLElement>('.dce-world')!.style.transform;
      const fitted = worldTransform();
      const canvas = editor.container.querySelector<HTMLElement>('.dce-canvas')!;
      await act(async () => canvas.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -120, cancelable: true })));
      const zoomed = worldTransform();
      expect(zoomed).not.toBe(fitted);

      bounds.mockReturnValue(new DOMRect(0, 0, 390, 844));
      await editor.render({ chrome: 'touch' });
      expect(worldTransform()).toBe(zoomed);
    } finally {
      await editor.unmount();
      bounds.mockRestore();
    }
  });

  it('mounts newly visible Layers rows when the scrollport grows without scrolling', async () => {
    let height = 280;
    const callbacks = new Map<Element, () => void>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: () => void) {}
      observe(target: Element) { callbacks.set(target, this.callback); }
      disconnect() {}
    });
    const clientHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')!.get!;
    const size = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
      return this.classList.contains('dce-layers') ? height : clientHeight.call(this);
    });
    const work = createPricingWork();
    work.frames['pricing-page']!.layerTree = importDesignHtml(
      Array.from({ length: 60 }, (_, i) => `<div data-name="Card ${i + 1}"></div>`).join(''),
    );
    const editor = await mount({ work, chrome: 'studio', canEdit: true });
    try {
      const tree = editor.container.querySelector('[role=tree]')!;
      const shown = () => [...tree.querySelectorAll('[role=treeitem] .t')].map(row => row.textContent);
      expect(shown()).toContain('Card 1');
      expect(shown()).not.toContain('Card 29');
      height = 840;
      await act(async () => callbacks.get(tree)?.());
      expect(shown()).toContain('Card 29');
      expect(shown()).not.toContain('Card 60');
    } finally {
      await editor.unmount();
      size.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('opens the hidden Figma picker from the More menu without replacing Export / Code', async () => {
    const onImportFigma = vi.fn();
    const editor = await mount({ work: createPricingWork(), chrome: 'studio', onImportFigma });
    try {
      const input = editor.container.querySelector<HTMLInputElement>('input[type=file]')!;
      expect(input.hidden).toBe(true);
      const open = vi.spyOn(input, 'click');
      await act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-band-more')!.click());
      await act(async () => editor.button('Import Figma')!.click());
      expect(open).toHaveBeenCalledOnce();
      expect(editor.button('Export / Code')?.disabled).toBe(false);
    } finally {
      await editor.unmount();
    }
  });

  it('opens Style and Code before selection and inspects the layer selected by a Layers row', async () => {
    const work = createPricingWork();
    const readCode = vi.fn<NonNullable<DesignCanvasEditorProps['readCode']>>(async (_frameId, _format, _modeId, _viewportId, layerId) => `Code for ${layerId}`);
    const editor = await mount({ work, chrome: 'studio', readCode });
    const tab = (name: string) => [...editor.container.querySelectorAll<HTMLButtonElement>('.dce-itabs [role=tab]')]
      .find(button => button.textContent === name)!;
    try {
      expect(tab('Style').disabled).toBe(false);
      expect(tab('Code').disabled).toBe(false);
      await act(async () => tab('Code').click());
      expect(editor.container.querySelector('.dce-ibody')?.textContent).toContain('Select a layer');
      const row = [...editor.container.querySelectorAll<HTMLElement>('[role=treeitem]')][1]!;
      const name = row.querySelector('.t')?.textContent;
      await act(async () => row.click());
      expect(row.getAttribute('aria-selected')).toBe('true');
      expect(editor.container.querySelector('.dce-ih b')?.textContent).toBe(name);
      expect(editor.container.querySelector('.dce-code')?.textContent).toContain('Code for');
      await act(async () => tab('Style').click());
      expect(editor.container.querySelector('[aria-label="Width sizing"]')).toBeTruthy();
    } finally {
      await editor.unmount();
    }
  });

  it('keeps canvas markup when the mounted editor has no authorized send destination', async () => {
    const editor = await mount({ work: createPricingWork(), chrome: 'studio' });
    try {
      await act(async () => editor.button('Draw')!.click());
      const layer = editor.container.querySelector('svg[aria-label="Markup"]')!;
      await act(async () => {
        layer.dispatchEvent(new MouseEvent('pointerdown', { clientX: 10, clientY: 10 }));
        layer.dispatchEvent(new MouseEvent('pointermove', { clientX: 40, clientY: 40 }));
        layer.dispatchEvent(new MouseEvent('pointerup'));
      });
      const send = editor.button('Tell the agent')!;
      expect(send.disabled).toBe(true);
      await act(async () => send.click());
      expect(editor.container.querySelector('[role="region"][aria-label="Markup"]')?.textContent).toContain('1 mark');
    } finally { await editor.unmount(); }
  });

  it('keeps canvas markup with its source variant while another variant is shown', async () => {
    const editor = await mount({ work: createCheckoutFlowResult(), chrome: 'details', showLevels: true,
      focusNodeId: 'payment-error-card-declined-v1', initialSelection: null });
    try {
      await act(async () => editor.button('Draw')!.click());
      const svg = editor.container.querySelector<SVGSVGElement>('svg[aria-label="Markup"]')!;
      Object.defineProperty(svg, 'setPointerCapture', { value: () => {}, configurable: true });
      await act(async () => {
        for (const [type, x, y] of [['pointerdown', 100, 100], ['pointermove', 140, 160], ['pointerup', 140, 160]] as const) {
          const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 });
          Object.defineProperty(event, 'pointerId', { value: 7 }); svg.dispatchEvent(event);
        }
      });
      const input = editor.container.querySelector<HTMLInputElement>('.dce-markbar input')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Only the single column');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      const variant = (name: string) => Array.from(editor.container.querySelectorAll<HTMLButtonElement>('.dce-vseg [role=tab]'))
        .find(tab => tab.textContent === name)!;
      await act(async () => variant('#2 Summary').click());
      expect(editor.container.querySelector('.dce-markbar')).toBeNull();
      expect(editor.container.querySelector('svg[aria-label="Markup"] path.mark')).toBeNull();
      await act(async () => variant('#1 Single column').click());
      expect(editor.container.querySelector('.dce-markbar input')).toHaveProperty('value', 'Only the single column');
      expect(editor.container.querySelector('svg[aria-label="Markup"] path.mark')).not.toBeNull();
    } finally { await editor.unmount(); }
  });

  it('keeps canvas markup on the selected page after a focused variant, cancels the unfinished stroke, and sends that page frame', async () => {
    // Compose two real Work fixture producers at the published Work-schema boundary.
    const flow = createCheckoutFlowResult();
    const pages = createPricingWork();
    const work = DesignWorkV1Schema.parse({ ...flow, roots: [...flow.roots, 'onboarding'],
      nodes: { ...flow.nodes, onboarding: pages.nodes.onboarding, welcome: pages.nodes.welcome, connect: pages.nodes.connect },
      frames: { ...flow.frames, welcome: pages.frames.welcome, connect: pages.frames.connect },
      viewports: [...flow.viewports, ...pages.viewports.filter(viewport => !flow.viewports.some(existing => existing.id === viewport.id))],
    });
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='), character => character.charCodeAt(0));
    const image = HTMLImageElement.prototype as { decode?: () => Promise<void> };
    const previousDecode = image.decode;
    image.decode = async () => {};
    let renderedSvg = '';
    // Browser decoding and PNG encoding are genuine boundaries; scene projection and crop remain real.
    const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillRect: () => {}, drawImage: (value: HTMLImageElement) => { renderedSvg = decodeURIComponent(value.src); },
    } as unknown as CanvasRenderingContext2D);
    const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done, mime) => {
      done(Object.assign(new Blob([png], { type: mime }), { arrayBuffer: async () => png.buffer }));
    });
    let capturedFrames: readonly string[] = [];
    const onSendMarkup = vi.fn<NonNullable<DesignCanvasEditorProps['onSendMarkup']>>(async (_strokes, _note, capture) => {
      const result = await capture({ work, title: 'Pricing', revision: 9 });
      capturedFrames = result.frames.map(frame => frame.frameId);
      return { delivered: false, outcome: 'Keep this draft' };
    });
    const editor = await mount({ work, chrome: 'details', showLevels: true, exportRevision: 9, onSendMarkup,
      focusNodeId: 'payment-error-card-declined-v1', initialSelection: null });
    const pointer = (type: string, wx: number, wy: number) => {
      const svg = editor.container.querySelector<SVGSVGElement>('svg[aria-label="Markup"]')!;
      Object.defineProperty(svg, 'setPointerCapture', { value: () => {}, configurable: true });
      const camera = /translate\(([-\d.]+) ([-\d.]+)\) scale\(([-\d.]+)\)/u.exec(svg.querySelector('g')!.getAttribute('transform')!)!;
      const [x, y, zoom] = camera.slice(1).map(Number) as [number, number, number];
      const event = new MouseEvent(type, { bubbles: true, clientX: x + wx * zoom, clientY: y + wy * zoom, button: 0 });
      Object.defineProperty(event, 'pointerId', { value: 21 }); svg.dispatchEvent(event);
    };
    try {
      await act(async () => editor.button('Draw')!.click());
      await act(async () => { pointer('pointerdown', 10, 10); pointer('pointermove', 20, 20); });
      expect(editor.container.querySelector('svg[aria-label="Markup"] path.mark')).not.toBeNull();
      await act(async () => editor.button('Layers')!.click());
      const page = Array.from(editor.container.querySelectorAll<HTMLButtonElement>('.dce-pg'))
        .find(button => button.querySelector('.t')?.textContent === 'Onboarding')!;
      await act(async () => page.click());
      expect(editor.container.querySelector('svg[aria-label="Markup"] path.mark')).toBeNull();
      expect(editor.container.querySelector('svg[aria-label="Markup"] path.halo')).toBeNull();
      await act(async () => pointer('pointerup', 20, 20));
      expect(editor.container.querySelector('.dce-markbar')).toBeNull();
      const target = designFramePlacements(work, 'onboarding').find(placement => placement.frameId === 'welcome')!;
      await act(async () => {
        pointer('pointerdown', target.x + 10, target.y + 10);
        pointer('pointermove', target.x + 40, target.y + 40);
        pointer('pointerup', target.x + 40, target.y + 40);
      });
      await act(async () => editor.button('Tell the agent')!.click());
      expect(onSendMarkup).toHaveBeenCalledOnce();
      expect(capturedFrames).toEqual(['welcome']);
      expect(renderedSvg).toContain('Welcome');
      expect(renderedSvg).not.toContain('Try again');
    } finally {
      await editor.unmount(); context.mockRestore(); encode.mockRestore();
      if (previousDecode) image.decode = previousDecode; else delete image.decode;
    }
  });

  it('Details on a multi-level result: crumbs with case counts, position, and the variant switch', async () => {
    const work = createCheckoutFlowResult();
    const editor = await mount({
      work,
      chrome: 'details',
      showLevels: true,
      focusNodeId: 'payment-error-card-declined-v1',
      initialSelection: null,
    });
    const crumbs = [
      ...editor.container.querySelectorAll('.dce-crumbs .dce-crumb'),
    ].map((crumb) => crumb.textContent);
    expect(crumbs).toEqual(['Checkout', 'Payment', 'Error', 'Card declined']);
    expect(editor.container.querySelector('.dce-pos')?.textContent).toBe(
      '5 of 13',
    );
    await act(async () => editor.button('Error')!.click());
    const menu = [
      ...editor.container.querySelectorAll('.dce-lmenu [role=menuitemradio]'),
    ].map((item) => item.textContent);
    expect(menu).toContain('Error4 cases');
    const variants = [
      ...editor.container.querySelectorAll('.dce-vseg [role=tab]'),
    ].map((tab) => tab.textContent);
    expect(variants).toEqual(['#1 Single column', '#2 Summary', 'All']);
    await editor.unmount();
  });

  it('sets several comments on one layer side by side, so each pin can be pressed', async () => {
    const work = createPricingHeroResult();
    const on = (id: string, name: string) => ({ id, frameId: 'f1', nodeId: layerIdByName(work, 'f1', name), where: name, resolved: false, messages: [], parent: null });
    const editor = await mount({ work, chrome: 'details', showLevels: true, focusNodeId: 'hero',
      comments: [on('mine', 'Header'), on('agent', 'Header'), on('third', 'Header')] });
    const offsets = [...editor.container.querySelectorAll<HTMLElement>('.dce-pin')].map(pin => pin.style.marginTop);
    expect(offsets).toHaveLength(3);
    expect(new Set(offsets).size).toBe(3);
    await editor.unmount();
  });

  it('says on the pin how long a thread is, and marks the open thread in the list', async () => {
    const work = createPricingHeroResult();
    const message = { id: 'first', author: { name: 'Mika Tanaka', initials: 'MT', color: '#E0567A', agent: false }, at: '10:42', text: 'Two lines?' };
    const thread = (id: string, messageCount: number) => ({ id, frameId: 'f1', nodeId: layerIdByName(work, 'f1', 'Header'), where: 'Header',
      resolved: false, messages: [message], messageCount, parent: null });
    const editor = await mount({ work, chrome: 'studio', comments: [thread('long', 4), thread('single', 1)] });
    const pins = [...editor.container.querySelectorAll<HTMLButtonElement>('.dce-pin')];
    expect(pins.map(pin => pin.querySelector('em')?.textContent ?? null)).toEqual(['4', null]);
    await act(async () => [...editor.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
      .find(tab => tab.textContent?.startsWith('Comments'))!.click());
    const rows = () => [...editor.container.querySelectorAll<HTMLButtonElement>('.dce-cm')];
    await act(async () => rows()[1]!.click());
    expect(rows().map(row => row.getAttribute('aria-current'))).toEqual([null, 'true']);
    await editor.unmount();
  });

  it('keeps the existing Discussion pin during Details pan and zoom', async () => {
    const work = createPricingHeroResult();
    const header = layerIdByName(work, 'f1', 'Header');
    const editor = await mount({
      work,
      chrome: 'details',
      showLevels: true,
      focusNodeId: 'hero',
      onImplement: async () => undefined,
      comments: [{ id: 'thread', frameId: 'f1', nodeId: header, where: 'Header', resolved: false, messages: [], parent: null }],
    });
    expect(
      editor.container.querySelectorAll('[data-dce-placement]'),
    ).toHaveLength(3);
    const viewport = editor.container.querySelector('[aria-label="Design canvas"]')!;
    const pin = viewport.querySelector('.dce-pin');
    expect(pin).not.toBeNull();
    const changes: MutationRecord[] = [];
    const mutations = new MutationObserver(records => changes.push(...records));
    mutations.observe(viewport, { childList: true, subtree: true });
    const measureViewport = vi.spyOn(viewport, 'getBoundingClientRect');
    editor.commits.mockClear();
    await act(async () => {
      viewport.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaX: 24 }));
      viewport.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 15, ctrlKey: true }));
    });
    expect([...changes, ...mutations.takeRecords()]).toHaveLength(0);
    expect(editor.commits).toHaveBeenCalledTimes(0);
    expect(measureViewport).toHaveBeenCalledTimes(3);
    measureViewport.mockRestore();
    mutations.disconnect();
    expect(viewport.querySelector('.dce-pin')).toBe(pin);
    await editor.unmount();
  });

  it('detaches an active inline edit and its gesture listeners when closing the Canvas', async () => {
    const work = createPricingWork();
    const editor = await mount({ work, chrome: 'studio' });
    const viewport = editor.container.querySelector('[aria-label="Design canvas"]')!;
    const layerId = layerIdByName(work, 'pricing-page', 'Start a Team');
    const node = [...viewport.querySelectorAll('[data-dce-placement]')]
      .map(host => host.shadowRoot?.querySelector(`[data-sc-layer="${layerId}"]`)).find(Boolean)!;
    node.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
    expect(node.getAttribute('contenteditable')).toBe('plaintext-only');
    await editor.unmount();
    expect(viewport.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true }))).toBe(true);
    node.dispatchEvent(new FocusEvent('blur'));
    expect(editor.onEdit).toHaveBeenCalledTimes(0);
  });

  it('saves the typed text when Escape ends typing on the Canvas', async () => {
    const work = createPricingWork();
    const editor = await mount({ work, chrome: 'studio' });
    const viewport = editor.container.querySelector('[aria-label="Design canvas"]')!;
    const layerId = layerIdByName(work, 'pricing-page', 'Start a Team');
    const node = [...viewport.querySelectorAll('[data-dce-placement]')]
      .map(host => host.shadowRoot?.querySelector(`[data-sc-layer="${layerId}"]`)).find(Boolean)!;
    node.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
    node.textContent = 'Start today';
    await act(async () => {
      node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true }));
    });
    expect(node.hasAttribute('contenteditable')).toBe(false);
    expect(editor.onEdit).toHaveBeenCalledTimes(1);
    expect(editor.onEdit).toHaveBeenCalledWith('pricing-page', [expect.objectContaining({ op: 'set_text', text: 'Start today' })]);
    await editor.unmount();
  });

  it('draws the host Machine chip in the Studio band and opens the host picker at its rect, and in phone More', async () => {
    const open = vi.fn();
    const pageMachine = { label: 'Studio Mac', note: 'Auto', open };
    const desk = await mount({ work: createPricingWork(), chrome: 'studio', pageMachine });
    try {
      const chip = desk.container.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Plugin runs on Studio Mac, Auto"]');
      expect(chip).not.toBeNull();
      await act(async () => chip!.click());
      expect(open).toHaveBeenCalledWith(expect.objectContaining({ x: expect.any(Number), width: expect.any(Number) }));
    } finally {
      await desk.unmount();
    }
    open.mockClear();
    const phone = await mount({ work: createPricingWork(), chrome: 'touch', initialSelection: null, pageMachine });
    try {
      await act(async () => phone.container.querySelector<HTMLButtonElement>('button[aria-label="More"]')!.click());
      const row = [...document.querySelectorAll<HTMLButtonElement>('button.dce-machine')].find(b => b.textContent?.includes('Runs on Studio Mac'));
      expect(row).toBeDefined();
      await act(async () => row!.click());
      expect(open).toHaveBeenCalledWith();
    } finally {
      await phone.unmount();
    }
    const plain = await mount({ work: createPricingWork(), chrome: 'studio' });
    try {
      expect(plain.container.querySelector('.dce-machine')).toBeNull();
    } finally {
      await plain.unmount();
    }
  });

  it('Phone: keeps the pill header\u2019s trailing end clear of the host\u2019s own control by the room it asks', async () => {
    const asked = await mount({ work: createPricingWork(), chrome: 'touch', initialSelection: null, headerEndInsetPx: 52 });
    try {
      expect(asked.container.querySelector<HTMLElement>('.dce-touch')!.style.getPropertyValue('--dce-ttop-end')).toBe('52px');
    } finally {
      await asked.unmount();
    }
    const none = await mount({ work: createPricingWork(), chrome: 'touch', initialSelection: null });
    try {
      expect(none.container.querySelector<HTMLElement>('.dce-touch')!.style.getPropertyValue('--dce-ttop-end')).toBe('');
    } finally {
      await none.unmount();
    }
    // A phone on its side gets the Studio band, under the same host control.
    const wide = await mount({ work: createPricingWork(), chrome: 'studio', headerEndInsetPx: 52 });
    try {
      expect(wide.container.querySelector<HTMLElement>('.dce-studio')!.style.getPropertyValue('--dce-ttop-end')).toBe('52px');
    } finally {
      await wide.unmount();
    }
  });

  it('names a repo-backed Work\u2019s checkout by Project and folder, with its save and Commit, in the band and the phone strip', async () => {
    const onCommitCheckout = vi.fn();
    const onOpenFile = vi.fn();
    const manifestHash = '0e41b77'.padEnd(64, '0');
    const checkout = {
      ref: { kind: 'repo' as const, workspaceId: 'ws_8f2c71', machineId: 'machine_d182', path: '.happier/designs/launch-carousel/work.json' },
      // A frame edit acknowledges a new file revision while the manifest hash can stay the same.
      basis: { manifestHash, files: {} }, status: 'saved' as const, revision: '3f9a2c1'.padEnd(64, '0'),
      projectName: 'happier-web', machineName: 'Studio Mac', onOpenFile,
    };
    const desk = await mount({ work: createPricingWork(), chrome: 'studio', checkout, onCommitCheckout });
    try {
      const band = desk.container.querySelector<HTMLElement>('.dce-band')!;
      const identity = band.querySelector<HTMLElement>('[role="note"]');
      expect(identity, 'the band names the checkout').not.toBeNull();
      expect(identity!.textContent).toContain('happier-web');
      expect(identity.textContent).toContain('launch-carousel');
      expect(identity.textContent).not.toContain('work.json');
      // A person sees names, never the checkout's Workspace or Machine ids.
      expect(band.textContent).not.toContain('ws_8f2c71');
      expect(band.textContent).not.toContain('machine_d182');
      expect(band.querySelector('[role="status"]')!.textContent).toContain('3f9a2c1');
      expect(band.querySelector('[role="status"]')!.textContent).not.toContain('0e41b77');
      await act(async () => band.querySelector<HTMLButtonElement>('button[aria-label="Open file"]')!.click());
      expect(onOpenFile).toHaveBeenCalledOnce();
      const commits = [...band.querySelectorAll<HTMLButtonElement>('button')].filter(button => button.textContent === 'Commit…');
      expect(commits).toHaveLength(1);
      await act(async () => commits[0]!.click());
      expect(onCommitCheckout).toHaveBeenCalledOnce();
    } finally {
      await desk.unmount();
    }
    const phone = await mount({ work: createPricingWork(), chrome: 'touch', initialSelection: null, checkout: { ...checkout, status: 'unsaved' }, onCommitCheckout });
    try {
      expect(phone.container.querySelector('.dce-ttop')!.textContent).toContain('happier-web · launch-carousel');
      const strip = phone.container.querySelector<HTMLElement>('.dce-checkout-strip')!;
      expect(strip.querySelector('[role="status"]')!.getAttribute('data-state')).toBe('unsaved');
      await act(async () => [...strip.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Commit…')!.click());
      expect(onCommitCheckout).toHaveBeenCalledTimes(2);
      // The phone's Open file is one press away in More; Commit is not repeated there.
      await act(async () => phone.container.querySelector<HTMLButtonElement>('.dce-ttop button[aria-label="More"]')!.click());
      const sheet = [...document.querySelectorAll<HTMLButtonElement>('button')];
      expect(sheet.filter(button => button.textContent === 'Commit…')).toHaveLength(1);
      await act(async () => sheet.find(button => button.textContent === 'Open file')!.click());
      expect(onOpenFile).toHaveBeenCalledTimes(2);
    } finally {
      await phone.unmount();
    }
  });

  it('Phone: draws the pill Back only when there is a way back', async () => {
    const onBack = vi.fn();
    const withBack = await mount({ work: createPricingWork(), chrome: 'touch', initialSelection: null, onBack });
    try {
      await act(async () => withBack.container.querySelector<HTMLButtonElement>('.dce-ttop button[aria-label="Back"]')!.click());
      expect(onBack).toHaveBeenCalledOnce();
    } finally {
      await withBack.unmount();
    }
    const without = await mount({ work: createPricingWork(), chrome: 'touch', initialSelection: null });
    try {
      expect(without.container.querySelector('.dce-ttop button[aria-label="Back"]')).toBeNull();
    } finally {
      await without.unmount();
    }
  });

  it('Phone: with no viewport chosen, Save as image targets the Mobile frame the phone fit centers', async () => {
    const work = createPricingWork();
    const saveImage = vi.fn(async () => undefined);
    const editor = await mount({
      work, chrome: 'touch', initialSelection: null,
      renderExports: { canSaveImage: true, prepare: async () => ({ work, readCode: async () => '',
        pdf: async () => new Blob(), preflight: async () => ({ issues: [] }), saveImage }) },
    });
    await act(async () => editor.container.querySelector<HTMLButtonElement>('button[aria-label="More"]')!.click());
    await act(async () => editor.button('Export / Code')!.click());
    await act(async () => editor.button('Image')!.click());
    await act(async () => editor.button('Save as image')!.click());
    expect(saveImage).toHaveBeenCalledWith(expect.objectContaining({ frameId: 'pricing-page', viewportId: 'mobile' }));
    await editor.unmount();
  });

  it('the Work title menu says what each row does, opens Projects in its place and leads to Version history', async () => {
    const onPlace = vi.fn();
    const web = { projectKey: 'web', label: 'Website', listed: true } as never;
    const editor = await mount({
      work: createPricingWork(), chrome: 'studio', initialSelection: null, onImportFigma: vi.fn(),
      history: { list: async () => ({ current: { headerVersion: 1, bodyVersion: 1 }, versions: [] }), read: vi.fn(), restore: vi.fn() },
      place: { projectKey: 'web', listProjects: async () => ({ projects: [web], complete: true }), onRename: vi.fn(), onPlace, onDuplicate: vi.fn() },
    });
    const open = () => act(async () => editor.button('Pricing hero: rename or link to a Project')!.click());
    const rows = () => [...editor.container.querySelectorAll('.dce-workmenu [role="menuitem"]')].map(row => row.getAttribute('aria-label'));
    await open();
    expect(rows()).toEqual(['Rename', 'Project · Website', 'Copy to', 'Version history']);
    await act(async () => editor.button('Project · Website')!.click());
    expect(rows()).toEqual([]);
    await act(async () => editor.button('Back')!.click());
    await act(async () => editor.button('Project · Website')!.click());
    await act(async () => [...editor.container.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')][0]!.click());
    expect(onPlace).toHaveBeenCalledExactlyOnceWith(null);
    await open();
    await act(async () => editor.button('Version history')!.click());
    expect(editor.container.querySelector('[role="dialog"][aria-label="History"]')).not.toBeNull();
    await editor.unmount();
  });

  it('shows the historical Layers tree read-only and returns to the current selection and folders', async () => {
    const frameId = 'pricing-page';
    const work = createPricingWork();
    const tree = importDesignHtml('<section data-name="Copy"><h1>FIRST VERSION</h1><p>Other layer</p></section>');
    const old: DesignWorkV1 = {
      ...work,
      roots: ['pricing'],
      nodes: {
        pricing: { ...work.nodes.pricing!, title: 'Original page' },
        [frameId]: { ...work.nodes[frameId]!, title: 'Original frame' },
        checkout: work.nodes.checkout!,
      },
      frames: { [frameId]: { ...work.frames[frameId]!, layerTree: tree }, checkout: work.frames.checkout! },
    };
    const folderId = tree.roots[0]!;
    const folder = tree.nodes[folderId]!;
    if (folder.kind !== 'element') throw new Error('Expected a folder');
    const [headingId] = folder.children;
    const heading = tree.nodes[headingId!]!;
    if (heading.kind !== 'element') throw new Error('Expected a heading');
    work.frames[frameId] = editDesignWorkLayers(old, frameId, [
      { op: 'set_text', nodeId: heading.children[0]!, text: 'SECOND VERSION' },
    ], 2).work.frames[frameId]!;
    work.nodes.pricing!.title = 'Current page';
    work.nodes[frameId]!.title = 'Current frame';
    const restore = vi.fn(async () => ({ kind: 'restored' as const }));
    const editor = await mount({
      work, chrome: 'studio', canEdit: true, onCreatePage: vi.fn(),
      history: {
        list: async () => ({ current: { headerVersion: 2, bodyVersion: 2 }, versions: [{ version: 1 }] }),
        read: async () => ({ preview: { work: old }, readCode: async () => '', renderExports: { prepare: vi.fn() } }),
        restore,
      },
    });
    const layers = () => editor.container.querySelector('.dce-rail.l [role=tree]')!;
    const row = (name: string) => [...layers().querySelectorAll<HTMLElement>('[role=treeitem]')]
      .find(element => element.querySelector('.t')?.textContent === name);
    const click = (element: HTMLElement) => act(async () => element.click());
    const browse = async () => {
      await click(editor.button('History')!);
      await click(editor.container.querySelector<HTMLButtonElement>('[data-version="1"]')!);
    };
    try {
      await click(row('Copy')!.querySelector<HTMLElement>('.car')!);
      await click(row('SECOND VERSION')!);
      expect(row('SECOND VERSION')?.getAttribute('aria-selected')).toBe('true');
      expect(row('SECOND VERSION')?.querySelector('button[aria-label="Hide layer"]')).toBeTruthy();
      await browse();
      expect(editor.container.querySelector('[aria-label="Historical version 1"]')).toBeTruthy();
      expect(layers().textContent).toContain('FIRST VERSION');
      expect(layers().textContent).not.toContain('SECOND VERSION');
      expect(row('Original frame · Desktop')).toBeTruthy();
      expect(editor.button('Original page')?.disabled).toBe(true);
      expect(editor.button('Onboarding')).toBeUndefined();
      expect(editor.button('New page')).toBeUndefined();
      expect(layers().querySelector('button, [draggable="true"]')).toBeNull();
      await click(row('Other layer')!);
      await act(async () => row('Other layer')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true })));
      await click(row('Copy')!.querySelector<HTMLElement>('.car')!);
      expect(editor.onEdit).not.toHaveBeenCalled();
      await click(editor.button('Back to current')!);
      expect(row('SECOND VERSION')?.getAttribute('aria-selected')).toBe('true');
      await click(editor.button('Close History')!);

      await click(editor.button('Onboarding')!);
      await browse();
      expect(layers().textContent).toContain('FIRST VERSION');
      expect(row('Original frame · Desktop')).toBeTruthy();
      await click(editor.button('Close History')!);
      expect(layers().textContent).toContain('Welcome');
      await browse();
      await click(editor.button('Restore this version')!);
      expect(restore).toHaveBeenCalledWith({ headerVersion: 2, bodyVersion: 2 }, 1);
      expect(layers().textContent).toContain('Welcome');
    } finally { await editor.unmount(); }
  });

  it('Phone: the Work title in the top bar opens Name and Project, as the Studio band title does', async () => {
    const onRename = vi.fn();
    const editor = await mount({
      work: createPricingWork(), chrome: 'touch', initialSelection: null,
      place: { listProjects: async () => ({ projects: [], complete: true }), onRename, onPlace: vi.fn() },
    });
    const title = editor.container.querySelector<HTMLButtonElement>('.dce-ttop button[aria-label="Pricing hero: rename or link to a Project"]');
    expect(title).not.toBeNull();
    await act(async () => title!.click());
    // The bottom sheet the editor's other phone panels use, and no keyboard over it until Rename is pressed.
    const sheet = editor.container.querySelector<HTMLElement>('.dce-sheet[role="dialog"][aria-label="Name and Project"]');
    expect(sheet?.querySelector('input')).toBeNull();
    await act(async () => sheet!.querySelector<HTMLButtonElement>('button[aria-label="Rename"]')!.click());
    const input = sheet!.querySelector<HTMLInputElement>('input[name="title"]');
    expect(document.activeElement).toBe(input);
    input!.value = 'Pricing hero v2';
    await act(async () => input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(onRename).toHaveBeenCalledWith('Pricing hero v2');
    expect(editor.container.querySelector('.dce-sheet')).toBeNull();
    await editor.unmount();
  });

  it.each([['network_error', false], ['version_mismatch', true]] as const)(
    'downloads the canvas as an image when the design to hand on stops at %s: %s', async (code, stops) => {
    const work = createPricingWork();
    // jsdom draws nothing: reaching the image decoder is what this test can see.
    const decode = vi.fn(async () => { throw new Error('Nothing is drawn here'); });
    const native = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'decode');
    Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: decode });
    onTestFinished(() => {
      if (native) Object.defineProperty(HTMLImageElement.prototype, 'decode', native);
      else Reflect.deleteProperty(HTMLImageElement.prototype, 'decode');
    });
    const editor = await mount({ work, chrome: 'studio', initialSelection: null,
      renderExports: { prepare: async () => { throw new Error('Not saved yet', { cause: new PluginError({ code }) }); } } });
    await act(async () => editor.button('Export / Code')!.click());
    await act(async () => editor.button('Image')!.click());
    await vi.waitFor(() => expect(decode).toHaveBeenCalledOnce());
    await act(async () => editor.button('Download PNG')!.click());
    const message = () => editor.container.querySelector('.dce-xfacts[role="alert"]')?.textContent;
    await vi.waitFor(() => expect(message()).toBeTruthy());
    expect(message() === 'Not saved yet').toBe(stops);
    expect(decode).toHaveBeenCalledTimes(stops ? 1 : 2);
    await editor.unmount();
  });

  it('Code read failure keeps the Work and retries in place; PDF without a Machine says so in the Image pane', async () => {
    const work = createPricingWork();
    let reads = 0;
    const readCode = vi.fn(async (frameId: string) => {
      reads += 1;
      if (reads === 1) throw new Error('The Work changed while it was being read.');
      return `<frame id="${frameId}" />`;
    });
    let refusals = 0;
    const pdf = vi.fn(async () => {
      if (refusals++ > 0) return new Blob(['pdf'], { type: 'application/pdf' });
      throw new PluginError({ code: 'design_pdf_requires_chromium', message: 'Choose a connected Machine with managed Chromium to export PDF.' });
    });
    const editor = await mount({ work, chrome: 'studio', readCode, exportRevision: 14,
      initialSelection: { frameId: 'pricing-page', layerId: layerIdByName(work, 'pricing-page', 'Start a Team') },
      renderExports: { prepare: async () => ({ work, readCode, pdf, preflight: async () => ({ issues: [] }) }) } });
    try {
      await act(async () => editor.button('Export / Code')!.click());
      const alert = () => editor.container.querySelector('.dce-xerr[role="alert"]');
      await vi.waitFor(() => expect(alert()?.textContent).toContain('Couldn’t read React + Tailwind for Pricing.'));
      expect(alert()?.textContent).toContain('The Work changed while it was being read.');
      expect(editor.onEdit).not.toHaveBeenCalled();
      await act(async () => [...alert()!.querySelectorAll('button')].find(button => button.textContent === 'Try again')!.click());
      await vi.waitFor(() => expect(editor.container.querySelector('.dce-code')?.textContent).toBe('<frame id="pricing-page" />'));
      expect(alert()).toBeNull();
      expect(readCode).toHaveBeenCalledTimes(2);
      // The read names its file, the selected layer it was scoped to, the mode, the size and the exact revision.
      const codeFacts = editor.container.querySelector('[aria-label="Code facts"]')?.textContent;
      for (const fact of ['DesignFrame.tsx', 'Start a Team', '1440 × 900', 'version 14']) expect(codeFacts).toContain(fact);

      await act(async () => editor.button('Image')!.click());
      const pdfOption = [...editor.container.querySelectorAll<HTMLButtonElement>('[role="radiogroup"][aria-label="Image format"] [role="radio"]')]
        .find(option => option.textContent === 'PDF')!;
      await act(async () => pdfOption.click());
      expect(editor.container.querySelector('[role="radiogroup"][aria-label="Image scale"]')).toBeNull();
      expect(editor.container.querySelector('[data-export-facts]')?.textContent).toBe('pricing.pdf · 1 page');
      const downloadPdf = [...editor.container.querySelectorAll<HTMLButtonElement>('.dce-xacts button')]
        .find(button => button.textContent === 'Download PDF')!;
      await act(async () => downloadPdf.click());
      await vi.waitFor(() => expect(editor.container.querySelector('.dce-xnote.warn[role="alert"]')?.textContent)
        .toBe('No connected Machine can render PDF right now. PNG, JPEG and .zip still work here.'));
      expect(pdf).toHaveBeenCalledTimes(1);
      expect(editor.container.textContent).not.toContain('design_pdf_requires_chromium');

      // A Machine that comes back ends the refusal: the retry at the same size saves and the warning goes.
      const saved: string[] = [];
      const urls = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
      URL.createObjectURL = () => 'blob:design';
      URL.revokeObjectURL = () => undefined;
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        saved.push(this.download);
      });
      try {
        await act(async () => downloadPdf.click());
        await vi.waitFor(() => expect(saved).toEqual(['pricing.pdf']));
        expect(editor.container.querySelector('.dce-xnote.warn')).toBeNull();
        expect(editor.container.querySelector('.dce-xp [role="status"]')?.textContent).toBe('Downloaded pricing.pdf.');
      } finally {
        await new Promise((resolve) => setTimeout(resolve, 0));
        click.mockRestore();
        URL.createObjectURL = urls.create;
        URL.revokeObjectURL = urls.revoke;
      }
    } finally {
      await editor.unmount();
    }
  });

  it('draws only the Social tiles near view while a large Work scrolls, and keeps the chosen ones', async () => {
    const work = createPricingWork();
    const page = work.roots[0]!;
    const copies = Array.from({ length: 30 }, (_, index) => `copy-${index}`);
    for (const id of copies) {
      work.frames[id] = structuredClone(work.frames['pricing-page']!);
      work.nodes[id] = { ...structuredClone(work.nodes['pricing-page']!), title: id };
      work.nodes[page]!.children.push(id);
    }
    const watched = new Map<Element, IntersectionObserverCallback>();
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly seen: IntersectionObserverCallback) {}
      observe(node: Element) { watched.set(node, this.seen); }
      disconnect() {}
    });
    const editor = await mount({ work, chrome: 'studio', initialSelection: null,
      renderExports: { canSendToSocial: true, prepare: async () => ({ work, readCode: async () => '',
        pdf: async () => new Blob(), preflight: async () => ({ issues: [] }), sendToSocial: async () => undefined }) } });
    try {
      await act(async () => editor.button('Export / Code')!.click());
      await act(async () => editor.button('Send to Social')!.click());
      const tiles = [...editor.container.querySelectorAll<HTMLButtonElement>('[aria-label="Frames to attach"] [role="checkbox"]')];
      expect(tiles).toHaveLength(67);
      const drawn = () => tiles.filter(tile => tile.querySelector('.dpc-preview')).map(tile => tile.dataset.exportPlacement);
      expect(drawn()).toEqual([]);
      const keys = (from: number, to: number) => tiles.slice(from, to).map(tile => tile.dataset.exportPlacement);
      const scrollTo = (from: number, to: number) => act(async () => {
        for (const [target, report] of watched) {
          const index = tiles.findIndex(tile => tile.contains(target));
          if (index >= 0) report([{ isIntersecting: index >= from && index < to, target } as IntersectionObserverEntry], {} as IntersectionObserver);
        }
      });
      await scrollTo(0, 4);
      expect(drawn()).toEqual(keys(0, 4));
      await act(async () => tiles[2]!.click());
      const chosen = () => tiles.filter(tile => tile.getAttribute('aria-checked') === 'true').map(tile => tile.dataset.exportPlacement);
      expect(chosen()).toEqual([keys(0, 1)[0], keys(2, 3)[0]]);
      // Tiles that scroll away release their renderers; scrolling back draws them again.
      await scrollTo(30, 36);
      expect(drawn()).toEqual(keys(30, 36));
      await scrollTo(0, 4);
      expect(drawn()).toEqual(keys(0, 4));
      expect(chosen()).toEqual([keys(0, 1)[0], keys(2, 3)[0]]);
    } finally {
      await editor.unmount();
      vi.unstubAllGlobals();
    }
  });

  it('Send to Social shows each frame as a tile in Work order and downloads the chosen PNGs', async () => {
    const work = createPricingWork();
    const sendToSocial = vi.fn(async () => undefined);
    const editor = await mount({ work, chrome: 'studio', initialSelection: null,
      renderExports: { canSendToSocial: true, prepare: async () => ({ work, readCode: async () => '',
        pdf: async () => new Blob(), preflight: async () => ({ issues: [] }), sendToSocial }) } });
    const saved: string[] = [];
    const urls = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
    URL.createObjectURL = () => 'blob:design';
    URL.revokeObjectURL = () => undefined;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download);
    });
    const image = HTMLImageElement.prototype as { decode?: () => Promise<void> };
    const hadDecode = 'decode' in image;
    if (!hadDecode) image.decode = async () => undefined;
    const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ drawImage: vi.fn(), fillRect: vi.fn() } as unknown as CanvasRenderingContext2D);
    const sizes: number[][] = [];
    const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation(function (this: HTMLCanvasElement, done, type) {
        sizes.push([this.width, this.height]);
        done(new Blob(['png'], { type }));
      });
    try {
      await act(async () => editor.button('Export / Code')!.click());
      await act(async () => editor.button('Image')!.click());
      await act(async () => editor.button('3×')!.click());
      await act(async () => editor.button('Send to Social')!.click());
      const tiles = () => [...editor.container.querySelectorAll<HTMLButtonElement>('[aria-label="Frames to attach"] [role="checkbox"]')];
      expect(tiles().map(tile => tile.dataset.exportPlacement)).toEqual([
        'pricing-page:desktop', 'pricing-page:mobile', 'checkout:mobile', 'welcome:desktop', 'welcome:mobile',
        'connect:desktop', 'connect:mobile',
      ]);
      expect(tiles().every(tile => tile.querySelector('.dpc-preview'))).toBe(true);
      // Every frame stands whole inside the same box, whatever its shape.
      for (const tile of tiles()) {
        const page = tile.querySelector<HTMLElement>('.pg')!;
        const [frameKey, viewportId] = tile.dataset.exportPlacement!.split(':');
        const { width, height } = work.viewports.find(viewport => viewport.id === viewportId)!;
        const drawn = { width: parseFloat(page.style.width), height: parseFloat((page.firstElementChild as HTMLElement).style.height) };
        expect(drawn.width, frameKey).toBeLessThanOrEqual(96);
        expect(drawn.height, frameKey).toBeLessThanOrEqual(120);
        expect(Math.abs(drawn.width / drawn.height - width / height), frameKey).toBeLessThan(0.02);
      }
      // A frame drawn at several sizes is named by its size first; one with a single size by its title alone.
      const names = (key: string) => [...tiles().find(tile => tile.dataset.exportPlacement === key)!.querySelectorAll('.cap')].map(cap => cap.textContent);
      expect(names('pricing-page:mobile')).toEqual(['Mobile', names('pricing-page:desktop')[1]]);
      expect(names('checkout:mobile')).toHaveLength(1);
      expect(tiles().filter(tile => tile.getAttribute('aria-checked') === 'true')).toHaveLength(1);
      // Said before the press: the draft's images are made on a Machine, the PNGs here.
      expect(editor.container.querySelector('.dce-xnote')?.textContent).toContain('connected Machine');
      await act(async () => tiles().find(tile => tile.dataset.exportPlacement === 'checkout:mobile')!.click());
      expect(editor.container.querySelector('.dce-xlist')?.textContent).toContain('2 PNGs · 2 sizes');
      const action = (label: string) => [...editor.container.querySelectorAll<HTMLButtonElement>('.dce-xacts button')]
        .find(button => button.textContent === label)!;
      await act(async () => action('Download PNGs').click());
      await vi.waitFor(() => expect(saved).toEqual(['pricing-2-images.zip']));
      expect(sizes.slice(-2)).toEqual(['desktop', 'mobile'].map(id => {
        const { width, height } = work.viewports.find(viewport => viewport.id === id)!;
        return [width, height];
      }));
      await act(async () => action('Open in Social Composer').click());
      expect(sendToSocial).toHaveBeenCalledWith([
        expect.objectContaining({ frameId: 'pricing-page', viewportId: 'desktop' }),
        expect.objectContaining({ frameId: 'checkout', viewportId: 'mobile' }),
      ]);
    } finally {
      await new Promise((resolve) => setTimeout(resolve, 0));
      URL.createObjectURL = urls.create;
      URL.revokeObjectURL = urls.revoke;
      click.mockRestore();
      context.mockRestore();
      toBlob.mockRestore();
      if (!hadDecode) delete image.decode;
      await editor.unmount();
    }
  });

  it('opens inline text editing when pointer capture retargets the double-click to the canvas', async () => {
    const work = createPricingWork();
    const editor = await mount({ work, chrome: 'studio' });
    const viewport = editor.container.querySelector('[aria-label="Design canvas"]')!;
    const layerId = layerIdByName(work, 'pricing-page', 'Start a Team');
    const node = [...viewport.querySelectorAll('[data-dce-placement]')]
      .map(host => host.shadowRoot?.querySelector(`[data-sc-layer="${layerId}"]`)).find(Boolean)!;
    // A trusted double-click: each press lands on the layer, the gesture captures the pointer, and the browser then
    // dispatches the dblclick at the capture target (the canvas), so the layer is no longer in its event path.
    await act(async () => {
      for (let press = 0; press < 2; press += 1) {
        node.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true, cancelable: true, button: 0, buttons: 1, clientX: 40, clientY: 40 }));
        viewport.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, composed: true, cancelable: true, button: 0, clientX: 40, clientY: 40 }));
      }
      viewport.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true, clientX: 40, clientY: 40 }));
    });
    expect(node.getAttribute('contenteditable')).toBe('plaintext-only');
    await editor.unmount();
  });

  it('keeps the keyboard in a text just placed when the press ends', async () => {
    let work = createPricingWork();
    const editor = await mount({ work, chrome: 'studio' });
    const draw = (onEdit: DesignCanvasEditorProps['onEdit']) => editor.root.render(
      <DesignCanvasEditor title="Pricing hero" work={work} chrome="studio" readCode={async () => ''} onEdit={onEdit} />);
    const onEdit = (frameId: string, edits: DesignLayerEditV1[]) => {
      work = editDesignWorkLayers(work, frameId, edits, work.frames[frameId]!.frameRevision + 1).work;
      draw(onEdit);
    };
    await act(async () => draw(onEdit));
    const viewport = editor.container.querySelector<HTMLElement>('[aria-label="Design canvas"]')!;
    const typing = () => [...viewport.querySelectorAll('[data-dce-placement]')]
      .flatMap(host => [...host.shadowRoot?.querySelectorAll('[contenteditable="plaintext-only"]') ?? []]);
    const press = (type: string) => viewport.dispatchEvent(
      new MouseEvent(type, { bubbles: true, composed: true, cancelable: true, button: 0, buttons: 1, clientX: 300, clientY: 300 }));

    await act(async () => editor.button('Text')!.click());
    await act(async () => { press('pointerdown'); });
    expect(typing().map(node => node.textContent)).toEqual(['Text']);
    // The browser moves the keyboard to the canvas unless this mousedown is prevented.
    await act(async () => { if (press('mousedown')) typing()[0]!.dispatchEvent(new FocusEvent('blur')); });
    expect(typing()).toHaveLength(1);
    // The next press on the canvas ends the typing as usual.
    expect(press('mousedown')).toBe(true);
    await editor.unmount();
  });

  it('leaves the keyboard in the comment a press just opened, so typing never runs a tool shortcut', async () => {
    const editor = await mount({ work: createPricingWork(), chrome: 'studio' });
    const viewport = editor.container.querySelector<HTMLElement>('[aria-label="Design canvas"]')!;
    const press = (type: string) => viewport.dispatchEvent(
      new MouseEvent(type, { bubbles: true, composed: true, cancelable: true, button: 0, buttons: 1, clientX: 300, clientY: 300 }));
    await act(async () => key({ key: 'c' }));
    await act(async () => { press('pointerdown'); });
    // The browser moves the keyboard to the canvas unless this mousedown is prevented.
    expect(press('mousedown')).toBe(false);
    await editor.unmount();
  });

  it('Phone: leaves the keyboard in the comment sheet that slides under the press which opened it', async () => {
    const editor = await mount({ work: createPricingWork(), chrome: 'touch' });
    const press = (target: Element, type: string) => target.dispatchEvent(
      new MouseEvent(type, { bubbles: true, composed: true, cancelable: true, button: 0, buttons: 1, clientX: 300, clientY: 300 }));
    try {
      await act(async () => key({ key: 'c' }));
      const canvas = editor.container.querySelector<HTMLElement>('[aria-label="Design canvas"]')!;
      await act(async () => {
        press(canvas, 'pointerdown');
        // A browser shows the sheet and its field before the rest of this press runs, so the canvas may not take the keyboard here.
        expect(document.activeElement).not.toBe(canvas);
      });
      const sheet = editor.container.querySelector('.dce-sheet')!;
      expect(sheet.contains(document.activeElement)).toBe(true);
      expect(press(sheet, 'mousedown')).toBe(false);
      // Only the press that opened it. The next one is an ordinary press.
      expect(press(sheet, 'mousedown')).toBe(true);
    } finally { await editor.unmount(); }
  });

  it('releases the active panel drag when the editor closes', async () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    try {
      const editor = await mount({ work: createPricingWork(), chrome: 'studio' });
      const grip = editor.container.querySelector('.dce-rail [aria-label="Resize panel"]')!;
      await act(async () => grip.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
      const dragListeners = add.mock.calls.filter(([name]) => name.startsWith('pointer'));
      expect(dragListeners.length).toBeGreaterThan(0);
      await editor.unmount();
      expect(dragListeners.filter(([name, callback]) => !remove.mock.calls.some(entry => entry[0] === name && entry[1] === callback))).toHaveLength(0);
    } finally {
      add.mockRestore();
      remove.mockRestore();
    }
  });

  it('Phone: brings a mark clear of the bar that sends it, and Done gives the selected part its actions back', async () => {
    const rect = HTMLElement.prototype.getBoundingClientRect;
    // Layout boundary: the canvas of a Board card on a 390 px phone.
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return this.classList.contains('dce-canvas') ? DOMRect.fromRect({ x: 0, y: 0, width: 322, height: 464 }) : rect.call(this);
    };
    const work = createPricingWork();
    const editor = await mount({ work, chrome: 'touch', onAskAgent: vi.fn(async () => undefined), initialSelection: {
      frameId: 'pricing-page', layerId: layerIdByName(work, 'pricing-page', 'Start a Team'),
    } });
    try {
      await act(async () => editor.button('Draw')!.click());
      const svg = editor.container.querySelector<SVGSVGElement>('svg[aria-label="Markup"]')!;
      Object.defineProperty(svg, 'setPointerCapture', { value: () => {}, configurable: true });
      const before = editor.container.querySelector<HTMLElement>('.dce-world')!.style.transform;
      await act(async () => {
        for (const [type, x, y] of [['pointerdown', 100, 360], ['pointermove', 140, 390], ['pointerup', 140, 390]] as const) {
          const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 });
          Object.defineProperty(event, 'pointerId', { value: 7 }); svg.dispatchEvent(event);
        }
      });
      const after = editor.container.querySelector<HTMLElement>('.dce-world')!.style.transform;
      const y = (transform: string) => Number(transform.match(/translate3d\([^,]+,\s*(-?[\d.]+)px/)![1]);
      // The mark ended at 390; the bar over the tools takes the lower 212.
      expect(390 + y(after) - y(before)).toBeLessThanOrEqual(464 - 212);
      expect(editor.button('Tell the agent')).toBeDefined();
      await act(async () => editor.button('Done')!.click());
      expect(editor.button('Tell the agent')).toBeDefined();
      expect(editor.container.querySelector('.dce-tquick .ask')).not.toBeNull();
      expect(editor.container.querySelector('.dce-markbar')!.classList.contains('raised')).toBe(true);
      // The part's actions came back underneath, so the bar moved up; the mark is still clear of it.
      const done = 390 + y(editor.container.querySelector<HTMLElement>('.dce-world')!.style.transform) - y(before);
      expect(done).toBeLessThanOrEqual(464 - 268);
      expect(done).toBeGreaterThan(110);
    } finally {
      await editor.unmount();
      HTMLElement.prototype.getBoundingClientRect = rect;
    }
  });

  it('Phone: a part kept unchanged says so where it is selected', async () => {
    const work = createPricingWork();
    const layerId = layerIdByName(work, 'pricing-page', 'Start a Team');
    const drawn = async (lock?: 'full') => {
      const layer = work.frames['pricing-page']!.layerTree.nodes[layerId]!;
      if (lock && layer.kind === 'element') layer.attributes['data-design-lock'] = lock;
      const editor = await mount({ work, chrome: 'touch', initialSelection: { frameId: 'pricing-page', layerId } });
      const label = editor.container.querySelector('.dce-selbox em')?.textContent;
      await editor.unmount();
      return label;
    };
    expect(await drawn()).not.toContain('Kept unchanged');
    expect(await drawn('full')).toContain('Kept unchanged');
  });

  it('Phone: Escape leaves the Add effect page, then closes the sheet, and focus goes back to the button that opened the sheet', async () => {
    const work = createPricingWork();
    const editor = await mount({ work, chrome: 'touch', initialSelection: {
      frameId: 'pricing-page', layerId: layerIdByName(work, 'pricing-page', 'Start a Team'),
    } });
    const escape = () => act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    try {
      const opener = editor.button('Style')!;
      await act(async () => { opener.focus(); opener.click(); });
      const sheet = () => editor.container.querySelector<HTMLElement>('.dce-sheet[aria-label="Inspector"]');
      expect(sheet()!.contains(document.activeElement)).toBe(true);
      // The sheet says which layer it changes.
      expect(sheet()!.querySelector('.dce-ih:not([hidden])')?.textContent).toContain('Start a Team');
      const add = sheet()!.querySelector<HTMLButtonElement>('[aria-label="Add effect"]')!;
      await act(async () => { add.focus(); add.click(); });
      expect(sheet()!.querySelector('.dce-fx-page')?.contains(document.activeElement)).toBe(true);
      await escape();
      expect(sheet()!.querySelector('.dce-fx-page')).toBeNull();
      expect(document.activeElement).toBe(sheet()!.querySelector('[aria-label="Add effect"]'));
      expect(sheet()).not.toBeNull();
      await escape();
      expect(sheet()).toBeNull();
      expect(document.activeElement).toBe(opener);
      expect(opener.closest('[hidden]')).toBeNull();
      // One sheet opened from another still leads back to the first opener.
      const more = editor.button('More')!;
      await act(async () => { more.focus(); more.click(); });
      const next = [...editor.container.querySelectorAll<HTMLButtonElement>('.dce-sheet button')].find(button => button.textContent === 'Export / Code');
      if (next) await act(async () => { next.focus(); next.click(); });
      await escape();
      expect(editor.container.querySelector('.dce-sheet')).toBeNull();
      expect(document.activeElement).toBe(more);
    } finally { await editor.unmount(); }
  });

  it('Phone: the Layers sheet replaces the pill and draws 30 pt rows with an eye per row', async () => {
    const work = createPricingWork();
    const editor = await mount({
      work,
      chrome: 'touch',
      initialSelection: {
        frameId: 'pricing-page',
        layerId: layerIdByName(work, 'pricing-page', 'Start a Team'),
      },
    });
    await act(async () => editor.button('Layers')!.click());
    expect(editor.container.querySelector('.dce-tpill')!.closest('[hidden]')).not.toBeNull();
    const sheet = editor.container.querySelector(
      '.dce-sheet[aria-label=Layers]',
    )!;
    expect(sheet.querySelector('.dce-pagepick')?.textContent).toBe('Pricing');
    const rows = [...sheet.querySelectorAll<HTMLElement>('.dce-lr')];
    expect(rows.length).toBeGreaterThan(6);
    expect(rows[1]!.style.top).toBe('30px');
    expect(rows.every((row) => row.querySelector('.eye'))).toBe(true);
    expect(sheet.querySelector('.dce-lr.on')?.textContent).toContain(
      'Start a Team',
    );
    await act(async () => editor.button('Close')!.click());
    expect(editor.container.querySelector('.dce-tpill')!.closest('[hidden]')).toBeNull();
    expect(
      editor.container.querySelector('.dce-tquick')?.textContent,
    ).toContain('Style');
    await editor.unmount();
  });

  it('Phone: the page control in the Layers sheet lists the pages and opens the chosen one', async () => {
    const editor = await mount({ work: createPricingWork(), chrome: 'touch', initialSelection: null });
    try {
      await act(async () => editor.button('Layers')!.click());
      const control = () => editor.container.querySelector<HTMLButtonElement>('.dce-sheet[aria-label=Layers] .dce-pagepick')!;
      const before = control().textContent!;
      await act(async () => control().click());
      const rows = [...document.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]')];
      expect(rows.length).toBeGreaterThan(1);
      expect(rows.filter(row => row.getAttribute('aria-checked') === 'true').map(row => row.textContent)).toEqual([before]);
      const other = rows.find(row => row.textContent !== before)!;
      const title = other.textContent;
      await act(async () => other.click());
      expect(document.querySelector('[role=menuitemradio]')).toBeNull();
      expect(control().textContent).toBe(title);
    } finally { await editor.unmount(); }
  });

  it('Export shows the code scope with no layer selected, as Frame, and takes a selection once there is one', async () => {
    const editor = await mount({ work: createPricingWork(), chrome: 'studio', initialSelection: null });
    const scopes = () => [...editor.container.querySelectorAll<HTMLButtonElement>('[aria-label="Code scope"] button')]
      .map(scope => [scope.textContent, scope.getAttribute('aria-checked'), scope.disabled]);
    try {
      await act(async () => editor.button('Export / Code')!.click());
      expect(scopes()).toEqual([['Selection', 'false', true], ['Frame', 'true', true]]);
      await act(async () => editor.button('Export / Code')!.click());
      await act(async () => [...editor.container.querySelectorAll<HTMLElement>('[role=treeitem]')][1]!.click());
      await act(async () => editor.button('Export / Code')!.click());
      expect(scopes()).toEqual([['Selection', 'true', false], ['Frame', 'false', false]]);
    } finally { await editor.unmount(); }
  });

  it('switches the Inspector export from frame code to Work tokens', async () => {
    const work = createPricingWork();
    const editor = await mount({
      work,
      chrome: 'studio',
      initialSelection: { frameId: 'pricing-page', layerId: layerIdByName(work, 'pricing-page', 'Start a Team') },
      readCode: async (frameId, format) => format === 'tokens-json' ? '{"tokens":{}}' : `<frame id="${frameId}" />`,
    });
    try {
      const codeTab = [...editor.container.querySelectorAll<HTMLButtonElement>('.dce-itabs [role="tab"]')]
        .find(tab => tab.textContent === 'Code')!;
      expect(codeTab.disabled).toBe(false);
      await act(async () => codeTab.click());
      expect(codeTab.getAttribute('aria-selected')).toBe('true');
      expect(editor.container.querySelector('.dce-code')?.textContent).toBe('<frame id="pricing-page" />');
      await act(async () => editor.container.querySelector<HTMLButtonElement>('button[aria-label="Export format"]')!.click());
      const formats = editor.container.querySelector('[role="menu"][aria-label="Export formats"]')!;
      await act(async () => [...formats.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
        .find(option => option.dataset.format === 'tokens-json')!.click());
      expect(editor.container.querySelector('button[aria-label="Export format"]')?.textContent).toBe('Token JSON');
      expect(editor.container.querySelector('[aria-label="Code facts"]')?.textContent).toBe('design.tokens.json· Whole design · all modes');
      expect(editor.container.querySelector('.dce-code')?.textContent).toBe('{"tokens":{}}');
    } finally {
      await editor.unmount();
    }
  });

  it('Style shows only what the layer sets, reads tokens by name, and each section + reveals the rest', async () => {
    const work = createPricingWork();
    const layerId = layerIdByName(work, 'pricing-page', 'Team card');
    const editor = await mount({ work, chrome: 'studio', initialSelection: { frameId: 'pricing-page', layerId } });
    try {
      const body = () => editor.container.querySelector<HTMLElement>('.dce-ins .dce-ibody')!;
      const field = (lead: string) => [...body().querySelectorAll<HTMLElement>('.dce-f')]
        .find((candidate) => (candidate.querySelector('i')?.textContent ?? '') === lead);
      // At rest every value field carries a value: unset properties wait behind their section's +.
      expect([...body().querySelectorAll<HTMLInputElement>('.dce-f input')].filter((input) => input.value === '')).toEqual([]);
      for (const unset of ['Gradient', 'Blend', 'Rotate', 'Filter', 'Backdrop', 'Stroke']) expect(field(unset)).toBeUndefined();
      // Sizing reads as a mode: the card grows along its row, and its height hugs its content.
      expect(body().querySelector('button[aria-label="Width sizing"]')!.closest('.dce-size')!.classList.contains('fill')).toBe(true);
      expect(body().querySelector('button[aria-label="Height sizing"]')!.closest('.dce-size')!.classList.contains('hug')).toBe(true);
      // A bound fill reads by its token name beside its swatch on the Fill row.
      const fill = body().querySelector<HTMLButtonElement>('button[aria-label^="Fill"]')!;
      expect(fill.textContent).toBe('--card');
      expect(fill.querySelector<HTMLElement>('.sw')!.style.background).not.toBe('');
      // Choosing Hug pins the width to its content and stops the row from growing it.
      await act(async () => body().querySelector<HTMLButtonElement>('button[aria-label="Width sizing"]')!.click());
      await act(async () => [...body().querySelectorAll<HTMLButtonElement>('[role="menu"][aria-label="Width sizing options"] [role="menuitemradio"]')]
        .find(option => option.textContent === 'Hug')!.click());
      expect(editor.onEdit).toHaveBeenLastCalledWith('pricing-page', [{ op: 'set_styles', nodeId: layerId, styles: { width: 'fit-content', 'flex-grow': '0' } }]);
      // Effects are controls, not CSS text: rotation is a slider and every effect comes from one Add effect menu.
      expect(body().querySelector('input[type="range"][aria-label="Angle"]')).not.toBeNull();
      expect(editor.button('Add effect')).toBeDefined();
      for (const replaced of ['Rotate', 'Filter', 'Backdrop', 'Shadow']) expect(field(replaced)).toBeUndefined();
      // Blend is an effect (Effects owns it), with the layer's opacity beside it.
      expect(field('Blend')).toBeUndefined();
      expect(editor.button('Add fill property')).toBeUndefined();
      expect(body().querySelector<HTMLInputElement>('input[aria-label="Opacity"]')?.value).toBe('100');
    } finally {
      await editor.unmount();
    }
  });

  it('Details edits in place: the Inspector docks beside the canvas, the variant row adds frames and zooms, and the header counts your edits', async () => {
    const rect = HTMLElement.prototype.getBoundingClientRect;
    // Layout boundary: a 1000 × 800 canvas so the camera fits at a real zoom.
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return this.classList.contains('dce-canvas') ? DOMRect.fromRect({ x: 0, y: 0, width: 1000, height: 800 }) : rect.call(this);
    };
    const work = createPricingHeroResult();
    const onCreateFrame = vi.fn();
    const editor = await mount({
      work, chrome: 'details', showLevels: true, focusNodeId: 'hero', onCreateFrame,
      initialSelection: { frameId: 'f2', layerId: layerIdByName(work, 'f2', 'PlanCard') },
    });
    try {
      // The Inspector is a column in flow beside the canvas, not a card floating over it.
      const inspector = editor.container.querySelector('.dce-ins')!;
      expect(inspector.closest('.dce-dcol')?.parentElement?.classList.contains('dce-main')).toBe(true);
      expect(inspector.closest('.dce-canvas')).toBeNull();
      // The variant row carries zoom and Add frame.
      const zoom = editor.container.querySelector('.dce-levels .dce-zoomctl [aria-label^="Zoom level"]')!;
      expect(zoom.textContent).toMatch(/^\d+%$/u);
      const before = Number.parseInt(zoom.textContent!, 10);
      await act(async () => editor.button('Zoom in')!.click());
      expect(Number.parseInt(zoom.textContent!, 10)).toBeGreaterThan(before);
      await act(async () => editor.button('Add frame')!.click());
      await act(async () => editor.button('New frame')!.click());
      expect(onCreateFrame).toHaveBeenCalledTimes(1);
      // Your edits appear in the header once you change something.
      const head = () => editor.container.querySelector('.dce-dhead')!.textContent;
      expect(head()).not.toContain('Your edits');
      await act(async () => editor.button('Horizontal')!.click());
      expect(head()).toContain('Your edits · 1 change');
    } finally {
      await editor.unmount();
      HTMLElement.prototype.getBoundingClientRect = rect;
    }
  });

  it('Edit CSS turns edited lines into one style patch, removing the lines that were deleted', () => {
    expect(
      parseDesignCssLines(
        'transform: translate(0px, 4px);\nfilter: blur(4px)',
        [
          { property: 'transform', value: 'translate(0px, 4px)' },
          { property: 'z-index', value: '2' },
        ],
      ),
    ).toEqual([{ 'z-index': null, filter: 'blur(4px)' }]);
  });

  it.each(['display:-webkit-box;display:flex;color:blue', 'color: /* brand */blue'])(
    'keeps lossy Edit CSS input open until corrected (%s)', async css => {
      const frameId = 'pricing-page';
      let work = createPricingWork();
      const layerId = layerIdByName(work, frameId, 'Start a Team');
      const open = () => mount({ work, chrome: 'studio', initialSelection: { frameId, layerId }, onEdit: (id, operations) => {
        work = editDesignWorkLayers(work, id, operations, work.frames[id]!.frameRevision + 1).work;
      } });
      const before = work;
      const editor = await open();
      try {
        await act(async () => editor.button('Edit CSS')!.click());
        const input = editor.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="CSS"]')!;
        const apply = async (value: string) => {
          await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value);
            input.dispatchEvent(new Event('input', { bubbles: true }));
          });
          await act(async () => editor.button('Apply')!.click());
        };
        await apply(css);
        expect(work).toBe(before);
        expect(input.isConnected).toBe(true);
        expect(input.value).toBe(css);
        expect(input.getAttribute('aria-invalid')).toBe('true');
        await apply('color:blue');
        expect(input.isConnected).toBe(false);
      } finally {
        await editor.unmount();
      }
      const reopened = await open();
      try {
        await act(async () => reopened.button('Edit CSS')!.click());
        const input = reopened.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="CSS"]')!;
        expect(input.value).toBe('color: blue;');
      } finally {
        await reopened.unmount();
      }
    },
  );

  it('reopens a layer with blank Blend as Normal and can change it again', async () => {
    const frameId = 'pricing-page';
    const initial = createPricingWork();
    const layerId = layerIdByName(initial, frameId, 'Start a Team');
    let work = initial;
    const onEdit = (id: string, operations: DesignLayerEditV1[]) => {
      work = editDesignWorkLayers(work, id, operations, work.frames[id]!.frameRevision + 1).work;
    };
    const open = () => mount({ work, chrome: 'studio', initialSelection: { frameId, layerId }, onEdit });
    const editor = await open();
    try {
      await act(async () => editor.button('Edit CSS')!.click());
      const input = editor.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="CSS"]')!;
      await act(async () => {
        const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
        setValue.call(input, `${input.value}
mix-blend-mode: ;`);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => editor.button('Apply')!.click());
    } finally {
      await editor.unmount();
    }
    const node = work.frames[frameId]!.layerTree.nodes[layerId]!;
    if (node.kind !== 'element') throw new Error('Expected styled layer');
    expect(node.styles['mix-blend-mode']).toBe('');

    const reopened = await open();
    try {
      const blend = reopened.button('Blend mode')!;
      expect(blend.textContent).toContain('Normal');
      await act(async () => blend.click());
      const options = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
      expect(options.find(option => option.textContent === 'Normal')?.getAttribute('aria-checked')).toBe('true');
      await act(async () => options.find(option => option.textContent === 'Multiply')!.click());
      const edited = work.frames[frameId]!.layerTree.nodes[layerId]!;
      if (edited.kind !== 'element') throw new Error('Expected styled layer');
      expect(edited.styles['mix-blend-mode']).toBe('multiply');
      expect(reopened.button('Edit CSS')).toBeDefined();
    } finally {
      await reopened.unmount();
    }
  });

  it('applies a CSS declaration reorder and restores the original cascade on Undo', async () => {
    const frameId = 'pricing-page';
    const original = createPricingWork();
    const layerId = layerIdByName(original, frameId, 'Start a Team');
    const before = editDesignWorkLayers(original, frameId, [
      { op: 'set_styles', nodeId: layerId, styles: { margin: '0', 'margin-top': '8px' } },
    ], original.frames[frameId]!.frameRevision + 1).work;
    let current = before;
    let inverse: DesignLayerEditV1[] = [];
    const editor = await mount({
      work: before, chrome: 'studio', initialSelection: { frameId, layerId },
      onEdit: (id, operations) => {
        const result = editDesignWorkLayers(current, id, operations, current.frames[id]!.frameRevision + 1);
        current = result.work;
        inverse = result.inverse;
      },
    });
    try {
      await act(async () => editor.button('Edit CSS')!.click());
      const input = editor.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="CSS"]')!;
      const old = 'margin: 0;\nmargin-top: 8px;';
      expect(input.value).toContain(old);
      await act(async () => {
        const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
        setValue.call(input, input.value.replace(old, 'margin-top: 8px;\nmargin: 0;'));
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => editor.button('Apply')!.click());
      const styles = (work: DesignWorkV1) => {
        const node = work.frames[frameId]!.layerTree.nodes[layerId]!;
        if (node.kind !== 'element') throw new Error('Expected styled layer');
        return Object.entries(node.styles);
      };
      expect(styles(current).slice(-2)).toEqual([['margin-top', '8px'], ['margin', '0']]);
      const undone = editDesignWorkLayers(current, frameId, inverse, current.frames[frameId]!.frameRevision + 1).work;
      expect(styles(undone)).toEqual(styles(before));
    } finally {
      await editor.unmount();
    }
  });

  it('leaves a press on the canvas viewport slot to the slot', async () => {
    const onAddViewport = vi.fn();
    const editor = await mount({ work: createPricingWork(), chrome: 'studio', initialSelection: null, onAddViewport });
    try {
      // A captured press sends its click to the canvas instead of the slot.
      const captured = vi.fn();
      Object.defineProperty(editor.container.querySelector('.dce-canvas')!, 'setPointerCapture', { value: captured, configurable: true });
      const slot = editor.container.querySelector<HTMLButtonElement>('.dce-addvp')!;
      await act(async () => studioPointer(slot, 'pointerdown', 20, 20));
      expect(captured).not.toHaveBeenCalled();
      await act(async () => slot.click());
      expect(onAddViewport).toHaveBeenCalledTimes(1);
    } finally {
      await editor.unmount();
    }
  });

  it('a fresh work can make its first page, frame and viewport from the canvas', async () => {
    const work = createPricingWork();
    const onCreateFrame = vi.fn();
    const onAddViewport = vi.fn();
    const onCreatePage = vi.fn();
    const editor = await mount({ work, chrome: 'studio', initialSelection: null, onCreateFrame, onAddViewport, onCreatePage });
    await act(async () => editor.button('Frame')!.click());
    await act(async () => editor.button('New frame')!.click());
    expect(onCreateFrame).toHaveBeenCalledWith('pricing');
    await act(async () => editor.button('Frame')!.click());
    await act(async () => [...editor.container.querySelectorAll<HTMLButtonElement>('.dce-menu .dce-mi')].find((item) => item.textContent?.includes('Add viewport'))!.click());
    expect(onAddViewport).toHaveBeenLastCalledWith(expect.objectContaining({ width: 768 }));
    await act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-addvp')!.click());
    expect(onAddViewport).toHaveBeenCalledTimes(2);
    await act(async () => editor.button('New page')!.click());
    expect(onCreatePage).toHaveBeenCalledTimes(1);
    await editor.unmount();

    const empty = await mount({ work: { ...work, roots: [], nodes: {}, frames: {} }, chrome: 'studio', initialSelection: null, onCreateFrame });
    await act(async () => [...empty.container.querySelectorAll<HTMLButtonElement>('.dce-canvas-empty button')][0]!.click());
    expect(onCreateFrame).toHaveBeenLastCalledWith(null);
    await empty.unmount();
  });

  it('Details counts one screen as one screen, and opens on the app’s dark mode', async () => {
    const work = createPricingHeroResult();
    const editor = await mount({ work, chrome: 'details', showLevels: true, focusNodeId: 'hero', appearance: 'dark' });
    expect(editor.container.querySelector('.dce-dhead .facts span')?.textContent).toMatch(/^1 screen\b/u);
    const dark = work.themeModes.find((mode) => mode.kind === 'dark')!;
    expect(editor.container.querySelector('.dce-dhead [role=radio][aria-checked=true]')?.getAttribute('aria-label')).toBe(dark.name);
    await editor.unmount();
  });

  it('tells only the people who can change a Work how an empty token list gets its tokens', async () => {
    const work = createPricingWork();
    work.themeModes = [];
    const reads = async (props: Partial<Parameters<typeof mount>[0]>) => {
      const editor = await mount({ work, chrome: 'studio', initialSelection: null, ...props });
      await act(async () => editor.button('Tokens')!.click());
      const text = editor.container.querySelector('.dce-ibody .dce-none')?.textContent;
      await editor.unmount();
      return text;
    };
    expect(await reads({ canEdit: false })).toBe('This design has no tokens yet.');
    expect(await reads({ canEdit: true })).toContain('Ask the agent');
  });

  it('redraws a resized viewport in place and preserves the other viewport size', async () => {
    const work = createPricingWork();
    const editor = await mount({ work, chrome: 'studio' });
    const frameRoot = (width: number) => [...editor.container.querySelectorAll<HTMLElement>('[data-dce-placement]')]
      .map(host => host.shadowRoot?.querySelector<HTMLElement>('[data-sc-frame]'))
      .find(root => root?.style.width === `${width}px`);
    try {
      const desktop = frameRoot(1440);
      const mobile = frameRoot(390);
      expect(desktop).toBeDefined();
      expect(mobile).toBeDefined();
      const resized = { ...work, viewports: work.viewports.map(view => view.id === 'desktop' ? { ...view, width: 1200 } : view) };
      await act(async () => editor.root.render(
        <Profiler id="Design canvas" onRender={editor.commits}><DesignCanvasEditor
          title="Pricing hero" chrome="studio" work={resized} onEdit={editor.onEdit} readCode={async () => ''}
        /></Profiler>,
      ));
      expect(frameRoot(1200)).toBe(desktop);
      expect(frameRoot(390)).toBe(mobile);
      expect(frameRoot(1440)).toBeUndefined();
    } finally {
      await editor.unmount();
    }
  });

  it('refreshes the selection and Inspector when document fonts finish loading', async () => {
    const work = createPricingWork();
    const frameId = 'pricing-page';
    const layerId = layerIdByName(work, frameId, 'Headline');
    const fonts = new EventTarget();
    const original = Object.getOwnPropertyDescriptor(document, 'fonts');
    Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
    const editor = await mount({ work, chrome: 'studio', initialSelection: { frameId, layerId } });
    try {
      await zoomToActualSize(editor.container);
      const host = [...editor.container.querySelectorAll('[data-dce-placement]')]
        .map(host => host.shadowRoot?.querySelector(`[data-sc-layer="${layerId}"]`)).find(Boolean)!;
      const bounds = vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(new DOMRect(30, 30, 90, 30));
      const selection = editor.container.querySelector('.dce-selbox:not(.twin) em')!;
      const width = editor.container.querySelector('[data-dce-resolved="width"]')!;
      await act(async () => host.dispatchEvent(new Event('load')));
      expect(selection.textContent).toBe('90 × 30');
      expect(width.textContent).toBe('90');
      bounds.mockReturnValue(new DOMRect(30, 30, 140, 45));
      await act(async () => fonts.dispatchEvent(new Event('loadingdone')));
      expect(selection.textContent).toBe('140 × 45');
      expect(width.textContent).toBe('140');
    } finally {
      await editor.unmount();
      if (original) Object.defineProperty(document, 'fonts', original);
      else Reflect.deleteProperty(document, 'fonts');
    }
  });

  it('Phone tokens: the radius token is a slider that writes once, when the drag ends', async () => {
    const work = createPricingWork();
    const onSetTokens = vi.fn();
    const editor = await mount({ work, chrome: 'touch', initialSelection: null, onSetTokens });
    await act(async () => editor.button('Tokens')!.click());
    await act(async () => editor.button('Grid')!.click());
    const slider = editor.container.querySelector<HTMLInputElement>('.dce-sheet input[type=range]')!;
    expect(slider).not.toBeNull();
    expect(slider.value).toBe('14');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(slider, '16');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(onSetTokens).not.toHaveBeenCalled();
    await act(async () => slider.dispatchEvent(new Event('change', { bubbles: true })));
    expect(onSetTokens).toHaveBeenCalledTimes(1);
    expect(onSetTokens).toHaveBeenCalledWith([{ modeId: 'light', tokens: { '--sc-radius': '16px' } }]);
    await editor.unmount();
  });

  it('Tokens: colour, radius and type tokens preview live on every frame with no React commit, and write once on release', async () => {
    const work = createPricingWork();
    work.themeModes[0]!.tokens = { ...work.themeModes[0]!.tokens, '--sc-font-weight': '500', '--sc-text-size': '1rem' };
    const onSetTokens = vi.fn();
    const editor = await mount({ work, chrome: 'studio', initialSelection: null, onSetTokens });
    const roots = () => [...editor.container.querySelectorAll<HTMLElement>('[data-dce-placement]')]
      .map(host => host.shadowRoot!.querySelector<HTMLElement>('[data-sc-frame]')!);
    const scrub = async (input: HTMLInputElement, value: string) => {
      const before = editor.commits.mock.calls.length;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(editor.commits.mock.calls.length).toBe(before);
    };
    try {
      expect(roots().length).toBeGreaterThan(1);
      await act(async () => [...editor.container.querySelectorAll<HTMLButtonElement>('.dce-toklist [role="option"]')]
        .find(row => row.querySelector('.n')?.textContent === '--primary')!.click());
      const well = editor.container.querySelector<HTMLInputElement>('.dce-tokform input[type="color"]')!;
      expect(well.value).toBe('#2d4a3e');
      await scrub(well, '#112233');
      for (const root of roots()) expect(root.style.getPropertyValue('--sc-primary')).toBe('#112233');
      expect(onSetTokens).not.toHaveBeenCalled();
      expect(editor.container.querySelector<HTMLInputElement>('input[aria-label="Light value"]')!.value).toBe('#112233');
      await act(async () => editor.button('Save token')!.click());
      expect(onSetTokens).toHaveBeenCalledTimes(1);
      expect(onSetTokens).toHaveBeenLastCalledWith([{ modeId: 'light', tokens: { '--sc-primary': '#112233' } }]);

      const slider = (token: string) => editor.container.querySelector<HTMLInputElement>(`input[type="range"][aria-label="${token}"]`)!;
      await scrub(slider('--radius'), '20');
      for (const root of roots()) expect(root.style.getPropertyValue('--sc-radius')).toBe('20px');
      await act(async () => slider('--radius').dispatchEvent(new Event('change', { bubbles: true })));
      expect(onSetTokens).toHaveBeenLastCalledWith([{ modeId: 'light', tokens: { '--sc-radius': '20px' } }]);

      expect(slider('--font-weight').step).toBe('100');
      await scrub(slider('--font-weight'), '700');
      for (const root of roots()) expect(root.style.getPropertyValue('--sc-font-weight')).toBe('700');
      await scrub(slider('--text-size'), '1.25');
      for (const root of roots()) expect(root.style.getPropertyValue('--sc-text-size')).toBe('1.25rem');
      await act(async () => slider('--text-size').dispatchEvent(new Event('change', { bubbles: true })));
      expect(onSetTokens).toHaveBeenCalledTimes(3);
      expect(onSetTokens).toHaveBeenLastCalledWith([{ modeId: 'light', tokens: { '--sc-text-size': '1.25rem' } }]);
    } finally {
      await editor.unmount();
    }
  });

  it('Tokens: a colour’s Light and Dark values are saved as one edit, and leaving the form puts the canvas back', async () => {
    const work = createPricingWork();
    const light = work.themeModes[0]!;
    work.themeModes = [light, { id: 'dark', name: 'Dark', kind: 'dark', tokens: { ...light.tokens, '--sc-primary': '#9fd3b8' } }];
    const onSetTokens = vi.fn();
    const editor = await mount({ work, chrome: 'studio', initialSelection: null, onSetTokens });
    const root = () => editor.container.querySelector<HTMLElement>('[data-dce-placement]')!.shadowRoot!.querySelector<HTMLElement>('[data-sc-frame]')!;
    const row = () => [...editor.container.querySelectorAll<HTMLButtonElement>('.dce-toklist [role="option"]')]
      .find(option => option.querySelector('.n')?.textContent === '--primary')!;
    const value = (name: string) => editor.container.querySelector<HTMLInputElement>(`input[aria-label="${name} value"]`)!;
    const type = (name: string, next: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(value(name), next);
      value(name).dispatchEvent(new Event('input', { bubbles: true }));
    });
    try {
      await act(async () => row().click());
      expect(value('Dark').value).toBe('#9fd3b8');
      expect(editor.container.querySelector('.dce-tokform p')?.textContent).toMatch(/^Used by \d+ layers? on \d+ frames?\. Changing it repaints them\.$/u);
      await type('Light', '#102030');
      expect(root().style.getPropertyValue('--sc-primary')).toBe('#102030');
      await act(async () => editor.button('Cancel')!.click());
      expect(root().style.getPropertyValue('--sc-primary')).toBe('#2D4A3E');
      expect(value('Light')).toBeNull();
      expect(onSetTokens).not.toHaveBeenCalled();

      await act(async () => row().click());
      await type('Light', '#1020');
      await type('Dark', '#10203');
      await act(async () => editor.button('Save token')!.click());
      expect(onSetTokens).not.toHaveBeenCalled();
      expect(value('Dark').getAttribute('aria-invalid')).toBe('true');
      await type('Light', '#102030');
      await type('Dark', '#a0b0c0');
      await act(async () => editor.button('Save token')!.click());
      expect(onSetTokens).toHaveBeenCalledExactlyOnceWith([
        { modeId: 'light', tokens: { '--sc-primary': '#102030' } },
        { modeId: 'dark', tokens: { '--sc-primary': '#a0b0c0' } },
      ]);
    } finally {
      await editor.unmount();
    }
  });

  it('Tokens: an imported design keeps its own values reachable once it has Dark', async () => {
    const work = createPricingWork();
    work.themeModes = [{ ...work.themeModes[0]!, id: 'figma', name: 'Figma styles', kind: 'custom' },
      { ...work.themeModes[0]!, id: 'dark', name: 'Dark', kind: 'dark' }];
    const editor = await mount({ work, chrome: 'studio', initialSelection: null });
    try {
      const modes = () => [...editor.container.querySelectorAll<HTMLButtonElement>('.dce-toktheme [role="radio"]')];
      expect(modes().map(mode => mode.textContent)).toEqual(['Figma styles', 'Dark']);
      await act(async () => modes()[1]!.click());
      expect(modes()[1]!.getAttribute('aria-checked')).toBe('true');
      await act(async () => modes()[0]!.click());
      expect(modes()[0]!.getAttribute('aria-checked')).toBe('true');
    } finally {
      await editor.unmount();
    }
  });

  it('Tokens: an OKLCH colour scrubs its lightness, chroma and hue live and writes the whole colour once', async () => {
    const work = createPricingWork();
    work.themeModes[0]!.tokens = { ...work.themeModes[0]!.tokens, '--sc-primary': 'oklch(0.62 0.14 152)' };
    const onSetTokens = vi.fn();
    const editor = await mount({ work, chrome: 'studio', initialSelection: null, onSetTokens });
    try {
      await act(async () => [...editor.container.querySelectorAll<HTMLButtonElement>('.dce-toklist [role="option"]')]
        .find(row => row.querySelector('.n')?.textContent === '--primary')!.click());
      const lightness = editor.container.querySelector<HTMLInputElement>('.dce-tokform input[type="range"][aria-label="Lightness"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(lightness, '0.5');
        lightness.dispatchEvent(new Event('input', { bubbles: true }));
      });
      const root = editor.container.querySelector<HTMLElement>('[data-dce-placement]')!.shadowRoot!.querySelector<HTMLElement>('[data-sc-frame]')!;
      expect(root.style.getPropertyValue('--sc-primary')).toBe('oklch(0.5 0.14 152)');
      expect(onSetTokens).not.toHaveBeenCalled();
      await act(async () => lightness.dispatchEvent(new Event('change', { bubbles: true })));
      expect(onSetTokens).not.toHaveBeenCalled();
      await act(async () => editor.button('Save token')!.click());
      expect(onSetTokens).toHaveBeenCalledExactlyOnceWith([{ modeId: 'light', tokens: { '--sc-primary': 'oklch(0.5 0.14 152)' } }]);
    } finally {
      await editor.unmount();
    }
  });

  it('downloads code and the 2× raster export matrix from Studio without a Machine', async () => {
    const work = createPricingWork();
    work.frames['pricing-page']!.styles['background-color'] = '#102030';
    work.frames.checkout!.styles['background-color'] = '#203040';
    work.frames.welcome!.styles['background-color'] = '#304050';
    work.frames.connect!.styles['background-color'] = '#405060';
    const frame = work.frames['pricing-page']!;
    frame.layerTree = importDesignHtml('<div style="mask-image:url(#fade)">Selected artwork</div><div>Sibling artwork</div>'
      + '<svg width="0" height="0"><defs><mask id="fade"><rect width="100" height="100" fill="white"></rect></mask></defs></svg>');
    const readCode = vi.fn<DesignCanvasEditorProps['readCode']>(async (_frameId, format, _modeId, _viewportId, nodeId) => {
      const frameFormat = DESIGN_CODE_EXPORT_FORMATS.find(value => value === format);
      return frameFormat ? exportDesignCode(frameFormat, { frame, tokens: {}, viewport: { width: 1440, height: 900 }, nodeId }).code
        : `code:${format}`;
    });
    const editor = await mount({ work, chrome: 'studio', readCode,
      initialSelection: { frameId: 'pricing-page', layerId: frame.layerTree.roots[0] } });
    const saved: { name: string; blob: Blob }[] = [];
    let pending: Blob | undefined;
    // jsdom has no object URLs: the browser's download boundary is stood in for, and the saved bytes are read back.
    const urls = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
    URL.createObjectURL = (blob: Blob | MediaSource) => { pending = blob as Blob; return 'blob:design'; };
    URL.revokeObjectURL = () => undefined;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push({ name: this.download, blob: pending! });
    });
    try {
      await act(async () => editor.button('Export / Code')!.click());
      const choose = async (name: string) => {
        await act(async () => editor.container.querySelector<HTMLButtonElement>('button[aria-label="Download"]')!.click());
        const menu = editor.container.querySelector('[role="menu"][aria-label="Download files"]')!;
        const option = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
          .find(item => item.textContent?.includes(name));
        expect(option, `Download menu contains ${name}`).toBeDefined();
        await act(async () => option!.click());
      };
      for (const name of ['design.html', 'design.svg', 'tokens.css', 'DESIGN.md']) await choose(name);
      expect(saved.map(file => file.name)).toEqual(['design.html', 'design.svg', 'tokens.css', 'DESIGN.md']);
      expect(saved.map(file => file.blob.type)).toEqual(['text/html', 'image/svg+xml', 'text/css', 'text/markdown']);
      const codeText = (blob: Blob) => new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsText(blob);
      });
      for (const { blob } of saved.slice(0, 2)) {
        const code = await codeText(blob);
        expect(code).toContain('Selected artwork');
        expect(code).not.toContain('Sibling artwork');
        const mask = /url\(#([\w-]+)\)/u.exec(code)?.[1];
        expect(mask).toBeDefined();
        expect(code).toContain(`<mask id="${mask}"`);
      }
      expect(await codeText(saved[2]!.blob)).toBe('code:css-tokens');
      expect(await codeText(saved[3]!.blob)).toBe('code:design-md');
      await act(async () => editor.container.querySelector<HTMLButtonElement>('[aria-label="Code scope"] button:nth-child(2)')!.click());
      for (const name of ['design.html', 'design.svg']) {
        await choose(name);
        const code = await codeText(saved.at(-1)!.blob);
        expect(code).toContain('Selected artwork');
        expect(code).toContain('Sibling artwork');
      }
      expect(editor.container.querySelectorAll('select, dialog')).toHaveLength(0);

      // jsdom supplies neither a browser image decoder nor a 2D canvas. Each stand-in canvas remembers the SVG it drew, and
      // its encoded bytes name the canvas size and whether the frame background was drawn.
      const drawn = vi.fn<(image: HTMLImageElement, x: number, y: number, width: number, height: number) => void>();
      const qualityUsed = vi.fn<(quality?: number) => void>();
      const image = HTMLImageElement.prototype as { decode?: () => Promise<void> };
      const hadDecode = 'decode' in image;
      if (!hadDecode) image.decode = async () => undefined;
      const drewOn = new WeakMap<HTMLCanvasElement, string>();
      const papered = new WeakSet<HTMLCanvasElement>();
      let onPaper = false;
      const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
        .mockImplementation(function (this: HTMLCanvasElement) {
          const canvas = this;
          return { fillRect: () => { papered.add(canvas); }, drawImage: (source: HTMLImageElement, x: number, y: number, width: number, height: number) => {
            drewOn.set(canvas, decodeURIComponent(source.src));
            drawn(source, x, y, width, height);
          } } as unknown as CanvasRenderingContext2D;
        });
      const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob')
        .mockImplementation(function (this: HTMLCanvasElement, done, type, quality) {
          if (type === 'image/jpeg') qualityUsed(quality);
          const svg = drewOn.get(this) ?? '';
          onPaper = papered.has(this);
          const background = ['#102030', '#203040', '#304050', '#405060'].find(color => svg.includes(color)) ?? 'clear';
          const bytes = new TextEncoder().encode(`${this.width}×${this.height} ${background}`);
          done(Object.assign(new Blob([bytes], { type }), { arrayBuffer: async () => bytes.buffer }));
        });
      const readSaved = (blob: Blob) => new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = reject;
        reader.readAsArrayBuffer(blob);
      });
      const radio = (group: string, label: string) => [...editor.container
        .querySelectorAll<HTMLButtonElement>(`[role="radiogroup"][aria-label="${group}"] [role="radio"]`)]
        .find(option => option.textContent === label)!;
      const pick = async (group: string, label: string) => {
        expect(radio(group, label), `${group} offers ${label}`).toBeDefined();
        await act(async () => radio(group, label).click());
      };
      const download = async (label: string, name: string, type: string) => {
        const button = [...editor.container.querySelectorAll<HTMLButtonElement>('.dce-xacts button')]
          .find(candidate => candidate.textContent === label);
        expect(button, label).toBeDefined();
        await act(async () => button!.click());
        await vi.waitFor(() => expect(saved.at(-1)).toMatchObject({ name, blob: { type } }));
        return saved.at(-1)!.blob;
      };
      const text = async (blob: Blob) => new TextDecoder().decode(await readSaved(blob));
      try {
        const codeReads = readCode.mock.calls.length;
        await act(async () => editor.button('Image')!.click());
        expect(radio('Image format', 'PNG').getAttribute('aria-checked')).toBe('true');
        expect(radio('Image format', 'PDF')).toBeUndefined();
        // At rest the pane shows the file it saves: the encoded 2× PNG of the shown frame, its name, size and bytes.
        await vi.waitFor(() => expect(editor.container.querySelector('img[alt="Export preview"]')?.getAttribute('src')).toBe(`data:image/png;base64,${btoa('2880×1800 #102030'.replace('×', '\u00c3\u0097'))}`));
        const facts = () => editor.container.querySelector('[data-export-facts]')?.textContent;
        expect(facts()).toBe(`pricing.png · 1 image · 2880 × 1800 · ${new TextEncoder().encode('2880×1800 #102030').length} B`);
        // Download saves the bytes already shown instead of encoding the frame a second time.
        expect(toBlob).toHaveBeenCalledTimes(1);
        expect(await text(await download('Download PNG', 'pricing.png', 'image/png'))).toBe('2880×1800 #102030');
        expect(toBlob).toHaveBeenCalledTimes(1);
        // The frame keeps its white paper in the file; only the switch below takes it away.
        expect(onPaper).toBe(true);

        await pick('Image format', 'JPEG');
        expect(await text(await download('Download JPEG', 'pricing.jpg', 'image/jpeg'))).toBe('2880×1800 #102030');
        // Transparency is a PNG choice: the switch is off and says so for JPEG, and on for PNG it drops the background.
        const transparentSwitch = () => editor.container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Transparent background"]')!;
        expect(transparentSwitch().disabled).toBe(true);
        expect(transparentSwitch().closest('.dce-xr')?.textContent).toContain('PNG only');
        await pick('Image format', 'PNG');
        await act(async () => transparentSwitch().click());
        expect(transparentSwitch().getAttribute('aria-checked')).toBe('true');
        await vi.waitFor(() => expect(editor.container.querySelector('.dce-xpv .img.tbg img')).not.toBeNull());
        expect(await text(await download('Download PNG', 'pricing.png', 'image/png'))).toBe('2880×1800 clear');
        expect(onPaper).toBe(false);
        await act(async () => transparentSwitch().click());
        expect(readCode.mock.calls).toHaveLength(codeReads);

        const openSavedArchive = async (blob: Blob) => openZipEntriesV1(new Uint8Array(await readSaved(blob)));
        const encodedBeforeArchive = toBlob.mock.calls.length;
        await pick('Frames to export', 'All sizes');
        // Images differ in size, so an archive states no byte figure and encodes nothing until it is downloaded.
        expect(facts()).toBe('pricing.zip · 2 images · 2 sizes');
        expect(toBlob).toHaveBeenCalledTimes(encodedBeforeArchive);
        const sizes = await openSavedArchive(await download('Download .zip', 'pricing.zip', 'application/zip'));
        try {
          expect(sizes.entries.map(entry => entry.path)).toEqual(work.viewports.map((view, index) => `${index + 1}-${view.id}.png`));
          for (const [index, view] of work.viewports.entries()) {
            expect(new TextDecoder().decode(await sizes.read(`${index + 1}-${view.id}.png`))).toBe(`${view.width * 2}×${view.height * 2} #102030`);
          }
        } finally { await sizes.close(); }
        await pick('Frames to export', 'All frames');
        const allFrames = await openSavedArchive(await download('Download .zip', 'all-frames.zip', 'application/zip'));
        const expected = [
          ['1-pricing-page-desktop.png', '2880×1800 #102030'], ['2-pricing-page-mobile.png', '780×1688 #102030'],
          ['3-checkout-mobile.png', '780×1688 #203040'], ['4-welcome-desktop.png', '2880×1800 #304050'],
          ['5-welcome-mobile.png', '780×1688 #304050'], ['6-connect-desktop.png', '2880×1800 #405060'],
          ['7-connect-mobile.png', '780×1688 #405060'],
        ] as const;
        try {
          expect(allFrames.entries.map(entry => entry.path)).toEqual(expected.map(([path]) => path));
          for (const [path, contents] of expected) expect(new TextDecoder().decode(await allFrames.read(path))).toBe(contents);
        } finally { await allFrames.close(); }

        await pick('Frames to export', 'This size');
        await pick('Image scale', '3×');
        await pick('Image format', 'JPEG');
        const quality = editor.container.querySelector<HTMLInputElement>('input[aria-label="JPEG quality"]');
        expect(quality).not.toBeNull();
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(quality, '65');
          quality!.dispatchEvent(new Event('input', { bubbles: true }));
          quality!.dispatchEvent(new Event('change', { bubbles: true }));
        });
        expect(await text(await download('Download JPEG', 'pricing.jpg', 'image/jpeg'))).toBe('4320×2700 #102030');
        expect(qualityUsed).toHaveBeenLastCalledWith(0.65);
        await vi.waitFor(() => expect(facts()).toBe(`pricing.jpg · 1 image · 4320 × 2700 · ${new TextEncoder().encode('4320×2700 #102030').length} B`));

        // A browser that fails to encode the preview once: the download that then works also brings the preview back.
        toBlob.mockImplementationOnce(done => done(null));
        await pick('Image scale', '1×');
        const pane = () => editor.container.querySelector('.dce-xpv');
        await vi.waitFor(() => expect(pane()?.textContent).toContain('Preview unavailable'));
        expect(facts()).toBe('pricing.jpg · 1 image · 1440 × 900');
        expect(await text(await download('Download JPEG', 'pricing.jpg', 'image/jpeg'))).toBe('1440×900 #102030');
        await vi.waitFor(() => expect(facts()).toBe(`pricing.jpg · 1 image · 1440 × 900 · ${new TextEncoder().encode('1440×900 #102030').length} B`));
        expect(pane()?.textContent).not.toContain('Preview unavailable');
        expect(pane()?.querySelector('img[alt="Export preview"]')).not.toBeNull();
        expect(drawn.mock.calls.every(([, , , width, height]) => work.viewports
          .some(view => [1, 2, 3].some(scale => view.width * scale === width && view.height * scale === height)))).toBe(true);
      } finally {
        if (!hadDecode) delete image.decode;
        context.mockRestore();
        toBlob.mockRestore();
      }
    } finally {
      // Each saved URL is released after its task: let those run before the stand-ins go.
      await new Promise((resolve) => setTimeout(resolve, 0));
      URL.createObjectURL = urls.create;
      URL.revokeObjectURL = urls.revoke;
      click.mockRestore();
      await editor.unmount();
    }
  });

  it('Play previews the flow read-only: a data-design-target press opens that frame, and Escape returns to Select', async () => {
    const work = createPricingWork();
    const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
    const layer = work.frames['pricing-page']!.layerTree.nodes[cta]!;
    if (layer.kind !== 'element') throw new Error('Expected element');
    layer.attributes = { ...layer.attributes, 'data-design-target': 'welcome' };
    const editor = await mount({ work, chrome: 'studio', canEdit: true });
    const frames = () => [...new Set([...editor.container.querySelectorAll<HTMLElement>('[data-dce-placement]')]
      .map(host => host.dataset.dcePlacement!.split(':')[0]))];
    try {
      expect(frames()).toEqual(['pricing-page', 'checkout']);
      await act(async () => editor.button('Play')!.click());
      expect(editor.button('Stop')?.getAttribute('aria-pressed')).toBe('true');
      expect(frames()).toEqual(['pricing-page']);
      expect(editor.container.querySelector('.dce-tools')?.hasAttribute('hidden')).toBe(true);
      // Play is the frame alone: no dotted canvas grid and no editor frame label over it (R6 L-R6-1).
      expect(editor.container.querySelector('.dce-canvas')?.classList.contains('play')).toBe(true);
      expect(editor.container.querySelectorAll('.dce-frl')).toHaveLength(0);
      const target = editor.container.querySelector<HTMLElement>('[data-dce-placement]')!
        .shadowRoot!.querySelector<HTMLElement>(`[data-sc-layer="${cta}"]`)!;
      await act(async () => {
        target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true, buttons: 1, clientX: 5, clientY: 5 }));
        target.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, composed: true, clientX: 5, clientY: 5 }));
        target.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, clientX: 5, clientY: 5 }));
      });
      expect(frames()).toEqual(['welcome']);
      expect(editor.onEdit).not.toHaveBeenCalled();
      expect(editor.container.textContent).toContain('Welcome');
      await act(async () => editor.button('Previous frame')!.click());
      expect(frames()).toEqual(['pricing-page']);
      await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
      expect(editor.button('Play')).toBeDefined();
      expect(frames()).toEqual(['pricing-page', 'checkout']);
      expect(editor.container.querySelector('.dce-canvas')?.classList.contains('play')).toBe(false);
      expect(editor.container.querySelectorAll('.dce-frl').length).toBeGreaterThan(0);
    } finally {
      await editor.unmount();
    }
  });

  it('fits again when a panel unpins over an untouched canvas, and leaves a camera the person moved', async () => {
    const rect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return this.classList.contains('dce-canvas') ? DOMRect.fromRect({ x: 0, y: 0, width: 1000, height: 800 }) : rect.call(this);
    };
    try {
      const editor = await mount({ work: createPricingWork(), chrome: 'studio', initialSelection: null });
      const world = () => editor.container.querySelector<HTMLElement>('.dce-world')!.style.transform;
      const fitted = world();
      expect(fitted).toContain('translate3d');
      // The right rail unpins into a panel over the canvas: an untouched camera fits the frames clear of it.
      await act(async () => editor.button('Unpin panel')!.click());
      await act(async () => [...editor.container.querySelectorAll<HTMLButtonElement>('button')].filter((button) => button.getAttribute('aria-label') === 'Unpin panel').at(-1)!.click());
      const refitted = world();
      expect(refitted).not.toBe(fitted);
      // The person pans; pinning back no longer moves their camera.
      const canvas = editor.container.querySelector<HTMLElement>('.dce-canvas')!;
      await act(async () => { canvas.dispatchEvent(new WheelEvent('wheel', { deltaX: 40, deltaY: 30, bubbles: true, cancelable: true })); });
      const panned = world();
      expect(panned).not.toBe(refitted);
      await act(async () => editor.button('Pin to right rail')!.click());
      expect(world()).toBe(panned);
      await editor.unmount();
    } finally {
      HTMLElement.prototype.getBoundingClientRect = rect;
    }
  });

  it('keeps the original position on a cancelled floating panel drag and settles a released drag', async () => {
    const editor = await mount({ work: createPricingWork(), chrome: 'studio', initialSelection: null });
    try {
      await act(async () => editor.button('Unpin panel')!.click());
      const handle = editor.container.querySelector<HTMLElement>('.dce-flt .bar')!;
      const panel = handle.parentElement!;
      vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ x: 20, y: 30, width: 280, height: 320 }));
      vi.spyOn(panel.parentElement!, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ width: 1000, height: 800 }));
      const originalLeft = panel.style.left;
      const pointer = (type: string, x: number) => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 40, button: 0 });
        Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true } });
        handle.dispatchEvent(event);
      };
      await act(async () => {
        pointer('pointerdown', 30);
        pointer('pointermove', 100);
        pointer('pointercancel', 100);
      });
      expect(panel.style.left).toBe(originalLeft);

      await act(async () => {
        pointer('pointerdown', 30);
        pointer('pointerup', 100);
      });
      expect(panel.style.left).toBe('90px');
    } finally {
      await editor.unmount();
    }
  });
});

function canvasPointer(target: Element, type: string, x: number, y: number, pointerType = 'mouse', pointerId = 1) {
  const event = new MouseEvent(type, { bubbles: true, composed: true, cancelable: true, clientX: x, clientY: y, button: 0,
    buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1 });
  Object.defineProperties(event, { pointerType: { value: pointerType }, pointerId: { value: pointerId } });
  target.dispatchEvent(event);
}

/** One pointer press (down then up) at a viewport point, as the canvas receives it. */
function pressAt(target: Element, x: number, y: number, pointerType = 'mouse') {
  canvasPointer(target, 'pointerdown', x, y, pointerType);
  canvasPointer(target, 'pointerup', x, y, pointerType);
}
function key(init: KeyboardEventInit) {
  document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
}

describe('Studio canvas tools', () => {
  const pressed = (editor: Awaited<ReturnType<typeof mount>>) =>
    editor.container.querySelector('.dce-tools .tb[aria-pressed=true]')?.getAttribute('aria-label');

  it('keeps a posted thread and a new comment on its layer in separate drafts', async () => {
    const work = createPricingWork();
    const frameId = 'pricing-page';
    const layerId = layerIdByName(work, frameId, 'Start a Team');
    const target = { frameId, nodeId: layerId };
    const parent = { messageId: 'message-1' };
    const posted = Promise.withResolvers<{ accepted: true; threadId: string }>();
    const onComment = vi.fn<NonNullable<DesignCanvasEditorProps['onComment']>>()
      .mockReturnValueOnce(posted.promise).mockResolvedValue({ accepted: true });
    const onAskAgent = vi.fn(async () => ({ accepted: true }));
    const saved = new Map<string, Record<string, JsonValue>>();
    const request: NonNullable<DesignCanvasEditorProps['commentDraftDevice']>['request'] = async mutation => {
      if (mutation.operation === 'update') {
        saved.set(mutation.key, { ...saved.get(mutation.key), ...mutation.set });
      }
      return { status: 'ready', value: saved.get(mutation.key) ?? null };
    };
    const editor = await mount({ work, chrome: 'studio', initialSelection: null, initialTool: 'comment',
      initialFeedback: { frameId, layerId, audience: 'discussion' }, onComment, onAskAgent,
      commentDraftDevice: { key: 'pricing-draft', request } });
    onTestFinished(editor.unmount);
    const field = () => editor.container.querySelector<HTMLTextAreaElement>('.dce-thread textarea')!;
    const write = (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), value);
      field().dispatchEvent(new Event('input', { bubbles: true }));
    });
    const recipient = () => editor.container.querySelector('.dce-thread [role=radio][aria-checked=true]')?.textContent;
    await write('Start a new discussion.');
    await act(async () => editor.button('Send')!.click());
    expect(onComment).toHaveBeenCalledExactlyOnceWith(target, 'Start a new discussion.', null, undefined, undefined, expect.any(String));
    await editor.render({ comments: [{ id: 't1', ...target, where: 'Start a Team', resolved: false, parent,
      messages: [{ id: 'message-1', author: { name: 'Jules', initials: 'J', color: '#888', agent: false },
        text: 'Start a new discussion.', at: '10:14' }],
    }] });
    await act(async () => posted.resolve({ accepted: true, threadId: 't1' }));
    await write('A reply still in progress.');
    const pin = () => editor.container.querySelector<HTMLButtonElement>('.dce-pin')!;
    await act(async () => pin().click());
    expect(recipient()).toBe('Comment on design');
    expect(field().value).toBe('A reply still in progress.');
    await act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Close"]')!.click());
    await act(async () => pin().click());
    expect(field().value).toBe('A reply still in progress.');

    const layer = editor.container.querySelector('[data-dce-placement]')!.shadowRoot!
      .querySelector(`[data-sc-layer="${layerId}"]`)!;
    await act(async () => pressAt(layer, 110, 110));
    expect(field().value).toBe('');
    await act(async () => editor.button('Comment on design')!.click());
    await write('A separate new comment.');
    await act(async () => editor.button('Send')!.click());
    expect(onComment).toHaveBeenCalledTimes(2);
    expect(onComment).toHaveBeenLastCalledWith(target, 'A separate new comment.', null, undefined, undefined, expect.any(String));
    expect(onAskAgent).not.toHaveBeenCalled();
  });

  it('Frame: a press on the canvas makes a frame (no page yet: null) and hands back Select', async () => {
    const onCreateFrame = vi.fn(async () => undefined);
    const work = createPricingWork();
    const editor = await mount({ work, chrome: 'studio', initialSelection: null, onCreateFrame });
    const canvas = editor.container.querySelector('.dce-canvas')!;
    await act(async () => editor.button('Frame')!.click());
    expect(pressed(editor)).toBe('Frame');
    await act(async () => pressAt(canvas, 900, 700));
    expect(onCreateFrame).toHaveBeenCalledExactlyOnceWith('pricing');
    expect(pressed(editor)).toBe('Select');
    await editor.unmount();

    const blank = await mount({ work: { ...work, roots: [], nodes: {}, frames: {} }, chrome: 'studio', initialSelection: null, onCreateFrame });
    await act(async () => key({ key: 'f' }));
    await act(async () => pressAt(blank.container.querySelector('.dce-canvas')!, 400, 300));
    expect(onCreateFrame).toHaveBeenLastCalledWith(null);
    expect(pressed(blank)).toBe('Select');
    await blank.unmount();
  });

  it('Text: a press inside a frame inserts an editable text layer where it was pressed, selects it, and hands back Select', async () => {
    const work = createPricingWork();
    const editor = await mount({ work, chrome: 'studio', initialSelection: null });
    await act(async () => editor.button('Text')!.click());
    // Camera {48, 120, 0.28}: viewport (76, 134) is design (100, 50), inside the first Pricing placement.
    await act(async () => pressAt(editor.container.querySelector('.dce-canvas')!, 76, 134));
    expect(editor.onEdit).toHaveBeenCalledOnce();
    const [frameId, operations] = editor.onEdit.mock.calls[0]! as [string, Array<{ op: string; parentId: null; layerTree: { roots: string[]; nodes: Record<string, { kind: string; styles?: Record<string, string>; text?: string }> } }>];
    expect(frameId).toBe('pricing-page');
    expect(operations).toHaveLength(1);
    const [insert] = operations;
    expect(insert).toMatchObject({ op: 'insert_layers', parentId: null });
    const root = insert!.layerTree.nodes[insert!.layerTree.roots[0]!]!;
    expect(root.styles).toMatchObject({ position: 'absolute', left: '100px', top: '50px' });
    expect(Object.values(insert!.layerTree.nodes).some((node) => node.kind === 'text' && node.text === 'Text')).toBe(true);
    expect(pressed(editor)).toBe('Select');
    await editor.unmount();
  });

  it.each(['mouse', 'touch'])('Comment: a %s press on the empty part of a frame comments on the frame as a whole', async (pointerType) => {
    const work = createPricingWork();
    const onComment = vi.fn(async () => ({ accepted: true }));
    const editor = await mount({ work, chrome: pointerType === 'touch' ? 'touch' : 'studio', initialSelection: null, comments: [], onComment });
    try {
      if (pointerType === 'touch') {
        await act(async () => [...editor.container.querySelectorAll<HTMLButtonElement>('.dce-tpill button')]
          .find(button => button.textContent?.trim() === 'Comment')!.click());
      } else {
        await act(async () => key({ key: 'c' }));
      }
      await act(async () => pressAt(editor.container.querySelector('.dce-canvas')!, 76, 134, pointerType));
      const thread = editor.container.querySelector('.dce-thread')!;
      expect(thread).not.toBeNull();
      const field = thread.querySelector('textarea')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'More room here?');
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => editor.button(pointerType === 'touch' ? 'Post comment' : 'Send')!.click());
      expect(onComment).toHaveBeenCalledWith({ frameId: 'pricing-page', nodeId: work.frames['pricing-page']!.layerTree.roots[0] }, 'More room here?', null, undefined, undefined, expect.any(String));
    } finally { await editor.unmount(); }
  });

  it.each(['Text', 'Frame'])('%s places on a touch tap after a pinch, drag and cancellation place nothing', async (tool) => {
    const onCreateFrame = vi.fn(async () => undefined);
    const editor = await mount({ work: createPricingWork(), chrome: 'studio', initialSelection: null, onCreateFrame });
    try {
      const canvas = editor.container.querySelector('.dce-canvas')!;
      const world = canvas.querySelector<HTMLElement>('.dce-world')!;
      const transform = world.style.transform;
      const touch = (type: string, x: number, id = 1) => canvasPointer(canvas, type, x, 134, 'touch', id);
      await act(async () => editor.button(tool)!.click());
      await act(async () => {
        touch('pointerdown', 70);
        touch('pointerdown', 82, 2);
        touch('pointermove', 64);
        touch('pointermove', 88, 2);
        touch('pointerup', 64);
        touch('pointerup', 88, 2);
        touch('pointerdown', 76);
        touch('pointermove', 96);
        touch('pointerup', 96);
        touch('pointerdown', 76);
        touch('pointercancel', 76);
      });
      expect(world.style.transform).not.toBe(transform);
      expect(editor.onEdit).not.toHaveBeenCalled();
      expect(onCreateFrame).not.toHaveBeenCalled();
      expect(pressed(editor)).toBe(tool);

      await act(async () => pressAt(canvas, 76, 134, 'touch'));
      if (tool === 'Text') {
        expect(editor.onEdit).toHaveBeenCalledExactlyOnceWith('pricing-page', [expect.objectContaining({ op: 'insert_layers' })]);
      } else {
        expect(onCreateFrame).toHaveBeenCalledExactlyOnceWith('pricing');
      }
      expect(pressed(editor)).toBe('Select');
    } finally { await editor.unmount(); }
  });

  it('replies in the posted canvas thread even when the comment draft cannot be cleared', async () => {
    const work = createPricingWork();
    const parent = { messageId: 'published-canvas-comment' };
    const discussion = { id: 'new-thread', where: 'Pricing', resolved: false, parent,
      messages: [{ id: 'first', author: { name: 'Pat', initials: 'PA', color: '#446688' }, at: 'now', text: 'More space?' }] };
    const onComment = vi.fn<NonNullable<DesignCanvasEditorProps['onComment']>>();
    type Thread = NonNullable<DesignCanvasEditorProps['comments']>[number];
    type Device = NonNullable<DesignCanvasEditorProps['commentDraftDevice']>;
    const stored = new Map<string, Record<string, JsonValue>>();
    const request: Device['request'] = async input => {
      if (input.operation === 'update') {
        if (input.set.text === '') return { status: 'unavailable', reason: 'storage_unavailable' };
        stored.set(input.key, { ...stored.get(input.key), ...input.set });
      }
      return { status: 'ready', value: stored.get(input.key) ?? null };
    };
    function Editor() {
      const [comments, setComments] = useState<readonly Thread[]>([]);
      onComment.mockImplementation(async (target, _draft, replyTo) => {
        if (replyTo) return { accepted: true };
        setComments([{ ...discussion, ...target }]);
        return { accepted: true, threadId: discussion.id };
      });
      return <DesignCanvasEditor title="Pricing" work={work} chrome="studio" initialSelection={null}
        onEdit={() => {}} readCode={async () => ''} comments={comments}
        commentDraftDevice={{ request, key: 'pricing' }} onComment={onComment} />;
    }
    const editor = await mount({ work, chrome: 'studio' });
    try {
      await act(async () => editor.root.render(<Editor />));
      await act(async () => key({ key: 'c' }));
      await act(async () => pressAt(editor.container.querySelector('.dce-canvas')!, 76, 134));
      const thread = () => editor.container.querySelector('.dce-thread')!;
      const post = async (value: string) => {
        await act(async () => {
          const field = thread().querySelector('textarea')!;
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
          field.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => thread().querySelector<HTMLButtonElement>('.send')!.click());
      };
      await post('More space?');
      expect(thread().querySelector('[role="alert"]')?.textContent).toContain('Not saved');
      expect.soft(thread().textContent).toContain('More space?');
      await post('Above the heading.');
      expect(onComment.mock.lastCall?.slice(1, 3)).toEqual(['Above the heading.', parent]);
    } finally { await editor.unmount(); }
  });

  it.each(['text', 'sticker'] as const)('reopens the companion reply under the thread started by %s', async (firstPost) => {
    const work = createPricingWork();
    const discussion = { id: 'new-thread', where: 'Pricing', resolved: false, parent: null,
      messages: [{ id: 'first', author: { name: 'Pat', initials: 'PA', color: '#446688' }, at: 'now', text: 'More space around the heading?' }] };
    const staged = { kind: 'pack_asset', packId: 'waves', assetId: 'hello', version: '2', label: 'Hello' } as const;
    const sticker = { ...staged, assetId: 'wave', label: 'Wave' } as const;
    const pick = vi.fn<NonNullable<NonNullable<DesignCanvasEditorProps['expressionHost']>['openExpressionPicker']>>()
        .mockResolvedValueOnce({ kind: 'compose', delivery: 'draft', choice: staged })
        .mockResolvedValueOnce({ kind: 'compose', delivery: 'send', choice: sticker });
    const onComment = vi.fn<NonNullable<DesignCanvasEditorProps['onComment']>>();
    type Thread = NonNullable<DesignCanvasEditorProps['comments']>[number];
    type Device = NonNullable<DesignCanvasEditorProps['commentDraftDevice']>;
    const stored = new Map<string, Record<string, JsonValue>>();
    const request: Device['request'] = async (input) => {
      if (input.operation === 'update') stored.set(input.key, { ...stored.get(input.key), ...input.set });
      return { status: 'ready', value: stored.get(input.key) ?? null };
    };
    function Editor() {
      const [comments, setComments] = useState<readonly Thread[]>([]);
      onComment.mockImplementation(async (target) => {
        if (comments.length) return { accepted: true };
        setComments([{ ...discussion, ...target }]);
        return { accepted: true, threadId: discussion.id };
      });
      return <DesignCanvasEditor title="Pricing hero" work={work} chrome="studio" initialSelection={null}
        onEdit={() => {}} readCode={async () => ''} comments={comments} onAskAgent={async () => undefined}
        commentDraftDevice={{ request, key: 'pricing' }} expressionHost={{ openExpressionPicker: pick }}
        onComment={onComment} />;
    }

    const editor = await mount({ work, chrome: 'studio' });
    try {
      await act(async () => editor.root.render(<Editor />));
      const thread = () => editor.container.querySelector('.dce-thread')!;
      const field = () => thread().querySelector('textarea')!;
      const type = (value: string) => act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), value);
        field().dispatchEvent(new Event('input', { bubbles: true }));
      });
      const openFresh = async () => {
        await act(async () => key({ key: 'c' }));
        await act(async () => pressAt(editor.container.querySelector('.dce-canvas')!, 76, 134));
      };
      const close = () => act(async () => thread().querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click());
      await openFresh();
      await act(async () => editor.button('Comment on design')!.click());
      const post = () => act(async () => thread().querySelector<HTMLButtonElement>('.send')!.click());
      const companion = 'Keep the smaller subtitle.';
      if (firstPost === 'text') {
        await type('More space around the heading?');
        await post();
        expect(field().value).toBe('');
        await type(companion);
      } else {
        await type(companion);
        await act(async () => editor.button('Add expression')!.click());
        await act(async () => editor.button('Add expression')!.click());
        expect(onComment.mock.calls[0]?.[1]).toEqual({ text: '', expressions: [{ ...sticker, expressionItemType: 'sticker' }] });
        expect(field().value).toBe(companion);
      }
      await close();
      await act(async () => [...editor.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
        .find(tab => tab.textContent?.startsWith('Comments'))!.click());
      const reopenThread = () => act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-cm')!.click());
      await reopenThread();
      expect(field().value).toBe(companion);
      await act(async () => editor.button('Comment on design')!.click());
      if (firstPost === 'sticker') {
        expect(thread().querySelector('.dce-expr-tray')?.textContent).toContain(staged.label);
      }
      await post();
      expect(onComment.mock.lastCall?.[1]).toEqual(firstPost === 'text' ? companion
        : { text: companion, expressions: [{ ...staged, expressionItemType: 'emoji' }] });
      await close();
      await reopenThread();
      expect(field().value).toBe('');
      await close();
      await openFresh();
      expect(field().value).toBe('');
      await act(async () => editor.button('Comment on design')!.click());
      expect(thread().querySelector('.dce-expr-tray')).toBeNull();
    } finally { await editor.unmount(); }
  });

  it('Text on an empty page makes the first frame with the text already in it', async () => {
    const onCreateFrame = vi.fn(async () => undefined);
    const work = createPricingWork();
    const editor = await mount({ work: { ...work, roots: [], nodes: {}, frames: {} }, chrome: 'studio', initialSelection: null, onCreateFrame });
    await act(async () => key({ key: 't' }));
    await act(async () => pressAt(editor.container.querySelector('.dce-canvas')!, 300, 300));
    expect(onCreateFrame).toHaveBeenCalledOnce();
    const [page, layerTree] = onCreateFrame.mock.calls[0]! as unknown as [string | null, { roots: string[]; nodes: Record<string, { kind: string; text?: string }> }];
    expect(page).toBeNull();
    expect(layerTree.roots).toHaveLength(1);
    expect(Object.values(layerTree.nodes).some((node) => node.kind === 'text' && node.text === 'Text')).toBe(true);
    await editor.unmount();
  });

  it('Pencil: stroke ink and width from the pill, the canvas never steals the stroke, and Escape / Select / Draw / Done put it down', async () => {
    const editor = await mount({ work: createPricingWork(), chrome: 'studio', initialSelection: null });
    const canvas = editor.container.querySelector<HTMLElement>('.dce-canvas')!;
    const canvasCapture = vi.fn();
    Object.defineProperty(canvas, 'setPointerCapture', { value: canvasCapture, configurable: true });
    const pill = () => editor.container.querySelector('[role=toolbar][aria-label=Pencil]');
    expect(pill()).toBeNull();
    await act(async () => editor.button('Draw')!.click());
    expect(pill()).not.toBeNull();
    await act(async () => editor.button('Blue ink')!.click());
    await act(async () => editor.button('Thick stroke')!.click());
    expect(editor.button('Blue ink')!.getAttribute('aria-pressed')).toBe('true');
    const svg = editor.container.querySelector<SVGSVGElement>('svg.dce-markup.on')!;
    Object.defineProperty(svg, 'setPointerCapture', { value: vi.fn(), configurable: true });
    await act(async () => {
      for (const [type, x, y] of [['pointerdown', 100, 100], ['pointermove', 140, 160], ['pointerup', 140, 160]] as const) {
        const event = new MouseEvent(type, { bubbles: true, composed: true, cancelable: true, clientX: x, clientY: y, button: 0 });
        Object.defineProperty(event, 'pointerId', { value: 7 });
        svg.dispatchEvent(event);
      }
    });
    expect(canvasCapture).not.toHaveBeenCalled();
    const mark = editor.container.querySelector('svg.dce-markup path.mark')!;
    expect(mark.getAttribute('stroke')).toBe('#0A84FF');
    expect(Number(mark.getAttribute('stroke-width'))).toBeCloseTo(8 / 0.28);
    // M-R4-2: the numbered pin is a screen-space badge: the stroke follows zoom, the pin keeps its size.
    const screenScale = (element: Element) => {
      let scale = 1;
      for (let node: Element | null = element; node && node.tagName !== 'svg'; node = node.parentElement) {
        for (const [, factor] of (node.getAttribute('transform') ?? '').matchAll(/scale\(([-\d.e]+)/gu)) scale *= Number(factor);
      }
      return scale;
    };
    const pin = () => editor.container.querySelector('svg.dce-markup circle.step')!;
    expect(screenScale(mark)).toBeCloseTo(0.28);
    expect(screenScale(pin())).toBe(1);
    await act(async () => editor.button('Zoom in')!.click());
    await act(async () => editor.button('Zoom in')!.click());
    expect(screenScale(mark)).toBeGreaterThan(0.4);
    expect(screenScale(pin())).toBe(1);

    await act(async () => key({ key: 'Escape' }));
    expect(pressed(editor)).toBe('Select');
    expect(pill()).toBeNull();
    await act(async () => key({ key: 'p' }));
    expect(pressed(editor)).toBe('Draw');
    await act(async () => editor.button('Select')!.click());
    expect(pressed(editor)).toBe('Select');
    await act(async () => editor.button('Draw')!.click());
    await act(async () => editor.button('Draw')!.click());
    expect(pressed(editor)).toBe('Select');
    await act(async () => editor.button('Draw')!.click());
    await act(async () => [...pill()!.querySelectorAll('button')].find((button) => button.textContent === 'Done')!.click());
    expect(pressed(editor)).toBe('Select');
    await editor.unmount();
  });

  it('Zoom: − / + / Fit in the pill, ⌘= / ⌘− / ⌘0, ctrl-wheel and a WebKit pinch zoom the canvas; a wheel over chrome does not', async () => {
    const editor = await mount({ work: createPricingWork(), chrome: 'studio', initialSelection: null });
    const canvas = editor.container.querySelector<HTMLElement>('.dce-canvas')!;
    const readout = () => editor.container.querySelector('.dce-tools [aria-label^="Zoom level"]')!.textContent;
    expect(readout()).toBe('28%');
    await act(async () => editor.button('Zoom in')!.click());
    expect(readout()).toBe('35%');
    await act(async () => editor.button('Zoom out')!.click());
    expect(readout()).toBe('28%');
    await act(async () => key({ key: '=', metaKey: true }));
    expect(readout()).toBe('35%');
    await act(async () => key({ key: '-', ctrlKey: true }));
    expect(readout()).toBe('28%');
    await act(async () => canvas.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -200, bubbles: true, cancelable: true })));
    expect(readout()).not.toBe('28%');
    const afterWheel = readout();
    const pill = editor.container.querySelector('.dce-tools')!;
    await act(async () => pill.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -200, bubbles: true, cancelable: true })));
    expect(readout()).toBe(afterWheel);
    await act(async () => key({ key: '-', ctrlKey: true }));
    const beforePinch = readout();
    await act(async () => {
      canvas.dispatchEvent(new Event('gesturestart', { cancelable: true }));
      const change = new Event('gesturechange', { cancelable: true });
      Object.assign(change, { scale: 2, clientX: 0, clientY: 0 });
      canvas.dispatchEvent(change);
    });
    expect(Number.parseInt(readout()!, 10)).toBeGreaterThan(Number.parseInt(beforePinch!, 10) * 1.9);
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1100, 840));
    await act(async () => key({ key: '0', metaKey: true }));
    const fitted = readout();
    expect(fitted).not.toBe(beforePinch);
    await act(async () => editor.button('Zoom in')!.click());
    await act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-tools [aria-label^="Zoom level"]')!.click());
    await act(async () => [...editor.container.querySelectorAll<HTMLButtonElement>('[role="menu"][aria-label="Zoom"] [role="menuitem"]')]
      .find(item => item.textContent?.includes('Fit'))!.click());
    expect(readout()).toBe(fitted);
    await editor.unmount();
  });

  it('keyboard tool keys switch tools, and Escape puts the tool down before it clears the selection', async () => {
    const editor = await mount({ work: createPricingWork(), chrome: 'studio', initialSelection: null });
    for (const [name, label] of [['f', 'Frame'], ['t', 'Text'], ['p', 'Draw'], ['c', 'Comment'], ['h', 'Hand'], ['v', 'Select']] as const) {
      await act(async () => key({ key: name }));
      expect(pressed(editor)).toBe(label);
    }
    await act(async () => key({ key: 'c' }));
    await act(async () => key({ key: 'Escape' }));
    expect(pressed(editor)).toBe('Select');
    await editor.unmount();
  });

  it('Search: Find opens a field that narrows pages, frames and layers live; Escape clears and closes it', async () => {
    const editor = await mount({ work: createPricingWork(), chrome: 'studio', initialSelection: null });
    const rows = () => [...editor.container.querySelectorAll('[role=treeitem]')].map((row) => row.textContent ?? '');
    const pages = () => [...editor.container.querySelectorAll('.dce-pg .t')].map((page) => page.textContent);
    expect(rows().some((row) => row.startsWith('Pricing ·'))).toBe(true);
    await act(async () => editor.button('Find a layer')!.click());
    const field = editor.container.querySelector<HTMLInputElement>('input[aria-label="Find pages, frames and layers"]')!;
    expect(field).not.toBeNull();
    const type = (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await type('start a team');
    expect(rows().filter((row) => !row.includes('·'))).toEqual(expect.arrayContaining(['Start a Team']));
    expect(rows().every((row) => row.includes('·') || row.toLowerCase().includes('start a team'))).toBe(true);
    expect(pages()).toEqual([]);
    await type('onboard');
    expect(pages()).toEqual(['Onboarding']);
    await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(editor.container.querySelector('input[aria-label="Find pages, frames and layers"]')).toBeNull();
    expect(pages()).toEqual(['Pricing', 'Onboarding', 'Components']);
    expect(rows().some((row) => row.startsWith('Pricing ·'))).toBe(true);
    await editor.unmount();
  });

  it('shares from a selected layer on phone without passing a click event as its anchor', async () => {
    const work = createPricingWork();
    const onSelect = vi.fn();
    const editor = await mount({ work, chrome: 'touch', initialSelection: { frameId: 'pricing-page', layerId: layerIdByName(work, 'pricing-page', 'Start a Team') },
      share: [{ id: 'work', label: 'Share Work', description: 'Invite people', icon: 'users', onSelect }] });
    await act(async () => editor.button('Share')!.click());
    expect(onSelect).toHaveBeenCalledWith();
    await editor.unmount();
  });

  it('Share: several ways to share open one styled menu on the Share button, never a native dialog', async () => {
    const work = vi.fn();
    const preview = vi.fn();
    const editor = await mount({ work: createPricingWork(), chrome: 'studio', share: [
      { id: 'work', label: 'Share Work', description: 'Invite people', icon: 'users', onSelect: work },
      { id: 'preview', label: 'Publish frozen preview', description: 'A read-only link', icon: 'link', onSelect: preview },
    ] });
    await act(async () => editor.button('Share')!.click());
    const menu = editor.container.querySelector('[role=menu][aria-label=Share]')!;
    expect(menu).not.toBeNull();
    expect(document.querySelectorAll('dialog')).toHaveLength(0);
    expect([...menu.querySelectorAll('[role=menuitem] b')].map((item) => item.textContent)).toEqual(['Share Work', 'Publish frozen preview']);
    await act(async () => [...menu.querySelectorAll<HTMLButtonElement>('[role=menuitem]')][1]!.click());
    expect(preview).toHaveBeenCalledOnce();
    expect(work).not.toHaveBeenCalled();
    expect(editor.container.querySelector('[role=menu][aria-label=Share]')).toBeNull();
    expect(document.activeElement).toBe(editor.button('Share'));
    await editor.unmount();
  });
});

function studioPointer(target: Element, type: string, x: number, y: number, shiftKey = false) {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
    clientX: x, clientY: y, shiftKey, altKey: true }));
}

it('toggles a shared Canvas/Layers selection and marquee-selects only the frame under the press', async () => {
  const work = createPricingWork();
  const id = 'pricing-page';
  const frame = work.frames[id]!;
  const other = 'other-frame';
  const leaf = layerIdByName(work, id, 'Start a Team');
  const sibling = layerIdByName(work, id, 'Get started');
  for (const layerId of [leaf, sibling]) {
    const node = frame.layerTree.nodes[layerId]!;
    if (node.kind !== 'element') throw new Error('Expected element');
    frame.layerTree.nodes[layerId] = { ...node, children: [] };
  }
  frame.layerTree = { roots: [leaf, sibling], nodes: { [leaf]: frame.layerTree.nodes[leaf]!, [sibling]: frame.layerTree.nodes[sibling]! } };
  work.frames[other] = { ...frame, frameId: other };
  const page = Object.values(work.nodes).find(node => node.children.includes(id))!;
  page.children.push(other);
  work.nodes[other] = { ...work.nodes[id]!, title: 'Other' };
  const editor = await mount({ work, chrome: 'studio', canEdit: true });
  try {
    const places = [...editor.container.querySelectorAll<HTMLElement>('[data-dce-placement]')];
    const [first, second] = [places[0]!, places.find(place => place.dataset.dcePlacement?.includes(other))!];
    const layer = (host: HTMLElement, layerId: string) => host.shadowRoot!.querySelector(`[data-sc-layer="${layerId}"]`)!;
    for (const [host, x] of [[first, 0], [second, 500]] as const) {
      host.getBoundingClientRect = () => new DOMRect(x, 0, 400, 400);
      for (const node of host.shadowRoot!.querySelectorAll('[data-sc-layer]')) node.getBoundingClientRect = () => new DOMRect(x, 300, 10, 10);
      layer(host, leaf).getBoundingClientRect = () => new DOMRect(x + 25, 30, 20, 20);
      layer(host, sibling).getBoundingClientRect = () => new DOMRect(x + 60, 30, 20, 20);
    }
    const click = async (target: Element, shift = false) => act(async () => {
      studioPointer(target, 'pointerdown', 30, 40, shift);
      studioPointer(target, 'pointerup', 30, 40, shift);
    });
    const boxes = () => [...editor.container.querySelectorAll<HTMLElement>('.dce-selbox:not(.twin)')].filter(box => box.style.display === 'block');
    await click(layer(first, leaf));
    await click(layer(first, sibling), true);
    expect(boxes()).toHaveLength(2);
    const leafRow = [...editor.container.querySelectorAll('[role=treeitem]')].find(row => row.textContent?.includes('Start a Team'))!;
    await act(async () => { leafRow.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })); });
    expect(boxes()).toHaveLength(1);
    await act(async () => {
      studioPointer(second, 'pointerdown', 510, 20);
      studioPointer(second, 'pointermove', 590, 75);
      studioPointer(second, 'pointerup', 590, 75);
    });
    expect(boxes()).toHaveLength(2);
    expect(boxes().every(box => parseFloat(box.style.left) > 500)).toBe(true);
    expect([...editor.container.querySelectorAll('[aria-selected=true][role=treeitem]')].map(row => row.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('Start a Team'), expect.stringContaining('Get started')]),
    );
    await act(async () => {
      studioPointer(layer(second, leaf), 'pointerdown', 530, 40);
      studioPointer(second, 'pointermove', 545, 50);
      expect(editor.onEdit).not.toHaveBeenCalled();
      studioPointer(second, 'pointerup', 545, 50);
    });
    expect(editor.onEdit).toHaveBeenCalledExactlyOnceWith(other, [
      expect.objectContaining({ op: 'set_styles', nodeId: leaf }),
      expect.objectContaining({ op: 'set_styles', nodeId: sibling }),
    ]);
  } finally { await editor.unmount(); }
});

it('shows selection handles on a layer promoted above its former parent', async () => {
  const work = createPricingWork();
  const frameId = 'pricing-page';
  const frame = work.frames[frameId]!;
  frame.layerTree = importDesignHtml('<div data-name="Parent"><div data-name="Promoted"></div></div>');
  const child = layerIdByName(work, frameId, 'Promoted');
  const parent = layerIdByName(work, frameId, 'Parent');
  const editor = await mount({ work, chrome: 'studio', canEdit: true });
  try {
    const changed = editDesignWorkLayers(work, frameId, [
      { op: 'move', nodeId: child, parentId: null },
      { op: 'move', nodeId: parent, parentId: child },
    ], frame.frameRevision + 1).work;
    await act(async () => editor.root.render(
      <Profiler id="Design canvas" onRender={editor.commits}><DesignCanvasEditor title="Pricing" chrome="studio"
        canEdit work={changed} onEdit={editor.onEdit} readCode={async () => ''} /></Profiler>,
    ));
    const host = editor.container.querySelector('[data-dce-placement]')!;
    host.getBoundingClientRect = () => new DOMRect(0, 0, 600, 500);
    const promoted = host.shadowRoot!
      .querySelector(`[data-sc-layer="${child}"]`)!;
    promoted.getBoundingClientRect = () => new DOMRect(100, 100, 200, 120);
    const row = [...editor.container.querySelectorAll<HTMLElement>('[role=treeitem]')]
      .find(item => item.querySelector('.t')?.textContent === 'Promoted')!;
    await act(async () => row.click());
    expect(editor.container.querySelector<HTMLElement>('.dce-selbox:not(.twin)')?.style.display).toBe('block');
    expect(editor.container.querySelector<HTMLElement>('.dce-selbox:not(.twin) [data-design-handle=nw]')).not.toBeNull();
  } finally { await editor.unmount(); }
});

it.each([true, false])('accumulates authored position and anchors NW/SE releases (editable %s)', async (canEdit) => {
  const element = document.createElement('div');
  document.body.append(element);
  containers.push(element);
  const root = createRoot(element);
  const frameId = 'pricing-page';
  let work = createPricingWork();
  const layerId = layerIdByName(work, frameId, 'Start a Team');
  const layer = work.frames[frameId]!.layerTree.nodes[layerId]!;
  if (layer.kind !== 'element') throw new Error('Expected element');
  layer.styles = { position: 'absolute', left: '100px', top: '100px', width: '200px', height: '120px', transform: 'rotate(15deg) scale(1.2)' };
  let version = 1;
  const onEdit = vi.fn((id: string, operations: DesignLayerEditV1[]) => {
    work = editDesignWorkLayers(work, id, operations, ++version).work;
    render();
  });
  const render = () => root.render(<DesignCanvasEditor work={work} title="Studio" chrome="studio" canEdit={canEdit}
    initialSelection={{ frameId, layerId }} onEdit={onEdit} readCode={async () => ''} />);
  const styles = () => {
    const layer = work.frames[frameId]!.layerTree.nodes[layerId]!;
    if (layer.kind !== 'element') throw new Error('Expected element');
    return layer.styles;
  };
  const host = () => element.querySelector<HTMLElement>('[data-dce-placement]')!;
  const node = () => host().shadowRoot!.querySelector<HTMLElement>(`[data-sc-layer="${layerId}"]`)!;
  const gesture = async (target: Element, x: number, y: number, dx: number, dy: number) => {
    node().getBoundingClientRect = () => {
      const current = styles();
      return new DOMRect(parseFloat(current.left!), parseFloat(current.top!), parseFloat(current.width!), parseFloat(current.height!));
    };
    await act(async () => {
      studioPointer(target, 'pointerdown', x, y);
      studioPointer(target, 'pointermove', x + dx, y + dy);
      studioPointer(target, 'pointerup', x + dx, y + dy);
    });
  };
  try {
    await act(async () => render());
    await zoomToActualSize(element);
    await gesture(node(), 110, 110, 10, 15);
    await gesture(node(), 120, 125, 10, 15);
    if (!canEdit) {
      expect(onEdit).not.toHaveBeenCalled();
      expect(element.querySelector('.dce-canvas')?.hasAttribute('data-readonly')).toBe(true);
      return;
    }
    expect(styles()).toMatchObject({ left: '120px', top: '130px', transform: 'rotate(15deg) scale(1.2)' });
    await gesture(element.querySelector('[data-design-handle=nw]')!, 120, 130, 20, 10);
    expect(styles()).toMatchObject({ left: '140px', top: '140px', width: '180px', height: '110px' });
    await gesture(element.querySelector('[data-design-handle=se]')!, 320, 250, 40, 30);
    expect(styles()).toMatchObject({ left: '140px', top: '140px', width: '220px', height: '140px' });
    expect(onEdit).toHaveBeenCalledTimes(4);
  } finally { await act(async () => root.unmount()); }
});

it('draws gradient vector handles on the selected layer and a handle drag lands as one set_styles edit', async () => {
  const element = document.createElement('div');
  document.body.append(element);
  containers.push(element);
  const root = createRoot(element);
  const frameId = 'pricing-page';
  let work = createPricingWork();
  const layerId = layerIdByName(work, frameId, 'Start a Team');
  const layer = work.frames[frameId]!.layerTree.nodes[layerId]!;
  if (layer.kind !== 'element') throw new Error('Expected element');
  layer.styles = { position: 'absolute', left: '100px', top: '100px', width: '200px', height: '120px',
    'background-image': 'linear-gradient(90deg, #000 0%, #fff 100%)' };
  let version = 1;
  const onEdit = vi.fn((id: string, operations: DesignLayerEditV1[]) => {
    work = editDesignWorkLayers(work, id, operations, ++version).work;
    render();
  });
  const render = () => root.render(<DesignCanvasEditor work={work} title="Studio" chrome="studio" canEdit
    initialSelection={{ frameId, layerId }} onEdit={onEdit} readCode={async () => ''} />);
  try {
    await act(async () => render());
    const node = element.querySelector<HTMLElement>('[data-dce-placement]')!.shadowRoot!.querySelector<HTMLElement>(`[data-sc-layer="${layerId}"]`)!;
    node.getBoundingClientRect = () => new DOMRect(100, 100, 200, 120);
    // Switching to 100% repaints the overlay against the measured layout.
    await zoomToActualSize(element);
    const handles = () => [...element.querySelectorAll<HTMLElement>('[data-design-gradient-handle]')];
    expect(handles().map(handle => handle.getAttribute('data-design-gradient-handle'))).toEqual(['start', 'end', 'stop:0', 'stop:1']);
    const end = handles().find(handle => handle.dataset.designGradientHandle === 'end')!;
    await act(async () => {
      studioPointer(end, 'pointerdown', 300, 160);
      for (let step = 1; step <= 20; step += 1) studioPointer(end, 'pointermove', 300 - step * 5, 160 - step * 3);
      expect(onEdit).not.toHaveBeenCalled();
      studioPointer(end, 'pointerup', 200, 100);
    });
    expect(onEdit).toHaveBeenCalledExactlyOnceWith(frameId, [
      { op: 'set_styles', nodeId: layerId, styles: { 'background-image': expect.stringMatching(/^linear-gradient\(59deg, /u) } },
      { op: 'set_attributes', nodeId: layerId, attributes: { 'data-design-gradient': expect.any(String) } },
    ]);
  } finally { await act(async () => root.unmount()); }
});

it.each([['nw', -30, -20, { width: '230px', height: '140px' }], ['se', 30, 20, { width: '230px', height: '140px', right: '10px', bottom: '30px' }]] as const)(
  'keeps the edge across from the %s handle on a layer placed from the right and the bottom', async (handle, dx, dy, styles) => {
    const frameId = 'pricing-page';
    const work = createPricingWork();
    const layerId = layerIdByName(work, frameId, 'Start a Team');
    const layer = work.frames[frameId]!.layerTree.nodes[layerId]!;
    if (layer.kind !== 'element') throw new Error('Expected element');
    layer.styles = { position: 'absolute', right: '40px', bottom: '50px', width: '200px', height: '120px' };
    const onEdit = vi.fn();
    const element = document.createElement('div');
    document.body.append(element);
    const root = createRoot(element);
    const computedStyle = window.getComputedStyle;
    try {
      await act(async () => root.render(<DesignCanvasEditor work={work} title="Studio" chrome="studio" canEdit
        initialSelection={{ frameId, layerId }} onEdit={onEdit} readCode={async () => ''} />));
      const node = element.querySelector<HTMLElement>('[data-dce-placement]')!.shadowRoot!.querySelector<HTMLElement>(`[data-sc-layer="${layerId}"]`)!;
      node.getBoundingClientRect = () => new DOMRect(100, 100, 200, 120);
      // Browser boundary: a used style names every inset in pixels, only the typed map still says which are auto.
      const used: Record<string, string> = { position: 'absolute', left: '100px', top: '100px', right: '40px', bottom: '50px', translate: 'none', rotate: 'none' };
      window.getComputedStyle = ((target: Element, pseudo?: string) => {
        const style = computedStyle.call(window, target, pseudo);
        return target !== node ? style : new Proxy(style, { get: (inner, key) => key === 'getPropertyValue'
          ? (property: string) => used[property] ?? inner.getPropertyValue(property) : Reflect.get(inner, key, inner) });
      }) as typeof window.getComputedStyle;
      Object.assign(node, { computedStyleMap: () => ({ get: (property: string) => property === 'left' || property === 'top' ? 'auto' : used[property] }) });
      await zoomToActualSize(element);
      const grip = element.querySelector<HTMLElement>(`[data-design-handle="${handle}"]`)!;
      await act(async () => {
        studioPointer(grip, 'pointerdown', 200, 160);
        studioPointer(grip, 'pointermove', 200 + dx, 160 + dy);
        studioPointer(grip, 'pointerup', 200 + dx, 160 + dy);
      });
      expect(onEdit).toHaveBeenCalledExactlyOnceWith(frameId, [{ op: 'set_styles', nodeId: layerId, styles }]);
    } finally {
      window.getComputedStyle = computedStyle;
      await act(async () => root.unmount());
      element.remove();
    }
  });

it('keeps gradient handles where they were left after reopening, and yields to newer CSS', async () => {
  const frameId = 'pricing-page';
  let work = createPricingWork();
  const layerId = layerIdByName(work, frameId, 'Start a Team');
  const layer = work.frames[frameId]!.layerTree.nodes[layerId]!;
  if (layer.kind !== 'element') throw new Error('Expected element');
  layer.styles = { position: 'absolute', left: '100px', top: '100px', width: '200px', height: '120px',
    'background-image': 'linear-gradient(90deg, #000 0%, #fff 100%)' };
  let revision = 1;
  const save = (id: string, operations: readonly DesignLayerEditV1[]) => {
    work = editDesignWorkLayers(work, id, operations, ++revision).work;
  };
  const open = async () => {
    work = DesignWorkV1Schema.parse(JSON.parse(JSON.stringify(work)));
    const editor = await mount({ work, chrome: 'studio', canEdit: true, initialSelection: { frameId, layerId }, onEdit: save });
    const shadow = editor.container.querySelector('[data-dce-placement]')!.shadowRoot!;
    shadow.querySelector(`[data-sc-layer="${layerId}"]`)!.getBoundingClientRect = () => new DOMRect(100, 100, 200, 120);
    await zoomToActualSize(editor.container);
    return editor;
  };
  const at = (editor: Awaited<ReturnType<typeof open>>, name: string) => {
    const node = editor.container.querySelector<HTMLElement>(`[data-design-gradient-handle="${name}"]`)!;
    return { node, x: Number.parseFloat(node.style.left), y: Number.parseFloat(node.style.top) };
  };
  const near = (actual: { x: number; y: number }, expected: { x: number; y: number }) => {
    expect(Math.abs(actual.x - expected.x)).toBeLessThan(0.1);
    expect(Math.abs(actual.y - expected.y)).toBeLessThan(0.1);
  };
  let editor = await open();
  try {
    const start = at(editor, 'start');
    // The second drag starts from the reopened handles, off the layer's centre line.
    for (const delta of [{ x: -100, y: -60 }, { x: 40, y: 24 }]) {
      const end = at(editor, 'end');
      const next = { x: end.x + delta.x, y: end.y + delta.y };
      await act(async () => {
        studioPointer(end.node, 'pointerdown', end.x, end.y);
        studioPointer(end.node, 'pointermove', next.x, next.y);
        studioPointer(end.node, 'pointerup', next.x, next.y);
      });
      const saved = work.frames[frameId]!.layerTree.nodes[layerId]!;
      if (saved.kind !== 'element') throw new Error('Expected saved gradient');
      for (const format of DESIGN_CODE_EXPORT_FORMATS) {
        const { code } = exportDesignCode(format, { frame: work.frames[frameId]!, tokens: {}, viewport: { width: 1440, height: 900 } });
        expect(code).toContain(saved.styles['background-image']);
        expect(code).not.toContain('data-design-gradient');
      }
      await editor.unmount();
      editor = await open();
      near(at(editor, 'start'), start);
      near(at(editor, 'end'), next);
      near(at(editor, 'stop:0'), start);
      near(at(editor, 'stop:1'), next);
    }
    save(frameId, [{ op: 'set_styles', nodeId: layerId, styles: { 'background-image': 'linear-gradient(90deg, red 0%, blue 100%)' } }]);
    await editor.unmount();
    editor = await open();
    near(at(editor, 'end'), { x: start.x + 200, y: start.y });
  } finally { await editor.unmount(); }
});

it.each(['mask', 'progressive'] as const)('focuses a %s fade on the canvas alongside a gradient fill and reopens its committed stops', async kind => {
  const frameId = 'pricing-page';
  let work = createPricingWork();
  const layerId = layerIdByName(work, frameId, 'Team card');
  const layer = work.frames[frameId]!.layerTree.nodes[layerId]!;
  if (layer.kind !== 'element') throw new Error('Expected element');
  const mask = 'linear-gradient(180deg, #000 0%, transparent 100%)';
  layer.styles = {
    ...layer.styles,
    'background-image': 'linear-gradient(90deg, #000 0%, #fff 100%)',
    ...(kind === 'mask' ? { 'mask-image': mask, '-webkit-mask-image': mask } : {}),
  };
  const targetId = kind === 'progressive' ? 'test-band' : layerId;
  if (kind === 'progressive') {
    work = editDesignWorkLayers(work, frameId, addDesignProgressiveBlur(work.frames[frameId]!.layerTree, layerId,
      layer.styles, { mode: 'glass', amount: 24, fade: { angle: 180, from: 0, to: 100 } }, () => targetId)!, 2).work;
  }
  const editor = await mount({ work, chrome: 'studio', canEdit: true,
    initialSelection: { frameId, layerId } });
  try {
    const shadow = editor.container.querySelector('[data-dce-placement]')!.shadowRoot!;
    for (const id of new Set([layerId, targetId])) {
      shadow.querySelector(`[data-sc-layer="${id}"]`)!.getBoundingClientRect = () => new DOMRect(100, 100, 200, 120);
    }
    await zoomToActualSize(editor.container);
    const caption = kind === 'mask' ? 'Gradient mask canvas handles' : 'Progressive blur canvas handles';
    await act(async () => editor.button(caption)!.click());
    const handle = editor.container.querySelector<HTMLElement>('[data-design-gradient-handle=end]')!;
    expect(handle.dataset.designGradientKind).toBe(kind);
    expect(handle.dataset.designGradientLayer).toBe(targetId);
    // Click the vector at its midpoint, drag the new stop, then lift. The editor stays out of the preview loop.
    const line = editor.container.querySelector('[data-design-gradient-line].hit')!;
    const before = editor.commits.mock.calls.length;
    await act(async () => {
      studioPointer(line, 'pointerdown', 200, 160);
      studioPointer(line, 'pointermove', 200, 176);
      expect(editor.commits).toHaveBeenCalledTimes(before);
      expect(editor.onEdit).not.toHaveBeenCalled();
      studioPointer(line, 'pointerup', 200, 176);
    });
    expect(editor.onEdit).toHaveBeenCalledTimes(1);
    const operations = editor.onEdit.mock.calls[0]![1] as DesignLayerEditV1[];
    expect(operations).toEqual([{ op: 'set_styles', nodeId: targetId,
      styles: { 'mask-image': expect.any(String), '-webkit-mask-image': expect.any(String) } },
      { op: 'set_attributes', nodeId: targetId, attributes: { 'data-design-gradient': expect.any(String) } }]);
    const updated = editDesignWorkLayers(work, frameId, operations, 3).work;
    const reopened = DesignWorkV1Schema.parse(JSON.parse(JSON.stringify(updated)));
    const tree = reopened.frames[frameId]!.layerTree;
    const target = tree.nodes[targetId]!;
    if (target.kind !== 'element') throw new Error('Expected effect target');
    expect(target.styles['mask-image']).toBe(target.styles['-webkit-mask-image']);
    const fade = kind === 'mask' ? designMaskFadeOf(target.styles) : designProgressiveBlurOf(tree, layerId)?.fade;
    expect(fade?.between).toMatchObject([{ at: 63.33 }]);
  } finally { await editor.unmount(); }
});

it('reorders and reparents against the unfiltered tree and leaves cycle rejection to the layer reducer', async () => {
  const work = createPricingWork();
  const frameId = 'pricing-page';
  const frame = work.frames[frameId]!;
  frame.layerTree = { roots: ['a', 'hidden', 'b', 'container'], nodes: Object.fromEntries([
    ['a', 'Find first', []], ['hidden', 'Hidden', []], ['b', 'Find last', []],
    ['container', 'Find container', ['child']], ['child', 'Find child', []],
  ].map(([id, name, children]) => [String(id), {
    kind: 'element', namespace: 'html', tag: 'div', styles: {}, attributes: { 'data-name': String(name) }, children: children as string[],
  }])) };
  const editor = await mount({ work, chrome: 'studio', canEdit: true });
  const row = (name: string) => [...editor.container.querySelectorAll<HTMLElement>('[role=treeitem]')]
    .find(element => element.querySelector('.t')?.textContent === name)!;
  const dataTransfer = { setData() {}, effectAllowed: '', dropEffect: '' };
  const dragEvent = (type: string, element: HTMLElement, clientY = 0) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
    element.dispatchEvent(event);
  };
  const drag = (source: string, target: string, y: number) => {
    dragEvent('dragstart', row(source));
    dragEvent('dragover', row(target), y);
    dragEvent('drop', row(target), y);
  };
  try {
    await act(async () => editor.button('Find a layer')?.click());
    const search = editor.container.querySelector<HTMLInputElement>('input[placeholder*="Find"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'Find');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(row('Hidden')).toBeUndefined();
    const first = row('Find first');
    const last = row('Find last');
    const container = row('Find container');
    const preview = () => editor.container.querySelector('[data-dce-drop]');
    const before = editor.commits.mock.calls.length;
    await act(async () => {
      dragEvent('dragstart', first);
      dragEvent('dragover', last, 26);
      expect(last.dataset.dceDrop).toBe('after');
      dragEvent('dragover', container, 12);
      expect(container.dataset.dceDrop).toBe('inside');
      expect(last.dataset.dceDrop).toBeUndefined();
      dragEvent('dragleave', container);
      expect(preview()).toBeNull();
      dragEvent('dragover', last, 2);
      dragEvent('dragend', first);
      expect(preview()).toBeNull();
    });
    expect(editor.commits).toHaveBeenCalledTimes(before);
    expect(editor.onEdit).not.toHaveBeenCalled();
    await act(async () => {
      dragEvent('dragstart', first);
      dragEvent('dragover', last, 2);
      expect(last.dataset.dceDrop).toBe('before');
      dragEvent('drop', last, 2);
      expect(preview()).toBeNull();
    });
    const operation = editor.onEdit.mock.calls.at(-1)?.[1];
    const moved = editDesignWorkLayers(work, frameId, operation ?? [], 2).work.frames[frameId]!.layerTree;
    expect(moved.roots).toEqual(['hidden', 'a', 'b', 'container']);
    await act(async () => drag('Find first', 'Find container', 12));
    const reparented = editDesignWorkLayers(work, frameId, editor.onEdit.mock.calls.at(-1)?.[1] ?? [], 2).work.frames[frameId]!.layerTree;
    expect(reparented.nodes.container).toMatchObject({ children: ['child', 'a'] });
    await act(async () => drag('Find container', 'Find child', 12));
    expect(() => editDesignWorkLayers(work, frameId, editor.onEdit.mock.calls.at(-1)?.[1] ?? [], 2)).toThrow('A layer cannot move inside itself.');
  } finally { await editor.unmount(); }
});

describe('Studio visible controls', () => {
  const frameId = 'pricing-page';
  const menu = (container: HTMLElement, label: string) => container.querySelector<HTMLElement>(`[role="menu"][aria-label="${label}"]`);
  const item = (container: HTMLElement, label: string, name: string) => [...(menu(container, label)?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
    .find(candidate => candidate.textContent?.includes(name));
  const key = (target: Element, init: KeyboardEventInit) => act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, composed: true, cancelable: true, ...init }));
  });

  /** A Studio whose edits land in its Work, as the mounted owner does once the Action acknowledges them. */
  async function live(props: Partial<DesignCanvasEditorProps> = {}) {
    const element = document.createElement('div');
    document.body.append(element);
    containers.push(element);
    const root = createRoot(element);
    let work = props.work ?? createPricingWork();
    let version = 1;
    const onEdit = vi.fn((id: string, operations: DesignLayerEditV1[]) => {
      work = editDesignWorkLayers(work, id, operations, ++version).work;
      render();
    });
    const render = () => root.render(<DesignCanvasEditor title="Studio" chrome="studio" canEdit readCode={async () => ''}
      {...props} work={work} onEdit={onEdit} />);
    await act(async () => render());
    const inserted = () => {
      const operations = onEdit.mock.calls.at(-1)?.[1] ?? [];
      const insert = operations[0];
      if (insert?.op !== 'insert_layers') throw new Error('Expected an insert');
      const node = insert.layerTree.nodes[insert.layerTree.roots[0]!]!;
      if (node.kind !== 'element') throw new Error('Expected an element');
      return { insert, node };
    };
    return {
      element, onEdit, inserted, work: () => work,
      inspectorName: () => element.querySelector('.dce-ih b')?.textContent,
      choose: async (name: string) => {
        const panel = await openInsertPanel(element, 'icons');
        const choice = insertChoice(panel, name);
        await act(async () => { pressAt(choice, 0, 0); choice.click(); });
      },
      unmount: () => act(async () => root.unmount()),
    };
  }

  it('Insert puts a Rectangle, Circle, Button and Vertical stack in the frame through insert_layers and selects each', async () => {
    const studio = await live();
    try {
      const tools = [...studio.element.querySelectorAll('.dce-tools > button, .dce-tools > span > button')].map(button => button.getAttribute('aria-label'));
      expect(tools.indexOf('Insert')).toBe(tools.indexOf('Text') + 1);
      await studio.choose('Rectangle');
      expect(studio.onEdit).toHaveBeenLastCalledWith(frameId, [expect.objectContaining({ op: 'insert_layers', parentId: null })]);
      expect(studio.inserted().node).toMatchObject({ tag: 'div', styles: { width: '160px', height: '100px', 'border-radius': '12px' } });
      expect(studio.inserted().node.styles.background).toBeTruthy();
      expect(studio.inspectorName()).toBe('Rectangle');
      await studio.choose('Circle');
      expect(studio.inserted().node).toMatchObject({ tag: 'div', styles: { width: '96px', height: '96px', 'border-radius': '9999px' } });
      expect(studio.inspectorName()).toBe('Ellipse');
      await studio.choose('Button');
      expect(studio.inserted().node).toMatchObject({ tag: 'button', styles: { display: 'inline-flex' } });
      expect(studio.inspectorName()).toBe('Button');
      // A selected container takes the next insert: the stack lands inside it, in its flow.
      await studio.choose('Vertical stack');
      const stack = studio.inserted();
      expect(stack.node).toMatchObject({ tag: 'div', styles: { display: 'flex', 'flex-direction': 'column', gap: '12px', padding: '16px' } });
      expect(studio.inspectorName()).toBe('Stack');
      await studio.choose('Rectangle');
      expect(studio.inserted().insert.parentId).toBe(stack.insert.layerTree.roots[0]);
      expect(studio.inserted().node.styles.position).toBeUndefined();
      // R and O insert from the keyboard, Escape first so the stack is no longer the parent.
      const scope = studio.element.querySelector('.dce')!;
      await key(scope, { key: 'Escape' });
      await key(scope, { key: 'o' });
      expect(studio.inserted().node.styles).toMatchObject({ 'border-radius': '9999px' });
      expect(studio.inserted().insert.parentId).toBeNull();
      await key(scope, { key: 'r' });
      expect(studio.inserted().node.styles).toMatchObject({ width: '160px', height: '100px' });
      expect(studio.onEdit).toHaveBeenCalledTimes(7);
    } finally { await studio.unmount(); }
  });

  it('the desktop + opens quick shapes above the toolbar alongside Insert and keeps the dock when the menu closes', async () => {
    const studio = await live({ insertSources: { templates: {
      list: async () => [{ id: 'template', title: 'Pricing', project: true }],
      read: async () => ({ work: createPricingWork() }),
      insert: async () => frameId,
    } } });
    try {
      const { element } = studio;
      const plus = element.querySelector<HTMLButtonElement>('.dce-tools button[aria-label="Insert"]')!;
      const dock = () => element.querySelector<HTMLElement>('[role="complementary"][aria-label="Insert"]');
      const quick = () => menu(element, 'Insert');
      await act(async () => plus.click());
      const panel = dock()!;
      expect(panel.querySelector('input[type="search"]')).not.toBeNull();
      expect(quick()).not.toBeNull();
      // The template list resolves after opening. Its search must not take keyboard focus from the menu.
      expect(quick()!.contains(document.activeElement)).toBe(true);
      await act(async () => item(element, 'Insert', 'Rectangle')!.click());
      expect(studio.onEdit).toHaveBeenCalledTimes(1);
      expect(studio.inspectorName()).toBe('Rectangle');
      expect(quick()).toBeNull();
      expect(dock()).toBe(panel);
      await act(async () => plus.click());
      expect(quick()).not.toBeNull();
      await key(document.activeElement!, { key: 'Escape' });
      expect(quick()).toBeNull();
      expect(document.activeElement).toBe(plus);
      expect(studio.inspectorName()).toBe('Rectangle');
      await act(async () => plus.click());
      expect(quick()).not.toBeNull();
      await act(async () => pressAt(panel, 0, 0));
      expect(quick()).toBeNull();
      expect(dock()).toBe(panel);
      await key(plus, { key: 'i' });
      expect(dock()).toBeNull();
      expect(element.querySelector('.dce-rail.l')).not.toBeNull();
    } finally { await studio.unmount(); }
  });

  it('I opens and closes Insert where it was left, and Upload inserts the chosen file through onInsertImage', async () => {
    const onInsertImage = vi.fn<NonNullable<DesignCanvasEditorProps['onInsertImage']>>(async () => undefined);
    const studio = await live({ onInsertImage });
    try {
      const scope = studio.element.querySelector('.dce')!;
      const layers = () => studio.element.querySelector('.dce-rail.l');
      expect(layers()).not.toBeNull();
      await key(scope, { key: 'i' });
      expect(layers()).toBeNull();
      await openInsertPanel(studio.element, 'uploads');
      await key(scope, { key: 'i' });
      expect(studio.element.querySelector('.dci')).toBeNull();
      expect(layers()).not.toBeNull();
      await key(scope, { key: 'i' });
      const panel = studio.element.querySelector('.dci')!;
      expect(panel.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Your uploads');
      const chooser = panel.querySelector<HTMLInputElement>('input[type="file"][aria-label="Insert image"]')!;
      expect(chooser.hidden).toBe(true);
      expect(chooser.accept).toBe('image/png,image/jpeg,image/webp,image/gif,image/svg+xml');
      const opened = vi.spyOn(chooser, 'click').mockImplementation(() => undefined);
      await act(async () => insertChoice(panel, 'Upload').click());
      expect(opened).toHaveBeenCalledTimes(1);
      const file = new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' });
      Object.defineProperty(chooser, 'files', { configurable: true, value: [file] });
      await act(async () => chooser.dispatchEvent(new Event('change', { bubbles: true })));
      expect(onInsertImage).toHaveBeenCalledWith(file, { frameId, parentId: null });
    } finally { await studio.unmount(); }
  });

  it('I closes Insert from inside the panel and hands focus back to its button, so the next I reopens it', async () => {
    const studio = await live();
    try {
      const button = studio.element.querySelector<HTMLButtonElement>('button[aria-label="Insert"]')!;
      button.focus();
      const panel = await openInsertPanel(studio.element, 'icons');
      panel.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!.focus();
      await key(document.activeElement!, { key: 'i' });
      expect(studio.element.querySelector('.dci')).toBeNull();
      expect(document.activeElement).toBe(button);
      await key(document.activeElement!, { key: 'i' });
      expect(studio.element.querySelector('.dci')).not.toBeNull();
    } finally { await studio.unmount(); }
  });

  it('Insert on a blank page seeds its first frame with the shape, and an image waits for that frame', async () => {
    const onCreateFrame = vi.fn(async (_pageId: string | null, _layerTree?: DesignLayerTreeV1) => 'seeded');
    const onInsertImage = vi.fn<NonNullable<DesignCanvasEditorProps['onInsertImage']>>(async () => undefined);
    const studio = await live({ onCreateFrame, onInsertImage });
    try {
      const components = [...studio.element.querySelectorAll<HTMLButtonElement>('.dce-pg')]
        .find(page => page.querySelector('.t')?.textContent === 'Components')!;
      await act(async () => components.click());
      await studio.choose('Rectangle');
      expect(studio.onEdit).not.toHaveBeenCalled();
      expect(onCreateFrame).toHaveBeenLastCalledWith('components', expect.objectContaining({ roots: [expect.any(String)] }));
      const seeded = onCreateFrame.mock.calls.at(-1)![1]!;
      expect(seeded.nodes[seeded.roots[0]!]).toMatchObject({ tag: 'div', styles: { width: '160px', height: '100px' } });
      const panel = await openInsertPanel(studio.element, 'uploads');
      const chooser = panel.querySelector<HTMLInputElement>('input[type="file"][aria-label="Insert image"]')!;
      const file = new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' });
      Object.defineProperty(chooser, 'files', { configurable: true, value: [file] });
      await act(async () => chooser.dispatchEvent(new Event('change', { bubbles: true })));
      expect(onCreateFrame).toHaveBeenLastCalledWith('components');
      expect(onInsertImage).toHaveBeenCalledWith(file, { frameId: 'seeded', parentId: null });
    } finally { await studio.unmount(); }
  });

  it('the Fill editor lists the mode’s colour tokens with swatches and binds the chosen one through set_styles', async () => {
    const work = createPricingWork();
    const layerId = layerIdByName(work, frameId, 'Team card');
    const editor = await mount({ work, chrome: 'studio', canEdit: true, initialSelection: { frameId, layerId } });
    try {
      const row = editor.container.querySelector<HTMLButtonElement>('button[aria-label^="Fill"]')!;
      expect(row.textContent).toContain('--card');
      await act(async () => row.click());
      const fill = editor.container.querySelector<HTMLElement>('[role="dialog"][aria-label="Fill"]')!;
      const kinds = [...fill.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
      expect(kinds.map(kind => kind.textContent)).toEqual(['Token', 'Solid', 'Linear', 'Radial', 'Conic']);
      expect(kinds[0]!.getAttribute('aria-checked')).toBe('true');
      const rows = [...fill.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
      const names = rows.map(row => row.textContent);
      expect(names).toEqual(expect.arrayContaining([expect.stringContaining('--primary'), expect.stringContaining('--card')]));
      expect(names.some(name => name?.includes('--radius'))).toBe(false);
      expect(rows.every(row => row.querySelector<HTMLElement>('.sw')?.style.background)).toBe(true);
      expect(rows.find(row => row.textContent?.includes('--card'))?.getAttribute('aria-checked')).toBe('true');
      await act(async () => rows.find(row => row.textContent?.includes('--primary'))!.click());
      expect(editor.onEdit).toHaveBeenCalledTimes(1);
      expect(editor.onEdit).toHaveBeenLastCalledWith(frameId, [{ op: 'set_styles', nodeId: layerId, styles: { background: 'var(--sc-primary)' } }]);
      // Solid takes the token's current colour, as one more edit.
      await act(async () => kinds[1]!.click());
      expect(editor.onEdit).toHaveBeenCalledTimes(2);
      expect(editor.onEdit.mock.calls[1]![1][0].styles.background).toMatch(/^#|^rgb|^hsl|^oklch/u);
    } finally { await editor.unmount(); }
    const viewer = await mount({ work, chrome: 'studio', canEdit: false, initialSelection: { frameId, layerId } });
    try {
      expect(viewer.container.querySelector<HTMLButtonElement>('button[aria-label^="Fill"]')!.disabled).toBe(true);
    } finally { await viewer.unmount(); }
  });

  it('a Fill dial drag in the Inspector previews on the canvas layer live with no write, and writes once on release', async () => {
    const work = createPricingWork();
    const layerId = 'card"selected';
    const siblingId = 'card';
    work.frames[frameId]!.layerTree = importDesignHtml(
      '<div data-node-id="card&quot;selected" style="background-image:linear-gradient(90deg, #000000 0%, #ffffff 100%)"></div>'
      + '<div data-node-id="card" style="background-image:linear-gradient(90deg, #000000 0%, #ffffff 100%)"></div>',
      { repo: { issue: (_offset, message) => { throw new Error(message); }, frameStyles: () => {} } },
    );
    expect(work.frames[frameId]!.layerTree.roots).toEqual([layerId, siblingId]);
    const editor = await mount({ work, chrome: 'studio', canEdit: true, initialSelection: { frameId, layerId } });
    try {
      const drawn = (id: string) => [...editor.container.querySelectorAll<HTMLElement>('[data-dce-placement]')]
        .flatMap(host => [...(host.shadowRoot?.querySelectorAll<HTMLElement>('[data-sc-layer]') ?? [])])
        .filter(node => node.getAttribute('data-sc-layer') === id);
      expect(drawn(layerId).length).toBeGreaterThan(0);
      expect(drawn(siblingId)).toHaveLength(drawn(layerId).length);
      const row = editor.container.querySelector<HTMLButtonElement>('button.dce-fillrow')!;
      expect(row.textContent).toContain('Linear · 90°');
      await act(async () => row.click());
      const dial = editor.container.querySelector<HTMLElement>('[role="slider"][aria-label="Angle dial"]')!;
      dial.getBoundingClientRect = () => ({ left: 0, top: 0, width: 40, height: 40, right: 40, bottom: 40, x: 0, y: 0, toJSON: () => ({}) });
      const fire = (type: string, target: EventTarget, x: number, y: number) => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: type === 'pointerup' ? 0 : 1 });
        Object.defineProperty(event, 'pointerId', { value: 7 });
        target.dispatchEvent(event);
      };
      const committed = editor.commits.mock.calls.length;
      await act(async () => { fire('pointerdown', dial, 40, 20); fire('pointermove', window, 20, 40); });
      for (const node of drawn(layerId)) {
        expect(node.style.getPropertyValue('background-image')).toMatch(/^linear-gradient\(180deg,/u);
        expect(node.style.getPropertyPriority('background-image')).toBe('important');
      }
      for (const node of drawn(siblingId)) expect(node.style.getPropertyValue('background-image')).toMatch(/^linear-gradient\(90deg,/u);
      expect(editor.onEdit).not.toHaveBeenCalled();
      expect(editor.commits.mock.calls.length).toBe(committed);
      await act(async () => fire('pointerup', window, 20, 40));
      for (const node of drawn(layerId)) expect(node.style.getPropertyPriority('background-image')).toBe('');
      expect(editor.onEdit).toHaveBeenCalledExactlyOnceWith(frameId, [
        { op: 'set_styles', nodeId: layerId, styles: { 'background-image': 'linear-gradient(180deg, #000000 0%, #ffffff 100%)' } },
      ]);
    } finally { await editor.unmount(); }
  });

  it('the Typography text colour keeps its raw colour well beside its tokens', async () => {
    const work = createPricingWork();
    // The tier's Name sets its text colour through a class rule; Typography shows it as a colour row.
    const name = layerIdByName(work, frameId, 'Name');
    const text = await mount({ work, chrome: 'studio', canEdit: true, initialSelection: { frameId, layerId: name } });
    try {
      // The header says what the layer is and where it sits, not its tag and child count.
      expect(text.container.querySelector('.dce-ih .x span')?.textContent).toBe('Text · in Team card');
      const typography = [...text.container.querySelectorAll<HTMLElement>('.dce-sec')].find(section => section.textContent?.includes('Typography'))!;
      // A text layer that sets no font still leads Typography with the one it inherits, by name.
      const font = typography.querySelector('[aria-label="Font: system-ui · Inherited"]');
      expect(font?.querySelector('.v')?.textContent).toBe('system-ui');
      expect(font?.querySelector('.s')?.textContent).toBe('Inherited');
      // Its size and weight read once, in Typography, not again as raw CSS under Other styles.
      expect(typography.querySelector('input[aria-label="Size"]')).not.toBeNull();
      const otherStyles = [...text.container.querySelectorAll<HTMLElement>('.dce-sec')].find(section => section.textContent?.startsWith('Other styles'));
      expect(otherStyles?.textContent ?? '').not.toMatch(/font-size|font-weight/);
      const words = [...text.container.querySelectorAll<HTMLElement>('.dce-sec')].find(section => section.querySelector('.dce-sh')?.textContent === 'Text')!;
      expect(words.querySelector('input[aria-label="Text"]')).not.toBeNull();
      await act(async () => words.querySelector<HTMLButtonElement>('button[aria-label="Text token"]')!.click());
      const rows = [...menu(text.container, 'Text tokens')!.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
      expect(rows.find(row => row.textContent?.includes('--foreground'))?.getAttribute('aria-checked')).toBe('true');
      await act(async () => rows.find(row => row.textContent?.includes('--primary'))!.click());
      expect(text.onEdit).toHaveBeenLastCalledWith(frameId, [{ op: 'set_styles', nodeId: name, styles: { color: 'var(--sc-primary)' } }]);
      const well = words.querySelector<HTMLInputElement>('input[type="color"][aria-label="Text colour"]')!;
      well.value = '#112233';
      await act(async () => well.dispatchEvent(new Event('change', { bubbles: true })));
      expect(text.onEdit).toHaveBeenLastCalledWith(frameId, [{ op: 'set_styles', nodeId: name, styles: { color: '#112233' } }]);
    } finally { await text.unmount(); }
  });

  it('heads a box that holds only text with Typography, then Text and its own position', async () => {
    const work = createPricingWork();
    const name = layerIdByName(work, frameId, 'Name');
    const { nodes } = work.frames[frameId]!.layerTree;
    const layer = nodes[name]!;
    if (layer.kind !== 'element') throw new Error('Name is an element');
    // An imported design writes its text as absolutely placed `div`s.
    nodes[name] = { ...layer, tag: 'div', styles: { ...layer.styles, position: 'absolute', left: '36px', top: '88px' } };
    const editor = await mount({ work, chrome: 'studio', canEdit: true, initialSelection: { frameId, layerId: name } });
    try {
      const heads = [...editor.container.querySelectorAll('.dce-rail.r .dce-sec > .dce-sh > span:first-child')].map(head => head.textContent);
      expect(heads.slice(0, 3)).toEqual(['Typography', 'Text', 'Position']);
      expect(editor.container.querySelector<HTMLInputElement>('input[aria-label="X"]')?.value).toBe('36');
      expect(editor.container.querySelector<HTMLInputElement>('input[aria-label="Y"]')?.value).toBe('88');
    } finally { await editor.unmount(); }
  });

  it('Tokens: names the design, adds a colour token to the shown theme and offers the Dark side it lacks', async () => {
    const work = createPricingWork();
    work.themeModes = work.themeModes.filter(mode => mode.kind === 'light');
    const onSetTokens = vi.fn();
    const onAddDarkMode = vi.fn();
    const editor = await mount({ work, chrome: 'studio', initialSelection: null, onSetTokens,
      place: { listProjects: async () => ({ projects: [], complete: true }), onRename: vi.fn(), onPlace: vi.fn(), onAddDarkMode } });
    try {
      const head = editor.container.querySelector('.dce-rail.r .dce-ih .x')!;
      expect(head.querySelector('b')?.textContent).toBe('Pricing hero');
      expect(head.querySelector('span')?.textContent).toBe('Nothing selected · theme tokens');
      await act(async () => editor.button('Add Dark mode')!.click());
      expect(onAddDarkMode).toHaveBeenCalledOnce();
      await act(async () => editor.button('Add a colour token')!.click());
      const field = editor.container.querySelector<HTMLInputElement>('input[aria-label="Token name"]')!;
      const type = (value: string) => act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      // A name the theme already has would silently repaint it.
      await type('primary');
      expect(editor.button('Add token')?.disabled).toBe(true);
      await type('brand glow');
      await act(async () => editor.button('Add token')!.click());
      expect(onSetTokens).toHaveBeenCalledExactlyOnceWith(
        [{ modeId: 'light', tokens: { '--sc-brand-glow': '#808080' } }],
        { token: '--sc-brand-glow', modeId: 'light' },
      );
    } finally { await editor.unmount(); }
  });

  it('orders the Details foot like the card and lets a viewer draw only where the drawing reaches an agent', async () => {
    const onRefine = vi.fn();
    const onRegenerate = vi.fn();
    const base = { work: createPricingWork(), chrome: 'details' as const, canEdit: false, onRefine, onRegenerate, onImplement: vi.fn(async () => undefined) };
    const details = await mount({ ...base, onSendMarkup: vi.fn() });
    try {
      const foot = details.container.querySelector<HTMLElement>('.dce-dfoot')!;
      const names = () => [...foot.querySelectorAll<HTMLButtonElement>('button')].map(b => b.getAttribute('aria-label') ?? b.textContent?.trim());
      expect(names()).toEqual(['Refine', 'More', expect.stringMatching(/^Build this/)]);
      // One Refine: the header leaves it to the foot.
      expect(details.container.querySelector('.dce-dhead')!.textContent).not.toContain('Refine');
      await act(async () => foot.querySelector<HTMLButtonElement>('[aria-label=More]')!.click());
      await act(async () => [...foot.querySelectorAll<HTMLButtonElement>('[role=menuitem]')].find(b => b.textContent === 'Regenerate')!.click());
      expect(onRegenerate).toHaveBeenCalledOnce();
      expect(details.button('Draw')).toBeDefined();
    } finally { await details.unmount(); }
    const elsewhere = await mount(base);
    try { expect(elsewhere.button('Draw')).toBeUndefined(); } finally { await elsewhere.unmount(); }
  });

  it('reveals stylesheet-hidden layers with the Layers eye and the shortcut', async () => {
    const work = createPricingWork();
    const frame = work.frames[frameId]!;
    frame.stylesheet = '.concealed { visibility: hidden; color: red; }';
    frame.layerTree = { roots: ['a', 'b'], nodes: Object.fromEntries(['a', 'b'].map(id => [id, {
      kind: 'element', namespace: 'html', tag: 'div', styles: id === 'b' ? { visibility: 'hidden' } : {},
      attributes: { class: 'concealed', 'data-name': id }, children: [],
    }])) };
    const studio = await live({ work, initialSelection: { frameId, layerId: 'b' } });
    try {
      const row = (name: string) => [...studio.element.querySelectorAll<HTMLElement>('[role=treeitem]')]
        .find(element => element.querySelector('.t')?.textContent === name)!;
      const eye = (name: string) => row(name).querySelector<HTMLButtonElement>('button.eye')!;
      expect(eye('a').getAttribute('aria-pressed')).toBe('true');
      expect(eye('b').getAttribute('aria-pressed')).toBe('true');
      await act(async () => eye('a').click());
      await act(async () => studio.element.querySelector('.dce')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'H', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }),
      ));
      expect(eye('a').getAttribute('aria-pressed')).toBe('false');
      expect(eye('b').getAttribute('aria-pressed')).toBe('false');
      const saved = studio.work().frames[frameId]!;
      expect(saved.stylesheet).toBe(frame.stylesheet);
      expect(saved.layerTree.nodes.b).toMatchObject({ styles: { visibility: 'visible' } });
    } finally { await studio.unmount(); }
  });

  it('a Layers row eye hides and shows its layer through set_styles without selecting it; a hidden row dims and keeps its eye', async () => {
    const work = createPricingWork();
    work.frames[frameId]!.layerTree = { roots: ['a', 'b'], nodes: Object.fromEntries(['a', 'b'].map(id => [id, {
      kind: 'element', namespace: 'html', tag: 'div', styles: {}, attributes: { 'data-name': `Layer ${id}` }, children: [],
    }])) };
    const studio = await live({ work });
    const row = (name: string) => [...studio.element.querySelectorAll<HTMLElement>('[role=treeitem]')]
      .find(element => element.querySelector('.t')?.textContent === name)!;
    const eye = (name: string) => row(name).querySelector<HTMLButtonElement>('button.eye')!;
    try {
      expect(eye('Layer a').getAttribute('aria-label')).toBe('Hide layer');
      expect(eye('Layer a').getAttribute('aria-pressed')).toBe('false');
      await act(async () => eye('Layer a').click());
      expect(studio.onEdit).toHaveBeenLastCalledWith(frameId, [{ op: 'set_styles', nodeId: 'a', styles: { visibility: 'hidden' } }]);
      // The eye is not a press on the row: the selection stays where it was.
      expect(row('Layer a').getAttribute('aria-selected')).toBe('false');
      expect(row('Layer a').classList.contains('hid')).toBe(true);
      expect(row('Layer b').classList.contains('hid')).toBe(false);
      expect(eye('Layer a').getAttribute('aria-label')).toBe('Show layer');
      expect(eye('Layer a').getAttribute('aria-pressed')).toBe('true');
      await act(async () => eye('Layer a').click());
      expect(studio.onEdit).toHaveBeenLastCalledWith(frameId, [{ op: 'set_styles', nodeId: 'a', styles: { visibility: null } }]);
      const layer = studio.work().frames[frameId]!.layerTree.nodes.a!;
      expect(layer.kind === 'element' && layer.styles.visibility).toBeUndefined();
      expect(row('Layer a').classList.contains('hid')).toBe(false);
      expect(studio.onEdit).toHaveBeenCalledTimes(2);
    } finally { await studio.unmount(); }
    const viewer = await mount({ work, chrome: 'studio', canEdit: false });
    try {
      expect(viewer.container.querySelector('[role=treeitem] button.eye')).toBeNull();
    } finally { await viewer.unmount(); }
  });

  it('L-R4-1 the zoom pill has one readout whose menu offers 100% and Fit, beside − and +; ⌘1 / Ctrl+1 set 100% too', async () => {
    const editor = await mount({ work: createPricingWork(), chrome: 'studio' });
    try {
      const zoom = editor.container.querySelector<HTMLElement>('.dce-tools .dce-zoomctl')!;
      const readout = () => zoom.querySelector('[aria-label^="Zoom level"]')?.textContent;
      // One readout, never a second "100%" beside it.
      expect([...zoom.querySelectorAll('button')].map(button => button.getAttribute('aria-label')))
        .toEqual(['Zoom out', 'Zoom level 28%', 'Zoom in']);
      expect(zoom.textContent?.match(/%/gu)).toHaveLength(1);
      expect(readout()).toBe('28%');
      const choose = async (name: string) => {
        await act(async () => zoom.querySelector<HTMLButtonElement>('[aria-label^="Zoom level"]')!.click());
        const items = [...menu(editor.container, 'Zoom')!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
        expect(items.map(item => item.textContent)).toEqual([expect.stringContaining('100%'), expect.stringContaining('Fit')]);
        await act(async () => items.find(item => item.textContent?.includes(name))!.click());
        expect(menu(editor.container, 'Zoom')).toBeNull();
      };
      await choose('100%');
      expect(readout()).toBe('100%');
      expect(zoom.querySelector('[aria-label^="Zoom level"]')?.getAttribute('aria-label')).toBe('Zoom level 100%');
      // Layout boundary: a real canvas size for Fit to fit into.
      vi.spyOn(editor.container.querySelector<HTMLElement>('.dce-canvas')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1100, 840));
      await choose('Fit');
      expect(readout()).not.toBe('100%');
      await key(editor.container.querySelector('.dce')!, { key: '1', metaKey: true });
      expect(readout()).toBe('100%');
      await act(async () => zoom.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!.click());
      await key(editor.container.querySelector('.dce')!, { key: '1', ctrlKey: true });
      expect(readout()).toBe('100%');
    } finally { await editor.unmount(); }
  });

  it('M-R4-1 a Work with no tokens still offers a Fill colour: a raw colour well commits once, and the token path is named', async () => {
    const work = createPricingWork();
    work.themeModes = [];
    const layerId = layerIdByName(work, frameId, 'Team card');
    const layer = work.frames[frameId]!.layerTree.nodes[layerId]!;
    if (layer.kind !== 'element') throw new Error('Expected element');
    // A brand-new shape: no background written yet.
    layer.styles = Object.fromEntries(Object.entries(layer.styles).filter(([property]) => !property.startsWith('background')));
    const editor = await mount({ work, chrome: 'studio', canEdit: true, initialSelection: { frameId, layerId } });
    try {
      await act(async () => editor.button('Style')!.click());
      const row = editor.container.querySelector<HTMLButtonElement>('button[aria-label^="Fill"]')!;
      expect(row.disabled).toBe(false);
      expect(editor.container.querySelector('.dce-ins')!.textContent).toContain('Link a design system');
      await act(async () => row.click());
      const fill = editor.container.querySelector<HTMLElement>('[role="dialog"][aria-label="Fill"]')!;
      const token = [...fill.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(kind => kind.textContent === 'Token')!;
      expect(token.disabled).toBe(true);
      expect(fill.querySelector('input[aria-label="Colour"]')).not.toBeNull();
      const well = fill.querySelector<HTMLInputElement>('input[type="color"][aria-label="Fill colour"]')!;
      well.value = '#1f6feb';
      // Dragging inside the native picker fires input events; only the closing change commits.
      await act(async () => well.dispatchEvent(new Event('input', { bubbles: true })));
      expect(editor.onEdit).not.toHaveBeenCalled();
      await act(async () => well.dispatchEvent(new Event('change', { bubbles: true })));
      expect(editor.onEdit).toHaveBeenCalledTimes(1);
      expect(editor.onEdit).toHaveBeenLastCalledWith(frameId, [{ op: 'set_styles', nodeId: layerId, styles: { background: '#1f6feb' } }]);
    } finally { await editor.unmount(); }
  });

  it('Undo and Redo sit in the Studio band, follow canUndo / canRedo and replay through onUndo / onRedo', async () => {
    const onUndo = vi.fn();
    const onRedo = vi.fn();
    const editor = await mount({ work: createPricingWork(), chrome: 'studio', canEdit: true, canUndo: true, canRedo: false, onUndo, onRedo });
    try {
      const undo = editor.container.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!;
      const redo = editor.container.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Redo"]')!;
      expect(undo.title).toContain('⌘Z');
      expect(redo.title).toContain('⇧⌘Z');
      expect(undo.disabled).toBe(false);
      expect(redo.disabled).toBe(true);
      await act(async () => undo.click());
      await act(async () => redo.click());
      expect(onUndo).toHaveBeenCalledTimes(1);
      expect(onRedo).not.toHaveBeenCalled();
    } finally { await editor.unmount(); }
    const viewer = await mount({ work: createPricingWork(), chrome: 'studio', canEdit: false, canUndo: true, onUndo });
    try {
      expect(viewer.container.querySelector('button[aria-label="Undo"]')).toBeNull();
    } finally { await viewer.unmount(); }
  });

  it('a Layers row menu duplicates, moves up and down, and deletes its layer, selecting the row it acts on', async () => {
    const work = createPricingWork();
    const frame = work.frames[frameId]!;
    frame.layerTree = { roots: ['a', 'b', 'c'], nodes: Object.fromEntries(['a', 'b', 'c'].map(id => [id, {
      kind: 'element', namespace: 'html', tag: 'div', styles: {}, attributes: { 'data-name': `Layer ${id}` }, children: [],
    }])) };
    const studio = await live({ work });
    const row = (name: string) => [...studio.element.querySelectorAll<HTMLElement>('[role=treeitem]')]
      .find(element => element.querySelector('.t')?.textContent === name)!;
    const act_ = async (name: string, action: string) => {
      await act(async () => row(name).querySelector<HTMLButtonElement>(`button[aria-label="Actions for ${name}"]`)!.click());
      expect(row(name).getAttribute('aria-selected')).toBe('true');
      const choice = item(studio.element, `${name} actions`, action)!;
      await act(async () => choice.click());
      return choice;
    };
    const roots = () => studio.work().frames[frameId]!.layerTree.roots;
    try {
      await act(async () => row('Layer a').querySelector<HTMLButtonElement>('button[aria-label="Actions for Layer a"]')!.click());
      expect(item(studio.element, 'Layer a actions', 'Move up')!.disabled).toBe(true);
      await act(async () => row('Layer a').querySelector<HTMLButtonElement>('button[aria-label="Actions for Layer a"]')!.click());
      const press = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      await act(async () => { row('Layer a').dispatchEvent(press); });
      expect(press.defaultPrevented).toBe(true);
      expect(item(studio.element, 'Layer a actions', 'Move up')!.disabled).toBe(true);
      await act(async () => row('Layer a').querySelector<HTMLButtonElement>('button[aria-label="Actions for Layer a"]')!.click());
      await act_('Layer a', 'Move down');
      expect(roots()).toEqual(['b', 'a', 'c']);
      await act_('Layer c', 'Move up');
      expect(roots()).toEqual(['b', 'c', 'a']);
      await act_('Layer b', 'Duplicate');
      expect(roots()).toHaveLength(4);
      expect(roots()[0]).toBe('b');
      await act_('Layer a', 'Delete');
      expect(roots()).not.toContain('a');
      expect(studio.onEdit).toHaveBeenCalledTimes(4);
    } finally { await studio.unmount(); }
  });

  it('Duplicate puts the copy of a placed layer beside it, and lets a layer in a flow follow', () => {
    const box = (styles: Record<string, string>) => ({
      kind: 'element' as const, namespace: 'html' as const, tag: 'div', styles, attributes: { 'data-name': 'Box' }, children: [] });
    for (const [styles, copied] of [
      [{ position: 'absolute', left: '40px', top: '12.5px' }, { position: 'absolute', left: '56px', top: '28.5px' }],
      [{ position: 'relative', left: '4px' }, { position: 'relative', left: '4px' }],
      [{ width: '10px' }, { width: '10px' }],
    ] as const) {
      const { operations: [insert], ids: [id] } = duplicateDesignLayers({ roots: ['a'], nodes: { a: box(styles) } }, ['a']);
      if (insert?.op !== 'insert_layers') throw new Error('Expected an insert');
      expect(insert.layerTree.nodes[id!]).toMatchObject({ styles: copied });
    }
  });

  it('a Layers row menu leads with Use as mask / Release mask, each one layers/edit batch, and marks the mask row', async () => {
    const work = createPricingWork();
    const svg = (tag: string, name: string, children: string[] = []) => ({
      kind: 'element' as const, namespace: 'svg' as const, tag, styles: {}, attributes: { 'data-name': name }, children });
    work.frames[frameId]!.layerTree = { roots: ['art'], nodes: {
      art: svg('svg', 'Hero art', ['blob', 'shapes']), blob: svg('circle', 'Blob'), shapes: svg('g', 'Brand shapes'),
    } };
    const studio = await live({ work });
    const row = (name: string) => [...studio.element.querySelectorAll<HTMLElement>('[role=treeitem]')]
      .find(element => element.querySelector('.t')?.textContent === name);
    const choose = async (name: string, action: string) => {
      await act(async () => row(name)!.querySelector<HTMLButtonElement>(`button[aria-label="Actions for ${name}"]`)!.click());
      const choice = item(studio.element, `${name} actions`, action)!;
      if (!choice.disabled) await act(async () => choice.click());
      return choice;
    };
    try {
      if (!row('Blob')) await act(async () => row('Hero art')!.querySelector<HTMLElement>('.car')!.click());
      // The last sibling has nothing under it to mask.
      const last = await choose('Brand shapes', 'Use as mask');
      expect(last.disabled).toBe(true);
      await act(async () => row('Brand shapes')!.querySelector<HTMLButtonElement>('button[aria-label="Actions for Brand shapes"]')!.click());
      await choose('Blob', 'Use as mask');
      expect(studio.onEdit).toHaveBeenCalledTimes(1);
      const tree = () => studio.work().frames[frameId]!.layerTree;
      expect(tree().nodes.shapes).toMatchObject({ attributes: { mask: expect.stringMatching(/^url\(#mask-/u) } });
      if (!row('Blob')) {
        for (const name of ['Hero art', 'Mask']) {
          const caret = row(name)?.querySelector<HTMLElement>('.car');
          if (caret && row(name)!.getAttribute('aria-expanded') === 'false') await act(async () => caret.click());
        }
      }
      expect(row('Blob')!.querySelector('[aria-label="Mask"]')).not.toBeNull();
      await act(async () => row('Blob')!.querySelector<HTMLButtonElement>('button[aria-label="Actions for Blob"]')!.click());
      expect(item(studio.element, 'Blob actions', 'Use as mask')!.getAttribute('aria-checked')).toBe('true');
      await act(async () => row('Blob')!.querySelector<HTMLButtonElement>('button[aria-label="Actions for Blob"]')!.click());
      await choose('Blob', 'Release mask');
      expect(studio.onEdit).toHaveBeenCalledTimes(2);
      expect(tree().nodes.art).toMatchObject({ children: ['blob', 'shapes'] });
      expect(tree().nodes.shapes).toMatchObject({ attributes: { 'data-name': 'Brand shapes' } });
      expect(Object.keys(tree().nodes).sort()).toEqual(['art', 'blob', 'shapes']);
    } finally { await studio.unmount(); }
  });

  it('keeps a mask in Layers above the layer it masks, and masks with another layer from the Inspector', async () => {
    const work = createPricingWork();
    const box = (name: string) => ({ kind: 'element' as const, namespace: 'html' as const, tag: 'div', children: [],
      attributes: { 'data-name': name }, styles: { width: '100px', height: '100px', background: '#111111' } });
    work.frames[frameId]!.layerTree = { roots: ['blob', 'art', 'star'], nodes: { blob: box('Blob'), art: box('Artwork'), star: box('Star') } };
    const studio = await live({ work, initialSelection: { frameId, layerId: 'blob' } });
    const layers = () => [...studio.element.querySelectorAll<HTMLElement>('[role=treeitem]')].filter(row => row.style.getPropertyValue('--d') !== '0')
      .map(row => [row.querySelector('.t')!.textContent, row.querySelector('.lk') ? 'masked' : row.querySelector('.mk') ? 'mask' : '']);
    try {
      await act(async () => studio.element.querySelector('.dce')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'm', ctrlKey: true, metaKey: true, bubbles: true, cancelable: true })));
      expect(layers().slice(0, 3)).toEqual([['Blob', 'mask'], ['Artwork', 'masked'], ['Star', '']]);
      const picker = (name: string) => studio.element.querySelector<HTMLButtonElement>(`[aria-label="Masked by ${name}"]`)!;
      await act(async () => picker('Blob').click());
      await act(async () => item(studio.element, 'Masked by', 'Star')!.click());
      expect(studio.onEdit).toHaveBeenCalledTimes(2);
      expect(layers().slice(0, 3)).toEqual([['Blob', ''], ['Star', 'mask'], ['Artwork', 'masked']]);
      expect(picker('Star').textContent).toBe('Star');
      await act(async () => [...studio.element.querySelectorAll('button')].find(button => button.textContent === 'Release mask')!.click());
      expect(layers().slice(0, 3)).toEqual([['Blob', ''], ['Star', ''], ['Artwork', '']]);
      expect(Object.keys(studio.work().frames[frameId]!.layerTree.nodes).sort()).toEqual(['art', 'blob', 'star']);
    } finally { await studio.unmount(); }
  });

  it('shows a Levels drag on the canvas while it goes and writes it once', async () => {
    const work = createPricingWork();
    const frame = work.frames[frameId]!;
    const layerId = layerIdByName(work, frameId, 'Team card');
    let id = 0;
    const graded = editDesignWorkLayers(work, frameId,
      addDesignGrading(frame.layerTree, layerId, DESIGN_NEUTRAL_LEVELS, () => `level"${++id}`)!, 2).work;
    const studio = await live({ work: graded, initialSelection: { frameId, layerId } });
    try {
      const black = studio.element.querySelector<HTMLInputElement>('[aria-label="Black point"]')!;
      const slopes = () => [...studio.element.querySelectorAll('[data-dce-placement]')]
        .map(host => host.shadowRoot?.querySelector('feFuncR')?.getAttribute('slope')).filter(slope => slope !== undefined);
      const before = slopes();
      expect(before.length).toBeGreaterThan(0);
      black.value = '60';
      await act(async () => black.dispatchEvent(new Event('input', { bubbles: true })));
      const during = slopes();
      expect(during).not.toEqual(before);
      expect(studio.element.querySelector<HTMLInputElement>('input[aria-label="Black"]')!.value).toBe('60');
      expect(studio.onEdit).not.toHaveBeenCalled();
      await act(async () => black.dispatchEvent(new Event('change', { bubbles: true })));
      expect(studio.onEdit).toHaveBeenCalledOnce();
      expect(slopes()).toEqual(during);
    } finally { await studio.unmount(); }
  });

  it('uses an image as a luminance mask with the Layers shortcut', async () => {
    const work = createPricingWork();
    const frame = work.frames[frameId]!;
    frame.layerTree = { roots: ['source', 'target'], nodes: {
      source: { kind: 'element', namespace: 'html', tag: 'img', children: [], attributes: { 'data-name': 'Photo' },
        styles: { width: '100px', height: '100px' } },
      target: { kind: 'element', namespace: 'html', tag: 'div', children: [], attributes: { 'data-name': 'Artwork' }, styles: {} },
    } };
    const studio = await live({ work, initialSelection: { frameId, layerId: 'source' } });
    try {
      const shortcut = new KeyboardEvent('keydown', { key: 'm', ctrlKey: true, metaKey: true, bubbles: true, cancelable: true });
      await act(async () => studio.element.querySelector('.dce')!.dispatchEvent(shortcut));
      expect(shortcut.defaultPrevented).toBe(true);
      expect(studio.onEdit).toHaveBeenCalledOnce();
      const tree = studio.work().frames[frameId]!.layerTree;
      expect(tree.nodes.target).toMatchObject({ styles: { 'mask-image': expect.stringMatching(/^url\(#mask-/u) } });
      expect(Object.values(tree.nodes)).toContainEqual(expect.objectContaining({ tag: 'mask', styles: { 'mask-type': 'luminance' } }));
    } finally { await studio.unmount(); }
  });

  it('uses a rectangle as a mask from Inspector Effects, switches the mode, and releases it there', async () => {
    const work = createPricingWork();
    const frame = work.frames[frameId]!;
    frame.layerTree = { roots: ['source', 'target'], nodes: {
      source: { kind: 'element', namespace: 'html', tag: 'div', children: [], attributes: { 'data-name': 'Rectangle' },
        styles: { width: '100px', height: '100px', background: '#000' } },
      target: { kind: 'element', namespace: 'html', tag: 'div', children: [], attributes: { 'data-name': 'Artwork' }, styles: {} },
    } };
    const studio = await live({ work, initialSelection: { frameId, layerId: 'source' } });
    const choose = async (label: string) => {
      await act(async () => studio.element.querySelector<HTMLButtonElement>('[aria-label="Add effect"]')!.click());
      await act(async () => item(studio.element, 'Add effect', label)!.click());
    };
    try {
      await choose('Use as mask');
      expect(studio.onEdit).toHaveBeenCalledTimes(1);
      const current = () => studio.work().frames[frameId]!.layerTree;
      expect(current().nodes.target).toMatchObject({ styles: { 'mask-image': expect.stringMatching(/^url\(#mask-/u) } });
      await act(async () => [...studio.element.querySelectorAll<HTMLButtonElement>('[role=radio]')]
        .find(node => node.textContent === 'Luminance')!.click());
      expect(Object.values(current().nodes)).toContainEqual(expect.objectContaining({ tag: 'mask', styles: { 'mask-type': 'luminance' } }));
      await choose('Release mask');
      expect(current()).toEqual(frame.layerTree);
      expect(studio.onEdit).toHaveBeenCalledTimes(3);
    } finally { await studio.unmount(); }
  });

  it('stores the layout box of a rotated HTML mask relative to its target', async () => {
    const work = createPricingWork();
    work.frames[frameId]!.layerTree = { roots: ['source', 'target'], nodes: {
      source: { kind: 'element', namespace: 'html', tag: 'div', children: [], attributes: { 'data-name': 'Rectangle' },
        styles: { position: 'absolute', left: '40px', top: '30px', width: '100px', height: '60px', transform: 'rotate(90deg)', background: '#000' } },
      target: { kind: 'element', namespace: 'html', tag: 'div', children: [], attributes: { 'data-name': 'Artwork' },
        styles: { position: 'absolute', left: '10px', top: '20px', width: '200px', height: '100px' } },
    } };
    const studio = await live({ work, initialSelection: { frameId, layerId: 'source' } });
    try {
      await zoomToActualSize(studio.element);
      const canvas = studio.element.querySelector('[data-dce-placement]')!.shadowRoot!;
      const source = canvas.querySelector<HTMLElement>('[data-sc-layer="source"]')!;
      const target = canvas.querySelector<HTMLElement>('[data-sc-layer="target"]')!;
      // jsdom provides no layout. A 90° turn swaps the browser's bounding dimensions about the center.
      vi.spyOn(source, 'getBoundingClientRect').mockImplementation(() => source.style.transform === 'none'
        ? new DOMRect(40, 30, 100, 60)
        : new DOMRect(60, 10, 60, 100));
      vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 200, 100));

      await act(async () => studio.element.querySelector<HTMLButtonElement>('[aria-label="Add effect"]')!.click());
      await act(async () => item(studio.element, 'Add effect', 'Use as mask')!.click());
      expect(Object.values(studio.work().frames[frameId]!.layerTree.nodes)).toContainEqual(expect.objectContaining({
        tag: 'mask', attributes: expect.objectContaining({ 'data-design-mask-box': '30 10 100 60' }),
      }));
    } finally { await studio.unmount(); }
  });

  it('leaves no native select, dialog or visible file input anywhere in the editable Studio', async () => {
    const work = createPricingWork();
    const layerId = layerIdByName(work, frameId, 'Team card');
    const editor = await mount({ work, chrome: 'studio', canEdit: true, initialSelection: { frameId, layerId },
      onInsertImage: async () => undefined, onImportFigma: () => undefined, readCode: async () => 'code' });
    const natives = () => editor.container.querySelectorAll('select, dialog, input[type="file"]:not([hidden])');
    try {
      expect(natives()).toHaveLength(0);
      await act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-tools button[aria-label="Insert"]')!.click());
      expect(natives()).toHaveLength(0);
      const width = editor.container.querySelector<HTMLButtonElement>('button[aria-label="Width sizing"]')!;
      await act(async () => width.click());
      expect(menu(editor.container, 'Width sizing options')).not.toBeNull();
      expect(natives()).toHaveLength(0);
      const code = [...editor.container.querySelectorAll<HTMLButtonElement>('.dce-itabs [role="tab"]')].find(tab => tab.textContent === 'Code')!;
      await act(async () => code.click());
      expect(natives()).toHaveLength(0);
    } finally { await editor.unmount(); }
  });

  it('paints snap guides as whole-pixel, 1px lines', async () => {
    const work = createPricingWork();
    const frame = work.frames[frameId]!;
    frame.layerTree = { roots: ['moved', 'still'], nodes: Object.fromEntries(['moved', 'still'].map(id => [id, {
      kind: 'element', namespace: 'html', tag: 'div', attributes: { 'data-name': id }, children: [],
      styles: { position: 'absolute', left: '0px', top: '0px', width: '20px', height: '20px' },
    }])) };
    const editor = await mount({ work, chrome: 'studio', canEdit: true });
    try {
      const host = editor.container.querySelector<HTMLElement>('[data-dce-placement]')!;
      const layer = (id: string) => host.shadowRoot!.querySelector<HTMLElement>(`[data-sc-layer="${id}"]`)!;
      layer('moved').getBoundingClientRect = () => new DOMRect(25.2, 30.6, 20, 20);
      layer('still').getBoundingClientRect = () => new DOMRect(60.7, 30.6, 20.3, 20);
      const press = (target: Element, type: string, x: number, y: number) => target.dispatchEvent(new MouseEvent(type, {
        bubbles: true, composed: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y,
      }));
      await zoomToActualSize(editor.container);
      // A subpixel pan exercises the guide's screen-pixel rounding at 100%.
      await act(async () => editor.container.querySelector('.dce-canvas')!.dispatchEvent(
        new WheelEvent('wheel', { deltaX: -0.4, deltaY: -0.3, cancelable: true }),
      ));
      await act(async () => {
        press(layer('moved'), 'pointerdown', 30, 40);
        press(host, 'pointermove', 43, 40);
      });
      const guides = [...editor.container.querySelectorAll<HTMLElement>('.dce-snap-guide')].filter(guide => guide.style.display === 'block');
      expect(guides.length).toBeGreaterThan(0);
      for (const guide of guides) {
        for (const value of [guide.style.left, guide.style.top, guide.style.width, guide.style.height]) {
          expect(Number.isInteger(parseFloat(value))).toBe(true);
        }
        expect([guide.style.width, guide.style.height]).toContain('1px');
      }
      await act(async () => press(host, 'pointerup', 43, 40));
    } finally { await editor.unmount(); }
  });
});

describe('Inspector v2: arrange, vectors, image framing and layer shortcuts', () => {
  const frameId = 'pricing-page';
  /** A Studio whose edits land in its Work (with the confirmed unlock the host passes on), as the mounted owner does. */
  async function studio(props: Partial<DesignCanvasEditorProps> & { work?: DesignWorkV1 } = {}) {
    const element = document.createElement('div');
    document.body.append(element);
    containers.push(element);
    const root = createRoot(element);
    let work = props.work ?? createPricingWork();
    let version = 1;
    const onEdit = vi.fn((id: string, operations: DesignLayerEditV1[], options?: { allowLocked?: boolean }) => {
      work = editDesignWorkLayers(work, id, operations, ++version, options).work;
      render();
    });
    const render = () => root.render(<DesignCanvasEditor title="Studio" chrome="studio" canEdit readCode={async () => ''}
      {...props} work={work} onEdit={onEdit} />);
    await act(async () => render());
    const scope = element.querySelector('.dce')!;
    const key = (init: KeyboardEventInit) => act(async () => {
      scope.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, composed: true, cancelable: true, ...init }));
    });
    const row = (name: string) => [...element.querySelectorAll<HTMLElement>('[role=treeitem]')].find(item => item.textContent?.trim().startsWith(name))!;
    const shiftClick = (name: string) => act(async () => { row(name).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })); });
    const button = (name: string) => element.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)
      ?? [...element.querySelectorAll<HTMLButtonElement>('button')].find(candidate => candidate.textContent?.trim() === name)!;
    const lastOps = () => onEdit.mock.calls.at(-1)?.[1] ?? [];
    const layerNode = (layerId: string) => element.querySelector('[data-dce-placement]')!.shadowRoot!.querySelector<HTMLElement>(`[data-sc-layer="${layerId}"]`)!;
    return { element, onEdit, key, shiftClick, button, lastOps, layerNode, work: () => work, header: () => element.querySelector('.dce-ih b')?.textContent,
      unmount: () => act(async () => root.unmount()) };
  }
  const name = (work: DesignWorkV1, layer: string) => layerIdByName(work, frameId, layer);

  it('previews, saves and nudges in canvas axes through nested rotations without rotating the child itself', async () => {
    const work = createPricingWork();
    work.frames[frameId]!.layerTree = { roots: ['outer'], nodes: {
      outer: { kind: 'element', namespace: 'html', tag: 'div', attributes: {}, styles: { rotate: '60deg' }, children: ['inner'] },
      inner: { kind: 'element', namespace: 'html', tag: 'div', attributes: {}, styles: { rotate: '30deg' }, children: ['child'] },
      child: { kind: 'element', namespace: 'html', tag: 'div', attributes: {}, children: [],
        styles: { position: 'absolute', left: '50px', top: '60px', rotate: '15deg' } },
    } };
    const view = await studio({ work, initialSelection: { frameId, layerId: 'child' } });
    try {
      await zoomToActualSize(view.element);
      const child = view.layerNode('child');
      await act(async () => {
        studioPointer(child, 'pointerdown', 80, 90);
        studioPointer(child, 'pointermove', 100, 100);
      });
      expect(view.onEdit).not.toHaveBeenCalled();
      expect([child.style.left, child.style.top]).toEqual(['60px', '40px']);
      await act(async () => studioPointer(child, 'pointerup', 100, 100));
      expect(view.onEdit).toHaveBeenCalledTimes(1);
      const saved = () => view.work().frames[frameId]!.layerTree.nodes.child;
      expect(saved()).toMatchObject({ styles: { left: '60px', top: '40px', rotate: '15deg' } });
      await view.key({ key: 'ArrowDown' });
      expect(saved()).toMatchObject({ styles: { left: '61px', top: '40px' } });
    } finally { await view.unmount(); }
  });

  it.each(['dropped from a rotated container to the root', 'ungrouped from a rotated container'])('keeps a placed child at its drawn position and angle when %s', async mode => {
    const work = createPricingWork();
    work.frames[frameId]!.layerTree = { roots: ['box'], nodes: {
      box: { kind: 'element', namespace: 'html', tag: 'div', attributes: { 'data-name': 'Box' }, children: ['child'],
        styles: { position: 'absolute', left: '100px', top: '80px', width: '300px', height: '240px', rotate: '90deg' } },
      child: { kind: 'element', namespace: 'html', tag: 'div', attributes: { 'data-name': 'Child' }, children: [],
        styles: { position: 'absolute', left: '70px', top: '100px', width: '120px', height: '60px', rotate: '15deg' } },
    } };
    const ungroup = mode.startsWith('ungrouped');
    const view = await studio({ work, initialSelection: { frameId, layerId: ungroup ? 'box' : 'child' } });
    try {
      await zoomToActualSize(view.element);
      // jsdom has no layout. The box rotates the child's centre from (230,210) to (240,180) about (250,200).
      const child = view.layerNode('child');
      const box = view.layerNode('box');
      child.getBoundingClientRect = () => child.parentElement === box
        ? new DOMRect(195.5, 114, 89, 132) : new DOMRect(85.5, 64, 89, 132);
      const drag = (name: string, type: string) => {
        const row = [...view.element.querySelectorAll('[role=treeitem]')].find(item => item.querySelector('.t')?.textContent === name)!;
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: 2 });
        Object.defineProperty(event, 'dataTransfer', { value: { setData() {} } });
        row.dispatchEvent(event);
      };
      if (ungroup) await view.key({ key: 'G', metaKey: true, shiftKey: true });
      else await act(async () => { drag('Child', 'dragstart'); drag('Box', 'dragover'); drag('Box', 'drop'); });
      expect(view.onEdit).toHaveBeenCalledTimes(1);
      const tree = view.work().frames[frameId]!.layerTree;
      expect(tree.roots).toEqual(ungroup ? ['child'] : ['child', 'box']);
      expect(tree.nodes.child).toMatchObject({ styles: { left: '180px', top: '150px', rotate: '105deg' } });
    } finally { await view.unmount(); }
  });

  it('draws text alignment as four marks that keep their names', async () => {
    const work = createPricingWork();
    const view = await studio({ work, initialSelection: { frameId, layerId: name(work, 'Headline') } });
    try {
      const buttons = [...view.element.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Align"] button')];
      expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual(['Left', 'Center', 'Right', 'Justify']);
      expect(buttons.map(button => button.textContent)).toEqual(['', '', '', '']);
      expect(new Set(buttons.map(button => button.querySelector('svg')?.innerHTML)).size).toBe(4);
    } finally { await view.unmount(); }
  });

  it('names the font of the nearest layer around, and only says Inherited when no layer names one', async () => {
    const work = createPricingWork();
    const frame = work.frames[frameId]!;
    frame.layerTree = importDesignHtml('<div style="font-family:Georgia, serif"><div><p data-name="Paragraph">A heading</p></div></div><p data-name="Outside">Text</p>');
    delete (frame.styles as Record<string, string>)['font-family'];
    for (const [layer, label] of [['Paragraph', 'Font: Georgia · Inherited'], ['Outside', 'Font: Inherited']] as const) {
      const view = await studio({ work, initialSelection: { frameId, layerId: name(work, layer) } });
      try {
        expect(view.element.querySelector(`[aria-label="${label}"]`), layer).not.toBeNull();
      } finally { await view.unmount(); }
    }
  });

  it('reads the nearest inherited text alignment without writing it into the selected layer', async () => {
    const work = createPricingWork();
    work.frames[frameId]!.layerTree = importDesignHtml(
      '<div style="text-align:right"><div style="text-align:center"><div><p data-name="Paragraph">A heading</p></div></div></div>',
    );
    const paragraph = name(work, 'Paragraph');
    const view = await studio({ work, initialSelection: { frameId, layerId: paragraph } });
    try {
      expect(view.button('Center').getAttribute('aria-pressed')).toBe('true');
      expect(view.button('Right').getAttribute('aria-pressed')).toBe('false');
      expect(view.onEdit).not.toHaveBeenCalled();
      await act(async () => view.button('Right').click());
      expect(view.onEdit).toHaveBeenCalledExactlyOnceWith(frameId, [
        { op: 'set_styles', nodeId: paragraph, styles: { 'text-align': 'right' } },
      ]);
    } finally { await view.unmount(); }
  });

  it('shows text nobody aligned as left, where the canvas draws it', async () => {
    const work = createPricingWork();
    work.frames[frameId]!.layerTree = importDesignHtml('<p data-name="Paragraph">A heading</p>');
    const view = await studio({ work, initialSelection: { frameId, layerId: name(work, 'Paragraph') } });
    try {
      expect(view.button('Left').getAttribute('aria-pressed')).toBe('true');
    } finally { await view.unmount(); }
  });

  it('keeps inline text alignment in Other styles without a Typography alignment group', async () => {
    const work = createPricingWork();
    work.frames[frameId]!.layerTree = importDesignHtml('<p><span data-name="Inline text" style="text-align:justify">Hello</span></p>');
    const view = await studio({ work, initialSelection: { frameId, layerId: name(work, 'Inline text') } });
    try {
      expect(view.element.querySelector('[role="group"][aria-label="Align"]')).toBeNull();
      const other = [...view.element.querySelectorAll('.dce-sec')].find(section => section.textContent?.startsWith('Other styles'));
      expect(other?.querySelector('.dce-css')?.textContent).toContain('text-alignjustify');
    } finally { await view.unmount(); }
  });

  it('distinguishes justified text from flex distribution in German', async () => {
    setDesignTranslations({ locale: 'de', translations: german });
    try {
      const work = createPricingWork();
      const view = await studio({ work, initialSelection: { frameId, layerId: name(work, 'Headline') } });
      try {
        expect(view.button('Blocksatz')).toBeDefined();
        await act(async () => view.button('Blocksatz').click());
        expect(view.lastOps()).toEqual([{ op: 'set_styles', nodeId: name(work, 'Headline'), styles: { 'text-align': 'justify' } }]);
      } finally { await view.unmount(); }
    } finally { setDesignTranslations({ locale: 'en', translations: {} }); }
  });

  it('aligns the selected text from Typography in one undoable edit', async () => {
    const work = createPricingWork();
    const headline = name(work, 'Headline');
    const subhead = name(work, 'Subhead');
    const view = await studio({ work, initialSelection: { frameId, layerId: headline } });
    try {
      const align = () => view.element.querySelector('[role="group"][aria-label="Align"]');
      expect(align()).not.toBeNull();
      await view.shiftClick('Subhead');
      const control = align()?.querySelector<HTMLButtonElement>('button[aria-label="Justify"]');
      expect(control).toBeTruthy();
      await act(async () => control!.click());
      for (const id of [headline, subhead]) expect(view.layerNode(id).style.textAlign).toBe('justify');
      expect(view.onEdit).toHaveBeenCalledTimes(1);
      const result = editDesignWorkLayers(work, frameId, view.lastOps(), work.frames[frameId]!.frameRevision + 1);
      const undone = editDesignWorkLayers(result.work, frameId, result.inverse, result.work.frames[frameId]!.frameRevision + 1).work;
      expect(undone.frames[frameId]!.layerTree).toEqual(work.frames[frameId]!.layerTree);
    } finally { await view.unmount(); }
  });

  it('aligns and distributes a multi-selection through one layers/edit batch, from the align bar', async () => {
    const work = createPricingWork();
    const view = await studio({ work, initialSelection: { frameId, layerId: name(work, 'Headline') } });
    try {
      await view.shiftClick('Subhead');
      await view.shiftClick('Billing toggle');
      expect(view.header()).toBe('3 layers');
      // At 100% a drawn pixel is a design pixel.
      await view.key({ key: '1', metaKey: true });
      const boxes: Record<string, DOMRect> = {
        Headline: new DOMRect(40, 100, 300, 40), Subhead: new DOMRect(90, 160, 200, 20), 'Billing toggle': new DOMRect(70, 260, 120, 30),
      };
      for (const [layer, box] of Object.entries(boxes)) view.layerNode(name(work, layer)).getBoundingClientRect = () => box;
      const before = view.onEdit.mock.calls.length;
      await act(async () => view.button('Align left').click());
      expect(view.onEdit.mock.calls.length).toBe(before + 1);
      expect(view.lastOps()).toEqual([
        { op: 'set_styles', nodeId: name(work, 'Subhead'), styles: { translate: '-50px 0px' } },
        { op: 'set_styles', nodeId: name(work, 'Billing toggle'), styles: { translate: '-30px 0px' } },
      ]);
      await act(async () => view.button('Distribute vertically').click());
      // Equal 50px gaps between 100–140, 160–180 and 260–290 move Subhead down 30px, on top of its aligned offset.
      expect(view.lastOps()).toEqual([{ op: 'set_styles', nodeId: name(work, 'Subhead'), styles: { translate: '-50px 30px' } }]);
    } finally { await view.unmount(); }
  });

  it('groups rotated siblings at their drawn bounds in the containing block without moving either member', async () => {
    const work = createPricingWork();
    work.frames[frameId]!.layerTree = { roots: ['container'], nodes: {
      container: { kind: 'element', namespace: 'html', tag: 'div', attributes: {}, children: ['a', 'b'],
        styles: { position: 'relative', translate: '200px 120px' } },
      a: { kind: 'element', namespace: 'html', tag: 'div', attributes: { 'data-name': 'First' }, children: [],
        styles: { position: 'absolute', left: '50px', top: '60px', width: '100px', height: '60px', rotate: '90deg' } },
      b: { kind: 'element', namespace: 'html', tag: 'div', attributes: { 'data-name': 'Second' }, children: [],
        styles: { position: 'absolute', left: '150px', top: '100px', width: '100px', height: '40px', rotate: '-90deg' } },
    } };
    const view = await studio({ work, initialSelection: { frameId, layerId: 'a' } });
    try {
      await zoomToActualSize(view.element);
      await view.shiftClick('Second');
      // jsdom has no layout. The rendered corners differ from the CSS left/top because each layer turns about its centre.
      const container = view.layerNode('container');
      container.getBoundingClientRect = () => new DOMRect(200, 120, 400, 300);
      for (const id of ['a', 'b']) Object.defineProperty(view.layerNode(id), 'offsetParent', { value: container });
      view.layerNode('a').getBoundingClientRect = () => new DOMRect(270, 160, 60, 100);
      view.layerNode('b').getBoundingClientRect = () => new DOMRect(380, 190, 40, 100);
      await view.key({ key: 'g', metaKey: true });
      const tree = view.work().frames[frameId]!.layerTree;
      expect(tree.nodes[name(view.work(), 'Group')]).toMatchObject({
        styles: { left: '70px', top: '40px', width: '150px', height: '130px' }, children: ['a', 'b'],
      });
      expect(tree.nodes.a).toMatchObject({ styles: { left: '-20px', top: '20px', rotate: '90deg' } });
      expect(tree.nodes.b).toMatchObject({ styles: { left: '80px', top: '60px', rotate: '-90deg' } });
    } finally { await view.unmount(); }
  });

  it('a Layers menu groups the selection, respects its lock, and ungroups back to the selected children', async () => {
    const work = createPricingWork();
    const headline = name(work, 'Headline');
    const subhead = name(work, 'Subhead');
    const view = await studio({ work, initialSelection: { frameId, layerId: headline } });
    const tree = () => view.work().frames[frameId]!.layerTree;
    const open = async (layer: string) => {
      await act(async () => view.button(`Actions for ${layer}`).click());
      const menu = view.element.querySelector(`[role="menu"][aria-label="${layer} actions"]`)!;
      const item = (label: string) => [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
        .find(button => button.querySelector('.t')?.textContent === label);
      expect(item('Duplicate')?.disabled).toBe(false);
      return item;
    };
    const choose = async (item: Awaited<ReturnType<typeof open>>, action: string) => {
      const before = view.onEdit.mock.calls.length;
      expect(item(action)?.disabled, action).toBe(false);
      await act(async () => item(action)!.click());
      expect(view.onEdit).toHaveBeenCalledTimes(before + 1);
    };
    try {
      await view.shiftClick('Subhead');
      const pair = await open('Headline');
      expect(pair('Ungroup')?.disabled).toBe(true);
      await choose(pair, 'Group');
      expect(view.header()).toBe('Group');
      const group = name(view.work(), 'Group');
      expect(tree().nodes[group]).toMatchObject({ children: [headline, subhead] });
      await choose(await open('Group'), 'Lock');
      expect(tree().nodes[group]).toMatchObject({ attributes: { 'data-design-lock': 'full' } });
      const locked = await open('Group');
      expect(locked('Ungroup')?.disabled).toBe(true);
      await choose(locked, 'Unlock');
      expect(view.onEdit).toHaveBeenLastCalledWith(frameId,
        [{ op: 'set_attributes', nodeId: group, attributes: { 'data-design-lock': null } }], { allowLocked: true });
      await choose(await open('Group'), 'Ungroup');
      expect(tree().nodes[group]).toBeUndefined();
      expect(view.header()).toBe('2 layers');
      await choose(await open('Headline'), 'Lock');
      await view.shiftClick('Nav');
      const acrossParents = await open('Nav');
      expect(acrossParents('Group')?.disabled).toBe(true);
      await choose(acrossParents, 'Lock');
      expect(view.lastOps()).toEqual([{ op: 'set_attributes', nodeId: name(work, 'Nav'), attributes: { 'data-design-lock': 'full' } }]);
      // Opening the menu outside the selection targets Hero alone. Its locked children cannot move.
      const parent = await open('Hero');
      expect(parent('Group')?.disabled).toBe(true);
      await choose(parent, 'Lock');
      const child = await open('Billing toggle');
      expect(child('Group')?.disabled).toBe(true);
      expect(child('Lock')?.disabled).toBe(true);
      expect(child('Unlock')).toBeUndefined();
    } finally { await view.unmount(); }
  });

  it('locks and unlocks a parent selected before its child in a single batch each', async () => {
    const work = createPricingWork();
    const hero = name(work, 'Hero');
    const view = await studio({ work, initialSelection: { frameId, layerId: name(work, 'Headline') } });
    try {
      await act(async () => view.button('Actions for Hero').closest<HTMLElement>('[role=treeitem]')!.click());
      await view.shiftClick('Headline');
      await view.key({ key: 'L', metaKey: true, shiftKey: true });
      for (const id of [hero, name(work, 'Headline')]) {
        expect(view.work().frames[frameId]!.layerTree.nodes[id]).toMatchObject({ attributes: { 'data-design-lock': 'full' } });
      }
      await view.key({ key: 'L', metaKey: true, shiftKey: true });
      expect(view.onEdit).toHaveBeenCalledTimes(2);
      expect(view.work().frames[frameId]!.layerTree).toEqual(work.frames[frameId]!.layerTree);
    } finally { await view.unmount(); }
  });

  it('runs ⌘G, ⇧⌘G, ], [, ⇧⌘H, ⇧⌘L and the arrow keys as one batch each', async () => {
    const work = createPricingWork();
    const headline = name(work, 'Headline');
    const subhead = name(work, 'Subhead');
    const view = await studio({ work, initialSelection: { frameId, layerId: headline } });
    try {
      await view.shiftClick('Subhead');
      let calls = view.onEdit.mock.calls.length;
      const one = () => { expect(view.onEdit.mock.calls.length).toBe(++calls); return view.lastOps(); };
      await view.key({ key: 'g', metaKey: true });
      const grouped = one();
      expect(grouped.map(operation => operation.op)).toEqual(['insert_layers', 'move', 'move']);
      expect(view.header()).toBe('Group');
      await view.key({ key: 'G', metaKey: true, shiftKey: true });
      expect(one().map(operation => operation.op)).toEqual(['move', 'move', 'delete']);
      await act(async () => view.element.querySelectorAll<HTMLElement>('[role=treeitem]').forEach(item => {
        if (item.textContent?.trim().startsWith('Headline')) item.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      }));
      await view.key({ key: ']' });
      expect(one()).toEqual([expect.objectContaining({ op: 'move', nodeId: headline })]);
      await view.key({ key: '[' });
      expect(one()).toEqual([expect.objectContaining({ op: 'move', nodeId: headline })]);
      await view.key({ key: 'ArrowRight', shiftKey: true });
      expect(one()).toEqual([{ op: 'set_styles', nodeId: headline, styles: { translate: '10px 0px' } }]);
      await view.key({ key: 'ArrowUp' });
      expect(one()).toEqual([{ op: 'set_styles', nodeId: headline, styles: expect.objectContaining({ translate: expect.stringMatching(/-1px$/u) }) }]);
      await view.key({ key: 'H', metaKey: true, shiftKey: true });
      expect(one()).toEqual([{ op: 'set_styles', nodeId: headline, styles: { visibility: 'hidden' } }]);
      await view.key({ key: 'L', metaKey: true, shiftKey: true });
      expect(one()).toEqual([{ op: 'set_attributes', nodeId: headline, attributes: { 'data-design-lock': 'full' } }]);
      expect(view.element.querySelector('.dce-lockpill')?.textContent).toContain('Full lock');
      // A locked layer unlocks only through the confirmed path.
      await view.key({ key: 'L', metaKey: true, shiftKey: true });
      expect(view.onEdit).toHaveBeenLastCalledWith(frameId, [{ op: 'set_attributes', nodeId: headline, attributes: { 'data-design-lock': null } }], { allowLocked: true });
      expect(subhead).toBeTruthy();
    } finally { await view.unmount(); }
  });

  it('dismisses the quick shapes menu when the Insert panel closes from the keyboard', async () => {
    const view = await studio();
    try {
      const trigger = view.element.querySelector<HTMLButtonElement>('button[aria-label="Insert"]')!;
      await act(async () => trigger.click());
      expect(view.element.querySelector('[role=menu][aria-label=Insert]')).not.toBeNull();
      const close = view.element.querySelector<HTMLButtonElement>('button[aria-label="Close insert"]')!;
      // Keyboard activation clicks without an outside pointerdown.
      await act(async () => { close.focus(); close.click(); });
      expect(view.element.querySelector('.dci')).toBeNull();
      expect(view.element.querySelector('[role=menu][aria-label=Insert]')).toBeNull();
      await act(async () => trigger.click());
      expect(view.element.querySelector('.dci')).not.toBeNull();
      expect(view.element.querySelector('[role=menu][aria-label=Insert]')).not.toBeNull();
    } finally { await view.unmount(); }
  });

  it('inserts Line, Arrow, Star and Badge from Insert and edits a dashed stroke on the vector', async () => {
    const view = await studio();
    try {
      for (const shape of ['Line', 'Star', 'Badge', 'Arrow']) {
        const panel = await openInsertPanel(view.element, 'icons');
        await act(async () => insertChoice(panel, shape).click());
        const [insert] = view.lastOps();
        expect(insert).toMatchObject({ op: 'insert_layers' });
        expect(view.header()).toBe(shape);
      }
      const arrow = (view.lastOps()[0] as Extract<DesignLayerEditV1, { op: 'insert_layers' }>).layerTree.roots[0]!;
      await act(async () => view.element.querySelector<HTMLButtonElement>('[role="radiogroup"][aria-label="Stroke style"] button:last-child')!.click());
      expect(view.lastOps()).toEqual([{ op: 'set_styles', nodeId: arrow, styles: { 'stroke-dasharray': '14 10', 'stroke-dashoffset': '0' } }]);
      await act(async () => view.button('Thicker').click());
      expect(view.lastOps()).toEqual([{ op: 'set_styles', nodeId: arrow, styles: { 'stroke-width': '5px' } }]);
    } finally { await view.unmount(); }
  });

  it('frames an image (fit and focal point) and replaces it through the host image path', async () => {
    const base = createPricingWork();
    const assetId = 'asset-dunes';
    const work = editDesignWorkLayers({ ...base, assets: [assetId] }, frameId, [{ op: 'insert_layers', parentId: null, layerTree: { roots: ['hero-image'], nodes: {
      'hero-image': { kind: 'element', namespace: 'html', tag: 'img', attributes: { alt: 'Dunes', 'data-name': 'Hero image' }, styles: { width: '296px', height: '296px' }, children: [], assetId },
    } } }], 2).work;
    const onInsertImage = vi.fn<NonNullable<DesignCanvasEditorProps['onInsertImage']>>(async () => ['hero-image']);
    const onInsertMediaSource = vi.fn<NonNullable<DesignCanvasEditorProps['onInsertMediaSource']>>(async () => ['hero-image']);
    const view = await studio({ work, onInsertImage, onInsertMediaSource, initialSelection: { frameId, layerId: 'hero-image' }, resolveAsset: () => null });
    try {
      await act(async () => [...view.element.querySelectorAll<HTMLButtonElement>('.dce-itabs button')].find(tab => tab.textContent === 'Style')!.click());
      await act(async () => view.button('Contain').click());
      expect(view.lastOps()).toEqual([{ op: 'set_styles', nodeId: 'hero-image', styles: { 'object-fit': 'contain' } }]);
      await act(async () => view.button('Middle right').click());
      expect(view.lastOps()).toEqual([{ op: 'set_styles', nodeId: 'hero-image', styles: { 'object-position': '100% 50%' } }]);
      await act(async () => view.button('Replace image').click());
      const panel = view.element.querySelector('.dci')!;
      expect(panel.querySelector('.dci-head')?.textContent).toContain('Hero image · Pricing');
      // Textures can replace an image through the same owner without losing the replacement target.
      expect([...panel.querySelectorAll('[role="tab"]')].map(tab => tab.textContent)).toEqual(['Textures', 'Your uploads']);
      await openInsertPanel(view.element, 'textures');
      await act(async () => insertChoice(panel, 'Grain').click());
      // A media source names no Work asset; only a reused upload does.
      expect(onInsertMediaSource).toHaveBeenCalledWith(expect.objectContaining({ label: 'Grain', size: 'cover' }), { frameId, replace: 'hero-image' }, undefined);
      await act(async () => view.button('Replace image').click());
      await openInsertPanel(view.element, 'uploads');
      const chooser = view.element.querySelector<HTMLInputElement>('input[type="file"][aria-label="Replace image file"]')!;
      const file = new File([new Uint8Array([137, 80, 78, 71])], 'dunes.png', { type: 'image/png' });
      Object.defineProperty(chooser, 'files', { configurable: true, value: [file] });
      await act(async () => chooser.dispatchEvent(new Event('change', { bubbles: true })));
      expect(onInsertImage).toHaveBeenCalledWith(file, { frameId, replace: 'hero-image' });
      expect(view.element.querySelector('.dci')).toBeNull();
    } finally { await view.unmount(); }
  });

  it('draws crossing Fill stops in the same order on the bar and canvas before release', async () => {
    const work = createPricingWork();
    const layerId = name(work, 'Team card');
    const card = work.frames[frameId]!.layerTree.nodes[layerId]!;
    if (card.kind !== 'element') throw new Error('Expected Team card element');
    card.styles.background = 'linear-gradient(90deg, red 20%, gold 60%)';
    const view = await studio({ work, initialSelection: { frameId, layerId } });
    try {
      await act(async () => [...view.element.querySelectorAll<HTMLButtonElement>('.dce-itabs button')]
        .find(tab => tab.textContent === 'Style')!.click());
      await act(async () => view.element.querySelector<HTMLButtonElement>('button[aria-label^="Fill"]')!.click());
      const bar = view.element.querySelector<HTMLElement>('[data-design-fill-bar]')!;
      bar.getBoundingClientRect = () => new DOMRect(0, 0, 100, 10);
      await act(async () => {
        bar.querySelector('[aria-label="Stop 1"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 20 }));
        window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 80 }));
      });
      const expected = 'linear-gradient(90deg, gold 60%, red 80%)';
      expect(view.layerNode(layerId).style.background).toBe(expected);
      expect(bar.style.background).toBe(expected);
      expect(view.onEdit).not.toHaveBeenCalled();
      await act(async () => window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 80 })));
      expect(view.onEdit).toHaveBeenCalledExactlyOnceWith(frameId, [
        { op: 'set_styles', nodeId: layerId, styles: { background: expected } },
      ]);
    } finally { await view.unmount(); }
  });

  it('aligns an auto-layout container from the 3×3 pad', async () => {
    const work = createPricingWork();
    const hero = name(work, 'Hero');
    const view = await studio({ work, initialSelection: { frameId, layerId: hero } });
    try {
      await act(async () => [...view.element.querySelectorAll<HTMLButtonElement>('.dce-itabs button')].find(tab => tab.textContent === 'Style')!.click());
      expect(view.button('Top center').getAttribute('aria-checked')).toBe('true');
      await act(async () => view.button('Top right').click());
      expect(view.lastOps()).toEqual([{ op: 'set_styles', nodeId: hero, styles: { 'justify-content': 'flex-start', 'align-items': 'flex-end' } }]);
    } finally { await view.unmount(); }
  });

  it('phone More opens the same comment list, and a row goes to its thread on its own page', async () => {
    const work = createPricingWork();
    const headline = Object.keys(work.frames.welcome!.layerTree.nodes)[0]!;
    const editor = await mount({ work, chrome: 'touch', initialSelection: null, comments: [{ id: 'guest', frameId: 'welcome', nodeId: headline,
      resolved: false, where: 'Welcome', parent: { kind: 'link-review', artifactId: 'preview-1', shareId: 'share-1', commentId: 'guest' },
      messages: [{ id: 'guest', author: { name: 'Gil', initials: 'GI', color: '#446688' }, at: 'just now', text: 'Also in June?' }] }] });
    const dialog = (label: string) => editor.container.querySelector<HTMLElement>(`[role=dialog][aria-label="${label}"]`);
    try {
      await act(async () => editor.button('More')!.click());
      await act(async () => [...dialog('More')!.querySelectorAll('button')].find(button => button.textContent === 'Comments')!.click());
      await act(async () => dialog('Comments')!.querySelector<HTMLButtonElement>('.dce-cm')!.click());
      expect(dialog('Comments')).toBeNull();
      expect(dialog('Comment thread')!.textContent).toContain('Also in June?');
      expect(editor.container.querySelector<HTMLElement>('[data-dce-placement]')!.dataset.dcePlacement).toMatch(/^welcome:/u);
    } finally { await editor.unmount(); }
  });

  it('phone Ask chooses the active thread when a resolved thread precedes it on the same layer', async () => {
    const work = createPricingWork();
    const hero = name(work, 'Hero');
    const onAskAgent = vi.fn(async () => ({ accepted: true }));
    const activeParent = { kind: 'discussion', discussion: { serverId: 'home', discussionId: 'active' }, messageId: 'active-root' };
    const editor = await mount({ work, chrome: 'touch', initialSelection: { frameId, layerId: hero }, onAskAgent,
      comments: [true, false].map(resolved => ({ id: resolved ? 'resolved' : 'active', frameId, nodeId: hero, resolved,
        where: 'Pricing › Hero', parent: resolved ? { ...activeParent, discussion: { serverId: 'home', discussionId: 'resolved' } } : activeParent,
        messages: [{ id: resolved ? 'resolved-root' : 'active-root', author: { name: 'Pat', initials: 'PA', color: '#446688' },
          at: 'just now', text: resolved ? 'An old resolved decision.' : 'The active decision.' }],
      })) });
    try {
      await act(async () => editor.button('Ask agent')!.click());
      const thread = editor.container.querySelector('[aria-label="Comment thread"]')!;
      expect(thread.textContent).toContain('The active decision.');
      expect(thread.textContent).not.toContain('An old resolved decision.');
      await act(async () => thread.querySelector<HTMLButtonElement>('[aria-label="Send"]')!.click());
      expect(onAskAgent).toHaveBeenCalledWith({ frameId, nodeId: hero }, '', activeParent);
    } finally { await editor.unmount(); }
  });

  it('sends a Studio link-review thread privately to the agent without exposing Resolve', async () => {
    const work = createPricingWork();
    const hero = name(work, 'Hero');
    const onAskAgent = vi.fn(async () => undefined);
    const parent = { kind: 'link-review', artifactId: 'preview-1', shareId: 'share-1', commentId: 'comment-1' };
    const editor = await mount({
      work,
      chrome: 'studio',
      onAskAgent,
      comments: [{
        id: 'link:share-1:comment-1',
        source: 'link',
        frameId,
        nodeId: hero,
        where: 'Pricing › Hero',
        count: 1,
        resolved: false,
        parent,
        messages: [{
          id: 'comment-1',
          author: { name: 'Pat', initials: 'PA', color: '#446688', relation: 'Guest (unverified)' },
          at: 'just now',
          text: 'Could the headline contrast be stronger?',
        }],
      }],
    });
    try {
      const pin = editor.container.querySelector<HTMLButtonElement>('.dce-pin')!;
      expect(pin).not.toBeNull();
      await act(async () => pin.click());
      const ask = editor.button('Send');
      expect(ask).toBeDefined();
      expect(editor.button('Resolve')).toBeUndefined();
      await act(async () => ask!.click());
      expect(onAskAgent).toHaveBeenCalledWith({ frameId, nodeId: hero }, '', parent);
    } finally { await editor.unmount(); }
  });

  it('puts an open comment away while Export / Code is open and gives its typed reply back', async () => {
    const work = createPricingWork();
    const style = document.createElement('style');
    style.textContent = DESIGN_EDITOR_CSS;
    document.head.append(style);
    const editor = await mount({ work, chrome: 'studio', onComment: async () => undefined, comments: [{
      id: 'thread', frameId, nodeId: name(work, 'Hero'), where: 'Pricing › Hero', resolved: false, parent: null,
      messages: [{ id: 'first', author: { name: 'Pat', initials: 'PA', color: '#446688' }, at: 'just now', text: 'A shorter headline?' }],
    }] });
    try {
      await act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-pin')!.click());
      const thread = () => editor.container.querySelector<HTMLElement>('.dce-thread');
      const reply = () => thread()!.querySelector<HTMLTextAreaElement>('textarea')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(reply(), 'Review again in the morning');
        reply().dispatchEvent(new Event('input', { bubbles: true }));
      });
      const drawn = () => Boolean(thread()) && getComputedStyle(thread()!).display !== 'none';
      expect(drawn()).toBe(true);
      await act(async () => editor.button('Export / Code')!.click());
      expect(editor.container.querySelector('[role="dialog"][aria-label="Export"]')).not.toBeNull();
      expect(drawn()).toBe(false);
      await act(async () => editor.button('Export / Code')!.click());
      expect(drawn()).toBe(true);
      expect(reply().value).toBe('Review again in the morning');
    } finally { await editor.unmount(); style.remove(); }
  });

  it('F-C2: folds the right Inspector rail into a compact icon strip while Side Chat is docked without overwriting rightPinned', async () => {
    const work = createPricingWork();
    const editor = await mount({
      work,
      chrome: 'studio',
      sideChatDocked: false,
    });
    try {
      // Default pinned Inspector renders the full right rail.
      expect(editor.container.querySelector('.dce-rail.r:not(.dce-rail-strip)')).not.toBeNull();
      expect(editor.container.querySelector('[data-testid="design-inspector-strip"]')).toBeNull();

      // Docking Side Chat folds the Inspector to its compact icon strip.
      await act(async () => {
        editor.root.render(
          <DesignCanvasEditor
            title="Pricing hero"
            work={work}
            chrome="studio"
            onEdit={editor.onEdit}
            readCode={async () => ''}
            sideChatDocked
          />,
        );
      });
      expect(editor.container.querySelector('[data-testid="design-inspector-strip"]')).not.toBeNull();
      expect(editor.container.querySelector('.dce-rail.r:not(.dce-rail-strip)')).toBeNull();

      // Undocking Side Chat restores the full pinned Inspector rail (pin preference preserved).
      await act(async () => {
        editor.root.render(
          <DesignCanvasEditor
            title="Pricing hero"
            work={work}
            chrome="studio"
            onEdit={editor.onEdit}
            readCode={async () => ''}
            sideChatDocked={false}
          />,
        );
      });
      expect(editor.container.querySelector('[data-testid="design-inspector-strip"]')).toBeNull();
      expect(editor.container.querySelector('.dce-rail.r:not(.dce-rail-strip)')).not.toBeNull();
    } finally { await editor.unmount(); }
  });

  it('folds the Inspector to its strip while the Studio is too narrow for both rails beside the canvas tools', async () => {
    const width = window.innerWidth;
    const resize = async (next: number) => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: next });
      await act(async () => { window.dispatchEvent(new Event('resize')); });
    };
    const editor = await mount({ work: createPricingWork(), chrome: 'studio' });
    try {
      await resize(1440);
      expect(editor.container.querySelector('.dce-rail.r:not(.dce-rail-strip)')).not.toBeNull();
      // A laptop window beside the app's own sidebar: Layers, the Inspector and the tool pill no longer fit.
      await resize(860);
      expect(editor.container.querySelector('[data-testid="design-inspector-strip"]')).not.toBeNull();
      expect(editor.container.querySelector('.dce-rail.r:not(.dce-rail-strip)')).toBeNull();
      await resize(1440);
      expect(editor.container.querySelector('[data-testid="design-inspector-strip"]')).toBeNull();
      // The docked Insert panel takes the left rail's room: beside the app sidebar the tool pill no longer fits with the Inspector.
      await resize(1112);
      expect(editor.container.querySelector('[data-testid="design-inspector-strip"]')).toBeNull();
      await act(async () => editor.container.querySelector<HTMLButtonElement>('.dce-tools button[aria-label="Insert"]')!.click());
      expect(editor.container.querySelector('[data-testid="design-inspector-strip"]')).not.toBeNull();
      await resize(1440);
      expect(editor.container.querySelector('[data-testid="design-inspector-strip"]')).toBeNull();
    } finally {
      await editor.unmount();
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    }
  });
});

describe('Duplicate a read-only Work', () => {
  const duplicateButton = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLButtonElement>('.dce-band button')].find(button => button.textContent === 'Copy to');

  it('offers Copy to in the band only when the host gives the duplicate callback', async () => {
    const without = await mount({ work: createPricingWork(), chrome: 'studio', canEdit: false });
    try { expect(duplicateButton(without.container)).toBeUndefined(); } finally { await without.unmount(); }
    let finish: () => void = () => undefined;
    const onDuplicate = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const viewer = await mount({ work: createPricingWork(), chrome: 'studio', canEdit: false, onDuplicate });
    try {
      const button = duplicateButton(viewer.container)!;
      expect(button.textContent).toBe('Copy to');
      await act(async () => button.click());
      expect(onDuplicate).toHaveBeenCalledTimes(1);
      expect(duplicateButton(viewer.container)!.disabled).toBe(true);
      expect(duplicateButton(viewer.container)!.getAttribute('aria-busy')).toBe('true');
      await act(async () => duplicateButton(viewer.container)!.click());
      expect(onDuplicate).toHaveBeenCalledTimes(1);
      await act(async () => { finish(); await Promise.resolve(); });
      expect(duplicateButton(viewer.container)!.disabled).toBe(false);
    } finally { await viewer.unmount(); }
  });

  it('offers it in the phone More sheet, which stays open until the copy settles', async () => {
    let finish: () => void = () => undefined;
    const onDuplicate = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const viewer = await mount({ work: createPricingWork(), chrome: 'touch', canEdit: false, onDuplicate });
    const inSheet = () => [...viewer.container.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.textContent === 'Copy to');
    try {
      expect(inSheet()).toBeUndefined();
      await act(async () => viewer.container.querySelector<HTMLButtonElement>('.dce-ttop button[aria-label="More"]')!.click());
      await act(async () => inSheet()!.click());
      expect(onDuplicate).toHaveBeenCalledTimes(1);
      expect(inSheet()!.disabled).toBe(true);
      await act(async () => { finish(); await Promise.resolve(); });
      expect(inSheet()).toBeUndefined();
    } finally { await viewer.unmount(); }
  });

  it('says why a duplicate failed through the editor status and lets the person try again', async () => {
    const onEditError = vi.fn();
    const onDuplicate = vi.fn(async () => { throw new Error('Your Home could not make the copy.'); });
    const viewer = await mount({ work: createPricingWork(), chrome: 'studio', canEdit: false, onDuplicate, onEditError });
    try {
      await act(async () => duplicateButton(viewer.container)!.click());
      await act(async () => { await Promise.resolve(); });
      expect(onEditError).toHaveBeenCalledWith('Your Home could not make the copy.');
      expect(duplicateButton(viewer.container)!.disabled).toBe(false);
    } finally { await viewer.unmount(); }
  });
});

it.each([
  ['conic-gradient(red, blue)', true],
  ['repeating-linear-gradient(red, blue)', true],
  ['radial-gradient(circle closest-side, red, blue)', true],
  ['linear-gradient(0.25turn, red, blue)', true],
  ['linear-gradient(red 10px, blue 60px)', true],
  ['radial-gradient(40px at center, red, blue)', true],
  ['radial-gradient(circle at center, red, blue)', false],
  ['linear-gradient(90deg, red, blue)', false],
] as const)('warns only when %s cannot be painted as a mask', async (background, warning) => {
  const work = createPricingWork();
  const frameId = 'pricing-page';
  work.frames[frameId]!.layerTree = { roots: ['source', 'target'], nodes: {
    source: { kind: 'element', namespace: 'html', tag: 'div', children: [], attributes: {}, styles: { width: '100px', height: '100px', background } },
    target: { kind: 'element', namespace: 'html', tag: 'div', children: [], attributes: {}, styles: {} },
  } };
  const onEditError = vi.fn();
  const studio = await mount({ work, chrome: 'studio', initialSelection: { frameId, layerId: 'source' }, onEditError });
  try {
    await act(async () => studio.container.querySelector('.dce')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', ctrlKey: true, metaKey: true, bubbles: true, cancelable: true })));
    expect(studio.onEdit).toHaveBeenCalled();
    if (warning) expect(onEditError).toHaveBeenCalledWith(expect.stringMatching(/gradient.*mask/iu));
    else expect(onEditError).not.toHaveBeenCalled();
  } finally { await studio.unmount(); }
});
