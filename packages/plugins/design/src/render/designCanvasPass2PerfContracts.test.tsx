/**
 * @vitest-environment jsdom
 */
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import postcss from 'postcss';
import { describe, expect, it, vi } from 'vitest';

import { importDesignHtml } from '../artifacts/designMarkup.js';
import { applyDesignParameters } from '../artifacts/designParameters.js';
import { DesignWorkV1Schema, type DesignLayerTreeV1, type DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { stampDesignBlockProvenance } from '../artifacts/designBlocks.js';
import {
    bindLiveGeometryText,
    bindWorldTransform,
    createDesignCanvasStore,
} from './designCanvasStore.js';
import {
    paintDesignLayerPreview,
    restoreDesignLayerPreview,
    type DesignLayerPreviewOriginals,
} from './designLayerPreview.js';
import { DesignMarkupLayer } from '../ui/editor/designEditorParts.js';
import { canUseDesignLayerAsMask } from '../ui/editor/designLayerCommands.js';
import { designBulkMapping, designBulkRow } from '../ui/editor/designBulkRows.js';
import { projectDesignLibraryPlacements } from '../ui/editor/designLibraryPlacements.js';
import { designLevelNav } from '../ui/editor/designNavigation.js';
import { DesignFontControlsProvider, DesignFontFamilyField } from '../ui/editor/DesignFontPicker.js';

function makeFlatTree(count: number): DesignLayerTreeV1 {
    const roots: string[] = [];
    const nodes: DesignLayerTreeV1['nodes'] = {};
    for (let i = 0; i < count; i++) {
        const id = `layer-${i}`;
        roots.push(id);
        nodes[id] = {
            kind: 'element',
            namespace: 'html',
            tag: 'div',
            attributes: { 'data-name': `Layer ${i}` },
            styles: { width: '100px', height: '40px' },
            children: [],
        };
    }
    return { roots, nodes };
}

function makeParameterWork(layerCount: number): DesignWorkV1 {
    const htmlParts = [
        '<h1 data-design-param="headline">Title</h1>',
        '<p data-design-param="accent">Accent</p>',
    ];
    for (let i = 0; i < layerCount; i++) {
        htmlParts.push(`<div data-name="Static ${i}" style="color:#111;padding:4px">Static ${i}</div>`);
    }
    const layerTree = importDesignHtml(htmlParts.join(''));
    return DesignWorkV1Schema.parse({
        v: 1,
        kind: 'design_work.v1',
        roots: ['main'],
        nodes: { main: { kind: 'frame', title: 'Main', children: [] } },
        frames: {
            main: {
                frameId: 'main',
                frameRevision: 1,
                viewportId: 'desktop',
                modeId: 'light',
                styles: {},
                stylesheet: 'h1 { font-weight: 700; color: var(--param-accent); }',
                layerTree,
            },
        },
        viewports: [{ id: 'desktop', name: 'Desktop', width: 1200, height: 800 }],
        themeModes: [
            { id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-accent': '#111111' } },
            { id: 'dark', name: 'Dark', kind: 'dark', tokens: { '--sc-accent': '#ffffff' } },
        ],
        assets: [],
        parameters: [
            { key: 'headline', kind: 'text', label: 'Headline', required: true },
            { key: 'accent', kind: 'color', token: '--param-accent', label: 'Accent', defaultValue: '#111111' },
            { key: 'density', kind: 'enum', label: 'Density', options: ['Compact', 'Comfortable', 'Spacious'], defaultValue: 'Compact' },
            { key: 'theme', kind: 'mode', label: 'Theme', defaultModeId: 'light' },
        ],
    });
}

function makeLargeNavWork(screenCount: number): DesignWorkV1 {
    const nodes: DesignWorkV1['nodes'] = {
        flow: { kind: 'screen', title: 'Flow', children: [] },
    };
    const frames: DesignWorkV1['frames'] = {};
    for (let i = 0; i < screenCount; i++) {
        const screenId = `screen-${i}`;
        const variantId = `variant-${i}`;
        const frameId = `frame-${i}`;
        nodes.flow!.children.push(screenId);
        nodes[screenId] = { kind: 'screen', title: `Screen ${i}`, children: [variantId] };
        nodes[variantId] = { kind: 'variant', title: 'Default', children: [frameId] };
        nodes[frameId] = { kind: 'frame', title: `Frame ${i}`, children: [] };
        frames[frameId] = {
            frameId,
            frameRevision: 1,
            viewportId: 'desktop',
            styles: {},
            stylesheet: '',
            layerTree: { roots: [], nodes: {} },
        };
    }
    return DesignWorkV1Schema.parse({
        v: 1,
        kind: 'design_work.v1',
        roots: ['flow'],
        nodes,
        frames,
        viewports: [{ id: 'desktop', name: 'Desktop', width: 1200, height: 800 }],
        themeModes: [{ id: 'light', name: 'Light', kind: 'light', tokens: {} }],
        assets: [],
    });
}


const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
actEnv.IS_REACT_ACT_ENVIRONMENT = true;

describe('W28-F Design Canvas Pass 2 cost contracts', () => {
    it('paintDesignLayerPreview performs 0 style reads and 0 restore writes across 59 unchanged-key drag frames', () => {
        const el = document.createElement('div');
        el.style.setProperty('left', '10px', 'important');
        el.style.setProperty('top', '20px');
        const originals: DesignLayerPreviewOriginals = new Map();

        // Thin boundary wrapper over real CSSStyleDeclaration so jsdom's internal
        // setProperty -> getPropertyValue calls do not inflate boundary read counts.
        const getVal = vi.fn((property: string) => el.style.getPropertyValue(property));
        const getPri = vi.fn((property: string) => el.style.getPropertyPriority(property));
        const setProp = vi.fn((property: string, value: string | null, priority?: string) => {
            el.style.setProperty(property, value, priority);
        });
        const node = {
            style: {
                getPropertyValue: getVal,
                getPropertyPriority: getPri,
                setProperty: setProp,
            } as unknown as CSSStyleDeclaration,
        };

        for (let i = 0; i < 60; i++) {
            paintDesignLayerPreview(node, { left: `${10 + i}px`, top: `${20 + i}px` }, originals);
        }

        // Frame 0 captures the 2 originals; frames 1..59 do 0 reads and 0 restore writes.
        expect(getVal).toHaveBeenCalledTimes(2);
        expect(getPri).toHaveBeenCalledTimes(2);
        expect(setProp).toHaveBeenCalledTimes(120);
        expect(el.style.getPropertyValue('left')).toBe('69px');
        expect(el.style.getPropertyPriority('left')).toBe('important');

        // Real-change control: switching preview key set restores prior originals before reading new keys.
        paintDesignLayerPreview(node, { translate: '5px 8px' }, originals);
        expect(el.style.getPropertyValue('left')).toBe('10px');
        expect(el.style.getPropertyPriority('left')).toBe('important');
        expect(el.style.getPropertyValue('top')).toBe('20px');
        expect(el.style.getPropertyPriority('top')).toBe('');
        expect(el.style.getPropertyValue('translate')).toBe('5px 8px');

        restoreDesignLayerPreview(node, originals);
        expect(el.style.getPropertyValue('translate')).toBe('');
        expect(originals.size).toBe(0);
    });

    it('designCanvasStore avoids --z cascade churn on pan and skips duplicate geometry/guides emissions', () => {
        const store = createDesignCanvasStore({ camera: { x: 0, y: 0, zoom: 1.5 } });
        const world = document.createElement('div');
        const readout = document.createElement('span');
        const setProp = vi.spyOn(world.style, 'setProperty');

        const unbindWorld = bindWorldTransform(world, store);
        const unbindText = bindLiveGeometryText(readout, store);

        for (let i = 1; i <= 60; i++) {
            store.panBy(2, 1);
        }
        // Only the initial bind sets --z; 60 pan frames at constant zoom set --z 0 times.
        const zWrites = setProp.mock.calls.filter(([prop]) => prop === '--z').length;
        expect(zWrites).toBe(1);

        // Real-change control: zoom updates --z immediately.
        store.zoomAt(100, 100, 1.25);
        expect(setProp.mock.calls.filter(([prop]) => prop === '--z').length).toBe(2);

        const geometryCalls = vi.fn();
        const guidesCalls = vi.fn();
        store.subscribe('geometry', geometryCalls);
        store.subscribe('guides', guidesCalls);

        for (let i = 0; i < 60; i++) {
            store.setGeometry({ layerId: 'card', x: 10, y: 20, width: 100, height: 50 });
            store.setGuides([{ axis: 'x', at: 10, from: 0, to: 100 }]);
        }
        expect(geometryCalls).toHaveBeenCalledTimes(1);
        expect(guidesCalls).toHaveBeenCalledTimes(1);
        expect(readout.textContent).toBe('X 10  Y 20  W 100  H 50');

        // Real-change control: distinct geometry emits and updates text.
        store.setGeometry({ layerId: 'card', x: 25, y: 20, width: 100, height: 50 });
        expect(geometryCalls).toHaveBeenCalledTimes(2);
        expect(readout.textContent).toBe('X 25  Y 20  W 100  H 50');

        unbindWorld();
        unbindText();
    });

    it('DesignMarkupLayer caches SVG rect on pointerdown and builds stroke path in O(N) instead of O(N^2)', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const store = createDesignCanvasStore({ camera: { x: 10, y: 20, zoom: 2 } });
        const onStroke = vi.fn();

        act(() => {
            root.render(createElement(DesignMarkupLayer, {
                store,
                active: true,
                strokes: [],
                onStroke,
            }));
        });

        const svg = container.querySelector('svg')!;
        const rectSpy = vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
            left: 100, top: 50, width: 800, height: 600, right: 900, bottom: 650, x: 100, y: 50, toJSON: () => ({}),
        });
        const toFixedSpy = vi.spyOn(Number.prototype, 'toFixed');

        const PointerEventCtor = window.PointerEvent ?? window.MouseEvent;
        svg.dispatchEvent(new PointerEventCtor('pointerdown', { button: 0, clientX: 110, clientY: 70, bubbles: true }));
        for (let i = 1; i <= 120; i++) {
            svg.dispatchEvent(new PointerEventCtor('pointermove', { clientX: 110 + i * 2, clientY: 70 + i, bubbles: true }));
        }
        svg.dispatchEvent(new PointerEventCtor('pointerup', { bubbles: true }));

        expect(rectSpy).toHaveBeenCalledTimes(1);
        // 121 points * 2 coords = 242 toFixed calls (linear), vs 14,760+ quadratic rebuilds.
        expect(toFixedSpy.mock.calls.length).toBeLessThanOrEqual(250);
        expect(onStroke).toHaveBeenCalledTimes(1);
        expect(onStroke.mock.calls[0]![0].points).toHaveLength(121);
        expect(onStroke.mock.calls[0]![0].points[0]).toEqual([0, 0]);
        expect(onStroke.mock.calls[0]![0].points[120]).toEqual([120, 60]);

        toFixedSpy.mockRestore();
        act(() => root.unmount());
        container.remove();
    });

    it('canUseDesignLayerAsMask scans siblings without O(N) Array.slice allocations', () => {
        const tree = makeFlatTree(200);
        const sliceSpy = vi.spyOn(Array.prototype, 'slice');

        let maskableCount = 0;
        for (let i = 0; i < 40; i++) {
            if (canUseDesignLayerAsMask(tree, `layer-${i}`)) maskableCount++;
        }

        expect(maskableCount).toBe(40);
        expect(canUseDesignLayerAsMask(tree, 'layer-199')).toBe(false);
        expect(sliceSpy).toHaveBeenCalledTimes(0);
        sliceSpy.mockRestore();
    });

    it('applyDesignParameters avoids per-row postcss.parse and preserves untouched layer identity on 50-row bulk batch', () => {
        const work = makeParameterWork(80);
        const sourceStaticId = Object.keys(work.frames.main!.layerTree.nodes).find(
            (id) => {
                const n = work.frames.main!.layerTree.nodes[id]!;
                return n.kind === 'element' && n.attributes['data-name'] === 'Static 50';
            },
        )!;
        const sourceStaticNode = work.frames.main!.layerTree.nodes[sourceStaticId]!;
        const parseSpy = vi.spyOn(postcss, 'parse');

        const rows = Array.from({ length: 50 }, (_, i) => ({
            title: `Slide ${i + 1}`,
            values: { headline: `Launch ${i + 1}`, accent: '#2563eb', theme: i % 2 ? 'dark' : 'light' },
        }));
        const [result] = applyDesignParameters(work, undefined, { rows });

        expect(parseSpy).toHaveBeenCalledTimes(0);
        expect(result!.frames).toHaveLength(50);
        const firstFrame = result!.work.frames[result!.frames[0]!.frameId]!;
        expect(firstFrame.layerTree.nodes[sourceStaticId]).toBe(sourceStaticNode);

        // Real-change refusal control: unsafe CSS is still refused atomically.
        expect(() => applyDesignParameters(work, undefined, {
            rows: [{ values: { headline: 'Ok', accent: 'url(https://evil.test/x)' } }],
        })).toThrow(expect.objectContaining({
            code: 'design_template_invalid_values',
            details: expect.objectContaining({ rowIndex: 0, key: 'accent' }),
        }));
        parseSpy.mockRestore();
    });

    it('designBulkRow, projectDesignLibraryPlacements, and designLevelNav avoid O(N^2) per-row/per-placement rescans', () => {
        const work = makeParameterWork(5);
        let parameterReads = 0;
        const proxiedParams = new Proxy(work.parameters!, {
            get(target, prop, receiver) {
                if (prop === 'map' || prop === Symbol.iterator) parameterReads++;
                return Reflect.get(target, prop, receiver);
            },
        });
        const proxiedWork = { ...work, parameters: proxiedParams };
        const mapping = designBulkMapping(['Headline', 'Density', 'Theme'], work.parameters!);
        for (let i = 0; i < 200; i++) {
            const row = designBulkRow({ Headline: `Item ${i}`, Density: 'comfortable', Theme: 'Dark' }, mapping, proxiedWork);
            expect(row.values.density).toBe('Comfortable');
            expect(row.values.theme).toBe('dark');
        }
        // Index built once for this work.parameters array instead of 200 times.
        expect(parameterReads).toBeLessThanOrEqual(2);

        // Library placements: 100 placements against a 100-block library.
        const blocks = Array.from({ length: 100 }, (_, i) => ({
            id: `block-${i}`,
            title: `Block ${i}`,
            revision: 3,
        }));
        let blockReads = 0;
        const proxiedBlocks = new Proxy(blocks, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && /^\d+$/u.test(prop)) blockReads++;
                return Reflect.get(target, prop, receiver);
            },
        });
        const nodes: DesignLayerTreeV1['nodes'] = {};
        const roots: string[] = [];
        for (let i = 0; i < 100; i++) {
            const id = `inst-${i}`;
            roots.push(id);
            const stamped = stampDesignBlockProvenance(
                { roots: [id], nodes: { [id]: { kind: 'element', namespace: 'html', tag: 'div', attributes: {}, styles: {}, children: [] } } },
                { systemId: 'sys', blockId: `block-${99 - i}`, revision: 1 },
            );
            nodes[id] = stamped.nodes[id]!;
        }
        const libWork = {
            frames: { f1: { layerTree: { roots, nodes }, stylesheet: '', styles: {}, frameRevision: 1 } },
        } as unknown as DesignWorkV1;
        const projection = projectDesignLibraryPlacements(libWork, new Map([['sys', { blocks: proxiedBlocks }]]));
        expect(projection.behind).toHaveLength(100);
        // Linear index build (~100 reads) instead of quadratic find (~5,050 reads).
        expect(blockReads).toBeLessThanOrEqual(150);

        // designLevelNav across 20 frame switches reuses parent index instead of rescanning work.nodes 20x.
        const navWork = makeLargeNavWork(40);
        let ownKeysCalls = 0;
        const proxiedNavNodes = new Proxy(navWork.nodes, {
            ownKeys(target) {
                ownKeysCalls++;
                return Reflect.ownKeys(target);
            },
        });
        const proxiedNavWork = { ...navWork, nodes: proxiedNavNodes };
        for (let i = 0; i < 20; i++) {
            const nav = designLevelNav(proxiedNavWork, `frame-${i}`);
            expect(nav.position.total).toBe(40);
        }
        expect(ownKeysCalls).toBeLessThanOrEqual(2);
    });

    it('DesignFontFamilyField skips building Google Fonts picker rows while the menu is closed', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const fonts = [{ assetId: 'f1', family: 'Brand Sans', bytes: new Uint8Array([1]) }];
        const filterSpy = vi.spyOn(Array.prototype, 'filter');

        act(() => {
            root.render(createElement(
                DesignFontControlsProvider,
                { fonts, add: vi.fn(), children: createElement(DesignFontFamilyField, { value: '"Inter", sans-serif', onPick: vi.fn() }) },
            ));
        });

        // Closed picker trigger does not filter the 35-item Google Fonts catalogue on every Inspector render.
        expect(filterSpy).toHaveBeenCalledTimes(0);
        expect(container.textContent).toContain('Inter');
        expect(container.textContent).toContain('Google Fonts');

        filterSpy.mockRestore();
        act(() => root.unmount());
        container.remove();
    });
});
