// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { act } from 'react';
import { zipSync, strToU8, type Zippable } from 'fflate';
import { afterEach, expect, it, vi } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import type { OpenableContentStatResult } from '@happier-dev/plugin-sdk/ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';

import { PLUGIN_MANIFEST } from '../src/manifest.js';
import { renderSurface as slides } from '../src/ui/pptx.js';
import { renderSurface as archive } from '../src/ui/zip.js';

const surfaces = { zip: archive, pptx: slides };
const mounts: PluginUiTestkit[] = [];
afterEach(async () => {
    await act(async () => {
        for (const mount of mounts.splice(0)) await mount.dispose();
    });
    vi.unstubAllGlobals();
});

async function mount(format: keyof typeof surfaces, stat: OpenableContentStatResult, entries: Readonly<Record<string, string>> = {}) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const contributes = PLUGIN_MANIFEST.contributes;
    const destination = contributes.ui?.views.find(view => view.target?.kind === 'project'
        && (view.renderer === format || view.fallbackRenderers?.includes(format)));
    if (!destination) throw new Error(`Missing Project viewer for ${format}`);
    const german = contributes.ui?.translations?.find(item => item.locale === 'de');
    const resource = german && 'resourceId' in german
        ? contributes.resources?.find(item => item.id === german.resourceId) : undefined;
    const translations = resource?.kind === 'asset'
        ? JSON.parse(readFileSync(new URL('../' + resource.path, import.meta.url), 'utf8')) : {};
    const files: Zippable = {};
    // The explicit ZIP file tuple works when TextEncoder and fflate use different Uint8Array realms.
    for (const [name, content] of Object.entries(entries)) files[name] = [strToU8(content), {}];
    const bytes = zipSync(files);
    const statFile = vi.fn(async () => stat.status === 'ready' ? { ...stat, sizeBytes: bytes.byteLength } : stat);
    const read = vi.fn(async () => ({ status: 'ready' as const, revision: 'file-revision', content: {
        kind: 'base64' as const, base64: Buffer.from(bytes).toString('base64'),
    } }));
    await act(async () => {
        mounts.push(await createPluginUiTestkit({
            identity: { instanceId: destination.id, mountNonce: `document-preview-test-${mounts.length}` },
            surface: surfaces[format],
            adapter: createPluginUiRnwSemanticSurfaceAdapter(),
            authorPlugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
            surfaceContext: createSurfaceContextFixture({
                mount: { kind: 'destination', destination: { pluginId: PLUGIN_MANIFEST.id, localId: destination.id },
                    container: destination.container },
                target: { kind: 'project', projectKey: 'document-preview-test' },
                locale: 'de', translations,
            }),
            launchInput: { kind: 'workspaceFile', handle: 'opaque' },
            handlers: { statOpenableContent: statFile, readOpenableContent: read },
        }));
    });
    return { ui: mounts.at(-1)!, statFile, read };
}

const ready = { status: 'ready', sizeBytes: 40, contentClass: 'binary',
    mimeType: 'application/octet-stream', revision: 'file-revision' } as const;

it('uses the German catalog for an opening refusal', async () => {
    const { ui, read } = await mount('zip', { status: 'unsupported' });
    await vi.waitFor(() => ui.getByText('Dokument wird nicht unterstützt'));
    expect(read).not.toHaveBeenCalled();
});

it('uses German names for the archive disclosure', async () => {
    const zipped = await mount('zip', ready, { 'Berichte/health.txt': 'all well', 'Notizen/plan.txt': 'later' });
    await vi.waitFor(() => {
        expect(zipped.statFile).toHaveBeenCalled();
        expect(zipped.read, document.body.textContent ?? '').toHaveBeenCalledWith(expect.objectContaining({
            request: expect.objectContaining({ expectedRevision: 'file-revision' }),
        }));
    });
    await vi.waitFor(async () => {
        expect(await zipped.ui.queryByText('Berichte'), document.body.textContent ?? '').toBeDefined();
    });
    const buttons = (await zipped.ui.queryAllByRole('button')).map(button => button.name);
    expect(buttons).toContain('Berichte ausklappen');
    const expand = await zipped.ui.getByRole('button', { name: 'Berichte ausklappen' });
    await act(async () => { await zipped.ui.press(expand); });
    await zipped.ui.getByRole('button', { name: 'Berichte einklappen' });
    await zipped.ui.getByText('health.txt');
});

it('opens a lone root folder on its first file', async () => {
    const zipped = await mount('zip', ready, { 'Berichte/health.txt': 'all well', 'Berichte/notes.txt': 'later' });
    await vi.waitFor(async () => {
        await zipped.ui.getByRole('button', { name: 'Berichte einklappen' });
        await zipped.ui.getByText('all well');
    });
    expect(await zipped.ui.queryByText('later')).toBeUndefined();
});

it('uses German names for the slide selector', async () => {
    const deck = await mount('pptx', ready, {
        'ppt/presentation.xml': '<p:presentation xmlns:p="urn:p" xmlns:r="urn:r"><p:sldId r:id="rId1"/></p:presentation>',
        'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>',
        'ppt/slides/slide1.xml': '<p:sld xmlns:p="urn:p"/>',
    });
    await deck.ui.findByRole('tablist', { name: 'Folien' });
    await deck.ui.getByRole('tab', { name: 'Folie 1' });
});
