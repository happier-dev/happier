// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/plugin-sdk/resources';
import type { StorageService } from '@happier-dev/plugin-sdk/storage';
import { createPluginTestkit, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';

import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { manifest, plugin } from '../manifest.js';
import { createFillTemplate } from '../testkit/fillTemplate.js';
import { mountDesignEditor } from './mountDesignEditor.js';

it('uses a saved and reopened Layers rename in Fill and exports the new Work with locked paint intact', async () => {
    const work = createFillTemplate();
    work.assets = [];
    work.parameters = work.parameters?.filter(parameter => parameter.kind !== 'image');
    const frameId = 'og';
    const layerId = Object.entries(work.frames[frameId]!.layerTree.nodes).find(([, node]) =>
        node.kind === 'element' && node.attributes['data-name'] === 'Logo')![0];
    const lockedLayer = Object.values(work.frames[frameId]!.layerTree.nodes).find(node =>
        node.kind === 'element' && node.attributes['data-name'] === 'Badge');
    if (lockedLayer?.kind !== 'element') throw new Error('Expected the branded badge layer');
    lockedLayer.attributes['data-design-lock'] = 'full';
    const accountScope = { serverId: 'home', accountId: 'designer' };
    const artifactId = 'template';
    const header = { kind: work.kind, title: 'Launch kit' };
    let revision = { headerVersion: 1, bodyVersion: 1 };
    let body = JSON.stringify(work);
    type CreatedArtifactHeader = ReturnType<typeof ArtifactActionInputSchemasV1['artifact.create']['parse']>['header'];
    const copies = new Map<string, { revision: typeof revision; body: string; header: CreatedArtifactHeader }>();
    const actions = {
        async execute(id: string, value: unknown) {
            if (id === 'artifact.get') {
                const input = ArtifactActionInputSchemasV1[id].parse(value);
                if (input.artifactId === artifactId) return { artifact: { artifactId, revision, body, header } };
                const copy = copies.get(input.artifactId);
                return { artifact: copy ? { artifactId: input.artifactId, ...copy } : null };
            }
            if (id === 'artifact.create') {
                const input = ArtifactActionInputSchemasV1[id].parse(value);
                if (typeof input.body !== 'string') throw new Error('Expected an inline filled Work');
                const copyId = `filled-${copies.size + 1}`;
                const copyRevision = { headerVersion: 1, bodyVersion: 1 };
                copies.set(copyId, { revision: copyRevision, body: input.body, header: input.header });
                return { artifactId: copyId, revision: copyRevision };
            }
            if (id === 'artifact.update') {
                const input = ArtifactActionInputSchemasV1[id].parse(value);
                if (!('body' in input) || typeof input.body !== 'string') throw new Error('Expected an inline Work');
                expect(input.expectedRevision).toEqual(revision);
                body = input.body;
                revision = { ...revision, bodyVersion: revision.bodyVersion + 1 };
                return { artifactId, revision };
            }
            throw new Error(id);
        },
    } as ActionsService;
    const storage = { account: { kv: { async get() { return null; } } } } as StorageService;
    const runtime = await createPluginTestkit({ manifest, module: plugin, services: { actions, storage } });
    onTestFinished(() => runtime.dispose());
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const ui = await createPluginUiTestkit({
        identity: { instanceId: 'design-parameter-save', mountNonce: 'studio' },
        authorPlugin: { id: manifest.id, version: manifest.version },
        surface: () => null,
        surfaceContext: createSurfaceContextFixture({ locale: 'en-US', platform: 'web' }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        handlers: { async executeAction({ action, input }) {
            const id = typeof action === 'string' ? action : action.localId;
            if (id === 'discussion.list') return { v: 1, serverId: 'home', discussions: [], incomplete: false, nextCursor: null };
            expect([DESIGN_ACTION_IDS.edit, DESIGN_ACTION_IDS.templateApply]).toContain(id);
            if (input === undefined) throw new Error('Expected the layer edit payload');
            return runtime.invokeAction(id, input, { surface: 'ui', accountScope });
        } },
    });
    const host = document.createElement('div');
    document.body.append(host);
    const statuses: string[] = [];
    let detach: (() => void) | undefined;
    onTestFinished(async () => {
        await act(async () => detach?.());
        await ui.dispose();
        host.remove();
        vi.unstubAllGlobals();
    });
    const read = () => ({ artifactId, revision, title: header.title, work: DesignWorkV1Schema.parse(JSON.parse(body)) });
    let openedCopyId: string | undefined;
    const mount = () => mountDesignEditor({
        element: host, chrome: 'studio', canEdit: true, serverId: accountScope.serverId, signal: ui.context.signal,
        executeAction: (id, value, options) => ui.context.hostApi.executeAction(id, value, options),
        opened: read(), reopen: async () => read(), onStatus: message => { statuses.push(message); },
        onCreatedWork: async id => { openedCopyId = id; },
        editorOptions: { initialSelection: { frameId, layerId } },
    });
    await act(async () => { detach = mount(); });
    const press = async (label: string) => {
        const button = [...host.querySelectorAll('button')].find(item => (item.getAttribute('aria-label') ?? item.textContent)?.trim() === label);
        expect(button, label).toBeDefined();
        await act(async () => button!.click());
    };
    const type = (label: string, value: string) => {
        const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
        expect(input, label).not.toBeNull();
        input!.value = value;
    };
    // Only a layer's own parameter leads its inspector; elsewhere the design's parameters don't push the styles down.
    const leads = () => [...host.querySelectorAll('.dce-ins section')]
        .findIndex(section => section.getAttribute('aria-label') === 'Layer parameter') === 0;
    expect(leads()).toBe(false);
    await press('Declare parameter');
    type('Parameter key', 'brandName');
    type('Label in Fill', 'Brand name');
    await press('Bind parameter');
    expect(statuses.filter(Boolean)).toEqual([]);
    expect(revision.bodyVersion).toBe(2);
    expect(leads()).toBe(true);

    type('Parameter key', 'companyName');
    await act(async () => {
        host.querySelector('input[aria-label="Parameter key"]')!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press('Save parameter');
    expect(revision.bodyVersion).toBe(3);
    const saved = read().work;
    expect(saved.parameters).toContainEqual({ kind: 'text', key: 'companyName', label: 'Brand name', required: false, multiline: false });
    expect(saved.frames[frameId]!.layerTree.nodes[layerId]).toMatchObject({ attributes: { 'data-design-param': 'companyName' } });
    expect(saved.parameters?.some(parameter => parameter.key === 'brandName')).toBe(false);

    await act(async () => { detach?.(); detach = mount(); });
    await press('Fill');
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    const fillText = async (label: string, value: string) => {
        const field = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
        expect(field, label).not.toBeNull();
        await act(async () => {
            setValue.call(field, value);
            field!.dispatchEvent(new Event('input', { bubbles: true }));
        });
    };
    await fillText('Brand name', 'Saved through the renamed field');
    await fillText('Badge', 'Attempted replacement of the locked badge');
    await press('Create design');
    expect(openedCopyId).toBeDefined();
    const ref = { serverId: accountScope.serverId, artifactId: openedCopyId! };
    const reopened = await runtime.invokeAction(DESIGN_ACTION_IDS.read, { ref }, { surface: 'cli', accountScope });
    expect(reopened).toMatchObject({ revision: { headerVersion: 1, bodyVersion: 1 }, work: {
        parameters: expect.arrayContaining([expect.objectContaining({ key: 'companyName' })]),
    } });
    if (typeof reopened !== 'object' || reopened === null || !('work' in reopened)) throw new Error('Expected the saved Work');
    const savedCopy = DesignWorkV1Schema.parse(reopened.work);
    const copiedFrame = Object.values(savedCopy.frames).find(frame => frame.viewportId === frameId);
    expect(copiedFrame).toBeDefined();
    const output = await runtime.invokeAction(DESIGN_ACTION_IDS.exportCode,
        { ref, frameId: copiedFrame!.frameId, format: 'html-css' }, { surface: 'cli', accountScope });
    expect(output).toMatchObject({ filename: 'design.html', mimeType: 'text/html' });
    expect(output).toMatchObject({ code: expect.stringContaining('Saved through the renamed field') });
    expect(output).toMatchObject({ code: expect.stringContaining('New in v0.3') });
    expect(output).toMatchObject({ code: expect.stringContaining('var(--sc-accent)') });
    expect(output).toMatchObject({ code: expect.stringMatching(/#e0573a/i) });
    expect(output).not.toMatchObject({ code: expect.stringContaining('Attempted replacement of the locked badge') });
});
