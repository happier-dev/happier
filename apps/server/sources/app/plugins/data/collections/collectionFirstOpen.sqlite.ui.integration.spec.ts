import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { createPluginAvailabilityOperations } from '@/app/plugins/availability/operations';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { pluginDataRoutes } from '@/app/api/routes/plugins/data/pluginDataRoutes';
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
import { createPluginUiDataClient } from '../../../../../../ui/sources/sync/api/plugins/data/pluginUiDataClient';
import { getServerFeaturesSnapshot } from '../../../../../../ui/sources/sync/api/capabilities/serverFeaturesClient';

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
