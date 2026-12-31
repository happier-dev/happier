import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { buildWorkBoardArtifactHeaderV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { buildWorkBoardItemKeyV1, WorkBoardV1Schema } from '@happier-dev/protocol/boards/workBoardV1';
import { buildWidgetDefinitionArtifactHeaderV1 } from '@happier-dev/protocol/widgets/widgetDefinitionArtifactV1';
import { WidgetDefinitionV1Schema } from '@happier-dev/protocol/widgets/widgetDefinitionV1';
import { RegistryCopyLineageV1Schema, CommunityIndexPublishInputV1Schema,
    COMMUNITY_INDEX_HTTP_PATH_V1, COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1, HAPPIER_COMMUNITY_SOURCE_ID,
    communityIndexListingUrlV1, evaluateStoreCopyUpdateV1,
    type CommunityIndexPublishInputV1, type Wave2CommunityArtifactKindV1 } from '@happier-dev/protocol/registries';
import { buildRoleArtifactHeaderV1, type RoleArtifactV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, ProviderConnectionsCatalogV1Schema,
    splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { DEFAULT_PROVIDER_SETTINGS_V1 } from '@happier-dev/protocol/providers/settings/v1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { hashWave2StoreCopyContentV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { standardCleanup } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createCommunityIndexUpdatesFixtureResponse } from '@/dev/testkit/fixtures/communityIndexUpdates';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installRealActionExecutorModuleLoader, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { APP_HAPPIER_COMMUNITY_SOURCE } from '@/registries/appRegistrySources';

const catalogUrl = APP_HAPPIER_COMMUNITY_SOURCE.url;
const updatesUrl = new URL(COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1, catalogUrl).href;

installDisconnectedServerSocketBoundary();
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { publishCommunityListingToDestination } = await import('@/sync/api/communityIndex/apiCommunityIndexPublisher');
const { adoptStoreWave2Artifact, updateStoreCopy } = await import('../community/adoptStoreItem');
const { Modal } = await import('@/modal');
const { t } = await import('@/text');
const { freezeArtifactForStore } = await import('./freezeArtifactForStore');
const { buildStorePublishInput } = await import('./storePublication');

/** The Account's one saved Provider connection, first read when something names it. */
const providerConnections = ProviderConnectionsCatalogV1Schema.parse({ ...splitProviderSettingsV1(DEFAULT_PROVIDER_SETTINGS_V1).catalog,
    connections: [{ v: 1, id: 'pc_release', source: { kind: 'contribution', contributionKey: 'acme.gateway/gateway' }, role: 'named',
        displayName: 'Release GLM', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }] });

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
            if (request.path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (request.method === 'GET' && request.path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) {
                return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: providerConnections } });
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
        if (url === updatesUrl && init?.method === 'POST') {
            const latest = publication;
            return createCommunityIndexUpdatesFixtureResponse(JSON.parse(String(init.body)), slug =>
                latest && slug === latest.slug ? { slug, status: 'live', kind, version: latest.version } : undefined);
        }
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

it('lets the recipient compare the exact Prompt texts before cancelling an edited-copy update', async () => {
    const round = await roundTrip('prompt', releasePrompt('Release review', 'Review the release.'));
    const { copy } = await round.reopen();
    expect(await round.execute.confirmed('prompt_doc.update', { artifactId: round.copyId, title: 'Release review',
        markdown: 'My own checklist.', expectedRevision: { headerVersion: copy.headerVersion, bodyVersion: copy.bodyVersion } },
    { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true });
    const next = round.publishNext(releasePrompt('Release review', 'Review the release and its notes.'));
    const opened = vi.spyOn(Modal, 'show').mockImplementation(config => {
        expect(config.props).toMatchObject({ oldText: 'My own checklist.', newText: 'Review the release and its notes.' });
        config.onRequestClose?.();
        return 'comparison';
    });
    const buttons = vi.spyOn(Modal, 'alertAsync').mockImplementation(async (_title, _message, choices) => {
        if (opened.mock.calls.length > 0) return;
        const compare = choices?.find(choice => choice.text === t('workflows.save.compare'));
        expect(compare).toBeDefined();
        compare?.onPress?.();
    });
    await expect(updateStoreCopy('prompt', next, round.copyId, round.recipientLifetime, 'Store item')).resolves.toBeNull();
    expect(opened).toHaveBeenCalledOnce();
    expect((await round.reopen()).lineage.source).toEqual(round.source);
    expect(JSON.parse(String((await round.reopen()).copy.body))).toMatchObject({ markdown: 'My own checklist.' });
    expect(round.recipientArtifactIds()).toEqual([round.copyId]);
    opened.mockRestore();
    buttons.mockRestore();
});

it('shows newly added binary files and different digests for changed binary files in a Skill copy', async () => {
    const title = 'Release review';
    const skillMarkdown = '---\nname: release-review\ndescription: Review a release.\n---\n\nReview the release.';
    const instructions = (text: string) => ({ path: 'SKILL.md', contentKind: 'utf8' as const,
        contentBase64: encodeBase64(new TextEncoder().encode(text)) });
    const binary = (path: string, value: number) => ({ path, contentKind: 'binary' as const,
        contentBase64: encodeBase64(Uint8Array.of(0xff, value)) });
    const first = binary('assets/checklist.bin', 1);
    const changed = binary(first.path, 2);
    const added = binary('assets/new.bin', 3);
    const bundle = (entries: readonly unknown[]) => ({ title,
        header: { v: 1, kind: 'prompt_bundle.v2', bundleSchemaId: 'skills.skill_md_v1', title },
        body: JSON.stringify({ v: 1, entries, createdAtMs: 1, updatedAtMs: 1 }) });
    const round = await roundTrip('promptBundle', bundle([instructions(skillMarkdown), first]));
    const { copy } = await round.reopen();
    const context = { surface: 'ui', authority: 'present_user' } as const;
    expect(await round.execute.confirmed('prompt_bundle.update', { artifactId: round.copyId, title,
        entries: [instructions(`${skillMarkdown}\nUse my checklist.`), first],
        expectedRevision: { headerVersion: copy.headerVersion, bodyVersion: copy.bodyVersion },
    }, context)).toMatchObject({ ok: true });
    const next = round.publishNext(bundle([instructions(skillMarkdown), changed, added]));
    const digest = (value: number) => computeSha256HexDigest(Uint8Array.of(0xff, value)).slice(0, 12);
    const opened = vi.spyOn(Modal, 'show').mockImplementation(config => {
        expect(config.props).toMatchObject({
            oldText: expect.stringMatching(new RegExp(`${first.path}[^\\n]*${digest(1)}`)),
            newText: expect.stringMatching(new RegExp(`${changed.path}[^\\n]*${digest(2)}[\\s\\S]*${added.path}[^\\n]*${digest(3)}`)),
        });
        config.onRequestClose?.();
        return 'comparison';
    });
    const buttons = vi.spyOn(Modal, 'alertAsync').mockImplementation(async (_title, _message, choices) => {
        if (opened.mock.calls.length === 0) choices?.find(choice => choice.text === t('workflows.save.compare'))?.onPress?.();
    });
    try {
        await expect(updateStoreCopy('promptBundle', next, round.copyId, round.recipientLifetime, 'Store item')).resolves.toBeNull();
        expect(opened).toHaveBeenCalledOnce();
        expect(JSON.parse(String((await round.reopen()).copy.body)).entries).toContainEqual(first);
    } finally {
        opened.mockRestore();
        buttons.mockRestore();
    }
});

it('uses the Role detail labels when comparing changed instructions and execution settings', async () => {
    const role: RoleArtifactV1 = { name: 'Release reviewer', instructions: roleInstructionsFromTextV1('Review the release.'),
        runsAs: { kind: 'session' }, workspaceWrites: 'allow', secondOpinion: 'off', enabled: true };
    const document = (value: RoleArtifactV1) => ({ title: value.name, header: buildRoleArtifactHeaderV1(value), body: JSON.stringify(value) });
    const round = await roundTrip('role', document(role));
    const { copy } = await round.reopen();
    expect(await round.execute.confirmed('roles.update', { roleId: round.copyId,
        expectedRevision: { headerVersion: copy.headerVersion, bodyVersion: copy.bodyVersion },
        role: { ...role, instructions: roleInstructionsFromTextV1('Read my release checklist.'), workspaceWrites: 'deny' },
    }, { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true });
    const next = round.publishNext(document({ ...role, secondOpinion: 'encouraged', automations: [{
        target: { kind: 'inline', definition: { version: 1, inputs: [], defaults: {}, blocks: [{
            kind: 'wait', id: 'notice', document: { text: 'Review daily release changes', references: [], attachments: [] },
        }] } },
        trigger: { kind: 'schedule', enabled: false,
            schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'UTC' } },
    }] }));
    const opened = vi.spyOn(Modal, 'show').mockImplementation(config => {
        expect(config.props).toMatchObject({
            oldText: expect.stringContaining(`${t('roles.settings.changeFilesTitle')} ·\u00A0${t('roles.settings.changeFilesNever')}`),
            newText: expect.stringContaining(t('roles.settings.secondOpinionEncouraged')),
        });
        // A saved Role reads whole, from its name on, wherever its first change is.
        expect(config.props).toMatchObject({ contextLines: expect.any(Number) });
        expect(config.props).toMatchObject({ oldText: expect.stringContaining('Read my release checklist.'),
            newText: expect.stringMatching(/Review daily release changes[\s\S]*0 9 \* \* \*/),
        });
        config.onRequestClose?.();
        return 'comparison';
    });
    const buttons = vi.spyOn(Modal, 'alertAsync').mockImplementation(async (_title, _message, choices) => {
        if (opened.mock.calls.length === 0) choices?.find(choice => choice.text === t('workflows.save.compare'))?.onPress?.();
    });
    try {
        await expect(updateStoreCopy('role', next, round.copyId, round.recipientLifetime, 'Store item')).resolves.toBeNull();
        expect(opened).toHaveBeenCalledOnce();
    } finally {
        opened.mockRestore();
        buttons.mockRestore();
    }
});

it.each([
    { edit: 'Skill title', oldFact: 'My release checklist', newFact: 'Release checklist', decision: 'cancel' },
    { edit: 'Skill file mode', oldFact: '0755', newFact: '0644', decision: 'replace' },
    { edit: 'Role execution intent', oldFact: 'review', newFact: 'task', decision: 'separate' },
    { edit: 'Role Provider binding', connectionId: 'pc_release', oldFact: 'Release GLM', newFact: 'GLM-4.7', decision: 'cancel' },
    { edit: 'Role Provider binding', connectionId: 'pc_deleted', oldFact: t('settingsProviders.detail.notFoundTitle'), newFact: 'GLM-4.7', decision: 'cancel' },
] as const)('shows a $edit edit before the person chooses $decision', async ({ edit, oldFact, newFact, decision, ...row }) => {
    const title = 'Release checklist';
    const skillMarkdown = '---\nname: release-checklist\ndescription: Check a release.\n---\n\nCheck the release.';
    const entries = [
        { path: 'SKILL.md', contentKind: 'utf8' as const, contentBase64: encodeBase64(new TextEncoder().encode(skillMarkdown)) },
        { path: 'check.sh', contentKind: 'utf8' as const, contentBase64: encodeBase64(new TextEncoder().encode('exit 0')), unixMode: 0o644 },
    ];
    const skill = { title, header: { v: 1, kind: 'prompt_bundle.v2', bundleSchemaId: 'skills.skill_md_v1', title },
        body: JSON.stringify({ v: 1, entries, createdAtMs: 1, updatedAtMs: 1 }) };
    const engine = { agentTargetKey: 'agent:claude', modelId: 'glm-4.7' };
    const role: RoleArtifactV1 = { name: title, instructions: roleInstructionsFromTextV1('Check the release.'),
        runsAs: { kind: 'background_run', intent: 'task' }, workspaceWrites: 'allow', secondOpinion: 'off', enabled: true,
        ...(edit === 'Role Provider binding' ? { engine } : {}) };
    const kind = edit === 'Skill title' || edit === 'Skill file mode' ? 'promptBundle' : 'role';
    const publication = kind === 'role'
        ? { title, header: buildRoleArtifactHeaderV1(role), body: JSON.stringify(role) }
        : skill;
    const round = await roundTrip(kind, publication);
    const { copy } = await round.reopen();
    const expectedRevision = { headerVersion: copy.headerVersion, bodyVersion: copy.bodyVersion };
    const context = { surface: 'ui', authority: 'present_user' } as const;
    if (kind === 'role') {
        const editedRole: RoleArtifactV1 = edit === 'Role execution intent'
            ? { ...role, runsAs: { kind: 'background_run', intent: 'review' } }
            : { ...role, engine: { ...engine, providerConnectionId: ProviderConnectionIdSchema.parse('connectionId' in row ? row.connectionId : '') } };
        expect(await round.execute.confirmed('roles.update', { roleId: round.copyId, expectedRevision, role: editedRole },
            context)).toMatchObject({ ok: true });
    } else {
        expect(await round.execute.confirmed('prompt_bundle.update', { artifactId: round.copyId, expectedRevision,
            title: edit === 'Skill title' ? oldFact : title,
            entries: edit === 'Skill file mode' ? entries.map(entry => entry.path === 'check.sh'
                ? { ...entry, unixMode: 0o755 } : entry) : entries,
        }, context)).toMatchObject({ ok: true });
    }
    const edited = await round.reopen();
    const next = round.publishNext(publication);
    const opened = vi.spyOn(Modal, 'show').mockImplementation(config => {
        expect(config.props).toMatchObject({
            oldText: expect.stringContaining(oldFact), newText: expect.stringContaining(newFact),
        });
        expect(config.props).not.toMatchObject({ newText: expect.stringContaining(oldFact) });
        if ('connectionId' in row) expect(JSON.stringify(config.props)).not.toContain(row.connectionId);
        config.onRequestClose?.();
        return 'comparison';
    });
    const buttons = vi.spyOn(Modal, 'alertAsync').mockImplementation(async (_title, _message, choices) => {
        if (opened.mock.calls.length === 0) choices?.find(choice => choice.text === t('workflows.save.compare'))?.onPress?.();
        else if (decision === 'replace') choices?.find(choice => choice.style === 'destructive')?.onPress?.();
        else if (decision === 'separate') {
            choices?.find(choice => choice.text === t('capabilities.store.community.listing.addSeparateCopy'))?.onPress?.();
        }
    });
    try {
        const updated = await updateStoreCopy(kind, next, round.copyId, round.recipientLifetime, title);
        expect(opened).toHaveBeenCalledOnce();
        const reopened = await round.reopen();
        if (decision === 'replace') {
            expect(updated).toBe(round.copyId);
            expect(reopened.lineage.source).toEqual(next);
            expect(JSON.parse(String(reopened.copy.body)).entries).toEqual(entries);
        } else {
            expect(reopened.lineage.source).toEqual(round.source);
            expect(reopened.copy.rawHeader).toEqual(edited.copy.rawHeader);
            expect(reopened.copy.body).toEqual(edited.copy.body);
            if (decision === 'cancel') {
                expect(updated).toBeNull();
                expect(round.recipientArtifactIds()).toEqual([round.copyId]);
            } else {
                expect(updated).toEqual(expect.any(String));
                expect(updated).not.toBe(round.copyId);
                expect(round.recipientArtifactIds()).toEqual([round.copyId, updated]);
            }
        }
    } finally {
        opened.mockRestore();
        buttons.mockRestore();
    }
});

it.each(['before comparison opens', 'while comparison is open'] as const)(
    'explains a newer edit %s and preserves it', async timing => {
        const round = await roundTrip('prompt', releasePrompt('Release review', 'Review the release.'));
        const edit = async (markdown: string) => {
            const { copy } = await round.reopen();
            expect(await round.execute.confirmed('prompt_doc.update', { artifactId: round.copyId, title: 'Release review', markdown,
                expectedRevision: { headerVersion: copy.headerVersion, bodyVersion: copy.bodyVersion } },
            { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true });
        };
        await edit('My checklist.');
        const next = round.publishNext(releasePrompt('Release review', 'Upstream changes.'));
        let localEdit: Promise<void> | undefined;
        const opened = vi.spyOn(Modal, 'show').mockImplementation(config => {
            localEdit = edit('My newest checklist.').finally(() => config.onRequestClose?.());
            return 'comparison';
        });
        const buttons = vi.spyOn(Modal, 'alertAsync').mockImplementation(async (_title, _message, choices) => {
            if (opened.mock.calls.length > 0) {
                await localEdit;
                choices?.find(choice => choice.style === 'destructive')?.onPress?.();
            } else {
                if (timing === 'before comparison opens') await edit('My newest checklist.');
                choices?.find(choice => choice.text === t('workflows.save.compare'))?.onPress?.();
            }
        });
        try {
            await expect(updateStoreCopy('prompt', next, round.copyId, round.recipientLifetime, 'Store item')).rejects.toMatchObject({
                code: 'version_mismatch', message: t('artifacts.browser.conflict.body'),
            });
            expect(opened).toHaveBeenCalledTimes(timing === 'before comparison opens' ? 0 : 1);
            expect(JSON.parse(String((await round.reopen()).copy.body)).markdown).toBe('My newest checklist.');
        } finally {
            opened.mockRestore();
            buttons.mockRestore();
        }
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
        const confirmUpdate = () => updateStoreCopy('prompt', next, round.copyId, round.recipientLifetime, 'Store item');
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
