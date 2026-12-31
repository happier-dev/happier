import { expect, it, onTestFinished, vi } from 'vitest';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { COMMUNITY_INDEX_HTTP_PATH_V1, HAPPIER_COMMUNITY_SOURCE_ID, hashRegistryCopyContentV1, makeRegistryPublishedAssetPackIdV1 } from '@happier-dev/protocol/registries';

import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { hashArtifactBinaryContent, sealArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { createRegistrySourcesUiHome } from '@/dev/testkit/harness/registrySourcesUiHarness';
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

it('obeys the publication on reopen and uses an exact installed copy only when unreachable', async () => {
    const accountId = 'installed-pack-reader';
    const otherAccountId = 'without-installed-pack';
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
    const pack = { kind: 'asset', version: '1', itemType: 'sticker',
        items: [{ id: 'shared', label: 'Shared', mediaType: 'image/png', contentBase64: pngPrefix }] };
    const header = { kind: ASSET_PACK_ARTIFACT_KIND_V1, title: 'Installed stickers', storeCopy: { lineage: {
        source: { sourceId: HAPPIER_COMMUNITY_SOURCE_ID, itemId: publicPackId, version: pack.version },
        baseContentHash: hashRegistryCopyContentV1(pack),
    } } };
    artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ id: privatePackId, title: header.title,
        isDecrypted: true, header, rawHeader: header, body: JSON.stringify(pack), headerVersion: 1, bodyVersion: 1,
        seq: 1, createdAt: 1, updatedAt: 1, access: 'owner', storageMode: 'plain' }, accountId));
    const homes = await serveAccountHomes({
        homes: [
            { key: 'other', serverUrl: 'https://posted-pack-other.test', accountId: otherAccountId, accountMode: 'plain', currentAccount: true },
            { key: 'installed', serverUrl: 'https://posted-pack-installed.test', accountId, accountMode: 'plain', currentAccount: true },
        ],
        route: async request => request.home === 'installed' && request.path === `/v1/artifacts/${privatePackId}`
            ? await artifacts.handle(request.url.pathname + request.url.search, { method: request.method, headers: request.headers, signal: request.signal }) ?? undefined
            : new Response(null, { status: 404 }),
    });
    onTestFinished(homes.dispose);
    const scope = { serverId: homes.homes.installed!.id, accountId };
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { getStorage } = await import('@/sync/domains/state/storageStore');
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    try {
        const held = await account.fetchArtifact(privatePackId);
        if (!held?.isDecrypted) throw new Error('Expected the installed pack');
        const state = getStorage().getState();
        expect(state.settingsScope).toEqual(scope);
        state.applyArtifacts([held], state.artifacts, 'browserListed');
    } finally { account.dispose(); }
    const packId = makeRegistryPublishedAssetPackIdV1(header.storeCopy.lineage.source)!;
    const { APP_HAPPIER_COMMUNITY_SOURCE } = await import('@/registries/appRegistrySources');
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    const publicReads: string[] = [];
    let publication: number | 'offline' = 200;
    setRuntimeFetch((input, init) => {
        const url = new URL(String(input));
        if (url.origin !== new URL(APP_HAPPIER_COMMUNITY_SOURCE.url).origin) return homes.fetch(input, init);
        publicReads.push(url.pathname);
        if (publication === 'offline') return Promise.reject(new TypeError('Failed to fetch'));
        if (publication !== 200) return Promise.resolve(new Response(null, { status: publication }));
        if (url.pathname !== publicMemberPath) {
            return Promise.resolve(new Response(null, { status: 404 }));
        }
        return Promise.resolve(new Response(Uint8Array.from(Buffer.from(pngPrefix, 'base64')), {
            headers: { 'content-type': 'image/png' },
        }));
    });
    const sticker = { kind: 'pack_asset' as const, packId, assetId: 'shared', version: '1', label: 'Shared' };
    const otherScope = { serverId: homes.homes.other!.id, accountId: otherAccountId };
    const exactMember = { mediaType: 'image/png', bytes: Uint8Array.from(Buffer.from(pngPrefix, 'base64')) };
    await expect(readDiscussionAssetMembers(scope, [sticker, sticker])).resolves.toEqual([exactMember, exactMember]);
    await expect(readDiscussionAssetMembers(otherScope, [sticker])).resolves.toEqual([exactMember]);
    publication = 'offline';
    await expect(readDiscussionAssetMembers(scope, [sticker, { ...sticker, version: '2' }])).resolves.toEqual([exactMember, null]);
    await expect(readDiscussionAssetMembers(otherScope, [sticker])).resolves.toEqual([null]);
    publication = 503;
    await expect(readDiscussionAssetMembers(scope, [sticker])).resolves.toEqual([exactMember]);
    publication = 403;
    await expect(readDiscussionAssetMembers(scope, [sticker])).resolves.toEqual([null]);
    publication = 404;
    await expect(readDiscussionAssetMembers(scope, [sticker])).resolves.toEqual([null]);
    await expect(readDiscussionAssetMembers(otherScope, [sticker])).resolves.toEqual([null]);
    expect(publicReads).toEqual([
        publicMemberPath, publicMemberPath, publicMemberPath, publicMemberPath.replace('/versions/1/', '/versions/2/'),
        publicMemberPath, publicMemberPath, publicMemberPath, publicMemberPath, publicMemberPath,
    ]);
});

it('uses the addressed background Home’s exact installed copy during a catalogue outage', async () => {
    const accountId = 'installed-pack-reader';
    const otherAccountId = 'without-installed-pack';
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
    const pack = { kind: 'asset', version: '1', itemType: 'sticker',
        items: [{ id: 'shared', label: 'Shared', mediaType: 'image/png', contentBase64: pngPrefix }] };
    const header = { kind: ASSET_PACK_ARTIFACT_KIND_V1, title: 'Installed stickers', storeCopy: { lineage: {
        source: { sourceId: HAPPIER_COMMUNITY_SOURCE_ID, itemId: publicPackId, version: pack.version },
        baseContentHash: hashRegistryCopyContentV1(pack),
    } } };
    artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ id: privatePackId, title: header.title,
        isDecrypted: true, header, rawHeader: header, body: JSON.stringify(pack), headerVersion: 1, bodyVersion: 1,
        seq: 1, createdAt: 1, updatedAt: 1, access: 'owner', storageMode: 'plain' }, accountId));
    const homes = await serveAccountHomes({
        homes: [
            { key: 'installed', serverUrl: 'https://posted-pack-installed.test', accountId, accountMode: 'plain', currentAccount: true },
            { key: 'other', serverUrl: 'https://posted-pack-other.test', accountId: otherAccountId, accountMode: 'plain', currentAccount: true },
        ],
        route: async request => request.home === 'installed' && request.path.startsWith('/v1/artifacts')
            ? await artifacts.handle(request.url.pathname + request.url.search, { method: request.method, headers: request.headers, body: JSON.stringify(request.body), signal: request.signal }) ?? undefined
            : new Response(null, { status: 404 }),
    });
    onTestFinished(homes.dispose);
    const scope = { serverId: homes.homes.installed!.id, accountId };
    const packId = makeRegistryPublishedAssetPackIdV1(header.storeCopy.lineage.source)!;
    const { APP_HAPPIER_COMMUNITY_SOURCE } = await import('@/registries/appRegistrySources');
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    const publicReads: string[] = [];
    let publication: number | 'offline' = 200;
    setRuntimeFetch((input, init) => {
        const url = new URL(String(input));
        if (url.origin !== new URL(APP_HAPPIER_COMMUNITY_SOURCE.url).origin) return homes.fetch(input, init);
        publicReads.push(url.pathname);
        if (publication === 'offline') return Promise.reject(new TypeError('Failed to fetch'));
        if (publication !== 200) return Promise.resolve(new Response(null, { status: publication }));
        if (url.pathname !== publicMemberPath) {
            return Promise.resolve(new Response(null, { status: 404 }));
        }
        return Promise.resolve(new Response(Uint8Array.from(Buffer.from(pngPrefix, 'base64')), {
            headers: { 'content-type': 'image/png' },
        }));
    });
    const sticker = { kind: 'pack_asset' as const, packId, assetId: 'shared', version: '1', label: 'Shared' };
    const otherScope = { serverId: homes.homes.other!.id, accountId: otherAccountId };
    const { getStorage } = await import('@/sync/domains/state/storageStore');
    expect(getStorage().getState().settingsScope).toEqual(otherScope);
    const exactMember = { mediaType: 'image/png', bytes: Uint8Array.from(Buffer.from(pngPrefix, 'base64')) };
    await expect(readDiscussionAssetMembers(scope, [sticker, sticker])).resolves.toEqual([exactMember, exactMember]);
    await expect(readDiscussionAssetMembers(otherScope, [sticker])).resolves.toEqual([exactMember]);
    publication = 503;
    await expect(readDiscussionAssetMembers(scope, [sticker, { ...sticker, version: '2' }])).resolves.toEqual([exactMember, null]);
    await expect(readDiscussionAssetMembers(otherScope, [sticker])).resolves.toEqual([null]);
    await expect(readDiscussionAssetMembers(scope, [sticker])).resolves.toEqual([exactMember]);
    publication = 403;
    await expect(readDiscussionAssetMembers(scope, [sticker])).resolves.toEqual([null]);
    publication = 404;
    await expect(readDiscussionAssetMembers(scope, [sticker])).resolves.toEqual([null]);
    await expect(readDiscussionAssetMembers(otherScope, [sticker])).resolves.toEqual([null]);
    expect(publicReads).toEqual([
        publicMemberPath, publicMemberPath, publicMemberPath, publicMemberPath.replace('/versions/1/', '/versions/2/'),
        publicMemberPath, publicMemberPath, publicMemberPath, publicMemberPath, publicMemberPath,
    ]);
});

it('uses the exact installed asset when a credentialed catalogue is unreachable', async () => {
    const url = 'https://private-stickers.test/catalog.json';
    const sourceId = 'installed-stickers';
    let status = 503;
    const { home, externalRequests } = await createRegistrySourcesUiHome('installed-discussion-stickers', {
        source: { id: sourceId, title: 'Private stickers', format: 'happier-catalog',
            kinds: ['asset'], url, enabled: true, addedAt: 1,
            token: { secretRef: 'happier:shared-secret:v1:stickers-token' } },
        savedSecretResourceIds: ['stickers-token'],
        external: async request => request === url ? new Response(null, { status }) : null,
    });
    const pack = { kind: 'asset', version: '1', itemType: 'sticker',
        items: [{ id: 'shared', label: 'Shared', mediaType: 'image/png', contentBase64: pngPrefix }] };
    const source = { sourceId, itemId: publicPackId, version: pack.version };
    const header = { kind: ASSET_PACK_ARTIFACT_KIND_V1, title: 'Installed private stickers',
        storeCopy: { lineage: { source, baseContentHash: hashRegistryCopyContentV1(pack) } } };
    const { getStorage } = await import('@/sync/domains/state/storageStore');
    const state = getStorage().getState();
    const scope = state.settingsScope;
    if (!scope) throw new Error('Expected the signed-in Home');
    home.boundary.replaceStoredRow(createPlainArtifactHttpFixture({ id: privatePackId, title: header.title,
        isDecrypted: true, header, rawHeader: header, body: JSON.stringify(pack), headerVersion: 1, bodyVersion: 1,
        seq: 1, createdAt: 1, updatedAt: 1, access: 'owner', storageMode: 'plain' }, scope.accountId));
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    try {
        const held = await account.fetchArtifact(privatePackId);
        if (!held?.isDecrypted) throw new Error('Expected the installed pack');
        state.applyArtifacts([held], state.artifacts, 'browserListed');
    } finally { account.dispose(); }

    const reference = { kind: 'pack_asset' as const, packId: makeRegistryPublishedAssetPackIdV1(source)!,
        assetId: 'shared', version: '1', label: 'Shared' };
    const [opened] = await readDiscussionAssetMembers(scope, [reference]);
    expect(externalRequests).toContain(url);
    expect(opened).toEqual({ mediaType: 'image/png', bytes: Uint8Array.from(Buffer.from(pngPrefix, 'base64')) });
    await expect(readDiscussionAssetMembers(scope, [{ ...reference, version: '2' }])).resolves.toEqual([null]);
    status = 404;
    await expect(readDiscussionAssetMembers(scope, [reference])).resolves.toEqual([null]);
    status = 401;
    await expect(readDiscussionAssetMembers(scope, [reference])).resolves.toEqual([null]);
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
