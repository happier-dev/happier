import { expect, it, vi } from 'vitest';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { PROJECT_SOURCE_READ_ACTION_ID_V1, pluginActionDeclarationIsReadOnlyForInput, type ActionsService } from '@happier-dev/plugin-sdk/actions';
import type { StorageService } from '@happier-dev/plugin-sdk/storage';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { importDesignHtml } from '../artifacts/designMarkup.js';
import { createDesignRepoFrameEntries, decodeDesignRepoFrame, encodeDesignRepoFrame } from '../artifacts/designRepoFormat.js';
import { DesignWorkV1Schema, type DesignFrameV1, type DesignWorkV1 } from '../artifacts/designWorkV1.js';
import * as design from '../manifest.js';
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

it('reads computed styles from an exact checkout and preserves a checkout refusal', async () => {
    const effects = renderFixture();
    const nodeId = frame.layerTree.roots[0]!;
    const observation = { nodes: [{ nodeId, bounds: { x: 0, y: 1, width: 10, height: 10 }, properties: { color: 'rgb(20, 20, 20)' } }],
        missingNodeIds: [], unsupportedProperties: [], unavailableFonts: [] };
    effects.render.mockResolvedValueOnce({ ok: true, observations: [{ kind: 'styles', observation }] });
    const input = { ...repoTarget, nodeIds: [nodeId], properties: ['color'] };
    await expect(runDesignRenderAction(ids.stylesRead, input, effects)).resolves.toMatchObject({
        ...target, observation, placement: 'daemon',
    });
    expect(effects.openRepo).toHaveBeenCalledWith(ref, repoSaveBasis);
    expect(effects.render.mock.calls[0]?.[0][0]?.operation).toEqual({ kind: 'styles', nodeIds: [nodeId], properties: ['color'] });

    const refusal = new PluginError({ code: 'access_denied', message: 'Checkout access denied' });
    effects.openRepo.mockRejectedValueOnce(refusal);
    const otherCheckout = { ...ref, workspaceId: 'other-checkout' };
    await expect(runDesignRenderAction(ids.stylesRead, { ...input, ref: otherCheckout }, effects)).rejects.toBe(refusal);
    expect(effects.openRepo).toHaveBeenLastCalledWith(otherCheckout, repoSaveBasis);
    expect(effects.render).toHaveBeenCalledTimes(1);
});

it('refuses inline output through the published Screenshot input before any render', async () => {
    const effects = renderFixture();
    await expect(runDesignRenderAction(ids.screenshot, { ...repoTarget, destination: 'inline' }, effects))
        .rejects.toMatchObject({ code: 'invalid_input' });
    expect(effects.openRepo).not.toHaveBeenCalled();
    expect(effects.render).not.toHaveBeenCalled();
});

it('returns the exact screenshot in memory with no separate picture write', async () => {
    const effects = renderFixture();
    await expect(runDesignRenderAction(ids.screenshot, repoTarget, { ...effects, inlineScreenshot: true })).resolves.toMatchObject({
        ...target, pngBase64: 'capture', placement: 'daemon', width: 1080, height: 1920,
    });
    expect(effects.persist).not.toHaveBeenCalled();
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
    { id: ids.lint, useCanvas: false }, { id: ids.screenshot, useCanvas: false },
    { id: ids.lint, useCanvas: true }, { id: ids.screenshot, useCanvas: true },
])('renders a checkout Fill mode through $id (use canvas: $useCanvas)', async ({ id, useCanvas }) => {
    const effects = renderFixture();
    const filledEffects: DesignRenderEffects = {
        ...effects,
        openRepo: async () => ({
            work: { ...work,
                ...(useCanvas ? { frames: { story: { ...frame, modeId: 'dark' } } } : {}),
                parameters: [{ key: 'appearance', kind: 'mode', label: 'Appearance', required: true,
                    ...(useCanvas ? { defaultModeId: 'light' } : {}) }],
            },
            repoTokenModes: [
                { id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-ink': '#112233' } },
                { id: 'dark', name: 'Dark', kind: 'dark', tokens: { '--sc-ink': '#ddeeff' } },
            ],
        }),
        async render([input]) {
            if (input?.operation.kind === 'screenshot') {
                expect(input).toMatchObject({ rasterExpression: expect.stringContaining('#ddeeff') });
                return { ok: true, observations: [{ kind: 'screenshot', pngBase64: 'capture' }] };
            }
            expect(input).toMatchObject({ operation: { kind: 'lint/geometry' }, html: expect.stringContaining('#ddeeff') });
            return { ok: true, observations: [{ kind: 'lint/geometry', nodes: [] }] };
        },
    };
    const input = { ...repoTarget, modeId: 'light',
        ...(useCanvas ? { filledValues: {} } : { filledValues: { appearance: 'dark' } }),
    } as const;
    await expect(runDesignRenderAction(id, input, filledEffects)).resolves.toMatchObject({
        placement: 'daemon', ...(id === ids.screenshot ? screenshot : { issues: expect.any(Array) }),
    });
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
            return { artifact: { artifactId: 'design', header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1 },
                ...(sourceId ? { provenance: { projectSourceId: sourceId } } : {}),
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
    const draftScene = { ...responsive, frames: { story: {
        ...linked, layerTree: importDesignHtml('<h1>Responsive draft</h1>'),
    } } };
    await expect(runDesignRenderAction(ids.screenshot, { ...capture, draftScene }, effects))
        .resolves.toMatchObject({ placement: 'daemon', width });
    await expect(runDesignRenderAction(ids.screenshot, { ...capture, viewportId: `bp-${foreignWidth}` }, effects))
        .rejects.toMatchObject({ code: 'design_viewport_unavailable' });
});

it.each([
    { kind: 'layout', width: 768, height: 1024 },
    { kind: 'single', width: 768, height: 1024 },
    { kind: 'batch', width: 860, height: 1024 },
    { kind: 'pinned', width: 1080, height: 1920 },
    { kind: 'offline' },
])('returns a usable post-edit check for a $kind Artifact save', async ({ kind, width, height }) => {
    const { viewportId: _viewportId, ...linked } = frame;
    let savedWork = kind === 'pinned' ? work : { ...work, viewports: [], frames: { story: linked } };
    let revision = artifactTarget.revision;
    const sourceId = kind === 'batch' ? 'launch-project' : undefined;
    const header = { kind: DESIGN_WORK_ARTIFACT_KIND_V1 };
    const snapshot = () => ({ artifact: { artifactId: 'design', header, ...(sourceId ? { provenance: { projectSourceId: sourceId } } : {}), revision, body: JSON.stringify(savedWork) } });
    const readPreferences = async () => {
        if (kind === 'pinned' || kind === 'offline') throw new PluginError({ code: 'design_settings_unavailable' });
        return { breakpoints: [768] };
    };
    const readProjectBreakpoints = async (id: string) => {
        expect(id).toBe(sourceId);
        return [860];
    };
    const actions = {
        async execute(id: string | { localId: string }, input: JsonValue) {
            if (id === 'artifact.get') return snapshot();
            if (id === PROJECT_SOURCE_READ_ACTION_ID_V1) {
                if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.sourceId !== 'string') {
                    throw new Error('Expected the saved Project Source id');
                }
                return { ok: true, source: { designBreakpoints: await readProjectBreakpoints(input.sourceId) } };
            }
            if (id !== 'artifact.update' || !input || typeof input !== 'object' || Array.isArray(input) || typeof input.body !== 'string') {
                throw new Error('Expected the Artifact update');
            }
            expect(input.expectedRevision).toEqual(revision);
            savedWork = DesignWorkV1Schema.parse(JSON.parse(input.body));
            revision = { ...revision, bodyVersion: revision.bodyVersion + 1 };
            return { artifactId: 'design', revision };
        },
    } as ActionsService;
    const storage = { account: { kv: { async get() { return { value: await readPreferences() }; } } } } as unknown as StorageService;
    const kit = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
    const { ref, frameId, frameRevision } = artifactTarget;
    const styles = { opacity: '0.5' };
    const operations = [{ op: 'set_frame_styles', styles }];
    const basis = { ref, expectedRevision: revision };
    const caller = { surface: 'ui', accountScope: { serverId: ref.serverId, accountId: 'requester' } } as const;
    try {
        const response = kind === 'layout'
            ? await kit.invokeAction(ids.layout, { ...basis, frameId, expectedFrameRevision: frameRevision, styles }, caller)
            : await kit.invokeAction(ids.edit, { ...basis, mutationId: 'viewport-edit',
                ...(kind === 'batch' ? { edits: [{ frameId, operations }] } : { frameId, expectedFrameRevision: frameRevision, operations }),
            }, caller);
        expect(savedWork.frames.story?.styles).toMatchObject(styles);
        const savedFrameRevision = savedWork.frames.story!.frameRevision;
        expect(savedFrameRevision).toBeGreaterThan(frameRevision);
        const result = response as { designCheck?: { input: JsonValue }; designChecks?: { input: JsonValue }[] };
        const hint = kind === 'batch' ? result.designChecks?.[0] : result.designCheck;
        if (kind === 'offline') {
            expect(response).toMatchObject({ verdict: 'committed', revision });
            expect(hint).toBeUndefined();
            return;
        }
        expect(hint).toMatchObject({ action: ids.lint, input: { revision, frameRevision: savedFrameRevision } });
        const effects: DesignRenderEffects = {
            ...renderFixture(),
            async reverse() { return { v: 1, status: 'unavailable', reason: 'mount_unavailable' }; },
            async open() { return snapshot(); },
            readBreakpoints: opened => readOpenedDesignBreakpoints(opened, { readPreferences, readProjectBreakpoints }),
            async render([input]) {
                expect(input?.viewport).toEqual({ width, height });
                return { ok: true, observations: [{ kind: 'lint/geometry', nodes: [] }] };
            },
        };
        await expect(runDesignRenderAction(ids.lint, hint!.input, effects)).resolves.toMatchObject({
            revision, frameRevision: savedFrameRevision, placement: 'daemon', viewport: { width, height },
        });
    } finally {
        await kit.dispose();
    }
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

it.each(['sandbox_unavailable', 'browser_runtime_provisioning_failed'] as const)(
    'reports %s as unavailable only when the screenshot caller can continue without an image', async (errorCode) => {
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
            return { ok: false, errorCode };
        },
    };
    const capture = { ...artifactTarget, destination: 'artifact' as const };
    await expect(runDesignRenderAction(ids.screenshot, { ...capture, reportUnavailable: true }, effects))
        .resolves.toEqual({ unavailable: errorCode });
    await expect(runDesignRenderAction(ids.screenshot, capture, effects))
        .rejects.toMatchObject({ code: errorCode });
    expect(effects.persist).not.toHaveBeenCalled();
});

it.each(['profile_policy_denied', 'capture_failed'] as const)(
    'preserves managed-first screenshot failure %s even with an open page', async code => {
        const effects: DesignRenderEffects = {
            ...renderFixture(),
            async reverse() {
                return { v: 1, status: 'rendered', target: artifactTarget, requesterAccountId: 'requester',
                    engine: 'webkit', viewport: { width: 1080, height: 1920 },
                    observation: { kind: 'screenshot', pngBase64: 'capture' } };
            },
            async open() {
                return { artifact: { artifactId: 'design', header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1 },
                    revision: artifactTarget.revision, body: JSON.stringify(work) } };
            },
            async render() { return { ok: false, errorCode: code, message: 'Managed capture failed' }; },
        };
        await expect(runDesignRenderAction(ids.screenshot,
            { ...artifactTarget, destination: 'artifact', reportUnavailable: true, preferManaged: true }, effects))
            .rejects.toMatchObject({ code, message: 'Managed capture failed' });
    },
);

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

it('renders the sent draft at its frozen viewport after personal defaults change', async () => {
    const { viewportId: _viewportId, ...responsiveFrame } = frame;
    const saved = { ...work, frames: { story: responsiveFrame }, viewports: [] };
    const draftScene = {
        ...saved,
        frames: { story: { ...responsiveFrame, layerTree: importDesignHtml('<h1>Frozen mixed frame</h1>') } },
        viewports: [{ id: 'bp-640', name: 'Tablet', width: 640, height: 900 }],
    };
    const effects: DesignRenderEffects = {
        ...renderFixture(),
        async reverse() { return { v: 1, status: 'unavailable', reason: 'mount_unavailable' }; },
        async open() {
            return { artifact: { artifactId: 'design', header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1 },
                revision: artifactTarget.revision, body: JSON.stringify(saved) } };
        },
        async readBreakpoints() { return { breakpoints: [520], personalBreakpoints: [] }; },
        async render([input]) {
            expect(input).toMatchObject({
                viewport: { width: 640, height: 900 },
                rasterExpression: expect.stringContaining('Frozen mixed frame'),
            });
            return { ok: true, observations: [{ kind: 'screenshot', pngBase64: 'capture' }] };
        },
    };
    const capture = { ...artifactTarget, viewportId: 'bp-640', draftScene };
    await expect(runDesignRenderAction(ids.screenshot, capture, effects)).resolves.toMatchObject({ width: 640, height: 900 });
    await expect(runDesignRenderAction(ids.screenshot, { ...capture, frameRevision: capture.frameRevision + 1 }, effects))
        .rejects.toMatchObject({ code: 'stale_renderer' });
});
