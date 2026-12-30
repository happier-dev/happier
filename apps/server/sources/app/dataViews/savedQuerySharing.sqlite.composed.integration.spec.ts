import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { SavedDatabaseQueryReadResultV1Schema } from '@happier-dev/database-protocol/v1';
import { ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol';
import { PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1 as sharingPaths } from '@happier-dev/protocol/plugins/data/collectionSharingV1';
import { normalizePluginAccountCollectionContractV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { createAccountPluginDataStorageHost } from '../../../../cli/src/plugins/runtime/context/accountPluginDataStorage';
import {
    SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1,
    SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1,
    SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1,
    SAVED_DATABASE_QUERY_SHARE_ACTION_LOCAL_ID_V1,
    SAVED_DATABASE_QUERY_UNSHARE_ACTION_LOCAL_ID_V1,
} from '../../../../../packages/plugins/database-workbench/src/actionIdsSavedQueries';
import { createMemoryDaemonStorageFixture } from '../../../../../packages/plugins/database-workbench/src/daemonStorage.testkit';
import { plugin } from '../../../../../packages/plugins/database-workbench/src/manifest';
import { savedDatabaseQueries } from '../../../../../packages/plugins/database-workbench/src/savedQueries';
import { accountRoutes } from '@/app/api/routes/account/accountRoutes';
import { pluginDataRoutes } from '@/app/api/routes/plugins/data/pluginDataRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { materializePluginCollectionContractsFromManifestTx, preparePluginCollectionWritableContractsTx } from '@/app/plugins/data/collections/contracts';
import { backfillPluginCollectionUsageTotalsInTx } from '@/app/plugins/data/collections/usageTotals';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

it('keeps the original Team grant on rename, denies an outsider, and revokes the renamed query', async () => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'saved-query-sharing-', initAuth: false, initEncrypt: false, initFiles: false,
        env: { HAPPIER_FEATURE_PLUGINS__ENABLED: '1' },
    });
    try {
        const { manifest } = plugin;
        const refs = await inTx(tx => materializePluginCollectionContractsFromManifestTx({ tx, manifest }));
        const contracts = (manifest.contributes.accountCollections ?? []).map(contribution =>
            normalizePluginAccountCollectionContractV1({ pluginId: manifest.id, contribution }));
        async function createAccount() {
            const { id: accountId } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            await db.accountPluginIntent.create({ data: {
                accountId, pluginId: manifest.id, enabled: true, offlineUiHosting: 'disabled', writableCollections: [...refs],
            } });
            await db.accountPluginRelease.create({ data: {
                accountId, pluginId: manifest.id, version: manifest.version, normalizedManifest: manifest, collectionContracts: [...refs],
                archiveDigestSha256: `sha256:${'c'.repeat(64)}`, uiSlots: [],
            } });
            await inTx(async tx => {
                await preparePluginCollectionWritableContractsTx({ tx, accountId, pluginId: manifest.id, contracts: refs });
                await backfillPluginCollectionUsageTotalsInTx({ tx, accountId });
            });
            return accountId;
        }
        const owner = await createAccount();
        const reader = await createAccount();
        const outsider = await createAccount();
        const team = await db.team.create({ data: { name: 'Analytics' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner, role: 'owner' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: reader, role: 'member' } });

        await withAuthenticatedTestApp(app => { accountRoutes(app); pluginDataRoutes(app); }, async app => {
            const kit = await createPluginTestkit({ manifest, module: plugin });
            function bind(accountId: string) {
                const sharingRequests: string[] = [];
                const headers = {
                    'x-test-user-id': accountId,
                    'x-happier-account-stored-content-protocol': String(ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION),
                };
                const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
                const host = createAccountPluginDataStorageHost({
                    contracts, readCredentials: async () => ({ token, encryption: null }),
                    isCurrentAccount: () => true, resolveAccountScopeKey: () => accountId,
                    resolveBaseUrl: () => 'http://saved-query.test',
                    resolveAccountEncryptionCurrentness: async () => {
                        const response = await app.inject({ method: 'GET', url: '/v1/account/encryption/currentness', headers });
                        expect(response.statusCode).toBe(200);
                        return AccountEncryptionCurrentnessResponseSchema.parse(response.json());
                    },
                    http: {
                        get: async url => {
                            const response = await app.inject({ method: 'GET', url: new URL(url).pathname, headers });
                            return { status: response.statusCode, data: response.json() };
                        },
                        post: async (url, payload) => {
                            const path = new URL(url).pathname;
                            if (Object.values<string>(sharingPaths).includes(path)) sharingRequests.push(path);
                            const response = await app.inject({
                                method: 'POST', url: path, payload,
                                headers: { ...headers, 'content-type': 'application/json' },
                            });
                            return { status: response.statusCode, data: response.json() };
                        },
                    },
                });
                const account = host.bind({ pluginId: manifest.id, occurrenceId: accountId,
                    signal: new AbortController().signal, isOccurrenceCurrent: () => true });
                if (!account) throw new Error('Expected authenticated Account storage');
                const storage = { ...createMemoryDaemonStorageFixture().storage, account };
                return {
                    collection: account.collection(savedDatabaseQueries),
                    sharingRequests,
                    invoke: (action: Parameters<typeof kit.invokeAction>[0], input: Parameters<typeof kit.invokeAction>[1]) => kit.invokeAction(action, input, {
                        requesterAccount: { accountId }, authority: 'present_user', agentCaller: false, services: { storage },
                    }),
                };
            }
            try {
                const author = bind(owner);
                const member = bind(reader);
                const nonMember = bind(outsider);
                const input = { label: 'Weekly', sql: 'SELECT 7 AS week', parameters: [],
                    connectionRef: { ownerAccountId: owner, connectionId: 'billing' } };
                const saved = SavedDatabaseQueryReadResultV1Schema.parse(await author.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, input));
                const query = { ownerAccountId: owner, rowId: saved.rowId, revision: 1 };
                const audience = { kind: 'team', teamId: team.id } as const;
                await expect(member.invoke(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, query)).rejects.toMatchObject({ code: 'collection_unavailable' });
                await expect(author.invoke(SAVED_DATABASE_QUERY_SHARE_ACTION_LOCAL_ID_V1, { query, audience })).resolves.toEqual({ ok: true });
                await expect(member.invoke(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, query)).resolves.toMatchObject({
                    ...query, label: input.label, sql: input.sql, access: 'view', visibility: 'shared',
                });

                await expect(author.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
                    ...input, previous: query, label: 'Weekly renamed',
                })).resolves.toMatchObject({ ...query, label: 'Weekly renamed' });
                await expect(author.collection.sharing.listGrants(query.rowId)).resolves.toMatchObject({
                    grants: [{ principal: audience, accessLevel: 'view', display: { name: team.name } }],
                });
                await expect(member.invoke(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, query)).resolves.toMatchObject({
                    ...query, label: 'Weekly renamed', sql: input.sql, access: 'view', visibility: 'shared',
                });
                // The Team catalogue and the connection's own Console rail have distinct list scopes.
                await expect(member.invoke(SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1, { teamId: team.id })).resolves.toMatchObject({
                    queries: [{ ...query, label: 'Weekly renamed', access: 'view', visibility: 'shared' }],
                });
                await expect(author.invoke(SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1, { connectionRef: input.connectionRef }))
                    .resolves.toMatchObject({ queries: [{ ...query, label: 'Weekly renamed', access: 'owner' }] });
                await expect(nonMember.invoke(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, query)).rejects.toMatchObject({ code: 'collection_unavailable' });
                const before = author.sharingRequests.length;
                await expect(author.invoke(SAVED_DATABASE_QUERY_UNSHARE_ACTION_LOCAL_ID_V1, query)).resolves.toEqual({ ok: true, changed: true });
                expect(author.sharingRequests.slice(before)).toEqual([sharingPaths.revokeTeamGrants]);
                await expect(author.invoke(SAVED_DATABASE_QUERY_UNSHARE_ACTION_LOCAL_ID_V1, query)).resolves.toEqual({ ok: true, changed: false });
                await expect(author.collection.sharing.listGrants(query.rowId)).resolves.toMatchObject({ grants: [] });
                await expect(member.invoke(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, query)).rejects.toMatchObject({ code: 'collection_unavailable' });
            } finally {
                await kit.dispose();
            }
        });
    } finally {
        await harness.close();
    }
}, 120_000);
