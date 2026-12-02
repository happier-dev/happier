import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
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

const statements = vi.hoisted(() => [] as string[]);

vi.mock('@/storage/prismaClientConstruction', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/storage/prismaClientConstruction')>();
    return {
        ...actual,
        createDefaultPrismaClient: (...[url, provider, options]: Parameters<typeof actual.createDefaultPrismaClient>) =>
            actual.createDefaultPrismaClient(url, provider, {
                ...options,
                onDriverStatement: recordDriverStatements(({ query }) => statements.push(query)),
            }),
    };
});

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
        initDbPostgres();
        await db.$connect();
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        accountId = account.id;
    });

    afterAll(async () => {
        if (accountId) await db.account.delete({ where: { id: accountId } }).catch(() => {});
        await shutdownDbClient();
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
