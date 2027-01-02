import { expect, it, onTestFinished, vi } from 'vitest';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { DiscussionMessageContentV1StoredSchema, readDiscussionMessageExpressionV1, readDiscussionMessagePartsV1 } from '@happier-dev/protocol/discussions';
import { MessageReactionV1Schema } from '@happier-dev/protocol/expressions/reactionsV1';
import { COMMUNITY_INDEX_HTTP_PATH_V1, HAPPIER_COMMUNITY_SOURCE_ID, hashRegistryCopyContentV1, makeRegistryPublishedAssetPackIdV1,
    materializeStoreItemCopyV1, parseHappierCatalogV1, projectRegistryAssetPackListingV1, readInlineHappierCatalogItemV1 } from '@happier-dev/protocol/registries';

import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { hashArtifactBinaryContent, sealArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { createRegistrySourcesUiHome } from '@/dev/testkit/harness/registrySourcesUiHarness';
import { MAX_COMPOSER_ATTACHMENT_KEY_CODE_POINTS_V1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { buildExpressionAttachment } from '@/components/expressions/expressionChoice';
import { projectExpressionPackBrowse, projectQuickReactions, searchExpressions } from '@/components/expressions/expressionCatalog';
import { parseInstalledAssetPackArtifact } from '@/components/store/catalog/resolveAssetPackPickerData';
import { buildDiscussionContent, projectDiscussionEntryParts } from './discussionComposerDocument';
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
    let homeAnswer: number | 'offline' | 'served' = 'served';
    setRuntimeFetch((input, init) => {
        const url = new URL(String(input));
        if (url.origin !== new URL(APP_HAPPIER_COMMUNITY_SOURCE.url).origin) {
            if (homeAnswer === 'offline') return Promise.reject(new TypeError('Failed to fetch'));
            const pack = url.pathname.startsWith('/v1/artifacts') || url.pathname.startsWith(COMMUNITY_INDEX_HTTP_PATH_V1);
            return homeAnswer === 'served' || !pack ? homes.fetch(input, init) : Promise.resolve(new Response(null, { status: homeAnswer }));
        }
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
    // The same installed pack under its private name, and a listing of the same name under its older, unqualified name.
    const privateSticker = { ...sticker, packId: privatePackId };
    const oldSticker = { ...sticker, packId: publicPackId };
    // The Home's own refusal wins while it answers.
    homeAnswer = 403;
    await expect(readDiscussionAssetMembers(scope, [privateSticker, oldSticker])).resolves.toEqual([null, null]);
    // An unqualified name is that Home's own listing: a pack of the same name from the official Store isn't it.
    homeAnswer = 'offline';
    await expect(readDiscussionAssetMembers(scope, [privateSticker, oldSticker, { ...privateSticker, version: '2' }, { ...oldSticker, packId: 'another-pack' }]))
        .resolves.toEqual([exactMember, null, null, null]);
    homeAnswer = 'served';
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

it('reopens the exact emoji offered by browse, search and quick reactions without needing the installed copy', async () => {
    const url = 'https://expression-catalog.test/catalog.json';
    const sourceId = 'marketplace:expression-catalog';
    const source = { id: sourceId, title: 'Expression catalog', format: 'happier-catalog',
        kinds: ['asset'], url, enabled: true, addedAt: 1 } as const;
    const pointer = { sourceId, itemId: 'Example.Pack', version: '3/beta' };
    const catalogBody = (version: string, contentBase64: string) => {
        const payload = { kind: 'asset' as const, itemType: 'emoji' as const, version,
            items: [{ id: 'ship', label: 'Ship', mediaType: 'image/png' as const, contentBase64 }] };
        return { v: 1, kind: 'happier-catalog', items: [{ summary: { ...pointer, version,
            kind: 'asset', title: 'Example Pack', assetPackMetadata: projectRegistryAssetPackListingV1(payload) }, payload }] };
    };
    const original = catalogBody(pointer.version, pngPrefix);
    let response: unknown = original;
    const external = async (request: string) => request === url ? Response.json(response) : null;
    const scopeFor = async (reader: string) => {
        const { home } = await createRegistrySourcesUiHome(reader, { accountId: reader, source: { ...source, kinds: [...source.kinds] }, external });
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const scope = getStorage().getState().settingsScope;
        if (!scope) throw new Error('Expected the signed-in Home');
        return { home, scope };
    };
    const author = await scopeFor('exact-emoji-author');
    const item = readInlineHappierCatalogItemV1(parseHappierCatalogV1(original), { ...pointer, kind: 'asset', fetchedAt: 1 });
    const copy = materializeStoreItemCopyV1({ kind: 'asset', source: pointer, copyTitle: 'Renamed copy' },
        item, privatePackId, author.scope);
    if (!copy || !('body' in copy)) throw new Error('Expected an installed pack');
    const pack = parseInstalledAssetPackArtifact({ id: privatePackId, title: 'Renamed copy',
        rawHeader: copy.header, body: copy.body, access: 'owner' });
    if (!pack) throw new Error('Expected an installed emoji');
    const browse = projectExpressionPackBrowse([pack]).groups[0]!.items[0]!.ref;
    const search = searchExpressions(':ship:', [pack], 3).customEmoji[0]!.ref;
    const quick = projectQuickReactions([browse], [pack], ['👍'])[0]![1].reaction;
    expect(quick).toEqual(browse);
    const sent = [browse, search].map(ref => {
        const entries = projectDiscussionEntryParts([buildExpressionAttachment(ref, 'Emoji', 'emoji')], author.scope.accountId);
        if (!entries) throw new Error('Expected a sendable emoji');
        const stored = DiscussionMessageContentV1StoredSchema.parse(JSON.parse(JSON.stringify(buildDiscussionContent(
            'Ready', [], undefined, [], entries,
        ))));
        return readDiscussionMessagePartsV1(stored).flatMap(part => {
            const expression = readDiscussionMessageExpressionV1(part);
            return expression?.kind === 'pack_asset' ? [expression] : [];
        })[0]!;
    });
    const reaction = MessageReactionV1Schema.parse(JSON.parse(JSON.stringify(quick)));
    if (reaction.kind !== 'pack_asset') throw new Error('Expected a pack reaction');
    const posted = [...sent, reaction];
    const expected = { mediaType: 'image/png', bytes: Uint8Array.from(Buffer.from(pngPrefix, 'base64')) };
    await expect(readDiscussionAssetMembers(author.scope, posted)).resolves.toEqual([expected, expected, expected]);
    expect(posted).toEqual(Array(3).fill({ kind: 'pack_asset', packId: `${sourceId}/${pointer.itemId}`,
        assetId: 'ship', version: pointer.version, label: 'Ship' }));
    await author.home.dispose();

    const reader = await scopeFor('exact-emoji-reader');
    expect(reader.scope.accountId).not.toBe(author.scope.accountId);
    await expect(readDiscussionAssetMembers(reader.scope, posted)).resolves.toEqual([expected, expected, expected]);
    response = catalogBody('4', pngPrefix);
    await expect(readDiscussionAssetMembers(reader.scope, posted)).resolves.toEqual([null, null, null]);
});

it('only offers pack emoji that fit in a composer attachment', () => {
    const packId = 'marketplace:test/crew';
    const version = '1';
    const keyLength = 'pack:'.length + JSON.stringify([packId, '', version]).length;
    const assetId = 'x'.repeat(MAX_COMPOSER_ATTACHMENT_KEY_CODE_POINTS_V1 - keyLength);
    const entries = [{
        packId: privatePackId,
        publishedPackId: packId,
        title: 'Crew',
        pack: { kind: 'asset' as const, itemType: 'emoji' as const, version, items: [
            { id: assetId, label: 'Ship', mediaType: 'image/png' as const, contentBase64: pngPrefix },
            { id: assetId + 'x', label: 'Ship again', mediaType: 'image/png' as const, contentBase64: pngPrefix },
        ] },
    }];
    const browse = projectExpressionPackBrowse(entries).groups.flatMap(group => group.items.map(({ ref }) => ref));
    expect(browse.map(ref => ref.assetId)).toEqual([assetId]);
    expect(searchExpressions(':ship:', entries, 3).customEmoji.map(({ ref }) => ref.assetId)).toEqual([assetId]);
    expect(buildExpressionAttachment(browse[0]!, 'Emoji', 'emoji').key).toHaveLength(MAX_COMPOSER_ATTACHMENT_KEY_CODE_POINTS_V1);
});
