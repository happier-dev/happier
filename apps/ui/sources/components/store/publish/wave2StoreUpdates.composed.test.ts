import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { buildWorkBoardArtifactHeaderV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { buildWorkBoardItemKeyV1, WorkBoardV1Schema } from '@happier-dev/protocol/boards/workBoardV1';
import { buildWidgetDefinitionArtifactHeaderV1 } from '@happier-dev/protocol/widgets/widgetDefinitionArtifactV1';
import { WidgetDefinitionV1Schema } from '@happier-dev/protocol/widgets/widgetDefinitionV1';
import { RegistryCopyLineageV1Schema, CommunityIndexPublishInputV1Schema,
    COMMUNITY_INDEX_HTTP_PATH_V1, HAPPIER_COMMUNITY_SOURCE_ID,
    communityIndexListingUrlV1, evaluateStoreCopyUpdateV1,
    type CommunityIndexPublishInputV1, type Wave2CommunityArtifactKindV1 } from '@happier-dev/protocol/registries';
import { hashWave2StoreCopyContentV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { standardCleanup } from '@/dev/testkit';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installRealActionExecutorModuleLoader, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

const catalogUrl = 'https://api.happier.dev/v1/community-index/catalog.json';

installDisconnectedServerSocketBoundary();
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { publishCommunityListingToDestination } = await import('@/sync/api/communityIndex/apiCommunityIndexPublisher');
const { adoptStoreWave2Artifact, updateStoreCopy } = await import('../community/adoptStoreItem');
const { Modal } = await import('@/modal');
const { freezeArtifactForStore } = await import('./freezeArtifactForStore');
const { buildStorePublishInput } = await import('./storePublication');

const publisher = 'publisher';
const recipient = 'recipient';
const disposals: Array<() => void | Promise<void>> = [];
afterEach(async () => {
    try { for (const dispose of disposals.splice(0).reverse()) await dispose(); }
    finally { await standardCleanup(); }
});

async function roundTrip(kind: Wave2CommunityArtifactKindV1, document: Readonly<{
    artifactId?: string; header: Readonly<Record<string, unknown>>; body: string;
}>, adoption: 'store_ui' | 'shared_action' = 'store_ui') {
    disposals.push(await installRealActionExecutorModuleLoader());
    const artifacts = new Map([publisher, recipient].map(accountId =>
        [accountId, createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' })]));
    const catalog = createPromptLibraryCatalogBoundary();
    let publication: CommunityIndexPublishInputV1 | undefined;
    const versions = new Map<string, CommunityIndexPublishInputV1>();
    const served = await serveActionHomes({
        homes: [{ key: 'home', serverUrl: 'https://wave2-publication.example.test', accountId: publisher, currentAccount: true }],
        async route(request) {
            if (request.method === 'POST' && request.path === `${COMMUNITY_INDEX_HTTP_PATH_V1}/listings`) {
                publication = CommunityIndexPublishInputV1Schema.parse(request.body);
                versions.set(publication.version, publication);
                return Response.json({ slug: publication.slug, version: publication.version }, { status: 201 });
            }
            const init = { method: request.method, headers: request.headers,
                ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) };
            return await catalog.handle(request.path, init)
                ?? await artifacts.get(request.accountId ?? '')?.handle(request.path + request.url.search, init)
                ?? undefined;
        },
    });
    disposals.push(served.dispose);
    setRuntimeFetch(async (input, init) => {
        const url = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
        if (publication && url === communityIndexListingUrlV1(catalogUrl, publication.slug)) {
            return Response.json({ status: 'live',
                summary: { sourceId: HAPPIER_COMMUNITY_SOURCE_ID, kind, itemId: publication.slug,
                    version: publication.version, title: publication.title },
                markdownDescription: '', galleryKeys: [], cover: null, creatorAccountId: null,
                versions: [...versions.keys()].map(version => ({ version, changelog: null, createdAt: 1 })) });
        }
        for (const published of versions.values()) {
            if (url !== communityIndexListingUrlV1(catalogUrl, published.slug, published.version)) continue;
            return Response.json({ fetchedAt: 1,
                summary: { sourceId: HAPPIER_COMMUNITY_SOURCE_ID, kind, itemId: published.slug,
                    version: published.version, title: published.title }, payload: published.payload });
        }
        return served.fetch(input, init);
    });
    const scope = { serverId: served.homes.home!.id, accountId: publisher };
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    const sourceId = document.artifactId ?? randomUUID();
    await account.createArtifactDocument({ ...document, artifactId: sourceId }).finally(() => account.dispose());
    const signal = new AbortController().signal;
    const frozen = await freezeArtifactForStore(scope, sourceId, signal);
    if (!frozen) throw new Error('The kind owner did not freeze the source Artifact');
    const publishInput = buildStorePublishInput({ title: frozen.name, summary: 'Reusable release preparation', description: '',
        byline: 'Public publisher', tags: 'release', licence: 'cc0', customLicence: '' }, frozen.publication);
    if (!publishInput) throw new Error('The publication could not be built');
    expect(await publishCommunityListingToDestination({ kind: 'home', id: scope.serverId, label: 'Home', scope }, publishInput, signal))
        .toMatchObject({ ok: true, value: { slug: publishInput.slug, version: publishInput.version } });
    await served.switchAccount('home', recipient);
    const recipientScope = { ...scope, accountId: recipient };
    const recipientAccount = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, recipientScope);
    disposals.push(() => recipientAccount.dispose());
    const source = { sourceId: HAPPIER_COMMUNITY_SOURCE_ID, itemId: publishInput.slug, version: publishInput.version };
    const execute = scopedHomeActionExecutor(recipientScope);
    let copyId: string;
    if (adoption === 'shared_action') {
        const action = ActionIdSchema.safeParse('store.adopt');
        if (!action.success) throw new Error('The published Board has no reusable Store copy Action');
        const copy = await execute.confirmed(action.data, { kind, source }, { surface: 'ui', authority: 'present_user' });
        expect(copy).toMatchObject({ ok: true, result: { artifactId: expect.any(String) } });
        if (!copy.ok) throw new Error(copy.error);
        copyId = (copy.result as { artifactId: string }).artifactId;
        expect(artifacts.get(recipient)?.list().map(row => row.id)).toContain(copyId);
        expect(artifacts.get(publisher)?.list().map(row => row.id)).toEqual([sourceId]);
    } else {
        copyId = await adoptStoreWave2Artifact(kind, source, recipientAccount.accountLifetime);
    }
    const reopen = async (latestVersion = '2') => {
        const copy = await recipientAccount.readArtifact(copyId, { fresh: true });
        if (!copy || typeof copy.body !== 'string') throw new Error('The copied Artifact did not reopen');
        const storeCopy = copy.rawHeader?.storeCopy;
        const parsedLineage = RegistryCopyLineageV1Schema.safeParse(storeCopy && typeof storeCopy === 'object' && 'lineage' in storeCopy
            ? storeCopy.lineage : undefined);
        expect(parsedLineage.success).toBe(true);
        if (!parsedLineage.success) throw new Error('The saved Store lineage was lost');
        const lineage = parsedLineage.data;
        const { publishedAs: _publishedAs, storeCopy: _storeCopy, ...header } = copy.rawHeader ?? {};
        const currentContentHash = hashWave2StoreCopyContentV1(kind, { artifactId: copyId, header, body: copy.body });
        if (!currentContentHash) throw new Error('The kind owner did not reopen the copied content');
        return { copy, lineage, status: evaluateStoreCopyUpdateV1({ lineage,
            currentContentHash,
            upstream: { kind: 'available', latestVersion } }) };
    };
    /** The author's next version, served the way the Index serves any version. */
    const publishNext = (content: Readonly<{ title: string; header: Readonly<Record<string, unknown>>; body: string }>) => {
        if (!publication) throw new Error('Nothing was published');
        const { version } = source;
        const next = String(Number(version) + 1);
        publication = CommunityIndexPublishInputV1Schema.parse({ ...publication, title: content.title, version: next,
            payload: { ...publication.payload, version: next, header: content.header, body: content.body } });
        versions.set(next, publication);
        return { ...source, version: next };
    };
    const replaceCopy = (next: typeof source, discardChanges?: true) => execute.confirmed('store.adopt', { kind, source: next,
        replaceArtifactId: copyId, ...(discardChanges ? { discardChanges } : {}) }, { surface: 'ui', authority: 'present_user' });
    return { copyId, source, scope: recipientScope, reopen, execute, publishNext, replaceCopy,
        recipientLifetime: recipientAccount.accountLifetime,
        recipientArtifactIds: () => artifacts.get(recipient)?.list().map(row => row.id),
        publishedHeader: publication?.payload.header };
}

const releasePrompt = (title: string, markdown: string) => ({ title, header: { kind: 'prompt_doc.v2', v: 1, title },
    body: JSON.stringify({ v: 1, markdown, createdAtMs: 1, updatedAtMs: 1 }) });

it('updates a copied Prompt in place and keeps where the person filed it', async () => {
    const { title: _title, ...first } = releasePrompt('Release review', 'Review the release.');
    const round = await roundTrip('prompt', first);
    expect(await round.execute.confirmed('prompt_doc.favorite.set', { artifactId: round.copyId, favorite: true },
        { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true });
    const next = round.publishNext(releasePrompt('Release review 2', 'Review the release and its notes.'));

    expect(await round.replaceCopy(next)).toMatchObject({ ok: true, result: { artifactId: round.copyId } });

    const updated = await round.reopen(next.version);
    expect(round.recipientArtifactIds()).toEqual([round.copyId]);
    expect(updated.copy.rawHeader).toMatchObject({ title: 'Release review 2', favorite: true });
    expect(JSON.parse(String(updated.copy.body))).toMatchObject({ markdown: 'Review the release and its notes.' });
    expect(updated.status).toMatchObject({ state: 'up_to_date', locallyModified: false, currentVersion: next.version });

    expect(await round.replaceCopy(round.source)).toMatchObject({ ok: false, errorCode: 'listing_unavailable' });
    expect((await round.reopen(next.version)).lineage.source).toEqual(next);
});

it('leaves an edited copy alone until the person discards their changes', async () => {
    const { title: _title, ...first } = releasePrompt('Release review', 'Review the release.');
    const round = await roundTrip('prompt', first);
    const pristine = await round.reopen();
    expect(await round.execute.confirmed('prompt_doc.update', { artifactId: round.copyId, title: 'Release review',
        markdown: 'My own checklist.', expectedRevision: { headerVersion: pristine.copy.headerVersion, bodyVersion: pristine.copy.bodyVersion } },
    { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true });
    const next = round.publishNext(releasePrompt('Release review', 'Review the release and its notes.'));

    const held = (await round.reopen()).copy;
    for (const discardChanges of [true, undefined] as const) {
        expect(await round.replaceCopy(round.source, discardChanges))
            .toMatchObject({ ok: false, errorCode: 'listing_unavailable', effectAttempted: false });
        const reopened = (await round.reopen()).copy;
        expect({ body: reopened.body, headerVersion: reopened.headerVersion, bodyVersion: reopened.bodyVersion })
            .toEqual({ body: held.body, headerVersion: held.headerVersion, bodyVersion: held.bodyVersion });
    }
    expect(await round.replaceCopy(next)).toMatchObject({ ok: false, errorCode: 'store_copy_changed' });
    expect(JSON.parse(String((await round.reopen()).copy.body))).toMatchObject({ markdown: 'My own checklist.' });

    expect(await round.replaceCopy(next, true)).toMatchObject({ ok: true });
    expect(JSON.parse(String((await round.reopen()).copy.body))).toMatchObject({ markdown: 'Review the release and its notes.' });
});

it('preserves a copy edited while the Store replacement dialog is open', async () => {
    const round = await roundTrip('prompt', releasePrompt('Release review', 'Review the release.'));
    const editCopy = async (markdown: string) => {
        const { copy } = await round.reopen();
        expect(await round.execute.confirmed('prompt_doc.update', { artifactId: round.copyId, title: 'Release review', markdown,
            expectedRevision: { headerVersion: copy.headerVersion, bodyVersion: copy.bodyVersion } },
        { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true });
    };
    await editCopy('My checklist.');
    const next = round.publishNext(releasePrompt('Release review', 'Review the release and its notes.'));
    const answer = vi.spyOn(Modal, 'alertAsync').mockImplementation(async (_title, _message, buttons) => {
        const update = buttons?.find(button => button.style === 'destructive')?.onPress;
        if (!update) throw new Error('Expected the Update choice');
        if (answer.mock.calls.length === 1) await editCopy('My checklist and a new note.');
        update();
    });
    try {
        const confirmUpdate = () => updateStoreCopy('prompt', next, round.copyId, round.recipientLifetime);
        const first = await confirmUpdate().catch((error: unknown) => error);
        const afterFirst = await round.reopen();
        expect(JSON.parse(String(afterFirst.copy.body))).toMatchObject({ markdown: 'My checklist and a new note.' });
        expect(afterFirst.lineage.source).toEqual(round.source);
        expect(first).toMatchObject({ code: 'version_mismatch' });

        await expect(confirmUpdate()).resolves.toBe(round.copyId);
        const updated = await round.reopen(next.version);
        expect(JSON.parse(String(updated.copy.body))).toMatchObject({ markdown: 'Review the release and its notes.' });
        expect(updated.lineage.source).toEqual(next);
    } finally {
        answer.mockRestore();
    }
});

it('refuses to replace a document that is not a copy of this listing', async () => {
    const { title: _title, ...first } = releasePrompt('Release review', 'Review the release.');
    const round = await roundTrip('prompt', first);
    expect(await round.replaceCopy({ ...round.source, itemId: 'another-listing' }, true)).toMatchObject({ ok: false });
    expect(await round.execute.confirmed('store.adopt', { kind: 'prompt', source: round.source, replaceArtifactId: randomUUID() },
        { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: false });
    expect((await round.reopen()).lineage.source).toEqual(round.source);
});

it('copies a remapped Board through the reusable Action and reopens it in the requesting Account', async () => {
    const board = WorkBoardV1Schema.parse({ id: 'release-board', name: 'Release Board', source: { picked: [], sections: ['running'] } });
    const round = await roundTrip('board', { artifactId: board.id, header: buildWorkBoardArtifactHeaderV1(board), body: JSON.stringify(board) }, 'shared_action');
    const reopened = await round.reopen();
    const nextBoard = WorkBoardV1Schema.parse({ ...board, name: 'Release Board 2' });
    const next = round.publishNext({ title: nextBoard.name, header: buildWorkBoardArtifactHeaderV1(nextBoard),
        body: JSON.stringify(nextBoard) });
    // The copy's different id does not count as a local edit when a newer version is available.
    expect(await round.replaceCopy(next)).toMatchObject({ ok: true });
    expect(round.copyId).not.toBe(board.id);
    expect(JSON.parse(String(reopened.copy.body))).toMatchObject({ id: round.copyId });
    expect(reopened.status).toMatchObject({ state: 'update_available', locallyModified: false, currentVersion: round.source.version, latestVersion: '2' });
});

it('asks before a Store Board update drops the recipient’s picked Session and placement', async () => {
    const publisherPick = { kind: 'session' as const, qualifiedId: { serverId: 'publisher-home', id: 'private-release-session' } };
    const board = WorkBoardV1Schema.parse({ id: 'release-board', name: 'Release Board',
        source: { picked: [publisherPick], sections: ['running'] } });
    const round = await roundTrip('board', { artifactId: board.id, header: buildWorkBoardArtifactHeaderV1(board),
        body: JSON.stringify(board) }, 'shared_action');
    const recipientPick = { kind: 'session' as const, qualifiedId: { serverId: round.scope.serverId, id: 'my-release-session' } };
    const placement = { [buildWorkBoardItemKeyV1(recipientPick)]: { x: 36, y: 48 } };
    expect(JSON.parse(String((await round.reopen()).copy.body)).source.picked).toEqual([]);
    expect(await round.execute.confirmed('boards.apply', { intent: { kind: 'add_items', boardId: round.copyId,
        refs: [recipientPick], positionsByItemRef: placement } }, { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true });

    const nextBoard = WorkBoardV1Schema.parse({ ...board, name: 'Release Board 2', source: { ...board.source, picked: [] } });
    const next = round.publishNext({ title: nextBoard.name, header: buildWorkBoardArtifactHeaderV1(nextBoard), body: JSON.stringify(nextBoard) });

    expect(await round.replaceCopy(next)).toMatchObject({ ok: false, errorCode: 'store_copy_changed', effectAttempted: false });
    expect(JSON.parse(String((await round.reopen()).copy.body))).toMatchObject({
        name: board.name, source: { picked: [recipientPick] }, positionsByItemRef: placement,
    });

    expect(await round.replaceCopy(next, true)).toMatchObject({ ok: true, result: { artifactId: round.copyId } });
    expect(JSON.parse(String((await round.reopen(next.version)).copy.body))).toMatchObject({
        name: nextBoard.name, source: { picked: [] }, positionsByItemRef: {},
    });
});

it('retains a remapped Widget base and its lineage through a real Widget update and reopen', async () => {
    const widget = WidgetDefinitionV1Schema.parse({ v: 1, id: 'status-widget', name: 'Release status', inputs: { fields: [] },
        inputSchema: { type: 'object', additionalProperties: false }, sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
        provenance: { source: { kind: 'authored' } }, body: { kind: 'installed', surface: { pluginId: 'acme.widgets', localId: 'status' } } });
    const round = await roundTrip('widget', { artifactId: widget.id, header: buildWidgetDefinitionArtifactHeaderV1(widget), body: JSON.stringify(widget) });
    const pristine = await round.reopen();
    expect(round.copyId).not.toBe(widget.id);
    expect(pristine.status).toMatchObject({ state: 'update_available', locallyModified: false });
    expect(await round.execute.confirmed('widgets.definition.update', { account: round.scope, artifactId: round.copyId,
        patch: { name: 'My release status' } }, { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true });
    const edited = await round.reopen();
    expect(edited.lineage).toEqual(pristine.lineage);
    expect(edited.status).toMatchObject({ state: 'needs_choice', locallyModified: true });
});

it('asks before replacing a Widget’s private Resource input', async () => {
    const data = { kind: 'resource' as const, resource: { pluginId: 'com.acme.test', localId: 'counts' },
        inputSchema: { type: 'object', additionalProperties: false },
        outputSchema: { type: 'object', properties: { count: { type: 'number' } }, required: ['count'], additionalProperties: false } };
    const body = { kind: 'declarative' as const, document: { version: 1 as const, root: {
        kind: 'metric' as const, label: 'Count', value: { path: ['count'], type: 'number' as const }, data,
    } } };
    const widget = WidgetDefinitionV1Schema.parse({ v: 1, id: 'release-widget', name: 'Release count', inputs: { fields: [] },
        inputSchema: { type: 'object', additionalProperties: false }, sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
        provenance: { source: { kind: 'authored' } }, body });
    const round = await roundTrip('widget', { artifactId: widget.id, header: buildWidgetDefinitionArtifactHeaderV1(widget), body: JSON.stringify(widget) });
    expect(await round.execute.confirmed('widgets.definition.update', { account: round.scope, artifactId: round.copyId,
        patch: { body: { ...body, document: { ...body.document, root: { ...body.document.root, data: { ...data, input: {} } } } } } },
    { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true });
    const nextWidget = { ...widget, name: 'Release count 2' };
    const next = round.publishNext({ title: nextWidget.name, header: buildWidgetDefinitionArtifactHeaderV1(nextWidget), body: JSON.stringify(nextWidget) });

    expect(await round.replaceCopy(next)).toMatchObject({ ok: false, errorCode: 'store_copy_changed' });
    expect(JSON.parse(String((await round.reopen()).copy.body))).toMatchObject({ body: { document: { root: { data: { input: {} } } } } });
});

it('keeps Prompt lineage after editing the copied Prompt through its Action and reopening it', async () => {
    const round = await roundTrip('prompt', { header: { kind: 'prompt_doc.v2', v: 1, title: 'Release review' },
        body: JSON.stringify({ v: 1, markdown: 'Review the release.', createdAtMs: 1, updatedAtMs: 1 }) });
    const pristine = await round.reopen();
    expect(pristine.status).toMatchObject({ state: 'update_available', locallyModified: false });
    expect(await round.execute.confirmed('prompt_doc.update', { artifactId: round.copyId, title: 'Release review',
        markdown: 'Review my local release notes.', expectedRevision: { headerVersion: pristine.copy.headerVersion, bodyVersion: pristine.copy.bodyVersion } },
    { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true });
    const edited = await round.reopen();
    expect(edited.lineage).toEqual(pristine.lineage);
    expect(edited.status).toMatchObject({ state: 'needs_choice', locallyModified: true });
});

it('keeps a copied Prompt lineage after its real favorite Action and fresh reopen', async () => {
    const round = await roundTrip('prompt', { header: { kind: 'prompt_doc.v2', v: 1, title: 'Release review' },
        body: JSON.stringify({ v: 1, markdown: 'Review the release.', createdAtMs: 1, updatedAtMs: 1 }) });
    const pristine = await round.reopen();
    expect(pristine.status).toMatchObject({ state: 'update_available', locallyModified: false });
    expect(await round.execute.confirmed('prompt_doc.favorite.set', { artifactId: round.copyId, favorite: true },
        { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true });
    const reopened = await round.reopen();
    expect(reopened.copy.rawHeader).toMatchObject({ favorite: true });
    expect(reopened.copy.body).toBe(pristine.copy.body);
    expect(reopened.lineage).toEqual(pristine.lineage);
    expect(reopened.status).toMatchObject({ state: 'update_available', locallyModified: false, latestVersion: '2' });
    expect((await round.reopen(round.source.version)).status).toMatchObject({ state: 'up_to_date', locallyModified: false });
});

it('omits personal Prompt organization and favorite metadata from the actual published pack', async () => {
    const round = await roundTrip('prompt', { header: { kind: 'prompt_doc.v2', v: 1, title: 'Release review',
        favorite: true, tags: ['private-release'], folderId: 'private-folder' },
        body: JSON.stringify({ v: 1, markdown: 'Review the release.', createdAtMs: 1, updatedAtMs: 1 }) });
    expect(round.publishedHeader).toMatchObject({ kind: 'prompt_doc.v2', title: 'Release review' });
    expect(round.publishedHeader).not.toHaveProperty('favorite');
    expect(round.publishedHeader).not.toHaveProperty('tags');
    expect(round.publishedHeader).not.toHaveProperty('folderId');
});
