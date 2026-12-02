import { act, Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  createCheckoutFlowResult,
  createPricingHeroResult,
} from '../../testkit/designResults.js';
import { createPricingWork, layerIdByName } from '../../testkit/pricingWork.js';
import {
  DesignCanvasEditor,
  type DesignCanvasEditorProps,
} from './DesignCanvasEditor.js';
import { parseDesignCssLines } from './designEditorParts.js';

beforeAll(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const container of containers.splice(0)) container.remove();
});

async function mount(
  props: Partial<DesignCanvasEditorProps> &
    Pick<DesignCanvasEditorProps, 'work' | 'chrome'>,
) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const onEdit = vi.fn();
  const onMix = vi.fn();
  const commits = vi.fn();
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <Profiler id="Design canvas" onRender={commits}><DesignCanvasEditor
        title="Pricing hero"
        onEdit={onEdit}
        onMix={onMix}
        readCode={async () => ''}
        {...props}
      /></Profiler>,
    );
  });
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
    onEdit,
    onMix,
    commits,
    button,
    unmount: () => act(async () => root.unmount()),
  };
}

function pressLayer(container: HTMLElement, layerId: string) {
  const node = [...container.querySelectorAll('[data-dce-placement]')]
    .map((host) =>
      host.shadowRoot?.querySelector(`[data-sc-layer="${layerId}"]`),
    )
    .find(Boolean) as HTMLElement;
  const event = new MouseEvent('pointerdown', {
    bubbles: true,
    composed: true,
    cancelable: true,
    clientX: 10,
    clientY: 10,
    buttons: 1,
  });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  node.dispatchEvent(event);
  const up = new MouseEvent('pointerup', {
    bubbles: true,
    composed: true,
    clientX: 10,
    clientY: 10,
  });
  Object.defineProperty(up, 'pointerId', { value: 1 });
  node.dispatchEvent(up);
}

describe('DesignCanvasEditor', () => {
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

  it('opens the hidden Figma picker from the toolbar without replacing Export / Code', async () => {
    const onImportFigma = vi.fn();
    const editor = await mount({ work: createPricingWork(), chrome: 'studio', onImportFigma });
    try {
      const input = editor.container.querySelector<HTMLInputElement>('input[type=file]')!;
      expect(input.hidden).toBe(true);
      const open = vi.spyOn(input, 'click');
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
      const send = editor.button('Send to session')!;
      expect(send.disabled).toBe(true);
      await act(async () => send.click());
      expect(editor.container.querySelector('[role="region"][aria-label="Markup"]')?.textContent).toContain('1 mark');
    } finally { await editor.unmount(); }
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

  it('Targeted Mix: Select to Mix, press parts on two variants, chips and badges follow, Mix selected sends them', async () => {
    const work = createPricingHeroResult();
    const header = layerIdByName(work, 'f1', 'Header');
    const editor = await mount({
      work,
      chrome: 'details',
      showLevels: true,
      focusNodeId: 'hero',
      onImplement: vi.fn(),
      comments: [{ id: 'thread', frameId: 'f1', nodeId: header, where: 'Header', resolved: false, messages: [], parent: null }],
    });
    expect(
      editor.container.querySelectorAll('[data-dce-placement]'),
    ).toHaveLength(3);
    await act(async () => editor.button('Select to Mix')!.click());
    await act(async () =>
      pressLayer(editor.container, header),
    );
    await act(async () =>
      pressLayer(editor.container, layerIdByName(work, 'f2', 'PlanCard')),
    );
    const chips = [
      ...editor.container.querySelectorAll('.dce-mixbar .dce-chip'),
    ].map((chip) => chip.textContent);
    expect(chips).toEqual(['#1 · Header', '#2 · PlanCard']);
    expect(
      [...editor.container.querySelectorAll('.dce-mixbadge')].map(
        (badge) => badge.textContent,
      ),
    ).toEqual(['✓ #1 · Header', '✓ #2 · PlanCard']);
    const viewport = editor.container.querySelector('[aria-label="Design canvas"]')!;
    const pin = viewport.querySelector('.dce-pin');
    const badges = [...viewport.querySelectorAll('.dce-mixbadge')];
    expect(pin).not.toBeNull();
    expect(badges).toHaveLength(2);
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
    expect([...viewport.querySelectorAll('.dce-mixbadge')]).toEqual(badges);
    await act(async () => editor.button('Mix selected')!.click());
    expect(editor.onMix).toHaveBeenCalledWith(
      [
        expect.objectContaining({ label: '#1 · Header', frameId: 'f1' }),
        expect.objectContaining({ label: '#2 · PlanCard', frameId: 'f2' }),
      ],
      '',
    );
    expect(editor.container.querySelector('.dce-mixbar')).toBeNull();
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

  it('Phone: the Layers sheet replaces the pill and draws 30 pt rows with an eye per row', async () => {
    const work = createPricingWork();
    const editor = await mount({
      work,
      chrome: 'touch',
      initialSheet: 'layers',
      initialSelection: {
        frameId: 'pricing-page',
        layerId: layerIdByName(work, 'pricing-page', 'Start a Team'),
      },
    });
    expect(editor.container.querySelector('.dce-tpill')).toBeNull();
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
    expect(editor.container.querySelector('.dce-tpill')).not.toBeNull();
    expect(
      editor.container.querySelector('.dce-tquick')?.textContent,
    ).toContain('Style');
    await editor.unmount();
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
      const picker = editor.container.querySelector<HTMLSelectElement>('select[aria-label="Export format"]')!;
      await act(async () => {
        picker.value = 'tokens-json';
        picker.dispatchEvent(new Event('change', { bubbles: true }));
      });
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
        .find((candidate) => (candidate.querySelector(':scope > i')?.textContent ?? '') === lead);
      // At rest every value field carries a value: unset properties wait behind their section's +.
      expect([...body().querySelectorAll<HTMLInputElement>('.dce-f input')].filter((input) => input.value === '')).toEqual([]);
      for (const unset of ['Gradient', 'Blend', 'Rotate', 'Filter', 'Backdrop', 'Stroke']) expect(field(unset)).toBeUndefined();
      // Sizing reads as a mode: the card grows along its row, and its height hugs its content.
      expect(body().querySelector<HTMLSelectElement>('select[aria-label="Width sizing"]')!.value).toBe('fill');
      expect(body().querySelector<HTMLSelectElement>('select[aria-label="Height sizing"]')!.value).toBe('hug');
      // A bound fill reads by its token name beside its swatch, and a typed token name writes the binding.
      const fill = body().querySelector<HTMLInputElement>('.dce-f input[aria-label="Background"]')!;
      expect(fill.value).toBe('--card');
      expect(fill.closest('.dce-f')!.querySelector('.sw')).not.toBeNull();
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        setter.call(fill, '--muted');
        fill.dispatchEvent(new Event('input', { bubbles: true }));
        fill.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      });
      expect(editor.onEdit).toHaveBeenLastCalledWith('pricing-page', [{ op: 'set_styles', nodeId: layerId, styles: { background: 'var(--sc-muted)' } }]);
      // Choosing Hug pins the width to its content and stops the row from growing it.
      const width = body().querySelector<HTMLSelectElement>('select[aria-label="Width sizing"]')!;
      await act(async () => {
        width.value = 'hug';
        width.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(editor.onEdit).toHaveBeenLastCalledWith('pricing-page', [{ op: 'set_styles', nodeId: layerId, styles: { width: 'fit-content', 'flex-grow': '0' } }]);
      // The section's + reveals every property it can still take, so the full Inspector stays one press away.
      await act(async () => editor.button('Add effects property')!.click());
      for (const revealed of ['Rotate', 'Filter', 'Backdrop']) expect(field(revealed)).toBeDefined();
      expect(field('Blend')).toBeUndefined();
      await act(async () => editor.button('Add fill property')!.click());
      expect(field('Blend')).toBeDefined();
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
      const zoom = editor.container.querySelector('.dce-levels .dce-zoomctl output')!;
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
    ).toEqual({ 'z-index': null, filter: 'blur(4px)' });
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
    expect(onAddViewport).toHaveBeenLastCalledWith('pricing-page');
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

  it('Phone tokens: the radius token is a slider that writes once, when the drag ends', async () => {
    const work = createPricingWork();
    const onSetTokens = vi.fn();
    const editor = await mount({ work, chrome: 'touch', initialSheet: 'tokens', initialTokenView: 'grid', initialSelection: null, onSetTokens });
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
    expect(onSetTokens).toHaveBeenCalledWith('light', expect.objectContaining({ '--sc-radius': '16px' }));
    await editor.unmount();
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
});
