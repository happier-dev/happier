import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
    ProviderConnectionsCatalogV1Schema, ProviderConnectionsRowMutationResponseV1Schema,
} from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import {
    CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1,
    CONNECTED_PRESENTATION_ROWS_ROUTE_V1,
} from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { NOTIFICATION_CHANNELS_ROUTE_V1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { recordDriverStatements } from '@/testkit/driverStatements';
import { registerProviderConnectionsRoutes } from './registerProviderConnectionsRoutes';
import { registerConnectedAccountConfigurationRowsRoutes } from '../connectedAccounts/registerConfigurationRowsRoutes';
import { registerConnectedMetadataRoutes } from '../connectedAccounts/registerConnectedMetadataRoutes';
import { registerNotificationChannelRoutes } from '../notifications/registerNotificationChannelRoutes';
import { registerConfiguredAgentRowsRoutes } from '../agents/registerConfiguredAgentRowsRoutes';
import { mutateConnectedAccountCatalogRow } from '../connectedAccounts/configurationRows';
import { mutateConnectedPresentationRowInTx, mutateConnectedAcknowledgementsRowInTx } from '../connectedAccounts/presentationRows';
import { mutateNotificationChannelCatalog } from '../notifications/channelRows';
import { mutateConfiguredAgentCatalogRow } from '../agents/configuredAgentRows';
import { inTx } from '@/storage/inTx';
import { initEncrypt } from '@/modules/encrypt';
import { createSavedSecretResourceInTx } from '../savedSecrets/savedSecretResourceService';

const statements: string[] = [];

function accountContentReads(): string[] {
    return statements.filter(sql =>
        /^\s*SELECT\b[\s\S]*\bFROM\s+"(?:public"\.)?"?Account"/i.test(sql)
        && !/\bFOR\s+(?:KEY\s+SHARE|NO\s+KEY\s+UPDATE|UPDATE)\b/i.test(sql),
    );
}

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Providers Account-KV singleton read and mutation costs (PostgreSQL)', () => {
    let accountId: string;

    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Run with the disposable PostgreSQL DB-contract harness');
        }
        process.env.HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST = 'none';
        initDbPostgres({
            onDriverStatement: recordDriverStatements(({ query }) => statements.push(query)),
        });
        await db.$connect();
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        accountId = account.id;
    });

    afterAll(async () => {
        if (accountId) await db.account.delete({ where: { id: accountId } }).catch(() => {});
        await shutdownDbClient();
        vi.unstubAllEnvs();
    });

    it('serves all six Providers-owned Account-KV singleton GET routes in one SQL statement each', async () => {
        await withAuthenticatedTestApp(app => {
            registerProviderConnectionsRoutes(app);
            registerConnectedAccountConfigurationRowsRoutes(app);
            registerConnectedMetadataRoutes(app);
            registerNotificationChannelRoutes(app);
            registerConfiguredAgentRowsRoutes(app);
        }, async app => {
            const routes = [
                PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
                `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`,
                CONNECTED_PRESENTATION_ROWS_ROUTE_V1,
                CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1,
                NOTIFICATION_CHANNELS_ROUTE_V1,
                ACP_CATALOG_ROWS_ROUTE_V1,
            ];
            for (const url of routes) {
                statements.length = 0;
                const response = await app.inject({
                    method: 'GET',
                    url,
                    headers: { 'x-test-user-id': accountId },
                });
                expect(response.statusCode, url).toBe(200);
                expect(response.json(), url).toEqual({ status: 'absent' });
                expect(statements.length, `${url} statements: ${statements.join(' | ')}`).toBe(1);
            }
        });
    });

    it('does no Saved Secret admission work for a Plain model edit that keeps the admitted slot', async () => {
        vi.stubEnv('HANDY_MASTER_SECRET', 'provider-catalog-cost-contract');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        await initEncrypt();
        const resourceId = randomUUID();
        expect(await inTx(tx => createSavedSecretResourceInTx(tx, {
            accountId, resourceId, kind: 'token', displayName: 'Provider model fixture', encryptionMode: 'plain',
            storedContent: { t: 'plain', v: { v: 1, name: 'Provider model fixture', kind: 'token', value: 'test-secret' } },
        }))).toMatchObject({ ok: true });
        const ref = formatSharedSavedSecretRefV1(resourceId);
        const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [{ v: 1, id: 'pc_one', source: { kind: 'contribution', contributionKey: 'plugin/provider' },
                role: 'named', displayName: 'Provider', displayNameMode: 'custom', revision: 0, createdAt: 1, updatedAt: 1 }],
            secretBindingsByConnectionId: { pc_one: { account: { apiKey: ref } } },
        });
        await withAuthenticatedTestApp(registerProviderConnectionsRoutes, async app => {
            const write = async (version: number | 'absent', candidate: typeof catalog, prove: boolean) => {
                const response = await app.inject({ method: 'POST', url: PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
                    headers: { 'x-test-user-id': accountId }, payload: {
                        expectedRevision: version, ...(version === 'absent' ? { sourceSettingsVersion: 0 } : {}),
                        content: { t: 'plain', v: candidate }, referencedSavedSecretIds: [ref],
                        savedSecretRevisions: prove ? [{ resourceId, expectedRevision: 1 }] : [],
                    } });
                expect(response.statusCode).toBe(200);
                return ProviderConnectionsRowMutationResponseV1Schema.parse(response.json());
            };
            const initial = await write('absent', catalog, true);
            expect(initial.status).toBe('updated');
            if (initial.status !== 'updated') throw new Error('Expected the established reference to be admitted');
            statements.length = 0;
            const edited = { ...catalog, manualModelsByConnectionId: { pc_one: [{ id: 'model/a', addedAt: 3 }] } };
            const updated = await write(initial.revision, edited, false);
            expect(updated.status).toBe('updated');
            const secretQueries = statements.filter(sql => /\bSavedSecret(?:Resource|AccountGrant|TeamGrant|GroupGrant)\b/.test(sql));
            const exclusiveAccountReads = statements.filter(sql => /\bAccount\b[\s\S]*\bFOR\s+UPDATE\b/i.test(sql));
            expect({ savedSecretQueries: secretQueries.length, exclusiveAccountReads: exclusiveAccountReads.length }).toEqual({
                savedSecretQueries: 0, exclusiveAccountReads: 0,
            });
            if (updated.status !== 'updated') throw new Error('Expected the model edit to retain the binding');
            expect(await write(initial.revision, edited, false)).toEqual({ status: 'conflict', revision: updated.revision });
            const addedSlot = { ...edited, secretBindingsByConnectionId: {
                pc_one: { account: { apiKey: ref, secondary: ref } },
            } };
            expect(await write(updated.revision, addedSlot, false)).toMatchObject({ status: 'invalid-reference' });
            expect(await write(updated.revision, addedSlot, true)).toMatchObject({ status: 'updated' });
        });
    });

    it('acquires the Account encryption fence once per singleton catalog update', async () => {
        // Initialize each row first so we measure steady-state updates cleanly.
        const initConfig = await mutateConnectedAccountCatalogRow({
            accountId, key: 'purposes', expectedRevision: 'absent', sourceSettingsVersion: 0, referencedSavedSecretIds: [],
            content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } },
        });
        expect(initConfig.status).toBe('updated');
        const initPresentation = await inTx(tx => mutateConnectedPresentationRowInTx(tx, {
            accountId, expectedRevision: 'absent', sourceSettingsVersion: 0,
            content: { t: 'plain', v: { v: 1, entries: [] } },
        }));
        expect(initPresentation.status).toBe('updated');
        const initAck = await inTx(tx => mutateConnectedAcknowledgementsRowInTx(tx, {
            accountId, expectedRevision: 'absent', sourceSettingsVersion: 0,
            content: { t: 'plain', v: { v: 1, entries: [] } },
        }));
        expect(initAck.status).toBe('updated');
        const initChannel = await mutateNotificationChannelCatalog({
            accountId, expectedRevision: 'absent', sourceSettingsVersion: 0, savedSecretRevisions: [],
            content: { t: 'plain', v: { v: 1, channels: [] } },
        });
        expect(initChannel.status).toBe('updated');
        const initAgent = await mutateConfiguredAgentCatalogRow({
            accountId, expectedRevision: 'absent', source: 'fresh', sourceSettingsVersion: 0, referencedSavedSecretIds: [],
            content: { t: 'plain', v: { v: 1, definitions: [] } },
        });
        expect(initAgent.status).toBe('updated');

        statements.length = 0;
        const configResult = await mutateConnectedAccountCatalogRow({
            accountId, key: 'purposes', expectedRevision: 0, referencedSavedSecretIds: [],
            content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } },
        });
        expect(configResult.status).toBe('updated');
        expect(accountContentReads().length, `configurationRows Account reads: ${accountContentReads().join(' | ')}`).toBe(1);

        statements.length = 0;
        const presentationResult = await inTx(tx => mutateConnectedPresentationRowInTx(tx, {
            accountId, expectedRevision: 0,
            content: { t: 'plain', v: { v: 1, entries: [] } },
        }));
        expect(presentationResult.status).toBe('updated');
        expect(accountContentReads().length, `presentationRows Account reads: ${accountContentReads().join(' | ')}`).toBe(1);

        statements.length = 0;
        const ackResult = await inTx(tx => mutateConnectedAcknowledgementsRowInTx(tx, {
            accountId, expectedRevision: 0,
            content: { t: 'plain', v: { v: 1, entries: [] } },
        }));
        expect(ackResult.status).toBe('updated');
        expect(accountContentReads().length, `acknowledgements Account reads: ${accountContentReads().join(' | ')}`).toBe(1);

        statements.length = 0;
        const channelResult = await mutateNotificationChannelCatalog({
            accountId, expectedRevision: 0, savedSecretRevisions: [],
            content: { t: 'plain', v: { v: 1, channels: [] } },
        });
        expect(channelResult.status).toBe('updated');
        expect(accountContentReads().length, `channelRows Account reads: ${accountContentReads().join(' | ')}`).toBe(1);

        statements.length = 0;
        const agentResult = await mutateConfiguredAgentCatalogRow({
            accountId, expectedRevision: 0, referencedSavedSecretIds: [],
            content: { t: 'plain', v: { v: 1, definitions: [] } },
        });
        expect(agentResult.status).toBe('updated');
        expect(accountContentReads().length, `configuredAgentRows Account reads: ${accountContentReads().join(' | ')}`).toBe(1);
    });
});
