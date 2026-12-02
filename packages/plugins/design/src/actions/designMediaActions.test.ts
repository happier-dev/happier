import { describe, expect, it, vi } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';

import { createDesignPackageAssetV1, decodeDesignPackageV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { designActions } from './designActions.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { addDesignPackageMedia, designMediaActions } from './designMediaActions.js';

describe('Design media mutation', () => {
    it.each(['session', 'checkout'] as const)('imports %s images and Google Fonts through the registered Actions and duplicates the resulting Work', async source => {
        const artifactId = 'source-work';
        const signal = new AbortController().signal;
        const header = { kind: 'design_work.v1', title: 'Source' };
        let revision = { headerVersion: 1, bodyVersion: 1 };
        const inline = JSON.stringify({ v: 1, kind: header.kind, roots: [], nodes: {}, frames: {}, viewports: [], themeModes: [], assets: [] });
        const image = Uint8Array.of(137, 80, 78, 71);
        const checkout = { projectKey: 'project', workspace: { serverId: 'home', workspaceId: 'checkout',
            machineId: 'machine', rootPath: '/private/Studio' } };
        const font = Uint8Array.of(119, 79, 70, 50, 1);
        const fontUrl = 'https://fonts.gstatic.com/s/example/latin.woff2';
        let bytes: Uint8Array | undefined;
        let copied: Uint8Array | undefined;
        const context = {
            signal, accountScope: { serverId: 'home', accountId: 'account' },
            services: {
                fs: { readFile: async () => {
                    if (source !== 'session') throw new Error('Filesystem root is unavailable');
                    return image;
                } },
                worktreeEnvironment: { async readFiles(selection: unknown) {
                    expect(selection).toEqual({ ...checkout, paths: ['/private/Studio/image.png'] });
                    return [image];
                } },
                http: { request: async ({ url }: { url: string }) => ({ status: 200, body: url === fontUrl ? font : new TextEncoder()
                    .encode(`@font-face { font-family: 'Example'; src: url(${fontUrl}) format('woff2'); }`) }) },
                // This boundary receives the same Action DTO and local binary carrier as the host.
                actions: { async execute(action: string, value: unknown, options?: { artifactBinaryTransfer?: NonNullable<
                    import('@happier-dev/plugin-sdk/actions').ActionExecutionOptions['artifactBinaryTransfer']> }) {
                    if (action === 'artifact.get') {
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
            path: source === 'checkout' ? '/private/Studio/image.png' : 'image.png', mime: 'image/png',
            ...(source === 'checkout' ? { checkout } : {}) }, daemon);
        await designMediaActions[DESIGN_ACTION_IDS.fontsAdd].run({ artifactId, expectedRevision: revision, family: 'Example' }, daemon);
        const duplicate = await designActions[DESIGN_ACTION_IDS.duplicate].run({
            ref: { artifactId, serverId: 'home' }, title: 'Copy',
        }, context as unknown as PluginAccountActionContext);
        expect(duplicate).toMatchObject({ artifactId: expect.not.stringMatching(/^source-work$/) });
        const retained = decodeDesignPackageV1(copied!);
        expect([...retained.assets.values()].map(asset => asset.bytes)).toEqual([image, font]);
        expect(retained.fontFaces).toEqual([{ assetId: createDesignPackageAssetV1('font/woff2', font).assetId, family: 'Example' }]);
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
});
