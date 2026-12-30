// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { inlineDesignCascade } from '../../artifacts/designCode.js';
import { exportDesignCode } from '../../artifacts/designExport.js';
import { designProgressiveBlurOf } from './designEffects.js';
import { attachDesignFrameRenderer } from '../../render/renderDesignFrame.js';
import { designGradingOf } from './designGrading.js';
import {
  DesignWorkV1Schema,
  editDesignWorkLayers,
  type DesignLayerEditV1,
  type DesignWorkV1,
} from '../../artifacts/designWorkV1.js';
import { designImageResolver } from '../designPanelCard.js';
import { DesignEffectsSection } from './designEffectsSection.js';
import { addDesignGrading, DESIGN_NEUTRAL_LEVELS } from './designGrading.js';

beforeAll(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});
const roots: Array<{ root: Root; container: HTMLElement }> = [];
afterEach(() => {
  for (const { root, container } of roots.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
  vi.restoreAllMocks();
});

const GLASS_SHADOWS =
  '0 28px 48px -14px rgba(28, 27, 24, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.55)';

function launchCard(): DesignWorkV1 {
  return DesignWorkV1Schema.parse({
    v: 1,
    kind: 'design_work.v1',
    roots: ['slide'],
    nodes: { slide: { kind: 'frame', title: 'Slide 2', children: [] } },
    frames: {
      slide: {
        frameId: 'slide',
        frameRevision: 1,
        stylesheet: '',
        styles: {},
        layerTree: {
          roots: ['glass'],
          nodes: {
            glass: {
              kind: 'element',
              namespace: 'html',
              tag: 'div',
              attributes: { 'data-name': 'Glass card' },
              styles: {
                'border-radius': '28px',
                'box-shadow': GLASS_SHADOWS,
                filter: 'contrast(112%)',
              },
              children: ['headline', 'photo', 'art'],
            },
            headline: {
              kind: 'element',
              namespace: 'html',
              tag: 'h2',
              attributes: { 'data-name': 'Headline' },
              styles: { color: '#ffffff' },
              children: ['copy'],
            },
            copy: { kind: 'text', text: 'Ship previews, not screenshots.' },
            photo: {
              kind: 'element',
              namespace: 'html',
              tag: 'img',
              attributes: { alt: 'Brand shapes', 'data-name': 'Brand shapes' },
              assetId: 'brand-shapes',
              styles: {},
              children: [],
            },
            art: {
              kind: 'element',
              namespace: 'svg',
              tag: 'svg',
              attributes: { viewBox: '0 0 10 10' },
              styles: {},
              children: ['blob'],
            },
            blob: {
              kind: 'element',
              namespace: 'svg',
              tag: 'circle',
              attributes: {
                cx: '5',
                cy: '5',
                r: '4',
                stroke: '#1c1b18',
                'data-name': 'Blob',
              },
              styles: {},
              children: [],
            },
          },
        },
      },
    },
    viewports: [],
    themeModes: [],
    assets: ['brand-shapes'],
  });
}

function mount(
  work: DesignWorkV1,
  layerId: string,
  extra: { resolveAsset?: (id: string) => string | null; phone?: boolean } = {},
) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push({ root, container });
  const onEdit =
    vi.fn<(frameId: string, operations: DesignLayerEditV1[]) => void>();
  const render = (next: DesignWorkV1 = work, tokens = { '--sc-shadow-ink': '#1c1b18' }) => {
    const styles = inlineDesignCascade(next.frames.slide!).get(layerId)!;
    act(() =>
      root.render(
        <DesignEffectsSection
          work={next}
          frameId="slide"
          layerId={layerId}
          styles={styles}
          tokens={tokens}
          onEdit={onEdit}
          {...extra}
        />,
      ),
    );
  };
  render();
  return { container, onEdit, render };
}

const click = (element: Element | null | undefined) => {
  if (!element) throw new Error('element missing');
  act(() => (element as HTMLElement).click());
};
const byLabel = (container: ParentNode, label: string) =>
  container.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const menuItem = (text: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent?.includes(text),
  );
const commit = (input: HTMLInputElement, value: string) => {
  act(() => input.focus());
  act(() => {
    const set = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )!.set!;
    set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => {
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    input.blur();
  });
};
const stylesOf = (call: [string, DesignLayerEditV1[]] | undefined) =>
  (call?.[1][0] as Extract<DesignLayerEditV1, { op: 'set_styles' }>).styles;

describe('Inspector v2 Effects', () => {
  it.each([[undefined, '100'], ['0.45', '45'], ['45%', '45']])('sets how solid a layer is beside its blend mode (%s)', (written, shown) => {
    const work = launchCard();
    const layer = work.frames.slide!.layerTree.nodes.glass!;
    if (layer.kind !== 'element') throw new Error('Expected element');
    if (written) layer.styles = { ...layer.styles, opacity: written };
    const { container, onEdit } = mount(work, 'glass');
    const field = byLabel(container, 'Opacity') as HTMLInputElement;
    expect(field.value).toBe(shown);
    commit(field, '60');
    expect(stylesOf(onEdit.mock.calls.at(-1))).toEqual({ opacity: '0.6' });
    commit(field, '140');
    expect(stylesOf(onEdit.mock.calls.at(-1))).toEqual({ opacity: '1' });
  });

  it.each(['slider', 'reset'])('keeps the angle at zero over a stylesheet rotation via %s', (method) => {
    const work = launchCard();
    work.frames.slide!.stylesheet = 'div { rotate: 37deg; scale: -1 1 }';
    const { container, onEdit, render } = mount(work, 'glass');
    const angle = byLabel(container, 'Angle') as HTMLInputElement;
    expect(angle.value).toBe('37');
    click(byLabel(container, 'Rotate 90°'));
    const turned = editDesignWorkLayers(work, 'slide', onEdit.mock.calls[0]![1], 2).work;
    render(turned);
    expect(angle.value).toBe('127');

    if (method === 'slider') {
      act(() => {
        angle.value = '0';
        angle.dispatchEvent(new Event('input', { bubbles: true }));
        angle.dispatchEvent(new Event('change', { bubbles: true }));
      });
    } else {
      click(byLabel(container, 'Reset rotation'));
    }
    expect(onEdit).toHaveBeenCalledTimes(2);
    const reset = editDesignWorkLayers(turned, 'slide', onEdit.mock.calls[1]![1], 3).work;
    render(reset);
    expect(angle.value).toBe('0');
    expect(inlineDesignCascade(reset.frames.slide!).get('glass')).toMatchObject({
      rotate: 'none',
      scale: '-1 1',
    });
  });

  it.each([
    ['filter', 'Layer blur', 'Background glass', 'backdrop-filter', 'blur(18px)'],
    ['backdrop-filter', 'Background glass', 'Layer blur', 'filter', 'blur(8px)'],
  ])('preserves authored %s when adding, moving or clearing a blur', (raw, blocked, allowed, target, amount) => {
    let saved = launchCard();
    const layer = saved.frames.slide!.layerTree.nodes.glass!;
    if (layer.kind !== 'element') throw new Error('Expected element');
    layer.styles = { [raw]: 'inherit' };
    const { container, onEdit, render } = mount(saved, 'glass');
    const saveAndReopen = (revision: number) => {
      saved = DesignWorkV1Schema.parse(JSON.parse(JSON.stringify(
        editDesignWorkLayers(saved, 'slide', onEdit.mock.calls.at(-1)![1], revision).work,
      )));
      render(saved);
      return inlineDesignCascade(saved.frames.slide!).get('glass')!;
    };

    click(byLabel(container, 'Add effect'));
    click(menuItem(allowed));
    expect(saveAndReopen(2)).toMatchObject({ [raw]: 'inherit', [target]: amount });
    const modes = byLabel(container, 'Blur type')!;
    click([...modes.querySelectorAll('button')].find(button => button.textContent === blocked));
    expect(onEdit).toHaveBeenCalledTimes(1);

    click(byLabel(container, 'Remove blur'));
    const cleared = saveAndReopen(3);
    expect(cleared[raw]).toBe('inherit');
    expect(cleared[target]).toBeUndefined();
    click(byLabel(container, 'Add effect'));
    click(menuItem(blocked));
    expect(onEdit).toHaveBeenCalledTimes(2);
  });

  it('moves blur between editable lists without touching their other adjustments', () => {
    const work = launchCard();
    const layer = work.frames.slide!.layerTree.nodes.glass!;
    if (layer.kind !== 'element') throw new Error('Expected element');
    layer.styles = { filter: 'blur(8px) contrast(112%)', 'backdrop-filter': 'saturate(140%)' };
    const { container, onEdit } = mount(work, 'glass');
    click([...byLabel(container, 'Blur type')!.querySelectorAll('button')].find(button => button.textContent === 'Background glass'));
    const saved = editDesignWorkLayers(work, 'slide', onEdit.mock.calls[0]![1], 2).work;
    expect(inlineDesignCascade(saved.frames.slide!).get('glass')).toMatchObject({
      filter: 'contrast(112%)',
      'backdrop-filter': 'saturate(140%) blur(8px)',
    });
  });

  it('lists several drop shadows and an inner shadow, and Add effect stacks another shadow through set_styles', () => {
    const { container, onEdit } = mount(launchCard(), 'glass');
    const rows = [...container.querySelectorAll('.dce-fx-row .t')].map(
      (row) => row.textContent,
    );
    expect(rows).toEqual(
      expect.arrayContaining(['Drop shadow', 'Inner shadow', 'Filters']),
    );
    click(byLabel(container, 'Add effect'));
    click(menuItem('Drop shadow'));
    const written = stylesOf(onEdit.mock.calls.at(-1));
    expect(written['box-shadow']).toBe(
      `${GLASS_SHADOWS}, 0 8px 24px rgba(28, 27, 24, 0.45)`,
    );
    expect(onEdit.mock.calls.at(-1)![1]).toHaveLength(1);
  });

  it('Follow shape moves a drop shadow from box-shadow to filter: drop-shadow, keeping the other filters', () => {
    const { container, onEdit } = mount(launchCard(), 'glass');
    click(byLabel(container, 'Edit drop shadow 1'));
    click(byLabel(document, 'Follow shape'));
    expect(stylesOf(onEdit.mock.calls.at(-1))).toEqual({
      'box-shadow': 'inset 0 1px 0 rgba(255, 255, 255, 0.55)',
      filter: 'contrast(112%) drop-shadow(0 28px 48px rgba(28, 27, 24, 0.45))',
    });
  });

  it('retains an uneditable filter shadow when adding a box shadow and editing a pixel shadow', () => {
    const seed = launchCard();
    const uneditable = 'drop-shadow(0 0.5rem 8px #000)';
    const work = editDesignWorkLayers(seed, 'slide', [{
      op: 'set_styles', nodeId: 'glass',
      styles: { filter: null, 'box-shadow': null },
    }, {
      op: 'set_stylesheet',
      stylesheet: `div { filter: contrast(112%) ${uneditable} drop-shadow(2px 3px 4px #123) }`,
    }], 2).work;

    const { container, onEdit, render } = mount(work, 'glass');
    click(byLabel(container, 'Add effect'));
    click(menuItem('Drop shadow'));
    const added = editDesignWorkLayers(work, 'slide', onEdit.mock.calls.at(-1)![1], 3).work;
    const styles = inlineDesignCascade(added.frames.slide!).get('glass')!;
    expect(styles['box-shadow']).toBeTruthy();
    expect(styles.filter).toBe(`contrast(112%) ${uneditable} drop-shadow(2px 3px 4px #123)`);

    render(added);
    click(byLabel(container, 'Edit drop shadow 2'));
    commit(byLabel(document, 'Shadow Y') as HTMLInputElement, '9');
    const edited = editDesignWorkLayers(added, 'slide', onEdit.mock.calls.at(-1)![1], 4).work;
    expect(inlineDesignCascade(edited.frames.slide!).get('glass')?.filter)
      .toBe(`contrast(112%) ${uneditable} drop-shadow(2px 9px 4px #123)`);
  });

  it('the shadow editor writes X / Y / Blur / Spread and an ink token', () => {
    const { container, onEdit } = mount(launchCard(), 'glass');
    click(byLabel(container, 'Edit drop shadow 1'));
    commit(byLabel(document, 'Shadow Y') as HTMLInputElement, '12');
    expect(stylesOf(onEdit.mock.calls.at(-1))['box-shadow']).toBe(
      '0 12px 48px -14px rgba(28, 27, 24, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.55)',
    );
  });

  it('Filters resets the adjustments but keeps a grading reference', () => {
    const work = launchCard();
    const graded = editDesignWorkLayers(
      work,
      'slide',
      addDesignGrading(
        work.frames.slide!.layerTree,
        'glass',
        DESIGN_NEUTRAL_LEVELS,
        () => crypto.randomUUID(),
      )!,
      2,
    ).work;
    const { container, onEdit } = mount(graded, 'glass');
    click(byLabel(container, 'Edit filters'));
    click(
      [...document.querySelectorAll('button')].find(
        (button) => button.textContent === 'Reset',
      ),
    );
    expect(stylesOf(onEdit.mock.calls.at(-1)).filter).toMatch(
      /^url\(#grade-[\w-]+\)$/u,
    );
  });

  it('Clip & mask writes a gradient alpha fade at an angle, with its -webkit- twin', () => {
    const { container, onEdit } = mount(launchCard(), 'glass');
    click(byLabel(container, 'Add effect'));
    click(menuItem('Gradient fade'));
    const fade = 'linear-gradient(180deg, #000 45%, transparent 100%)';
    expect(stylesOf(onEdit.mock.calls.at(-1))).toEqual({
      'mask-image': fade,
      '-webkit-mask-image': fade,
    });
  });

  it('lists a gradient fade and a clip as effects, each with its own Remove', () => {
    const work = launchCard();
    const { container, onEdit, render } = mount(work, 'glass');
    const added = ['Gradient fade', 'Clip'].reduce((current, item, index) => {
      click(byLabel(container, 'Add effect'));
      click([...document.querySelectorAll('[role="menuitem"]')].find((row) => row.querySelector('b')?.textContent === item));
      const next = editDesignWorkLayers(current, 'slide', onEdit.mock.calls.at(-1)![1], index + 2).work;
      render(next);
      return next;
    }, work);
    const rows = () => [...container.querySelectorAll('.dce-fx-row')].map((row) =>
      [row.querySelector('.t')?.textContent, row.querySelector('em')?.textContent]);
    expect(rows()).toEqual(expect.arrayContaining([['Mask', 'Gradient fade'], ['Clip', 'Inset']]));
    click(byLabel(container, 'Remove mask'));
    const unmasked = editDesignWorkLayers(added, 'slide', onEdit.mock.calls.at(-1)![1], 4).work;
    render(unmasked);
    expect(rows().map(([title]) => title)).not.toContain('Mask');
    click(byLabel(container, 'Remove clip'));
    render(editDesignWorkLayers(unmasked, 'slide', onEdit.mock.calls.at(-1)![1], 5).work);
    expect(rows().map(([title]) => title)).not.toContain('Clip');
    expect(inlineDesignCascade(added.frames.slide!).get('glass')).toHaveProperty('mask-image');
  });

  it('composes grading over a class filter and keeps the filter on removal', () => {
    const seed = launchCard();
    const work = editDesignWorkLayers(seed, 'slide', [{
      op: 'set_styles', nodeId: 'glass', styles: { filter: null },
    }, {
      op: 'set_attributes', nodeId: 'glass', attributes: { class: 'card' },
    }, {
      op: 'set_stylesheet', stylesheet: '.card { filter: contrast(112%) }',
    }], 2).work;
    const { container, onEdit, render } = mount(work, 'glass');
    click(byLabel(container, 'Add effect'));
    click(menuItem('Color grading'));
    const graded = editDesignWorkLayers(work, 'slide', onEdit.mock.calls.at(-1)![1], 3);
    const reopened = DesignWorkV1Schema.parse(JSON.parse(JSON.stringify(graded.work)));
    expect(inlineDesignCascade(reopened.frames.slide!).get('glass')?.filter)
      .toMatch(/^url\(#[^)]+\) contrast\(112%\)$/u);
    render(reopened);
    click(byLabel(container, 'Remove color grading'));
    const removed = editDesignWorkLayers(reopened, 'slide', onEdit.mock.calls.at(-1)![1], 4);
    expect(inlineDesignCascade(removed.work.frames.slide!).get('glass')?.filter).toBe('contrast(112%)');
    const undo = editDesignWorkLayers(removed.work, 'slide', removed.inverse, 5);
    expect(inlineDesignCascade(undo.work.frames.slide!).get('glass')?.filter)
      .toBe(inlineDesignCascade(reopened.frames.slide!).get('glass')?.filter);
    const redo = editDesignWorkLayers(undo.work, 'slide', undo.inverse, 6).work;
    expect(inlineDesignCascade(redo.frames.slide!).get('glass')?.filter).toBe('contrast(112%)');
  });

  it('keeps a Duotone shadow linked when the current Design colour changes', () => {
    let saved = launchCard();
    const { container, onEdit, render } = mount(saved, 'blob');
    const light = { '--sc-shadow-ink': '#563cd1' };
    const dark = { '--sc-shadow-ink': '#7f99ee' };
    const edited = { '--sc-shadow-ink': '#214135' };
    const saveAndReopen = (revision: number) => {
      saved = DesignWorkV1Schema.parse(JSON.parse(JSON.stringify(
        editDesignWorkLayers(saved, 'slide', onEdit.mock.calls.at(-1)![1], revision).work,
      )));
      render(saved, light);
    };

    click(byLabel(container, 'Add effect'));
    click(menuItem('Color grading'));
    saveAndReopen(2);
    click([...byLabel(container, 'Grading')!.querySelectorAll('button')].find(button => button.textContent === 'Duotone'));
    saveAndReopen(3);
    const picker = byLabel(container, 'Shadows token');
    expect(picker).not.toBeNull();
    click(picker);
    click(document.querySelector('[role="menuitemradio"]'));
    saveAndReopen(4);

    const host = document.createElement('div');
    const reader = attachDesignFrameRenderer(host);
    try {
      const frame = saved.frames.slide!;
      expect(designGradingOf(frame.layerTree, 'blob')).toMatchObject({
        shadows: 'var(--sc-shadow-ink)', highlights: '#f3b48f',
      });
      for (const tokens of [light, dark, edited]) {
        render(saved, tokens);
        expect((byLabel(container, 'Shadows colour') as HTMLInputElement).value).toBe(tokens['--sc-shadow-ink']);
        expect((byLabel(container, 'Highlights colour') as HTMLInputElement).value).toBe('#f3b48f');

        reader.render({ frame, width: 390, height: 600, tokens });
        const scene = host.shadowRoot!.querySelector<HTMLElement>('[data-sc-frame]')!;
        expect(scene.style.getPropertyValue('--sc-shadow-ink')).toBe(tokens['--sc-shadow-ink']);
        expect([...scene.querySelectorAll('feFlood')].map(node => node.getAttribute('flood-color')))
          .toEqual(['var(--sc-shadow-ink)', '#f3b48f']);

        const { code } = exportDesignCode('svg', { frame, tokens, nodeId: 'blob', viewport: { width: 390, height: 600 } });
        expect(code).toContain(`--sc-shadow-ink:${tokens['--sc-shadow-ink']}`);
        expect(code).toContain('flood-color="var(--sc-shadow-ink)"');
        expect(code).toContain('flood-color="#f3b48f"');
      }
    } finally {
      reader.dispose();
    }
  });

  it('on a phone Add effect is a page in the sheet that leads back to Style', () => {
    const { container, onEdit } = mount(launchCard(), 'glass', { phone: true });
    click(byLabel(container, 'Add effect'));
    const page = () => container.querySelector('.dce-fx-page');
    expect(page()?.textContent).toContain('Drop shadow');
    expect(container.querySelector('.dce-lmenu')).toBeNull();
    click(byLabel(page()!, 'Style'));
    expect(page()).toBeNull();
    expect(document.activeElement).toBe(byLabel(container, 'Add effect'));
    expect(onEdit).not.toHaveBeenCalled();
    click(byLabel(container, 'Add effect'));
    click([...page()!.querySelectorAll('button')].find((row) => row.textContent?.includes('Inner shadow')));
    expect(page()).toBeNull();
    expect(stylesOf(onEdit.mock.calls.at(-1))['box-shadow']).toContain('inset 0 1px 2px');
  });

  it('text effects appear for a text layer only: gradient text, glyph outline and text shadow', () => {
    const text = mount(launchCard(), 'headline');
    click(
      text.container.querySelector(
        '[role="radiogroup"][aria-label="Text fill"] button:last-child',
      ),
    );
    expect(stylesOf(text.onEdit.mock.calls.at(-1))).toMatchObject({
      'background-clip': 'text',
      '-webkit-background-clip': 'text',
      color: 'transparent',
    });
    click(byLabel(text.container, 'Outline'));
    expect(stylesOf(text.onEdit.mock.calls.at(-1))['-webkit-text-stroke']).toBe(
      '1px rgba(28, 27, 24, 0.55)',
    );
    click(byLabel(text.container, 'Text shadow'));
    expect(stylesOf(text.onEdit.mock.calls.at(-1))['text-shadow']).toBe(
      '0 3px 10px rgba(28, 27, 24, 0.45)',
    );
    const image = mount(launchCard(), 'photo');
    expect(image.container.textContent).not.toContain('Text fill');
  });

  it('preserves the rest of a stylesheet text-shadow list through blur and colour edits', () => {
    const work = launchCard();
    const tail = '2px 6px 12px blue';
    work.frames.slide!.stylesheet = `h2 { text-shadow: 1px 2px 3px red, ${tail} }`;
    const { container, onEdit, render } = mount(work, 'headline');
    commit(byLabel(container, 'Text shadow blur') as HTMLInputElement, '7');
    const blurred = editDesignWorkLayers(work, 'slide', onEdit.mock.calls.at(-1)![1], 2).work;
    expect(inlineDesignCascade(blurred.frames.slide!).get('headline')?.['text-shadow'])
      .toBe(`1px 2px 7px red, ${tail}`);

    render(blurred);
    commit(byLabel(container, 'Text shadow colour value') as HTMLInputElement, '#00ff00');
    const recoloured = editDesignWorkLayers(blurred, 'slide', onEdit.mock.calls.at(-1)![1], 3);
    const reopened = DesignWorkV1Schema.parse(JSON.parse(JSON.stringify(recoloured.work)));
    expect(inlineDesignCascade(reopened.frames.slide!).get('headline')?.['text-shadow'])
      .toBe(`1px 2px 7px #00ff00, ${tail}`);
    const undo = editDesignWorkLayers(reopened, 'slide', recoloured.inverse, 4);
    expect(inlineDesignCascade(undo.work.frames.slide!).get('headline')?.['text-shadow'])
      .toBe(`1px 2px 7px red, ${tail}`);
    const redo = editDesignWorkLayers(undo.work, 'slide', undo.inverse, 5).work;
    expect(inlineDesignCascade(redo.frames.slide!).get('headline')?.['text-shadow'])
      .toBe(`1px 2px 7px #00ff00, ${tail}`);
  });

  it('Add effect › Color grading and Progressive blur are each one atomic layers/edit batch', () => {
    const { container, onEdit } = mount(launchCard(), 'glass');
    click(byLabel(container, 'Add effect'));
    click(menuItem('Color grading'));
    expect(
      onEdit.mock.calls.at(-1)![1].map((operation) => operation.op),
    ).toEqual(['insert_layers', 'set_styles']);
    click(byLabel(container, 'Add effect'));
    click(menuItem('Progressive blur'));
    const batch = onEdit.mock.calls.at(-1)![1];
    expect(batch.map((operation) => operation.op)).toEqual([
      'set_styles',
      'insert_layers',
    ]);
    const work = editDesignWorkLayers(launchCard(), 'slide', batch, 2).work;
    expect(DesignWorkV1Schema.safeParse(work).success).toBe(true);
  });

  it('dragging an end of the fade ramp writes the fade once, on release', () => {
    const blurred = mount(launchCard(), 'glass');
    click(byLabel(blurred.container, 'Add effect'));
    click(menuItem('Progressive blur'));
    const work = editDesignWorkLayers(launchCard(), 'slide', blurred.onEdit.mock.calls.at(-1)![1], 2).work;
    const { container, onEdit } = mount(work, 'glass');
    const [clear] = container.querySelectorAll<HTMLInputElement>('.dce-fade input');
    const drag = (value: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(clear, value);
      clear!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    drag('20');
    drag('30');
    expect(onEdit).not.toHaveBeenCalled();
    act(() => { clear!.dispatchEvent(new Event('pointerup', { bubbles: true })); });
    expect(onEdit).toHaveBeenCalledTimes(1);
    const next = editDesignWorkLayers(work, 'slide', onEdit.mock.calls[0]![1], 3).work;
    expect(designProgressiveBlurOf(next.frames.slide!.layerTree, 'glass')?.fade.from).toBe(30);
  });
});

describe('Levels histogram (image layers only, on demand)', () => {
  function stubImagePipeline() {
    Object.defineProperty(HTMLImageElement.prototype, 'decode', {
      configurable: true,
      value: () => Promise.resolve(),
    });
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(
      64,
    );
    vi.spyOn(
      HTMLImageElement.prototype,
      'naturalHeight',
      'get',
    ).mockReturnValue(32);
    const getImageData = vi.fn(
      (_x: number, _y: number, width: number, height: number) => ({
        data: new Uint8ClampedArray(width * height * 4).fill(200),
      }),
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
      getImageData,
    } as never);
    return getImageData;
  }
  const graded = (layerId: string) => {
    const work = launchCard();
    return editDesignWorkLayers(
      work,
      'slide',
      addDesignGrading(
        work.frames.slide!.layerTree,
        layerId,
        DESIGN_NEUTRAL_LEVELS,
        () => crypto.randomUUID(),
      )!,
      2,
    ).work;
  };

  it('reads the selected image once and does no work on later redraws', async () => {
    const getImageData = stubImagePipeline();
    const resolveAsset = vi.fn(() => 'blob:brand-shapes');
    const view = mount(graded('photo'), 'photo', { resolveAsset });
    await act(async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    expect(
      view.container.querySelector('[aria-label="Tonal histogram"]'),
    ).not.toBeNull();
    expect(getImageData).toHaveBeenCalledTimes(1);
    // Canvas redraws re-render the Inspector with fresh style objects; the histogram is not read again.
    view.render();
    view.render();
    await act(async () => {
      await Promise.resolve();
    });
    expect(getImageData).toHaveBeenCalledTimes(1);
  });

  it('shows no histogram (and reads nothing) for vector, text and frame layers', async () => {
    const getImageData = stubImagePipeline();
    for (const layerId of ['blob', 'headline', 'glass']) {
      const view = mount(graded(layerId), layerId, {
        resolveAsset: () => 'blob:brand-shapes',
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(view.container.textContent).toContain('Color grading');
      expect(
        view.container.querySelector('[aria-label="Tonal histogram"]'),
      ).toBeNull();
    }
    expect(getImageData).not.toHaveBeenCalled();
  });

  it('samples from the mounted media owner without a second image decode and survives Inspector remount/selection changes', async () => {
    const getImageData = stubImagePipeline();
    const decode = vi.fn(() => Promise.resolve());
    Object.defineProperty(HTMLImageElement.prototype, 'decode', {
      configurable: true,
      value: decode,
    });
    const assets = new Map([
      ['brand-shapes', { mime: 'image/png', bytes: Uint8Array.of(137, 80, 78, 71) }],
    ]);
    const resolveAsset = designImageResolver(() => assets) as ReturnType<typeof designImageResolver> & {
      registerImage?: (assetId: string, image: HTMLImageElement) => void;
    };
    const mountedImg = document.createElement('img');
    Object.defineProperty(mountedImg, 'complete', { configurable: true, value: true });
    mountedImg.src = resolveAsset('brand-shapes')!;
    resolveAsset.registerImage?.('brand-shapes', mountedImg);

    const work = graded('photo');
    const first = mount(work, 'photo', { resolveAsset });
    await act(async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    expect(
      first.container.querySelector('[aria-label="Tonal histogram"]'),
    ).not.toBeNull();
    // Sampled directly from the already-mounted <img>: 0 extra image decodes, 1 pixel read.
    expect(decode).toHaveBeenCalledTimes(0);
    expect(getImageData).toHaveBeenCalledTimes(1);

    // Remounting the Inspector (e.g. after switching selection away and back) reuses the mounted media owner's sample.
    const second = mount(work, 'photo', { resolveAsset });
    await act(async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    expect(
      second.container.querySelector('[aria-label="Tonal histogram"]'),
    ).not.toBeNull();
    expect(decode).toHaveBeenCalledTimes(0);
    expect(getImageData).toHaveBeenCalledTimes(1);
  });
});
