import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { computeSha256HexDigest, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { describeApprovalRequestFields, projectTargetActionApprovalInput, resolveTargetActionConfirmationPresentation } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { ArtifactActionInputSchemasV1, writeZipEntriesV1 } from '@happier-dev/plugin-sdk/resources';

import { commitGuardedFileReplace } from '../../../../../apps/cli/src/rpc/handlers/fileSystem/commitGuardedFileReplace';
import { readDesignAssetImportSelectionV1 } from '../artifacts/designAssetImportFiles.js';
import { createDesignPackageAssetV1, decodeDesignPackageV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { decodeDesignRepoManifest, encodeDesignRepoManifest } from '../artifacts/designRepoFormat.js';
import { designActions, emptyWork } from './designActions.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { addDesignPackageMedia, designMediaActions } from './designMediaActions.js';
import { openDesignRepoWork } from './designRepoWork.js';

function writeTarGzipEntries(entries: readonly Readonly<{
    path: string;
    bytes: Uint8Array;
    type?: 'L' | 'x';
    prefix?: string;
}>[]): Uint8Array {
    const encoder = new TextEncoder();
    const chunks: Uint8Array[] = [];
    for (const entry of entries) {
        const header = new Uint8Array(512);
        const field = (offset: number, value: string) => header.set(encoder.encode(value), offset);
        field(0, entry.path);
        field(100, '0000644\0');
        field(124, `${entry.bytes.length.toString(8).padStart(11, '0')}\0`);
        field(148, '        ');
        field(156, entry.type ?? '0');
        field(257, 'ustar\0');
        field(263, '00');
        if (entry.prefix) field(345, entry.prefix);
        field(148, `${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `);
        const content = new Uint8Array(Math.ceil(entry.bytes.length / 512) * 512);
        content.set(entry.bytes);
        chunks.push(header, content);
    }
    chunks.push(new Uint8Array(1024));
    return gzipSync(Buffer.concat(chunks));
}

it('asks about a new picture with its Design and its kind, never with its bytes', () => {
    const action = designMediaActions[DESIGN_ACTION_IDS.assetsAdd];
    const asks = (input: Record<string, unknown>) => {
        const asked = resolveTargetActionConfirmationPresentation(action.confirmation, projectTargetActionApprovalInput(input, [])!)!;
        return describeApprovalRequestFields({ kind: 'plugin_target_action', input, secretInputPaths: [], inputFields: asked.inputFields }).rows
            .filter(row => row.kind === 'value' && !row.technical);
    };
    const picture = { mime: 'image/png', data: 'iVBORw0KGgo=' };
    expect(asks({ ref: { kind: 'artifact', serverId: 'home', artifactId: 'home-page' }, expectedRevision: { bodyVersion: 1 }, ...picture })).toEqual([
        expect.objectContaining({ title: 'Design', reference: { kind: 'artifact', id: 'home-page' } }),
        expect.objectContaining({ title: 'Image', value: 'PNG' }),
    ]);
    const repo = asks({ ref: { kind: 'repo', machineId: 'machine', workspaceId: 'workspace', path: 'designs/home' }, ...picture });
    expect(JSON.stringify(repo)).toContain('designs/home');
    expect(JSON.stringify(repo)).not.toContain(picture.data);
    // Like every other change to one Design, it can be allowed on that Design alone.
    expect(action.approvalScope).toEqual({ kind: 'artifact', field: 'ref' });
});

describe('Design archive import', () => {
    it.each(['L', 'x'] as const)('uses the full archive entry name from the %s header', async type => {
        const encoder = new TextEncoder();
        const longPath = `package/${'a'.repeat(100)}-caf\u00e9.svg`;
        const svg = encoder.encode('<svg xmlns="http://www.w3.org/2000/svg"><path/></svg>');
        const gif = encoder.encode('GIF89a');
        const paxPath = ` path=${longPath}\n`;
        const paxLength = encoder.encode(paxPath).length + 3; // This fixture's record length has three digits.
        const bytes = writeTarGzipEntries([
            { path: type === 'L' ? '././@LongLink' : 'PaxHeader', type, bytes: encoder.encode(type === 'L'
                ? `${longPath}\0` : `14 comment=é\n${paxLength}${paxPath}`) },
            { path: longPath.slice(0, 100), bytes: svg },
            { path: 'mark.gif', prefix: 'package/images', bytes: gif },
        ]);
        const result = await readDesignAssetImportSelectionV1([{ filename: 'media.tgz', mime: 'application/gzip', bytes }]);
        expect(result.files).toEqual([
            { path: longPath, bytes: svg, mime: 'image/svg+xml', source: 'archive' },
            { path: 'package/images/mark.gif', bytes: gif, mime: 'image/gif', source: 'archive' },
        ]);
    });
});

describe('Design media mutation', () => {
    const teamOwner = { kind: 'team', teamId: 'design-team' } as const;

    it.each(['work', 'images'] as const)('creates a Team Design from %s with one write to the selected owner', async (source) => {
        const title = 'Team Design';
        const image = new TextEncoder().encode('GIF89a');
        const execute = vi.fn(async (action: string, value: unknown, options?: import('@happier-dev/plugin-sdk/actions').ActionExecutionOptions) => {
            if (action !== 'artifact.create') throw new Error(`Unexpected Action: ${action}`);
            const created = ArtifactActionInputSchemasV1['artifact.create'].parse(value);
            expect(created.owner).toEqual(teamOwner);
            expect(created.header).toEqual({ kind: 'design_work.v1', title });
            if (source === 'work') {
                if (!('body' in created)) throw new Error('Missing Design snapshot');
                expect(JSON.parse(created.body)).toEqual(emptyWork);
            } else {
                if (!('uploadHandle' in created)) throw new Error('Missing Design upload');
                const uploaded = options?.artifactBinaryTransfer?.consume?.({ ...created, expectedRevision: undefined });
                if (!uploaded) throw new Error('Missing staged Design bytes');
                const design = decodeDesignPackageV1(uploaded.bytes);
                const imageId = createDesignPackageAssetV1('image/gif', image).assetId;
                expect(JSON.parse(design.snapshot)).toMatchObject({ assets: [imageId] });
                expect(design.assets.get(imageId)?.bytes).toEqual(image);
            }
            return { artifactId: created.artifactId ?? 'new-design', revision: { headerVersion: 1, bodyVersion: 1 } };
        });
        const context = { signal: new AbortController().signal, accountScope: { serverId: 'home', accountId: 'designer' },
            services: { actions: { execute } } } as unknown as PluginAccountActionContext;
        const input = source === 'work' ? { work: emptyWork } : { images: [{ data: btoa('GIF89a'), mime: 'image/gif', label: 'Logo' }] };
        await expect(designActions[DESIGN_ACTION_IDS.create].run({ title, owner: teamOwner, ...input }, context))
            .resolves.toMatchObject({ artifactId: expect.any(String), revision: { headerVersion: 1, bodyVersion: 1 } });
        expect(execute.mock.calls.map(([id]) => id)).toEqual(['artifact.create']);
    });

    it.each([
        { kind: 'design_work.v1', target: 'personal', access: 'view' },
        { kind: 'design_system.v1', target: 'personal', access: 'view' },
        { kind: 'design_work.v1', target: 'personal', access: 'owner' },
        { kind: 'design_work.v1', target: 'team', access: 'owner' },
        { kind: 'design_system.v1', target: 'team', access: 'owner' },
        { kind: 'design_work.v1', target: 'default', access: 'owner' },
        { kind: 'design_work.v1', target: 'default', access: 'view' },
        { kind: 'design_work.v1', target: 'default', access: 'owner', lostProject: true },
    ] as const)('copies a pinned $kind and its media to $target with $access source access', async ({ kind, target, access, ...rest }) => {
        const lostProject = 'lostProject' in rest;
        const artifactId = 'original';
        const revision = { headerVersion: 3, bodyVersion: 4 };
        const asset = createDesignPackageAssetV1('image/gif', new TextEncoder().encode('GIF89a'));
        const system = { v: 1, kind, designMarkdown: '# Shared Design System', tokenModes: [], provenance: [], specimens: [], assets: [asset.assetId] };
        const snapshot = kind === 'design_work.v1' ? { ...emptyWork, assets: [asset.assetId] } : system;
        const project = { projectKey: 'owners-project', projectSourceId: 'owners-source' };
        const header = { kind, title: 'Shared' };
        const title = 'Design copy';
        const bytes = encodeDesignPackageV1({ snapshot: JSON.stringify(snapshot), assets: [asset] });
        const execute = vi.fn(async (action: string, value: unknown, options?: { artifactBinaryTransfer?:
            NonNullable<import('@happier-dev/plugin-sdk/actions').ActionExecutionOptions['artifactBinaryTransfer']> }) => {
            if (action === 'artifact.get') {
                expect(value).toEqual({ artifactId, revision });
                options?.artifactBinaryTransfer?.opened?.(artifactId, bytes);
                return { artifact: { artifactId, header, provenance: project, revision, access, body: {
                    mime: DESIGN_PACKAGE_MIME_V1, blobId: 'f99bbb17-f144-49b6-9aa3-f7d8f490a0cf',
                    sizeBytes: bytes.length, sha256: computeSha256HexDigest(bytes),
                } } };
            }
            if (action === 'artifact.create') {
                const destination = ArtifactActionInputSchemasV1['artifact.create'].parse(value);
                if (!('uploadHandle' in destination) || !destination.uploadHandle || !destination.artifactId) throw new Error('Missing copy upload');
                expect(destination.artifactId).not.toBe(artifactId);
                expect(destination.owner).toEqual(target === 'team' ? teamOwner : undefined);
                expect(destination.header).toEqual({ kind, title });
                expect(destination.filing).toEqual(target === 'default' && access === 'owner' && !lostProject ? project : undefined);
                const copied = options?.artifactBinaryTransfer?.consume?.({ artifactId: destination.artifactId,
                    uploadHandle: destination.uploadHandle, expectedRevision: undefined });
                const opened = decodeDesignPackageV1(copied!.bytes);
                expect(JSON.parse(opened.snapshot)).toEqual(snapshot);
                expect(opened.assets.get(asset.assetId)?.bytes).toEqual(asset.bytes);
                return { artifactId: destination.artifactId, revision: { headerVersion: 1, bodyVersion: 1 } };
            }
            if (action === 'projects.sources.read') {
                expect(value).toEqual({ serverId: 'home', sourceId: 'owners-source' });
                return lostProject ? { ok: false, error: 'source_unavailable' } : { ok: true, source: { id: 'owners-source' } };
            }
            throw new Error(`Unexpected Action: ${action}`);
        });
        const context = { signal: new AbortController().signal, accountScope: { serverId: 'home', accountId: 'viewer' },
            services: { actions: { execute } } } as unknown as PluginAccountActionContext;
        const action = designActions[DESIGN_ACTION_IDS.duplicate];
        const input = { ref: { serverId: 'home', artifactId }, revision, title,
            ...(target === 'team' ? { owner: teamOwner } : target === 'personal' ? { destination: 'personal' } : {}) };
        await expect(action.run({ ...input, ref: { ...input.ref, serverId: 'other-home' } }, context))
            .rejects.toMatchObject({ code: 'design_content_unavailable' });
        expect(execute).not.toHaveBeenCalled();
        const result = await action.run(input, context);
        expect(result).toMatchObject({ artifactId: expect.any(String), revision: { headerVersion: 1, bodyVersion: 1 } });
        expect(execute.mock.calls.map(([id]) => id)).toEqual(['artifact.get',
            ...(target === 'default' && access === 'owner' ? ['projects.sources.read'] : []), 'artifact.create']);
    });

    it('saves uploaded media into the selected repo Work and refuses a caller basis that has since changed', async () => {
        const action = designMediaActions[DESIGN_ACTION_IDS.assetsAdd];
        const ref = { kind: 'repo', workspaceId: 'site', machineId: 'laptop', path: '.happier/designs/launch/work.json' };
        const root = await mkdtemp(join(tmpdir(), 'happier-design-media-'));
        try {
            const manifestPath = join(root, ref.path);
            await mkdir(dirname(manifestPath), { recursive: true });
            const { roots, nodes, viewports, themeModes, frames } = emptyWork;
            const original = encodeDesignRepoManifest({ v: 1, title: 'Launch', roots, nodes, viewports, themeModes, frames, assets: {}, fontFaces: [] });
            await writeFile(manifestPath, original);
            const port = {
                async listDirectory(path: string) {
                    return (await readdir(join(root, path), { withFileTypes: true })).flatMap(entry => entry.isFile()
                        ? [{ name: entry.name, kind: 'file' as const }] : []);
                },
                async readFiles(paths: readonly string[]) {
                    return Promise.all(paths.map(path => readFile(join(root, path)).catch((error: NodeJS.ErrnoException) => {
                        if (error.code === 'ENOENT') return undefined;
                        throw error;
                    })));
                },
                async replaceFile({ path, bytes, expectedHash }: {
                    path: string; bytes: Uint8Array; expectedHash: Parameters<typeof commitGuardedFileReplace>[0]['expectation'];
                }) {
                    return commitGuardedFileReplace({ destPath: join(root, path), expectation: expectedHash, source: { kind: 'bytes', bytes } });
                },
            };
            const signal = new AbortController().signal;
            const admitCheckout = vi.fn(async (selection: unknown) => {
                expect(selection).toMatchObject({ workspaceId: ref.workspaceId, machineId: ref.machineId });
                return port;
            });
            const daemon = {
                signal, services: { worktreeEnvironment: { admitCheckout } },
            } as unknown as PluginInvocationContext;
            const context = {
                signal, accountScope: { serverId: 'home', accountId: 'account' },
                services: { actions: { async execute(target: { localId: typeof DESIGN_ACTION_IDS.repoRead | typeof DESIGN_ACTION_IDS.repoSave },
                    value: JsonValue, options: { machineId: string }) {
                    expect(options.machineId).toBe(ref.machineId);
                    const { designRepoActions } = await import('./designRepoActions.js');
                    return designRepoActions[target.localId].run(value, daemon);
                } } },
            } as unknown as PluginAccountActionContext;
            const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
            const asset = createDesignPackageAssetV1('image/png', png);
            const input = { ref, repoSaveBasis: { manifestHash: computeSha256HexDigest(original), files: {} },
                mime: 'image/png', data: btoa(String.fromCharCode(...png)) };
            const result = await action.run(input, context);
            expect(admitCheckout.mock.calls).toEqual([[{
                workspaceId: ref.workspaceId, machineId: ref.machineId, access: 'write',
            }]]);
            const published = await readFile(manifestPath);
            const { assets } = decodeDesignRepoManifest(published).value;
            expect(result).toMatchObject({ assetIds: [asset.assetId], repoSaveBasis: { manifestHash: computeSha256HexDigest(published) } });
            expect(result).not.toHaveProperty('work');
            expect(await readFile(join(dirname(manifestPath), assets[asset.assetId]!.file))).toEqual(Buffer.from(png));
            await expect(action.run({ ...input, data: btoa(String.fromCharCode(...png, 1)) }, context))
                .rejects.toMatchObject({ code: 'version_mismatch' });
            expect(await readFile(manifestPath)).toEqual(published);

            const mediaFolder = 'icons';
            await mkdir(join(root, mediaFolder));
            await writeFile(join(root, mediaFolder, 'stamp.gif'), 'GIF89a');
            const gif = createDesignPackageAssetV1('image/gif', new TextEncoder().encode('GIF89a'));
            admitCheckout.mockClear();
            await designMediaActions[DESIGN_ACTION_IDS.assetsImport].run({ ref,
                repoSaveBasis: { manifestHash: computeSha256HexDigest(published), files: { [assets[asset.assetId]!.file]: computeSha256HexDigest(png) } },
                source: { kind: 'repo-folder', workspaceId: ref.workspaceId, machineId: ref.machineId, path: mediaFolder },
            }, daemon);
            expect(admitCheckout.mock.calls).toEqual([[{ workspaceId: ref.workspaceId, machineId: ref.machineId, access: 'write' }]]);
            const imported = decodeDesignRepoManifest(await readFile(manifestPath)).value.assets;
            expect(imported[asset.assetId]).toEqual(assets[asset.assetId]);
            expect(await readFile(join(dirname(manifestPath), imported[gif.assetId]!.file))).toEqual(Buffer.from(gif.bytes));
        } finally {
            await rm(root, { force: true, recursive: true });
        }
    });

    it.each((['folder', 'selected file', 'ZIP'] as const).flatMap(sourceKind =>
        (['editable', 'keep-original'] as const).map(svgMode => ({ sourceKind, svgMode })),
    ))('reports SVG conversion and stores the requested bytes for $sourceKind ($svgMode)', async ({ sourceKind, svgMode }) => {
        const signal = new AbortController().signal;
        const artifactId = 'import-work';
        const revision = { headerVersion: 1, bodyVersion: 1 };
        const header = { kind: 'design_work.v1', title: 'Imported' };
        const snapshot = JSON.stringify({ v: 1, kind: header.kind, roots: [], nodes: {}, frames: {}, viewports: [], themeModes: [], assets: [] });
        const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
        const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0L1 1"/><text><textPath>Fixture label</textPath></text></svg>');
        const source = { kind: 'repo-folder', workspaceId: 'selected-checkout', machineId: 'selected-machine', path: 'media/icons', svgMode };
        const readFiles = vi.fn(async () => [png, svg]);
        const listDirectory = vi.fn(async () => [
            { name: 'mark.PNG', kind: 'file' }, { name: 'logo.svg', kind: 'file' },
            { name: 'README.md', kind: 'file' }, { name: 'nested', kind: 'directory' },
        ]);
        const admitCheckout = vi.fn(async () => ({ readFiles, listDirectory }));
        const svgPath = 'media/icons/logo.svg';
        const bytes = sourceKind === 'ZIP' ? await writeZipEntriesV1([
            { path: 'media/icons/mark.PNG', bytes: png }, { path: svgPath, bytes: svg },
        ]) : svg;
        let retained: Uint8Array | undefined;
        const context = {
            signal, accountScope: { serverId: 'home', accountId: 'installed-account' },
            services: {
                fs: { readFile: async () => bytes },
                worktreeEnvironment: { admitCheckout },
                actions: { async execute(id: string, value: unknown, options?: { artifactBinaryTransfer?: NonNullable<
                    import('@happier-dev/plugin-sdk/actions').ActionExecutionOptions['artifactBinaryTransfer']> }) {
                    if (id === 'artifact.get') return { artifact: { artifactId, revision, header, access: 'owner', body: snapshot } };
                    if (id !== 'artifact.update') throw new Error(`Unexpected Action: ${id}`);
                    const destination = ArtifactActionInputSchemasV1['artifact.update'].parse(value);
                    if (!('uploadHandle' in destination)) throw new Error('Artifact update lost the binary handle');
                    retained = options?.artifactBinaryTransfer?.consume?.(destination)?.bytes;
                    return { artifactId, revision: { headerVersion: 1, bodyVersion: 2 } };
                } },
            },
        } as unknown as PluginInvocationContext;

        const request = { artifactId, expectedRevision: revision, ...(sourceKind === 'folder'
            ? { source }
            : { path: sourceKind === 'ZIP' ? 'media.zip' : svgPath,
                mime: sourceKind === 'ZIP' ? 'application/zip' : 'image/svg+xml', svgMode }) };
        const result = await designMediaActions[DESIGN_ACTION_IDS.assetsImport].run(request, context);
        if (sourceKind === 'folder') {
            expect(admitCheckout.mock.calls).toEqual([[{ workspaceId: source.workspaceId, machineId: source.machineId, access: 'read' }]]);
            expect(listDirectory.mock.calls).toEqual([[source.path]]);
            expect(readFiles.mock.calls).toEqual([[['media/icons/mark.PNG', svgPath]]]);
        }
        const saved = decodeDesignPackageV1(retained!);
        expect(JSON.parse(saved.snapshot).assets).toEqual(result.assetIds);
        const assets = [...saved.assets.values()];
        expect(assets.map(({ mime }) => mime)).toEqual(sourceKind === 'selected file' ? ['image/svg+xml'] : ['image/png', 'image/svg+xml']);
        if (sourceKind !== 'selected file') expect(assets[0]?.bytes).toEqual(png);
        const converted = assets.at(-1)?.bytes;
        if (svgMode === 'editable') {
            expect(new TextDecoder().decode(converted)).not.toContain('Fixture label');
            expect(result).toMatchObject({ diagnostics: [{ path: svgPath,
                code: 'svg_feature_dropped', message: 'Unsupported element <textPath>.' }] });
        } else {
            expect(converted).toEqual(svg);
            expect(result).not.toHaveProperty('diagnostics');
        }

        if (sourceKind === 'folder') {
            const denial = Object.assign(new Error('Checkout access denied'), { code: 'access_denied' });
            admitCheckout.mockRejectedValueOnce(denial);
            await expect(designMediaActions[DESIGN_ACTION_IDS.assetsImport].run(request, context)).rejects.toBe(denial);
            expect(listDirectory).toHaveBeenCalledTimes(1);
        }
    });

    it.each(['session', 'checkout', 'zip', 'iconify', 'npm', 'linked system'] as const)(
        'imports %s media through the registered Actions and duplicates the resulting Work', async source => {
        const artifactId = 'source-work';
        const signal = new AbortController().signal;
        const header = { kind: 'design_work.v1', title: 'Source' };
        let revision = { headerVersion: 1, bodyVersion: 1 };
        const inline = JSON.stringify({ v: 1, kind: header.kind, roots: [], nodes: {}, frames: {}, viewports: [], themeModes: [], assets: [] });
        const image = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
        const checkout = { projectKey: 'project', workspace: { serverId: 'home', workspaceId: 'checkout',
            machineId: 'machine', rootPath: '/private/Studio' } };
        const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>bad()</script><path d="M0 0L1 1"/></svg>');
        const iconify = new TextEncoder().encode(JSON.stringify({ prefix: 'sample', icons: { mark: { body: '<path d="M0 0L1 1"/>' } } }));
        const iconifySvg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M0 0L1 1"/></svg>');
        const zip = source === 'zip' ? await writeZipEntriesV1([
            { path: 'media/image.png', bytes: image },
            { path: 'media/mark.svg', bytes: svg },
            { path: 'README.md', bytes: new Uint8Array() },
        ]) : undefined;
        const npm = source === 'npm' ? writeTarGzipEntries([
            { path: 'package/logo.png', bytes: image },
            { path: 'package/icons.json', bytes: iconify },
            { path: 'package/info.json', bytes: new TextEncoder().encode('{"name":"Sample icon pack"}') },
            { path: 'package/index.js', bytes: new TextEncoder().encode('throw new Error("package code must not run")') },
        ]) : undefined;
        const font = Uint8Array.of(119, 79, 70, 50, 1);
        const fontUrl = 'https://fonts.gstatic.com/s/example/latin.woff2';
        const fromSystem = source === 'linked system';
        const system = { artifactId: 'brand-kit', revision: { headerVersion: 3, bodyVersion: 9 } };
        const packageFont = createDesignPackageAssetV1('font/woff2', font);
        const otherFont = createDesignPackageAssetV1('font/woff2', Uint8Array.of(119, 79, 70, 50, 2));
        const faces = [
            { assetId: packageFont.assetId, family: 'Example', weight: '400' },
            { assetId: packageFont.assetId, family: 'Example', weight: '700' },
        ];
        const brandPackage = encodeDesignPackageV1({
            snapshot: JSON.stringify({ v: 1, kind: 'design_system.v1', designMarkdown: '', tokenModes: [],
                provenance: [], specimens: [], assets: [packageFont.assetId, otherFont.assetId] }),
            assets: [packageFont, otherFont], fontFaces: [...faces, { assetId: otherFont.assetId, family: 'Other' }],
        });
        let bytes: Uint8Array | undefined;
        let copied: Uint8Array | undefined;
        const context = {
            signal, accountScope: { serverId: 'home', accountId: 'account' },
            services: {
                fs: { readFile: async () => {
                    if (zip) return zip;
                    if (npm) return npm;
                    if (source === 'iconify') return iconify;
                    if (source !== 'session' && !fromSystem) throw new Error('Filesystem root is unavailable');
                    return image;
                } },
                worktreeEnvironment: { async readFiles(selection: unknown) {
                    expect(selection).toEqual({ ...checkout, paths: ['/private/Studio/image.png'] });
                    return [image];
                } },
                http: { request: async ({ url }: { url: string }) => {
                    if (fromSystem) throw new Error('This family is already in the brand kit');
                    return { status: 200, body: url === fontUrl ? font : new TextEncoder()
                        .encode(`@font-face { font-family: 'Example'; src: url(${fontUrl}) format('woff2'); }`) };
                } },
                // This boundary receives the same Action DTO and local binary carrier as the host.
                actions: { async execute(action: string, value: unknown, options?: { artifactBinaryTransfer?: NonNullable<
                    import('@happier-dev/plugin-sdk/actions').ActionExecutionOptions['artifactBinaryTransfer']> }) {
                    if (action === 'artifact.get') {
                        if ((value as { artifactId: string }).artifactId === system.artifactId) {
                            expect(value).toEqual(system);
                            options?.artifactBinaryTransfer?.opened?.(system.artifactId, brandPackage);
                            return { artifact: { ...system, header: { kind: 'design_system.v1' }, access: 'view', body: {
                                blobId: '00000000-0000-4000-8000-000000000001', mime: DESIGN_PACKAGE_MIME_V1,
                                sizeBytes: brandPackage.byteLength, sha256: computeSha256HexDigest(brandPackage),
                            } } };
                        }
                        if (bytes) options?.artifactBinaryTransfer?.opened?.(artifactId, bytes);
                        return { artifact: { artifactId, header, revision, access: 'owner', body: bytes ? { mime: DESIGN_PACKAGE_MIME_V1 } : inline } };
                    }
                    if (action === 'artifact.update') {
                        const destination = ArtifactActionInputSchemasV1['artifact.update'].parse(value);
                        if (!('uploadHandle' in destination)) throw new Error('Artifact update lost the binary handle');
                        expect(destination.expectedRevision).toEqual(revision);
                        const packageBody = options?.artifactBinaryTransfer?.consume?.(destination);
                        expect(packageBody?.mime).toBe(DESIGN_PACKAGE_MIME_V1);
                        bytes = packageBody?.bytes;
                        revision = { ...revision, bodyVersion: revision.bodyVersion + 1 };
                        return { artifactId, revision };
                    }
                    if (action === 'artifact.create') {
                        const destination = ArtifactActionInputSchemasV1['artifact.create'].parse(value);
                        if (!('uploadHandle' in destination) || typeof destination.uploadHandle !== 'string' || !destination.artifactId) {
                            throw new Error('Artifact copy lost the binary handle');
                        }
                        copied = options?.artifactBinaryTransfer?.consume?.({
                            artifactId: destination.artifactId, uploadHandle: destination.uploadHandle,
                            expectedRevision: undefined,
                        })?.bytes;
                        return { artifactId: destination.artifactId };
                    }
                    throw new Error(`Unexpected Action: ${action}`);
                } },
            },
        };
        const daemon = context as unknown as PluginInvocationContext;
        await designMediaActions[DESIGN_ACTION_IDS.assetsImport].run({ artifactId, expectedRevision: revision,
            path: source === 'checkout' ? '/private/Studio/image.png'
                : zip ? 'assets.zip' : npm ? 'sample-icons-1.0.0.tgz' : source === 'iconify' ? 'sample.json' : 'image.png',
            mime: zip ? 'application/zip' : npm ? 'application/gzip' : source === 'iconify' ? 'application/json' : 'image/png',
            ...((zip || npm || source === 'iconify') ? { svgMode: 'keep-original' } : {}),
            ...(source === 'checkout' ? { checkout } : {}) }, daemon);
        await designMediaActions[DESIGN_ACTION_IDS.fontsAdd].run({ artifactId, expectedRevision: revision, family: 'Example', ...(fromSystem ? { system } : {}) }, daemon);
        const duplicate = await designActions[DESIGN_ACTION_IDS.duplicate].run({
            ref: { artifactId, serverId: 'home' }, title: 'Copy',
        }, context as unknown as PluginAccountActionContext);
        expect(duplicate).toMatchObject({ artifactId: expect.not.stringMatching(/^source-work$/) });
        const retained = decodeDesignPackageV1(copied!);
        const imported = zip ? [image, svg] : npm ? [image, iconifySvg] : source === 'iconify' ? [iconifySvg] : [image];
        expect([...retained.assets.values()].map(asset => asset.bytes)).toEqual([...imported, font]);
        expect(retained.fontFaces).toEqual(fromSystem ? faces : [{ assetId: packageFont.assetId, family: 'Example' }]);
    });

    it('rejects a directly selected raster with a mismatched signature before saving', async () => {
        const artifactId = 'invalid-import';
        const revision = { headerVersion: 1, bodyVersion: 1 };
        const update = vi.fn();
        const refusal = Object.assign(new Error('Path escaped its root'), { code: 'plugin_fs_path_denied' });
        const readFile = vi.fn(async ({ relativePath }: { relativePath: string }) => {
            if (relativePath === '../outside.png') throw refusal;
            return new TextEncoder().encode('not a png');
        });
        const context = {
            signal: new AbortController().signal,
            accountScope: { serverId: 'home', accountId: 'account' },
            services: {
                fs: { readFile },
                actions: { async execute(action: string) {
                    if (action === 'artifact.get') {
                        return { artifact: { artifactId, revision, access: 'owner', header: { kind: 'design_work.v1', title: 'Invalid' },
                            body: JSON.stringify({ v: 1, kind: 'design_work.v1', roots: [], nodes: {}, frames: {}, viewports: [], themeModes: [], assets: [] }) } };
                    }
                    if (action === 'artifact.update') update();
                    throw new Error(`Unexpected Action: ${action}`);
                } },
            },
        } as unknown as PluginInvocationContext;

        await expect(designMediaActions[DESIGN_ACTION_IDS.assetsImport].run({ artifactId, expectedRevision: revision,
            path: 'wrong.png', mime: 'image/png' }, context)).rejects.toMatchObject({ code: 'design_package_invalid' });
        expect(readFile).toHaveBeenCalledWith({ root: 'workspace', relativePath: 'wrong.png' }, { signal: context.signal });
        await expect(designMediaActions[DESIGN_ACTION_IDS.assetsImport].run({ artifactId, expectedRevision: revision,
            path: '../outside.png', mime: 'image/png' }, context)).rejects.toBe(refusal);
        expect(update).not.toHaveBeenCalled();
    });

    it.each([
        ['image/png', btoa(String.fromCharCode(137, 80, 78, 71, 13, 10, 26, 10, 1))],
        ['image/gif', btoa('GIF89a')],
        ['image/svg+xml', btoa('<svg onload="bad()"><script>bad()</script><path d="M0 0L1 1"/></svg>')],
    ])('stores a valid %s through the Studio image Action', async (mime, data) => {
        const action = designMediaActions[DESIGN_ACTION_IDS.assetsAdd];
        // The same own-Account declaration as `layers/edit`, which the host admits without a prompt on a mounted press.
        const edit = designActions[DESIGN_ACTION_IDS.edit];
        expect(action.execution).toEqual(edit.execution);
        expect(action.confirmationWhen).toEqual({ presentUserUi: false });
        expect(action.confirmation).toBeDefined();
        expect(action.dangerLevel).toBe('writesRemote');

        const header = { kind: 'design_work.v1', title: 'Studio' };
        const work = { v: 1, kind: header.kind, roots: [], nodes: {}, frames: {}, viewports: [], themeModes: [], assets: [] };
        let revision = { headerVersion: 1, bodyVersion: 3 };
        let saved: Uint8Array | undefined;
        const context = {
            signal: new AbortController().signal, accountScope: { serverId: 'home', accountId: 'account' },
            services: { actions: { async execute(id: string, value: unknown, options?: { artifactBinaryTransfer?: NonNullable<
                import('@happier-dev/plugin-sdk/actions').ActionExecutionOptions['artifactBinaryTransfer']> }) {
                if (id === 'artifact.get') return { artifact: { artifactId: 'work', header, revision, access: 'owner', body: JSON.stringify(work) } };
                if (id !== 'artifact.update') throw new Error(`Unexpected Action: ${id}`);
                const destination = ArtifactActionInputSchemasV1['artifact.update'].parse(value);
                if (!('uploadHandle' in destination)) throw new Error('Artifact update lost the binary handle');
                saved = options?.artifactBinaryTransfer?.consume?.(destination)?.bytes;
                revision = { ...revision, bodyVersion: revision.bodyVersion + 1 };
                return { artifactId: 'work', revision };
            } } },
        } as unknown as PluginAccountActionContext;
        const input = { ref: { serverId: 'home', artifactId: 'work' }, expectedRevision: revision, mime, data };
        const result = await action.run(input, context);
        expect(result).toMatchObject({ revision: { headerVersion: 1, bodyVersion: 4 } });
        const retained = decodeDesignPackageV1(saved!);
        const [asset] = retained.assets.values();
        expect(asset?.mime).toBe(mime);
        if (mime === 'image/svg+xml') {
            const sanitized = new TextDecoder().decode(asset?.bytes);
            expect(sanitized).toContain('<svg xmlns="http://www.w3.org/2000/svg">');
            expect(sanitized).toContain('d="M0 0L1 1"');
            expect(sanitized).not.toMatch(/script|onload|bad\(\)/u);
        } else {
            expect(asset?.bytes).toEqual(Uint8Array.from(atob(data), byte => byte.charCodeAt(0)));
        }
        expect(JSON.parse(retained.snapshot).assets).toEqual([asset?.assetId]);
        // A stale basis and a file that is not the image it claims are refused before anything is saved.
        await expect(action.run({ ...input, expectedRevision: { headerVersion: 1, bodyVersion: 3 } }, context))
            .rejects.toMatchObject({ code: 'version_mismatch' });
        await expect(action.run({ ...input, expectedRevision: revision, data: btoa('not a png') }, context)).rejects.toThrow();
        expect(revision.bodyVersion).toBe(4);
    });

    it('saves one revision-bound package and keeps existing font data when importing an image', async () => {
        const font = createDesignPackageAssetV1('font/woff2', Uint8Array.of(0x77, 0x4f, 0x46, 0x32, 0));
        const image = createDesignPackageAssetV1('image/png', Uint8Array.of(1, 2, 3));
        const face = { assetId: font.assetId, family: 'Example' };
        const work = { v: 1, kind: 'design_work.v1', roots: [], nodes: {}, frames: {}, viewports: [], themeModes: [], assets: [font.assetId] };
        const bytes = encodeDesignPackageV1({ snapshot: JSON.stringify(work), assets: [font], fontFaces: [face] });
        const revision = { headerVersion: 2, bodyVersion: 4 };
        const save = vi.fn(async (_bytes: Uint8Array) => ({ artifactId: 'draft', revision: { headerVersion: 2, bodyVersion: 5 } }));
        const result = await addDesignPackageMedia({
            snapshot: decodeDesignPackageV1(bytes), revision, expectedRevision: revision,
            acquire: async () => ({ assets: [image], faces: [] }), save,
        });
        expect(result).toEqual({ artifactId: 'draft', revision: { headerVersion: 2, bodyVersion: 5 }, assetIds: [image.assetId] });
        expect(save).toHaveBeenCalledTimes(1);
        const retained = decodeDesignPackageV1(save.mock.calls[0]![0]);
        expect(retained.assets).toEqual(new Map([[font.assetId, font], [image.assetId, image]]));
        expect(retained.fontFaces).toEqual([face]);
        expect(JSON.parse(retained.snapshot)).toEqual({ ...work, assets: [font.assetId, image.assetId] });
    });

    it('preserves repoSaveBasis.systemFiles during daemon media import on a DESIGN.md-bound repo Work', async () => {
        const ref = { kind: 'repo' as const, workspaceId: 'site', machineId: 'laptop', path: '.happier/designs/bound/work.json' };
        const root = await mkdtemp(join(tmpdir(), 'happier-design-bound-media-'));
        try {
            const manifestPath = join(root, ref.path);
            await mkdir(dirname(manifestPath), { recursive: true });
            await writeFile(join(root, 'DESIGN.md'), '# Bound System\n');
            const { roots, nodes, viewports, themeModes, frames } = emptyWork;
            const original = encodeDesignRepoManifest({
                v: 1, title: 'Bound', roots, nodes, viewports, themeModes, frames, assets: {}, fontFaces: [],
                designSystemRef: { kind: 'repo', designMdPath: 'DESIGN.md' },
            });
            await writeFile(manifestPath, original);
            await mkdir(join(root, 'icons'));
            await writeFile(join(root, 'icons', 'badge.gif'), 'GIF89a');
            const port = {
                async listDirectory(path: string) {
                    return (await readdir(join(root, path), { withFileTypes: true })).flatMap(entry => entry.isFile()
                        ? [{ name: entry.name, kind: 'file' as const }] : []);
                },
                async readFiles(paths: readonly string[]) {
                    return Promise.all(paths.map(path => readFile(join(root, path)).catch((error: NodeJS.ErrnoException) => {
                        if (error.code === 'ENOENT') return undefined;
                        throw error;
                    })));
                },
                async replaceFile({ path, bytes, expectedHash }: {
                    path: string; bytes: Uint8Array; expectedHash: Parameters<typeof commitGuardedFileReplace>[0]['expectation'];
                }) {
                    return commitGuardedFileReplace({ destPath: join(root, path), expectation: expectedHash, source: { kind: 'bytes', bytes } });
                },
            };
            const opened = await openDesignRepoWork(port, ref);
            expect(opened.repoSaveBasis.systemFiles).toBeDefined();

            const daemon = {
                signal: new AbortController().signal,
                services: { worktreeEnvironment: { admitCheckout: async () => port } },
            } as unknown as PluginInvocationContext;

            const result = await designMediaActions[DESIGN_ACTION_IDS.assetsImport].run({
                ref,
                repoSaveBasis: opened.repoSaveBasis,
                source: { kind: 'repo-folder', workspaceId: ref.workspaceId, machineId: ref.machineId, path: 'icons' },
            }, daemon);
            expect(result.assetIds).toHaveLength(1);

            // A genuinely changed DESIGN.md must still fail with version_mismatch.
            const reopened = await openDesignRepoWork(port, ref);
            await writeFile(join(root, 'DESIGN.md'), '# Modified externally\n');
            await expect(designMediaActions[DESIGN_ACTION_IDS.assetsImport].run({
                ref,
                repoSaveBasis: reopened.repoSaveBasis,
                source: { kind: 'repo-folder', workspaceId: ref.workspaceId, machineId: ref.machineId, path: 'icons' },
            }, daemon)).rejects.toMatchObject({ code: 'version_mismatch', details: { file: 'DESIGN.md' } });
        } finally {
            await rm(root, { force: true, recursive: true });
        }
    });
});
