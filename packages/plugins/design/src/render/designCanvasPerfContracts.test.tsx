// @vitest-environment jsdom
import { act, Profiler, useEffect, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import postcss from 'postcss';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { inlineDesignCascade } from '../artifacts/designCode.js';
import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import { designActions } from '../actions/designActions.js';
import {
  DesignFrameV1Schema,
  DesignWorkV1Schema,
  designLayerLocation,
  editDesignWorkLayers,
  type DesignFrameV1,
  type DesignLayerV1,
  type DesignWorkV1,
} from '../artifacts/designWorkV1.js';
import {
  attachDesignCanvasGestures,
  type DesignCanvasCommit,
} from './designCanvasGestures.js';
import {
  createDesignSnapIndex,
  snapDesignBox,
  snapDesignBoxIndexed,
  type DesignBox,
} from './designGestureGeometry.js';
import { createDesignCanvasStore } from './designCanvasStore.js';
import {
  paintDesignGradientHandles,
  parseDesignGradient,
  placeDesignGradientHandles,
} from './designGradients.js';
import { attachDesignFrameRenderer } from './renderDesignFrame.js';
import { DesignFillRow } from '../ui/editor/designFillEditor.js';
import { designInspectorLock } from '../ui/editor/designInspectorLayout.js';
import {
  canUseDesignLayerAsMask,
  designLayerMask,
  designLayerNeighbour,
  designShapeLayer,
} from '../ui/editor/designLayerCommands.js';
import { designLayerPath, designLayerRows } from '../ui/editor/designWorkProjection.js';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const containers: HTMLElement[] = [];
const roots: Root[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
  for (const container of containers.splice(0)) container.remove();
});

function pointerEvent(
  type: string,
  init: { x: number; y: number; id?: number; buttons?: number; button?: number; target?: Element },
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: init.x,
    clientY: init.y,
    buttons: init.buttons ?? (type === 'pointerup' ? 0 : 1),
    button: init.button ?? 0,
  });
  Object.defineProperty(event, 'pointerId', { value: init.id ?? 1 });
  Object.defineProperty(event, 'pointerType', { value: 'mouse' });
  (init.target ?? document.body).dispatchEvent(event);
  return event;
}

function buildWork(layerCount = 100, options: { stylesheet?: string; extraFrames?: number } = {}): DesignWorkV1 {
  const roots: string[] = [];
  const nodes: Record<string, DesignLayerV1> = {};
  for (let i = 0; i < layerCount; i += 1) {
    const id = `layer-${i}`;
    roots.push(id);
    nodes[id] = {
      kind: 'element',
      namespace: 'html',
      tag: 'div',
      attributes: { 'data-name': `Layer ${i}` },
      styles: {
        position: 'absolute',
        left: `${(i % 10) * 110}px`,
        top: `${Math.floor(i / 10) * 90}px`,
        width: '100px',
        height: '80px',
        background: '#D9D9DE',
        opacity: '1',
      },
      children: [],
    };
  }
  const pageNodes: DesignWorkV1['nodes'] = {
    page: { kind: 'screen', title: 'Page', children: ['f0'] },
    f0: { kind: 'frame', title: 'Frame 0', children: [] },
  };
  const frames: Record<string, DesignFrameV1> = {
    f0: {
      frameId: 'f0',
      frameRevision: 1,
      stylesheet: options.stylesheet ?? '.card { display: flex; gap: 12px; }',
      styles: { background: '#FFFFFF' },
      layerTree: { roots, nodes },
    },
  };
  const extra = options.extraFrames ?? 0;
  for (let f = 1; f <= extra; f += 1) {
    const frameId = `f${f}`;
    pageNodes.page!.children.push(frameId);
    pageNodes[frameId] = { kind: 'frame', title: `Frame ${f}`, children: [] };
    frames[frameId] = {
      frameId,
      frameRevision: 1,
      stylesheet: options.stylesheet ?? '.card { display: flex; gap: 12px; }',
      styles: { background: '#FFFFFF' },
      layerTree: {
        roots: [`${frameId}-r0`],
        nodes: {
          [`${frameId}-r0`]: {
            kind: 'element',
            namespace: 'html',
            tag: 'div',
            attributes: {},
            styles: { width: '100px', height: '80px', background: '#EEE' },
            children: [],
          },
        },
      },
    };
  }
  return DesignWorkV1Schema.parse({
    v: 1,
    kind: 'design_work.v1',
    roots: ['page'],
    nodes: pageNodes,
    frames,
    viewports: [{ id: 'desktop', name: 'Desktop', width: 1280, height: 800 }],
    themeModes: [{ id: 'light', kind: 'light', name: 'Light', tokens: { '--sc-ink': '#111111' } }],
    assets: ['asset-1'],
  });
}

describe('Design Canvas interactive full-loop performance contracts', () => {
  it('avoids viewport getBoundingClientRect thrash during 60 hover moves and 60 drag frames over 100 snap siblings', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    containers.push(container);
    const store = createDesignCanvasStore({ camera: { x: 0, y: 0, zoom: 1 } });
    const commits: DesignCanvasCommit[] = [];
    const renders = { count: 0 };
    let viewportRectReads = 0;

    const siblings: HTMLElement[] = [];
    let viewportEl!: HTMLElement;
    let draggedEl!: HTMLElement;

    function Canvas() {
      const vp = useRef<HTMLDivElement>(null);
      const target = useRef<HTMLDivElement>(null);
      useEffect(() => {
        viewportEl = vp.current!;
        draggedEl = target.current!;
        viewportEl.getBoundingClientRect = () => {
          viewportRectReads += 1;
          return new DOMRect(0, 0, 1280, 800);
        };
        draggedEl.getBoundingClientRect = () => new DOMRect(50, 50, 100, 80);
        for (let i = 0; i < 100; i += 1) {
          const el = document.createElement('div');
          el.dataset.layer = `sib-${i}`;
          const x = (i % 10) * 120 + 200;
          const y = Math.floor(i / 10) * 100 + 20;
          el.getBoundingClientRect = () => new DOMRect(x, y, 100, 80);
          siblings.push(el);
        }
        return attachDesignCanvasGestures({
          viewport: viewportEl,
          store,
          hitTest: (event) => (event.target as Element).closest?.('[data-layer]')?.getAttribute('data-layer') ?? null,
          layerElement: (id) => (id === 'dragged' ? draggedEl : null),
          layerStyles: () => ({ position: 'absolute', left: '50px', top: '50px', translate: '' }),
          snapSiblings: () => siblings,
          layersInRect: () => [],
          onSelect: (ids) => store.setSelection(ids),
          onCommit: (commit) => commits.push(commit),
        });
      }, []);
      return (
        <div ref={vp}>
          <div ref={target} data-layer="dragged" style={{ position: 'absolute', left: '50px', top: '50px' }} />
        </div>
      );
    }

    const root = createRoot(container);
    roots.push(root);
    await act(async () => {
      root.render(
        <Profiler id="canvas" onRender={() => { renders.count += 1; }}>
          <Canvas />
        </Profiler>,
      );
    });

    const rendersAfterMount = renders.count;
    // 60 hover pointermove frames without active gesture must perform 0 viewport rect reads
    viewportRectReads = 0;
    for (let i = 0; i < 60; i += 1) {
      pointerEvent('pointermove', {
        x: 60 + i,
        y: 60 + i,
        buttons: 0,
        target: i % 2 === 0 ? draggedEl : viewportEl,
      });
    }
    expect(viewportRectReads).toBe(0);
    expect(renders.count).toBe(rendersAfterMount);

    // 1 pointerdown + 60 pointermove drag frames + 1 pointerup over 100 snap siblings
    viewportRectReads = 0;
    await act(async () => {
      pointerEvent('pointerdown', { x: 80, y: 80, target: draggedEl });
      for (let i = 1; i <= 60; i += 1) {
        pointerEvent('pointermove', { x: 80 + i * 2, y: 80 + i, target: viewportEl });
      }
      pointerEvent('pointerup', { x: 200, y: 140, target: viewportEl });
    });

    // Cached gesture viewport rect: <= 2 reads total (instead of 165+ reads across 100 siblings & 60 moves)
    expect(viewportRectReads).toBeLessThanOrEqual(2);
    expect(renders.count).toBe(rendersAfterMount);
    expect(commits).toHaveLength(1);

    // Indexed snapping matches brute-force snapDesignBox bit-for-bit across move + resize handles + ties
    const boxes: DesignBox[] = Array.from({ length: 100 }, (_, i) => ({
      x: (i % 10) * 120,
      y: Math.floor(i / 10) * 90,
      width: 100,
      height: 80,
    }));
    const snapIndex = createDesignSnapIndex(boxes);
    const probes: DesignBox[] = [
      { x: 118, y: 88, width: 100, height: 80 },
      { x: 242, y: 181, width: 50, height: 40 },
      { x: 600, y: 450, width: 120, height: 90 },
      { x: 9999, y: 9999, width: 100, height: 80 },
    ];
    for (const probe of probes) {
      for (const handle of [undefined, 'n', 's', 'e', 'w', 'ne', 'sw'] as const) {
        expect(snapDesignBoxIndexed(probe, snapIndex, 5, handle)).toEqual(
          snapDesignBox(probe, boxes, 5, handle),
        );
      }
    }
  });

  it('caches gradient stop-bar and dial rects across 60 drag frames and avoids querySelectorAll on handle placement', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    containers.push(container);
    const gradientLayer = document.createElement('div');
    container.append(gradientLayer);
    const box = { width: 200, height: 100 };
    const gradient = parseDesignGradient('linear-gradient(90deg, #ff0000 0%, #0000ff 100%)', box)!;
    const target = { layerId: 'layer-0', kind: 'fill' as const, property: 'background' as const };
    paintDesignGradientHandles(gradientLayer, gradient, target, { x: 0, y: 0, width: 200, height: 100 }, box);

    const qsaSpy = vi.spyOn(gradientLayer, 'querySelectorAll');
    for (let i = 0; i < 60; i += 1) {
      placeDesignGradientHandles(gradientLayer, gradient, { x: i, y: i, width: 200, height: 100 }, box);
    }
    expect(qsaSpy).toHaveBeenCalledTimes(0);

    // Mount DesignFillRow popover and drag stop + dial for 60 frames
    const fillHost = document.createElement('div');
    document.body.append(fillHost);
    containers.push(fillHost);
    const root = createRoot(fillHost);
    roots.push(root);
    const previews: Array<Readonly<Record<string, string>> | null> = [];
    const patches: Array<Record<string, string | null>> = [];
    await act(async () => {
      root.render(
        <DesignFillRow
          styles={{ background: 'linear-gradient(90deg, #ff0000 0%, #0000ff 100%)' }}
          tokens={{}}
          onPatch={(patch) => patches.push(patch)}
          onPreview={(styles) => previews.push(styles)}
        />,
      );
    });
    const trigger = fillHost.querySelector<HTMLButtonElement>('button.dce-fillrow')!;
    await act(async () => {
      trigger.click();
    });

    const bar = fillHost.querySelector<HTMLDivElement>('[data-design-fill-bar]')!;
    const stopThumb = bar.querySelector<HTMLButtonElement>('button.st')!;
    let barRectReads = 0;
    bar.getBoundingClientRect = () => {
      barRectReads += 1;
      return new DOMRect(100, 100, 200, 20);
    };
    await act(async () => {
      pointerEvent('pointerdown', { x: 110, y: 110, target: stopThumb });
      for (let i = 1; i <= 60; i += 1) {
        pointerEvent('pointermove', { x: 110 + i * 2, y: 110, target: window as unknown as Element });
      }
      pointerEvent('pointerup', { x: 230, y: 110, target: window as unknown as Element });
    });
    expect(barRectReads).toBe(1);
    expect(patches).toHaveLength(1);

    const dial = fillHost.querySelector<HTMLDivElement>('.dce-dial')!;
    let dialRectReads = 0;
    dial.getBoundingClientRect = () => {
      dialRectReads += 1;
      return new DOMRect(100, 200, 40, 40);
    };
    await act(async () => {
      pointerEvent('pointerdown', { x: 120, y: 200, target: dial });
      for (let i = 1; i <= 60; i += 1) {
        const angle = (i / 60) * Math.PI * 2;
        pointerEvent('pointermove', {
          x: 120 + Math.cos(angle) * 20,
          y: 220 + Math.sin(angle) * 20,
          target: window as unknown as Element,
        });
      }
      pointerEvent('pointerup', { x: 140, y: 220, target: window as unknown as Element });
    });
    expect(dialRectReads).toBe(1);
    expect(patches).toHaveLength(2);
  });

  it('preserves unchanged layer identity, skips stylesheet re-parse, and keeps DOM mutations O(changed) across 30 style tweaks and 20 adds on 100 layers', () => {
    let work = buildWork(100, { stylesheet: '.card { display: flex; }' });
    const host = document.createElement('div');
    document.body.append(host);
    containers.push(host);
    const renderer = attachDesignFrameRenderer(host);
    renderer.render({ frame: work.frames.f0!, width: 1280, height: 800, tokens: work.themeModes[0]!.tokens });

    const postcssSpy = vi.spyOn(postcss, 'parse');
    const unchangedNode = renderer.layerElement('layer-50') as HTMLElement;
    const unchangedStyleSetSpy = vi.spyOn(unchangedNode.style, 'setProperty');

    // 30 effect/property edits on layer-0
    for (let i = 0; i < 30; i += 1) {
      const before = work;
      const beforeUnchanged = before.frames.f0!.layerTree.nodes['layer-50'];
      const beforeModes = before.themeModes;
      const result = editDesignWorkLayers(
        work,
        'f0',
        [{ op: 'set_styles', nodeId: 'layer-0', styles: { opacity: String((i + 1) / 30), 'border-radius': `${i}px` } }],
        i + 2,
      );
      work = result.work;
      // Copy-on-write: unchanged layers and untouched themeModes keep exact reference identity
      expect(work.frames.f0!.layerTree.nodes['layer-50']).toBe(beforeUnchanged);
      expect(work.themeModes).toBe(beforeModes);
      renderer.render({ frame: work.frames.f0!, width: 1280, height: 800, tokens: work.themeModes[0]!.tokens });
    }

    // 20 element adds on the same 100-layer frame
    for (let i = 0; i < 20; i += 1) {
      const beforeUnchanged = work.frames.f0!.layerTree.nodes['layer-50'];
      const { layerTree } = designShapeLayer('rectangle', { x: i * 10, y: i * 10 });
      work = editDesignWorkLayers(
        work,
        'f0',
        [{ op: 'insert_layers', parentId: null, layerTree }],
        40 + i,
      ).work;
      expect(work.frames.f0!.layerTree.nodes['layer-50']).toBe(beforeUnchanged);
      renderer.render({ frame: work.frames.f0!, width: 1280, height: 800, tokens: work.themeModes[0]!.tokens });
    }

    // Untouched stylesheet must NEVER be re-parsed by postcss during 30 style tweaks + 20 adds
    expect(postcssSpy).toHaveBeenCalledTimes(0);
    expect(unchangedStyleSetSpy).toHaveBeenCalledTimes(0);

    // Real-change security control: invalid CSS, invalid attributes, unknown assets, and locked layers are still rejected atomically
    const snapshotBeforeReject = work.frames.f0!.layerTree.nodes['layer-0'];
    expect(() =>
      editDesignWorkLayers(
        work,
        'f0',
        [{ op: 'set_styles', nodeId: 'layer-0', styles: { background: 'url(https://evil.test/x)' } }],
        100,
      ),
    ).toThrow(expect.objectContaining({ code: 'design_invalid_edit' }));
    expect(() =>
      editDesignWorkLayers(
        work,
        'f0',
        [{ op: 'set_attributes', nodeId: 'layer-0', attributes: { onclick: 'alert(1)' } }],
        100,
      ),
    ).toThrow(expect.objectContaining({ code: 'design_invalid_edit' }));
    expect(work.frames.f0!.layerTree.nodes['layer-0']).toBe(snapshotBeforeReject);

    // Empty-stylesheet inlineDesignCascade avoids postcss.parse and preserves layer.styles identity
    const emptyCssFrame = DesignFrameV1Schema.parse({ ...work.frames.f0!, stylesheet: '' });
    postcssSpy.mockClear();
    const cascade = inlineDesignCascade(emptyCssFrame);
    expect(postcssSpy).toHaveBeenCalledTimes(0);
    expect(cascade.get('layer-50')).toBe(
      (emptyCssFrame.layerTree.nodes['layer-50'] as Extract<DesignLayerV1, { kind: 'element' }>).styles,
    );

    renderer.dispose();
  });

  it('indexes nested layer locations and locks in O(1)/O(depth) across 20 selection switches on a 100-layer tree', () => {
    const work = buildWork(100, { stylesheet: '' });
    const baseFrame = work.frames.f0!;
    const childIds = [...baseFrame.layerTree.roots];
    const nestedNodes: Record<string, DesignLayerV1> = {
      container: {
        kind: 'element',
        namespace: 'html',
        tag: 'div',
        attributes: { 'data-name': 'Container' },
        styles: { display: 'flex' },
        children: childIds,
      },
      ...baseFrame.layerTree.nodes,
    };
    let ownKeysCalls = 0;
    const trackedNodes = new Proxy(nestedNodes, {
      ownKeys(target) {
        ownKeysCalls += 1;
        return Reflect.ownKeys(target);
      },
    });
    const frame: DesignFrameV1 = {
      ...baseFrame,
      layerTree: { roots: ['container'], nodes: trackedNodes },
    };
    const expanded = new Set<string>(['container']);
    const rows = designLayerRows(frame, expanded);
    expect(rows).toHaveLength(101);

    // Simulate 20 selection switches with 40 visible nested layer rows + 4 inspector lock checks per switch
    ownKeysCalls = 0;
    for (let s = 0; s < 20; s += 1) {
      const selectedId = `layer-${s}`;
      expect(designLayerPath(frame, selectedId)).toEqual(['container', selectedId]);
      for (let lockRead = 0; lockRead < 4; lockRead += 1) {
        expect(designInspectorLock(frame, selectedId).styleLocked).toBe(false);
      }
      for (let row = 0; row < 40; row += 1) {
        const id = `layer-${row}`;
        expect(designLayerLocation(frame.layerTree, id)).toEqual({ parentId: 'container', index: row });
        designLayerNeighbour(frame.layerTree, id, -1);
        designLayerNeighbour(frame.layerTree, id, 1);
        designLayerMask(frame.layerTree, id);
        canUseDesignLayerAsMask(frame.layerTree, id);
      }
    }

    // At most 1 index build over tree.nodes across all 20 selection switches (instead of 3,300+ full scans)
    expect(ownKeysCalls).toBeLessThanOrEqual(2);
  });

  it('skips full-Work re-validation of untouched frames on layers/edit save while still rejecting invalid edits', async () => {
    const work = buildWork(100, { stylesheet: '.card { display: flex; }', extraFrames: 4 });
    const artifactBody = JSON.stringify(work);
    const artifact = {
      artifactId: 'art-1',
      revision: { headerVersion: 1, bodyVersion: 1 },
      header: { kind: 'design_work.v1', title: 'Perf Work' },
      body: artifactBody,
    };
    const context = {
      signal: new AbortController().signal,
      accountScope: { serverId: 'srv-1', accountId: 'acc-1' },
      services: {
        actions: {
          execute: vi.fn(async (actionId: string) => {
            if (actionId === 'artifact.get') return { artifact };
            if (actionId === 'artifact.update') {
              return { artifactId: 'art-1', revision: { headerVersion: 1, bodyVersion: 2 } };
            }
            throw new Error(`Unexpected action ${actionId}`);
          }),
        },
      },
    } as never;

    const postcssSpy = vi.spyOn(postcss, 'parse');
    const result = await designActions[DESIGN_ACTION_IDS.edit].run(
      {
        ref: { serverId: 'srv-1', artifactId: 'art-1' },
        expectedRevision: { headerVersion: 1, bodyVersion: 1 },
        frameId: 'f0',
        expectedFrameRevision: 1,
        mutationId: 'mut-1',
        operations: [{ op: 'set_styles', nodeId: 'layer-0', styles: { opacity: '0.5' } }],
      },
      context,
    );
    expect(result).toMatchObject({ verdict: 'committed', frameRevision: 2 });
    // openWork validates the 5 opened frames once (5 postcss parses); edit + save must add 0 extra full-Work re-parses
    expect(postcssSpy).toHaveBeenCalledTimes(5);

    // Real-change security control: insert_layers referencing a missing Work asset is still rejected at save boundary
    await expect(
      designActions[DESIGN_ACTION_IDS.edit].run(
        {
          ref: { serverId: 'srv-1', artifactId: 'art-1' },
          expectedRevision: { headerVersion: 1, bodyVersion: 1 },
          frameId: 'f0',
          expectedFrameRevision: 1,
          mutationId: 'mut-2',
          operations: [
            {
              op: 'insert_layers',
              parentId: null,
              layerTree: {
                roots: ['bad-img'],
                nodes: {
                  'bad-img': {
                    kind: 'element',
                    namespace: 'html',
                    tag: 'img',
                    attributes: {},
                    styles: {},
                    children: [],
                    assetId: 'missing-asset',
                  },
                },
              },
            },
          ],
        },
        context,
      ),
    ).rejects.toMatchObject({ code: 'design_invalid_edit' });
  });
});
