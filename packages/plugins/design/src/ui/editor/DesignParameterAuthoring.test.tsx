// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { editDesignWorkLayers } from '../../artifacts/designWorkV1.js';
import { createFillTemplate } from '../../testkit/fillTemplate.js';
import { blockSandboxedFormSubmission } from '../../testkit/sandboxedFormSubmission.js';
import { DesignCanvasEditor } from './DesignCanvasEditor.js';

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
