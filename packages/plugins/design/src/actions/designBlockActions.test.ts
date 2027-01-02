import { designFrameRootStyles } from '../render/renderDesignFrame.js';
import { expect, it, vi } from 'vitest';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/plugin-sdk/resources';
import { designBlockActions, DESIGN_BLOCK_ACTION_IDS as ids } from './designBlockActions.js';
import { runDesignRenderAction, type DesignRenderEffects } from './designRenderActions.js';
import { designActions } from './designActions.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { projectDesignFrameReferences, serializeDesignMarkup } from '../artifacts/designCode.js';
import { exportDesignCode } from '../artifacts/designExport.js';
import { createDesignPackageAssetV1, decodeDesignPackageV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { importDesignHtml } from '../artifacts/designMarkup.js';
import { designFillParameters } from '../artifacts/designParameters.js';
import { designLayerLocks, editDesignWorkLayers, isDesignLayerEditLocked, DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { projectDesignLibraryPlacements, type DesignLibrarySnapshot } from '../ui/editor/designLibraryPlacements.js';
import { designLockEdits } from '../ui/editor/designLayerCommands.js';
import { decodeDesignSystemContent } from '../artifacts/projectDesignPrompt.js';
import { addDesignGrading, designGradingOf, DESIGN_NEUTRAL_LEVELS, removeDesignGrading, setDesignGrading } from '../ui/editor/designGrading.js';

const ref = (artifactId: string) => ({ artifactId, serverId: 'home' });
const revision = { headerVersion: 1, bodyVersion: 1 };
const system = { v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '', tokenModes: [],
    provenance: [], specimens: [], assets: [] };
const image = createDesignPackageAssetV1('image/png', Uint8Array.of(137, 80, 78, 71));
const blob = (bytes: Uint8Array) => ({ mime: DESIGN_PACKAGE_MIME_V1, blobId: '4bf041e4-0b2f-4c8f-a821-869172e606fd',
    sha256: computeSha256HexDigest(bytes), sizeBytes: bytes.length });
const makeWork = (html: string, assetId?: string) => {
    const layerTree = importDesignHtml(html);
    for (const layer of Object.values(layerTree.nodes)) {
        if (layer.kind === 'element' && layer.tag === 'img' && assetId) layer.assetId = assetId;
    }
    return DesignWorkV1Schema.parse({
        v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['frame'], nodes: { frame: { kind: 'frame', title: 'Frame', children: [] } },
        frames: { frame: { frameId: 'frame', frameRevision: 1, layerTree, stylesheet: '', styles: {} } },
        themeModes: [], assets: assetId ? [assetId] : [], viewports: [],
    });
};

function setup(beforeRead?: (id: string) => void | Promise<void>) {
    type Row = { header: { kind: string }; revision: typeof revision; body: string | { mime: string }; bytes?: Uint8Array };
    const rows = new Map<string, Row>();
    function seed<Snapshot extends { kind: string }>(id: string, snapshot: Snapshot, bytes?: Uint8Array) {
        rows.set(id, { header: { kind: snapshot.kind }, revision, body: bytes ? blob(bytes) : JSON.stringify(snapshot), bytes });
    }
    seed('system', system);
    seed('target', makeWork('<p>Before</p>'));
    const context = {
        signal: new AbortController().signal, accountScope: { serverId: 'home', accountId: 'requester' },
        services: { storage: { account: { kv: { async get() { return null; } } } }, actions: { async execute(id: string, value: unknown, options?: {
            artifactBinaryTransfer?: NonNullable<import('@happier-dev/plugin-sdk/actions').ActionExecutionOptions['artifactBinaryTransfer']>;
        }) {
            if (id === 'artifact.get') {
                const { artifactId } = ArtifactActionInputSchemasV1['artifact.get'].parse(value);
                if (beforeRead) await beforeRead(artifactId);
                const row = rows.get(artifactId);
                if (row?.bytes) options?.artifactBinaryTransfer?.opened?.(artifactId, row.bytes);
                return { artifact: row ? { artifactId, ...row } : null };
            }
            if (id === 'artifact.create') {
                const create = ArtifactActionInputSchemasV1['artifact.create'].parse(value);
                const artifactId = create.artifactId ?? 'created-system';
                const bytes = 'uploadHandle' in create
                    ? options?.artifactBinaryTransfer?.consume?.(create)?.bytes
                    : undefined;
                const body = bytes ? blob(bytes) : 'body' in create ? create.body : undefined;
                if (body === undefined) throw new Error('Artifact create lost its content');
                rows.set(artifactId, { header: { kind: String(create.header.kind) }, revision, body, ...(bytes ? { bytes } : {}) });
                return { artifactId, revision };
            }
            if (id !== 'artifact.update') throw new Error(`Unexpected Artifact Action ${id}`);
            const update = ArtifactActionInputSchemasV1['artifact.update'].parse(value);
            const row = rows.get(update.artifactId)!;
            expect(update.expectedRevision).toEqual(row.revision);
            if ('uploadHandle' in update) {
                row.bytes = options?.artifactBinaryTransfer?.consume?.(update)?.bytes;
                if (!row.bytes) throw new Error('Artifact update lost its binary bytes');
                row.body = blob(row.bytes);
            } else {
                if (!('body' in update)) throw new Error('Expected inline body');
                row.body = update.body;
            }
            row.revision = { ...row.revision, bodyVersion: row.revision.bodyVersion + 1 };
            return { artifactId: update.artifactId, revision: row.revision };
        } } },
    } as unknown as PluginAccountActionContext;
    const invoke = (id: keyof typeof designBlockActions, input: Parameters<typeof designBlockActions[typeof ids.list]['run']>[0]) =>
        designBlockActions[id].run(input, context);
    function readWork(id: string) {
        const row = rows.get(id)!;
        return DesignWorkV1Schema.parse(JSON.parse(row.bytes ? decodeDesignPackageV1(row.bytes).snapshot : row.body as string));
    }
    return { rows, seed, invoke, readWork, context };
}

it('writes the verified media as one payload when renaming a packaged Work', async () => {
    const { rows, seed, context } = setup();
    const secondImage = createDesignPackageAssetV1('image/png', Uint8Array.of(137, 80, 78, 71, 2));
    const work = makeWork('<img alt="Logo">', image.assetId);
    const snapshot = { ...work, assets: [...work.assets, secondImage.assetId] };
    seed('target', snapshot, encodeDesignPackageV1({ snapshot: JSON.stringify(snapshot), assets: [image, secondImage] }));

    const writes: { target: Uint8Array; offset: number; length: number }[] = [];
    const set = Uint8Array.prototype.set;
    // Observe writes to the returned package while keeping the platform operation and binary path real.
    const written = vi.spyOn(Uint8Array.prototype, 'set').mockImplementation(function (this: Uint8Array, value, offset = 0) {
        writes.push({ target: this, offset, length: value.length });
        set.call(this, value, offset);
    });
    try {
        await designActions[DESIGN_ACTION_IDS.update].run({ ref: ref('target'), expectedRevision: revision, title: 'Renamed' }, context);
    } finally {
        written.mockRestore();
    }

    const bytes = rows.get('target')!.bytes!;
    expect(writes.filter(write => write.target === bytes && write.offset > 0).map(write => write.length))
        .toEqual([image.bytes.length + secondImage.bytes.length]);
    const saved = decodeDesignPackageV1(bytes);
    expect(saved.assets.get(image.assetId)?.bytes).toEqual(image.bytes);
    expect(saved.assets.get(secondImage.assetId)?.bytes).toEqual(secondImage.bytes);
    expect(JSON.parse(saved.snapshot)).toEqual(snapshot);
});

it('opens the source System for insertion while the destination Work read is held', async () => {
    let releaseWork!: () => void;
    const workPending = new Promise<void>(resolve => { releaseWork = resolve; });
    const reads: string[] = [];
    const { seed, invoke, readWork } = setup(id => {
        reads.push(id);
        if (id === 'target') return workPending;
    });
    const library = { ...system, assets: [image.assetId] };
    seed('system', library, encodeDesignPackageV1({ snapshot: JSON.stringify(library), assets: [image] }));
    const insertion = invoke(ids.insertImage, { ref: ref('target'), expectedRevision: revision, frameId: 'frame',
        systemRef: ref('system'), assetId: image.assetId, alt: 'Logo' });
    const readsBeforeWorkSettled = [...reads];
    releaseWork();
    await insertion;
    expect(readsBeforeWorkSettled).toEqual(['target', 'system']);
    expect(readWork('target').assets).toContain(image.assetId);
});

it('returns the stale destination refusal when the source System also fails while the Work read is held', async () => {
    let releaseWork!: () => void;
    const workPending = new Promise<void>(resolve => { releaseWork = resolve; });
    const { rows, invoke, readWork } = setup(id => id === 'target' ? workPending : undefined);
    rows.delete('system');
    const original = readWork('target');
    const insertion = invoke(ids.insertImage, { ref: ref('target'), expectedRevision: { ...revision, bodyVersion: 2 },
        frameId: 'frame', systemRef: ref('system'), assetId: image.assetId, alt: 'Logo' });
    const outcome = insertion.then(() => null, (error: unknown) => error);
    // Let the unavailable System settle before releasing the independently held destination read.
    await new Promise<void>(resolve => setImmediate(resolve));
    releaseWork();
    expect(await outcome).toMatchObject({ code: 'version_mismatch' });
    expect(readWork('target')).toEqual(original);
});

it('retains the packaged System images when changing tokens and inserts a library image into a Work', async () => {
    const { rows, seed, invoke, readWork, context } = setup();
    const library = { ...system, assets: [image.assetId], tokenModes: [{ id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-primary': '#f00' } }] };
    seed('system', library, encodeDesignPackageV1({ snapshot: JSON.stringify(library), assets: [image] }));
    await designActions[DESIGN_ACTION_IDS.setTokens].run({ ref: ref('system'), expectedRevision: revision,
        modeId: 'light', tokens: { '--sc-primary': '#00f' } }, context);
    const row = rows.get('system')!;
    expect(decodeDesignSystemContent(row.body, row.bytes).tokenModes[0]?.tokens).toEqual({ '--sc-primary': '#00f' });
    expect(decodeDesignPackageV1(row.bytes!).assets.get(image.assetId)?.bytes).toEqual(image.bytes);
    await invoke(ids.insertImage, { ref: ref('target'), expectedRevision: revision, frameId: 'frame',
        systemRef: ref('system'), assetId: image.assetId, alt: 'Logo' });
    const work = readWork('target');
    expect(work.frames.frame!.layerTree.nodes[work.frames.frame!.layerTree.roots[1]!]).toMatchObject({
        tag: 'img', assetId: image.assetId, attributes: { alt: 'Logo' },
    });
    expect(decodeDesignPackageV1(rows.get('target')!.bytes!).assets.get(image.assetId)?.bytes).toEqual(image.bytes);
});

it('copies a Work subtree and its media into a System, then inserts remapped layers with the bundled asset', async () => {
    const { rows, seed, invoke, readWork } = setup();
    const source = makeWork('<section><img alt="Logo"></section>', image.assetId);
    seed('source', source, encodeDesignPackageV1({ snapshot: JSON.stringify(source), assets: [image] }));
    const sourceRoot = source.frames.frame!.layerTree.roots[0]!;
    await invoke(ids.put, { ref: ref('system'), expectedRevision: revision, blockId: 'header', title: 'Header',
        fromWork: { ref: ref('source'), frameId: 'frame', nodeId: sourceRoot } });
    const row = rows.get('system')!;
    expect(decodeDesignSystemContent(row.body, row.bytes).assets).toEqual([image.assetId]);
    expect(decodeDesignPackageV1(row.bytes!).assets.get(image.assetId)?.bytes).toEqual(image.bytes);
    expect(await invoke(ids.list, { ref: ref('system') })).toMatchObject({ blocks: [{ id: 'header', revision: 2 }] });
    await invoke(ids.insert, { ref: ref('target'), expectedRevision: revision, frameId: 'frame',
        systemRef: ref('system'), blockId: 'header' });
    const inserted = readWork('target');
    const rootId = inserted.frames.frame!.layerTree.roots[1]!;
    expect(rootId).not.toBe(sourceRoot);
    expect(inserted.frames.frame!.layerTree.nodes[rootId]).toMatchObject({ attributes: {
        'data-design-block-system': 'system', 'data-design-block-id': 'header', 'data-design-block-rev': '2',
    } });
    expect(inserted.assets).toEqual([image.assetId]);
    expect(decodeDesignPackageV1(rows.get('target')!.bytes!).assets.get(image.assetId)?.bytes).toEqual(image.bytes);
    await expect(invoke(ids.insert, { ref: ref('target'), expectedRevision: revision, frameId: 'frame',
        systemRef: ref('system'), blockId: 'header' })).rejects.toMatchObject({ code: 'version_mismatch' });
    expect(readWork('target')).toEqual(inserted);
});

it('places copies beside the source and keeps their positions when resetting overrides', async () => {
    const { rows, seed, invoke, readWork, context } = setup();
    const source = makeWork('<button style="position:absolute;left:40px;top:60px">Try it</button>');
    seed('source', source);
    await invoke(ids.put, { ref: ref('system'), expectedRevision: revision, blockId: 'button', title: 'Button',
        fromWork: { ref: ref('source'), frameId: 'frame', nodeId: source.frames.frame!.layerTree.roots[0]! } });
    for (let times = 0; times < 2; times++) await invoke(ids.insert, { ref: ref('source'),
        expectedRevision: rows.get('source')!.revision, frameId: 'frame', systemRef: ref('system'), blockId: 'button' });
    const tree = () => readWork('source').frames.frame!.layerTree;
    const positions = () => {
        const { roots, nodes } = tree();
        return roots.map(id => {
            const layer = nodes[id]!;
            return layer.kind === 'element' && [layer.styles.left, layer.styles.top];
        });
    };
    const separatePositions = [['40px', '60px'], ['64px', '84px'], ['88px', '108px']];
    expect(positions()).toEqual(separatePositions);

    const rootId = tree().roots[2]!;
    const copy = tree().nodes[rootId]!;
    if (copy.kind !== 'element') throw new Error('Expected the second Button placement');
    await designActions[DESIGN_ACTION_IDS.edit].run({
        ref: ref('source'), expectedRevision: rows.get('source')!.revision, mutationId: 'edit-copy',
        edits: [{ frameId: 'frame', operations: [
            { op: 'set_text', nodeId: copy.children[0]!, text: 'Local button' },
            { op: 'set_styles', nodeId: rootId, styles: { color: 'red' } },
        ] }],
    }, context);
    expect(tree().nodes[copy.children[0]!]).toMatchObject({ text: 'Local button' });
    expect(tree().nodes[rootId]).toMatchObject({ styles: { color: 'red' } });

    await invoke(ids.refresh, { ref: ref('source'), expectedRevision: rows.get('source')!.revision,
        frameId: 'frame', systemRef: ref('system'), nodeId: rootId, mode: 'reset' });
    expect(positions()).toEqual(separatePositions);
    const reset = tree().nodes[tree().roots[2]!]!;
    if (reset.kind !== 'element') throw new Error('Expected the reset Button placement');
    expect(tree().nodes[reset.children[0]!]).toMatchObject({ text: 'Try it' });
    expect(reset.styles.color).toBeUndefined();
});

it('saves an HTML layer masked in a CSS-sized SVG, then updates and undoes its Library placement', async () => {
    const { rows, seed, invoke, readWork, context } = setup();
    async function publish(maskWidth: number) {
        const source = makeWork(
            `<svg style="position:absolute;width:0;height:0"><defs><mask id="m"><rect width="${maskWidth}" height="60" fill="white"/></mask></defs></svg>`
            + '<article style="width:160px;height:120px;mask-image:url(#m)">Target</article>',
        );
        seed('source', source);
        await invoke(ids.put, { ref: ref('system'), expectedRevision: rows.get('system')!.revision, blockId: 'masked', title: 'Masked',
            fromWork: { ref: ref('source'), frameId: 'frame', nodeId: source.frames.frame!.layerTree.roots.at(-1)! } });
    }
    function visibleMaskWidth() {
        const frame = readWork('target').frames.frame!;
        const rendered = importDesignHtml(serializeDesignMarkup(projectDesignFrameReferences(frame).layerTree));
        const values = Object.values(rendered.nodes);
        const mask = values.find(layer => layer.kind === 'element' && layer.namespace === 'svg' && layer.tag === 'mask');
        const target = values.find(layer => layer.kind === 'element' && layer.tag === 'article');
        if (mask?.kind !== 'element' || target?.kind !== 'element' || target.styles['mask-image'] !== `url(#${mask.attributes.id})`) return;
        const paint = rendered.nodes[mask.children[0]!];
        return paint?.kind === 'element' ? paint.attributes.width : undefined;
    }

    await publish(80);
    await invoke(ids.insert, { ref: ref('target'), expectedRevision: revision, frameId: 'frame', systemRef: ref('system'), blockId: 'masked' });
    const before = readWork('target').frames.frame!.layerTree;
    const nodeId = before.roots.at(-1)!;
    expect.soft(visibleMaskWidth()).toBe('80');

    await publish(25);
    const updated = await invoke(ids.refresh, { ref: ref('target'), expectedRevision: rows.get('target')!.revision,
        placements: [{ frameId: 'frame', nodeId, systemRef: ref('system') }] }) as { frames: { frameId: string; inverse: Parameters<typeof editDesignWorkLayers>[2] }[] };
    expect.soft(visibleMaskWidth()).toBe('25');

    await designActions[DESIGN_ACTION_IDS.edit].run({ ref: ref('target'), expectedRevision: rows.get('target')!.revision,
        mutationId: 'undo-masked-library-update', edits: updated.frames.map(({ frameId, inverse }) => ({ frameId, operations: inverse })) }, context);
    expect(readWork('target').frames.frame!.layerTree).toEqual(before);
    expect(visibleMaskWidth()).toBe('80');
});

it('forks a readable System and saves the selected Work layer in the private copy', async () => {
    const { rows, seed, invoke } = setup();
    const library = {
        ...system, assets: [image.assetId],
        blocks: [{ id: 'existing', title: 'Logo', revision: 3, layerTree: makeWork('<img alt="Logo">', image.assetId).frames.frame!.layerTree }],
    };
    seed('system', library, encodeDesignPackageV1({ snapshot: JSON.stringify(library), assets: [image] }));
    const work = makeWork('<p>Sales pitch</p>');
    seed('source', work);
    const original = rows.get('system')!;
    const originalBytes = original.bytes!.slice();
    const saved = await invoke(ids.put, {
        createSystem: { title: 'A new library', forkFrom: ref('system') },
        blockId: 'message', title: 'Sales pitch',
        fromWork: { ref: ref('source'), frameId: 'frame', nodeId: work.frames.frame!.layerTree.roots[0]! },
    }) as { artifactId: string };

    expect(saved.artifactId).not.toBe('system');
    const copy = rows.get(saved.artifactId)!;
    expect(decodeDesignSystemContent(copy.body, copy.bytes).blocks?.map(({ id, revision }) => [id, revision]))
        .toEqual([['existing', 1], ['message', 1]]);
    expect(decodeDesignPackageV1(copy.bytes!).assets.get(image.assetId)?.bytes).toEqual(image.bytes);
    expect(rows.get('system')!.bytes).toEqual(originalBytes);
    expect(rows.get('system')!.revision).toEqual(revision);
});

it.each(['inline', 'class'] as const)('saves and inserts the block’s used font faces with %s styling', async styling => {
    const { rows, seed, invoke, readWork } = setup();
    const font = (marker: number) => createDesignPackageAssetV1('font/woff2', Uint8Array.of(0x77, 0x4f, 0x46, 0x32, marker));
    const used = font(1);
    const unused = font(2);
    const existing = font(3);
    const usedFace = { assetId: used.assetId, family: 'Private Brand', weight: '700' };
    const unusedFace = { assetId: unused.assetId, family: 'Unrelated' };
    const existingFace = { assetId: existing.assetId, family: 'Existing' };
    const source = makeWork(styling === 'inline'
        ? '<p style="--sc-brand-family:Private Brand;font:700 16px var(--sc-brand-family)">Brand</p><p style="font-family:Unrelated">Other</p>'
        : '<p class="brand">Brand</p><p class="other">Other</p>');
    if (styling === 'class') {
        source.frames.frame!.stylesheet = '.brand { font-family: var(--sc-brand-family); color: var(--sc-brand-ink); } .other { font-family: Unrelated; }';
        source.themeModes = [{ id: 'light', name: 'Light', kind: 'light', tokens: {
            '--sc-brand-family': 'var(--sc-brand-name)', '--sc-brand-name': 'Private Brand',
            '--sc-brand-ink': '#123456', '--sc-unrelated': '#654321',
        } }];
    }
    source.assets = [used.assetId, unused.assetId];
    seed('source', source, encodeDesignPackageV1({ snapshot: JSON.stringify(source), assets: [used, unused], fontFaces: [usedFace, unusedFace] }));
    const target = makeWork('<p style="font-family:Existing">Before</p>');
    target.assets = [existing.assetId];
    seed('target', target, encodeDesignPackageV1({ snapshot: JSON.stringify(target), assets: [existing], fontFaces: [existingFace] }));

    await invoke(ids.put, { ref: ref('system'), expectedRevision: revision, blockId: 'caption', title: 'Caption',
        fromWork: { ref: ref('source'), frameId: 'frame', nodeId: source.frames.frame!.layerTree.roots[0]! } });
    await invoke(ids.insert, { ref: ref('target'), expectedRevision: revision, frameId: 'frame',
        systemRef: ref('system'), blockId: 'caption' });

    const systemRow = rows.get('system')!;
    expect(decodeDesignSystemContent(systemRow.body, systemRow.bytes).assets).toEqual([used.assetId]);
    const systemPackage = decodeDesignPackageV1(systemRow.bytes!);
    expect(systemPackage.fontFaces).toEqual([usedFace]);
    expect(systemPackage.assets.get(used.assetId)?.bytes).toEqual(used.bytes);
    const workPackage = decodeDesignPackageV1(rows.get('target')!.bytes!);
    expect(workPackage.fontFaces).toEqual([existingFace, usedFace]);
    expect(workPackage.assets.get(used.assetId)?.bytes).toEqual(used.bytes);
    expect(readWork('target').assets).toEqual([existing.assetId, used.assetId]);
    const exported = exportDesignCode('html-css', {
        frame: readWork('target').frames.frame!, viewport: { width: 1440, height: 900 }, tokens: {},
        fontFaces: workPackage.fontFaces, assets: workPackage.assets,
    }).code;
    expect(exported).toContain('@font-face{font-family:"Private Brand";src:url("data:font/woff2;base64,');
    expect(exported).not.toContain('Unrelated');
    if (styling === 'class') {
        expect(exported).toContain('font-family:var(--sc-brand-family, var(--sc-block-default-sc-brand-family))');
        expect(exported).toContain('color:var(--sc-brand-ink, var(--sc-block-default-sc-brand-ink))');
        expect(exported).toContain('#123456');
        expect(exported).not.toContain('--sc-unrelated');
        const reopened = readWork('target').frames.frame!.layerTree;
        expect(reopened.nodes[reopened.roots[1]!]).toMatchObject({ attributes: { class: 'brand' } });
        expect(reopened.nodes[reopened.roots[0]!]).toMatchObject({ styles: { 'font-family': 'Existing' } });
    }
});

it('uses the destination frame tokens in both modes and keeps the saved fallback for a missing token', async () => {
    const { rows, seed, invoke, readWork } = setup();
    const source = makeWork('<p class="brand">Brand</p>');
    source.frames.frame!.stylesheet = '.brand { color: var(--sc-ink); background: var(--sc-paper); }';
    source.themeModes = [{ id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-ink': '#111111', '--sc-paper': '#aabbcc' } }];
    seed('source', source);
    await invoke(ids.put, { ref: ref('system'), expectedRevision: revision, blockId: 'brand', title: 'Brand',
        fromWork: { ref: ref('source'), frameId: 'frame', nodeId: source.frames.frame!.layerTree.roots[0]! } });

    for (const [mode, ink] of [['light', '#222222'], ['dark', '#eeeeee']] as const) {
        const target = makeWork('<p>Before</p>');
        target.themeModes = [{ id: mode, name: mode, kind: mode, tokens: { '--sc-ink': ink } }];
        target.frames.frame!.modeId = mode;
        seed(mode, target);
        await invoke(ids.insert, { ref: ref(mode), expectedRevision: rows.get(mode)!.revision, frameId: 'frame',
            systemRef: ref('system'), blockId: 'brand' });
        const reopened = readWork(mode);
        const frame = reopened.frames.frame!;
        const tokens = reopened.themeModes.find(candidate => candidate.id === frame.modeId)!.tokens;
        const { roots, nodes } = frame.layerTree;
        const placed = nodes[roots[1]!]!;
        expect(placed.kind === 'element' && placed.styles['--sc-ink']).toBeUndefined();
        const code = exportDesignCode('html-css', { frame, tokens, viewport: { width: 1440, height: 900 } }).code;
        expect(code).toContain(`--sc-ink:${ink}`);
        expect(code).toContain('color:var(--sc-ink,');
        expect(code).toContain('background:var(--sc-paper,');
        expect(code).toContain('#aabbcc');
    }
});

const swatch = (declaration = '') => importDesignHtml(
    '<section style="' + declaration + 'width:180px;height:120px;background:var(--sc-j4e-brand)">' +
    '<h1>J4e Swatch</h1><svg viewBox="0 0 24 24" width="64" height="64">' +
    '<path d="M0 0H24V24H0Z" fill="var(--sc-j4e-brand)" stroke="var(--sc-j4e-brand, #f00)"/></svg></section>',
);
const brand = { key: 'brand', kind: 'color', label: 'Swatch', token: '--sc-j4e-brand', defaultValue: '#0e7490' } as const;

it.each(['unlinked', 'missing', 'defined'] as const)('places the Library swatch in Light and Dark when the Design is %s', async relation => {
    const { seed, invoke, readWork } = setup();
    const light = { id: 'light', name: 'Light', kind: 'light' as const, tokens: { '--sc-j4e-brand': '#0e7490' } };
    const dark = { id: 'dark', name: 'Dark', kind: 'dark' as const, tokens: { '--sc-j4e-brand': 'var(--sc-palette)', '--sc-palette': '#67e8f9', '--sc-unused': '#000' } };
    const target = makeWork('<p>Before</p>');
    if (relation !== 'unlinked') {
        target.themeModes = [light, dark].map(mode => ({ ...mode, id: 'work-' + mode.id,
            tokens: relation === 'defined' ? { '--sc-j4e-brand': mode.kind === 'light' ? '#123456' : '#654321' } : {},
        }));
    }
    seed('target', target);
    seed('system', { ...system, tokenModes: [light, dark], blocks: [
        { id: 'swatch', title: 'Swatch', revision: 1, layerTree: swatch(), parameters: [brand] },
        { id: 'plain', title: 'Plain', revision: 1, layerTree: swatch() },
    ] });
    for (const [index, blockId] of ['swatch', 'plain'].entries()) {
        await invoke(ids.insert, { ref: ref('target'), expectedRevision: { ...revision, bodyVersion: index + 1 },
            frameId: 'frame', systemRef: ref('system'), blockId });
    }
    const saved = readWork('target');
    const frame = saved.frames.frame!;
    expect(saved.themeModes.map(mode => mode.kind)).toEqual(['light', 'dark']);
    for (const mode of saved.themeModes) {
        const scope = designFrameRootStyles({ width: 1200, height: 900, frame, tokens: mode.tokens });
        expect(scope['--sc-unused']).toBeUndefined();
        if (relation === 'defined') expect(mode.tokens).toEqual(target.themeModes.find(original => original.id === mode.id)!.tokens);
        const expected = relation === 'defined'
            ? mode.kind === 'light' ? '#123456' : '#654321'
            : mode.kind === 'light' ? '#0e7490' : '#67e8f9';
        // All the fixture's CSS values are literals or whole var() calls.
        const resolve = (value: string | undefined, values: Record<string, string>): string | undefined => {
            const variable = value?.match(/^var\((--[\w-]+)(?:,\s*(.*))?\)$/u);
            return variable ? resolve(values[variable[1]!] ?? variable[2], values) : value;
        };
        for (const rootId of frame.layerTree.roots.slice(1)) {
            const root = frame.layerTree.nodes[rootId]!;
            if (root.kind !== 'element') throw new Error('Expected the placed section');
            const svg = frame.layerTree.nodes[root.children[1]!]!;
            if (svg.kind !== 'element') throw new Error('Expected the placed SVG');
            const path = frame.layerTree.nodes[svg.children[0]!]!;
            if (path.kind !== 'element') throw new Error('Expected the placed path');
            const values = { ...scope, ...root.styles, ...svg.styles, ...path.styles };
            expect(resolve(root.styles.background, values)).toBe(expected);
            expect(resolve(path.attributes.fill, values)).toBe(expected);
            expect(resolve(path.attributes.stroke, values)).toBe(expected);
        }
    }
});

it('saves all content of the 180 by 120 swatch below earlier in-flow copies in the walk fixture', async () => {
    const { seed, invoke, readWork } = setup();
    const target = makeWork('<article style="position:absolute;top:39px;left:54px;width:300px">Library heading</article>');
    target.frames.frame!.styles = { width: '420px', height: '320px', background: '#f1f5f9', padding: '22px' };
    target.breakpoints = [1200, 390];
    seed('target', target);
    seed('system', { ...system, blocks: [{ id: 'swatch', title: 'Swatch', revision: 1,
        layerTree: swatch('--sc-j4e-brand:#0e7490;'), parameters: [brand] }] });
    for (const offset of [0, 1, 2]) {
        await invoke(ids.insert, { ref: ref('target'), expectedRevision: { ...revision, bodyVersion: 1 + offset },
            frameId: 'frame', systemRef: ref('system'), blockId: 'swatch' });
    }
    const frame = readWork('target').frames.frame!;
    for (const width of [1200, 390]) {
        expect(designFrameRootStyles({ width, height: 900, frame })).toMatchObject({ width: '420px', height: '320px', padding: '22px' });
    }
    const { roots, nodes } = frame.layerTree;
    expect(roots).toHaveLength(4);
    for (const id of roots.slice(1)) {
        const section = nodes[id]!;
        expect(section).toMatchObject({ kind: 'element', tag: 'section', styles: { width: '180px', height: '120px' } });
        if (section.kind !== 'element') throw new Error('Expected the placed section');
        expect(section.styles.position).toBeUndefined();
        const [heading, svg] = section.children.map(child => nodes[child]!);
        if (heading?.kind !== 'element' || svg?.kind !== 'element') throw new Error('Expected the saved heading and SVG');
        expect(nodes[heading.children[0]!]).toMatchObject({ text: 'J4e Swatch' });
        expect(nodes[svg.children[0]!]).toMatchObject({ tag: 'path', attributes: { d: 'M0 0H24V24H0Z' } });
    }
    expect(22 + 2 * 120).toBeLessThan(320);
    expect(22 + 3 * 120).toBeGreaterThan(320);
});


it('saves bound parameter definitions and gives each placement an independent field', async () => {
    const { rows, seed, invoke, readWork } = setup();
    const { applyDesignParameters } = await import('../artifacts/designParameters.js');
    const source = makeWork('<h2 data-design-param=" headline ">Default</h2>');
    source.parameters = [{ kind: 'text', label: 'Headline', key: 'headline' }];
    seed('source', source);
    await invoke(ids.put, { ref: ref('system'), expectedRevision: revision, blockId: 'hero', title: 'Hero',
        fromWork: { ref: ref('source'), frameId: 'frame', nodeId: source.frames.frame!.layerTree.roots[0]! } });
    expect(await invoke(ids.list, { ref: ref('system') })).toMatchObject({ blocks: [{ parameters: source.parameters }] });
    for (let index = 0; index < 2; index++) {
        await invoke(ids.insert, { ref: ref('target'), expectedRevision: rows.get('target')!.revision,
            frameId: 'frame', systemRef: ref('system'), blockId: 'hero' });
    }
    const work = readWork('target');
    const keys = work.parameters?.map(field => field.key) ?? [];
    expect(new Set(keys).size).toBe(2);
    const [filled] = applyDesignParameters(work, undefined, {
        rows: [{ values: { [keys[0]!]: 'First placement', [keys[1]!]: 'Second placement' } }],
    });
    const frame = Object.values(filled!.work.frames)[0]!;
    const html = serializeDesignMarkup(frame.layerTree);
    expect(html).toMatch(/First placement<\/h2><h2[^>]*>Second placement/u);
});

it('keeps conditional fields independent from the parent and other placements through insert, refresh and Fill', async () => {
    const { rows, seed, invoke, readWork, context } = setup();
    const { designParameterIsShown } = await import('../artifacts/designParameters.js');
    const { copyDesignLayerParameters } = await import('../artifacts/designWorkV1.js');
    expect(copyDesignLayerParameters([{ kind: 'text', label: 'External', key: 'headline', showWhen: 'externalShow' }],
        { headline: 'copyHeadline' })[0]!.showWhen).toBe('externalShow');
    const source = makeWork('<article><div data-design-param="show"></div><h2 data-design-param="headline">Default</h2></article>');
    source.parameters = [
        { kind: 'boolean', label: 'Show', key: 'show', defaultValue: true },
        { kind: 'text', label: 'Headline', key: 'headline', showWhen: 'show', required: true },
    ];
    seed('source', source);
    const target = makeWork('<p>Before</p>');
    target.parameters = [{ kind: 'boolean', label: 'Parent show', key: 'show', defaultValue: false }];
    seed('target', target);
    await invoke(ids.put, { ref: ref('system'), expectedRevision: revision, blockId: 'conditional', title: 'Conditional',
        fromWork: { ref: ref('source'), frameId: 'frame', nodeId: source.frames.frame!.layerTree.roots[0]! } });
    for (let index = 0; index < 2; index++) {
        await invoke(ids.insert, { ref: ref('target'), expectedRevision: rows.get('target')!.revision,
            frameId: 'frame', systemRef: ref('system'), blockId: 'conditional' });
    }
    async function check() {
        const work = readWork('target');
        const switches = work.parameters!.filter(field => field.key !== 'show' && field.kind === 'boolean');
        const headlines = work.parameters!.filter(field => field.kind === 'text');
        expect(switches).toHaveLength(2);
        expect(headlines.map(field => field.showWhen)).toEqual(switches.map(field => field.key));
        const values = { [switches[0]!.key]: false, [switches[1]!.key]: true, [headlines[1]!.key]: 'Visible second copy' };
        const parameters = new Map(work.parameters!.map(field => [field.key, field]));
        for (const show of [false, true]) {
            expect(headlines.map(field => designParameterIsShown(field, parameters, { ...values, show }))).toEqual([false, true]);
        }
        // The real template/apply path must accept omission of the hidden required field.
        const applied = await designActions[DESIGN_ACTION_IDS.templateApply].run({ ref: ref('target'), revision: rows.get('target')!.revision,
            title: 'Filled conditional copies', rows: [{ values }] }, context);
        expect(applied).toMatchObject({ works: [{ ref: { serverId: 'home' } }] });
    }
    await check();
    const roots = readWork('target').frames.frame!.layerTree.roots.slice(1);
    for (const nodeId of roots) {
        await invoke(ids.refresh, { ref: ref('target'), expectedRevision: rows.get('target')!.revision,
            frameId: 'frame', nodeId, systemRef: ref('system') });
    }
    await check();
    const beforeCopy = readWork('target');
    const duplicated = editDesignWorkLayers(beforeCopy, 'frame', [
        { op: 'duplicate', nodeId: roots[0]!, parentId: null },
    ], 100).work;
    const originalKeys = new Set(beforeCopy.parameters!.map(field => field.key));
    const copied = duplicated.parameters!.filter(field => !originalKeys.has(field.key));
    const copiedSwitch = copied.find(field => field.kind === 'boolean')!;
    const copiedHeadline = copied.find(field => field.kind === 'text')!;
    expect(copied).toHaveLength(2);
    expect(copiedHeadline.showWhen).toBe(copiedSwitch.key);
    const allParameters = new Map(duplicated.parameters!.map(field => [field.key, field]));
    for (const show of [false, true]) {
        expect([false, true].map(value => designParameterIsShown(copiedHeadline, allParameters,
            { show, [copiedSwitch.key]: value }))).toEqual([false, true]);
    }
});

it.each([
    ['div', '<div data-name="Graded"></div>'],
    ['circle', '<svg width="80" height="60" viewBox="0 0 160 120"><circle data-name="Graded" cx="80" cy="60" r="40" /></svg>'],
])('saves a graded %s and inserts two visible, independently editable instances', async (tag, html) => {
    const { rows, seed, invoke, readWork } = setup();
    const work = makeWork(html);
    const layerId = Object.entries(work.frames.frame!.layerTree.nodes)
        .find(([, layer]) => layer.kind === 'element' && layer.attributes['data-name'] === 'Graded')![0];
    const source = editDesignWorkLayers(work, 'frame',
        addDesignGrading(work.frames.frame!.layerTree, layerId, DESIGN_NEUTRAL_LEVELS)!, 2).work;
    seed('source', source);
    await invoke(ids.put, { ref: ref('system'), expectedRevision: revision, blockId: 'graded', title: 'Graded',
        fromWork: { ref: ref('source'), frameId: 'frame', nodeId: layerId } });
    for (let index = 0; index < 2; index++) {
        await invoke(ids.insert, { ref: ref('target'), expectedRevision: rows.get('target')!.revision,
            frameId: 'frame', systemRef: ref('system'), blockId: 'graded' });
    }
    const inserted = readWork('target');
    const tree = inserted.frames.frame!.layerTree;
    const rendered = importDesignHtml(serializeDesignMarkup(projectDesignFrameReferences(inserted.frames.frame!).layerTree));
    const visible = Object.values(rendered.nodes).filter(layer => layer.kind === 'element' && layer.tag === tag && layer.styles.filter);
    expect(visible).toHaveLength(2);
    if (tag === 'circle') {
        expect(Object.values(rendered.nodes).filter(layer => layer.kind === 'element' && layer.tag === 'svg'
            && layer.attributes.viewBox === '0 0 160 120')).toHaveLength(2);
    }
    const [first, second] = Object.keys(tree.nodes).filter(id => designGradingOf(tree, id));
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    const edited = editDesignWorkLayers(inserted, 'frame', setDesignGrading(tree, first!, { ...DESIGN_NEUTRAL_LEVELS, exposure: 2 })!, 4).work;
    expect(designGradingOf(edited.frames.frame!.layerTree, first!)).toMatchObject({ exposure: 2 });
    const removed = editDesignWorkLayers(edited, 'frame', removeDesignGrading(edited.frames.frame!.layerTree, first!)!, 5).work;
    expect(designGradingOf(removed.frames.frame!.layerTree, first!)).toBeUndefined();
    expect(designGradingOf(removed.frames.frame!.layerTree, second!)).toEqual(DESIGN_NEUTRAL_LEVELS);
});

it('rejects refresh when it would replace a locked descendant', async () => {
    const { rows, invoke, readWork } = setup();
    const systemRef = ref('system');
    const workRef = ref('target');
    const block = { ref: systemRef, blockId: 'hero', title: 'Hero' };
    await invoke(ids.put, { ...block, expectedRevision: revision,
        layerTree: importDesignHtml('<article><h2 data-design-lock="full">Legal</h2></article>') });
    await invoke(ids.insert, { ref: workRef, expectedRevision: revision, frameId: 'frame', systemRef, blockId: block.blockId });
    const before = readWork('target');
    await invoke(ids.put, { ...block, expectedRevision: rows.get('system')!.revision,
        layerTree: importDesignHtml('<article><h2>Replacement</h2></article>') });
    await expect(invoke(ids.refresh, { ref: workRef, expectedRevision: rows.get('target')!.revision,
        frameId: 'frame', systemRef, nodeId: before.frames.frame!.layerTree.roots[1]! }))
        .rejects.toMatchObject({ code: 'design_layer_locked' });
    expect(readWork('target')).toEqual(before);
});

it('publishes an edited placement back into its block, and other placements take it and keep their own values', async () => {
    const { rows, seed, invoke, readWork } = setup();
    seed('second', makeWork('<p>Before</p>'));
    const systemRef = ref('system');
    const hero = importDesignHtml('<article style="position: absolute; left: 40px"><h2 data-design-param="title">Default</h2></article>');
    await invoke(ids.put, { ref: systemRef, expectedRevision: revision, blockId: 'hero', title: 'Hero', layerTree: hero,
        parameters: [{ kind: 'text', key: 'title', label: 'Title', defaultValue: 'Default' }] });
    for (const id of ['target', 'second']) {
        await invoke(ids.insert, { ref: ref(id), expectedRevision: revision, frameId: 'frame', systemRef, blockId: 'hero' });
    }
    function placement(id: string) {
        const tree = readWork(id).frames.frame!.layerTree;
        const rootId = tree.roots[1]!;
        const headingId = Object.entries(tree.nodes).find(([, node]) => node.kind === 'element' && node.tag === 'h2')![0];
        const heading = tree.nodes[headingId]!;
        return { rootId, headingId, textId: heading.kind === 'element' ? heading.children[0]! : '', tree };
    }
    const own = placement('second');
    rows.get('second')!.body = JSON.stringify(editDesignWorkLayers(readWork('second'), 'frame',
        [{ op: 'set_text', nodeId: own.textId, text: 'Second' }], 3).work);
    const edited = placement('target');
    rows.get('target')!.body = JSON.stringify(editDesignWorkLayers(readWork('target'), 'frame', [
        { op: 'set_styles', nodeId: edited.rootId, styles: { left: '400px', background: 'navy' } },
        { op: 'set_styles', nodeId: edited.headingId, styles: { color: 'red' } },
    ], 3).work);

    const published = await invoke(ids.put, { ref: systemRef, expectedRevision: rows.get('system')!.revision, blockId: 'hero', title: 'Hero',
        fromWork: { ref: ref('target'), frameId: 'frame', nodeId: edited.rootId } });
    expect(published).toMatchObject({ block: { parameters: [{ key: 'title', label: 'Title' }] } });
    expect(JSON.stringify(published)).not.toContain('data-design-block');

    const refresh = (id: string) => invoke(ids.refresh, { ref: ref(id), expectedRevision: rows.get(id)!.revision, frameId: 'frame',
        systemRef, nodeId: placement(id).rootId });
    await expect(refresh('second')).resolves.toMatchObject({ droppedSlots: [] });
    const second = placement('second');
    expect(second.tree.nodes[second.rootId]).toMatchObject({ styles: { left: '40px', background: 'navy' } });
    expect(second.tree.nodes[second.headingId]).toMatchObject({ styles: { color: 'red' } });
    expect(second.tree.nodes[second.textId]).toEqual({ kind: 'text', text: 'Second' });
    // The published copy stays where the person put it.
    await refresh('target');
    const target = placement('target');
    expect(target.tree.nodes[target.rootId]).toMatchObject({ styles: { left: '400px', background: 'navy' } });
});

it.each(['updated placement', 'copied template'])('reopens the %s with the original picture available for Reset and Undo', async (journey) => {
    const { rows, seed, invoke, readWork, context } = setup();
    const { planDesignPlacementParameterEdit, planDesignPlacementParameterReset } = await import('../artifacts/designParameters.js');
    const original = image;
    const override = createDesignPackageAssetV1('image/png', Uint8Array.of(...image.bytes, 13, 10, 26, 10, 2));
    const updated = createDesignPackageAssetV1('image/png', Uint8Array.of(...image.bytes, 3));
    const publish = async (picture: typeof image) => {
        const source = makeWork('<article><img data-design-param="hero" alt="Hero"><h2 data-design-param="headline">Default</h2></article>', picture.assetId);
        source.parameters = [{ kind: 'image', key: 'hero', label: 'Hero' }, { kind: 'text', key: 'headline', label: 'Headline' }];
        seed('source', source, encodeDesignPackageV1({ snapshot: JSON.stringify(source), assets: [picture] }));
        await invoke(ids.put, { ref: ref('system'), expectedRevision: rows.get('system')!.revision, blockId: 'hero', title: 'Hero',
            fromWork: { ref: ref('source'), frameId: 'frame', nodeId: source.frames.frame!.layerTree.roots[0]! } });
    };
    const edit = (id: string, frameId: string, operations: Parameters<typeof editDesignWorkLayers>[2], mutationId: string,
        upload?: { mime: 'image/png'; data: string }) =>
        designActions[DESIGN_ACTION_IDS.edit].run({ ref: ref(id), expectedRevision: rows.get(id)!.revision, frameId,
            expectedFrameRevision: readWork(id).frames[frameId]!.frameRevision, operations: [...operations], mutationId,
            ...(upload ? { image: upload } : {}) }, context);
    await publish(original);
    await invoke(ids.insert, { ref: ref('target'), expectedRevision: rows.get('target')!.revision,
        frameId: 'frame', systemRef: ref('system'), blockId: 'hero' });
    const first = readWork('target');
    const rootId = first.frames.frame!.layerTree.roots[1]!;
    const hero = first.parameters!.find(field => field.kind === 'image')!.key;
    const headline = first.parameters!.find(field => field.kind === 'text')!.key;
    const upload = { mime: 'image/png' as const, data: Buffer.from(override.bytes).toString('base64') };
    await edit('target', 'frame', [
        ...planDesignPlacementParameterEdit(first, 'frame', rootId, hero, { kind: 'base64', ...upload }).operations,
        ...planDesignPlacementParameterEdit(first, 'frame', rootId, headline, 'Custom headline').operations,
    ], 'local-edits', upload);

    let id = 'target';
    let frameId = 'frame';
    let expected = updated;
    if (journey === 'updated placement') {
        await publish(updated);
        await invoke(ids.refresh, { ref: ref(id), expectedRevision: rows.get(id)!.revision,
            frameId, nodeId: rootId, systemRef: ref('system') });
    } else {
        expected = original;
        id = 'empty';
        seed(id, { ...makeWork('<p>Before</p>'), roots: [], nodes: {}, frames: {} });
        const copied = await designActions[DESIGN_ACTION_IDS.frame].run({ ref: ref(id), expectedRevision: revision,
            fromWork: { ref: ref('target') } }, context) as { frameIds: string[] };
        frameId = copied.frameIds[0]!;
    }

    rows.delete('system');
    const reopened = readWork(id);
    const { freezePublishedDesignTemplateV1 } = await import('../artifacts/publishedDesignContentV1.js');
    const frozen = decodeDesignPackageV1(freezePublishedDesignTemplateV1(reopened, decodeDesignPackageV1(rows.get(id)!.bytes!)));
    expect([...frozen.assets.keys()]).toEqual([override.assetId]);
    const assertPicture = (picture: typeof image) => {
        const frame = readWork(id).frames[frameId]!;
        expect(Object.values(frame.layerTree.nodes)).toEqual(expect.arrayContaining([
            expect.objectContaining({ tag: 'img', assetId: picture.assetId }), { kind: 'text', text: 'Custom headline' },
        ]));
        expect(decodeDesignPackageV1(rows.get(id)!.bytes!).assets.get(picture.assetId)?.bytes).toEqual(picture.bytes);
    };
    assertPicture(override);
    const { operations } = planDesignPlacementParameterReset(reopened, frameId, reopened.frames[frameId]!.layerTree.roots[1]!, hero);
    const reset = await edit(id, frameId, operations, 'reset-hero') as { result: { inverse: Parameters<typeof editDesignWorkLayers>[2] } };
    assertPicture(expected);
    await edit(id, frameId, reset.result.inverse, 'undo-reset-hero');
    assertPicture(override);
});

it('refreshes a placement, restores it with the inverse, and deletes the library block', async () => {
    const { rows, seed, invoke, readWork } = setup();
    seed('second', makeWork('<p>Before</p>'));
    const old = importDesignHtml('<article><h2 data-design-param="title">Default</h2><p data-design-param="note">Note</p></article>');
    await invoke(ids.put, { ref: ref('system'), expectedRevision: revision, blockId: 'hero', title: 'Hero', layerTree: old });
    for (const id of ['target', 'second']) {
        await invoke(ids.insert, { ref: ref(id), expectedRevision: revision, frameId: 'frame', systemRef: ref('system'), blockId: 'hero' });
    }
    await invoke(ids.insert, { ref: ref('second'), expectedRevision: rows.get('second')!.revision,
        frameId: 'frame', systemRef: ref('system'), blockId: 'hero' });
    const inserted = readWork('target');
    const frame = inserted.frames.frame!;
    const rootId = frame.layerTree.roots[1]!;
    const headingId = Object.entries(frame.layerTree.nodes).find(([, node]) => node.kind === 'element' && node.tag === 'h2')![0];
    const before = editDesignWorkLayers(inserted, 'frame', [{ op: 'set_styles', nodeId: headingId, styles: { color: 'red' } }], 3).work;
    rows.get('target')!.body = JSON.stringify(before);
    const next = importDesignHtml('<section><h2 data-design-param="title" style="font-size:20px">New default</h2></section>');
    await invoke(ids.put, { ref: ref('system'), expectedRevision: rows.get('system')!.revision, blockId: 'hero', title: 'Hero', layerTree: next });
    const result = await invoke(ids.refresh, { ref: ref('target'), expectedRevision: rows.get('target')!.revision, frameId: 'frame',
        systemRef: ref('system'), nodeId: rootId });
    expect(result).toMatchObject({ localChangesKept: 1, inverse: expect.any(Array) });
    expect(Object.values(readWork('target').frames.frame!.layerTree.nodes)).toEqual(expect.arrayContaining([
        { kind: 'text', text: 'New default' }, expect.objectContaining({ tag: 'h2', styles: { color: 'red', 'font-size': '20px' } }),
    ]));
    const { DesignLayerEditBatchV1Schema } = await import('../artifacts/designWorkV1.js');
    const inverse = DesignLayerEditBatchV1Schema.parse(result && typeof result === 'object' && 'inverse' in result ? result.inverse : null);
    expect(editDesignWorkLayers(readWork('target'), 'frame', inverse, 4).work.frames.frame!.layerTree).toEqual(before.frames.frame!.layerTree);
    const unchanged = rows.get('target')!.revision;
    await expect(invoke(ids.refresh, { ref: ref('target'), expectedRevision: unchanged, frameId: 'frame',
        systemRef: ref('system'), nodeId: rootId })).resolves.toMatchObject({ revision: unchanged });
    await invoke(ids.refresh, { ref: ref('target'), expectedRevision: unchanged, frameId: 'frame',
        systemRef: ref('system'), nodeId: rootId, mode: 'reset' });
    expect(Object.values(readWork('target').frames.frame!.layerTree.nodes)).toContainEqual(expect.objectContaining({
        tag: 'h2', styles: { 'font-size': '20px' },
    }));
    await invoke(ids.put, { ref: ref('system'), expectedRevision: rows.get('system')!.revision, blockId: 'banner', title: 'Banner',
        layerTree: importDesignHtml('<aside><p>New banner</p></aside>') });
    await invoke(ids.refresh, { ref: ref('target'), expectedRevision: rows.get('target')!.revision, frameId: 'frame',
        systemRef: ref('system'), nodeId: rootId, mode: 'swap', blockId: 'banner' });
    expect(readWork('target').frames.frame!.layerTree.nodes[rootId]).toMatchObject({
        tag: 'aside', attributes: { 'data-design-block-id': 'banner' },
    });
    await invoke(ids.refresh, { ref: ref('target'), expectedRevision: rows.get('target')!.revision, frameId: 'frame', nodeId: rootId, mode: 'detach' });
    expect(readWork('target').frames.frame!.layerTree.nodes[rootId]).toMatchObject({ tag: 'aside', attributes: {} });
    await expect(invoke(ids.refresh, { ref: ref('target'), expectedRevision: rows.get('target')!.revision, frameId: 'frame',
        systemRef: ref('system'), nodeId: rootId })).rejects.toMatchObject({ code: 'design_invalid_edit' });
    await invoke(ids.delete, { ref: ref('system'), blockId: 'hero', expectedRevision: rows.get('system')!.revision });
    expect(await invoke(ids.list, { ref: ref('system') })).toMatchObject({ blocks: [{ id: 'banner' }] });
});

it('offers the first save in a copy whose block number is above its body version', async () => {
    const { rows, seed, invoke, readWork } = setup();
    seed('source', makeWork('<article>Original Hero</article>'));
    const original = readWork('source').frames.frame!.layerTree;
    seed('system', { ...system, blocks: [{ id: 'hero', title: 'Hero', revision: 2, layerTree: original }] });
    await invoke(ids.insert, { ref: ref('target'), expectedRevision: revision, frameId: 'frame',
        systemRef: ref('system'), systemBodyVersion: 1, blockId: 'hero' });
    await invoke(ids.put, { ref: ref('system'), expectedRevision: rows.get('system')!.revision, blockId: 'hero', title: 'Hero',
        layerTree: importDesignHtml('<section>New Hero</section>') });
    const saved = await invoke(ids.list, { ref: ref('system'), includeLayerTrees: false }) as
        { revision: { bodyVersion: number }; blocks: DesignLibrarySnapshot['blocks'] };
    const library = new Map([['system', { bodyVersion: saved.revision.bodyVersion, blocks: saved.blocks }]]);
    const target = readWork('target');
    const nodeId = target.frames.frame!.layerTree.roots[1]!;
    expect(projectDesignLibraryPlacements(target, library).behind).toMatchObject([{ nodeId, revision: 2, latest: 3 }]);
    await invoke(ids.refresh, { ref: ref('target'), expectedRevision: rows.get('target')!.revision,
        frameId: 'frame', nodeId, systemRef: ref('system'), systemBodyVersion: saved.revision.bodyVersion });
    expect(projectDesignLibraryPlacements(readWork('target'), library).behind).toEqual([]);
});

it.each(['forked', 'copied'] as const)('updates once after deleting and republishing Hero from a %s library', async origin => {
    const { rows, seed, invoke, readWork, context } = setup();
    const source = makeWork('<article>Original Hero</article>');
    seed('source', source);
    const original = source.frames.frame!.layerTree;
    const publish = (systemId: string, blockId: string, layerTree: typeof original) =>
        invoke(ids.put, { ref: ref(systemId), expectedRevision: rows.get(systemId)!.revision, blockId, title: blockId, layerTree });
    const systemId = 'created-system';
    if (origin === 'forked') {
        await publish('system', 'hero', original);
        await publish('system', 'hero', original);
        await invoke(ids.put, { blockId: 'hero', title: 'Hero', createSystem: { title: 'Fork', forkFrom: ref('system') },
            fromWork: { ref: ref('source'), frameId: 'frame', nodeId: original.roots[0] } });
    } else {
        seed('system', { ...system, blocks: [{ id: 'hero', title: 'Hero', revision: 4, layerTree: original }] });
        await designActions[DESIGN_ACTION_IDS.duplicate].run({ ref: ref('system'), title: 'Copy', destination: 'personal' }, context);
    }
    await invoke(ids.insert, { ref: ref('target'), expectedRevision: revision, frameId: 'frame',
        systemRef: ref(systemId), systemBodyVersion: 1, blockId: 'hero' });
    const inserted = readWork('target');
    const nodeId = inserted.frames.frame!.layerTree.roots[1]!;
    const list = async () => {
        const { revision, blocks } = await invoke(ids.list, { ref: ref(systemId), includeLayerTrees: false }) as
            { revision: { bodyVersion: number }; blocks: DesignLibrarySnapshot['blocks'] };
        return new Map([[systemId, { bodyVersion: revision.bodyVersion, blocks }]]);
    };
    const placement = () => projectDesignLibraryPlacements(readWork('target'), library);
    const refresh = (bodyVersion: number) => invoke(ids.refresh, { ref: ref('target'), expectedRevision: rows.get('target')!.revision,
        frameId: 'frame', nodeId, systemRef: ref(systemId), systemBodyVersion: bodyVersion });
    const initialRevision = 1;
    let library = await list();
    const initialBody = rows.get(systemId)!.body;
    expect.soft(placement()).toMatchObject({
        behind: [], placements: [{ revision: initialRevision, latest: initialRevision }],
    });
    await invoke(ids.delete, { ref: ref(systemId), blockId: 'hero', expectedRevision: rows.get(systemId)!.revision });
    library = await list();
    expect(placement().behind).toEqual([]);
    await publish(systemId, 'banner', importDesignHtml('<aside>Banner</aside>'));
    await publish(systemId, 'hero', importDesignHtml('<section>New Hero</section>'));
    library = await list();
    expect.soft(projectDesignLibraryPlacements(inserted, library).behind).toMatchObject([{ nodeId, revision: initialRevision, latest: 4 }]);
    expect.soft(await refresh(4)).toMatchObject({ revision: { bodyVersion: 3 }, inverse: expect.any(Array) });
    expect.soft(readWork('target').frames.frame!.layerTree.nodes[nodeId]).toMatchObject({ tag: 'section' });
    expect(placement().behind).toEqual([]);
    expect(await refresh(4)).toMatchObject({ revision: { bodyVersion: 3 } });

    if (origin === 'forked') {
        // Home restores the older library snapshot as a new artifact body.
        const row = rows.get(systemId)!;
        rows.set(systemId, { ...row, body: initialBody, revision: { ...row.revision, bodyVersion: 5 } });
        library = await list();
        expect.soft(placement().behind).toMatchObject([{ nodeId, revision: 4, latest: 1 }]);
        expect.soft(await refresh(5)).toMatchObject({ revision: { bodyVersion: 4 }, inverse: expect.any(Array) });
        expect(readWork('target').frames.frame!.layerTree.nodes[nodeId]).toMatchObject({ tag: 'article' });
        expect(placement().behind).toEqual([]);
    }
});

it('omits block layerTree payloads when includeLayerTrees is false while preserving full trees by default', async () => {
    const { invoke } = setup();
    const tree = importDesignHtml('<section><h2>Promo</h2><p>Body copy</p></section>');
    await invoke(ids.put, {
        ref: ref('system'), expectedRevision: revision, blockId: 'promo', title: 'Promo',
        category: 'Marketing', description: 'Hero strip', layerTree: tree,
    });
    const summary = await invoke(ids.list, { ref: ref('system'), includeLayerTrees: false } as never) as {
        revision: typeof revision;
        blocks: Array<Record<string, unknown>>;
    };
    expect(summary.blocks).toEqual([{
        id: 'promo', title: 'Promo', revision: 2, category: 'Marketing', description: 'Hero strip',
    }]);
    expect(summary.blocks[0]).not.toHaveProperty('layerTree');
    const full = await invoke(ids.list, { ref: ref('system') }) as {
        blocks: Array<Record<string, unknown>>;
    };
    expect(full.blocks[0]?.layerTree).toEqual(tree);
});

it('DESIGN-R3: reconciles placement parameter definitions on refresh and restores them atomically on Undo', async () => {
    const { rows, seed, invoke, readWork } = setup();
    const { applyDesignParameters } = await import('../artifacts/designParameters.js');
    const { DesignLayerEditBatchV1Schema } = await import('../artifacts/designWorkV1.js');
    seed('target', makeWork('<p>Before</p>'));
    const v1Tree = importDesignHtml('<article><h2 data-design-param="headline">A</h2></article>');
    await invoke(ids.put, {
        ref: ref('system'), expectedRevision: revision, blockId: 'hero', title: 'Hero', layerTree: v1Tree,
        parameters: [{ key: 'headline', kind: 'enum', label: 'Headline', options: ['A', 'B'], defaultValue: 'A' }],
    });
    await invoke(ids.insert, { ref: ref('target'), expectedRevision: revision, frameId: 'frame', systemRef: ref('system'), blockId: 'hero' });
    const beforeRefresh = readWork('target');
    const rootId = beforeRefresh.frames.frame!.layerTree.roots[1]!;
    const headlineKey = beforeRefresh.parameters!.find(field => field.key.startsWith('headline-'))!.key;

    // Update library block: change enum options to ['C'] and add a new required text parameter 'subtitle'
    const v2Tree = importDesignHtml('<article><h2 data-design-param="headline">C</h2><p data-design-param="subtitle">Sub</p></article>');
    await invoke(ids.put, {
        ref: ref('system'), expectedRevision: rows.get('system')!.revision, blockId: 'hero', title: 'Hero', layerTree: v2Tree,
        parameters: [
            { key: 'headline', kind: 'enum', label: 'Headline', options: ['C'], defaultValue: 'C' },
            { key: 'subtitle', kind: 'text', label: 'Subtitle', required: true },
        ],
    });
    const refreshed = await invoke(ids.refresh, {
        ref: ref('target'), expectedRevision: rows.get('target')!.revision, frameId: 'frame',
        systemRef: ref('system'), nodeId: rootId,
    }) as { inverse: unknown };
    const afterRefresh = readWork('target');
    const updatedHeadline = afterRefresh.parameters?.find(field => field.key === headlineKey);
    expect(updatedHeadline).toMatchObject({ kind: 'enum', options: ['C'] });
    const subtitleParam = afterRefresh.parameters?.find(field => field.key.startsWith('subtitle-'));
    expect(subtitleParam).toMatchObject({ kind: 'text', required: true });

    // Fill accepts the latest library enum option 'C'
    expect(() => applyDesignParameters(afterRefresh, undefined, {
        rows: [{ values: { [headlineKey]: 'C', [subtitleParam!.key]: 'Hello' } }],
    })).not.toThrow();

    // Replaying the returned inverse restores BOTH layers and parameters (no orphaned required subtitle!)
    const inverse = DesignLayerEditBatchV1Schema.parse(refreshed.inverse);
    const undone = editDesignWorkLayers(afterRefresh, 'frame', inverse, 4).work;
    expect(undone.frames.frame!.layerTree).toEqual(beforeRefresh.frames.frame!.layerTree);
    expect(undone.parameters).toEqual(beforeRefresh.parameters);
    expect(() => applyDesignParameters(undone, undefined, {
        rows: [{ values: { [headlineKey]: 'A' } }],
    })).not.toThrow();
});


it('refreshes and undoes all placements with one write, reports removed parameters, and refuses a locked batch atomically', async () => {
    const { rows, seed, invoke, readWork, context } = setup();
    const block = { id: 'hero', title: 'Hero', revision: 1,
        layerTree: importDesignHtml('<article><h1>Before</h1><p data-design-param="caption">Default caption</p></article>') };
    seed('system', { ...system, blocks: [block] } as typeof system);
    for (let index = 0; index < 2; index++) {
        await invoke(ids.insert, { ref: ref('target'), expectedRevision: rows.get('target')!.revision,
            frameId: 'frame', systemRef: ref('system'), blockId: block.id });
    }
    const before = readWork('target');
    for (const layer of Object.values(before.frames.frame!.layerTree.nodes)) {
        if (layer.kind === 'text' && layer.text === 'Default caption') layer.text = 'Custom caption';
    }
    const head = rows.get('target')!.revision;
    const locked = structuredClone(before);
    const tree = locked.frames.frame!.layerTree;
    const nodes = tree.roots.slice(1);
    const last = tree.nodes[nodes[1]!]!;
    if (last.kind !== 'element') throw new Error('Expected a block root');
    last.attributes['data-design-lock'] = 'full';
    rows.get('target')!.body = JSON.stringify(locked);
    seed('system', { ...system, blocks: [{ ...block, revision: 2, layerTree: importDesignHtml('<h1>After</h1>') }] } as typeof system);
    const request = { ref: ref('target'), expectedRevision: head,
        placements: nodes.map(nodeId => ({ frameId: 'frame', nodeId, systemRef: ref('system') })) };
    await expect(invoke(ids.refresh, request)).rejects.toMatchObject({ code: 'design_layer_locked' });
    expect(rows.get('target')!.revision).toEqual(head);
    expect(readWork('target')).toEqual(locked);

    rows.get('target')!.body = JSON.stringify(before);
    const result = await invoke(ids.refresh, request) as { frames: { frameId: string; inverse: Parameters<typeof editDesignWorkLayers>[2] }[] };
    expect(result).toMatchObject({ droppedSlots: ['caption'] });
    expect(rows.get('target')!.revision.bodyVersion).toBe(head.bodyVersion + 1);
    const updated = readWork('target');
    expect(Object.values(updated.frames.frame!.layerTree.nodes).filter(layer => layer.kind === 'text' && layer.text === 'After')).toHaveLength(2);
    expect(result.frames).toHaveLength(2);
    await designActions[DESIGN_ACTION_IDS.edit].run({ ref: ref('target'), expectedRevision: rows.get('target')!.revision,
        mutationId: 'undo', edits: result.frames.map(({ frameId, inverse }) => ({ frameId, operations: inverse })) }, context);
    expect(rows.get('target')!.revision.bodyVersion).toBe(head.bodyVersion + 2);
    expect(readWork('target').frames.frame!.layerTree).toEqual(before.frames.frame!.layerTree);
});


it.each([
    { editedIndex: 0, shared: true }, { editedIndex: 1, shared: true }, { editedIndex: 0, shared: false },
])('keeps Grid only on the styled visibility occurrence ($editedIndex, shared $shared)', async ({ editedIndex, shared }) => {
    const { rows, seed, invoke, readWork, context } = setup();
    const block = { id: 'hero', title: 'Hero', revision: 1,
        parameters: [{ key: 'show', kind: 'boolean', label: 'Show', defaultValue: false }],
        layerTree: importDesignHtml(`<article><h1 data-design-param="show" style="display:none">Hero</h1><p${shared ? ' data-design-param="show"' : ''} style="display:none">Body</p></article>`) };
    seed('system', { ...system, blocks: [block] });
    await invoke(ids.insert, { ref: ref('target'), expectedRevision: revision, frameId: 'frame', systemRef: ref('system'), blockId: block.id });
    const tree = readWork('target').frames.frame!.layerTree;
    const rootId = tree.roots.at(-1)!;
    const root = tree.nodes[rootId]!;
    if (root.kind !== 'element') throw new Error('Expected the block');
    const display = (work: ReturnType<typeof readWork>) => {
        const updated = work.frames.frame!.layerTree;
        const placed = updated.nodes[rootId]!;
        if (placed.kind !== 'element') throw new Error('Expected the updated block');
        return placed.children.map(id => {
            const layer = updated.nodes[id]!;
            return layer.kind === 'element' && layer.styles.display;
        });
    };
    await designActions[DESIGN_ACTION_IDS.edit].run({ ref: ref('target'), expectedRevision: rows.get('target')!.revision,
        mutationId: 'layout-grid', edits: [{ frameId: 'frame', operations: [
            { op: 'set_styles', nodeId: root.children[editedIndex]!, styles: { display: 'grid' } },
        ] }] }, context);
    const before = readWork('target');
    const expected = editedIndex === 0 ? ['grid', 'none'] : ['none', 'grid'];
    expect(display(before)).toEqual(expected);
    const layerTree = structuredClone(block.layerTree);
    const heading = Object.values(layerTree.nodes).find(layer => layer.kind === 'element' && layer.tag === 'h1');
    if (heading?.kind !== 'element') throw new Error('Expected the heading');
    heading.styles.color = 'red';
    seed('system', { ...system, blocks: [{ ...block, revision: 2, layerTree }] });
    const refreshed = await invoke(ids.refresh, { ref: ref('target'), expectedRevision: rows.get('target')!.revision,
        placements: [{ frameId: 'frame', nodeId: rootId, systemRef: ref('system') }] });
    expect(refreshed).toMatchObject({ localChangesKept: 1, droppedSlots: [] });
    expect(display(readWork('target'))).toEqual(expected);
    const { frames } = refreshed as { frames: { frameId: string; inverse: Parameters<typeof editDesignWorkLayers>[2] }[] };
    await designActions[DESIGN_ACTION_IDS.edit].run({ ref: ref('target'), expectedRevision: rows.get('target')!.revision,
        mutationId: 'undo-layout-update', edits: frames.map(({ frameId, inverse }) => ({ frameId, operations: inverse })) }, context);
    expect(readWork('target').frames.frame!.layerTree).toEqual(before.frames.frame!.layerTree);
});

it.each([
    ['Original <strong>sub</strong> suffix', 'removes discarded direct wording'],
    ['<strong>sub</strong>', 'keeps inserted direct wording'],
    ['Original <strong>sub</strong>', 'keeps edited direct wording'],
])('Update %s (%s)', async (markup) => {
    const { rows, seed, invoke, readWork, context } = setup();
    const { planDesignPlacementParameterEdit } = await import('../artifacts/designParameters.js');
    const block = { id: 'hero', title: 'Hero', revision: 1,
        parameters: [{ key: 'badge', kind: 'text', label: 'Badge' }],
        layerTree: importDesignHtml(`<article><p data-design-param="badge">${markup}</p></article>`) };
    seed('system', { ...system, blocks: [block] });
    await invoke(ids.insert, { ref: ref('target'), expectedRevision: revision, frameId: 'frame', systemRef: ref('system'), blockId: block.id });
    const before = readWork('target');
    const nodeId = before.frames.frame!.layerTree.roots.at(-1)!;
    const field = before.parameters![0]!.key;
    await designActions[DESIGN_ACTION_IDS.edit].run({ ref: ref('target'), expectedRevision: rows.get('target')!.revision,
        mutationId: 'edit-badge', edits: [{ frameId: 'frame',
            operations: planDesignPlacementParameterEdit(before, 'frame', nodeId, field, 'Local').operations,
        }] }, context);
    const edited = readWork('target').frames.frame!.layerTree;
    expect(serializeDesignMarkup(edited)).toContain('>Local<strong>sub</strong></p>');

    const layerTree = structuredClone(block.layerTree);
    const root = layerTree.nodes[layerTree.roots[0]!]!;
    if (root.kind !== 'element') throw new Error('Expected the block');
    root.styles.color = 'red';
    seed('system', { ...system, blocks: [{ ...block, revision: 2, layerTree }] });
    const refresh = () => invoke(ids.refresh, { ref: ref('target'), expectedRevision: rows.get('target')!.revision,
        placements: [{ frameId: 'frame', nodeId, systemRef: ref('system') }] });
    const updated = await refresh();
    const after = readWork('target').frames.frame!.layerTree;
    expect(serializeDesignMarkup(after)).toContain('>Local<strong>sub</strong></p>');
    expect(after.nodes[nodeId]).toMatchObject({ styles: { color: 'red' } });
    expect(updated).toMatchObject({ droppedSlots: [] });

    const nestedById = Object.entries(layerTree.nodes).find(([, node]) => node.kind === 'text' && node.text === 'sub');
    if (!nestedById) throw new Error('Expected the nested badge');
    const latest = structuredClone(layerTree);
    latest.nodes[nestedById[0]] = { kind: 'text', text: 'New badge' };
    // Update the Work read from storage again, using the baseline written by the previous Update.
    seed('system', { ...system, blocks: [{ ...block, revision: 3, layerTree: latest }] });
    const updatedAgain = await refresh();
    expect(serializeDesignMarkup(readWork('target').frames.frame!.layerTree)).toContain('>Local<strong>New badge</strong></p>');
    expect(updatedAgain).toMatchObject({ droppedSlots: [] });

    const undo = async (result: unknown, mutationId: string) => {
        const { frames } = result as { frames: { frameId: string; inverse: Parameters<typeof editDesignWorkLayers>[2] }[] };
        await designActions[DESIGN_ACTION_IDS.edit].run({ ref: ref('target'), expectedRevision: rows.get('target')!.revision,
            mutationId, edits: frames.map(({ frameId, inverse }) => ({ frameId, operations: inverse })) }, context);
    };
    await undo(updatedAgain, 'undo-second-wording-update');
    expect(readWork('target').frames.frame!.layerTree).toEqual(after);
    await undo(updated, 'undo-first-wording-update');
    expect(readWork('target').frames.frame!.layerTree).toEqual(edited);
});

it('preserves a whole-field hide on both stable occurrences after Update', async () => {
    const { rows, seed, invoke, readWork, context } = setup();
    const { planDesignPlacementParameterEdit } = await import('../artifacts/designParameters.js');
    const block = { id: 'hero', title: 'Hero', revision: 1,
        parameters: [{ key: 'show', kind: 'boolean', label: 'Show', defaultValue: true }],
        layerTree: importDesignHtml('<article><h1 data-design-param="show">Hero</h1><p data-design-param="show">Body</p></article>') };
    seed('system', { ...system, blocks: [block] });
    await invoke(ids.insert, { ref: ref('target'), expectedRevision: revision, frameId: 'frame', systemRef: ref('system'), blockId: block.id });
    const before = readWork('target');
    const nodeId = before.frames.frame!.layerTree.roots.at(-1)!;
    const field = before.parameters![0]!.key;
    await designActions[DESIGN_ACTION_IDS.edit].run({ ref: ref('target'), expectedRevision: rows.get('target')!.revision,
        mutationId: 'hide-whole-field', edits: [{ frameId: 'frame',
            operations: planDesignPlacementParameterEdit(before, 'frame', nodeId, field, false).operations,
        }] }, context);
    const layerTree = structuredClone(block.layerTree);
    const heading = Object.values(layerTree.nodes).find(layer => layer.kind === 'element' && layer.tag === 'h1');
    if (heading?.kind !== 'element') throw new Error('Expected the heading');
    heading.styles.color = 'red';
    seed('system', { ...system, blocks: [{ ...block, revision: 2, layerTree }] });
    await expect(invoke(ids.refresh, { ref: ref('target'), expectedRevision: rows.get('target')!.revision,
        placements: [{ frameId: 'frame', nodeId, systemRef: ref('system') }] })).resolves.toMatchObject({ droppedSlots: [] });
    const tree = readWork('target').frames.frame!.layerTree;
    const root = tree.nodes[nodeId];
    if (root?.kind !== 'element') throw new Error('Expected the block');
    expect(root.children.map(id => tree.nodes[id])).toEqual([
        expect.objectContaining({ tag: 'h1', styles: expect.objectContaining({ display: 'none', color: 'red' }) }),
        expect.objectContaining({ tag: 'p', styles: expect.objectContaining({ display: 'none' }) }),
    ]);
});

it('reports edited visibility that a library update drops, without reporting untouched placements', async () => {
    const { rows, seed, invoke, readWork, context } = setup();
    const { planDesignPlacementParameterEdit } = await import('../artifacts/designParameters.js');
    const block = { id: 'hero', title: 'Hero', revision: 1, parameters: [
        { kind: 'boolean' as const, label: 'Show badge', key: 'badge' },
        { kind: 'boolean' as const, label: 'Show detail', key: 'detail' },
    ], layerTree: importDesignHtml('<article><span data-design-param="badge">Badge</span><small data-design-param="detail">Detail</small></article>') };
    seed('system', { ...system, blocks: [block] } as typeof system);
    for (let index = 0; index < 2; index++) {
        await invoke(ids.insert, { ref: ref('target'), expectedRevision: rows.get('target')!.revision,
            frameId: 'frame', systemRef: ref('system'), blockId: block.id });
    }
    const before = readWork('target');
    const [edited, untouched] = before.frames.frame!.layerTree.roots.slice(1);
    const operations = before.parameters!.slice(0, 2).flatMap(({ key }) =>
        planDesignPlacementParameterEdit(before, 'frame', edited!, key, false).operations);
    await designActions[DESIGN_ACTION_IDS.edit].run({ ref: ref('target'), expectedRevision: rows.get('target')!.revision,
        mutationId: 'hide-block-fields', edits: [{ frameId: 'frame', operations }] }, context);
    seed('system', { ...system, blocks: [{ ...block, revision: 2, parameters: [block.parameters[1]!],
        layerTree: importDesignHtml('<article><span>Replacement</span><section data-design-param="detail">Moved detail</section></article>') }] } as typeof system);
    const refresh = (nodeId: string) => invoke(ids.refresh, { ref: ref('target'), expectedRevision: rows.get('target')!.revision,
        placements: [{ frameId: 'frame', nodeId, systemRef: ref('system') }] });
    await expect(refresh(untouched!)).resolves.toMatchObject({ droppedSlots: [] });
    await expect(refresh(edited!)).resolves.toMatchObject({ droppedSlots: ['Show badge'] });
    const updated = readWork('target').frames.frame!.layerTree;
    const root = updated.nodes[edited!];
    if (root?.kind !== 'element') throw new Error('Expected the refreshed block root');
    expect(updated.nodes[root.children[0]!]).toMatchObject({ tag: 'span', styles: {} });
    expect(updated.nodes[root.children[1]!]).toMatchObject({ tag: 'section', styles: { display: 'none' } });
});

it('keeps a sibling Bulk slide editable with its original field after refreshing one placement', async () => {
    const { rows, seed, invoke, readWork, context } = setup();
    const { applyDesignParameters, planDesignPlacementParameterEdit, projectDesignPlacementParameters } = await import('../artifacts/designParameters.js');
    const block = { id: 'hero', title: 'Hero', revision: 1,
        layerTree: importDesignHtml('<article><span data-design-param="badge">Badge</span></article>') };
    seed('system', { ...system, blocks: [{ ...block, parameters: [{ kind: 'boolean', label: 'Show badge', key: 'badge' }] }] });
    await invoke(ids.insert, { ref: ref('target'), expectedRevision: revision,
        frameId: 'frame', systemRef: ref('system'), blockId: block.id });
    const [filled] = applyDesignParameters(readWork('target'), undefined, { rows: [{ values: {} }, { values: {} }] });
    seed('target', filled!.work);
    const [first, second] = filled!.frames.map(frame => frame.frameId);
    const root = (work: ReturnType<typeof readWork>, frameId: string) => work.frames[frameId]!.layerTree.roots[1]!;
    const fields = (work: ReturnType<typeof readWork>, frameId: string) =>
        projectDesignPlacementParameters(work, frameId, root(work, frameId));
    const before = readWork('target');
    expect(fields(before, first!)).toMatchObject([{ parameter: { kind: 'boolean' }, value: true }]);
    expect(fields(before, second!)).toMatchObject([{ parameter: { kind: 'boolean' }, value: true }]);

    seed('system', { ...system, blocks: [{ ...block, revision: 2, parameters: [{ kind: 'text', label: 'Caption', key: 'badge' }] }] });
    const refreshed = await invoke(ids.refresh, { ref: ref('target'), expectedRevision: rows.get('target')!.revision,
        placements: [{ frameId: first!, nodeId: root(before, first!), systemRef: ref('system') }] });
    const reopened = readWork('target');
    expect(fields(reopened, first!)).toMatchObject([{ parameter: { kind: 'text' }, value: 'Badge' }]);
    const siblingFields = fields(reopened, second!);
    expect(siblingFields).toMatchObject([{ parameter: { kind: 'boolean' }, value: true }]);
    const { operations } = planDesignPlacementParameterEdit(reopened, second!, root(reopened, second!), siblingFields[0]!.parameter.key, false);
    await designActions[DESIGN_ACTION_IDS.edit].run({ ref: ref('target'), expectedRevision: rows.get('target')!.revision,
        mutationId: 'hide-sibling-badge', edits: [{ frameId: second!, operations }] }, context);
    expect(fields(readWork('target'), second!)).toMatchObject([{ parameter: { kind: 'boolean' }, value: false }]);

    const { frames } = refreshed as { frames: { frameId: string; inverse: Parameters<typeof editDesignWorkLayers>[2] }[] };
    await designActions[DESIGN_ACTION_IDS.edit].run({ ref: ref('target'), expectedRevision: rows.get('target')!.revision,
        mutationId: 'undo-first-slide-update', edits: frames.map(({ frameId, inverse }) => ({ frameId, operations: inverse })) }, context);
    const undone = readWork('target');
    expect(fields(undone, first!)).toMatchObject([{ parameter: { kind: 'boolean' }, value: true }]);
    expect(fields(undone, second!)).toMatchObject([{ parameter: { kind: 'boolean' }, value: false }]);
});

it('names an edited color or number whose layer a library update removes', async () => {
    const { rows, seed, invoke, readWork, context } = setup();
    const { planDesignPlacementParameterEdit } = await import('../artifacts/designParameters.js');
    const block = { id: 'hero', title: 'Hero', revision: 1, parameters: [
        { kind: 'color' as const, label: 'Accent', key: 'accent' },
        { kind: 'range' as const, label: 'Rounding', key: 'rounding', min: 0, max: 40, step: 1, unit: 'px', defaultValue: 4 },
        { kind: 'color' as const, label: 'Ink', key: 'ink' },
    ], layerTree: importDesignHtml('<article><b data-design-param="accent">A</b><i data-design-param="rounding">R</i><u data-design-param="ink">I</u></article>') };
    seed('system', { ...system, blocks: [block] } as typeof system);
    await invoke(ids.insert, { ref: ref('target'), expectedRevision: rows.get('target')!.revision,
        frameId: 'frame', systemRef: ref('system'), blockId: block.id });
    let before = readWork('target');
    const placed = before.frames.frame!.layerTree.roots.at(-1)!;
    for (const [index, value] of ['#ff0000', 12, '#0000ff'].entries()) {
        const { operations } = planDesignPlacementParameterEdit(before, 'frame', placed, before.parameters![index]!.key, value);
        await designActions[DESIGN_ACTION_IDS.edit].run({ ref: ref('target'), expectedRevision: rows.get('target')!.revision,
            mutationId: `edit-field-${index}`, edits: [{ frameId: 'frame', operations }] }, context);
        before = readWork('target');
    }
    const layerTree = structuredClone(block.layerTree);
    const article = layerTree.nodes[layerTree.roots[0]!];
    if (article?.kind !== 'element') throw new Error('Expected the block root');
    for (const removed of article.children.splice(0, 2)) {
        const layer = layerTree.nodes[removed];
        if (layer?.kind === 'element') for (const child of layer.children) delete layerTree.nodes[child];
        delete layerTree.nodes[removed];
    }
    const replacement = { ...block, id: 'replacement', revision: 2, parameters: [block.parameters[2]!], layerTree };
    seed('system', { ...system, blocks: [{ ...block, ...replacement, id: block.id }, replacement] } as typeof system);
    const change = await invoke(ids.refresh, { ref: ref('target'), expectedRevision: rows.get('target')!.revision,
        frameId: 'frame', nodeId: placed, systemRef: ref('system'), mode: 'swap', blockId: replacement.id });
    expect(change).toMatchObject({ droppedSlots: ['Accent', 'Rounding'] });
    const { inverse } = change as { inverse: Parameters<typeof editDesignWorkLayers>[2] };
    await designActions[DESIGN_ACTION_IDS.edit].run({ ref: ref('target'), expectedRevision: rows.get('target')!.revision,
        mutationId: 'undo-swap', edits: [{ frameId: 'frame', operations: inverse }] }, context);
    expect(readWork('target').frames.frame!.layerTree).toEqual(before.frames.frame!.layerTree);
    await expect(invoke(ids.refresh, { ref: ref('target'), expectedRevision: rows.get('target')!.revision,
        placements: [{ frameId: 'frame', nodeId: placed, systemRef: ref('system') }] }))
        .resolves.toMatchObject({ droppedSlots: ['Accent', 'Rounding'] });
});


it.each([
    { output: 'single-work', grouped: false }, { output: 'per-row', grouped: false }, { output: 'single-work', grouped: true },
] as const)('reopens a single-format Fill without discarded declarations ($output, grouped $grouped)', async ({ output, grouped }) => {
    const { rows, seed, readWork, context } = setup();
    const source = makeWork('<h1 data-design-param="title">Before</h1><p data-design-param="locked" data-design-lock="full">Kept</p>');
    source.viewports = [{ id: 'og', name: 'OG', width: 1200, height: 630 }];
    source.frames.frame!.viewportId = 'og';
    source.roots.push('story');
    source.nodes.story = { kind: 'frame', title: 'Story', children: [] };
    source.frames.story = { frameId: 'story', frameRevision: 1, styles: {}, stylesheet: '',
        layerTree: importDesignHtml('<p data-design-param="legal" data-design-lock="full">Legal</p><p data-design-param="show">Show</p>') };
    source.parameters = [
        { key: 'title', label: 'Title', kind: 'text', required: true, showWhen: 'show' },
        { key: 'legal', label: 'Legal', kind: 'text', required: true },
        { key: 'show', label: 'Show', kind: 'boolean', defaultValue: false },
        { key: 'campaign', label: 'Campaign', kind: 'text', required: true },
        { key: 'locked', label: 'Locked OG', kind: 'text', required: true },
    ];
    seed('target', source);
    const values = { title: 'Today', show: true, campaign: 'Campaign' };
    const created = await designActions[DESIGN_ACTION_IDS.templateApply].run({
        ref: ref('target'), revision, title: 'OG', frameIds: ['frame'], viewportId: 'og', output,
        rows: grouped ? [{ values }, { values: { ...values, title: 'Later' } }] : [{ values }],
    }, context) as { works: { ref: { artifactId: string } }[] };
    const reopened = readWork(created.works[0]!.ref.artifactId);
    expect(Object.keys(reopened.frames)).toHaveLength(grouped ? 2 : 1);
    expect(serializeDesignMarkup(Object.values(reopened.frames)[0]!.layerTree)).toContain('>Today</h1>');
    seed('og', reopened);
    const applied = await designActions[DESIGN_ACTION_IDS.templateApply].run({
        ref: ref('og'), revision: rows.get('og')!.revision, title: 'OG again',
        rows: [{ values: grouped ? { ...values, title: 'Tomorrow' } : { title: 'Tomorrow' } }],
    }, context) as { works: { ref: { artifactId: string } }[] };
    const again = readWork(applied.works[0]!.ref.artifactId);
    expect(serializeDesignMarkup(Object.values(again.frames)[0]!.layerTree)).toContain('>Tomorrow</h1>');
    expect(reopened.parameters!.map(field => field.key)).toEqual(['title', 'show', 'campaign', 'locked']);
});

it('inserts a template by copying its frames, images, tokens, size and fields into the open Work', async () => {
    const { rows, seed, readWork, context } = setup();
    const source = makeWork('<h1 data-design-param="headline" style="color:var(--sc-brand)">Before</h1><button>Open</button><img alt="Hero">', image.assetId);
    const back = { frameId: 'back', frameRevision: 1, layerTree: importDesignHtml('<button>Back</button>'), stylesheet: '', styles: {} };
    const link = (tree: typeof back.layerTree, frameId: string) => {
        for (const layer of Object.values(tree.nodes)) if (layer.kind === 'element' && layer.tag === 'button') layer.attributes['data-design-target'] = frameId;
    };
    link(source.frames.frame!.layerTree, 'back');
    link(back.layerTree, 'frame');
    const template = DesignWorkV1Schema.parse({ ...source, roots: ['page'],
        nodes: { page: { kind: 'screen', title: 'Launch', children: ['frame', 'back'] }, frame: { kind: 'frame', title: 'Cover', children: [] },
            back: { kind: 'frame', title: 'Back', children: [] } },
        frames: { frame: { ...source.frames.frame, viewportId: 'square', modeId: 'dark' }, back },
        viewports: [{ id: 'square', name: 'Square', width: 1080, height: 1080 }],
        themeModes: [{ id: 'dark', name: 'Dark', kind: 'dark', tokens: { '--sc-brand': 'var(--sc-ink)', '--sc-ink': '#123', '--sc-unused': '#456' } }],
        parameters: [{ kind: 'text', key: 'headline', label: 'Headline' }, { kind: 'text', key: 'unused', label: 'Unused' },
            { kind: 'color', key: 'accent', label: 'Accent', token: '--sc-brand', required: true, showWhen: 'showAccent' },
            { kind: 'boolean', key: 'showAccent', label: 'Show accent', defaultValue: true },
            { kind: 'mode', key: 'mode', label: 'Mode', defaultModeId: 'dark' }] });
    seed('template', template, encodeDesignPackageV1({ snapshot: JSON.stringify(template), assets: [image] }));
    const open = { ...makeWork('<p>Before</p>'), themeModes: [{ id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-ink': '#000' } }] };
    const target = await designActions[DESIGN_ACTION_IDS.create].run({ title: 'Receiving Work', work: open }, context) as {
        artifactId: string; revision: typeof revision;
    };
    const targetRef = ref(target.artifactId);

    const result = await designActions[DESIGN_ACTION_IDS.frame].run({ ref: targetRef, expectedRevision: target.revision,
        fromWork: { ref: ref('template') } }, context) as { frameIds: string[] };

    const reopened = await designActions[DESIGN_ACTION_IDS.read].run({ ref: targetRef }, context) as {
        work: unknown; revision: typeof revision;
    };
    const work = DesignWorkV1Schema.parse(reopened.work);
    const [cover, backCopy] = result.frameIds;
    expect(work.roots).toEqual(['frame', cover, backCopy]);
    expect(work.nodes[cover!]).toMatchObject({ kind: 'frame', title: 'Cover' });
    expect(work.parameters?.map(parameter => parameter.key)).toEqual(['headline', 'accent', 'showAccent', 'mode']);
    expect(designFillParameters(work).map(parameter => parameter.key)).toEqual(['headline', 'accent', 'showAccent', 'mode']);
    expect(work.parameters?.find(parameter => parameter.kind === 'mode')).toEqual({ kind: 'mode', key: 'mode', label: 'Mode' });
    // The receiving Work keeps its own tokens; only the missing ones the frames use arrive.
    expect(work.themeModes).toEqual([{ id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-ink': '#000', '--sc-brand': 'var(--sc-ink)' } }]);
    expect(work.frames[cover!]!.modeId).toBeUndefined();
    const size = work.viewports.find(viewport => viewport.id === work.frames[cover!]!.viewportId);
    expect(size).toMatchObject({ width: 1080, height: 1080 });
    expect(work.viewports.length).toBeGreaterThan(1);
    const links = (frameId: string) => Object.values(work.frames[frameId]!.layerTree.nodes)
        .flatMap(layer => layer.kind === 'element' && layer.attributes['data-design-target'] ? [layer.attributes['data-design-target']] : []);
    expect([links(cover!), links(backCopy!)]).toEqual([[backCopy], [cover]]);
    expect(decodeDesignPackageV1(rows.get(target.artifactId)!.bytes!).assets.get(image.assetId)?.bytes).toEqual(image.bytes);
    expect(readWork('template')).toEqual(template);

    const applied = await designActions[DESIGN_ACTION_IDS.templateApply].run({ ref: targetRef, revision: reopened.revision,
        title: 'Filled copied template', frameIds: [cover!], rows: [
            { values: { headline: 'Shown', showAccent: true, accent: '#ff00aa', mode: 'light' } },
            { values: { headline: 'Hidden', showAccent: false } },
        ] }, context) as { works: { ref: ReturnType<typeof ref>; frames: { frameId: string; rowIndex: number }[] }[] };
    const filled = await designActions[DESIGN_ACTION_IDS.read].run({ ref: applied.works[0]!.ref }, context) as { work: unknown };
    const filledWork = DesignWorkV1Schema.parse(filled.work);
    const [shown, hidden] = applied.works[0]!.frames.map(frame => filledWork.frames[frame.frameId]!);
    expect(shown!.styles['--sc-brand']).toBe('#ff00aa');
    expect(shown!.modeId).toBe('light');
    expect(hidden!.styles['--sc-brand']).toBeUndefined();
    expect(hidden!.modeId).toBeUndefined();
});

it.each([false, true])('copies only selected-frame fields and keeps a binding fillable after unlocking (locked=%s)', async locked => {
    const { seed, context } = setup();
    const source = makeWork('<h1 data-design-param="headline">Selected headline</h1>');
    const other = makeWork('<p data-design-param="unrelated">Other frame only</p>').frames.frame!;
    const template = DesignWorkV1Schema.parse({ ...source, roots: ['frame', 'other'],
        nodes: { ...source.nodes, other: { kind: 'frame', title: 'Unselected', children: [] } },
        frames: { ...source.frames, other: { ...other, frameId: 'other' } },
        parameters: [{ kind: 'text', key: 'headline', label: 'Headline', required: true },
            { kind: 'text', key: 'unrelated', label: 'Unrelated required field', required: true }] });
    seed('template', template);
    const beforeLockRead = await designActions[DESIGN_ACTION_IDS.read].run({ ref: ref('template') }, context) as { work: unknown; revision: typeof revision };
    const beforeLock = DesignWorkV1Schema.parse(beforeLockRead.work);
    const sourceHeadingId = Object.entries(beforeLock.frames.frame!.layerTree.nodes).find(([, layer]) => layer.kind === 'element' && layer.tag === 'h1')?.[0];
    if (!sourceHeadingId) throw new Error('Expected the source heading');
    if (locked) {
        await designActions[DESIGN_ACTION_IDS.edit].run({ ref: ref('template'), expectedRevision: beforeLockRead.revision,
            frameId: 'frame', expectedFrameRevision: beforeLock.frames.frame!.frameRevision,
            mutationId: 'lock-template-heading', operations: designLockEdits([sourceHeadingId], 'full') }, context);
    }
    const sourceRead = await designActions[DESIGN_ACTION_IDS.read].run({ ref: ref('template') }, context) as { work: unknown };
    const sourceWork = DesignWorkV1Schema.parse(sourceRead.work);
    expect(isDesignLayerEditLocked(designLayerLocks(sourceWork.frames.frame!.layerTree).get(sourceHeadingId), true)).toBe(locked);
    const target = await designActions[DESIGN_ACTION_IDS.create].run({ title: 'Receiving Work', work: makeWork('<p>Before</p>') }, context) as {
        artifactId: string; revision: typeof revision;
    };
    const targetRef = ref(target.artifactId);
    const copied = await designActions[DESIGN_ACTION_IDS.frame].run({ ref: targetRef, expectedRevision: target.revision,
        fromWork: { ref: ref('template'), frameIds: ['frame'] } }, context) as { frameIds: string[] };
    const reopened = await designActions[DESIGN_ACTION_IDS.read].run({ ref: targetRef }, context) as { work: unknown; revision: typeof revision };
    const work = DesignWorkV1Schema.parse(reopened.work);
    const frameId = copied.frameIds[0]!;
    const headingEntry = Object.entries(work.frames[frameId]!.layerTree.nodes).find(([, layer]) => layer.kind === 'element' && layer.tag === 'h1');
    const heading = headingEntry?.[1];
    if (!heading || heading.kind !== 'element') throw new Error('Expected the copied heading');
    expect(work.parameters?.find(parameter => parameter.key === 'headline')).toEqual({ kind: 'text', key: 'headline', label: 'Headline', required: true });
    expect(work.parameters?.map(parameter => parameter.key)).toEqual(['headline']);
    expect(heading.attributes['data-design-param']).toBe('headline');
    expect(isDesignLayerEditLocked(designLayerLocks(work.frames[frameId]!.layerTree).get(headingEntry![0]), true)).toBe(locked);
    expect(designFillParameters(work).map(parameter => parameter.key)).toEqual(locked ? [] : ['headline']);
    if (locked) {
        await designActions[DESIGN_ACTION_IDS.edit].run({ ref: targetRef, expectedRevision: reopened.revision,
            frameId, expectedFrameRevision: work.frames[frameId]!.frameRevision, mutationId: 'unlock-copied-heading', allowLocked: true,
            operations: designLockEdits([headingEntry![0]], null) }, context);
    }
    const ready = await designActions[DESIGN_ACTION_IDS.read].run({ ref: targetRef }, context) as { work: unknown; revision: typeof revision };
    expect(designFillParameters(DesignWorkV1Schema.parse(ready.work)).map(parameter => parameter.key)).toEqual(['headline']);
    const applied = await designActions[DESIGN_ACTION_IDS.templateApply].run({ ref: targetRef, revision: ready.revision,
        title: 'Filled selected template', frameIds: [frameId], rows: [{ values: { headline: 'Filled selected frame' } }] }, context) as {
        works: { ref: ReturnType<typeof ref>; frames: { frameId: string }[] }[];
    };
    const filled = await designActions[DESIGN_ACTION_IDS.read].run({ ref: applied.works[0]!.ref }, context) as { work: unknown };
    const filledWork = DesignWorkV1Schema.parse(filled.work);
    const filledFrame = filledWork.frames[applied.works[0]!.frames[0]!.frameId]!;
    expect(Object.values(filledFrame.layerTree.nodes).filter(layer => layer.kind === 'text').map(layer => layer.text))
        .toEqual(['Filled selected frame']);
});

it.each([
    { defaultValue: 'Template value' },
    { defaultValue: undefined },
    { defaultValue: 'Original default Ltd', suffix: ' Ltd' },
    { defaultValue: 'Original default', suffix: ' Ltd' },
    { defaultValue: 'Original default', rename: true },
])('reuses the last filled placement headline after a Library update (%j)', async ({ defaultValue, suffix, rename }) => {
    const { rows, seed, invoke, readWork, context } = setup();
    const block = {
        id: 'hero', title: 'Hero', revision: 1,
        parameters: [{ key: 'headline', kind: 'text', label: 'Headline', required: true, defaultValue: 'Original default' }],
        layerTree: importDesignHtml('<h1 data-design-param="headline">Original default</h1>'),
    };
    const source = makeWork('<p>Before</p>');
    source.viewports = [{ id: 'screen', name: 'Screen', width: 640, height: 480 }];
    source.themeModes = [{ id: 'light', name: 'Light', kind: 'light', tokens: {} }];
    seed('target', source);
    seed('system', { ...system, blocks: [block] });
    for (let index = 0; index < 2; index++) {
        await invoke(ids.insert, { ref: ref('target'), expectedRevision: rows.get('target')!.revision,
            frameId: 'frame', systemRef: ref('system'), blockId: block.id });
    }
    const key = readWork('target').parameters![0]!.key;
    async function fill(id: string, values: Record<string, string>) {
        const created = await designActions[DESIGN_ACTION_IDS.templateApply].run({
            ref: ref(id), revision: rows.get(id)!.revision, title: 'Filled hero', rows: [{ values }],
        }, context) as { works: { ref: { artifactId: string } }[] };
        return created.works[0]!.ref.artifactId;
    }
    const filledWork = readWork(await fill('target', { [key]: 'Personal' }));
    seed('saved', filledWork);
    if (rename) {
        const filledFrame = Object.values(filledWork.frames)[0]!;
        await designActions[DESIGN_ACTION_IDS.edit].run({ ref: ref('saved'), expectedRevision: rows.get('saved')!.revision,
            frameId: filledFrame.frameId, expectedFrameRevision: filledFrame.frameRevision, mutationId: 'rename-placement-headline',
            operations: [{ op: 'rename_parameter', from: key, to: 'localHeadline' }, {
                op: 'set_parameters', parameters: filledWork.parameters!.map(parameter => parameter.key === key
                    ? { ...parameter, key: 'localHeadline', label: 'My headline' } : parameter),
            }] }, context);
    }
    const saved = readWork('saved');
    const expected = 'Personal' + (suffix ?? '');
    const control = readWork(await fill('saved', {}));
    expect(serializeDesignMarkup(Object.values(control.frames)[0]!.layerTree)).toContain('>Personal</h1>');
    const layerTree = structuredClone(block.layerTree);
    const headline = layerTree.nodes[layerTree.roots[0]!]!;
    if (headline.kind !== 'element') throw new Error('Expected the headline');
    headline.styles.color = 'red';
    const authoredText = layerTree.nodes[headline.children[0]!]!;
    if (authoredText.kind !== 'text') throw new Error('Expected the authored text');
    if (suffix) authoredText.text += suffix;
    seed('system', { ...system, blocks: [{ ...block, revision: 2, layerTree,
        parameters: [{ ...block.parameters[0]!, label: 'Updated headline', defaultValue }] }] });
    const frame = Object.values(saved.frames)[0]!;
    const change = await invoke(ids.refresh, { ref: ref('saved'), expectedRevision: rows.get('saved')!.revision,
        placements: [{ frameId: frame.frameId, nodeId: frame.layerTree.roots[1]!, systemRef: ref('system') }] });
    expect(change).toMatchObject({ localChangesKept: 1, droppedSlots: [] });
    expect(serializeDesignMarkup(readWork('saved').frames[frame.frameId]!.layerTree)).toContain('>' + expected + '</h1>');

    const refilled = readWork(await fill('saved', {}));
    const html = serializeDesignMarkup(Object.values(refilled.frames)[0]!.layerTree);
    expect(html).toContain('>' + expected + '</h1>');
    expect(html).toContain('>Original default</h1>');
    expect(refilled.parameters![0]).toMatchObject({
        ...(rename ? { key: 'localHeadline', label: 'My headline' } : { label: 'Updated headline' }),
        defaultValue: expected,
    });

    const renderTarget = { ref: ref('saved'), revision: rows.get('saved')!.revision, frameId: frame.frameId,
        frameRevision: readWork('saved').frames[frame.frameId]!.frameRevision, viewportId: 'screen', modeId: 'light', filledValues: {} };
    const effects: DesignRenderEffects = {
        requesterAccountId: 'requester', signal: context.signal,
        async open() { return { artifact: { artifactId: 'saved', ...rows.get('saved')! } }; },
        async openRepo() { throw new Error('Artifact capture'); },
        async reverse() { throw new Error('Filled rendering uses the daemon'); },
        async render([input]) {
            if (!input) throw new Error('Expected the render request');
            if ('rasterExpression' in input) {
                expect(input.rasterExpression).toContain('>' + expected + '</h1>');
                return { ok: true, observations: [{ kind: 'screenshot', pngBase64: 'capture' }] };
            }
            expect(input.html).toContain('>' + expected + '</h1>');
            return { ok: true, observations: [{ kind: 'lint/geometry', nodes: [] }] };
        },
        async persist() {
            return { artifactRef: { ...ref('captured'), revision }, digest: 'a'.repeat(64), byteSize: 64, mime: 'image/png' };
        },
    };
    await expect(runDesignRenderAction(DESIGN_ACTION_IDS.lint, renderTarget, effects)).resolves.toMatchObject({ placement: 'daemon' });
    await expect(runDesignRenderAction(DESIGN_ACTION_IDS.screenshot, renderTarget, effects)).resolves.toMatchObject({ placement: 'daemon' });

    const { frames } = change as { frames: { frameId: string; inverse: Parameters<typeof editDesignWorkLayers>[2] }[] };
    await designActions[DESIGN_ACTION_IDS.edit].run({ ref: ref('saved'), expectedRevision: rows.get('saved')!.revision,
        mutationId: 'undo-saved-headline-update', edits: frames.map(({ frameId, inverse }) => ({ frameId, operations: inverse })) }, context);
    expect(readWork('saved').parameters).toEqual(saved.parameters);
});

it('keeps the next Fill of an untouched Bulk slide independent of its sibling edit', async () => {
    const { rows, seed, invoke, readWork, context } = setup();
    const { planDesignPlacementParameterEdit, projectDesignPlacementParameters } = await import('../artifacts/designParameters.js');
    const originalCaption = 'Original headline';
    seed('system', { ...system, blocks: [{ id: 'hero', title: 'Hero', revision: 1,
        parameters: [{ key: 'headline', kind: 'text', label: 'Headline', required: true, defaultValue: originalCaption }],
        layerTree: importDesignHtml('<h1 data-design-param="headline">Original headline</h1>'),
    }] });
    await invoke(ids.insert, { ref: ref('target'), expectedRevision: revision,
        frameId: 'frame', systemRef: ref('system'), blockId: 'hero' });
    const key = readWork('target').parameters![0]!.key;
    const created = await designActions[DESIGN_ACTION_IDS.templateApply].run({
        ref: ref('target'), revision: rows.get('target')!.revision, title: 'Bulk headlines', output: 'single-work',
        rows: [{ values: { [key]: 'Personal' } }, { values: { [key]: originalCaption } }],
    }, context) as { works: { ref: { artifactId: string }; frames: { frameId: string }[] }[] };
    const [bulk] = created.works;
    const [first, second] = bulk!.frames.map(frame => frame.frameId);
    // Keep the grouped result at a distinct Artifact ID when the storage fixture creates the next copy.
    const bulkId = 'bulk';
    seed(bulkId, readWork(bulk!.ref.artifactId));
    const fillSlide = async (frameId: string) => {
        const filled = await designActions[DESIGN_ACTION_IDS.templateApply].run({
            ref: ref(bulkId), revision: rows.get(bulkId)!.revision, frameIds: [frameId], title: 'Fill slide', rows: [{ values: {} }],
        }, context) as { works: { ref: { artifactId: string }; frames: { frameId: string }[] }[] };
        const [copy] = filled.works;
        return serializeDesignMarkup(readWork(copy!.ref.artifactId).frames[copy!.frames[0]!.frameId]!.layerTree);
    };
    expect(await fillSlide(second!)).toContain('>Original headline</h1>');

    const before = readWork(bulkId);
    const rootId = before.frames[first!]!.layerTree.roots[1]!;
    const [field] = projectDesignPlacementParameters(before, first!, rootId);
    const { operations } = planDesignPlacementParameterEdit(before, first!, rootId, field!.parameter.key, 'Edited headline');
    const change = await designActions[DESIGN_ACTION_IDS.edit].run({
        ref: ref(bulkId), expectedRevision: rows.get(bulkId)!.revision, mutationId: 'edit-first-slide',
        frameId: first!, expectedFrameRevision: before.frames[first!]!.frameRevision, operations,
    }, context) as { result: { inverse: Parameters<typeof editDesignWorkLayers>[2] } };
    expect(serializeDesignMarkup(readWork(bulkId).frames[second!]!.layerTree)).toContain('>Original headline</h1>');
    expect(await fillSlide(second!)).toContain('>Original headline</h1>');
    expect(await fillSlide(first!)).toContain('>Edited headline</h1>');

    await designActions[DESIGN_ACTION_IDS.edit].run({
        ref: ref(bulkId), expectedRevision: rows.get(bulkId)!.revision, mutationId: 'undo-first-slide-edit',
        frameId: first!, expectedFrameRevision: readWork(bulkId).frames[first!]!.frameRevision, operations: change.result.inverse,
    }, context);
    expect(await fillSlide(first!)).toContain('>Personal</h1>');
    expect(await fillSlide(second!)).toContain('>Original headline</h1>');
});

it.each(['reset', 'replacement'] as const)('keeps a visibility %s through another Fill and Undo', async operation => {
    const { rows, seed, invoke, readWork, context } = setup();
    const { planDesignPlacementParameterEdit, planDesignPlacementParameterReset } = await import('../artifacts/designParameters.js');
    seed('system', { ...system, blocks: [{ id: 'hero', title: 'Hero', revision: 1,
        parameters: [
            { key: 'visible', kind: 'boolean', label: 'Show heading', defaultValue: true },
            { key: 'caption', kind: 'text', label: 'Caption', defaultValue: 'Caption' },
        ],
        layerTree: importDesignHtml('<article><h1 data-design-param="visible" style="display:grid">Heading</h1><p data-design-param="caption">Caption</p></article>'),
    }] });
    await invoke(ids.insert, { ref: ref('target'), expectedRevision: revision,
        frameId: 'frame', systemRef: ref('system'), blockId: 'hero' });
    const [visibility, caption] = readWork('target').parameters!;
    const fill = async (artifactId: string, values: Record<string, boolean | string>) => {
        const result = await designActions[DESIGN_ACTION_IDS.templateApply].run({
            ref: ref(artifactId), revision: rows.get(artifactId)!.revision, title: 'Fill visibility', rows: [{ values }],
        }, context) as { works: { ref: { artifactId: string } }[] };
        return readWork(result.works[0]!.ref.artifactId);
    };
    const hidden = await fill('target', { [visibility!.key]: false, [caption!.key]: 'Personal caption' });
    const filledId = 'filled-visibility';
    seed(filledId, hidden);
    const readHeading = (work: ReturnType<typeof readWork>) =>
        Object.values(Object.values(work.frames)[0]!.layerTree.nodes).find(layer => layer.kind === 'element' && layer.tag === 'h1');
    expect(readHeading(await fill(filledId, {}))).toMatchObject({ styles: { display: 'none' } });
    const [frame] = Object.values(readWork(filledId).frames);
    const rootId = frame!.layerTree.roots[1]!;
    const plan = operation === 'reset'
        ? planDesignPlacementParameterReset(readWork(filledId), frame!.frameId, rootId, visibility!.key)
        : planDesignPlacementParameterEdit(readWork(filledId), frame!.frameId, rootId, visibility!.key, true);
    const change = await designActions[DESIGN_ACTION_IDS.edit].run({
        ref: ref(filledId), expectedRevision: rows.get(filledId)!.revision, mutationId: 'show-filled-heading',
        frameId: frame!.frameId, expectedFrameRevision: frame!.frameRevision, operations: plan.operations,
    }, context) as { result: { inverse: Parameters<typeof editDesignWorkLayers>[2] } };
    expect(readHeading(readWork(filledId))).toMatchObject({ styles: { display: 'grid' } });
    const refilled = await fill(filledId, {});
    expect(readHeading(refilled)).toMatchObject({ styles: { display: 'grid' } });
    expect(serializeDesignMarkup(Object.values(refilled.frames)[0]!.layerTree)).toContain('>Personal caption</p>');

    await designActions[DESIGN_ACTION_IDS.edit].run({
        ref: ref(filledId), expectedRevision: rows.get(filledId)!.revision, mutationId: 'undo-show-filled-heading',
        frameId: frame!.frameId, expectedFrameRevision: readWork(filledId).frames[frame!.frameId]!.frameRevision, operations: change.result.inverse,
    }, context);
    expect(readHeading(await fill(filledId, {}))).toMatchObject({ styles: { display: 'none' } });
});

it.each(['library', 'work', 'same picture'] as const)('keeps packaged image bytes and credit through a Library transfer (%s)', async collision => {
    const { rows, seed, invoke, readWork, context } = setup();
    const { planDesignPlacementParameterEdit, planDesignPlacementParameterReset } = await import('../artifacts/designParameters.js');
    const { designMediaCreditParts, writeDesignCopiedMediaAttribution } = await import('../artifacts/designUnsplashPhoto.js');
    const sourceAsset = { ...image, assetId: 'cover' };
    const otherAsset = { assetId: 'cover', mime: 'image/gif', bytes: Uint8Array.of(71, 73, 70, 56, 57, 97) };
    const source = makeWork('<article><img alt="Library cover" data-design-param="photo"></article>', sourceAsset.assetId);
    source.parameters = [{ key: 'photo', label: 'Cover', kind: 'image', defaultAssetId: sourceAsset.assetId }];
    const sourceFrame = source.frames.frame!;
    const sourceImage = Object.values(sourceFrame.layerTree.nodes).find(layer => layer.kind === 'element' && layer.tag === 'img');
    if (sourceImage?.kind !== 'element') throw new Error('Expected the source image');
    Object.assign(sourceImage.attributes, writeDesignCopiedMediaAttribution({
        credit: { text: 'Ada', url: 'https://example.com/ada' }, rights: { label: 'CC BY 4.0' },
    }, sourceAsset.assetId));
    seed('source', source, encodeDesignPackageV1({ snapshot: JSON.stringify(source), assets: [sourceAsset] }));
    if (collision === 'library' || collision === 'same picture') {
        const asset = collision === 'library' ? otherAsset : sourceAsset;
        const library = { ...system, assets: [asset.assetId] };
        seed('system', library, encodeDesignPackageV1({ snapshot: JSON.stringify(library), assets: [asset] }));
    }
    await invoke(ids.put, { ref: ref('system'), expectedRevision: revision, blockId: 'hero', title: 'Hero',
        fromWork: { ref: ref('source'), frameId: 'frame', nodeId: sourceFrame.layerTree.roots[0]! },
    });
    const libraryRow = rows.get('system')!;
    const library = decodeDesignPackageV1(libraryRow.bytes!);
    const savedBlock = decodeDesignSystemContent(libraryRow.body, libraryRow.bytes).blocks![0]!;
    const libraryImage = Object.values(savedBlock.layerTree.nodes).find(layer => layer.kind === 'element' && layer.tag === 'img');
    if (libraryImage?.kind !== 'element' || !libraryImage.assetId) throw new Error('Expected the saved Library image');
    expect(library.assets.get(libraryImage.assetId)?.bytes).toEqual(sourceAsset.bytes);
    if (collision === 'library') expect(library.assets.get(otherAsset.assetId)?.bytes).toEqual(otherAsset.bytes);
    if (collision === 'same picture') expect(library.assets.size).toBe(1);

    if (collision === 'work') {
        const destination = makeWork('<img alt="Existing picture">', otherAsset.assetId);
        seed('target', destination, encodeDesignPackageV1({ snapshot: JSON.stringify(destination), assets: [otherAsset] }));
    }
    const destination = { ref: ref('target'), frameId: 'frame', systemRef: ref('system') };
    await invoke(ids.insert, { ...destination, expectedRevision: rows.get('target')!.revision, blockId: 'hero' });
    await invoke(ids.insertImage, {
        ...destination, expectedRevision: rows.get('target')!.revision, assetId: libraryImage.assetId, alt: 'Standalone cover',
    });
    const assertImage = (title: string, asset: typeof sourceAsset, credited: boolean) => {
        const layer = Object.values(readWork('target').frames.frame!.layerTree.nodes)
            .find(layer => layer.kind === 'element' && layer.tag === 'img' && layer.attributes.alt === title);
        if (layer?.kind !== 'element' || !layer.assetId) throw new Error('Expected the reopened image');
        const media = decodeDesignPackageV1(rows.get('target')!.bytes!);
        expect(media.assets.get(layer.assetId)).toMatchObject({ bytes: asset.bytes, mime: asset.mime });
        const credit = designMediaCreditParts(layer);
        if (credited) expect(credit).toContainEqual({ text: 'Ada', href: 'https://example.com/ada' });
        else expect(credit).toEqual([]);
        return layer.assetId;
    };
    const placed = assertImage('Library cover', sourceAsset, true);
    const reopened = readWork('target');
    const [photo] = reopened.parameters!;
    expect(photo).toMatchObject({ defaultAssetId: placed });
    expect(assertImage('Standalone cover', sourceAsset, true)).toBe(placed);
    expect(serializeDesignMarkup(reopened.frames.frame!.layerTree, { assets: decodeDesignPackageV1(rows.get('target')!.bytes!).assets })).toContain('<figcaption>');
    if (collision !== 'work') return;
    expect(assertImage('Existing picture', otherAsset, false)).toBe(otherAsset.assetId);
    const rootId = reopened.frames.frame!.layerTree.roots[1]!;
    const edit = (mutationId: string, operations: Parameters<typeof editDesignWorkLayers>[2]) =>
        designActions[DESIGN_ACTION_IDS.edit].run({
            ref: ref('target'), expectedRevision: rows.get('target')!.revision, frameId: 'frame',
            expectedFrameRevision: readWork('target').frames.frame!.frameRevision, mutationId, operations,
        }, context);
    const media = decodeDesignPackageV1(rows.get('target')!.bytes!);
    const replacement = planDesignPlacementParameterEdit(reopened, 'frame', rootId, photo!.key,
        { kind: 'asset', assetId: otherAsset.assetId }, media);
    await edit('replace-library-picture', replacement.operations);
    assertImage('Library cover', otherAsset, false);
    const reset = planDesignPlacementParameterReset(readWork('target'), 'frame', rootId, photo!.key);
    const changed = await edit('reset-library-picture', reset.operations) as { result: { inverse: Parameters<typeof editDesignWorkLayers>[2] } };
    expect(assertImage('Library cover', sourceAsset, true)).toBe(placed);
    await edit('undo-reset-library-picture', changed.result.inverse);
    assertImage('Library cover', otherAsset, false);
});
