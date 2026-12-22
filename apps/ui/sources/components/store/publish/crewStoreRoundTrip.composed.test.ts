import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';

import { listBundledBotTemplates, readBundledBotTemplate } from '@happier-dev/plugins-bot-templates/catalog';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { buildWorkBoardArtifactHeaderV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { WorkBoardV1Schema } from '@happier-dev/protocol/boards/workBoardV1';
import { projectBotTemplateArtifactHeaderV1, readBotTemplateArtifactV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import {
    COMMUNITY_INDEX_HTTP_PATH_V1, CommunityIndexPublishInputV1Schema,
    HAPPIER_COMMUNITY_SOURCE_ID, REGISTRY_ITEMS_READ_ACTION_ID_V1, communityIndexListingUrlV1,
    type CommunityIndexPublishInputV1,
} from '@happier-dev/protocol/registries';

import { standardCleanup } from '@/dev/testkit';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installRealActionExecutorModuleLoader, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

installDisconnectedServerSocketBoundary();
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { publishCommunityListingToDestination } = await import('@/sync/api/communityIndex/apiCommunityIndexPublisher');
const { adoptStoreWave2Artifact } = await import('../community/adoptStoreItem');
const { freezeArtifactForStore } = await import('./freezeArtifactForStore');
const { buildStorePublishInput } = await import('./storePublication');

const publisher = 'crew-publisher';
const indexOrigin = 'https://api.happier.dev';
const catalogUrl = `${indexOrigin}${COMMUNITY_INDEX_HTTP_PATH_V1}/catalog.json`;
const recipient = 'crew-recipient';
const dispositions: Array<() => void | Promise<void>> = [];
const privateRole = { ...BUILT_IN_ROLES_V1.builder, name: 'Release coordinator', instructions: 'Read the release changelog.' };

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
    const published: CommunityIndexPublishInputV1[] = [];
    const publicRequests: Array<{ url: string; authorization: string | null }> = [];
    const recipientArtifactWrites: string[] = [];
    const served = await serveActionHomes({
        homes: [{ key: 'home', serverUrl: indexOrigin, accountId: publisher, currentAccount: true }],
        async route(request) {
            if (request.accountId === recipient && request.path.startsWith('/v1/artifacts')
                && ((request.method === 'POST' && request.path === '/v1/artifacts')
                    || ['PATCH', 'PUT', 'DELETE'].includes(request.method))) {
                recipientArtifactWrites.push(request.method);
            }
            if (request.method === 'POST' && request.path === `${COMMUNITY_INDEX_HTTP_PATH_V1}/listings`) {
                const input = CommunityIndexPublishInputV1Schema.parse(request.body);
                published.push(input);
                return Response.json({ slug: input.slug, version: input.version }, { status: 201 });
            }
            const init = {
                method: request.method, headers: request.headers,
                ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
            };
            return await catalog.handle(request.path, init)
                ?? await artifactStores.get(request.accountId ?? '')?.handle(request.path + request.url.search, init)
                ?? undefined;
        },
    });
    dispositions.push(served.dispose);
    setRuntimeFetch(async (input, init) => {
        const url = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
        const publication = published.find(value => url === communityIndexListingUrlV1(
            catalogUrl, value.slug, value.version));
        if (!publication) return served.fetch(input, init);
        publicRequests.push({ url, authorization: new Headers(init?.headers).get('authorization') });
        return Response.json({
            fetchedAt: 1,
            summary: { sourceId: HAPPIER_COMMUNITY_SOURCE_ID, kind: publication.payload.kind, itemId: publication.slug,
                version: publication.version, title: publication.title },
            payload: publication.payload,
        });
    });
    const scope = { serverId: served.homes.home!.id, accountId: publisher };
    const execute = scopedHomeActionExecutor(scope);
    const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
    async function publish(artifactId: string) {
        const signal = new AbortController().signal;
        const frozen = await freezeArtifactForStore(scope, artifactId, signal);
        if (!frozen) throw new Error('Artifact could not be frozen by the Store projection');
        const input = buildStorePublishInput({
            title: frozen.name, summary: 'Reusable release preparation', description: '', byline: 'Public publisher',
            tags: 'release', licence: 'cc0', customLicence: '',
        }, frozen.publication);
        if (!input) throw new Error('No publish input from the frozen projection');
        const result = await publishCommunityListingToDestination({ kind: 'home', id: scope.serverId, label: 'Home', scope }, input, signal);
        expect(result).toMatchObject({ ok: true, value: { slug: input.slug, version: input.version } });
        expect(published).toHaveLength(1);
        return { frozen, publicPayload: published[0]!.payload,
            source: { sourceId: HAPPIER_COMMUNITY_SOURCE_ID, itemId: input.slug, version: input.version } };
    }
    const invoke = (actionId: ActionId, input: unknown) => execute.confirmed(actionId, input, context);
    async function createRole() {
        const outcome = await invoke('roles.create', { role: privateRole });
        if (!outcome.ok) throw new Error(`roles.create refused: ${outcome.errorCode}`);
        return RoleActionOutputSchemasV1['roles.create'].parse(outcome.result).roleId;
    }
    return { served, scope, publish, execute: invoke, artifactStores, createRole, publicRequests, recipientArtifactWrites };
}

function crewIdFromResult(outcome: ActionExecuteResult): string {
    if (!outcome.ok) {
        console.info(`crews.create refused: ${outcome.errorCode}`);
        throw new Error(`crews.create refused: ${outcome.errorCode}`);
    }
    const value = typeof outcome.result === 'object' && outcome.result !== null ? Reflect.get(outcome.result, 'crewId') : undefined;
    if (typeof value !== 'string') throw new Error('crews.create omitted the Crew identity');
    return value;
}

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
        expect(readBotTemplateArtifactV1({ header: copy.rawHeader, body: copy.body })).toMatchObject({
            state: 'released', release: { content: { identity: bundled.release.content.identity } },
        });
        expect(copy.rawHeader?.storeCopy).toMatchObject({ lineage: { source } });
        expect(publicRequests).toHaveLength(1);
        expect(recipientArtifactWrites).toEqual(['POST']);
    } finally { account.dispose(); }
});

it.fails('publishes the Crew branches, private Role and Preset for another Account (Presets and Crews U3, U5, U12, F15)', async () => {
    const { createRole, execute, publish, served, artifactStores, publicRequests, recipientArtifactWrites } = await setup();
    const roleId = await createRole();
    const lead = { rowId: 'lead', as: 'session', roleId, job: 'Coordinate the release' };
    const referenceId = crewIdFromResult(await execute('crews.create' as ActionId, { crew: {
        name: 'Release checks', lead, members: [{ rowId: 'check', as: 'subagent', label: 'Check the release', job: 'Review the changelog' }],
    } }));
    const presetId = randomUUID();
    const now = Date.now();
    const presetName = 'Private Release review';
    const homeId = 'private-release-home';
    const machineId = 'private-release-machine';
    const path = '/home/author/private-release';
    expect(await execute('session_presets.create' as ActionId, { expectedRevision: 'absent', profile: {
        v: 3, id: presetId, name: presetName, createdAt: now, updatedAt: now,
        startsAs: { kind: 'role', roleId },
        placement: { fixed: { serverId: homeId, machineId }, directoryIntent: { kind: 'path', path } },
    } })).toMatchObject({ ok: true, result: { status: 'updated', id: presetId } });
    const crewId = crewIdFromResult(await execute('crews.create' as ActionId, { crew: {
        name: 'Publish the release',
        lead,
        members: [{
            rowId: 'delegate', as: 'session', label: 'Verification lead', job: 'Start the checks',
            setup: { kind: 'crew', crewId: referenceId, crewName: 'Release checks' },
        }, {
            rowId: 'review', as: 'session', roleId, label: 'Release reviewer', job: 'Review the prepared release',
            setup: { kind: 'preset', presetId, presetName },
        }, {
            rowId: 'check-notes', parentRowId: 'review', as: 'subagent', label: 'Check notes', job: 'Review the generated notes',
        }],
    } }));
    const { publicPayload, source } = await publish(crewId);
    expect(publicPayload.kind).toBe('crew');
    const bytes = JSON.stringify(publicPayload);
    for (const privateValue of [roleId, referenceId, crewId, presetId, homeId, machineId, path]) {
        expect(bytes).not.toContain(privateValue);
    }
    expect(bytes).toContain('Read the release changelog.');
    expect(bytes).toContain('Review the changelog');
    expect(bytes).toContain('Review the generated notes');
    await served.switchAccount('home', recipient);
    const recipientExecute = scopedHomeActionExecutor({ serverId: served.homes.home!.id, accountId: recipient });
    expect(await recipientExecute(REGISTRY_ITEMS_READ_ACTION_ID_V1, { kind: 'crew', ...source },
        { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true, result: { item: { payload: publicPayload } } });
    expect(publicRequests).toHaveLength(1);
    expect(artifactStores.get(recipient)?.list()).toEqual([]);
    expect(recipientArtifactWrites).toEqual([]);
});
