import { describe, expect, it } from 'vitest';
import { computeSha256HexDigest, definePlugin, type JsonValue } from '@happier-dev/plugin-sdk';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/plugin-sdk/resources';

import { manifest } from '../manifest.js';
import { createDesignPackageAssetV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { importDesignHtml } from '../artifacts/designMarkup.js';
import { exportDesignCode } from '../artifacts/designExport.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { decodeDesignWorkContent, designAccountStorageAccess, designActions } from './designActions.js';
import { designExportActions } from './designExportActions.js';

const codeActions = { ...designExportActions, [DESIGN_ACTION_IDS.code]: designActions[DESIGN_ACTION_IDS.code],
    [DESIGN_ACTION_IDS.tokens]: designActions[DESIGN_ACTION_IDS.tokens],
    [DESIGN_ACTION_IDS.read]: designActions[DESIGN_ACTION_IDS.read], [DESIGN_ACTION_IDS.frame]: designActions[DESIGN_ACTION_IDS.frame] };
const exportRuntime = definePlugin({ id: manifest.id, version: manifest.version,
    hostAccess: { required: [designAccountStorageAccess] }, actions: codeActions });
const exportManifest = {
    ...exportRuntime.manifest,
    contributes: { actions: manifest.contributes.actions?.filter(action => Object.hasOwn(codeActions, action.id)) ?? [] },
};


const accountScope = { serverId: 'home', accountId: 'requester' };
const workRef = { serverId: 'home', artifactId: 'work' };
const systemRef = { serverId: 'home', artifactId: 'system' };
const revision = { headerVersion: 1, bodyVersion: 2 };
const tokenModes = [{
    id: 'sunrise', name: 'Sunrise', kind: 'light', tokens: {
        '--sc-ink': '#1234', '--sc-space': '1.25rem', '--sc-alpha': '0.5',
        '--sc-surface': 'oklch(0.65 0.21 30)', '--sc-composite': 'linear-gradient(#123, #456)',
    },
}, {
    id: 'midnight', name: 'Midnight', kind: 'dark', tokens: { '--sc-ink': '#fed', '--sc-space': '16px' },
}];
const rawText = '{globalThis.executed = true} {{ app }} & <script>oops</script>';
const tree = importDesignHtml('<article class="card"><span></span><img alt="preview"><svg viewBox="0 0 16 16"><path d="M 0 0 L 16 16" stroke-width="2"></path></svg></article>');
const span = Object.values(tree.nodes).find(node => node.kind === 'element' && node.tag === 'span');
const img = Object.values(tree.nodes).find(node => node.kind === 'element' && node.tag === 'img');
if (span?.kind !== 'element' || img?.kind !== 'element') throw new Error('Invalid scene fixture');
span.children.push('label');
tree.nodes.label = { kind: 'text', text: rawText };
const image = createDesignPackageAssetV1('image/png', Uint8Array.of(137, 80, 78, 71));
img.assetId = image.assetId;
const font = createDesignPackageAssetV1('font/woff2', Uint8Array.of(119, 79, 70, 50, 1));
const work = DesignWorkV1Schema.parse({
    v: 1, kind: 'design_work.v1', roots: ['frame', 'icon'],
    nodes: {
        frame: { kind: 'frame', title: 'Preview', children: [] },
        icon: { kind: 'frame', title: 'Icon', children: [] },
    },
    frames: {
        frame: { frameId: 'frame', frameRevision: 2, viewportId: 'phone', modeId: 'sunrise',
            layerTree: tree, styles: { height: '200px' },
            stylesheet: '.card { display: flex; padding: var(--sc-space); color: var(--sc-ink) } @media (width < 400px) { .card { display: grid } }',
        },
        icon: { frameId: 'icon', frameRevision: 2, styles: {}, stylesheet: '.glyph { display: block }',
            layerTree: importDesignHtml('<svg class="glyph" viewBox="0 0 16 16"><path d="M 0 0 L 16 16"></path></svg>'),
        },
    },
    viewports: [{ id: 'phone', name: 'Phone', width: 390, height: 240 }, { id: 'screen', name: 'Screen', width: 800, height: 700 }],
    themeModes: tokenModes, assets: [image.assetId],
});
const system = { v: 1, kind: 'design_system.v1', designMarkdown: '# The system\n\nUse the palette.\n',
    tokenModes, provenance: [], specimens: [], assets: [] };
async function startFixture(input: {
    snapshot?: typeof work;
    projectFailure?: 'source_unavailable' | 'source_invalid' | PluginError;
    retainedSnapshot?: typeof work;
    projectBreakpoints?: number[];
    preferences?: { breakpoints?: number[]; alwaysIncludePersonalBreakpoints?: boolean };
    packagedSystem?: boolean;
    retainedSystem?: typeof system;
    fixedTemplate?: boolean;
} = {}) {
    let snapshot = input.snapshot ?? work;
    let currentRevision = revision;
    const bytes = () => encodeDesignPackageV1({ snapshot: JSON.stringify(snapshot), assets: [image, font],
        fontFaces: [{ assetId: font.assetId, family: 'Sample Serif' }] });
    const reads: string[] = [];
    const projectReads: string[] = [];
    const retainedReads: number[] = [];
    // The testkit runs the Action handlers over requester-scoped Artifact, Project Source, and storage fixtures.
    const actions = {
        async execute(id: string, value: unknown, options?: { artifactBinaryTransfer?: NonNullable<
            import('@happier-dev/plugin-sdk/actions').ActionExecutionOptions['artifactBinaryTransfer']> }) {
            if (id === 'projects.sources.read') {
                expect(value).toEqual({ serverId: accountScope.serverId, sourceId: 'design-source' });
                if (input.projectFailure instanceof PluginError) throw input.projectFailure;
                if (input.projectFailure) return { ok: false, error: input.projectFailure };
                projectReads.push('design-source');
                return { ok: true, source: { id: 'design-source', designBreakpoints: input.projectBreakpoints } };
            }
            if (id === 'artifact.update' && input.fixedTemplate) {
                const update = ArtifactActionInputSchemasV1[id].parse(value);
                if (typeof update.body !== 'string') throw new Error('Expected an inline Design');
                snapshot = DesignWorkV1Schema.parse(JSON.parse(update.body));
                currentRevision = { ...currentRevision, bodyVersion: currentRevision.bodyVersion + 1 };
                return { artifactId: update.artifactId, revision: currentRevision };
            }
            if (id !== 'artifact.get') throw new Error(`Unexpected native Action ${id}`);
            const { artifactId, revision: requested } = ArtifactActionInputSchemasV1[id].parse(value);
            reads.push(artifactId);
            if (artifactId === workRef.artifactId) {
                if (requested?.bodyVersion === 1 && input.retainedSnapshot) {
                    retainedReads.push(requested.bodyVersion);
                    options?.artifactBinaryTransfer?.opened?.(artifactId,
                        encodeDesignPackageV1({ snapshot: JSON.stringify(input.retainedSnapshot), assets: [image, font],
                            fontFaces: [{ assetId: font.assetId, family: 'Sample Serif' }] }));
                    return { artifact: { artifactId, header: { kind: work.kind }, revision: requested,
                        body: { mime: DESIGN_PACKAGE_MIME_V1 } } };
                }
                if (!input.fixedTemplate) options?.artifactBinaryTransfer?.opened?.(artifactId, bytes());
                return { artifact: { artifactId, header: { kind: work.kind },
                    ...(input.projectBreakpoints ? { provenance: { projectSourceId: 'design-source' } } : {}), revision: currentRevision,
                    body: input.fixedTemplate ? JSON.stringify(snapshot) : { mime: DESIGN_PACKAGE_MIME_V1 } } };
            }
            if (artifactId === systemRef.artifactId) {
                if (input.fixedTemplate) {
                    const template = { ...snapshot, assets: [], roots: ['icon'], nodes: { icon: work.nodes.icon! },
                        frames: { icon: { ...work.frames.icon!, viewportId: 'square' } },
                        viewports: [{ id: 'square', name: 'Square', width: 1080, height: 1080 }] };
                    return { artifact: { artifactId, header: { kind: work.kind }, revision, body: JSON.stringify(template) } };
                }
                if (requested?.bodyVersion === 1 && input.retainedSystem) {
                    retainedReads.push(requested.bodyVersion);
                    return { artifact: { artifactId, header: { kind: system.kind }, revision: requested, body: JSON.stringify(input.retainedSystem) } };
                }
                if (input.packagedSystem) {
                    const bytes = encodeDesignPackageV1({ snapshot: JSON.stringify(system), assets: [], fontFaces: [] });
                    options?.artifactBinaryTransfer?.opened?.(artifactId, bytes);
                    return { artifact: { artifactId, header: { kind: system.kind }, revision, body: {
                        mime: DESIGN_PACKAGE_MIME_V1, blobId: 'f99bbb17-f144-49b6-9aa3-f7d8f490a0cf',
                        sizeBytes: bytes.length, sha256: computeSha256HexDigest(bytes),
                    } } };
                }
                return { artifact: { artifactId, header: { kind: system.kind }, revision, body: JSON.stringify(system) } };
            }
            throw new PluginError({ code: 'artifact_forbidden', message: 'Artifact unavailable to this requester.' });
        },
    } as ActionsService;
    const storage = { account: {
        kv: { async get(key: string) {
            expect(key).toBe('design-preferences');
            return { key, version: 1, value: input.preferences ?? {} };
        } },
    } } as import('@happier-dev/plugin-sdk/storage').StorageService;
    const kit = await createPluginTestkit({ manifest: exportManifest, module: exportRuntime, services: { actions, storage } });
    return { kit, reads, projectReads, retainedReads };
}

describe('Design export through the registered Actions', () => {
    it.each(['html-css', 'react-inline', 'svg'] as const)('resolves reused media once in %s export', format => {
        const layerTree = importDesignHtml('<div><img><img><img></div>');
        for (const layer of Object.values(layerTree.nodes)) {
            if (layer.kind === 'element' && layer.tag === 'img') layer.assetId = image.assetId;
        }
        const resolutions: string[] = [];
        class ObservedAssets extends Map<string, typeof image> {
            override get(id: string) {
                resolutions.push(id);
                return super.get(id);
            }
        }
        const result = exportDesignCode(format, {
            frame: { ...work.frames.frame!, layerTree, stylesheet: '' },
            viewport: { width: 390, height: 240 }, tokens: {},
            assets: new ObservedAssets([[image.assetId, image]]),
        });
        expect(result.code.match(/data:image\/png;base64,/gu)).toHaveLength(3);
        expect(resolutions).toEqual([image.assetId]);
    });

    it.each(['react-inline', 'react-tailwind'] as const)('anchors absolute layers to the exported %s frame', format => {
        const scene = { ...work.frames.icon!, layerTree: importDesignHtml('<div style="position:absolute;left:12px;top:8px"></div>'), stylesheet: '' };
        const position = (styles: typeof scene.styles) => {
            const { code } = exportDesignCode(format, { frame: { ...scene, styles }, viewport: { width: 390, height: 240 }, tokens: {} });
            const wrapper = /<div\b[^>]*>/u.exec(code)?.[0];
            expect(code).toContain('"left":"12px"');
            expect(code).toContain('"top":"8px"');
            return wrapper;
        };
        expect(position({})).toMatch(/"position":"relative"|className=\{"relative"\}/u);
        expect(position({ position: 'fixed' })).toMatch(/"position":"fixed"|className=\{"fixed"\}/u);
    });

    it('reads and exports a packaged Design System with one Artifact open per Action', async () => {
        const { kit, reads } = await startFixture({ packagedSystem: true });
        const context = { accountScope, surface: 'cli' } as const;
        try {
            await expect(kit.invokeAction(DESIGN_ACTION_IDS.tokens, { ref: systemRef }, context))
                .resolves.toMatchObject({ modes: tokenModes });
            await expect(kit.invokeAction(DESIGN_ACTION_IDS.code, { ref: systemRef, format: 'design-md' }, context))
                .resolves.toMatchObject({ code: system.designMarkdown });
            await expect(kit.invokeAction(DESIGN_ACTION_IDS.exportTokens, { ref: systemRef, format: 'design-md' }, context))
                .resolves.toMatchObject({ code: system.designMarkdown });
            expect(reads).toEqual(['system', 'system', 'system']);
        } finally { await kit.dispose(); }
    });

    it('exports only the selected subtree at the addressed viewport', async () => {
        const { kit } = await startFixture();
        try {
            const nodeId = Object.entries(tree.nodes).find(([, node]) => node.kind === 'element' && node.tag === 'span')![0];
            const result = await kit.invokeAction(DESIGN_ACTION_IDS.exportCode, {
                ref: workRef, frameId: 'frame', modeId: 'midnight', viewportId: 'phone', nodeId, format: 'html-css',
            }, { accountScope, surface: 'cli' });
            expect(result).toMatchObject({ code: expect.stringContaining('<span>') });
            expect((result as { code: string }).code).not.toContain('alt="preview"');
        } finally { await kit.dispose(); }
    });

    it('validates a packaged Work for text-only consumers without materializing its media members', () => {
        const artifact = { header: { kind: work.kind }, body: { mime: DESIGN_PACKAGE_MIME_V1 } };
        const store = (snapshot: typeof work, assets = [image, font]) => encodeDesignPackageV1({ snapshot: JSON.stringify(snapshot),
            assets, fontFaces: [{ assetId: font.assetId, family: 'Sample Serif' }] });
        const options = { includeAssets: false } as const;
        const stored = store(work);
        const opened = decodeDesignWorkContent(artifact, stored, options);
        expect(opened.work.themeModes).toEqual(tokenModes);
        expect(opened.media).toBeUndefined();
        expect(() => decodeDesignWorkContent(artifact, store(work, [font]), options))
            .toThrow(expect.objectContaining({ code: 'design_invalid_snapshot' }));
        const damaged = stored.slice();
        damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1;
        expect(() => decodeDesignWorkContent(artifact, damaged, options))
            .toThrow(expect.objectContaining({ code: 'design_package_invalid' }));
    });

    it('reads and exports the token modes from a packaged Work with one Artifact open each', async () => {
        const { kit, reads } = await startFixture();
        try {
            const read = await kit.invokeAction(DESIGN_ACTION_IDS.tokens, { ref: workRef }, { accountScope, surface: 'cli' });
            const exported = await kit.invokeAction(DESIGN_ACTION_IDS.exportTokens, { ref: workRef, format: 'css-tokens' }, { accountScope, surface: 'cli' });
            expect(read).toMatchObject({ modes: tokenModes, css: expect.stringContaining('--sc-ink: #1234') });
            expect(exported).toMatchObject({ code: (read as { css: string }).css });
            expect(reads).toEqual(['work', 'work']);
        } finally { await kit.dispose(); }
    });

    it('exports tokens from a retained Design System revision', async () => {
        const { kit, retainedReads } = await startFixture({ retainedSystem: {
            ...system, tokenModes: [{ ...tokenModes[0]!, tokens: { '--sc-ink': '#abcdef' } }],
        } });
        try {
            await expect(kit.invokeAction(DESIGN_ACTION_IDS.exportTokens, {
                ref: systemRef, revision: { headerVersion: 1, bodyVersion: 1 }, format: 'css-tokens',
            }, { accountScope, surface: 'ui' })).resolves.toMatchObject({ code: expect.stringContaining('--sc-ink: #abcdef') });
            expect(retainedReads).toEqual([1]);
        } finally { await kit.dispose(); }
    });

    it('exports tokens from the retained Work revision shown in Studio', async () => {
        const { kit, retainedReads } = await startFixture({ retainedSnapshot: {
            ...work, themeModes: [{ ...work.themeModes[0]!, tokens: { '--sc-ink': '#abcdef' } }],
        } });
        try {
            await expect(kit.invokeAction(DESIGN_ACTION_IDS.exportTokens, {
                ref: workRef, revision: { headerVersion: 1, bodyVersion: 1 }, format: 'css-tokens',
            }, { accountScope, surface: 'cli' })).resolves.toMatchObject({ code: expect.stringContaining('--sc-ink: #abcdef') });
            expect(retainedReads).toEqual([1]);
        } finally { await kit.dispose(); }
    });

    it('reads the same React scene as export, with its viewport, conditional CSS and packaged media', async () => {
        const { kit, reads } = await startFixture();
        try {
            const input = { ref: workRef, frameId: 'frame', modeId: 'midnight', format: 'react-inline' };
            const invoke = (action: string, value: typeof input) => kit.invokeAction(action, value, { accountScope, surface: 'cli' });
            const exported = await invoke(DESIGN_ACTION_IDS.exportCode, input) as { code: string };
            expect(exported.code).toContain('"width":"390px"');
            expect(exported.code).toContain('data:image/png;base64,iVBORw==');
            expect(exported.code).toContain('data:font/woff2;base64,d09GMgE=');
            expect(exported.code).toContain('@media (width');
            expect(exported.code).toContain('"--sc-ink":"#fed"');
            await expect(invoke(DESIGN_ACTION_IDS.code, input)).resolves.toEqual({ format: input.format, code: exported.code });
            expect(reads).toEqual(['work', 'work']);
        } finally { await kit.dispose(); }
    });

    it.each(['source_unavailable', 'source_invalid', new PluginError({ code: 'offline' })] as const)(
        'uses the requester widths only when the optional Project Source is unavailable (%s)', async projectFailure => {
            const { kit } = await startFixture({ snapshot: { ...work, viewports: [], frames: { icon: work.frames.icon! },
                nodes: { icon: work.nodes.icon! }, roots: ['icon'] }, projectBreakpoints: [1200, 390], projectFailure,
                preferences: { breakpoints: [997, 412] } });
            try {
                const invoke = (action: string, value: Record<string, JsonValue>) =>
                    kit.invokeAction(action, { ref: workRef, ...value }, { accountScope, surface: 'cli' });
                const exportIcon = { frameId: 'icon', format: 'svg' };
                if (projectFailure === 'source_unavailable') {
                    await expect.soft(invoke(DESIGN_ACTION_IDS.read, {})).resolves.toMatchObject({ breakpoints: [997, 412] });
                    await expect(invoke(DESIGN_ACTION_IDS.exportCode, exportIcon))
                        .resolves.toMatchObject({ code: expect.stringContaining('viewBox="0 0 997 1024"') });
                } else {
                    const code = typeof projectFailure === 'string' ? projectFailure : projectFailure.code;
                    await expect(invoke(DESIGN_ACTION_IDS.read, {})).rejects.toMatchObject({ code });
                    await expect(invoke(DESIGN_ACTION_IDS.exportCode, exportIcon)).rejects.toMatchObject({ code });
                }
            } finally { await kit.dispose(); }
        },
    );

    it('exports inherited and personal viewports from the opened Work without persisting them', async () => {
        const { kit, reads, projectReads } = await startFixture({ snapshot: { ...work, viewports: [], frames: { icon: work.frames.icon! },
            nodes: { icon: work.nodes.icon! }, roots: ['icon'] }, projectBreakpoints: [1200, 390],
            preferences: { breakpoints: [390, 720], alwaysIncludePersonalBreakpoints: true } });
        try {
            const invoke = (action: string, value: Record<string, JsonValue>) =>
                kit.invokeAction(action, { ref: workRef, ...value }, { accountScope, surface: 'cli' });
            await expect(invoke(DESIGN_ACTION_IDS.exportCode, { frameId: 'icon', format: 'svg' }))
                .resolves.toMatchObject({ code: expect.stringContaining('viewBox="0 0 1200 900"') });
            await expect(invoke(DESIGN_ACTION_IDS.code, { frameId: 'icon', viewportId: 'bp-720', format: 'react-inline' }))
                .resolves.toMatchObject({ code: expect.stringContaining('"width":"720px"') });
            const result = await invoke(DESIGN_ACTION_IDS.read, {}) as { work: typeof work; breakpoints: number[] };
            expect(result.breakpoints).toEqual([1200, 390, 720]);
            expect(result).toMatchObject({ breakpointProjection: { breakpoints: [1200, 390], personalBreakpoints: [390, 720] } });
            expect(result.work.viewports).toEqual([]);
            expect(result.work.breakpoints).toBeUndefined();
            expect(reads).toEqual(['work', 'work', 'work']);
            expect(projectReads).toEqual(['design-source', 'design-source', 'design-source']);
        } finally { await kit.dispose(); }
    });

    it('inserts a fixed template without changing inherited Project widths on reopen', async () => {
        const { kit } = await startFixture({ snapshot: { ...work, viewports: [], frames: { icon: work.frames.icon! },
            nodes: { icon: work.nodes.icon! }, roots: ['icon'] }, projectBreakpoints: [1200, 390],
            preferences: { breakpoints: [720], alwaysIncludePersonalBreakpoints: true }, fixedTemplate: true });
        try {
            const invoke = (action: string, value: Record<string, JsonValue>) =>
                kit.invokeAction(action, { ref: workRef, ...value }, { accountScope, surface: 'cli' });
            await expect(invoke(DESIGN_ACTION_IDS.exportCode, { frameId: 'icon', format: 'svg' }))
                .resolves.toMatchObject({ code: expect.stringContaining('viewBox="0 0 1200 900"') });
            const inserted = await invoke(DESIGN_ACTION_IDS.frame, { expectedRevision: revision, fromWork: { ref: systemRef } }) as { frameIds: string[] };
            const reopened = await invoke(DESIGN_ACTION_IDS.read, {}) as { work: typeof work };
            expect(reopened.work.viewports.map(({ width, height, frameOnly }) => [width, height, frameOnly])).toEqual([
                [1200, 900, undefined], [390, 844, undefined], [1080, 1080, true],
            ]);
            for (const [frameId, width, height, viewportId] of [
                ['icon', 1200, 900, 'bp-1200'], ['icon', 390, 844, 'bp-390'], [inserted.frameIds[0]!, 1080, 1080, 'square'],
            ] as const) {
                await expect(invoke(DESIGN_ACTION_IDS.exportCode, { frameId, viewportId, format: 'svg' }))
                    .resolves.toMatchObject({ code: expect.stringContaining(`viewBox="0 0 ${width} ${height}"`) });
            }
        } finally { await kit.dispose(); }
    });

    it('uses the requested retained body for both frame code Actions after the head advances', async () => {
        const { kit, reads, retainedReads } = await startFixture({ retainedSnapshot: {
            ...work, frames: { ...work.frames, frame: { ...work.frames.frame!, frameRevision: 1,
                layerTree: { ...tree, nodes: { ...tree.nodes, label: { kind: 'text', text: 'Retained label' } } } } },
        } });
        try {
            const input = { ref: workRef, frameId: 'frame', format: 'react-inline' };
            const invoke = (action: string, value: typeof input & { revision?: typeof revision }) =>
                kit.invokeAction(action, value, { accountScope, surface: 'cli' });
            const head = await invoke(DESIGN_ACTION_IDS.exportCode, input) as { code: string };
            const selected = { ...input, revision: { headerVersion: 1, bodyVersion: 1 } };
            const retained = await invoke(DESIGN_ACTION_IDS.exportCode, selected) as { code: string };
            expect(head.code).not.toContain('Retained label');
            expect(retained.code).toContain('Retained label');
            expect(retained.code).toContain('data:image/png;base64,iVBORw==');
            await expect(invoke(DESIGN_ACTION_IDS.code, selected)).resolves.toEqual({ format: input.format, code: retained.code });
            expect(retainedReads).toEqual([1, 1]);
            expect(reads).toEqual(['work', 'work', 'work']);
        } finally { await kit.dispose(); }
    });

    it.each([
        ['ui', 'react-tailwind', 'DesignFrame.tsx'],
        ['mcp', 'react-inline', 'DesignFrame.tsx'],
        ['cli', 'html-css', 'design.html'],
        ['ui', 'vue', 'DesignFrame.vue'],
        ['cli', 'svelte', 'DesignFrame.svelte'],
        ['mcp', 'svg', 'design.svg'],
    ] as const)('exports the styled scene through %s as %s', async (surface, format, filename) => {
        const { kit, reads } = await startFixture();
        try {
            const result = await kit.invokeAction(DESIGN_ACTION_IDS.exportCode, { ref: workRef, frameId: 'frame', format }, { accountScope, surface });
            expect(result).toMatchObject({ format, filename, mimeType: expect.any(String), code: expect.any(String) });
            const { code } = result as { code: string };
            expect(code).toContain('--sc-ink');
            expect(code).toContain('var(--sc-space)');
            expect(code).toContain('data:image/png;base64,iVBORw==');
            expect(code).toContain('data:font/woff2;base64,d09GMgE=');
            expect(code).not.toContain('<script>oops</script>');
            if (format === 'vue' || format === 'svelte') expect(code).not.toContain('{globalThis.executed = true}');
            if (format === 'svg') {
                expect(code).toContain('<foreignObject');
                expect(code).toContain('xmlns="http://www.w3.org/1999/xhtml"');
                expect(code).toContain('viewBox="0 0 390 240"');
            }
            const css = format.startsWith('react') ? code.replaceAll('\\u003c', '<') : code.replaceAll('&lt;', '<');
            expect(css).toContain('@media (width < 400px)');
            expect(reads).toEqual(['work']);
        } finally { await kit.dispose(); }
    });

    it('exports selected layers with their local effect definitions and excludes unrelated artwork', async () => {
        const snapshot = structuredClone(work);
        const layerTree = importDesignHtml(
            '<div style="filter:url(#grade)">Selected</div><div>Unrelated</div>'
            + '<svg width="0" height="0"><defs><filter id="grade"><feColorMatrix type="saturate" values="0"></feColorMatrix></filter></defs></svg>',
        );
        snapshot.frames.frame!.layerTree = layerTree;
        const { kit } = await startFixture({ snapshot });
        try {
            const definitions = new Set<string>();
            for (const format of ['html-css', 'react-inline', 'react-tailwind', 'vue', 'svelte', 'svg', 'html-css']) {
                const { code } = await kit.invokeAction(DESIGN_ACTION_IDS.exportCode, {
                    ref: workRef, frameId: 'frame', nodeId: layerTree.roots[0], format,
                }, { accountScope, surface: 'ui' }) as { code: string };
                const reference = /url\(#([\w-]+)\)/u.exec(code)?.[1];
                if (!reference) throw new Error(`The ${format} export lost the local reference.`);
                expect(code, format).toMatch(new RegExp(`id=(?:\\{)?"${reference}"`, 'u'));
                expect(code, format).toContain('feColorMatrix');
                expect(code, format).not.toContain('Unrelated');
                expect(definitions.has(reference), format).toBe(false);
                definitions.add(reference);
            }
        } finally { await kit.dispose(); }
    });

    it('keeps a gradient nested in a selected layer’s mask as one definition', async () => {
        const snapshot = structuredClone(work);
        const layerTree = importDesignHtml(
            '<div style="mask-image:url(#fade)">Selected</div>'
            + '<svg width="0" height="0"><defs><mask id="fade">'
            + '<defs><linearGradient id="opacity"><stop offset="0" stop-color="white"></stop></linearGradient></defs>'
            + '<rect width="100" height="100" fill="url(#opacity)"></rect></mask></defs></svg>',
        );
        snapshot.frames.frame!.layerTree = layerTree;
        const { kit } = await startFixture({ snapshot });
        try {
            const { code } = await kit.invokeAction(DESIGN_ACTION_IDS.exportCode, {
                ref: workRef, frameId: 'frame', nodeId: layerTree.roots[0], format: 'html-css',
            }, { accountScope, surface: 'ui' }) as { code: string };
            const gradientIds = [...code.matchAll(/<linearGradient id="([^"]+)"/gu)].map(match => match[1]);
            expect(gradientIds).toHaveLength(1);
            expect(code).toContain(`fill="url(#${gradientIds[0]})"`);
        } finally { await kit.dispose(); }
    });

    it('uses the selected placement and mode and preserves vector layers as native SVG', async () => {
        const { kit, reads } = await startFixture();
        try {
            const invoke = async (format: string) => await kit.invokeAction(DESIGN_ACTION_IDS.exportCode, {
                ref: workRef, frameId: 'icon', viewportId: 'screen', modeId: 'midnight', format,
            }, { accountScope, surface: 'ui' }) as { code: string };
            const svg = (await invoke('svg')).code;
            expect(svg).toContain('viewBox="0 0 800 700"');
            expect(svg).toContain('--sc-ink:#fed');
            expect(svg).toContain('<path d="M 0 0 L 16 16"');
            expect(svg).not.toContain('foreignObject');
            expect((await invoke('react-tailwind')).code).toContain('className={"glyph block"}');
            expect((await invoke('react-inline')).code).toContain('"display":"block"');
            expect(reads).toEqual(['work', 'work', 'work']);
        } finally { await kit.dispose(); }
    });

    it('exports a declarative target from a multi-frame Work and drops URL-valued targets', async () => {
        const snapshot = structuredClone(work);
        snapshot.frames.frame!.layerTree = importDesignHtml(
            '<button data-design-target="icon">Details</button><button data-design-target="javascript:alert(1)">Unsafe</button>'
            + '<button class="legacy">Legacy</button>',
        );
        const legacy = Object.values(snapshot.frames.frame!.layerTree.nodes)
            .find(node => node.kind === 'element' && node.attributes.class === 'legacy');
        if (legacy?.kind !== 'element') throw new Error('Missing legacy fixture layer');
        legacy.attributes['data-design-target'] = 'javascript:alert(1)';
        const { kit, reads } = await startFixture({ snapshot });
        try {
            const result = await kit.invokeAction(DESIGN_ACTION_IDS.exportCode, {
                ref: workRef, frameId: 'frame', format: 'html-css',
            }, { accountScope, surface: 'cli' });
            expect(result).toMatchObject({ code: expect.stringContaining('<button data-design-target="icon">Details</button>') });
            expect(result).toMatchObject({ code: expect.stringContaining('<button>Unsafe</button>') });
            expect(result).toMatchObject({ code: expect.stringContaining('<button class="legacy">Legacy</button>') });
            expect(reads).toEqual(['work']);
        } finally { await kit.dispose(); }
    });

    it('exports modes as CSS, Tailwind configuration and interoperable token JSON from the same System', async () => {
        const { kit, reads } = await startFixture();
        try {
            const exportTokens = async (format: string) => await kit.invokeAction(DESIGN_ACTION_IDS.exportTokens, { ref: systemRef, format },
                { accountScope, surface: 'cli' }) as { code: string };
            expect(await exportTokens('design-md')).toMatchObject({ filename: 'DESIGN.md', code: system.designMarkdown });
            expect((await exportTokens('css-tokens')).code).toContain('[data-design-mode="midnight"]');
            const tailwind = (await exportTokens('tailwind-config')).code;
            expect(tailwind).toContain('var(--sc-ink)');
            expect(tailwind).toContain('var(--sc-space)');
            const tokens = JSON.parse((await exportTokens('tokens-json')).code);
            expect(tokens).toMatchObject({
                $schema: 'https://www.designtokens.org/schemas/2025.10/format.json',
                sunrise: {
                    'sc-ink': { $type: 'color', $value: { colorSpace: 'srgb', components: [17 / 255, 34 / 255, 51 / 255], alpha: 68 / 255 } },
                    'sc-space': { $type: 'dimension', $value: { value: 1.25, unit: 'rem' } },
                    'sc-alpha': { $type: 'number', $value: 0.5 },
                    'sc-surface': { $type: 'color', $value: { colorSpace: 'oklch', components: [0.65, 0.21, 30] } },
                    $extensions: { 'dev.happier.design': { css: { '--sc-composite': 'linear-gradient(#123, #456)' } } },
                },
                midnight: { 'sc-space': { $type: 'dimension', $value: { value: 16, unit: 'px' } } },
            });
            expect(reads).toEqual(['system', 'system', 'system', 'system']);
        } finally { await kit.dispose(); }
    });

    it('rejects unknown formats, a wrong Home, a missing frame and an unavailable Artifact with typed causes', async () => {
        const { kit, reads } = await startFixture();
        try {
            const input = { ref: workRef, frameId: 'frame', format: 'html-css' };
            const invoke = (value: typeof input) => kit.invokeAction(DESIGN_ACTION_IDS.exportCode, value, { accountScope, surface: 'mcp' });
            await expect(invoke({ ...input, format: 'unknown' })).rejects.toMatchObject({ code: 'plugin_action_input_schema_invalid' });
            await expect(invoke({ ...input, ref: { ...workRef, serverId: 'other-home' } }))
                .rejects.toMatchObject({ code: 'design_content_unavailable' });
            expect(reads).toEqual([]);
            await expect(invoke({ ...input, frameId: 'missing' })).rejects.toMatchObject({ code: 'design_invalid_edit' });
            await expect(invoke({ ...input, ref: { ...workRef, artifactId: 'inaccessible' } }))
                .rejects.toMatchObject({ code: 'artifact_forbidden' });
            expect(reads).toEqual(['work', 'inaccessible']);
        } finally { await kit.dispose(); }
    });
});
