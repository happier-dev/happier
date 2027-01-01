import { readPortableCrewAccountPurposesV1 } from '@happier-dev/protocol/artifacts/portableCrewV1';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { mergeThemeProfileDocumentEdit, parseThemeProfileDocument } from '@happier-dev/protocol/account/settings/themeProfiles';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { createThemeProfileArtifactAdapter } from '@/theme/profiles/themeProfileArtifactAdapter';

import { PLUGIN_MANIFEST as STARTERS_MANIFEST } from '@happier-dev/plugins-bot-templates/manifest';
import { listBundledBotTemplates, readBundledBotTemplate } from '@happier-dev/plugins-bot-templates/catalog';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ArtifactOwnerV1Schema } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { freezeWave2StoreArtifactContentV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { isLaunchProfileV2 } from '@happier-dev/protocol/profiles/read';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { buildLaunchProfileArtifactHeaderV1, LaunchProfileArtifactV1Schema, readLaunchProfileArtifactV1 } from '@happier-dev/protocol/launchProfiles/launchProfileArtifactV1';
import { LAUNCH_PROFILE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { projectSessionSpawnStartV1 } from '@happier-dev/protocol/sessions/creation/projectSessionSpawnStartV1';
import { openCrewStartDocumentsV1 } from '@happier-dev/protocol/sessions/crews/openCrewStartDocumentsV1';
import {
    PROFILE_RECORD_READ_ROUTE_V1, PROFILE_RECORDS_ROUTE_V1, ProfileRowMutationV1Schema, ProfileRowReadRequestV1Schema,
    type ProfileRowV1,
} from '@happier-dev/protocol/profiles/profileRecordSchemaV1';
import { PROFILE_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/profiles/profileActionsV1';
import { AUTHORING_MEMORY_ROUTE_V1, AuthoringMemoryListResponseV1Schema } from '@happier-dev/protocol/account/authoringMemory';
import { CrewActionOutputSchemasV1 } from '@happier-dev/protocol/sessions';
import { buildWorkBoardArtifactHeaderV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { WorkBoardV1Schema } from '@happier-dev/protocol/boards/workBoardV1';
import { projectBotTemplateArtifactHeaderV1, readBotTemplateArtifactV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import {
    COMMUNITY_INDEX_HTTP_PATH_V1, COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1,
    CommunityIndexPublishInputV1Schema, CommunityIndexRepublishInputV1Schema,
    HAPPIER_COMMUNITY_SOURCE_ID, communityIndexListingUrlV1,
    type CommunityIndexPublishInputV1,
} from '@happier-dev/protocol/registries';

import { readCrewReferencedDocuments } from '@/components/settings/crews/readCrewReferencedDocuments';
import { portableSetupOmissionLabel } from '@/components/profiles/portableSetupOmissionLabel';
import { standardCleanup } from '@/dev/testkit';
import { createCommunityIndexUpdatesFixtureResponse } from '@/dev/testkit/fixtures/communityIndexUpdates';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installRealActionExecutorModuleLoader, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

installDisconnectedServerSocketBoundary();
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { publishCommunityListingToDestination, publishCommunityListingVersionToDestination, storePublishDestinationIndexUrl } = await import('@/sync/api/communityIndex/apiCommunityIndexPublisher');
const { adoptStoreWave2Artifact, prepareStoreCrewDraft } = await import('../community/adoptStoreItem');
const { preparePortableCrewDraft } = await import('@/components/settings/crews/preparePortableCrewDraft');
const { freezeArtifactForStore, recordArtifactPublishedAs } = await import('./freezeArtifactForStore');
const { buildStorePublishInput } = await import('./storePublication');

const publisher = 'crew-publisher';
const indexOrigin = 'https://api.happier.dev';
const catalogUrl = `${indexOrigin}${COMMUNITY_INDEX_HTTP_PATH_V1}/catalog.json`;
const recipient = 'crew-recipient';
const dispositions: Array<() => void | Promise<void>> = [];
const privateRole = { ...BUILT_IN_ROLES_V1.builder, name: 'Release coordinator', instructions: roleInstructionsFromTextV1('Read the release changelog.') };

afterEach(async () => {
    try {
        for (const dispose of dispositions.splice(0).reverse()) await dispose();
    } finally { await standardCleanup(); }
});

async function setup() {
    dispositions.push(await installRealActionExecutorModuleLoader());
    const artifactStores = new Map([publisher, recipient].map(accountId =>
        [accountId, createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' })]));
    const catalog = createPromptLibraryCatalogBoundary();
    const profileRows = new Map([publisher, recipient].map(id => [id, new Map<string, ProfileRowV1>()]));
    const published: CommunityIndexPublishInputV1[] = [];
    const publicRequests: Array<{ url: string; authorization: string | null }> = [];
    const recipientArtifactWrites: string[] = [];
    const recipientPresetWrites: string[] = [];
    let refuseCrewWrite: string | undefined;
    let onRecipientArtifactWrite: ((request: unknown) => Promise<Response | undefined>) | undefined;
    const served = await serveActionHomes({
        homes: [{ key: 'home', serverUrl: indexOrigin, accountId: publisher, currentAccount: true }],
        async route(request) {
            if (request.accountId === recipient && request.path.startsWith('/v1/artifacts')
                && ((request.method === 'POST' && request.path === '/v1/artifacts')
                    || ['PATCH', 'PUT', 'DELETE'].includes(request.method))) {
                recipientArtifactWrites.push(request.method);
                const refusal = await onRecipientArtifactWrite?.(request.body);
                if (refusal) return refusal;
                if (refuseCrewWrite && request.method === 'POST' && request.body
                    && typeof request.body === 'object' && Reflect.get(request.body, 'id') === refuseCrewWrite) {
                    refuseCrewWrite = undefined;
                    return Response.json({ error: 'artifact_storage_quota_exceeded' }, { status: 413 });
                }
            }
            const listingsPath = `${COMMUNITY_INDEX_HTTP_PATH_V1}/listings`;
            const previous = published.find(value => request.path === `${listingsPath}/${value.slug}/versions`);
            if (request.method === 'POST' && (request.path === listingsPath || previous)) {
                const input = previous
                    ? { ...previous, ...CommunityIndexRepublishInputV1Schema.parse(request.body) }
                    : CommunityIndexPublishInputV1Schema.parse(request.body);
                if (!previous && published.some(value => value.slug === input.slug)) {
                    return Response.json({ error: 'slug_taken' }, { status: 409 });
                }
                if ('artifactKind' in input.payload) {
                    expect(freezeWave2StoreArtifactContentV1(input.payload.kind, input.payload)).toMatchObject({
                        header: input.payload.header, body: input.payload.body,
                    });
                }
                published.push(input);
                return Response.json({ slug: input.slug, version: input.version, ...(previous ? { status: 'live' } : {}) }, { status: 201 });
            }
            if (request.path === AUTHORING_MEMORY_ROUTE_V1 && request.method === 'GET') {
                return Response.json(AuthoringMemoryListResponseV1Schema.parse({ rows: [] }));
            }
            const rows = profileRows.get(request.accountId ?? '');
            if (rows && request.path === '/v1/account/entity-rows/profiles') {
                return Response.json({ status: 'listed', rows: [...rows.values()], nextCursor: null,
                    complete: true, diagnostics: [], referenceGuardRevision: rows.size || 'absent', transferControl: { status: 'absent' } });
            }
            if (rows && request.path === PROFILE_RECORD_READ_ROUTE_V1 && request.method === 'POST') {
                const { id, includeTransferControl } = ProfileRowReadRequestV1Schema.parse(request.body);
                const row = rows.get(id);
                const read = row?.content ? { status: 'present', revision: row.revision, content: row.content } : { status: 'absent' };
                return Response.json(includeTransferControl ? { row: read, transferControl: { status: 'absent' } } : read);
            }
            if (rows && request.path === PROFILE_RECORDS_ROUTE_V1 && request.method === 'POST') {
                const mutation = ProfileRowMutationV1Schema.parse(request.body);
                if (request.accountId === recipient) recipientPresetWrites.push(mutation.id);
                const current = rows.get(mutation.id);
                if (mutation.expectedRevision !== (current?.revision ?? 'absent')) {
                    return Response.json({ status: 'conflict', revision: current?.revision ?? 'absent' });
                }
                const revision = (current?.revision ?? 0) + 1;
                rows.set(mutation.id, { id: mutation.id, revision, content: mutation.content });
                return Response.json({ status: 'updated', revision, cursor: revision, referenceGuardRevision: rows.size });
            }
            if (rows && request.path.endsWith('/profiles/transfer')) return Response.json({ status: 'absent' });
            if (rows && request.path.endsWith('/profiles/reference-guard')) {
                return Response.json({ status: 'ready', revision: rows.size || 'absent' });
            }
            const init = {
                method: request.method, headers: request.headers,
                ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
            };
            const store = artifactStores.get(request.accountId ?? '');
            const response = await catalog.handle(request.path, init)
                ?? await store?.handle(request.path + request.url.search, init)
                ?? undefined;
            // The common boundary stores Account rows. A Team create acknowledges Team ownership instead.
            if (request.method === 'POST' && request.path === '/v1/artifacts' && response?.ok && store
                && request.body && typeof request.body === 'object') {
                const owner = ArtifactOwnerV1Schema.safeParse(Reflect.get(request.body, 'owner')).data;
                if (owner?.kind === 'team') {
                    const row = store.read(String(Reflect.get(request.body, 'id')));
                    if (!row) throw new Error('Artifact create did not store its row');
                    const { ownerAccountId: _accountId, ...content } = row;
                    const teamRow = { ...content, owner, access: 'edit' as const, canManageGrants: true, canDelete: true };
                    store.replaceStoredRow(teamRow);
                    return Response.json({ ...teamRow, created: Reflect.get(await response.json(), 'created') });
                }
            }
            return response;
        },
    });
    dispositions.push(served.dispose);
    setRuntimeFetch(async (input, init) => {
        const url = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
        if (url === new URL(COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1, catalogUrl).href && init?.method === 'POST') {
            return createCommunityIndexUpdatesFixtureResponse(JSON.parse(String(init.body)), slug => {
                const latest = published.filter(value => value.slug === slug).at(-1);
                return latest ? { slug, status: 'live', kind: latest.kind, version: latest.version } : undefined;
            });
        }
        const publication = published.find(value => url === communityIndexListingUrlV1(
            catalogUrl, value.slug, value.version));
        if (!publication) return served.fetch(input, init);
        publicRequests.push({ url, authorization: new Headers(init?.headers).get('authorization') });
        return Response.json({
            fetchedAt: 1,
            summary: { sourceId: HAPPIER_COMMUNITY_SOURCE_ID, kind: publication.payload.kind, itemId: publication.slug,
                version: publication.version, title: publication.title, publisher: { name: publication.publisherByline } },
            payload: publication.payload,
        });
    });
    const scope = { serverId: served.homes.home!.id, accountId: publisher };
    const execute = scopedHomeActionExecutor(scope);
    const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
    async function publish(artifactId: string, listingTitle?: string) {
        const signal = new AbortController().signal;
        const frozen = await freezeArtifactForStore(scope, artifactId, signal);
        if (!frozen) throw new Error('Artifact could not be frozen by the Store projection');
        const input = buildStorePublishInput({
            title: listingTitle ?? frozen.name, summary: 'Reusable release preparation', description: '', byline: 'Public publisher',
            tags: 'release', licence: 'cc0', customLicence: '',
        }, frozen.publication);
        if (!input) throw new Error('No publish input from the frozen projection');
        const destination = { kind: 'home', id: scope.serverId, label: 'Home', scope } as const;
        const result = frozen.publishedAs
            ? await publishCommunityListingVersionToDestination(destination, frozen.publishedAs.listingId,
                { version: input.version, payload: input.payload }, signal)
            : await publishCommunityListingToDestination(destination, input, signal);
        if (!result.ok) throw new Error(`Store publication refused: ${result.failure.code}`);
        expect(result.value.version).toBe(input.version);
        if (input.kind === 'crew') {
            expect(await recordArtifactPublishedAs(scope, artifactId, {
                listingId: result.value.slug, indexUrl: storePublishDestinationIndexUrl(destination),
            }, signal)).toBe(true);
        }
        return { frozen, publicPayload: published.at(-1)!.payload,
            source: { sourceId: HAPPIER_COMMUNITY_SOURCE_ID, itemId: result.value.slug, version: result.value.version } };
    }
    const invoke = (actionId: ActionId, input: unknown) => execute.confirmed(actionId, input, context);
    async function createRole() {
        const outcome = await invoke('roles.create', { role: privateRole });
        if (!outcome.ok) throw new Error(`roles.create refused: ${outcome.errorCode}`);
        return RoleActionOutputSchemasV1['roles.create'].parse(outcome.result).roleId;
    }
    return { served, scope, publish, execute: invoke, artifactStores, createRole, publicRequests, recipientArtifactWrites, recipientPresetWrites,
        refuseNextCrewWrite: (id: string) => { refuseCrewWrite = id; },
        onRecipientArtifactWrite: (callback: typeof onRecipientArtifactWrite) => { onRecipientArtifactWrite = callback; },
    };
}

function crewIdFromResult(outcome: ActionExecuteResult): string {
    if (!outcome.ok) {
        throw new Error(`crews.create refused: ${outcome.errorCode}`);
    }
    return CrewActionOutputSchemasV1['crews.create'].parse(outcome.result).crewId;
}

it('previews the omitted private Role and prepares a start from the adopted standalone Preset', async () => {
    const { scope, publish, served, createRole } = await setup();
    const roleId = await createRole();
    const profileId = randomUUID();
    const content = LaunchProfileArtifactV1Schema.parse({ kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1, profile: {
        v: SESSION_PRESET_BODY_VERSION, id: profileId, name: 'Release notes', createdAt: 1, updatedAt: 1,
        startsAs: { kind: 'role', roleId },
    } });
    const publisherAccount = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    const { artifactId } = await publisherAccount.createArtifactDocument({
        artifactId: randomUUID(), header: buildLaunchProfileArtifactHeaderV1(content), body: JSON.stringify(content),
    }).finally(() => publisherAccount.dispose());
    const { frozen, source } = await publish(artifactId);
    expect(frozen.publication.removed).toContainEqual({ label: portableSetupOmissionLabel('role') });

    await served.switchAccount('home', recipient);
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, { ...scope, accountId: recipient });
    try {
        const copyId = await adoptStoreWave2Artifact('launchProfile', source, account.accountLifetime);
        const copy = await account.readArtifact(copyId, { fresh: true });
        if (!copy || !copy.rawHeader || typeof copy.body !== 'string') throw new Error('The copied Preset did not reopen');
        const installed = readLaunchProfileArtifactV1({ artifactId: copyId, header: copy.rawHeader, body: copy.body });
        if (!installed || !isLaunchProfileV2(installed.profile)) throw new Error('The copied Preset could not be opened');
        expect(installed.profile).not.toHaveProperty('startsAs');
        const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
        const key = buildBackendTargetKeyV2(agentTarget);
        expect(projectSessionSpawnStartV1({
            agentTarget, directory: { kind: 'managed' }, executionTarget: { serverId: scope.serverId, machineId: 'recipient-machine' },
        }, {
            documents: { preset: installed.profile },
            routingFor: candidate => candidate === key ? { target: agentTarget, key } : undefined,
            managed: {},
        })).toMatchObject({ ok: true });
    } finally { account.dispose(); }
});

it('publishes a portable Board and copies it into an unrelated recipient Account', async () => {
    const { scope, publish, served, publicRequests, artifactStores, recipientArtifactWrites } = await setup();
    const board = WorkBoardV1Schema.parse({
        id: 'release-board', name: 'Release Board', source: { picked: [], filter: {
            show: ['sessions'], startedBy: [], scope: 'all_accessible', attention: 'any',
            homeServerIds: [], audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, source: 'all',
            machines: { include: [{ serverId: 'private-home', machineId: 'private-machine' }], exclude: [] },
        } },
    });
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    const receipt = await account.createArtifactDocument({
        artifactId: board.id, header: buildWorkBoardArtifactHeaderV1(board), body: JSON.stringify(board),
    }).finally(() => account.dispose());
    const { publicPayload, source } = await publish(receipt.artifactId);
    expect(publicPayload.kind).toBe('board');
    expect(JSON.stringify(publicPayload)).not.toContain('private-machine');
    expect(JSON.stringify(publicPayload)).not.toContain('private-home');
    await served.switchAccount('home', recipient);
    const recipientAccount = await captureLazyActionAccountContext(scope.serverId, undefined, undefined,
        { serverId: scope.serverId, accountId: recipient });
    try {
        const copied = await adoptStoreWave2Artifact('board', source, recipientAccount.accountLifetime);
        expect(copied).not.toBe(receipt.artifactId);
        expect(artifactStores.get(recipient)?.list().map(row => row.id)).toEqual([copied]);
        expect(recipientArtifactWrites).toEqual(['POST']);
        const rawBody = artifactStores.get(recipient)?.readPlainBody(copied);
        expect(WorkBoardV1Schema.parse(JSON.parse(rawBody ?? 'null'))).toMatchObject({ id: copied, name: board.name });
        expect(publicRequests).toEqual([{ url: communityIndexListingUrlV1(catalogUrl, source.itemId, source.version),
            authorization: null }]);
    } finally { recipientAccount.dispose(); }
});

it('creates and reads the private Role through the signed publisher scope', async () => {
    const { createRole, execute } = await setup();
    const roleId = await createRole();
    expect(await execute('roles.get', { roleId })).toMatchObject({ ok: true, result: { roleId, role: privateRole } });
});

it('copies a published Bot template from the Store in one step', async () => {
    const { scope, publish, served, artifactStores, publicRequests, recipientArtifactWrites } = await setup();
    const entry = listBundledBotTemplates().find(item => item.source.contributionId === 'release-captain');
    const bundled = entry && readBundledBotTemplate(entry.source);
    if (!bundled) throw new Error('The bundled Release Captain template is unavailable');
    const artifact = { v: 1, state: 'released', release: bundled.release } as const;
    const publisherAccount = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    const { artifactId } = await publisherAccount.createArtifactDocument({
        artifactId: randomUUID(), header: projectBotTemplateArtifactHeaderV1(artifact), body: JSON.stringify(artifact),
    }).finally(() => publisherAccount.dispose());
    const { source } = await publish(artifactId);
    await served.switchAccount('home', recipient);
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined,
        { serverId: scope.serverId, accountId: recipient });
    try {
        const copyId = await adoptStoreWave2Artifact('botTemplate', source, account.accountLifetime);
        const copy = await account.readArtifact(copyId, { fresh: true });
        if (!copy) throw new Error('The recipient could not reopen the copied Bot template');
        expect(artifactStores.get(recipient)?.list().map(row => row.id)).toEqual([copyId]);
        const copiedTemplate = readBotTemplateArtifactV1({ header: copy.rawHeader, body: copy.body });
        expect(copiedTemplate).toMatchObject({
            state: 'released', release: { content: { identity: bundled.release.content.identity } },
        });
        expect(copy.rawHeader?.storeCopy).toMatchObject({ lineage: { source } });
        expect(publicRequests).toHaveLength(1);
        expect(recipientArtifactWrites).toEqual(['POST']);
    } finally { account.dispose(); }
});

it('opens a bundled plugin starter as a draft and saves it through the recipient Actions', async () => {
    const { scope, artifactStores, execute } = await setup();
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    try {
        const starter = STARTERS_MANIFEST.contributes?.crews?.find(entry => entry.id === 'release-review');
        if (!starter) throw new Error('The bundled starter is missing from its plugin contribution');
        const draft = await preparePortableCrewDraft(starter.copy, scope);
        expect(draft.roles.find(entry => entry.roleId === draft.crew.lead?.roleId)?.role.name).toBe('Release lead');
        expect(artifactStores.get(publisher)?.list()).toEqual([]);
        const crewId = crewIdFromResult(await draft.save({ ...draft.crew, name: 'Our release reviews' }));
        expect(await execute('crews.get', { crewId })).toMatchObject({
            ok: true, result: { crew: { name: 'Our release reviews', members: starter?.copy.crew.members.map(({ label }) => ({ label })) } },
        });
        expect(await execute('roles.get', { roleId: draft.crew.lead?.roleId })).toMatchObject({
            ok: true, result: { role: { name: 'Release lead' } },
        });
    } finally { account.dispose(); }
});

it('writes independent Team Preset copies together and reuses successes after a refusal', async () => {
    const fixture = await setup();
    await fixture.served.switchAccount('home', recipient);
    const scope = { ...fixture.scope, accountId: recipient };
    const owner = { kind: 'team', teamId: 'release-team' } as const;
    const presets = ['Release review', 'Release notes'].map((name, at) =>
        LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: `preset-${at + 1}`, name, createdAt: 1, updatedAt: 1 }));
    const draft = await preparePortableCrewDraft({ v: 1, roles: [], presets, crew: { name: 'Release',
        members: presets.map((preset, at) => ({ rowId: `row-${at + 1}`, as: 'session' as const, label: preset.name, job: 'Help',
            setup: { kind: 'preset' as const, presetId: preset.id, presetName: preset.name } })),
    } }, scope);
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const issued: string[] = [];
    fixture.onRecipientArtifactWrite(async body => {
        const id = String(Reflect.get(Object(body), 'id'));
        expect(Reflect.get(Object(body), 'owner')).toEqual(owner);
        issued.push(id);
        await held;
        return id === issued[1] ? Response.json({ error: 'artifact_storage_quota_exceeded' }, { status: 413 }) : undefined;
    });
    const saving = draft.save(draft.crew, owner);
    try {
        await vi.waitFor(() => expect(issued).toHaveLength(2));
    } finally {
        release();
        await saving;
    }
    expect(await saving).toMatchObject({ ok: false });
    expect(fixture.artifactStores.get(recipient)?.list().map(row => row.id)).toEqual([issued[0]]);

    fixture.onRecipientArtifactWrite(undefined);
    fixture.recipientArtifactWrites.length = 0;
    const result = await draft.save(draft.crew);
    expect(result).toMatchObject({ ok: true, result: { crewId: expect.any(String) } });
    expect(fixture.recipientArtifactWrites).toEqual(['POST', 'POST']);
    const rows = fixture.artifactStores.get(recipient)?.list();
    expect(rows?.map(row => row.owner)).toEqual([owner, owner, owner]);
    expect(rows?.map(row => row.id)).toContain(issued[0]);
    expect(result).toMatchObject({ result: { crewId: rows?.at(-1)?.id } });
});

it('publishes the Crew branches, private Role and Preset for another Account (Presets and Crews U3, U5, U12, F15)', async () => {
    const fixture = await setup();
    const { createRole, execute, publish, served, artifactStores, publicRequests, recipientArtifactWrites,
        recipientPresetWrites, refuseNextCrewWrite } = fixture;
    const roleId = await createRole();
    const lead = { rowId: 'lead', as: 'session', roleId, job: 'Coordinate the release' };
    const branchNeed = { key: 'verification', name: 'Verification service', serviceId: 'verification',
        requirement: 'required', purpose: 'Verify the metadata', skipConsequence: 'The result stays unverified' };
    const referenceId = crewIdFromResult(await execute('crews.create' as ActionId, { crew: {
        name: 'Release checks', lead, needs: { connectedAccounts: [branchNeed], software: [], mcpServers: [] }, members: [{ rowId: 'check', as: 'subagent', label: 'Check the release', job: 'Review the changelog' }],
    } }));
    const presetId = randomUUID();
    const now = Date.now();
    const presetName = 'Private Release review';
    const homeId = 'private-release-home';
    const machineId = 'private-release-machine';
    const path = '/home/author/private-release';
    const privateEnvironment = 'author-environment-value';
    const rawEnvironment = 'author-unmarked-environment-value';
    const toolDirectory = '/home/author/private-review-notes';
    const configuration = {
        mode: { value: null, updatedAtMs: 0 },
        model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: null, updatedAtMs: 0 },
        options: {},
        allowedTools: ['Glob', `Read(${toolDirectory})`],
        unlistedTools: 'ask',
    };
    const privateConnection = 'author-provider-source';
    const privateModel = 'author-only-model';
    const privateGroup = 'author-account-group';
    const privateMcpServer = 'author-selected-mcp';
    const excludedMcpServer = 'author-excluded-mcp';
    const configuredAgentId = 'author-agent-definition';
    const personalTarget = buildBackendTargetKeyV2({ kind: 'backend', backendId: configuredAgentId, configuredBackendId: configuredAgentId });
    const purpose = { consumer: { pluginId: 'happier.test.release', localId: 'release' }, purpose: 'release' };
    const needs = { software: [], mcpServers: [], connectedAccounts: [{
        key: 'release', name: 'Release service', serviceId: 'release', requirement: 'required',
        purpose: 'Read release history', skipConsequence: 'Cannot verify the release',
    }] };
    expect(await execute('launch_profiles.create', { expectedRevision: 'absent', profile: {
        v: 3, id: presetId, name: presetName, createdAt: now, updatedAt: now,
        startsAs: { kind: 'role', roleId },
        extraEnvironmentVariables: [
            { name: 'RELEASE_TOKEN', value: privateEnvironment },
            { name: 'RELEASE_PROFILE', value: rawEnvironment },
        ],
        configuration,
        preferredModelSelection: { v: 1, updatedAt: now, ref: {
            agentTargetKey: 'codex', providerConnectionId: privateConnection, modelId: privateModel,
        } },
        connectedAccounts: [{ purpose, choice: { account: 'personal', target: {
            kind: 'group', groupId: privateGroup, service: { pluginId: 'happier.test.release', localId: 'release' },
        } } }],
        toolCalls: 'hidden',
        capabilitySelection: { mcp: {
            forceIncludeServerIds: [privateMcpServer, excludedMcpServer],
            forceExcludeServerIds: [excludedMcpServer],
        } },
        placement: { fixed: { serverId: homeId, machineId }, directoryIntent: { kind: 'path', path } },
    } })).toMatchObject({ ok: true, result: { status: 'updated', id: presetId } });
    const privatePreset = await execute('launch_profiles.read', { id: presetId });
    expect(privatePreset, JSON.stringify(privatePreset)).toMatchObject({ ok: true });
    if (!privatePreset.ok) return;
    expect(PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.read'].parse(privatePreset.result)).toMatchObject({
        status: 'present', profile: {
            configuration, extraEnvironmentVariables: expect.arrayContaining([expect.objectContaining({ name: 'RELEASE_PROFILE', value: rawEnvironment })]),
        },
    });
    const crewId = crewIdFromResult(await execute('crews.create' as ActionId, { crew: {
        name: 'Publish the release',
        lead: { ...lead, setup: { kind: 'preset', presetId, presetName } }, needs,
        members: [{
            rowId: 'delegate', as: 'session', label: 'Verification lead', job: 'Start the checks',
            setup: { kind: 'crew', crewId: referenceId, crewName: 'Release checks' },
        }, {
            rowId: 'review', as: 'session', roleId, label: 'Release reviewer', job: 'Review the prepared release',
            setup: { kind: 'preset', presetId, presetName },
        }, {
            rowId: 'check-notes', parentRowId: 'review', as: 'subagent', label: 'Check notes', job: 'Review the generated notes',
        }, {
            rowId: 'verify-setup', as: 'session', label: 'Verify the setup', job: 'Check the setup',
            setup: { kind: 'custom', setup: { preferredAgentTargetKey: personalTarget } },
        }],
    } }));
    const { frozen, publicPayload, source } = await publish(crewId);
    expect(frozen.publication.removed?.map(item => item.label)).toHaveLength(6);
    const copiedNeeds = { ...needs, connectedAccounts: [...needs.connectedAccounts, branchNeed] };
    expect(frozen.publication.crew).toMatchObject({ roles: 1, presets: 1, rows: 6, needs: copiedNeeds });
    expect(new Set(frozen.publication.crew?.omissions)).toEqual(new Set(['placement', 'model', 'environment', 'accounts', 'agent', 'tools']));
    expect(publicPayload.kind).toBe('crew');
    if (publicPayload.kind !== 'crew') throw new Error('Missing Crew publication');
    const bytes = JSON.stringify(publicPayload);
    for (const privateValue of [roleId, referenceId, crewId, presetId, homeId, machineId, path,
        privateEnvironment, rawEnvironment, toolDirectory, privateConnection, privateModel, privateGroup, configuredAgentId,
        privateMcpServer, excludedMcpServer]) {
        expect(bytes).not.toContain(privateValue);
    }
    expect(bytes).toContain('Read the release changelog.');
    expect(bytes).toContain('Review the changelog');
    expect(bytes).toContain('Review the generated notes');
    expect(JSON.parse(publicPayload.body)).toMatchObject({ presets: [
        { configuration: { allowedTools: ['Glob'], unlistedTools: 'ask' } },
    ] });
    const withBoundPermission = JSON.parse(publicPayload.body);
    withBoundPermission.presets[0].configuration.allowedTools.push(`Read(${toolDirectory})`);
    expect(freezeWave2StoreArtifactContentV1('crew', {
        header: publicPayload.header, body: JSON.stringify(withBoundPermission),
    })).toBeNull();
    const changed = JSON.parse(publicPayload.body);
    changed.presets[0].placement = { fixed: { serverId: homeId, machineId }, directoryIntent: { kind: 'path', path } };
    expect(freezeWave2StoreArtifactContentV1('crew', { header: publicPayload.header, body: JSON.stringify(changed) })).toBeNull();

    const opened = await execute('crews.get', { crewId });
    if (!opened.ok) throw new Error(opened.errorCode);
    const original = CrewActionOutputSchemasV1['crews.get'].parse(opened.result);
    expect(await readCrewReferencedDocuments(fixture.scope, original.crew)).toEqual([
        { artifactId: roleId, kind: 'role.v1', title: 'Release coordinator' },
        { presetId, kind: 'launch-profile.v1', title: presetName },
        { artifactId: referenceId, kind: 'crew.v1', title: 'Release checks' },
    ]);
    expect(readPortableCrewAccountPurposesV1(frozen.publication.crew!.copy, () => [])).toEqual([purpose]);
    expect(frozen.publication.crew).toMatchObject({ mcpServerIds: [privateMcpServer] });
    expect(frozen.publication.crew?.authoredNeeds).toEqual(needs);
    const chosenNeeds = { ...needs, connectedAccounts: [] };
    const laterNeeds = { ...chosenNeeds, connectedAccounts: [branchNeed] };
    expect(await execute('crews.update', { crewId, expectedRevision: original.revision,
        crew: { ...original.crew, needs: chosenNeeds, description: 'Includes the new release checklist' },
    })).toMatchObject({ ok: true });
    const later = await publish(crewId, frozen.name);
    expect(later.frozen.publication.crew).toMatchObject({ authoredNeeds: chosenNeeds, needs: laterNeeds });
    expect(later.source.itemId).toBe(source.itemId);
    expect(later.source.version).not.toBe(source.version);
    await served.switchAccount('home', recipient);
    const scope = { serverId: served.homes.home!.id, accountId: recipient };
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    const recipientExecute = scopedHomeActionExecutor(scope);
    try {
        const abandoned = await prepareStoreCrewDraft(source, account.accountLifetime);
        expect(abandoned.crew.needs).toEqual(copiedNeeds);
        expect(abandoned.storeCopy).toMatchObject({ title: frozen.name, publisherName: 'Public publisher', lineage: { source } });
        const previewedPreset = abandoned.crew.members.find(row => row.setup?.kind === 'preset')?.setup;
        expect(previewedPreset?.kind).toBe('preset');
        expect(abandoned.presets.find(preset => previewedPreset?.kind === 'preset' && preset.id === previewedPreset.presetId)?.name)
            .toBe(previewedPreset?.kind === 'preset' ? previewedPreset.presetName : undefined);
        expect(abandoned.crew.description).toBeUndefined();
        expect(artifactStores.get(recipient)?.list()).toEqual([]);
        expect(recipientArtifactWrites).toEqual([]);
        expect(recipientPresetWrites).toEqual([]);

        const draft = await prepareStoreCrewDraft(source, account.accountLifetime);
        refuseNextCrewWrite(draft.crewId);
        const refused = await draft.save(draft.crew);
        expect(refused.ok).toBe(false);
        const rolesBeforeRetry = artifactStores.get(recipient)?.list().map(row => row.id);
        expect(rolesBeforeRetry).toEqual([draft.crew.lead?.roleId]);
        const copyId = crewIdFromResult(await draft.save({ ...draft.crew, name: 'Our release' }));
        expect(artifactStores.get(recipient)?.list().map(row => row.id)).toEqual([draft.crew.lead?.roleId, copyId]);
        expect(recipientPresetWrites).toEqual(draft.presets.map(preset => preset.id));
        const context = { surface: 'ui', authority: 'present_user' } as const;
        const copy = await recipientExecute('crews.get', { crewId: copyId }, context);
        expect(copy).toMatchObject({ ok: true, result: { crew: { name: 'Our release', needs: copiedNeeds },
            storeCopy: { title: frozen.name, publisherName: 'Public publisher', lineage: { source } } } });
        if (!copy.ok) throw new Error(copy.errorCode);
        const installed = CrewActionOutputSchemasV1['crews.get'].parse(copy.result);
        expect(await readCrewReferencedDocuments(scope, installed.crew)).toEqual([
            { artifactId: draft.crew.lead?.roleId, kind: 'role.v1', title: 'Release coordinator' },
            { presetId: draft.presets[0]?.id, kind: 'launch-profile.v1', title: presetName },
        ]);
        const saved = await account.readArtifact(copyId, { fresh: true });
        expect(saved?.rawHeader?.storeCopy).toMatchObject({ lineage: { source } });
        const reviewer = draft.crew.members.find(row => row.label === 'Release reviewer');
        expect(reviewer?.setup?.kind).toBe('preset');
        if (reviewer?.setup?.kind !== 'preset') throw new Error('Missing copied review preset');
        const profile = await recipientExecute('launch_profiles.read', { id: reviewer.setup.presetId }, context);
        expect(profile.ok).toBe(true);
        if (!profile.ok) throw new Error(profile.errorCode);
        expect(PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.read'].parse(profile.result)).toMatchObject({
            status: 'present', profile: {
                startsAs: { kind: 'role', roleId: draft.crew.lead?.roleId }, toolCalls: 'hidden',
                extraEnvironmentVariables: [], connectedAccounts: [{ purpose, choice: { account: 'own' } }],
            },
        });
        const invalidDocument = { ok: false as const, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
        const documents = await openCrewStartDocumentsV1({ kind: 'session', crewId: copyId }, {
            roles: {},
            async openCrew(crewId) {
                const result = await recipientExecute('crews.get', { crewId }, context);
                return result.ok ? { ok: true, ...CrewActionOutputSchemasV1['crews.get'].parse(result.result) } : result;
            },
            async openRole(roleId) {
                const result = await recipientExecute('roles.get', { roleId }, context);
                if (!result.ok) return result;
                const opened = RoleActionOutputSchemasV1['roles.get'].parse(result.result);
                return { ok: true, role: { ...opened.role, roleId: opened.roleId } };
            },
            async openPreset(id) {
                const result = await recipientExecute('launch_profiles.read', { id }, context);
                if (!result.ok) return result;
                const opened = PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.read'].parse(result.result);
                if (opened.status !== 'present' || !isLaunchProfileV2(opened.profile)) return invalidDocument;
                return { ok: true, preset: opened.profile };
            },
        });
        if (!documents.ok) throw new Error(documents.errorCode);
        const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
        const key = buildBackendTargetKeyV2(agentTarget);
        const service = { pluginId: 'happier.test.release', localId: 'release' };
        const recipientBinding = { kind: 'group', service, groupId: 'recipient-release-group' } as const;
        const birth = projectSessionSpawnStartV1({
            agentTarget, directory: { kind: 'managed' }, executionTarget: { serverId: scope.serverId, machineId: 'recipient-machine' },
        }, {
            documents: { preset: documents.rowPreset, row: documents.row, role: documents.role, crewId: copyId },
            routingFor: candidate => candidate === key ? { target: agentTarget, key } : undefined,
            managed: {},
            setupConnectedServiceFacts: { purposes: [{ purpose, service, target: recipientBinding, teamResource: null }] },
        });
        expect(birth).toMatchObject({ ok: true, input: { connectedServices: { v: 2, bindingsByServiceId: {
            [buildQualifiedPluginContributionKey(service)]: { source: 'connected', selection: 'group', groupId: recipientBinding.groupId },
        } } } });
        expect(JSON.stringify(birth)).not.toContain(privateGroup);
        const update = await prepareStoreCrewDraft(later.source, account.accountLifetime);
        expect(update.crew).toMatchObject({ description: 'Includes the new release checklist', needs: laterNeeds });
        const updateCopyId = crewIdFromResult(await update.save({ ...update.crew, name: 'Our release, updated' }));
        expect(updateCopyId).not.toBe(copyId);
        const installedUpdate = await recipientExecute('crews.get', { crewId: updateCopyId }, context);
        expect(installedUpdate).toMatchObject({ ok: true, result: { crew: {
            needs: laterNeeds, lead: { setup: { kind: 'preset', presetName: `${presetName} (2)` } },
        }, storeCopy: { lineage: { source: later.source } } } });
        expect(publicRequests).toEqual([source, source, later.source].map(pointer => ({
            url: communityIndexListingUrlV1(catalogUrl, pointer.itemId, pointer.version), authorization: null,
        })));
    } finally { account.dispose(); }
});

it('keeps a Store Preset in the recipient’s Start as catalog across an update', async () => {
    const { buildLaunchProfileArtifactHeaderV1, LaunchProfileArtifactV1Schema } = await import('@happier-dev/protocol/launchProfiles/launchProfileArtifactV1');
    const { LAUNCH_PROFILE_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
    const { readStoreArtifactCopyLineageV1 } = await import('@happier-dev/protocol/registries/registryCopyLineageV1');
    const { SESSION_PRESET_BODY_VERSION } = await import('@happier-dev/protocol/profiles/v2/schema');
    const { readProfileCatalogProjection } = await import('@/sync/api/account/apiProfileCatalog');
    const { readUiProfileCatalogSnapshot } = await import('@/sync/domains/profiles/aiLaunchProfileCollection');
    const { updateStoreCopy } = await import('../community/adoptStoreItem');
    const { scope, publish, served } = await setup();
    const profileId = randomUUID();
    const content = LaunchProfileArtifactV1Schema.parse({ kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1, profile: {
        v: SESSION_PRESET_BODY_VERSION, id: profileId, name: 'Release checklist', createdAt: 1, updatedAt: 1,
    } });
    const publisherAccount = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    dispositions.push(() => publisherAccount.dispose());
    const { artifactId } = await publisherAccount.createArtifactDocument({
        artifactId: randomUUID(), header: buildLaunchProfileArtifactHeaderV1(content), body: JSON.stringify(content),
    });
    const { source } = await publish(artifactId);
    expect(await recordArtifactPublishedAs(scope, artifactId, {
        listingId: source.itemId, indexUrl: catalogUrl,
    }, new AbortController().signal)).toBe(true);
    const original = await publisherAccount.readArtifact(artifactId, { fresh: true });
    if (original?.headerVersion === undefined || original.bodyVersion === undefined) throw new Error('Missing published Preset');
    const updated = { ...content, profile: { ...content.profile, name: 'Release checklist with signoff', updatedAt: 2 } };
    expect(await publisherAccount.updateArtifactDocument({
        artifactId, expectedRevision: { headerVersion: original.headerVersion, bodyVersion: original.bodyVersion },
        header: { ...original.rawHeader, ...buildLaunchProfileArtifactHeaderV1(updated) }, body: JSON.stringify(updated),
    })).toMatchObject({ ok: true });
    const later = await publish(artifactId);
    expect(later.source.version).not.toBe(source.version);

    await served.switchAccount('home', recipient);
    const recipientScope = { ...scope, accountId: recipient };
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, recipientScope);
    const copyId = await adoptStoreWave2Artifact('launchProfile', source, account.accountLifetime).finally(() => account.dispose());
    expect(copyId).not.toBe(artifactId);
    expect(copyId).not.toBe(profileId);
    const catalog = readUiProfileCatalogSnapshot(await readProfileCatalogProjection(recipientScope));
    expect(catalog.available).toBe(true);
    expect(catalog.profiles).toEqual([expect.objectContaining({ id: copyId, name: content.profile.name, artifactId: copyId })]);

    const reopened = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, recipientScope);
    try {
        expect(await updateStoreCopy('launchProfile', later.source, copyId, reopened.accountLifetime, 'Launch preset')).toBe(copyId);
        const installed = await reopened.readArtifact(copyId, { fresh: true });
        expect(readStoreArtifactCopyLineageV1(installed?.rawHeader)).toMatchObject({ source: later.source });
    } finally { reopened.dispose(); }
    const refreshed = readUiProfileCatalogSnapshot(await readProfileCatalogProjection(recipientScope));
    expect(refreshed.profiles).toEqual([expect.objectContaining({ id: copyId, name: updated.profile.name, artifactId: copyId })]);
});

it('publishes the next revision of an edited and reopened Theme to its original listing', async () => {
    const { scope, publish } = await setup();
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    dispositions.push(() => account.dispose());
    const { encryption } = await account.resolveAccountEncryption();
    const adapter = () => {
        const rows: Record<string, DecryptedArtifact> = {};
        return createThemeProfileArtifactAdapter({
            credentials: account.credentials, request: account.request, readTransport: account.readTransport,
            serverId: account.serverId, ownerAccountId: account.accountId, encryption, artifactDataKeys: new Map(),
            readArtifacts: () => rows,
            applyArtifacts: artifacts => { for (const artifact of artifacts) rows[artifact.id] = artifact; },
            isLoaded: () => false,
            deleteArtifact: id => { delete rows[id]; },
        });
    };
    const artifactId = randomUUID();
    const parsed = parseThemeProfileDocument({ schemaVersion: 2, id: artifactId, name: 'Spring colors',
        createdAt: '2026-12-30T12:00:00Z', updatedAt: '2026-12-30T12:00:00Z',
        base: { light: 'light', dark: 'dark' }, overrides: { light: {}, dark: {} }, assetAppearance: 'light' });
    if (!parsed.ok) throw new Error('Invalid Theme document');
    await adapter().save(parsed.document);
    const first = await publish(artifactId);
    expect(await recordArtifactPublishedAs(scope, artifactId, {
        listingId: first.source.itemId, indexUrl: catalogUrl,
    })).toBe(true);

    const editor = adapter();
    const opened = await editor.get(artifactId);
    if (!opened) throw new Error('Published Theme did not reopen');
    const changed = mergeThemeProfileDocumentEdit(opened.document, { name: 'Summer colors' });
    await editor.save(changed, { headerVersion: opened.headerVersion, bodyVersion: opened.revision });
    expect((await adapter().get(artifactId))?.document.profile.name).toBe('Summer colors');

    const next = await publish(artifactId);
    expect(next.source.itemId).toBe(first.source.itemId);
    expect(next.source.version).not.toBe(first.source.version);
    expect(next.publicPayload).toMatchObject({ kind: 'theme', themes: [{ document: { profile: { name: 'Summer colors' } } }] });
});
