import { DESIGN_UNSPLASH_PHOTO_ATTRIBUTE, designMediaAttributionPatch, designMediaCreditParts, readDesignUnsplashPhoto, writeDesignCopiedMediaAttribution, writeDesignUnsplashPhoto } from '../artifacts/designUnsplashPhoto.js';
import { expect, it, vi } from 'vitest';
import type { JsonValue, LocalInferenceService, PluginActionOperationContextV1 } from '@happier-dev/plugin-sdk';
import type { ActionExecutionOptions, ActionsService } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/plugin-sdk/resources';

import { createDesignPackageAssetV1, decodeDesignPackageV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { placeDesignBlock } from '../artifacts/designBlocks.js';
import { serializeDesignMarkup } from '../artifacts/designCode.js';
import { applyDesignParameters, planDesignPlacementParameterReset } from '../artifacts/designParameters.js';
import { DesignWorkV1Schema, editDesignWorkLayers, prepareDesignWorkAssetReplacement } from '../artifacts/designWorkV1.js';
import { activate, activateAccount, manifest } from '../manifest.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';

const ref = { serverId: 'home', artifactId: 'work' };
const accountScope = { serverId: ref.serverId, accountId: 'requester' };
const baseRevision = { headerVersion: 1, bodyVersion: 5 };
const original = createDesignPackageAssetV1('image/png', Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64'));
const cutout = createDesignPackageAssetV1('image/png', Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DQAAAEgQGALFXOsAAAAABJRU5ErkJggg==', 'base64'));
const request = { ref, expectedRevision: baseRevision, frameId: 'frame', nodeId: 'subject' };

async function fixture(
    run: LocalInferenceService['run'] = vi.fn(async () => ({ image: { mimeType: 'image/png' as const, bytes: cutout.bytes } })),
    access: 'owner' | 'edit' | 'comment' | 'view' = 'owner',
    operation?: PluginActionOperationContextV1,
    coveringLock?: 'full' | 'content',
    unsplash = false,
    libraryPlacement = false,
) {
    const work = DesignWorkV1Schema.parse({
        v: 1, kind: 'design_work.v1', roots: ['frame'],
        nodes: { frame: { kind: 'frame', title: 'Preview', children: [] } },
        frames: { frame: { frameId: 'frame', frameRevision: 5, styles: {}, stylesheet: '',
            layerTree: {
                roots: [coveringLock ? 'group' : 'subject'],
                nodes: {
                    ...(coveringLock ? { group: {
                        kind: 'element', namespace: 'html', tag: 'div', children: ['subject'],
                        attributes: { 'data-design-lock': coveringLock }, styles: {},
                    } } : {}),
                    subject: {
                        kind: 'element', namespace: 'html', tag: 'img', children: [],
                        attributes: { alt: 'Subject', 'data-design-param': 'hero', 'data-design-binding': 'campaign.artwork',
                            ...(unsplash ? { [DESIGN_UNSPLASH_PHOTO_ATTRIBUTE]: writeDesignUnsplashPhoto({
                                imageUrl: 'https://images.unsplash.com/original',
                                credit: { text: 'Ada', url: 'https://unsplash.com/@ada', providerUrl: 'https://unsplash.com/' },
                            }, original.assetId) } : {
                                'data-design-credit': 'Ada', 'data-design-rights': 'CC-BY 4.0', 'data-design-credit-asset': original.assetId,
                            }), },
                        styles: { 'object-fit': 'cover', 'object-position': '25% 80%', filter: 'contrast(1.2)' }, assetId: original.assetId,
                    },
                },
            } } },
        viewports: [], themeModes: [], assets: [original.assetId],
    });
    if (libraryPlacement) {
        const frame = work.frames.frame!;
        const placed = placeDesignBlock({
            id: 'hero', title: 'Hero', revision: 1, layerTree: frame.layerTree,
            parameters: [{ key: 'hero', kind: 'image', label: 'Picture', defaultAssetId: original.assetId }],
        }, 'system', id => id);
        frame.layerTree = placed.layerTree;
        work.parameters = placed.parameters;
    }
    const header = { kind: work.kind, title: 'Preview' };
    let revision = baseRevision;
    let bytes = encodeDesignPackageV1({ snapshot: JSON.stringify(work), assets: [original] });
    const writes: Uint8Array[] = [];
    const homes: { action: 'artifact.get' | 'artifact.update'; serverId: string | undefined }[] = [];
    const actions = {
        async execute(id: string, value: unknown, options?: ActionExecutionOptions) {
            if (id === 'artifact.get' || id === 'artifact.update') {
                const serverId = options?.artifactBinaryTransfer?.expectedHomeServerId;
                homes.push({ action: id, serverId });
                if (serverId !== undefined && serverId !== ref.serverId) {
                    throw new PluginError({ code: 'server_scope_mismatch' });
                }
            }
            if (id === 'artifact.get') {
                const { artifactId } = ArtifactActionInputSchemasV1[id].parse(value);
                expect(artifactId).toBe(ref.artifactId);
                options?.artifactBinaryTransfer?.opened?.(artifactId, bytes);
                return { artifact: { artifactId, header, revision, access, body: { mime: DESIGN_PACKAGE_MIME_V1 } } };
            }
            if (id === 'artifact.update') {
                const input = ArtifactActionInputSchemasV1[id].parse(value);
                if (!('uploadHandle' in input)) throw new Error('Artifact update lost its local binary transfer');
                if (input.expectedRevision.bodyVersion !== revision.bodyVersion) {
                    throw new PluginError({ code: 'version_mismatch' });
                }
                const transfer = options?.artifactBinaryTransfer?.consume?.(input);
                if (!transfer || transfer.mime !== DESIGN_PACKAGE_MIME_V1) throw new Error('Artifact binary package is unavailable');
                bytes = transfer.bytes;
                writes.push(bytes);
                revision = { ...revision, bodyVersion: revision.bodyVersion + 1 };
                return { artifactId: input.artifactId, revision };
            }
            throw new Error(`Unexpected Artifact Action ${id}`);
        },
    } as ActionsService;
    const localInference = { run, async status() { throw new Error('Remove background should run without a separate status call'); } };
    const kit = await createPluginTestkit({
        manifest,
        module: {
            activate: operation === undefined ? activate : api => activate({
                ...api,
                actions: {
                    ...api.actions,
                    register: (id, handler, options) => api.actions.register(id, (input, context) =>
                        handler(input, { ...context, operation }), options),
                },
            }),
            activateAccount,
        },
        services: { actions, localInference },
    });
    return { kit, run, writes, homes, work };
}

it('registers a daemon Action that saves the cutout and restores the original with its inverse edit', async () => {
    const update = vi.fn();
    const infer = vi.fn<LocalInferenceService['run']>(async (_input, options) => {
        options?.onProgress?.({ phase: 'needs_runtime' });
        options?.onProgress?.({ phase: 'needs_runtime', current: 64, total: 128 });
        options?.onProgress?.({ phase: 'needs_download', current: 50 });
        options?.onProgress?.({ phase: 'needs_download', modelName: 'BiRefNet General' });
        options?.onProgress?.({ phase: 'needs_download', modelName: 'BiRefNet General', current: 50, total: 100 });
        options?.onProgress?.({ phase: 'needs_download', modelName: 'BiRefNet General', current: 100, total: 100 });
        return { image: { mimeType: 'image/png', bytes: cutout.bytes } };
    });
    const { kit, run, writes, homes } = await fixture(infer, 'owner', { update });
    try {
        const reply = await kit.invokeAction(DESIGN_ACTION_IDS.assetsRemoveBackground, request, { requesterAccount: accountScope, surface: 'ui' });
        const inverse = expect.arrayContaining([{ op: 'set_asset', nodeId: 'subject', assetId: original.assetId }]);
        expect(reply).toMatchObject({ revision: { headerVersion: 1, bodyVersion: 6 }, frameRevision: 6, result: { inverse } });
        expect(update.mock.calls.map(([progress]) => progress)).toEqual([
            { phase: 'needs_runtime', label: expect.stringMatching(/runtime/i) },
            { current: 64, total: 128, label: expect.stringMatching(/runtime/i) },
            { phase: 'needs_download', label: expect.stringMatching(/model/i) },
            { phase: 'needs_download', label: expect.stringContaining('BiRefNet General') },
            { current: 50, total: 100, label: expect.stringContaining('BiRefNet General') },
            { phase: 'removing', label: expect.not.stringMatching(/download/i) },
        ]);
        expect(run).toHaveBeenCalledOnce();
        expect(run).toHaveBeenCalledWith({ task: 'background-removal', input: {
            image: { mimeType: original.mime, bytes: new Uint8Array(original.bytes) },
        } }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
        expect(homes).toEqual([
            { action: 'artifact.get', serverId: ref.serverId },
            { action: 'artifact.get', serverId: ref.serverId },
            { action: 'artifact.update', serverId: ref.serverId },
        ]);
        expect(writes).toHaveLength(1);
        const packed = decodeDesignPackageV1(writes[0]!);
        expect(packed.assets.get(original.assetId)?.bytes).toEqual(new Uint8Array(original.bytes));
        expect(packed.assets.get(cutout.assetId)?.bytes).toEqual(new Uint8Array(cutout.bytes));
        expect(JSON.parse(packed.snapshot).frames.frame.layerTree.nodes.subject).toMatchObject({
            assetId: cutout.assetId,
            attributes: { alt: 'Subject', 'data-design-param': 'hero', 'data-design-binding': 'campaign.artwork', 'data-design-credit-asset': cutout.assetId },
            styles: { 'object-fit': 'cover', 'object-position': '25% 80%', filter: 'contrast(1.2)' },
        });

        const committed = reply as { revision: typeof baseRevision; frameRevision: number; result: { inverse: JsonValue } };
        const undone = await kit.invokeAction(DESIGN_ACTION_IDS.edit, {
            ref, expectedRevision: committed.revision, expectedFrameRevision: committed.frameRevision,
            frameId: 'frame', mutationId: 'undo-cutout', operations: committed.result.inverse,
        }, { accountScope, surface: 'ui' });
        expect(writes).toHaveLength(2);
        const restored = decodeDesignPackageV1(writes[1]!);
        expect(JSON.parse(restored.snapshot).frames.frame.layerTree.nodes.subject.assetId).toBe(original.assetId);
        const saved = JSON.parse(packed.snapshot).frames.frame.layerTree.nodes.subject;
        expect(JSON.parse(restored.snapshot).frames.frame.layerTree.nodes.subject).toEqual({
            ...saved, assetId: original.assetId, attributes: { ...saved.attributes, 'data-design-credit-asset': original.assetId },
        });
        expect(restored.assets.has(cutout.assetId)).toBe(true);
        expect(JSON.parse(restored.snapshot).frames.frame.layerTree.nodes.subject.attributes['data-design-credit-asset']).toBe(original.assetId);
        const redo = undone as typeof committed;
        await kit.invokeAction(DESIGN_ACTION_IDS.edit, {
            ref, expectedRevision: redo.revision, expectedFrameRevision: redo.frameRevision,
            frameId: 'frame', mutationId: 'redo-cutout', operations: redo.result.inverse,
        }, { accountScope, surface: 'ui' });
        expect(writes).toHaveLength(3);
        expect(JSON.parse(decodeDesignPackageV1(writes[2]!).snapshot).frames.frame.layerTree.nodes.subject.assetId).toBe(cutout.assetId);
    } finally { await kit.dispose(); }
});

it('refuses an image under a full lock before entering local inference', async () => {
    const update = vi.fn();
    const infer = vi.fn<LocalInferenceService['run']>(async (_input, options) => {
        options?.onProgress?.({ phase: 'needs_download' });
        return { image: { mimeType: 'image/png', bytes: cutout.bytes } };
    });
    const { kit, run, writes, homes } = await fixture(infer, 'owner', { update }, 'full');
    try {
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.assetsRemoveBackground, request,
            { requesterAccount: accountScope, surface: 'ui' })).rejects.toMatchObject({
            code: 'design_layer_locked', details: { nodeId: 'subject' },
        });
        expect(homes).toEqual([{ action: 'artifact.get', serverId: ref.serverId }]);
        expect(writes).toHaveLength(0);
        expect(run).not.toHaveBeenCalled();
        expect(update).not.toHaveBeenCalled();
    } finally { await kit.dispose(); }
});

it('saves the cutout under a content-only lock and preserves the covering lock', async () => {
    const { kit, run, writes, homes } = await fixture(undefined, 'owner', undefined, 'content');
    try {
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.assetsRemoveBackground, request,
            { requesterAccount: accountScope, surface: 'ui' })).resolves.toMatchObject({
            revision: { headerVersion: 1, bodyVersion: 6 },
        });
        expect(run).toHaveBeenCalledOnce();
        expect(homes).toEqual([
            { action: 'artifact.get', serverId: ref.serverId },
            { action: 'artifact.get', serverId: ref.serverId },
            { action: 'artifact.update', serverId: ref.serverId },
        ]);
        expect(writes).toHaveLength(1);
        const packed = decodeDesignPackageV1(writes[0]!);
        const saved = DesignWorkV1Schema.parse(JSON.parse(packed.snapshot));
        expect(saved.frames.frame?.layerTree.nodes).toMatchObject({
            group: { attributes: { 'data-design-lock': 'content' } },
            subject: { assetId: cutout.assetId },
        });
        expect(packed.assets.get(cutout.assetId)?.bytes).toEqual(new Uint8Array(cutout.bytes));
    } finally { await kit.dispose(); }
});

it('preserves the removal of the source layer while inference is running', async () => {
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const run = vi.fn(async () => {
        entered.resolve();
        await finish.promise;
        return { image: { mimeType: 'image/png' as const, bytes: cutout.bytes } };
    });
    const { kit, writes } = await fixture(run);
    try {
        const removal = kit.invokeAction(DESIGN_ACTION_IDS.assetsRemoveBackground, request,
            { requesterAccount: accountScope, surface: 'ui' }).catch((error: unknown) => error);
        await Promise.race([removal, entered.promise]);
        await kit.invokeAction(DESIGN_ACTION_IDS.edit, {
            ref, expectedRevision: baseRevision, expectedFrameRevision: 5, frameId: 'frame',
            mutationId: 'delete-source', operations: [{ op: 'delete', nodeId: 'subject' }],
        }, { accountScope, surface: 'ui' });
        finish.resolve();
        expect(await removal).toMatchObject({ code: 'version_mismatch' });
        expect(run).toHaveBeenCalledOnce();
        expect(writes).toHaveLength(1);
        const saved = DesignWorkV1Schema.parse(JSON.parse(decodeDesignPackageV1(writes[0]!).snapshot));
        expect(saved.frames.frame?.layerTree.nodes.subject).toBeUndefined();
    } finally { finish.resolve(); await kit.dispose(); }
});

it('cancels one inference before commit while a peer can save the same selection', async () => {
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const run = vi.fn(async () => ({ image: { mimeType: 'image/png' as const, bytes: cutout.bytes } }));
    run.mockImplementationOnce(async () => {
        entered.resolve();
        await finish.promise;
        return { image: { mimeType: 'image/png', bytes: cutout.bytes } };
    });
    const { kit, writes } = await fixture(run);
    const cancel = new AbortController();
    try {
        const first = kit.invokeAction(DESIGN_ACTION_IDS.assetsRemoveBackground, request,
            { requesterAccount: accountScope, surface: 'ui', signal: cancel.signal }).catch((error: unknown) => error);
        await Promise.race([first, entered.promise]);
        cancel.abort();
        await kit.invokeAction(DESIGN_ACTION_IDS.assetsRemoveBackground, request, { requesterAccount: accountScope, surface: 'ui' });
        finish.resolve();
        expect(await first).toMatchObject({ code: 'cancelled' });
        expect(writes).toHaveLength(1);
    } finally { finish.resolve(); await kit.dispose(); }
});

it('preserves the Artifact Home refusal and skips inference for that selection', async () => {
    const { kit, run, writes } = await fixture();
    try {
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.assetsRemoveBackground, {
            ...request, ref: { ...ref, serverId: 'other-home' },
        }, { requesterAccount: accountScope, surface: 'ui' })).rejects.toMatchObject({ code: 'server_scope_mismatch' });
        expect(run).not.toHaveBeenCalled();
        expect(writes).toHaveLength(0);
    } finally { await kit.dispose(); }
});

it('propagates a model refusal and skips work entirely for a stale selection', async () => {
    const refused = new PluginError({ code: 'local_inference_license_required', details: { packId: 'approved-pack' } });
    const run = vi.fn(async () => { throw refused; });
    const { kit, writes } = await fixture(run);
    try {
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.assetsRemoveBackground, {
            ...request, expectedRevision: { ...baseRevision, bodyVersion: 4 },
        }, { requesterAccount: accountScope, surface: 'ui' })).rejects.toMatchObject({ code: 'version_mismatch' });
        expect(run).not.toHaveBeenCalled();

        await expect(kit.invokeAction(DESIGN_ACTION_IDS.assetsRemoveBackground, { ...request, model: 'approved-pack' },
            { requesterAccount: accountScope, surface: 'ui' })).rejects.toMatchObject({ code: refused.code, details: refused.details });
        expect(run).toHaveBeenCalledWith(expect.objectContaining({ model: 'approved-pack' }), expect.anything());
        expect(writes).toHaveLength(0);
    } finally { await kit.dispose(); }
});

it('refuses comment-only Artifact access before running local inference', async () => {
    const run = vi.fn(async () => ({ image: { mimeType: 'image/png' as const, bytes: cutout.bytes } }));
    const { kit, writes } = await fixture(run, 'comment');
    try {
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.assetsRemoveBackground, request,
            { requesterAccount: accountScope, surface: 'ui' })).rejects.toMatchObject({ code: 'forbidden' });
        expect(run).not.toHaveBeenCalled();
        expect(writes).toHaveLength(0);
    } finally { await kit.dispose(); }
});

it('credits the Unsplash photographer on the cutout without linking the original image as its source', async () => {
    const { kit, writes } = await fixture(undefined, 'owner', undefined, undefined, true);
    try {
        await kit.invokeAction(DESIGN_ACTION_IDS.assetsRemoveBackground, request, { requesterAccount: accountScope, surface: 'ui' });
        const saved = DesignWorkV1Schema.parse(JSON.parse(decodeDesignPackageV1(writes[0]!).snapshot));
        const subject = saved.frames.frame!.layerTree.nodes.subject;
        if (subject?.kind !== 'element') throw new Error('Expected the cutout');
        expect(subject.assetId).toBe(cutout.assetId);
        expect(readDesignUnsplashPhoto(subject)).toBeUndefined();
        expect(designMediaCreditParts(subject)).toContainEqual({ text: 'Ada', href: 'https://unsplash.com/@ada' });
    } finally { await kit.dispose(); }
});

it.each([
    { photographer: 'Bea', license: 'CC-BY 4.0' },
    { photographer: 'Ada', license: 'CC-BY 3.0' },
])('keeps a Library replacement credited to $photographer under $license during Fill', async ({ photographer, license }) => {
    const { kit, work } = await fixture(undefined, 'owner', undefined, undefined, false, true);
    try {
        const subject = work.frames.frame!.layerTree.nodes.subject;
        if (subject?.kind !== 'element') throw new Error('Expected the original picture');
        const replacement = cutout;
        const credit = writeDesignCopiedMediaAttribution({
            credit: { text: photographer }, rights: { label: license },
        }, replacement.assetId);
        const replace = prepareDesignWorkAssetReplacement(work, 'frame', 'subject', 6);
        const saved = replace(replacement.assetId, [original.assetId, replacement.assetId], designMediaAttributionPatch(subject, credit));
        const packed = decodeDesignPackageV1(encodeDesignPackageV1({
            snapshot: JSON.stringify(saved.work), assets: [original, replacement],
        }));
        const reopened = DesignWorkV1Schema.parse(JSON.parse(packed.snapshot));
        expect(reopened.frames.frame!.layerTree.nodes.subject).toMatchObject({ assetId: replacement.assetId, attributes: credit });
        const [filled] = applyDesignParameters(reopened, packed, { rows: [{ values: {} }] });
        const tree = filled!.work.frames[filled!.frames[0]!.frameId]!.layerTree;
        const picture = tree.nodes[tree.roots[0]!]!;
        if (picture.kind !== 'element') throw new Error('Expected the filled picture');
        expect.soft(picture).toMatchObject({ assetId: replacement.assetId, attributes: credit });
        expect(designMediaCreditParts(picture)).toEqual([{ text: photographer }, { text: ' · ' }, { text: license }]);
    } finally { await kit.dispose(); }
});

it.each([
    { unsplash: false, branch: 'reset' },
    { unsplash: true, branch: 'reset' },
    { unsplash: false, branch: 'fill' },
    { unsplash: true, branch: 'fill' },
])('keeps the original credit after restoring a Library cutout (%j)', async ({ unsplash, branch }) => {
    const { kit, writes } = await fixture(undefined, 'owner', undefined, undefined, unsplash, true);
    try {
        await kit.invokeAction(DESIGN_ACTION_IDS.assetsRemoveBackground, request, { requesterAccount: accountScope, surface: 'ui' });
        const packed = decodeDesignPackageV1(writes[0]!);
        const saved = DesignWorkV1Schema.parse(JSON.parse(packed.snapshot));
        const key = saved.parameters![0]!.key;
        const frame = saved.frames.frame!;
        const restoredTree = branch === 'reset'
            ? editDesignWorkLayers(saved, 'frame', planDesignPlacementParameterReset(saved, 'frame', 'subject', key).operations, 7)
                .work.frames.frame!.layerTree
            : Object.values(applyDesignParameters(saved, packed, { rows: [{ values: {} }] })[0]!.work.frames)[0]!.layerTree;
        const subject = restoredTree.nodes[restoredTree.roots[0]!]!;
        if (subject.kind !== 'element') throw new Error('Expected the restored picture');
        expect.soft(subject.assetId).toBe(original.assetId);
        const photo = readDesignUnsplashPhoto(subject);
        expect.soft(photo?.imageUrl).toBe(unsplash ? 'https://images.unsplash.com/original' : undefined);
        expect.soft(designMediaCreditParts(subject, photo)).toContainEqual(unsplash
            ? { text: 'Ada', href: 'https://unsplash.com/@ada' } : { text: 'Ada' });
        expect(serializeDesignMarkup(restoredTree, packed)).toContain('Ada');
        expect(frame.layerTree.nodes.subject).toMatchObject({ assetId: cutout.assetId });
    } finally { await kit.dispose(); }
});
