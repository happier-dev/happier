import { expect, it, vi } from 'vitest';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { pluginActionDeclarationIsReadOnlyForInput } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { importDesignHtml } from '../artifacts/designMarkup.js';
import { createDesignRepoFrameEntries, decodeDesignRepoFrame, encodeDesignRepoFrame } from '../artifacts/designRepoFormat.js';
import type { DesignFrameV1, DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { DESIGN_ACTION_IDS as ids } from './designActionIds.js';
import { runDesignRenderAction, type DesignRenderEffects } from './designRenderActions.js';
import { designRenderActions } from './designRenderDeclarations.js';
import { readOpenedDesignBreakpoints } from './designWorkBreakpoints.js';

const ref = { kind: 'repo', workspaceId: 'launch', machineId: 'selected-checkout', path: '.happier/designs/launch/work.json' } as const;
const source: DesignFrameV1 = { frameId: 'story', frameRevision: 1, viewportId: 'social-story-reel', styles: {},
    stylesheet: '.grid { display: grid; grid-template-columns: 2fr 1fr }',
    layerTree: importDesignHtml('<div class="grid"><h1 data-design-param="hero">Review launch</h1></div>') };
const { html, css } = encodeDesignRepoFrame(source);
const { frame } = decodeDesignRepoFrame(createDesignRepoFrameEntries({ story: source }).story!, html, css);
const work: DesignWorkV1 = { v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['story'],
    nodes: { story: { kind: 'frame', title: 'Launch', children: [] } }, frames: { story: frame },
    viewports: [{ id: 'social-story-reel', name: 'Story', width: 1080, height: 1920 }], themeModes: [], assets: [] };
const scene = { frameId: 'story', frameRevision: frame.frameRevision, viewportId: 'social-story-reel', modeId: 'default' };
const target = { ...scene, ref };
const repoSaveBasis = { manifestHash: 'a'.repeat(64), files: {} };
const repoTarget = { ...target, repoSaveBasis };
const screenshot = { artifactRef: { serverId: 'home', artifactId: 'captured', revision: { headerVersion: 1, bodyVersion: 1 } },
    digest: 'a'.repeat(64), byteSize: 67, mime: 'image/png' as const };
const artifactTarget = { ...scene, ref: { serverId: 'home', artifactId: 'design' }, revision: { headerVersion: 1, bodyVersion: 1 } };

function renderFixture() {
    // Replace the admitted file read, browser, and screenshot storage boundaries.
    const effects = {
        requesterAccountId: 'requester', signal: new AbortController().signal,
        reverse: vi.fn(async () => { throw new Error('Artifact reverse transport only'); }),
        open: vi.fn(async () => { throw new Error('Artifact storage only'); }),
        openRepo: vi.fn(async () => ({ work, media: undefined })),
        render: vi.fn<DesignRenderEffects['render']>(async ([input]) => {
            expect(input).toMatchObject({ viewport: { width: 1080, height: 1920 } });
            if (input?.operation.kind === 'screenshot') {
                expect(input).toMatchObject({ rasterExpression: expect.stringContaining('<foreignObject') });
                expect(input).toMatchObject({ rasterExpression: expect.stringContaining('Review launch') });
                expect(input).not.toHaveProperty('html');
            } else {
                expect(input).toMatchObject({ html: expect.stringContaining('Review launch') });
            }
            const nodeId = Object.entries(frame.layerTree.nodes).find(([, node]) => node.kind === 'element' && node.tag === 'h1')![0];
            return { ok: true, observations: [input?.operation.kind === 'lint/geometry' ? {
                kind: 'lint/geometry', nodes: [{ nodeId, bounds: { x: 0, y: 1, width: 1100, height: 70 },
                    text: { color: 'rgb(20, 20, 20)', fontSize: 24, fontWeight: '700', backgrounds: [] } }],
            } : { kind: 'screenshot', pngBase64: 'capture' }] };
        }),
        persist: vi.fn(async () => screenshot),
    };
    return effects;
}

it('captures one exact repo Work scene and preserves checkout and stale-frame refusals', async () => {
    const effects = renderFixture();
    await expect(runDesignRenderAction(ids.screenshot, repoTarget, effects)).resolves.toMatchObject({
        ...target, ...screenshot, placement: 'daemon', width: 1080, height: 1920,
    });
    expect(effects.openRepo).toHaveBeenCalledWith(ref, repoSaveBasis);
    await expect(runDesignRenderAction(ids.screenshot, { ...repoTarget, frameRevision: target.frameRevision - 1 }, effects))
        .rejects.toMatchObject({ code: 'stale_renderer' });
    effects.openRepo.mockRejectedValueOnce(new PluginError({ code: 'source_unavailable', message: 'Machine offline' }));
    await expect(runDesignRenderAction(ids.screenshot, repoTarget, effects)).rejects.toMatchObject({ code: 'source_unavailable' });
    expect(effects.render).toHaveBeenCalledTimes(1);
    expect(effects.persist).toHaveBeenCalledTimes(1);
});

it('lints rendered repo geometry, unmeasured contrast, and a retained parameter binding without creating an image', async () => {
    const effects = renderFixture();
    const headlineId = Object.entries(frame.layerTree.nodes).find(([, node]) => node.kind === 'element' && node.tag === 'h1')![0];
    effects.openRepo.mockResolvedValueOnce({ work: { ...work, parameters: [{ key: 'hero', label: 'Hero', kind: 'image' }] }, media: undefined });
    await expect(runDesignRenderAction(ids.lint, repoTarget, effects)).resolves.toMatchObject({
        ...target, placement: 'daemon', summary: { errors: 1, warnings: 3 },
        issues: expect.arrayContaining(['outside_frame', 'safe_zone_overflow', 'contrast_not_checked', 'invalid_parameter_binding'].map(code =>
            expect.objectContaining({ code, frameId: target.frameId, nodeId: headlineId }))),
    });
    expect(effects.persist).not.toHaveBeenCalled();
});

it.each([
    { sourceId: 'launch-project', project: [760], account: [420], width: 760, foreignWidth: 420 },
    { sourceId: undefined, project: undefined, account: [520], width: 520, foreignWidth: 760 },
])('renders only the inherited widths of the exact open Work ($width)', async ({ sourceId, project, account, width, foreignWidth }) => {
    const { viewportId: _viewportId, ...linked } = frame;
    const responsive = { ...work, viewports: [], frames: { story: linked } };
    const breakpointReads = {
        readPreferences: async () => ({ breakpoints: account }),
        readProjectBreakpoints: async (id: string) => {
            expect(id).toBe(sourceId);
            return project;
        },
    };
    const effects = {
        ...renderFixture(),
        async reverse() { return { v: 1, status: 'unavailable', reason: 'mount_unavailable' } as const; },
        async open() {
            return { artifact: { artifactId: 'design', header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1,
                ...(sourceId ? { projectSourceId: sourceId } : {}) },
                revision: artifactTarget.revision, body: JSON.stringify(responsive) } };
        },
        readBreakpoints: (opened: Parameters<typeof readOpenedDesignBreakpoints>[0]) => readOpenedDesignBreakpoints(opened, breakpointReads),
        async render([input]: Parameters<DesignRenderEffects['render']>[0]) {
            expect(input?.viewport.width).toBe(width);
            return { ok: true, observations: [{ kind: 'screenshot', pngBase64: 'capture' }] } as const;
        },
    };
    const capture = { ...artifactTarget, viewportId: `bp-${width}` };
    await expect(runDesignRenderAction(ids.screenshot, capture, effects)).resolves.toMatchObject({ placement: 'daemon', width });
    await expect(runDesignRenderAction(ids.screenshot, { ...capture, viewportId: `bp-${foreignWidth}` }, effects))
        .rejects.toMatchObject({ code: 'design_viewport_unavailable' });
});

it('sends exact mounted PNG bytes to Artifact custody when Studio explicitly saves a capture', async () => {
    const effects: DesignRenderEffects = {
        ...renderFixture(),
        reverse: vi.fn(async () => ({ v: 1, status: 'rendered', target: artifactTarget, requesterAccountId: 'requester',
            engine: 'chromium', viewport: { width: 1080, height: 1920 },
            observation: { kind: 'screenshot', pngBase64: 'capture' } })),
        persist: vi.fn(async () => screenshot),
    };
    await expect(runDesignRenderAction(ids.screenshot, { ...artifactTarget, destination: 'artifact' }, effects))
        .resolves.toMatchObject({ ...screenshot, placement: 'mounted', revision: artifactTarget.revision });
    expect(effects.persist).toHaveBeenCalledWith('capture', artifactTarget.ref, 'artifact');
});

it.each(['mount', 'daemon'] as const)('captures the unsaved scene through the %s renderer with the saved Work as its basis', async placement => {
    const draftScene: DesignWorkV1 = { ...work, frames: { story: {
        ...frame, layerTree: importDesignHtml('<h1>Better launch</h1>'),
    } } };
    const effects: DesignRenderEffects = {
        ...renderFixture(),
        async reverse(request) {
            expect(request).toMatchObject({ target: artifactTarget, operation: { kind: 'screenshot', draftScene } });
            return placement === 'mount' ? { v: 1, status: 'rendered', target: request.target,
                requesterAccountId: 'requester', engine: 'chromium', viewport: { width: 1080, height: 1920 },
                observation: { kind: 'screenshot', pngBase64: 'capture' } }
                : { v: 1, status: 'unavailable', reason: 'mount_unavailable' };
        },
        async open() {
            if (placement === 'mount') throw new Error('Mounted capture already completed');
            return { artifact: { artifactId: 'design', header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1 },
                revision: artifactTarget.revision, body: JSON.stringify(work) } };
        },
        async render([input]) {
            if (placement === 'mount') throw new Error('Mounted capture already completed');
            expect(input).toMatchObject({ rasterExpression: expect.stringContaining('Better launch') });
            expect(input).not.toMatchObject({ rasterExpression: expect.stringContaining('Review launch') });
            return { ok: true, observations: [{ kind: 'screenshot', pngBase64: 'capture' }] };
        },
    };
    await expect(runDesignRenderAction(ids.screenshot, { ...artifactTarget, draftScene }, effects))
        .resolves.toMatchObject({ ...screenshot, placement: placement === 'mount' ? 'mounted' : 'daemon' });
});

it('reports a sandbox-blocked screenshot as unavailable only when the caller can continue without an image', async () => {
    const effects: DesignRenderEffects = {
        ...renderFixture(),
        async reverse() {
            return { v: 1, status: 'unavailable', reason: 'mount_unavailable' };
        },
        async open() {
            return { artifact: { artifactId: 'design', header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1 },
                revision: artifactTarget.revision, body: JSON.stringify(work) } };
        },
        async render() {
            return { ok: false, errorCode: 'sandbox_unavailable' };
        },
    };
    const capture = { ...artifactTarget, destination: 'artifact' as const };
    await expect(runDesignRenderAction(ids.screenshot, { ...capture, reportUnavailable: true }, effects))
        .resolves.toEqual({ unavailable: 'sandbox_unavailable' });
    await expect(runDesignRenderAction(ids.screenshot, capture, effects))
        .rejects.toMatchObject({ code: 'sandbox_unavailable' });
    expect(effects.persist).not.toHaveBeenCalled();
});

it('compiles the exact Artifact into a PDF without querying a mounted renderer or saving media', async () => {
    const effects: DesignRenderEffects = {
        ...renderFixture(),
        open: vi.fn(async () => ({ artifact: { artifactId: 'design', header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1 },
            revision: artifactTarget.revision, body: JSON.stringify(work) } })),
        render: vi.fn(async () => ({ ok: true, observations: [{ kind: 'pdf', pdfBase64: 'JVBERg==' }] })),
    };
    await expect(runDesignRenderAction(ids.screenshot, { ...artifactTarget, format: 'pdf' }, effects))
        .resolves.toMatchObject({ placement: 'daemon', mime: 'application/pdf', pdfBase64: 'JVBERg==' });
    expect(effects.reverse).not.toHaveBeenCalled();
    expect(effects.persist).not.toHaveBeenCalled();
    expect(effects.render).toHaveBeenCalledWith([expect.objectContaining({ operation: { kind: 'pdf' } })]);

    const unavailable: DesignRenderEffects = { ...effects, render: async () => ({ ok: false, errorCode: 'design_renderer_unavailable' }) };
    await expect(runDesignRenderAction(ids.screenshot, { ...artifactTarget, format: 'pdf' }, unavailable))
        .rejects.toMatchObject({ code: 'design_pdf_requires_chromium' });
});

it('declares PNG persistence as an effect and leaves preflight read-only', () => {
    const capture = designRenderActions[ids.screenshot];
    expect(capture.dangerLevel).toBe('writesLocal');
    expect(pluginActionDeclarationIsReadOnlyForInput(capture, artifactTarget)).toBe(false);
    expect(pluginActionDeclarationIsReadOnlyForInput(capture, { ...artifactTarget, format: 'pdf' })).toBe(true);
    expect(designRenderActions[ids.lint]).toMatchObject({ readOnly: true, dangerLevel: 'safe' });
});
