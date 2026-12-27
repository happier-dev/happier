import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from '@happier-dev/protocol/plugins/data/collectionQueryWireV1';
import { createPluginAvailabilityOperations } from '@/app/plugins/availability/operations';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db, getDbProviderFromEnv, initDbPostgres } from '@/storage/db';
import { recordDriverStatements, type DriverStatementEvent } from '@/testkit/driverStatements';
import { mutatePluginCollection } from './mutation';
import { listSharedCollectionResources } from './sharingResourceService';
import { queryPluginCollection } from './uiQuery';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Collection paging PostgreSQL contract', () => {
    const statements: DriverStatementEvent[] = [];
    beforeAll(async () => {
        const testUrl = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
        if (!testUrl || process.env.DATABASE_URL !== testUrl) throw new Error('Use the disposable PostgreSQL contract harness');
        initDbPostgres({ onDriverStatement: recordDriverStatements(statement => {
            if (statement.query.includes('AS collection_page_keys')) statements.push(statement);
        }) });
        await db.$connect();
    });
    afterAll(async () => { await db.$disconnect(); });

    it('pages tied mixed-case Collection row IDs in the same order as PostgreSQL seeks', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const recipient = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Paging Team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient.id, role: 'member' } });

        const suffix = randomUUID();
        const identity = { pluginId: `example.collection-paging.${suffix}`, collectionId: 'tasks' };
        const manifest = { schemaVersion: 2, id: identity.pluginId, version: '1.0.0', displayName: 'Collection paging',
            engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: { accountCollections: [{
                id: identity.collectionId, schemaVersion: 1, rowIdField: 'id',
                schema: { type: 'object', properties: { id: { type: 'string', maxLength: 256 }, title: { type: 'string', maxLength: 256 } },
                    required: ['id', 'title'], additionalProperties: false },
                serverReadable: ['title'], indexes: [{ id: 'by-title', fields: [{ field: 'title', direction: 'asc' }] }],
            }] } };
        await createPluginAvailabilityOperations().claimCollectionWriters({ accountId: owner.id, input: { manifest } });
        const { schemaVersion, contractDigest } = await db.pluginCollectionContract.findFirstOrThrow({
            where: identity, select: { schemaVersion: true, contractDigest: true },
        });
        const authentication = createPresentUserSessionAccessAuthentication();
        const request = { ...identity, readerContext: { ...identity, schemaVersion, contractDigest } };
        const fixture = ['a', 'A', 'b', 'B'].map((letter, n) => ({ id: `${letter}-${suffix}`, rowId: `task-${n}` }));
        expect((await mutatePluginCollection({ accountId: owner.id, authentication, request: {
            ...identity, writerContext: { schemaVersion, contractDigest },
            operations: fixture.map(({ rowId }) => ({ kind: 'put', rowId, expectedRevision: 'absent', expectedAbsenceEpoch: 0,
                content: { t: 'plain', v: {} }, projection: { title: 'Tie' } })),
        } })).status).toBe('updated');
        for (const { id, rowId } of fixture) {
            await db.pluginCollectionRow.updateMany({ where: { ...identity, rowId },
                data: { id, updatedAt: new Date('2026-12-27T00:00:00.000Z') } });
        }
        await db.pluginCollectionGrant.createMany({ data: fixture.map(({ id }, n) => ({
            rowDbId: id, createdByAccountId: owner.id, accessLevel: 'view',
            ...(n < 2 ? { principalKind: 'account', accountId: recipient.id } : { principalKind: 'team', teamId: team.id }),
        })) });

        const ordered = await db.pluginCollectionRow.findMany({ where: identity, select: { id: true, rowId: true }, orderBy: { id: 'asc' } });
        const [{ datcollate }] = await db.$queryRaw<Array<{ datcollate: string }>>`SELECT datcollate FROM pg_database WHERE datname = current_database()`;
        console.info('Collection physical ID order', datcollate, ordered.map(row => row.id[0]).join(' '));
        const ascending = ordered.map(({ rowId }) => rowId);
        const descending = [...ascending].reverse();
        const readRecency = (cursor?: string) => ({
            ...request, index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, prefix: [], order: 'desc' as const, limit: 1,
            ...(cursor === undefined ? {} : { cursor }),
        });
        async function readAll(read: (cursor?: string) => Promise<{ rowIds: string[]; cursor: string | null | undefined }>) {
            const rowIds: string[] = [];
            let cursor: string | null | undefined;
            for (let i = 0; i < fixture.length; i += 1) {
                const page = await read(cursor ?? undefined);
                rowIds.push(...page.rowIds);
                cursor = page.cursor;
                if (!cursor) break;
            }
            expect(cursor).toBeFalsy();
            return rowIds;
        }
        expect.soft(await readAll(async cursor => {
            const { index, ...query } = readRecency(cursor);
            const page = await queryPluginCollection({ accountId: owner.id, request: { ...query, indexId: index } });
            return { rowIds: page.rows.map(row => row.rowId), cursor: page.nextCursor };
        }), 'owner recency').toEqual(descending);
        expect.soft(await readAll(async cursor => {
            const page = await listSharedCollectionResources(recipient.id, { ...request, query: readRecency(cursor) }, authentication);
            return { rowIds: page.resources.map(row => row.rowId), cursor: page.nextCursor };
        }), 'shared recency').toEqual(descending);
        expect.soft(await readAll(async cursor => {
            const page = await listSharedCollectionResources(recipient.id, { ...request, projection: 'identity', limit: 1,
                ...(cursor === undefined ? {} : { cursor }) }, authentication);
            return { rowIds: (page.identities ?? []).map(row => row.rowId), cursor: page.nextCursor };
        }), 'shared ID-only').toEqual(ascending);
        expect(await readAll(async cursor => {
            const page = await listSharedCollectionResources(recipient.id, { ...request, query: {
                index: 'by-title', prefix: ['Tie'], order: 'asc', limit: 1, ...(cursor === undefined ? {} : { cursor }),
            } }, authentication);
            return { rowIds: page.resources.map(row => row.rowId), cursor: page.nextCursor };
        })).toEqual(fixture.map(row => row.rowId));

        for (const order of ['ASC', 'DESC']) {
            const merge = statements.find(({ query }) => query.includes(`id ${order}`));
            expect(merge).toBeDefined();
            const plan = await db.$queryRawUnsafe<Array<{ 'QUERY PLAN': string }>>(
                `EXPLAIN (ANALYZE, COSTS OFF) ${merge!.query}`, ...JSON.parse(merge!.params),
            );
            const steps = plan.map(row => row['QUERY PLAN']).join('\n');
            expect(steps).toMatch(/Function Scan on jsonb_to_recordset collection_page_keys/);
            expect(steps).not.toContain('PluginCollectionRow');
            console.info(`Collection key merge ${order} plan\n${steps}`);
        }
    });
});
