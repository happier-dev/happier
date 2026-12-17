import { expect, it } from 'vitest';
import type { ActionExecutionOptions, PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/plugin-sdk/resources';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createPricingWork } from '../testkit/pricingWork.js';
import { designActions } from './designActions.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { designPanelResultActions } from './designPanelResultActions.js';
import { createDesignPackageAssetV1, decodeDesignPackageV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { decodeDesignWorkContent } from '../artifacts/decodeDesignWorkContent.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';

it.each(['image', 'font', 'font-token', 'both', 'neither', 'missing'] as const)('saves and reopens only the %s media referenced by the variant', async kind => {
    const image = createDesignPackageAssetV1('image/png', Uint8Array.of(137, 80, 78, 71));
    const font = createDesignPackageAssetV1('font/woff2', Uint8Array.of(119, 79, 70, 50));
    const unused = createDesignPackageAssetV1('image/png', Uint8Array.of(1, 2, 3));
    const seed = createPricingWork();
    delete seed.breakpoints;
    seed.assets = [image.assetId, font.assetId, unused.assetId];
    seed.themeModes = seed.themeModes.map(mode => ({ ...mode, tokens: { ...mode.tokens, '--sc-panel-font': '"Brand Face"' } }));
    const face = { assetId: font.assetId, family: 'Brand Face' };
    const bytes = encodeDesignPackageV1({ snapshot: JSON.stringify(seed), assets: [image, font, unused], fontFaces: [face] });
    const blob = (content: Uint8Array) => ({ mime: DESIGN_PACKAGE_MIME_V1, blobId: '4bf041e4-0b2f-4c8f-a821-869172e606fd',
        sha256: computeSha256HexDigest(content), sizeBytes: content.length });
    const revision = { headerVersion: 1, bodyVersion: 2 };
    const ref = { serverId: 'home', artifactId: 'seed' };
    const frameId = Object.keys(seed.frames)[0]!;
    const wantsImage = kind === 'image' || kind === 'both' || kind === 'missing';
    const wantsFont = kind === 'font' || kind === 'font-token' || kind === 'both';
    const expectedIds = [...(wantsImage ? [image.assetId] : []), ...(wantsFont ? [font.assetId] : [])];
    const reads: unknown[] = [];
    let saved: { body: unknown; header: Record<string, unknown>; bytes?: Uint8Array } | undefined;
    const context = {
        accountScope: { serverId: 'home', accountId: 'requester' }, signal: new AbortController().signal,
        services: { storage: { account: { kv: { async get() {
            return { value: { breakpoints: [390], alwaysIncludePersonalBreakpoints: true } };
        } } } }, actions: { async execute(id: string, value: unknown, options?: ActionExecutionOptions) {
            if (id === 'projects.sources.read') return { ok: true, source: { id: 'brand-source', designBreakpoints: [1024] } };
            if (id === 'artifact.get') {
                const read = ArtifactActionInputSchemasV1['artifact.get'].parse(value);
                reads.push(read);
                options?.artifactBinaryTransfer?.opened?.('seed', bytes);
                return { artifact: { artifactId: 'seed', revision, header: { kind: seed.kind, projectKey: 'brand-project', projectSourceId: 'brand-source' }, body: blob(bytes) } };
            }
            expect(id).toBe('artifact.create');
            const create = ArtifactActionInputSchemasV1['artifact.create'].parse(value);
            const uploaded = 'uploadHandle' in create ? options?.artifactBinaryTransfer?.consume?.(create)?.bytes : undefined;
            saved = { header: create.header, body: uploaded ? blob(uploaded) : 'body' in create ? create.body : undefined,
                ...(uploaded ? { bytes: uploaded } : {}) };
            return { artifactId: 'variant', revision };
        } } },
    } as unknown as PluginAccountActionContext;
    const family = kind === 'font-token' ? 'var(--sc-panel-font)' : '&quot;Brand Face&quot;';
    const html = `<section${wantsFont ? ` style="font-family: ${family}"` : ''}>Hello${wantsImage ? `<img data-design-asset-id="${kind === 'missing' ? 'missing-asset' : image.assetId}">` : ''}</section>`;
    const seedResult = await designActions[DESIGN_ACTION_IDS.read].run({ ref, revision }, context);
    expect(seedResult).toMatchObject({ breakpoints: [1024, 390],
        breakpointProjection: { breakpoints: [1024], personalBreakpoints: [390] } });
    reads.length = 0;
    const pending = designPanelResultActions[DESIGN_ACTION_IDS.panelSaveVariant].run({ title: 'Variant', html,
        target: { ref, revision, frames: [{ frameId, frameRevision: seed.frames[frameId]!.frameRevision }] },
        seed: seedResult,
    }, context);
    if (kind === 'missing') {
        await expect(pending).rejects.toMatchObject({ code: 'design_invalid_snapshot' } satisfies Partial<PluginError>);
        expect(saved).toBeUndefined();
        return;
    }
    await expect(pending).resolves.toMatchObject({ variant: { artifactId: 'variant', revision } });
    expect(reads).toEqual(expectedIds.length ? [{ artifactId: ref.artifactId, revision }] : []);
    if (!saved) throw new Error('Expected the saved variant');
    const reopened = decodeDesignWorkContent(saved, saved.bytes);
    expect([...reopened.work.assets].sort()).toEqual(expectedIds.sort());
    expect(reopened.media?.fontFaces ?? []).toEqual(wantsFont ? [face] : []);
    expect(reopened.work.breakpoints).toEqual([1024]);
    expect(saved.header).toMatchObject({ projectKey: 'brand-project', projectSourceId: 'brand-source' });
    if (wantsImage) expect(Object.values(reopened.work.frames.variant!.layerTree.nodes))
        .toContainEqual(expect.objectContaining({ kind: 'element', tag: 'img', assetId: image.assetId }));
    if (saved.bytes) {
        const packed = decodeDesignPackageV1(saved.bytes);
        expect([...packed.assets.keys()].sort()).toEqual(expectedIds.sort());
    }
    expect(DesignWorkV1Schema.parse(reopened.work)).toEqual(reopened.work);
});
