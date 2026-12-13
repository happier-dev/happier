// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/plugin-sdk/resources';
import { createPluginTestkit, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';

import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { manifest, plugin } from '../manifest.js';
import { createFillTemplate } from '../testkit/fillTemplate.js';
import { mountDesignEditor } from './mountDesignEditor.js';

it('persists and renames a parameter with blank optional fields through the hosted Action client', async () => {
    const work = createFillTemplate();
    work.assets = [];
    work.parameters = work.parameters?.filter(parameter => parameter.kind !== 'image');
    const frameId = 'og';
    const layerId = Object.entries(work.frames[frameId]!.layerTree.nodes).find(([, node]) =>
        node.kind === 'element' && node.attributes['data-name'] === 'Logo')![0];
    const accountScope = { serverId: 'home', accountId: 'designer' };
    const artifactId = 'template';
    const header = { kind: work.kind, title: 'Launch kit' };
    let revision = { headerVersion: 1, bodyVersion: 1 };
    let body = JSON.stringify(work);
    const actions = {
        async execute(id: string, value: unknown) {
            if (id === 'artifact.get') return { artifact: { artifactId, revision, body, header } };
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
    const runtime = await createPluginTestkit({ manifest, module: plugin, services: { actions } });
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
            expect(id).toBe(DESIGN_ACTION_IDS.edit);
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
    await act(async () => { detach = mountDesignEditor({
        element: host, chrome: 'studio', canEdit: true, serverId: accountScope.serverId, signal: ui.context.signal,
        executeAction: (id, value, options) => ui.context.hostApi.executeAction(id, value, options),
        opened: read(), reopen: async () => read(), onStatus: message => { statuses.push(message); },
        editorOptions: { initialSelection: { frameId, layerId } },
    }); });
    const press = async (label: string) => {
        const button = [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
        expect(button, label).toBeDefined();
        await act(async () => button!.click());
    };
    const type = (label: string, value: string) => {
        const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
        expect(input, label).not.toBeNull();
        input!.value = value;
    };
    await press('Declare parameter');
    type('Parameter key', 'brandName');
    type('Label in Fill', 'Brand name');
    await press('Bind parameter');
    expect(statuses.filter(Boolean)).toEqual([]);
    expect(revision.bodyVersion).toBe(2);

    type('Parameter key', 'companyName');
    await press('Save parameter');
    expect(revision.bodyVersion).toBe(3);
    const saved = read().work;
    expect(saved.parameters).toContainEqual({ kind: 'text', key: 'companyName', label: 'Brand name', required: false, multiline: false });
    expect(saved.frames[frameId]!.layerTree.nodes[layerId]).toMatchObject({ attributes: { 'data-design-param': 'companyName' } });
    expect(saved.parameters?.some(parameter => parameter.key === 'brandName')).toBe(false);
});
