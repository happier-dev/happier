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
import { editDesignWorkLayers, type DesignLayerEditV1, type DesignLayerTreeV1 } from '../../artifacts/designWorkV1.js';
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
      await act(async () => editor.container.querySelector<HTMLButtonElement>('button[aria-label="Export format"]')!.click());
      const formats = editor.container.querySelector('[role="menu"][aria-label="Export formats"]')!;
      await act(async () => [...formats.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
        .find(option => option.textContent === 'tokens-json')!.click());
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
      expect(body().querySelector('button[aria-label="Width sizing"]')!.closest('.dce-size')!.classList.contains('fill')).toBe(true);
      expect(body().querySelector('button[aria-label="Height sizing"]')!.closest('.dce-size')!.classList.contains('hug')).toBe(true);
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
      await act(async () => body().querySelector<HTMLButtonElement>('button[aria-label="Width sizing"]')!.click());
      await act(async () => [...body().querySelectorAll<HTMLButtonElement>('[role="menu"][aria-label="Width sizing options"] [role="menuitemradio"]')]
        .find(option => option.textContent === 'Hug')!.click());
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
      const well = editor.container.querySelector<HTMLInputElement>('.dce-tokcap input[type="color"]')!;
      expect(well.value).toBe('#2d4a3e');
      await scrub(well, '#112233');
      for (const root of roots()) expect(root.style.getPropertyValue('--sc-primary')).toBe('#112233');
      expect(onSetTokens).not.toHaveBeenCalled();
      await act(async () => well.dispatchEvent(new Event('change', { bubbles: true })));
      expect(onSetTokens).toHaveBeenCalledTimes(1);
      expect(onSetTokens).toHaveBeenLastCalledWith('light', expect.objectContaining({ '--sc-primary': '#112233' }));

      const slider = (token: string) => editor.container.querySelector<HTMLInputElement>(`input[type="range"][aria-label="${token}"]`)!;
      await scrub(slider('--radius'), '20');
      for (const root of roots()) expect(root.style.getPropertyValue('--sc-radius')).toBe('20px');
      await act(async () => slider('--radius').dispatchEvent(new Event('change', { bubbles: true })));
      expect(onSetTokens).toHaveBeenLastCalledWith('light', expect.objectContaining({ '--sc-radius': '20px' }));

      expect(slider('--font-weight').step).toBe('100');
      await scrub(slider('--font-weight'), '700');
      for (const root of roots()) expect(root.style.getPropertyValue('--sc-font-weight')).toBe('700');
      await scrub(slider('--text-size'), '1.25');
      for (const root of roots()) expect(root.style.getPropertyValue('--sc-text-size')).toBe('1.25rem');
      await act(async () => slider('--text-size').dispatchEvent(new Event('change', { bubbles: true })));
      expect(onSetTokens).toHaveBeenCalledTimes(3);
      expect(onSetTokens).toHaveBeenLastCalledWith('light', expect.objectContaining({ '--sc-text-size': '1.25rem' }));
    } finally {
      await editor.unmount();
    }
  });

  it('Tokens: an OKLCH colour scrubs its lightness, chroma and hue live and writes the whole colour once', async () => {
    const work = createPricingWork();
    work.themeModes[0]!.tokens = { ...work.themeModes[0]!.tokens, '--sc-primary': 'oklch(0.62 0.14 152)' };
    const onSetTokens = vi.fn();
    const editor = await mount({ work, chrome: 'studio', initialSelection: null, initialToken: '--sc-primary', onSetTokens });
    try {
      const lightness = editor.container.querySelector<HTMLInputElement>('.dce-tokcap input[type="range"][aria-label="Lightness"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(lightness, '0.5');
        lightness.dispatchEvent(new Event('input', { bubbles: true }));
      });
      const root = editor.container.querySelector<HTMLElement>('[data-dce-placement]')!.shadowRoot!.querySelector<HTMLElement>('[data-sc-frame]')!;
      expect(root.style.getPropertyValue('--sc-primary')).toBe('oklch(0.5 0.14 152)');
      expect(onSetTokens).not.toHaveBeenCalled();
      await act(async () => lightness.dispatchEvent(new Event('change', { bubbles: true })));
      expect(onSetTokens).toHaveBeenCalledWith('light', expect.objectContaining({ '--sc-primary': 'oklch(0.5 0.14 152)' }));
    } finally {
      await editor.unmount();
    }
  });

  it('Download saves the frame in view as design.html, design.svg, tokens.css, DESIGN.md or frame.png from Export / Code', async () => {
    const work = createPricingWork();
    const readCode = vi.fn(async (_frameId: string, format: string) => `code:${format}`);
    const editor = await mount({ work, chrome: 'studio', readCode,
      initialSelection: { frameId: 'pricing-page', layerId: layerIdByName(work, 'pricing-page', 'Start a Team') } });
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
        await act(async () => [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
          .find(item => item.textContent?.includes(name))!.click());
      };
      for (const name of ['design.html', 'design.svg', 'tokens.css', 'DESIGN.md']) await choose(name);
      expect(readCode.mock.calls.map(call => [call[0], call[1], call[4]])).toEqual(expect.arrayContaining([
        ['pricing-page', 'html-css', undefined], ['pricing-page', 'svg', undefined],
        ['pricing-page', 'css-tokens', undefined], ['pricing-page', 'design-md', undefined],
      ]));
      expect(saved.map(file => file.name)).toEqual(['design.html', 'design.svg', 'tokens.css', 'DESIGN.md']);
      expect(saved.map(file => file.blob.type)).toEqual(['text/html', 'image/svg+xml', 'text/css', 'text/markdown']);
      expect(await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.readAsText(saved[2]!.blob);
      })).toBe('code:css-tokens');
      expect(editor.container.querySelectorAll('select, dialog')).toHaveLength(0);

      // frame.png draws the frame's SVG export on a canvas; jsdom has no image decoder or 2D canvas, so both stand in.
      const drawn = vi.fn<(image: HTMLImageElement) => void>();
      const image = HTMLImageElement.prototype as { decode?: () => Promise<void> };
      const hadDecode = 'decode' in image;
      if (!hadDecode) image.decode = async () => undefined;
      const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
        .mockReturnValue({ drawImage: drawn } as unknown as CanvasRenderingContext2D);
      const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob')
        .mockImplementation((done) => done(new Blob(['png'], { type: 'image/png' })));
      try {
        await choose('frame.png');
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
        expect(readCode.mock.calls.at(-1)?.[1]).toBe('svg');
        expect(drawn).toHaveBeenCalledTimes(1);
        expect(drawn.mock.calls[0]?.[0].src).toBe('data:image/svg+xml;base64,Y29kZTpzdmc=');
        expect(saved.at(-1)?.name).toBe('frame.png');
        expect(saved.at(-1)?.blob.type).toBe('image/png');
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
});

/** One pointer press (down then up) at a viewport point, as the canvas receives it. */
function pressAt(target: Element, x: number, y: number) {
  for (const type of ['pointerdown', 'pointerup'] as const) {
    const event = new MouseEvent(type, { bubbles: true, composed: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === 'pointerdown' ? 1 : 0 });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    target.dispatchEvent(event);
  }
}
function key(init: KeyboardEventInit) {
  document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
}

describe('Studio canvas tools', () => {
  const pressed = (editor: Awaited<ReturnType<typeof mount>>) =>
    editor.container.querySelector('.dce-tools .tb[aria-pressed=true]')?.getAttribute('aria-label');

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
    initialCamera={{ x: 0, y: 0, zoom: 1 }} initialSelection={{ frameId, layerId }} onEdit={onEdit} readCode={async () => ''} />);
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
  const drag = (source: string, target: string, y: number) => {
    const dataTransfer = { setData() {}, effectAllowed: '', dropEffect: '' };
    for (const [type, element] of [['dragstart', row(source)], ['dragover', row(target)], ['drop', row(target)]] as const) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: y });
      Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
      element.dispatchEvent(event);
    }
  };
  try {
    await act(async () => editor.button('Find a layer')?.click());
    const search = editor.container.querySelector<HTMLInputElement>('input[placeholder*="Find"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'Find');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(row('Hidden')).toBeUndefined();
    await act(async () => drag('Find first', 'Find last', 2));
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
        await act(async () => element.querySelector<HTMLButtonElement>('.dce-tools button[aria-label="Insert"]')!.click());
        await act(async () => item(element, 'Insert', name)!.click());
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

  it('Image opens a hidden image chooser and inserts the chosen file through onInsertImage, from the menu and from I', async () => {
    const onInsertImage = vi.fn<NonNullable<DesignCanvasEditorProps['onInsertImage']>>(async () => undefined);
    const studio = await live({ onInsertImage });
    try {
      const chooser = studio.element.querySelector<HTMLInputElement>('input[type="file"][aria-label="Insert image"]')!;
      expect(chooser.hidden).toBe(true);
      expect(chooser.accept).toBe('image/png,image/jpeg,image/webp,image/svg+xml');
      const opened = vi.spyOn(chooser, 'click').mockImplementation(() => undefined);
      await studio.choose('Image');
      expect(opened).toHaveBeenCalledTimes(1);
      await key(studio.element.querySelector('.dce')!, { key: 'i' });
      expect(opened).toHaveBeenCalledTimes(2);
      const file = new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' });
      Object.defineProperty(chooser, 'files', { configurable: true, value: [file] });
      await act(async () => chooser.dispatchEvent(new Event('change', { bubbles: true })));
      expect(onInsertImage).toHaveBeenCalledWith(file, { frameId, parentId: null });
    } finally { await studio.unmount(); }
  });

  it('Insert on a blank page seeds its first frame with the shape, and an image waits for that frame', async () => {
    const onCreateFrame = vi.fn(async (_pageId: string | null, _layerTree?: DesignLayerTreeV1) => 'seeded');
    const onInsertImage = vi.fn<NonNullable<DesignCanvasEditorProps['onInsertImage']>>(async () => undefined);
    const studio = await live({ initialPageId: 'components', onCreateFrame, onInsertImage });
    try {
      await studio.choose('Rectangle');
      expect(studio.onEdit).not.toHaveBeenCalled();
      expect(onCreateFrame).toHaveBeenLastCalledWith('components', expect.objectContaining({ roots: [expect.any(String)] }));
      const seeded = onCreateFrame.mock.calls.at(-1)![1]!;
      expect(seeded.nodes[seeded.roots[0]!]).toMatchObject({ tag: 'div', styles: { width: '160px', height: '100px' } });
      await studio.choose('Image');
      const chooser = studio.element.querySelector<HTMLInputElement>('input[type="file"][aria-label="Insert image"]')!;
      const file = new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' });
      Object.defineProperty(chooser, 'files', { configurable: true, value: [file] });
      await act(async () => chooser.dispatchEvent(new Event('change', { bubbles: true })));
      expect(onCreateFrame).toHaveBeenLastCalledWith('components');
      expect(onInsertImage).toHaveBeenCalledWith(file, { frameId: 'seeded', parentId: null });
    } finally { await studio.unmount(); }
  });

  it('the Fill token picker lists the mode’s colour tokens with swatches and binds the chosen one through set_styles', async () => {
    const work = createPricingWork();
    const layerId = layerIdByName(work, frameId, 'Team card');
    const editor = await mount({ work, chrome: 'studio', canEdit: true, initialSelection: { frameId, layerId } });
    try {
      const trigger = editor.container.querySelector<HTMLButtonElement>('button[aria-label="Background token"]')!;
      await act(async () => trigger.click());
      const rows = [...menu(editor.container, 'Background tokens')!.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
      const names = rows.map(row => row.textContent);
      expect(names).toEqual(expect.arrayContaining([expect.stringContaining('--primary'), expect.stringContaining('--card')]));
      expect(names.some(name => name?.includes('--radius'))).toBe(false);
      expect(rows.every(row => row.querySelector<HTMLElement>('.sw')?.style.background)).toBe(true);
      expect(rows.find(row => row.textContent?.includes('--card'))?.getAttribute('aria-checked')).toBe('true');
      await act(async () => rows.find(row => row.textContent?.includes('--primary'))!.click());
      expect(editor.onEdit).toHaveBeenLastCalledWith(frameId, [{ op: 'set_styles', nodeId: layerId, styles: { background: 'var(--sc-primary)' } }]);
      expect(menu(editor.container, 'Background tokens')).toBeNull();
    } finally { await editor.unmount(); }
    const viewer = await mount({ work, chrome: 'studio', canEdit: false, initialSelection: { frameId, layerId } });
    try {
      expect(viewer.container.querySelector('button[aria-label="Background token"]')).toBeNull();
    } finally { await viewer.unmount(); }
  });

  it('L-R4-1 the zoom pill has one readout whose menu offers 100% and Fit, beside − and +; ⌘1 / Ctrl+1 set 100% too', async () => {
    const editor = await mount({ work: createPricingWork(), chrome: 'studio', initialCamera: { x: 0, y: 0, zoom: 0.28 } });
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
      expect(editor.container.querySelector('button[aria-label="Background token"]')).toBeNull();
      const well = editor.container.querySelector<HTMLInputElement>('input[type="color"][aria-label="Background colour"]')!;
      expect(well).not.toBeNull();
      expect(editor.container.querySelector('input[aria-label="Background"]')).not.toBeNull();
      expect(editor.container.querySelector('.dce-ins')!.textContent).toContain('Link a design system');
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
    const editor = await mount({ work, chrome: 'studio', canEdit: true, initialCamera: { x: 0.4, y: 0.3, zoom: 1 } });
    try {
      const host = editor.container.querySelector<HTMLElement>('[data-dce-placement]')!;
      const layer = (id: string) => host.shadowRoot!.querySelector<HTMLElement>(`[data-sc-layer="${id}"]`)!;
      layer('moved').getBoundingClientRect = () => new DOMRect(25.2, 30.6, 20, 20);
      layer('still').getBoundingClientRect = () => new DOMRect(60.7, 30.6, 20.3, 20);
      const press = (target: Element, type: string, x: number, y: number) => target.dispatchEvent(new MouseEvent(type, {
        bubbles: true, composed: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y,
      }));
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
