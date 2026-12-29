// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { DesignWorkV1Schema, editDesignWorkLayers } from '../../artifacts/designWorkV1.js';
import { createDesignPackageAssetV1 } from '../../artifacts/designPackageV1.js';
import { createFillTemplate, FILL_TEMPLATE_HERO } from '../../testkit/fillTemplate.js';
import { blockSandboxedFormSubmission } from '../../testkit/sandboxedFormSubmission.js';
import { DesignCanvasEditor } from './DesignCanvasEditor.js';
import { createDesignFillDraft } from './DesignFill.js';


it('offers only usable default images and lets Fill create from a saved raster default', async () => {
    const original = createFillTemplate();
    const svg = createDesignPackageAssetV1('image/svg+xml', new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'));
    const font = createDesignPackageAssetV1('font/woff2', Uint8Array.of(0x77, 0x4f, 0x46, 0x32));
    const texture = createDesignPackageAssetV1('image/svg+xml', new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>'));
    const assets = new Map([svg, font, texture, FILL_TEMPLATE_HERO].map(asset => [asset.assetId, asset]));
    original.assets = [...assets.keys()];
    original.parameters = original.parameters!.map(parameter =>
        parameter.kind === 'image' ? { ...parameter, defaultAssetId: svg.assetId } : parameter);
    const layerId = Object.entries(original.frames.og!.layerTree.nodes).find(([, node]) =>
        node.kind === 'element' && node.attributes['data-name'] === 'Hero image')![0];
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let latest = original;
    function Editor() {
        const [work, setWork] = useState(original);
        const [draft] = useState(createDesignFillDraft);
        return <DesignCanvasEditor title="Launch kit" work={work} chrome="studio"
            initialSelection={{ frameId: 'og', layerId }} rasterMedia={{ assets }}
            fill={{ draft, media: { assets, fontFaces: [] }, onCreate: async () => {} }}
            onEdit={(frameId, operations) => {
                latest = editDesignWorkLayers(latest, frameId, operations, latest.frames[frameId]!.frameRevision + 1).work;
                setWork(latest);
            }} />;
    }
    const button = (label: string) => [...host.querySelectorAll('button')].find(el =>
        (el.getAttribute('aria-label') ?? el.textContent)?.trim() === label)!;
    try {
        await act(async () => root.render(<Editor />));
        await act(async () => button('Hero image Image').click());
        const picker = host.querySelector<HTMLSelectElement>('select[name="asset"]')!;
        expect(picker.value).toBe(svg.assetId);
        expect([...picker.options].map(option => option.value)).toEqual(['', svg.assetId, FILL_TEMPLATE_HERO.assetId]);
        picker.value = FILL_TEMPLATE_HERO.assetId;
        await act(async () => button('Save parameter').click());
        expect(latest.parameters).toContainEqual(expect.objectContaining({ key: 'hero', defaultAssetId: FILL_TEMPLATE_HERO.assetId }));
        await act(async () => button('Fill').click());
        expect(button('Create design').disabled).toBe(false);
    } finally {
        await act(async () => root.unmount());
        host.remove();
        vi.unstubAllGlobals();
    }
});

it.each(['studio', 'touch'] as const)('declares and renames a selected layer parameter in %s', async chrome => {
    const original = createFillTemplate();
    const layerId = Object.entries(original.frames.og!.layerTree.nodes).find(([, node]) =>
        node.kind === 'element' && node.attributes['data-name'] === 'Logo')![0];
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const sandbox = blockSandboxedFormSubmission();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let latest = original;
    function Editor() {
        const [work, setWork] = useState(original);
        return <DesignCanvasEditor title="Launch kit" work={work} chrome={chrome}
            initialSelection={{ frameId: 'og', layerId }}
            readCode={async () => { throw new Error('Unexpected code preview'); }}
            onEdit={(frameId, operations) => {
                latest = editDesignWorkLayers(latest, frameId, operations, latest.frames[frameId]!.frameRevision + 1).work;
                setWork(latest);
            }} />;
    }
    const press = async (label: string) => {
        const button = [...host.querySelectorAll('button')].find(el => (el.getAttribute('aria-label') ?? el.textContent)?.trim() === label);
        expect(button, label).toBeDefined();
        await act(async () => button!.click());
    };
    const type = async (label: string, value: string) => {
        const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
        expect(input, label).not.toBeNull();
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
    };
    try {
        await act(async () => root.render(<Editor />));
        if (chrome === 'touch') await press('Style');
        await press('Declare parameter');
        await type('Label in Fill', 'Brand name');
        await press('Bind parameter');
        expect(latest.parameters).toEqual(expect.arrayContaining([
            expect.objectContaining({ key: 'brandName', label: 'Brand name' }),
        ]));
        expect(host.querySelector('input[aria-label="Parameter key"]')).toBeNull();
        await press('Brand name Text');
        await type('Parameter key', 'companyName');
        await press('Save parameter');
        const node = latest.frames.og!.layerTree.nodes[layerId]!;
        expect(node).toMatchObject({ attributes: { 'data-design-param': 'companyName' } });
        expect(latest.parameters).toEqual(expect.arrayContaining([
            expect.objectContaining({ key: 'companyName', label: 'Brand name', kind: 'text' }),
        ]));
        expect(latest.parameters!.some(parameter => parameter.key === 'brandName')).toBe(false);
    } finally {
        sandbox.dispose();
        await act(async () => root.unmount());
        host.remove();
        vi.unstubAllGlobals();
    }
});

it.each(['studio', 'touch'] as const)('preserves multiline defaults through label and key edits in %s', async chrome => {
    const original = createFillTemplate();
    const layerId = Object.entries(original.frames.og!.layerTree.nodes).find(([, node]) =>
        node.kind === 'element' && node.attributes['data-name'] === 'Logo')![0];
    const defaultText = '  First line  \n  Second line  ';
    original.parameters!.push({ kind: 'text', key: 'brandName', label: 'Brand name', multiline: true, defaultValue: defaultText });
    const layer = original.frames.og!.layerTree.nodes[layerId]!;
    if (layer.kind !== 'element') throw new Error('Expected the logo layer');
    layer.attributes['data-design-param'] = 'brandName';
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const sandbox = blockSandboxedFormSubmission();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let latest = original;
    function Editor() {
        const [work, setWork] = useState(latest);
        const [draft] = useState(createDesignFillDraft);
        return <DesignCanvasEditor title="Launch kit" work={work} chrome={chrome}
            initialSelection={{ frameId: 'og', layerId }} fill={{ draft, onCreate: async () => {} }}
            readCode={async () => { throw new Error('Unexpected code preview'); }}
            onEdit={(frameId, operations) => {
                latest = editDesignWorkLayers(latest, frameId, operations, latest.frames[frameId]!.frameRevision + 1).work;
                setWork(latest);
            }} />;
    }
    const press = async (label: string) => {
        const button = [...host.querySelectorAll('button')].find(el => (el.getAttribute('aria-label') ?? el.textContent)?.trim() === label);
        expect(button, label).toBeDefined();
        await act(async () => button!.click());
    };
    const type = async (label: string, value: string) => {
        const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
        expect(input, label).not.toBeNull();
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
    };
    try {
        await act(async () => root.render(<Editor />));
        if (chrome === 'touch') await press('Style');
        await press('Brand name Text');
        await type('Label in Fill', 'Brand title');
        await press('Save parameter');
        latest = DesignWorkV1Schema.parse(JSON.parse(JSON.stringify(latest)));
        await act(async () => root.render(<Editor key="reopened" />));
        await press('Fill');
        expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Brand title"]')?.value).toBe(defaultText);
        await act(async () => root.render(<Editor key="renaming" />));
        if (chrome === 'touch') await press('Style');
        expect(host.querySelector('input[aria-label="Parameter key"]')).toBeNull();
        await press('Brand title Text');
        await type('Parameter key', 'companyName');
        await press('Save parameter');
        const node = latest.frames.og!.layerTree.nodes[layerId]!;
        expect(node).toMatchObject({ attributes: { 'data-design-param': 'companyName' } });
        expect(latest.parameters).toEqual(expect.arrayContaining([
            expect.objectContaining({ key: 'companyName', label: 'Brand title', kind: 'text', defaultValue: defaultText }),
        ]));
        expect(latest.parameters!.some(parameter => parameter.key === 'brandName')).toBe(false);
    } finally {
        sandbox.dispose();
        await act(async () => root.unmount());
        host.remove();
        vi.unstubAllGlobals();
    }
});
