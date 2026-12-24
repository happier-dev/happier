import { expect, it } from 'vitest';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/plugin-sdk/resources';

import * as design from '../manifest.js';
import { importDesignHtml } from '../artifacts/designMarkup.js';
import type { DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { DEFAULT_DESIGN_RENDER_MODE } from '../render/resolveDesignRenderScene.js';
import { DESIGN_ACTION_IDS as ids } from './designActionIds.js';
import { runDesignRenderAction, type DesignRenderEffects } from './designRenderActions.js';

it('discovers all social frame presets and captures Design work at their exact sizes', async () => {
    const accountScope = { serverId: 'home', accountId: 'requester' };
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const ref = { serverId: accountScope.serverId, artifactId: 'design-work' };
    const artifactRef = { ...ref, artifactId: 'rendered-png', revision };
    let snapshot: Awaited<ReturnType<DesignRenderEffects['open']>> = null;
    // Keep Action dispatch and scene compilation real. Replace Home storage and Chromium at their boundaries.
    const actions = {
        async execute(id: string, value: unknown) {
            if (id !== 'artifact.create') throw new Error(`Unexpected native Action ${id}`);
            const input = ArtifactActionInputSchemasV1[id].parse(value);
            if (!('body' in input)) throw new Error('Expected inline Design work');
            snapshot = { artifact: { artifactId: ref.artifactId, revision, body: input.body, header: input.header } };
            return { artifactId: ref.artifactId, revision };
        },
    } as ActionsService;
    const kit = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions } });
    try {
        const context = { surface: 'agent', accountScope } as const;
        const guide = await kit.invokeAction(ids.guide, {}, context);
        // An Agent runs an Action by the full id. A short one sends it looking for something that isn't there.
        const text = (guide as { guide: string }).guide;
        for (const id of [ids.panelStart, ids.create, ids.viewports, ids.frame]) {
            expect(text.split(id).slice(0, -1).filter(before => !before.endsWith('happier.design/actions/')), id).toEqual([]);
        }
        const expected = [
            { id: 'social-og-card', width: 1200, height: 630 },
            { id: 'social-landscape-post', width: 1600, height: 900 },
            { id: 'social-instagram-portrait', width: 1080, height: 1350 },
            { id: 'social-carousel-square', width: 1080, height: 1080 },
            { id: 'social-story-reel', width: 1080, height: 1920,
                safeZone: { topPct: 14, bottomPct: 20, leftPct: 0, rightPct: 0 } },
            { id: 'social-youtube-thumb', name: 'YouTube thumbnail', width: 1280, height: 720 },
        ];
        expect(guide).toMatchObject({ framePresets: expect.arrayContaining(expected.map(preset => expect.objectContaining(preset))) });
        const presets = (guide as { framePresets: DesignWorkV1['viewports'] }).framePresets;
        expect(presets).toHaveLength(expected.length);
        const viewports = presets.map(({ id, name, width, height }) => ({ id, name, width, height }));
        const frames = viewports.map(viewport => ({ frameId: viewport.id, frameRevision: 1, viewportId: viewport.id,
            layerTree: importDesignHtml('<h1>Launch day</h1>'), stylesheet: '', styles: {} }));
        await kit.invokeAction(ids.create, { title: 'Launch campaign', work: {
            v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: frames.map(frame => frame.frameId),
            nodes: Object.fromEntries(viewports.map(viewport => [viewport.id, { kind: 'frame', title: viewport.name, children: [] }])),
            frames: Object.fromEntries(frames.map(frame => [frame.frameId, frame])), viewports, themeModes: [], assets: [],
        } }, context);

        for (const { id, width, height } of expected) {
            const rendered = await runDesignRenderAction(ids.screenshot, { ref, revision, frameId: id, frameRevision: 1,
                viewportId: id, modeId: DEFAULT_DESIGN_RENDER_MODE }, {
                requesterAccountId: accountScope.accountId,
                signal: new AbortController().signal,
                reverse: async () => ({ v: 1, status: 'unavailable', reason: 'stale_renderer' }),
                open: async () => snapshot,
                openRepo: async () => { throw new Error('Artifact captures use the Artifact store'); },
                render: async ([frame]) => {
                    expect(frame?.viewport).toEqual({ width, height });
                    if (frame?.operation.kind !== 'screenshot') throw new Error('Expected a screenshot frame');
                    expect(frame.rasterExpression).toContain('Launch day');
                    return { ok: true, observations: [{ kind: 'screenshot', pngBase64: 'fixture' }] };
                },
                persist: async () => ({ artifactRef, digest: 'a'.repeat(64), byteSize: 67, mime: 'image/png' }),
            });
            expect(rendered).toMatchObject({ artifactRef, width, height });
        }
    } finally { await kit.dispose(); }
});

it('gives Agents a first Design work they can save as it is', async () => {
    let saved: unknown;
    const actions = {
        async execute(id: string, value: unknown) {
            if (id !== 'artifact.create') throw new Error(`Unexpected native Action ${id}`);
            const input = ArtifactActionInputSchemasV1[id].parse(value);
            if ('body' in input) saved = JSON.parse(input.body as string);
            return { artifactId: 'design-work', revision: { headerVersion: 1, bodyVersion: 1 } };
        },
    } as ActionsService;
    const kit = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions } });
    try {
        const context = { surface: 'agent', accountScope: { serverId: 'home', accountId: 'requester' } } as const;
        const { starterWork } = await kit.invokeAction(ids.guide, {}, context) as { starterWork: DesignWorkV1 };
        await kit.invokeAction(ids.create, { title: 'Kettle shop', work: starterWork }, context);
        expect(saved).toEqual(starterWork);

        // A mistake inside a layer has to say which layer, or an Agent can only guess again.
        const mistaken = structuredClone(starterWork);
        const heading = mistaken.frames.page?.layerTree.nodes.heading;
        if (heading?.kind !== 'element') throw new Error('Expected the starter heading');
        heading.styles = { textSize: '32px' };
        await expect(kit.invokeAction(ids.create, { title: 'Kettle shop', work: mistaken }, context)).rejects.toMatchObject({
            code: 'design_invalid_edit', message: expect.stringContaining('work.frames.page.layerTree.nodes.heading.styles'),
        });
    } finally { await kit.dispose(); }
});
