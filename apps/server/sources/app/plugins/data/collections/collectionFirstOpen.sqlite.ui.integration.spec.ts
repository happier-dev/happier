import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { act, createElement, type ComponentProps } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability/v1';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarationProjection';
import { CHANGES_AFTER_CURSOR_HTTP_HEADER } from '@happier-dev/protocol/changes';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { createUnavailablePluginServices } from '@happier-dev/agent-session-host/pluginServices';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { createPluginAvailabilityOperations } from '@/app/plugins/availability/operations';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { changesRoutes } from '@/app/api/routes/changes/changesRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { pluginDataRoutes } from '@/app/api/routes/plugins/data/pluginDataRoutes';
import { normalizePluginManifestV2 } from '../../../../../../cli/src/plugins/manifest/normalize';
import { projectLoadedPluginContributes } from '../../../../../../cli/src/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '../../../../../../cli/src/plugins/projection/registry/createResolvedContributionRegistry';
import { buildPluginProjectionV2 } from '../../../../../../cli/src/plugins/projection/registry/projection/v2';
import { CHANNEL_STATE_COLLECTION } from '../../../../../../../packages/plugins/channels/src/collections';
import { PLUGIN_MANIFEST } from '../../../../../../../packages/plugins/channels/src/manifest';
import {
    readConversationBindingManagementRows,
    readConversationConnectionManagementRows,
} from '../../../../../../../packages/plugins/channels/src/accountLocalBindingPolicy';
import { serveAccountHomes, createServedHomeAccountToken } from '../../../../../../ui/sources/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary } from '../../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';
import { captureActiveServerAccountScopeLifetime } from '../../../../../../ui/sources/sync/domains/scope/activeServerAccountScope';
import { readPluginAccountAvailability, replacePluginAccountAvailabilityProjection } from '../../../../../../ui/sources/sync/domains/plugins/availability/projection';
import { createPluginUiAccountStorageScope, createPluginUiDataClient } from '../../../../../../ui/sources/sync/api/plugins/data/pluginUiDataClient';
import { publishActivePluginCollectionChanges } from '../../../../../../ui/sources/sync/api/plugins/data/pluginCollectionChangeWatch';
import { createPluginUiProjectedActionResolver, normalizePluginUiProjection } from '../../../../../../ui/sources/sync/domains/plugins/ui/projection';
import { getServerFeaturesSnapshot } from '../../../../../../ui/sources/sync/api/capabilities/serverFeaturesClient';
import { fetchChanges, fetchCurrentChangesCursor } from '../../../../../../ui/sources/sync/api/session/apiChanges';
import { DeclarativePluginSurface } from '../../../../../../ui/sources/components/plugins/surfaces/DeclarativePluginSurface';
import { DropdownMenu } from '../../../../../../ui/sources/components/ui/forms/dropdown/DropdownMenu';
import { renderScreen } from '../../../../../../ui/sources/dev/testkit';
import { activate as activateLb8, manifest as lb8Manifest } from './lb8Part4.fixture';

vi.mock('socket.io-client', async importOriginal => (
    await import('../../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

let harness: LightSqliteHarness;
beforeEach(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'collection-first-open-', initAuth: false, initEncrypt: false, initFiles: false,
    });
}, 120_000);
afterEach(async () => { await harness?.close(); });

const previous = JSON.parse(readFileSync(new URL(
    '../../../../../../../packages/plugins/channels/src/testkit/fixtures/channelStateV30-cut58.json',
    import.meta.url,
), 'utf8')).collection;
const writerManifest = PluginManifestV2Schema.parse({
    ...PLUGIN_MANIFEST, contributes: { accountCollections: [previous] },
});

it.each(['e2ee', 'plain'] as const)('opens, saves, inspects, and reopens the private LB8 row and form page on a %s Account', async (mode) => {
    const manifest = PluginManifestV2Schema.parse(lb8Manifest);
    const accountId = `lb8-row-page-${mode}`;
    const secret = randomBytes(32);
    const signing = tweetnacl.sign.keyPair.fromSeed(secret);
    const contentKey = tweetnacl.box.keyPair();
    await db.account.create({ data: {
        id: accountId, encryptionMode: mode,
        publicKey: mode === 'e2ee' ? Buffer.from(signing.publicKey).toString('hex') : null,
        ...(mode === 'e2ee' ? createSignedAccountContentBinding(contentKey.publicKey, signing) : {}),
    } });
    const availability = createPluginAvailabilityOperations({ resolveHostingCapability: () => ({ enabled: false }) });
    await availability.claimCollectionWriters({ accountId, input: { manifest } });
    const intent = await availability.readIntent({ accountId, input: { pluginId: manifest.id } });
    const declarations = projectPluginPortableUiDeclarationsV1(PluginPortableReleaseManifestV1Schema.parse(manifest));
    const renderer = declarations[`uiRenderer:${manifest.id}:rows-renderer`];
    if (renderer?.contributionKind !== 'uiRenderer' || renderer.renderer?.kind !== 'declarative' || !renderer.renderer.model) {
        throw new Error('LB8 did not project its rows renderer');
    }
    const model = renderer.renderer.model;
    if (model.root.kind !== 'stack') throw new Error('LB8 did not project its row and form layout');
    const list = model.root.children.find(child => child.kind === 'collectionList');
    if (!list) throw new Error('LB8 did not project its collection list');

    const app = createAuthenticatedTestApp();
    changesRoutes(app);
    featuresRoutes(app);
    pluginDataRoutes(app);
    const queryResults: number[] = [];
    const token = createServedHomeAccountToken(accountId);
    const home = await serveAccountHomes({
        homes: [{ key: 'home', serverUrl: `https://lb8-row-page-${mode}.test`, accountId, accountMode: mode,
            ...(mode === 'e2ee' ? { credentials: { token, secret: secret.toString('base64url') } } : {}) }],
        route: async request => {
            if (!request.path.startsWith('/v1/features') && !request.path.startsWith('/v1/plugins/data/')
                && request.path !== '/v2/cursor' && request.path !== '/v2/changes') return undefined;
            const response = await app.inject({ method: request.method === 'GET' ? 'GET' : 'POST', url: `${request.path}${request.url.search}`,
                headers: { ...Object.fromEntries(request.headers), 'x-test-user-id': request.accountId ?? '' },
                ...(request.body === undefined ? {} : { payload: JSON.stringify(request.body) }) });
            if (request.path === '/v1/plugins/data/ui-query') queryResults.push(response.statusCode);
            const cursorHeader = response.headers[CHANGES_AFTER_CURSOR_HTTP_HEADER];
            return new Response(response.rawPayload.length === 0 ? null : new Uint8Array(response.rawPayload), {
                status: response.statusCode,
                headers: {
                    ...(response.headers['content-type'] ? { 'content-type': String(response.headers['content-type']) } : {}),
                    ...(response.headers.etag ? { etag: String(response.headers.etag) } : {}),
                    ...(cursorHeader === undefined ? {} : { [CHANGES_AFTER_CURSOR_HTTP_HEADER]: String(cursorHeader) }),
                },
            });
        },
    });
    try {
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('The App must have an active Account');
        expect(await getServerFeaturesSnapshot({ serverId: lifetime.scope.serverId, force: true })).toMatchObject({
            status: 'ready', features: { capabilities: { accountStoredContentCompatibility: expect.any(Object) } },
        });
        replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
            availabilityCursor: intent.availabilityCursor, materializations: [], snapshots: [],
            intentReads: [{ pluginId: manifest.id, response: intent }],
        } });
        const dataBinding = { pluginId: manifest.id, accountLifetime: lifetime,
            readAvailability: () => readPluginAccountAvailability(lifetime.scope) };

        const registryInputs = projectLoadedPluginContributes({ provenance: 'external', loadResult: {
            loadedPlugins: [{
                pluginId: manifest.id, pluginRootPath: '/lb8', manifestPath: '/lb8/plugin.json',
                daemonEntryPath: '/lb8/dist/index.js', devDaemonEntryPath: null,
                sourceSpec: { kind: 'package', locator: manifest.id, trustPolicy: 'local_trusted', installPolicy: 'copy' },
                manifest: normalizePluginManifestV2(lb8Manifest),
            }], diagnosticsByPluginId: {},
        } });
        const registry = createResolvedContributionRegistry({ ...registryInputs,
            occurrenceIdsByPluginId: { [manifest.id]: 'lb8-daemon-occurrence' } });
        const projection = normalizePluginUiProjection(buildPluginProjectionV2({ registry, generation: 1 }), 'web');

        // The daemon RPC boundary runs the fixture's registered handlers with real App-to-Home storage.
        const unavailableSettings = createUnavailablePluginServices().settings;
        const plugin = await createPluginTestkit({ manifest: lb8Manifest, module: { activate: activateLb8 }, services: {
            storage: { account: createPluginUiAccountStorageScope(dataBinding) },
            settings: { forScope: scope => ({ ...unavailableSettings.forScope(scope), get: async () => null }) },
        } });
        try {
            const executions: { id: string; input: unknown; result: unknown }[] = [];
            const dispatchAction: ComponentProps<typeof DeclarativePluginSurface>['dispatchAction'] = async (action, input) => {
                if (typeof action === 'string') throw new Error('LB8 must dispatch a contributed Action');
                const execution: (typeof executions)[number] = { id: action.localId, input, result: undefined };
                executions.push(execution);
                execution.result = await plugin.invokeAction(action.localId, input ?? {}, { surface: 'ui', requesterAccount: { accountId } });
                return execution.result;
            };
            const openPage = () => renderScreen(createElement(DeclarativePluginSurface, {
                pluginId: manifest.id, model, interactionEnabled: true, daemonInteractionEnabled: true,
                dispatchAction, actionAvailable: true, bindPortableActions: true,
                resolveContributedAction: createPluginUiProjectedActionResolver(projection.actionsById),
                openSurface: async () => null, openSurfaceAvailable: false,
                accountLifetime: lifetime, dataClient: createPluginUiDataClient(dataBinding),
            }));
            const page = await openPage();
            const listTestId = `plugin-declarative-collection-list:${list.path}`;
            try {
                await vi.waitFor(() => expect(page.findByTestId(`${listTestId}:empty`),
                    JSON.stringify({ path: list.path, text: page.getTextContent(), queryResults })).toBeTruthy());
                expect(queryResults).toEqual([200]);

                const beforeSave = await fetchCurrentChangesCursor({ credentials: { token } });
                if (beforeSave.status !== 'ok') throw new Error('The App could not read the Home cursor before save');
                const save = buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId: 'save-sample' });
                await page.pressByTestIdAsync(`plugin-declarative-action:${save}`);
                await vi.waitFor(() => expect(executions.map(execution => execution.result)).toEqual([{ outcome: 'Sample saved' }]));
                const changes = await fetchChanges({ credentials: { token }, afterCursor: beforeSave.cursor, limit: 10, kinds: ['pluginDomain'] });
                if (changes.status !== 'ok') throw new Error(`The App could not read saved row changes: ${changes.status}`);
                expect(changes.changes).toContainEqual(expect.objectContaining({ hint: expect.objectContaining({
                    pluginDomain: 'dataCollection', pluginId: manifest.id, collectionId: 'samples',
                }) }));
                await act(async () => publishActivePluginCollectionChanges(changes.changes, undefined, lifetime.scope));
                await vi.waitFor(() => expect(page.getTextContent()).toContain('Library sample'));

                await page.pressByTestIdAsync(`${listTestId}:row:sample:overflow-trigger`);
                const menu = page.findByType(DropdownMenu);
                const inspect = menu.props.items.find((item: { title: string }) => item.title === 'Inspect sample row');
                expect(inspect).toMatchObject({ disabled: false });
                await act(async () => { menu.props.onSelect(inspect.id); });
                await vi.waitFor(() => expect(executions[1]).toEqual({
                    id: 'inspect-sample',
                    input: { collection: { pluginId: manifest.id, collectionId: 'samples' }, rowId: 'sample', revision: 1 },
                    result: { outcome: 'Sample row answered' },
                }));
            } finally {
                await page.unmount();
            }
            const reopened = await openPage();
            try {
                await vi.waitFor(() => expect(reopened.getTextContent()).toContain('Library sample'));
                expect(executions.map(execution => execution.id)).toEqual(['save-sample', 'inspect-sample']);
            } finally {
                await reopened.unmount();
            }
        } finally {
            await plugin.dispose();
        }
    } finally {
        await home.dispose();
        await app.close();
    }
});
const pluginId = writerManifest.id;

it.each([
    { mode: 'e2ee', machineOnline: false },
    { mode: 'plain', machineOnline: true },
] as const)('preserves the Home refusal for both Channels lists before reader publication on a $mode Account (owned computer recorded active: $machineOnline)', async ({ mode, machineOnline }) => {
    const accountId = `first-open-${mode}`;
    const secret = randomBytes(32);
    const signing = tweetnacl.sign.keyPair.fromSeed(secret);
    const contentKey = tweetnacl.box.keyPair();
    await db.account.create({ data: {
        id: accountId, encryptionMode: mode,
        publicKey: mode === 'e2ee' ? Buffer.from(signing.publicKey).toString('hex') : null,
        ...(mode === 'e2ee' ? createSignedAccountContentBinding(contentKey.publicKey, signing) : {}),
    } });
    if (machineOnline) {
        await db.machine.create({ data: { id: 'plain-computer', accountId, metadata: 'test', active: true } });
    }
    const availability = createPluginAvailabilityOperations({ resolveHostingCapability: () => ({ enabled: false }) });
    await availability.claimCollectionWriters({ accountId, input: { manifest: writerManifest } });
    const app = createAuthenticatedTestApp();
    featuresRoutes(app);
    pluginDataRoutes(app);
    const readOutcomes: { status: number; body: unknown }[] = [];
    const home = await serveAccountHomes({
        homes: [{ key: 'home', serverUrl: `https://channels-first-open-${mode}.test`, accountId, accountMode: mode,
            ...(mode === 'e2ee' ? { credentials: { token: createServedHomeAccountToken(accountId), secret: secret.toString('base64url') } } : {}) }],
        route: async request => {
            if (!request.path.startsWith('/v1/features') && !request.path.startsWith('/v1/plugins/data/')) return undefined;
            const response = await app.inject({ method: request.method === 'GET' ? 'GET' : 'POST', url: request.path,
                headers: { ...Object.fromEntries(request.headers), 'x-test-user-id': request.accountId ?? '' },
                ...(request.body === undefined ? {} : { payload: JSON.stringify(request.body) }) });
            if (request.path === '/v1/plugins/data/query') {
                readOutcomes.push({ status: response.statusCode, body: response.json() });
            }
            return new Response(response.rawPayload.length === 0 ? null : new Uint8Array(response.rawPayload), {
                status: response.statusCode,
                headers: {
                    ...(response.headers['content-type'] ? { 'content-type': String(response.headers['content-type']) } : {}),
                    ...(response.headers.etag ? { etag: String(response.headers.etag) } : {}),
                },
            });
        },
    });
    try {
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('The App must have an active Account');
        // Collections require the Home's negotiated stored-content protocol.
        expect(await getServerFeaturesSnapshot({ serverId: lifetime.scope.serverId, force: true })).toMatchObject({
            status: 'ready', features: { capabilities: { accountStoredContentCompatibility: expect.any(Object) } },
        });
        const refreshAvailability = async () => {
            const response = await availability.readIntent({ accountId, input: { pluginId } });
            replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
                availabilityCursor: response.availabilityCursor, materializations: [], snapshots: [],
                intentReads: [{ pluginId, response }],
            } });
        };
        await refreshAvailability();
        const data = createPluginUiDataClient({ pluginId, accountLifetime: lifetime,
            readAvailability: () => readPluginAccountAvailability(lifetime.scope) });
        const readLists = () => {
            const collection = data.collection(CHANNEL_STATE_COLLECTION);
            return Promise.allSettled([
                readConversationConnectionManagementRows({ collection }),
                readConversationBindingManagementRows({ collection }),
            ]);
        };
        const before = await readLists();
        const homeBefore = [...readOutcomes];

        // The same App reads successfully after the existing publication
        // owner materializes the declaration, with no row writes.
        await availability.claimCollectionWriters({ accountId, input: { manifest: PLUGIN_MANIFEST } });
        await refreshAvailability();
        const emptyLists = [
            { status: 'fulfilled', value: { connections: [] } },
            { status: 'fulfilled', value: { bindings: [] } },
        ];
        expect(await readLists()).toEqual(emptyLists);

        expect(homeBefore).toEqual([
            { status: 409, body: { error: 'collection_update_required' } },
            { status: 409, body: { error: 'collection_update_required' } },
        ]);
        const refusal = { status: 'rejected', reason: expect.objectContaining({ code: 'collection_update_required' }) };
        expect(before).toEqual([refusal, refusal]);
    } finally {
        await home.dispose();
        await app.close();
    }
});
