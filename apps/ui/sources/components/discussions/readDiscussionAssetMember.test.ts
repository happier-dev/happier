import { expect, it, onTestFinished, vi } from 'vitest';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { COMMUNITY_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/registries';

import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { hashArtifactBinaryContent, sealArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { readDiscussionAssetMembers } from './readDiscussionAssetMember';

const privatePackId = '93e2e87b-df0d-4200-a3a6-f6223a48460d';
const packBlobId = 'c0d13d1d-39ea-453f-8b2c-32a03095e411';
const publicPackId = 'crew-stickers';
const publicMemberPath = `${COMMUNITY_INDEX_HTTP_PATH_V1}/assets/${publicPackId}/versions/1/shared`;
const pngPrefix = 'iVBORw0KGgo=';

it.each(['private', 'public'] as const)('shares the exact %s pack read across separate concurrent demands', async (access) => {
    const privatePack = access === 'private';
    const packId = privatePack ? privatePackId : publicPackId;
    const exactPath = privatePack ? `/v1/artifacts/${privatePackId}` : publicMemberPath;
    const accountId = 'pack-viewer';
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
    const items = Array.from({ length: 5 }, (_, index) => ({
        id: `sticker-${index}`, label: `Sticker ${index}`, mediaType: 'image/png', contentBase64: pngPrefix,
    }));
    const packBody = JSON.stringify({ kind: 'asset', version: '1', itemType: 'sticker', items });
    const packBytes = new TextEncoder().encode(packBody);
    const storedBlob = privatePack ? await sealArtifactBinaryContent(packBytes, 'plain', null) : null;
    if (privatePack) {
        const header = { kind: ASSET_PACK_ARTIFACT_KIND_V1, title: 'Private stickers' };
        artifacts.replaceStoredRow(createPlainArtifactHttpFixture({
            id: packId, title: header.title, isDecrypted: true, header, rawHeader: header,
            body: { blobId: packBlobId, mime: 'application/json', sizeBytes: packBytes.length, sha256: hashArtifactBinaryContent(packBytes) },
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
            access: 'owner', storageMode: 'plain',
        }, accountId));
    }
    let exactReadAvailable = true;
    const home = await serveAccountHomes({
        homes: [{ key: 'captured', serverUrl: `https://read-exact-${access}-pack.test`, accountId, accountMode: 'plain', currentAccount: true }],
        route: async request => {
            if (request.path === exactPath && !exactReadAvailable) {
                return new Response(null, { status: 404 });
            }
            if (request.path === publicMemberPath) {
                expect(request.accountId).toBeNull();
                return new Response(Uint8Array.from(Buffer.from(pngPrefix, 'base64')), { headers: { 'content-type': 'image/png' } });
            }
            if (request.path === `/v1/artifacts/${privatePackId}/blobs/${packBlobId}` && storedBlob) {
                return request.accountId === accountId
                    ? Response.json({ blobId: packBlobId, content: storedBlob })
                    : new Response(null, { status: 404 });
            }
            return await artifacts.handle(`${request.path}${request.url.search}`, {
                method: request.method, headers: request.headers, signal: request.signal,
            }) ?? undefined;
        },
    });
    onTestFinished(home.dispose);
    const scope = { serverId: home.homes.captured!.id, accountId };
    const references = items.map(item => ({
        kind: 'pack_asset' as const, packId, assetId: privatePack ? item.id : 'shared', version: '1', label: item.label,
    }));
    let decodedBodies = 0;
    const decode = TextDecoder.prototype.decode;
    const decoder = vi.spyOn(TextDecoder.prototype, 'decode').mockImplementation(function (this: TextDecoder, input, options) {
        const decoded = decode.call(this, input, options);
        if (this.fatal && decoded === packBody) decodedBodies++;
        return decoded;
    });
    onTestFinished(() => decoder.mockRestore());

    const results = await Promise.all(references.map(reference => readDiscussionAssetMembers(scope, [reference])));
    for (const [member] of results) {
        expect(member?.mediaType).toBe('image/png');
        expect(Buffer.from(member?.bytes ?? []).toString('base64')).toBe(pngPrefix);
    }
    const exactReads = () => home.requests.filter(({ method, path }) => method === 'GET' && path === exactPath).length;
    expect({ requests: exactReads(), decodedBodies }).toEqual({ requests: 1, decodedBodies: privatePack ? 1 : 0 });

    exactReadAvailable = false;
    const reopened = await readDiscussionAssetMembers(scope, [references[0]!]);
    expect(reopened).toEqual([null]);
    expect(exactReads()).toBe(2);
});

// Design saves pack bodies inline. The exact read already opened that body at the
// Artifact boundary and must not require a separate blob to render its member.
it('opens the exact member of an authorized inline private pack', async () => {
    const accountId = 'inline-pack-owner';
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
    const header = { kind: ASSET_PACK_ARTIFACT_KIND_V1, title: 'Inline Design stickers' };
    const body = JSON.stringify({ kind: 'asset', version: '1', itemType: 'sticker',
        items: [{ id: 'wave', label: 'Wave', mediaType: 'image/png', contentBase64: pngPrefix }] });
    artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ id: privatePackId, title: header.title,
        isDecrypted: true, header, rawHeader: header, body, headerVersion: 1, bodyVersion: 1,
        seq: 1, createdAt: 1, updatedAt: 1, access: 'owner', storageMode: 'plain' }, accountId));
    const home = await serveAccountHomes({
        homes: [{ key: 'captured', serverUrl: 'https://read-exact-inline-pack.test', accountId, accountMode: 'plain', currentAccount: true }],
        route: async request => await artifacts.handle(`${request.path}${request.url.search}`, {
            method: request.method, headers: request.headers, signal: request.signal,
        }) ?? undefined,
    });
    onTestFinished(home.dispose);
    const scope = { serverId: home.homes.captured!.id, accountId };
    const reference = { kind: 'pack_asset' as const, packId: privatePackId, assetId: 'wave', version: '1', label: 'Wave' };
    const [member] = await readDiscussionAssetMembers(scope, [reference]);
    expect(member?.mediaType).toBe('image/png');
    expect(Buffer.from(member?.bytes ?? []).toString('base64')).toBe(pngPrefix);
    expect(home.requests.filter(({ path }) => path.includes('/blobs/'))).toEqual([]);
});
