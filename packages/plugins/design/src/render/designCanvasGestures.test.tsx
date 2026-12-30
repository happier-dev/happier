// @vitest-environment jsdom

import { act, Profiler, useRef, useEffect, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { importDesignHtml } from '../artifacts/designMarkup.js';
import { DesignFrameV1Schema, editLayers } from '../artifacts/designWorkV1.js';

import {
  attachDesignCanvasGestures,
  type DesignCanvasCommit,
} from './designCanvasGestures.js';
import {
  bindLiveGeometryText,
  bindWorldTransform,
  createDesignCanvasStore,
  type DesignCanvasStore,
} from './designCanvasStore.js';

beforeAll(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

function pointer(
  type: string,
  init: {
    x: number;
    y: number;
    id?: number;
    buttons?: number;
    button?: number;
    pointerType?: string;
    target?: Element;
    altKey?: boolean;
  },
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: init.x,
    clientY: init.y,
    buttons: init.buttons ?? (type === 'pointerup' ? 0 : 1),
    button: init.button ?? 0,
    altKey: init.altKey,
  });
  Object.defineProperty(event, 'pointerId', { value: init.id ?? 1 });
  Object.defineProperty(event, 'pointerType', {
    value: init.pointerType ?? 'mouse',
  });
  (init.target ?? document.body).dispatchEvent(event);
  return event;
}

function inlineStyleValue(property: string, value: string): string {
  const { style } = document.createElement('div');
  style.setProperty(property, value);
  return style.getPropertyValue(property);
}

type Fixture = {
  store: DesignCanvasStore;
  viewport: HTMLElement;
  world: HTMLElement;
  card: HTMLElement;
  readout: HTMLElement;
  commits: DesignCanvasCommit[];
  selections: Array<readonly string[]>;
  renders: { count: number };
  rowRenders: Map<string, number>;
  root: Root;
  container: HTMLElement;
};

const containers: HTMLElement[] = [];
afterEach(() => {
  for (const container of containers.splice(0)) container.remove();
});

function LayerRow({
  store,
  id,
  renders,
}: {
  store: DesignCanvasStore;
  id: string;
  renders: Map<string, number>;
}) {
  const hovered = useSyncExternalStore(
    (listener) => store.subscribeHover(id, listener),
    () => store.hover() === id,
  );
  renders.set(id, (renders.get(id) ?? 0) + 1);
  return (
    <div data-row={id} data-hovered={hovered ? 'yes' : 'no'}>
      {id}
    </div>
  );
}

/** A minimal editor: the React tree mounts the canvas once; every gesture runs on refs and the store. */
async function mountEditor(siblings: HTMLElement[] = [], layerStyles?: (id: string) => Readonly<Record<string, string>>): Promise<Fixture> {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const store = createDesignCanvasStore({ camera: { x: 0, y: 0, zoom: 1 } });
  const commits: DesignCanvasCommit[] = [];
  const selections: Array<readonly string[]> = [];
  const renders = { count: 0 };
  const rowRenders = new Map<string, number>();
  const refs: Partial<
    Pick<Fixture, 'viewport' | 'world' | 'card' | 'readout'>
  > = {};

  function Canvas() {
    const viewport = useRef<HTMLDivElement>(null);
    const world = useRef<HTMLDivElement>(null);
    const card = useRef<HTMLDivElement>(null);
    const readout = useRef<HTMLSpanElement>(null);
    useEffect(() => {
      const v = viewport.current!;
      const w = world.current!;
      const c = card.current!;
      Object.assign(refs, {
        viewport: v,
        world: w,
        card: c,
        readout: readout.current!,
      });
      // jsdom has no layout: give the viewport and the card fixed boxes the way a browser would report them.
      v.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
      c.getBoundingClientRect = () => {
        const { x, y, zoom } = store.camera();
        return new DOMRect(
          x + 100 * zoom,
          y + 100 * zoom,
          200 * zoom,
          120 * zoom,
        );
      };
      const unbindWorld = bindWorldTransform(w, store);
      const unbindReadout = bindLiveGeometryText(readout.current!, store);
      const detach = attachDesignCanvasGestures({
        viewport: v,
        store,
        hitTest: (event) =>
          (event.target as Element)
            .closest('[data-layer]')
            ?.getAttribute('data-layer') ?? null,
        layerElement: (id) => id === 'card' ? c : siblings.find(node => node.dataset.layer === id) ?? null,
        snapSiblings: () => siblings,
        ...(layerStyles ? { layerStyles } : {}),
        layersInRect: (rect) =>
          rect.width > 50 && rect.height > 50 ? ['card'] : [],
        onSelect: (ids) => {
          selections.push(ids);
          store.setSelection(ids);
        },
        onCommit: (commit) => {
          commits.push(commit);
        },
      });
      return () => {
        detach();
        unbindWorld();
        unbindReadout();
      };
    }, []);
    return (
      <div ref={viewport} data-viewport>
        <div ref={world} data-world>
          <div ref={card} data-layer="card">
            Team plan
          </div>
          <div data-layer="badge">Most popular</div>
        </div>
        <span ref={readout} data-readout />
      </div>
    );
  }

  const root = createRoot(container);
  await act(async () => {
    root.render(
      <Profiler
        id="editor"
        onRender={() => {
          renders.count += 1;
        }}
      >
        <Canvas />
        <LayerRow store={store} id="card" renders={rowRenders} />
        <LayerRow store={store} id="badge" renders={rowRenders} />
      </Profiler>,
    );
  });
  return {
    store,
    commits,
    selections,
    renders,
    rowRenders,
    root,
    container,
    ...(refs as Required<typeof refs>),
  };
}

describe('design canvas gestures', () => {
  it('pans the world with the hand tool across many pointer moves with zero React commits', async () => {
    const f = await mountEditor();
    f.store.setTool('hand');
    const committed = f.renders.count;
    await act(async () => {
      pointer('pointerdown', { x: 400, y: 300, target: f.viewport });
      for (let i = 1; i <= 60; i += 1)
        pointer('pointermove', {
          x: 400 + i,
          y: 300 + i * 2,
          target: f.viewport,
        });
      pointer('pointerup', { x: 460, y: 420, target: f.viewport });
    });
    expect(f.renders.count).toBe(committed);
    expect(f.store.camera()).toEqual({ x: 60, y: 120, zoom: 1 });
    expect(f.world.style.transform).toBe(
      'translate3d(60px, 120px, 0px) scale(1)',
    );
    expect(f.commits).toEqual([]);
    await act(async () => f.root.unmount());
  });

  it('zooms about the pointer with ctrl-wheel and pans with a plain wheel, clamped to 10%–800%', async () => {
    const f = await mountEditor();
    const focus = { x: 300, y: 200 };
    const worldPointBefore = {
      x: (focus.x - f.store.camera().x) / f.store.camera().zoom,
      y: (focus.y - f.store.camera().y) / f.store.camera().zoom,
    };
    f.viewport.dispatchEvent(
      new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        clientX: focus.x,
        clientY: focus.y,
        deltaY: -100,
        ctrlKey: true,
      }),
    );
    const zoomed = f.store.camera();
    expect(zoomed.zoom).toBeGreaterThan(1);
    expect((focus.x - zoomed.x) / zoomed.zoom).toBeCloseTo(
      worldPointBefore.x,
      6,
    );
    expect((focus.y - zoomed.y) / zoomed.zoom).toBeCloseTo(
      worldPointBefore.y,
      6,
    );

    f.viewport.dispatchEvent(
      new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaX: 30,
        deltaY: 40,
      }),
    );
    expect(f.store.camera().x).toBeCloseTo(zoomed.x - 30, 6);
    expect(f.store.camera().y).toBeCloseTo(zoomed.y - 40, 6);

    for (let i = 0; i < 40; i += 1)
      f.viewport.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          clientX: 10,
          clientY: 10,
          deltaY: -500,
          ctrlKey: true,
        }),
      );
    expect(f.store.camera().zoom).toBe(8);
    for (let i = 0; i < 80; i += 1)
      f.viewport.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          clientX: 10,
          clientY: 10,
          deltaY: 500,
          ctrlKey: true,
        }),
      );
    expect(f.store.camera().zoom).toBe(0.1);
    await act(async () => f.root.unmount());
  });

  it('pinches with two touch pointers about their midpoint', async () => {
    const f = await mountEditor();
    pointer('pointerdown', {
      x: 300,
      y: 300,
      id: 1,
      pointerType: 'touch',
      target: f.viewport,
    });
    pointer('pointerdown', {
      x: 500,
      y: 300,
      id: 2,
      pointerType: 'touch',
      target: f.viewport,
    });
    pointer('pointermove', {
      x: 200,
      y: 300,
      id: 1,
      pointerType: 'touch',
      target: f.viewport,
    });
    pointer('pointermove', {
      x: 600,
      y: 300,
      id: 2,
      pointerType: 'touch',
      target: f.viewport,
    });
    const camera = f.store.camera();
    expect(camera.zoom).toBeCloseTo(2, 6);
    // the world point under the midpoint (400, 300) stays under it
    expect((400 - camera.x) / camera.zoom).toBeCloseTo(400, 6);
    pointer('pointerup', {
      x: 200,
      y: 300,
      id: 1,
      pointerType: 'touch',
      target: f.viewport,
    });
    pointer('pointerup', {
      x: 600,
      y: 300,
      id: 2,
      pointerType: 'touch',
      target: f.viewport,
    });
    await act(async () => f.root.unmount());
  });

  it('drags a selected layer live (X/Y readout, no React commits) and commits one move in design pixels', async () => {
    const f = await mountEditor();
    f.store.setCamera({ x: 0, y: 0, zoom: 2 });
    await act(async () => {
      pointer('pointerdown', { x: 250, y: 250, target: f.card });
      pointer('pointerup', { x: 250, y: 250, target: f.card });
    });
    expect(f.selections).toEqual([['card']]);
    const committed = f.renders.count;
    const rowsBefore = new Map(f.rowRenders);
    await act(async () => {
      pointer('pointerdown', { x: 250, y: 250, target: f.card });
      for (let i = 1; i <= 40; i += 1)
        pointer('pointermove', { x: 250 + i, y: 250 + i, target: f.card });
    });
    expect(f.card.style.translate).toBe('20px 20px');
    expect(f.readout.textContent).toBe('X 120  Y 120  W 200  H 120');
    expect(f.renders.count).toBe(committed);
    expect(f.rowRenders).toEqual(rowsBefore);
    await act(async () => {
      pointer('pointerup', { x: 290, y: 290, target: f.card });
    });
    expect(f.commits).toEqual([
      { changes: [{ layerId: 'card', styles: { translate: '20px 20px' } }] },
    ]);
    expect(f.card.style.translate).toBe('');
    expect(f.store.geometry()).toEqual({
      layerId: 'card',
      x: 100,
      y: 100,
      width: 200,
      height: 120,
    });
    await act(async () => f.root.unmount());
  });

  it('resizes from a handle with a live size preview and commits once', async () => {
    const f = await mountEditor();
    f.store.setSelection(['card']);
    const handle = document.createElement('i');
    handle.setAttribute('data-design-handle', 'se');
    f.viewport.append(handle);
    f.card.style.width = '200px';
    pointer('pointerdown', { x: 300, y: 220, target: handle });
    for (let i = 1; i <= 10; i += 1)
      pointer('pointermove', {
        x: 300 + i * 3,
        y: 220 + i * 2,
        target: handle,
      });
    expect(f.card.style.width).toBe('230px');
    expect(f.card.style.height).toBe('140px');
    expect(f.readout.textContent).toBe('X 100  Y 100  W 230  H 140');
    pointer('pointerup', { x: 330, y: 240, target: handle });
    expect(f.commits).toEqual([
      { changes: [{ layerId: 'card', styles: { width: '230px', height: '140px' } }] },
    ]);
    expect(f.card.style.width).toBe('200px');
    expect(f.card.style.height).toBe('');
    await act(async () => f.root.unmount());
  });

  it.each([
    ['se', { right: '20px', bottom: '30px' }, { right: '0px', bottom: '10px' }, 'X 100  Y 100  W 220  H 140'],
    ['nw', { right: '20px', bottom: '30px' }, {}, 'X 120  Y 120  W 180  H 100'],
    ['se', { left: '100px', top: '100px' }, {}, 'X 100  Y 100  W 220  H 140'],
    ['nw', { left: '100px', top: '100px' }, { left: '120px', top: '120px' }, 'X 120  Y 120  W 180  H 100'],
  ] as const)('resizes from %s with authored insets, moving only the dragged edges (%j)', async (edge, insets, changed, readout) => {
    const styles = { position: 'absolute', width: '200px', height: '120px', ...insets };
    const f = await mountEditor([], () => styles);
    f.store.setSelection(['card']);
    const handle = document.createElement('i');
    handle.setAttribute('data-design-handle', edge);
    f.viewport.append(handle);
    for (const [property, value] of Object.entries(styles)) f.card.style.setProperty(property, value);
    const start = edge === 'se' ? { x: 300, y: 220 } : { x: 100, y: 100 };
    const end = { x: start.x + 20, y: start.y + 20 };
    const size = edge === 'se' ? { width: '220px', height: '140px' } : { width: '180px', height: '100px' };
    const expected = { ...styles, ...changed, ...size };
    try {
      pointer('pointerdown', { ...start, target: handle });
      pointer('pointermove', { ...end, target: handle });
      for (const [property, value] of Object.entries(expected)) expect(f.card.style.getPropertyValue(property)).toBe(value);
      expect(f.card.style.translate).toBe('');
      expect(f.readout.textContent).toBe(readout);
      pointer('pointerup', { ...end, target: handle });
      expect(f.commits).toEqual([{ changes: [{ layerId: 'card', styles: { ...changed, ...size } }] }]);
      const tree = importDesignHtml(`<div style="${Object.entries(styles)
        .map(([key, value]) => `${key}: ${value}`).join('; ')}"></div>`);
      const nodeId = tree.roots[0]!;
      const frame = DesignFrameV1Schema.parse({
        frameId: 'frame', frameRevision: 1, layerTree: tree, styles: {}, stylesheet: '',
      });
      const edited = editLayers(frame, [{ op: 'set_styles', nodeId, styles: f.commits[0]!.changes[0]!.styles }], 2);
      const reopened = DesignFrameV1Schema.parse(JSON.parse(JSON.stringify(edited.frame)));
      expect(reopened.layerTree.nodes[nodeId]).toMatchObject({ styles: expected });
      const undo = editLayers(reopened, edited.inverse, 3);
      expect(undo.frame.layerTree.nodes[nodeId]).toMatchObject({ styles });
      expect(editLayers(undo.frame, undo.inverse, 4).frame.layerTree.nodes[nodeId]).toMatchObject({ styles: expected });
    } finally {
      await act(async () => f.root.unmount());
    }
  });

  it('drags a gradient handle through any angle with zero React commits and commits one property on pointerup', async () => {
    const f = await mountEditor([], () => ({ 'background-image': 'linear-gradient(90deg, #000 0%, #fff 100%)' }));
    f.store.setSelection(['card']);
    const end = document.createElement('i');
    end.setAttribute('data-design-gradient-handle', 'end');
    end.setAttribute('data-design-gradient-property', 'background-image');
    end.setAttribute('data-design-gradient-kind', 'fill');
    end.setAttribute('data-design-gradient-layer', 'card');
    const start = document.createElement('i');
    start.setAttribute('data-design-gradient-handle', 'start');
    f.viewport.append(start, end);
    const committed = f.renders.count;
    const rowsBefore = new Map(f.rowRenders);
    // The card is 200 × 120 at (100, 100); the 90° vector runs from its left-middle to its right-middle.
    await act(async () => {
      pointer('pointerdown', { x: 300, y: 160, target: end });
      for (let i = 1; i <= 40; i += 1)
        pointer('pointermove', { x: 300 - i * 2.5, y: 160 - i * 1.5, target: end });
    });
    // End now sits at the card's top centre: the angle is atan2(100, 60) ≈ 59°, any degree, no snapping to 45°.
    expect(f.card.style.getPropertyValue('background-image')).toMatch(/^linear-gradient\(59deg, .+ 13\.\d+%, .+ 63\.\d+%\)$/u);
    expect(end.style.left).toBe('200px');
    expect(end.style.top).toBe('100px');
    expect(start.style.left).toBe('100px');
    expect(f.renders.count).toBe(committed);
    expect(f.rowRenders).toEqual(rowsBefore);
    expect(f.commits).toEqual([]);
    const previewed = f.card.style.getPropertyValue('background-image');
    await act(async () => {
      pointer('pointerup', { x: 200, y: 100, target: end });
    });
    const committedGradient = f.commits[0]?.changes[0]?.styles['background-image'];
    expect(committedGradient).toMatch(/^linear-gradient\(59deg, #000 13\.\d+%, #fff 63\.\d+%\)$/u);
    expect(f.commits).toEqual([{ changes: [{ layerId: 'card', styles: { 'background-image': committedGradient },
      attributes: { 'data-design-gradient': expect.stringContaining('background-image') } }] }]);
    expect(inlineStyleValue('background-image', committedGradient!)).toBe(previewed);
    expect(f.card.style.getPropertyValue('background-image')).toBe('');
    await act(async () => f.root.unmount());
  });

  it.each([
    ['radial', 'card', 'background-image', 'radius', 'radial-gradient(circle 40px at 50% 50%, #000 0%, #fff 100%)'],
    ['conic', 'card', 'background-image', 'angle', 'conic-gradient(from 0deg at 50% 50%, #000 0%, #fff 100%)'],
    ['mask', 'card', 'mask-image', 'end', 'linear-gradient(180deg, #000 0%, transparent 100%)'],
    ['progressive', 'band', 'mask-image', 'end', 'linear-gradient(180deg, transparent 0%, #000 100%)'],
  ] as const)('drags the %s target with zero React commits and restores the preview until one write', async (kind, layerId, property, handle, css) => {
    const band = document.createElement('div');
    band.dataset.layer = 'band';
    band.getBoundingClientRect = () => new DOMRect(100, 100, 200, 120);
    const f = await mountEditor([band], id => id === layerId ? {
      [property]: css, ...(property === 'mask-image' ? { '-webkit-mask-image': css } : {}),
    } : { 'background-image': 'linear-gradient(90deg, red, blue)' });
    const node = layerId === 'band' ? band : f.card;
    if (layerId === 'band') f.card.append(band);
    node.style.setProperty(property, css);
    if (property === 'mask-image') node.style.setProperty('-webkit-mask-image', css);
    f.store.setSelection(['card']);
    const end = document.createElement('i');
    end.setAttribute('data-design-gradient-handle', handle);
    end.setAttribute('data-design-gradient-property', property);
    end.setAttribute('data-design-gradient-kind', kind === 'radial' || kind === 'conic' ? 'fill' : kind);
    end.setAttribute('data-design-gradient-layer', layerId);
    f.viewport.append(end);
    const rendered = f.renders.count;
    const prior = node.style.getPropertyValue(property);
    function drag() {
      pointer('pointerdown', { x: 200, y: 180, target: end });
      for (let i = 1; i <= 20; i++) pointer('pointermove', { x: 200 + i, y: 180 + i, target: end });
    }
    await act(async () => { drag(); });
    const preview = node.style.getPropertyValue(property);
    expect(preview).not.toBe('');
    expect(preview).not.toBe(prior);
    expect(f.renders.count).toBe(rendered);
    expect(f.commits).toEqual([]);
    await act(async () => { pointer('pointercancel', { x: 220, y: 200, target: end }); });
    expect(node.style.getPropertyValue(property)).toBe(prior);
    expect(f.commits).toEqual([]);
    await act(async () => {
      drag();
      pointer('pointerup', { x: 220, y: 200, target: end });
    });
    const committedGradient = f.commits[0]?.changes[0]?.styles[property];
    expect(committedGradient).toBeDefined();
    expect(inlineStyleValue(property, committedGradient!)).toBe(preview);
    expect(f.commits).toEqual([{ changes: [{ layerId, styles: {
      [property]: committedGradient,
      ...(property === 'mask-image' ? { '-webkit-mask-image': committedGradient } : {}),
    }, ...(property === 'mask-image' ? { attributes: { 'data-design-gradient': expect.stringContaining(property) } } : {}) }] }]);
    expect(f.renders.count).toBe(rendered);
    await act(async () => f.root.unmount());
  });

  it('keeps the Inspector angle field, dial and Fill row following a live drag without React commits', async () => {
    const f = await mountEditor([], () => ({ 'background-image': 'linear-gradient(90deg, #000 0%, #fff 100%)' }));
    f.store.setSelection(['card']);
    const end = document.createElement('i');
    end.setAttribute('data-design-gradient-handle', 'end');
    end.setAttribute('data-design-gradient-property', 'background-image');
    end.setAttribute('data-design-gradient-kind', 'fill');
    end.setAttribute('data-design-gradient-layer', 'card');
    f.viewport.append(end);
    // The Inspector's followers for this property (they live outside the viewport, in the same editor).
    const host = document.createElement('div');
    host.innerHTML = '<input data-design-gradient-follow="background-image" data-follow="angle" value="90">'
      + '<span data-design-gradient-follow="background-image" data-follow="label">Linear · 90°</span>'
      + '<i data-design-gradient-follow="background-image" data-follow="dial" style="--a:90deg"></i>'
      + '<input data-design-gradient-follow="mask-image" data-follow="angle" value="7">';
    f.viewport.parentElement!.append(host);
    const [angle, label, dial, other] = [...host.children] as HTMLElement[];
    const committed = f.renders.count;
    await act(async () => {
      pointer('pointerdown', { x: 300, y: 160, target: end });
      pointer('pointermove', { x: 200, y: 100, target: end });
    });
    expect((angle as HTMLInputElement).value).toBe('59');
    expect(label!.textContent).toBe('Linear · 59°');
    expect(dial!.style.getPropertyValue('--a')).toBe('59deg');
    expect((other as HTMLInputElement).value).toBe('7');
    expect(f.renders.count).toBe(committed);
    // A cancelled drag puts the followers back with the handles.
    await act(async () => { pointer('pointercancel', { x: 200, y: 100, target: end }); });
    expect((angle as HTMLInputElement).value).toBe('90');
    expect(label!.textContent).toBe('Linear · 90°');
    expect(f.commits).toEqual([]);
    host.remove();
    await act(async () => f.root.unmount());
  });

  it('a press on the gradient line adds a stop there and drags it, as one commit on pointerup', async () => {
    const f = await mountEditor([], () => ({ 'background-image': 'linear-gradient(90deg, #000000 0%, #ffffff 100%)' }));
    f.store.setSelection(['card']);
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('data-design-gradient-line', '');
    line.setAttribute('data-design-gradient-property', 'background-image');
    line.setAttribute('data-design-gradient-kind', 'fill');
    line.setAttribute('data-design-gradient-layer', 'card');
    f.viewport.append(line);
    // The card is 200 × 120 at (100, 100): x = 150 is a quarter along the 90° vector.
    await act(async () => { pointer('pointerdown', { x: 150, y: 160, target: line }); });
    expect(f.card.style.getPropertyValue('background-image'))
      .toBe(inlineStyleValue(
        'background-image',
        'linear-gradient(90deg, #000000 0%, color-mix(in srgb, #000000, #ffffff 25%) 25%, #ffffff 100%)',
      ));
    await act(async () => { pointer('pointermove', { x: 160, y: 150, target: line }); });
    await act(async () => { pointer('pointerup', { x: 160, y: 150, target: line }); });
    expect(f.commits).toEqual([{ changes: [{ layerId: 'card', styles: {
      'background-image': 'linear-gradient(90deg, #000000 0%, color-mix(in srgb, #000000, #ffffff 25%) 30%, #ffffff 100%)',
    }, attributes: { 'data-design-gradient': '{"background-image":[0,0.5,1,0.5]}' } }] }]);
    // A plain click (no move) still adds the stop.
    f.commits.length = 0;
    await act(async () => { pointer('pointerdown', { x: 250, y: 160, target: line }); });
    await act(async () => { pointer('pointerup', { x: 250, y: 160, target: line }); });
    expect(f.commits).toHaveLength(1);
    expect(f.commits[0]!.changes[0]!.styles['background-image']).toContain('75%, #ffffff 100%)');
    await act(async () => f.root.unmount());
  });

  it('previews crossed and tied gradient stops in visual order while dragging the same handle back', async () => {
    const css = 'linear-gradient(90deg, red 0%, gold 30%, blue 70%, black 100%)';
    const f = await mountEditor([], () => ({ 'background-image': css }));
    f.store.setSelection(['card']);
    const handle = document.createElement('i');
    handle.setAttribute('data-design-gradient-handle', 'stop:1');
    handle.setAttribute('data-design-gradient-property', 'background-image');
    handle.setAttribute('data-design-gradient-kind', 'fill');
    handle.setAttribute('data-design-gradient-layer', 'card');
    f.viewport.append(handle);
    try {
      pointer('pointerdown', { x: 160, y: 160, target: handle });
      const move = (x: number, stops: string) => {
        pointer('pointermove', { x, y: 160, target: handle });
        expect(f.card.style.getPropertyValue('background-image')).toBe(
          inlineStyleValue('background-image', `linear-gradient(90deg, red 0%, ${stops}, black 100%)`),
        );
        expect(handle.style.left).toBe(`${x}px`);
      };
      move(270, 'blue 70%, gold 85%');
      move(240, 'gold 70%, blue 70%');
      move(180, 'gold 40%, blue 70%');
      move(270, 'blue 70%, gold 85%');
      pointer('pointerup', { x: 270, y: 160, target: handle });
      expect(f.commits[0]?.changes[0]?.styles['background-image'])
        .toBe('linear-gradient(90deg, red 0%, blue 70%, gold 85%, black 100%)');
    } finally {
      await act(async () => f.root.unmount());
    }
  });

  it('a gradient handle press without a parsable gradient, or by a viewer, starts nothing and commits nothing', async () => {
    const f = await mountEditor([], () => ({ background: '#fff' }));
    f.store.setSelection(['card']);
    const end = document.createElement('i');
    end.setAttribute('data-design-gradient-handle', 'end');
    end.setAttribute('data-design-gradient-property', 'background');
    end.setAttribute('data-design-gradient-kind', 'fill');
    end.setAttribute('data-design-gradient-layer', 'card');
    f.viewport.append(end);
    pointer('pointerdown', { x: 300, y: 160, target: end });
    pointer('pointermove', { x: 200, y: 100, target: end });
    pointer('pointerup', { x: 200, y: 100, target: end });
    expect(f.commits).toEqual([]);
    expect(f.selections).toEqual([]);
    await act(async () => f.root.unmount());
  });

  it('selects by marquee on empty canvas and clears on a plain click there', async () => {
    const f = await mountEditor();
    pointer('pointerdown', { x: 20, y: 20, target: f.viewport });
    pointer('pointermove', { x: 150, y: 140, target: f.viewport });
    expect(f.store.marquee()).toEqual({
      x: 20,
      y: 20,
      width: 130,
      height: 120,
    });
    pointer('pointerup', { x: 150, y: 140, target: f.viewport });
    expect(f.store.marquee()).toBeNull();
    expect(f.selections.at(-1)).toEqual(['card']);
    pointer('pointerdown', { x: 600, y: 500, target: f.viewport });
    pointer('pointerup', { x: 600, y: 500, target: f.viewport });
    expect(f.selections.at(-1)).toEqual([]);
    await act(async () => f.root.unmount());
  });

  it('re-renders only the two Layers rows whose hover state flips', async () => {
    const f = await mountEditor();
    const badge = f.world.querySelector('[data-layer="badge"]')!;
    const baseline = new Map(f.rowRenders);
    await act(async () => {
      for (let i = 0; i < 20; i += 1)
        pointer('pointermove', {
          x: 150 + i,
          y: 150,
          buttons: 0,
          target: f.card,
        });
    });
    expect(f.rowRenders.get('card')).toBe((baseline.get('card') ?? 0) + 1);
    expect(f.rowRenders.get('badge')).toBe(baseline.get('badge'));
    await act(async () => {
      pointer('pointermove', { x: 150, y: 400, buttons: 0, target: badge });
    });
    expect(f.rowRenders.get('card')).toBe((baseline.get('card') ?? 0) + 2);
    expect(f.rowRenders.get('badge')).toBe((baseline.get('badge') ?? 0) + 1);
    expect(
      f.container
        .querySelector('[data-row="badge"]')
        ?.getAttribute('data-hovered'),
    ).toBe('yes');
    await act(async () => f.root.unmount());
  });

  it('leaves a press on chrome floating over the canvas to that chrome: no capture, no selection change', () => {
    const viewport = document.createElement('div');
    const tool = document.createElement('button');
    viewport.append(tool);
    document.body.append(viewport);
    containers.push(viewport);
    const captured: number[] = [];
    viewport.setPointerCapture = (id: number) => { captured.push(id); };
    const store = createDesignCanvasStore({ camera: { x: 0, y: 0, zoom: 1 } });
    const selections: Array<readonly string[]> = [];
    const detach = attachDesignCanvasGestures({
      viewport, store, hitTest: () => null, layerElement: () => null, layersInRect: () => [],
      onSelect: (ids) => selections.push(ids), onCommit: () => undefined,
      isChrome: (event) => event.target === tool,
    });
    pointer('pointerdown', { x: 10, y: 10, target: tool });
    pointer('pointerup', { x: 10, y: 10, target: tool });
    expect(captured).toEqual([]);
    expect(selections).toEqual([]);
    // The canvas surface itself still takes the press.
    pointer('pointerdown', { x: 10, y: 10, target: viewport });
    pointer('pointerup', { x: 10, y: 10, target: viewport });
    expect(captured).toEqual([1]);
    detach();
  });
});

it('snaps a move and a resize to sibling edges, with transient guides and Alt bypass', async () => {
    const sibling = document.createElement('div');
    sibling.getBoundingClientRect = () => new DOMRect(310, 100, 50, 120);
    const f = await mountEditor([sibling]);
    await act(async () => { pointer('pointerdown', { x: 110, y: 120, target: f.card }); });
    const before = f.renders.count;
    pointer('pointermove', { x: 118, y: 120, target: f.card });
    expect(f.card.style.translate).toBe(inlineStyleValue('translate', '10px 0px'));
    expect(f.store.guides()).toContainEqual(expect.objectContaining({ axis: 'x', at: 310 }));
    expect(f.renders.count).toBe(before);
    pointer('pointermove', { x: 118, y: 120, target: f.card, altKey: true });
    expect(f.card.style.translate).toBe(inlineStyleValue('translate', '8px 0px'));
    expect(f.store.guides()).toEqual([]);
    pointer('pointerup', { x: 118, y: 120, target: f.card, altKey: true });
    expect(f.commits.at(-1)).toEqual({ changes: [{ layerId: 'card', styles: { translate: '8px 0px' } }] });

    const handle = document.createElement('i');
    handle.dataset.designHandle = 'se';
    f.viewport.append(handle);
    pointer('pointerdown', { x: 300, y: 220, target: handle });
    pointer('pointermove', { x: 308, y: 220, target: handle });
    expect(f.card.style.width).toBe('210px');
    pointer('pointerup', { x: 308, y: 220, target: handle });
    expect(f.commits.at(-1)).toEqual({ changes: [{ layerId: 'card', styles: { width: '210px' } }] });
    expect(f.store.guides()).toEqual([]);
    await act(async () => f.root.unmount());
});
