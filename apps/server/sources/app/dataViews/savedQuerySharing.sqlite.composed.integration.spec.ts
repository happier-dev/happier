import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { expect, it } from 'vitest';
import { ANALYTICS_VIEW_SOURCE_PLACEMENT_ACTION_V1, encodeAnalyticsViewArtifact, SAVED_DATABASE_QUERY_CONNECTION_PLACEMENT_ACTION_V1, SavedDatabaseQueryReadResultV1Schema } from '@happier-dev/database-protocol/v1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, AccountEncryptionCurrentnessResponseSchema, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { ArtifactCreateHttpResponseV1Schema, ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1 as sharingPaths, PluginCollectionSharingGetRequestV1Schema } from '@happier-dev/protocol/plugins/data/collectionSharingV1';
import { normalizePluginAccountCollectionContractV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { ANALYTICS_VIEW_ACTION_IDS } from '@happier-dev/plugin-sdk/resources';
import { plugin as analyticsViewsPlugin } from '@happier-dev/plugins-analytics-views/manifest';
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
import { databaseConnections } from '../../../../../packages/plugins/database-workbench/src/connectionRecords';
import { savedDatabaseQueries } from '../../../../../packages/plugins/database-workbench/src/savedQueries';
import { accountRoutes } from '@/app/api/routes/account/accountRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { pluginDataRoutes } from '@/app/api/routes/plugins/data/pluginDataRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { materializePluginCollectionContractsFromManifestTx, preparePluginCollectionWritableContractsTx } from '@/app/plugins/data/collections/contracts';
import { backfillPluginCollectionUsageTotalsInTx } from '@/app/plugins/data/collections/usageTotals';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';

it('keeps the original Team grant on rename, denies an outsider, and isolates a shared Data View’s separate connection refusal', async () => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'saved-query-sharing-', initAuth: false, initEncrypt: true, initFiles: false,
        env: { HAPPIER_FEATURE_PLUGINS__ENABLED: '1' },
    });
    try {
        const { manifest } = plugin;
        const refs = await inTx(tx => materializePluginCollectionContractsFromManifestTx({ tx, manifest }));
        const contracts = (manifest.contributes.accountCollections ?? []).map(contribution =>
            normalizePluginAccountCollectionContractV1({ pluginId: manifest.id, contribution }));
        type AccountKeys = ReturnType<typeof tweetnacl.box.keyPair>;
        async function createAccount(keys?: AccountKeys) {
            const { id: accountId } = await db.account.create({ data: keys
                ? { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(keys.publicKey) }
                : { encryptionMode: 'plain', publicKey: randomUUID() } });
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
        const plainGuest = await createAccount();
        const encryptedGuestKeys = tweetnacl.box.keyPair();
        const encryptedGuest = await createAccount(encryptedGuestKeys);
        const team = await db.team.create({ data: { name: 'Analytics' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner, role: 'owner' } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Scheduled readings') } });
        for (const [accountId, role] of [[reader, 'member'], [plainGuest, 'guest'], [encryptedGuest, 'guest']] as const) {
            const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId, role } });
            await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id,
                teamMembershipId: membership.id, nativeContribution: true } });
        }

        await withAuthenticatedTestApp(app => { accountRoutes(app); artifactsRoutes(app); pluginDataRoutes(app); }, async app => {
            const kit = await createPluginTestkit({ manifest, module: plugin });
            const views = await createPluginTestkit({ manifest: analyticsViewsPlugin.manifest, module: analyticsViewsPlugin });
            function bind(accountId: string, keys?: AccountKeys) {
                const sharingRequests: string[] = [];
                const reads: { collectionId: string; rowId: string; status: number }[] = [];
                const headers = {
                    'x-test-user-id': accountId,
                    'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION),
                };
                const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
                const encryption = keys ? { type: 'dataKey' as const, publicKey: keys.publicKey, machineKey: keys.secretKey } : null;
                const host = createAccountPluginDataStorageHost({
                    contracts, readCredentials: async () => ({ token, encryption }),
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
                            if (path === sharingPaths.get) {
                                const { collectionId, rowId } = PluginCollectionSharingGetRequestV1Schema.parse(
                                    typeof payload === 'string' ? JSON.parse(payload) : payload);
                                reads.push({ collectionId, rowId, status: response.statusCode });
                            }
                            return { status: response.statusCode, data: response.json() };
                        },
                    },
                });
                const account = host.bind({ pluginId: manifest.id, occurrenceId: accountId,
                    signal: new AbortController().signal, isOccurrenceCurrent: () => true });
                if (!account) throw new Error('Expected authenticated Account storage');
                const storage = { ...createMemoryDaemonStorageFixture().storage, account };
                const invocation = {
                    requesterAccount: { accountId }, accountScope: { serverId: 'home', accountId },
                    authority: 'present_user', agentCaller: false, surface: 'ui',
                } as const;
                const request = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
                    app.inject({ method, url, headers, payload });
                const execute = async (action: unknown, input: unknown): Promise<unknown> => {
                    if (action === 'artifact.create') {
                        const { header, body } = input as ReturnType<typeof encodeAnalyticsViewArtifact>;
                        const id = randomUUID();
                        const response = await request('POST', '/v1/artifacts', { id,
                            header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent({ body }),
                            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER });
                        expect(response.statusCode, response.body).toBe(200);
                        const { headerVersion, bodyVersion } = ArtifactCreateHttpResponseV1Schema.parse(response.json());
                        return { artifactId: id, revision: { headerVersion, bodyVersion } };
                    }
                    if (action === 'artifact.get') {
                        const { artifactId } = input as { artifactId: string };
                        const response = await request('GET', '/v1/artifacts/' + artifactId);
                        if (response.statusCode === 404) return { artifact: null };
                        expect(response.statusCode, response.body).toBe(200);
                        const row = ArtifactHttpReadV1Schema.parse(response.json());
                        const { body } = decodePlainArtifactStoredContent(row.body) as { body: string };
                        return { artifact: { artifactId, body, header: decodePlainArtifactStoredContent(row.header),
                            ownerAccountId: row.ownerAccountId, access: row.access, publicAudience: row.publicAudience,
                            revision: { headerVersion: row.headerVersion, bodyVersion: row.bodyVersion },
                            seq: row.seq, createdAt: row.createdAt, updatedAt: row.updatedAt } };
                    }
                    expect(action).toEqual(SAVED_DATABASE_QUERY_CONNECTION_PLACEMENT_ACTION_V1);
                    return kit.invokeAction(SAVED_DATABASE_QUERY_CONNECTION_PLACEMENT_ACTION_V1.localId,
                        input as Parameters<typeof kit.invokeAction>[1], { ...invocation, services: { storage } });
                };
                const unexpectedAction = async (): Promise<never> => { throw new Error('Expected only finite Actions'); };
                const actions: ActionsService = {
                    execute: execute as ActionsService['execute'],
                    observe: unexpectedAction,
                    executeAdmittedTargetedOperation: unexpectedAction,
                    observeAdmittedTargetedOperation: unexpectedAction,
                    executeWithExecutionOrigin: unexpectedAction,
                    executeAdmittedTargetedOperationWithExecutionOrigin: unexpectedAction,
                };
                return {
                    collection: account.collection(savedDatabaseQueries),
                    connections: account.collection(databaseConnections),
                    request, reads,
                    view: (action: Parameters<typeof views.invokeAction>[0], input: Parameters<typeof views.invokeAction>[1]) =>
                        views.invokeAction(action, input, { ...invocation,
                            services: { actions } }),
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

                const machine = { machineId: randomUUID(), installationId: randomUUID() };
                await author.connections.put({ ...input.connectionRef, label: 'Billing SQLite', engine: 'sqlite',
                    placement: 'machine', originMachine: machine, agentAccess: 'read', projectKey: 'billing',
                    originScope: { kind: 'machine', serverId: 'home', accountId: owner }, savedSecretRef: 'fixture-sqlite-file' },
                { expectedRevision: 'absent' });
                const created = await author.view(ANALYTICS_VIEW_ACTION_IDS.create, {
                    title: 'Billing Data View', source: { kind: 'database-query', savedQuery: query }, presentation: { kind: 'table' },
                });
                const { artifactId } = created as { artifactId: string };
                expect(query.rowId).toMatch(/^[a-f0-9]{64}:1$/);
                const location = { artifactId };
                await expect(author.view(ANALYTICS_VIEW_SOURCE_PLACEMENT_ACTION_V1.localId, location)).resolves.toEqual(machine);
                const groupAudience = { kind: 'group', teamId: team.id, groupId: group.id } as const;
                const granted = await author.request('PUT', '/v1/artifacts/' + artifactId + '/access/grants', {
                    artifactId, principal: groupAudience, accessLevel: 'view',
                });
                expect(granted.statusCode, granted.body).toBe(200);
                const guests = [bind(plainGuest), bind(encryptedGuest, encryptedGuestKeys)];
                const recipients = [member, ...guests];
                for (const [principal, admitted] of [[audience, [member]], [groupAudience, recipients]] as const) {
                    await expect(author.invoke(SAVED_DATABASE_QUERY_SHARE_ACTION_LOCAL_ID_V1, { query, audience: principal }))
                        .resolves.toEqual({ ok: true });
                    await expect(author.collection.sharing.listGrants(query.rowId)).resolves.toMatchObject({
                        grants: [{ principal, accessLevel: 'view' }],
                    });
                    for (const [index, recipient] of recipients.entries()) {
                        const read = await recipient.request('GET', '/v1/artifacts/' + artifactId);
                        expect(read.statusCode, read.body).toBe(200);
                        expect(ArtifactHttpReadV1Schema.parse(read.json()).access).toBe('view');
                        recipient.reads.length = 0;
                        const allowed = admitted.some(account => account === recipient);
                        await expect.soft(recipient.view(ANALYTICS_VIEW_SOURCE_PLACEMENT_ACTION_V1.localId, location),
                            `${principal.kind}, reader ${index}`).rejects.toMatchObject({
                            code: allowed ? 'database_connection_not_shared' : 'collection_unavailable',
                        });
                        expect(recipient.reads).toEqual([
                            { collectionId: savedDatabaseQueries.id, rowId: query.rowId, status: allowed ? 200 : 404 },
                            ...(allowed ? [{ collectionId: databaseConnections.id, rowId: input.connectionRef.connectionId, status: 404 }] : []),
                        ]);
                    }
                    await expect(author.invoke(SAVED_DATABASE_QUERY_UNSHARE_ACTION_LOCAL_ID_V1, query)).resolves.toEqual({ ok: true, changed: true });
                }

                // The connection's own grant follows Home membership independently of any saved query.
                const readOnlyRef = 'fixture-read-only-login';
                const connection = await author.connections.put({ ...input.connectionRef,
                    connectionId: randomUUID(), label: 'Billing PostgreSQL', engine: 'postgresql',
                    placement: 'machine', originMachine: machine, agentAccess: 'read',
                    savedSecretRef: 'fixture-owner-login', teamReadSecretRef: readOnlyRef,
                }, { expectedRevision: 'absent' });
                const teamGrant = await author.connections.sharing.setGrant(connection.rowId, {
                    principal: audience, accessLevel: 'edit', expectedRevision: connection.revision,
                });
                const groupGrant = await author.connections.sharing.setGrant(connection.rowId, {
                    principal: groupAudience, accessLevel: 'view', expectedRevision: teamGrant.revision ?? connection.revision,
                    preserveHigherAccess: true,
                });
                await expect(author.connections.sharing.setGrant(connection.rowId, {
                    principal: audience, accessLevel: 'view', expectedRevision: groupGrant.revision ?? connection.revision,
                    preserveHigherAccess: true,
                })).resolves.toMatchObject({ changed: false });
                await expect(author.connections.sharing.listGrants(connection.rowId)).resolves.toMatchObject({
                    grants: expect.arrayContaining([
                        expect.objectContaining({ principal: audience, accessLevel: 'edit' }),
                        expect.objectContaining({ principal: groupAudience, accessLevel: 'view' }),
                    ]),
                });
                const assertConnection = async (recipient: ReturnType<typeof bind>, readable: boolean) => {
                    recipient.reads.length = 0;
                    const read = recipient.connections.sharing.get({ ownerAccountId: owner, rowId: connection.rowId });
                    if (readable) await expect(read).resolves.toMatchObject({ value: { teamReadSecretRef: readOnlyRef } });
                    else await expect(read).rejects.toMatchObject({ code: 'collection_unavailable' });
                    expect(recipient.reads).toEqual([
                        { collectionId: databaseConnections.id, rowId: connection.rowId, status: readable ? 200 : 404 },
                    ]);
                };
                const guestMembership = await db.teamMembership.findFirstOrThrow({ where: { accountId: plainGuest, teamId: team.id } });
                const guestInGroup = { teamId: team.id, teamGroupId: group.id, teamMembershipId: guestMembership.id };
                await db.teamGroupMembership.deleteMany({ where: guestInGroup });
                await assertConnection(member, true);
                await assertConnection(guests[0]!, false);
                await assertConnection(guests[1]!, true);
                await db.teamGroupMembership.create({ data: { ...guestInGroup, nativeContribution: true } });
                await assertConnection(guests[0]!, true);
                await db.teamGroupMembership.deleteMany({ where: guestInGroup });
                await assertConnection(guests[0]!, false);
                await expect(author.connections.sharing.revokeTeamGrants([connection.rowId])).resolves.toMatchObject({ changed: true });
                await expect(author.connections.sharing.listGrants(connection.rowId)).resolves.toMatchObject({ grants: [] });
                await assertConnection(member, false);
                await assertConnection(guests[1]!, false);
            } finally {
                await views.dispose();
                await kit.dispose();
            }
        });
    } finally {
        await harness.close();
    }
}, 120_000);
