import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import { encodeBase64, sealPluginCollectionPrivatePayloadV1 } from '@happier-dev/protocol';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { prepareVerifiedOtherResourceRecipientEnvelopeV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { TEAM_SHAREABLE_COLLECTION_RESOURCE_KIND_V1 } from '@happier-dev/protocol/teams/teamShareableResourceKindV1';
import { PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from '@happier-dev/protocol/plugins/data/collectionQueryWireV1';
import { decodeBase64 } from 'privacy-kit';
import { listArtifactHeaderPageForCaller } from '@/app/artifacts/artifactAccessService';
import { createDiscussion } from '@/app/discussions/mutations';
import { listDiscussions } from '@/app/discussions/queries';
import { readTeamSharedResourcesSummaryInTx } from '@/app/teams/sharedResources';
import { createPluginAvailabilityOperations } from '@/app/plugins/availability/operations';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createDbMaintenanceClient, db, getDbProviderFromEnv, initDbMysql, initDbPostgres } from '@/storage/db';
import * as databaseTransactions from '@/storage/inTx';
import { inTx } from '@/storage/inTx';
import { getActivePrismaRuntime } from '@/storage/prisma';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { recordDriverStatements, type DriverStatementEvent } from '@/testkit/driverStatements';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { materializePluginCollectionContractsFromManifestTx } from './contracts';
import { mutatePluginCollection } from './mutation';
import { setCollectionGrant, revokeCollectionGrant, readCollectionRecipientCensus, commitCollectionRecipientKeys, listCollectionGrants } from './sharingAccessService';
import { countTeamSharedCollectionsInTx, readSharedCollectionResource, putSharedCollectionResource, listSharedCollectionResources } from './sharingResourceService';
import { queryPluginCollection } from './uiQuery';

function json(value: unknown): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

describe('Collection sharing database contract', () => {
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    let sqlite: LightSqliteHarness | undefined;
    beforeAll(async () => {
        if (provider === 'sqlite') {
            sqlite = await createLightSqliteHarness({ tempDirPrefix: 'happier-collection-sharing-',
                initAuth: false, initEncrypt: false, initFiles: false });
            return;
        }
        const testUrl = provider === 'mysql' ? process.env.HAPPIER_TEST_MYSQL_DATABASE_URL : process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
        if (!testUrl || process.env.DATABASE_URL !== testUrl) throw new Error('Use the disposable database contract harness');
        if (provider === 'mysql') await initDbMysql(); else initDbPostgres();
        await db.$connect();
    }, 120_000);
    afterAll(async () => { if (sqlite) await sqlite.close(); else await db.$disconnect(); });

    it('pages only what the Teams that accept the caller\'s sign-in share', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain', publicKey: randomUUID() } });
        const signInTeam = await db.team.create({ data: { name: 'Signed in', authenticationPolicy: {
            v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }] } } });
        const openTeam = await db.team.create({ data: { name: 'Open' } });
        const membership = await db.teamMembership.create({ data: { teamId: signInTeam.id, accountId: member.id, role: 'member' } });
        await db.teamMembership.create({ data: { teamId: openTeam.id, accountId: member.id, role: 'member' } });
        const group = await db.teamGroup.create({ data: { teamId: signInTeam.id, name: 'Developers' } });
        await db.teamGroupMembership.create({ data: { teamId: signInTeam.id, teamGroupId: group.id, teamMembershipId: membership.id } });
        const identity = { pluginId: `example.sharing.signin.${randomUUID()}`, collectionId: 'issues' };
        const manifest = { schemaVersion: 2, id: identity.pluginId, version: '1.0.0', displayName: 'Shared issues',
            engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: { accountCollections: [{
                id: identity.collectionId, schemaVersion: 1, rowIdField: 'id',
                schema: { type: 'object', properties: { id: { type: 'string', maxLength: 256 }, environment: { type: 'string', maxLength: 256 } },
                    required: ['id', 'environment'], additionalProperties: false },
                serverReadable: ['environment'], indexes: [{ id: 'by-environment', fields: [{ field: 'environment', direction: 'asc' }] }],
            }] } };
        await createPluginAvailabilityOperations().claimCollectionWriters({ accountId: owner.id, input: { manifest } });
        const { schemaVersion, contractDigest } = await db.pluginCollectionContract.findFirstOrThrow({
            where: identity, select: { schemaVersion: true, contractDigest: true } });
        const authentication = createPresentUserSessionAccessAuthentication();
        const rowIds = ['by-group', 'by-both', 'by-team'];
        await mutatePluginCollection({ accountId: owner.id, authentication, request: { ...identity, writerContext: { schemaVersion, contractDigest },
            operations: rowIds.map((rowId, n) => ({ kind: 'put' as const, rowId, expectedRevision: 'absent' as const, expectedAbsenceEpoch: 0,
                content: { t: 'plain' as const, v: {} }, projection: { environment: `preview-${n}` } })) } });
        // Every order reads a withheld row first: by id, by the declared index and by the last change.
        const dbIds = new Map(rowIds.map((rowId, n) => [rowId, `${n}-${randomUUID().slice(0, 23)}`]));
        for (const [n, rowId] of rowIds.entries()) await db.pluginCollectionRow.updateMany({ where: { ...identity, accountId: owner.id, rowId },
            data: { id: dbIds.get(rowId)!, updatedAt: new Date(1_800_000_000_000 - n * 1000) } });
        const grant = (rowId: string, principal: { principalKind: string; teamId?: string; teamGroupId?: string }) => ({
            rowDbId: dbIds.get(rowId)!, accessLevel: 'view' as const, createdByAccountId: owner.id, ...principal });
        const byTeam = (teamId: string) => ({ principalKind: 'team', teamId });
        await db.pluginCollectionGrant.createMany({ data: [grant('by-group', { principalKind: 'group', teamGroupId: group.id }),
            grant('by-both', byTeam(signInTeam.id)), grant('by-both', byTeam(openTeam.id)), grant('by-team', byTeam(signInTeam.id))] });

        const request = { ...identity, readerContext: { ...identity, schemaVersion, contractDigest } };
        const withoutSignIn = { ...authentication, authenticationEvidence: [] };
        const withSignIn = { ...authentication, authenticationEvidence: [{ kind: 'home_method' as const, methodId: 'key_challenge' }] };
        type Selection = { limit: number } | { query: { index: string; prefix: []; order: 'asc' | 'desc'; limit: number } };
        const read = async (selection: Selection, caller: typeof authentication) => {
            const { resources, nextCursor } = await listSharedCollectionResources(member.id, { ...request, ...selection }, caller);
            return { rowIds: resources.map(({ rowId }) => rowId), more: nextCursor !== null };
        };
        const selections: Selection[] = [{ limit: 1 }, { query: { index: 'by-environment', prefix: [], order: 'asc', limit: 1 } },
            { query: { index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, prefix: [], order: 'desc', limit: 1 } }];
        for (const selection of selections) {
            expect(await read(selection, withoutSignIn), JSON.stringify(selection)).toEqual({ rowIds: ['by-both'], more: false });
            expect(await read(selection, withSignIn), JSON.stringify(selection)).toEqual({ rowIds: ['by-group'], more: true });
        }
    });

    it('seeks the grant and declared index keys before reading one page of row bodies', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Index cost' } });
        const pluginId = `example.sharing.index.${randomUUID()}`;
        const collectionId = 'issues';
        const index = 'by-environment';
        const authentication = createPresentUserSessionAccessAuthentication();
        const manifest = { schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Indexed sharing',
            engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: { accountCollections: [{
                id: collectionId, schemaVersion: 1, rowIdField: 'id',
                schema: { type: 'object', properties: {
                    id: { type: 'string', maxLength: 256 }, environment: { type: 'string', maxLength: 256 },
                }, required: ['id', 'environment'], additionalProperties: false },
                serverReadable: ['environment'],
                indexes: [{ id: index, fields: [{ field: 'environment', direction: 'asc' }] }],
            }] } };
        const identity = { pluginId, collectionId };
        const { inReadSnapshot } = databaseTransactions;
        const snapshots = vi.spyOn(databaseTransactions, 'inReadSnapshot');
        try {
            await createPluginAvailabilityOperations().claimCollectionWriters({ accountId: owner.id, input: { manifest } });
            const { schemaVersion, contractDigest } = await db.pluginCollectionContract.findFirstOrThrow({
                where: identity, select: { schemaVersion: true, contractDigest: true },
            });
            const ref = { ...identity, schemaVersion, contractDigest };
            await db.teamMembership.createMany({ data: [
                { teamId: team.id, accountId: owner.id, role: 'owner' },
                { teamId: team.id, accountId: member.id, role: 'member' },
            ] });
            for (const start of [0, 32, 64]) {
                const result = await mutatePluginCollection({ accountId: owner.id, authentication, request: {
                    ...identity, writerContext: { schemaVersion: ref.schemaVersion, contractDigest: ref.contractDigest },
                    operations: Array.from({ length: 32 }, (_, offset) => {
                        const n = start + offset;
                        return { kind: 'put' as const, rowId: `issue-${n}`, expectedRevision: 'absent' as const,
                            expectedAbsenceEpoch: 0, content: { t: 'plain' as const, v: {} },
                            projection: { environment: n < 3 ? 'preview' : 'production' } };
                    }),
                } });
                expect(result.status).toBe('updated');
            }
            await db.pluginCollectionRow.updateMany({ where: { ...identity, accountId: owner.id, rowId: 'issue-0' },
                data: { id: 'Aa-_0123456789abcdefgg' } });
            const rows = await db.pluginCollectionRow.findMany({ where: { accountId: owner.id, ...identity },
                select: { id: true, rowId: true } });
            await db.pluginCollectionGrant.createMany({ data: rows.filter(row => row.rowId !== 'issue-2').map(row => ({
                rowDbId: row.id, principalKind: 'team', teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id,
            })) });

            if (provider === 'postgres') {
                const statements: DriverStatementEvent[] = [];
                const observed = await createDbMaintenanceClient('postgres', process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL, {
                    onDriverStatement: recordDriverStatements(event => statements.push(event)),
                });
                const transaction = db.$transaction;
                db.$transaction = new Proxy(transaction, { apply(_target, _receiver, args) {
                    return Reflect.apply(observed.$transaction, observed, args);
                } });
                try {
                    const request = { ...identity, readerContext: ref, sharedWithTeamId: team.id,
                        projection: 'identity' as const, limit: 1 };
                    const measurePage = async (cursor?: string) => {
                        statements.length = 0;
                        const result = await listSharedCollectionResources(member.id, { ...request, cursor });
                        expect(result.resources).toEqual([]);
                        expect(result.identities).toEqual([{
                            ownerAccountId: owner.id, rowId: expect.any(String), sharedWithTeamScope: 'team',
                        }]);
                        expect(result.nextCursor).toEqual(expect.any(String));
                        const reads = statements.filter(event => /^SELECT\b/i.test(event.query));
                        const rowReads = reads.filter(event => /FROM "(?:public"\.")?PluginCollectionRow"/u.test(event.query));
                        const bodyReads = reads.filter(event => /"(?:contentEnvelope|encryptedDataKey)"/u.test(event.query));
                        expect(bodyReads).toHaveLength(0);
                        return { cursor: result.nextCursor!, rowId: result.identities![0]!.rowId,
                            reads: reads.length, rowReads: rowReads.length, bodyReads: bodyReads.length };
                    };
                    const first = await measurePage();
                    const second = await measurePage(first.cursor);
                    expect(second.rowId).not.toBe(first.rowId);
                    expect(second.cursor).not.toBe(first.cursor);
                    for (const page of [first, second]) {
                        // Team admission, its Group list, the Team's grants, one page of rows and their contract.
                        expect(page).toMatchObject({ reads: 5, rowReads: 1, bodyReads: 0 });
                    }
                    console.info('TEAM_COLLECTION_IDENTITY_SQL', JSON.stringify({
                        pages: [first, second].map(({ reads, rowReads, bodyReads }) => ({ reads, rowReads, bodyReads })),
                    }));
                } finally {
                    db.$transaction = transaction;
                    await observed.$disconnect();
                }
            }
            const indexStatements: Prisma.Sql[] = [];
            const indexReads: number[] = [];
            const bodyReads: number[] = [];
            // Observe the real database boundary, including SQLite's dedicated read connection.
            snapshots.mockImplementation((read, options) =>
                inReadSnapshot(tx => read(new Proxy(tx, { get(client, key) {
                    if (key === '$queryRaw') return async (statement: Prisma.Sql) => {
                        const results = await client.$queryRaw<unknown[]>(statement);
                        if (statement.sql.includes('PluginCollectionIndexEntry')) {
                            indexStatements.push(statement);
                            indexReads.push(results.length);
                        }
                        return results;
                    };
                    if (key === 'pluginCollectionRow') return new Proxy(client.pluginCollectionRow, { get(delegate, operation) {
                        if (operation !== 'findMany') return Reflect.get(delegate, operation);
                        return async (input: Prisma.PluginCollectionRowFindManyArgs) => {
                            const results = await delegate.findMany(input);
                            if (input.select?.contentEnvelope) bodyReads.push(results.length);
                            return results;
                        };
                    } });
                    return Reflect.get(client, key);
                } })), options));
            const page = await listSharedCollectionResources(member.id, {
                ...identity, readerContext: ref, query: { index, prefix: ['preview'], order: 'asc', limit: 1 },
            });
            expect(page.resources.map(row => row.rowId)).toEqual(['issue-0']);
            expect(page.nextCursor).toEqual(expect.any(String));
            expect(indexReads).toEqual([2]);
            expect(bodyReads).toEqual([1]);
            const [statement] = indexStatements;
            if (!statement) throw new Error('Expected an ordinal index statement');
            const { sql } = getActivePrismaRuntime();
            if (provider === 'sqlite') {
                const steps = await db.$queryRaw<Array<{ detail: string }>>(sql`EXPLAIN QUERY PLAN ${statement}`);
                const plan = steps.map(step => step.detail).join('\n');
                expect(plan).toMatch(/SEARCH e USING INDEX PluginCollectionIndexEntry_(?:row_idx|sort_key)/);
                expect(plan).toMatch(/SEARCH g USING (?:COVERING )?INDEX PluginCollectionGrant_teamId_rowDbId_idx/);
                expect(plan).not.toMatch(/^SCAN (?:a|e|g|s)\b/m);
            } else if (provider === 'postgres') {
                // A small disposable fixture can be cheaper to scan. Check that the
                // production predicates offer indexed access paths to the optimizer.
                const plan = await db.$transaction(async tx => {
                    await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
                    const steps = await tx.$queryRaw<Array<{ 'QUERY PLAN': string }>>(sql`EXPLAIN ${statement}`);
                    return steps.map(step => step['QUERY PLAN']).join('\n');
                });
                expect(plan).toMatch(/Index (?:Only )?Scan using "PluginCollectionIndexEntry_(?:row_idx|sort_key)"/);
                expect(plan).toContain('PluginCollectionGrant_teamId_rowDbId_idx');
                expect(plan).not.toMatch(/Seq Scan on "PluginCollection(?:Row|IndexEntry|IndexState|Grant)"/);
            }

            await expect(listSharedCollectionResources(member.id, {
                ...identity, readerContext: ref,
                query: { index, prefix: ['preview'], order: 'asc', limit: 1, cursor: page.nextCursor! },
            })).resolves.toMatchObject({ resources: [{ rowId: 'issue-1' }], nextCursor: null });

            // Write-time ties use the physical row identity across Accounts. Give the
            // ungranted row the newest timestamp to make disclosure detectable.
            const newest = new Date('2100-01-03T00:00:00Z');
            const tied = new Date('2100-01-02T00:00:00Z');
            await db.pluginCollectionRow.updateMany({ where: { ...identity, accountId: owner.id, rowId: 'issue-2' },
                data: { updatedAt: newest, id: 'Aa-_0123456789abcdefgw' } });
            await db.pluginCollectionRow.updateMany({ where: { ...identity, accountId: owner.id, rowId: { in: ['issue-0', 'issue-1'] } },
                data: { updatedAt: tied } });
            const tiedOrder = rows.filter(row => ['issue-0', 'issue-1'].includes(row.rowId))
                .sort((left, right) => left.id > right.id ? -1 : 1).map(row => row.rowId);
            const query = { index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, prefix: [], order: 'desc' as const, limit: 1 };
            const sharedRequest = { ...identity, readerContext: ref, query };
            const ownRequest = { ...identity, readerContext: ref, ...query, indexId: query.index };
            const own = await queryPluginCollection({ accountId: owner.id, request: ownRequest });
            expect(own.rows.map(row => row.rowId)).toEqual(['issue-2']);
            expect(own.nextCursor).toEqual(expect.any(String));
            const ownNext = await queryPluginCollection({ accountId: owner.id, request: { ...ownRequest, cursor: own.nextCursor! } });
            expect(ownNext.rows.map(row => row.rowId)).toEqual([tiedOrder[0]]);

            // Measure shared body materialization separately from the owner look-ahead.
            bodyReads.length = 0;
            const first = await listSharedCollectionResources(member.id, sharedRequest);
            expect(first.resources.map(row => row.rowId)).toEqual([tiedOrder[0]]);
            expect(first.nextCursor).toEqual(expect.any(String));
            const second = await listSharedCollectionResources(member.id, {
                ...sharedRequest, query: { ...query, cursor: first.nextCursor! },
            });
            expect(second.resources.map(row => row.rowId)).toEqual([tiedOrder[1]]);
            expect(bodyReads).toEqual([1, 1]);
            await expect(listSharedCollectionResources(member.id, { ...sharedRequest, query: { ...query, cursor: own.nextCursor! } }))
                .rejects.toMatchObject({ code: 'collection_cursor_invalid' });

            // Composed negatives for the received row-recency page: no subject outside the grant reaches a row,
            // its position or its write time, and a cursor carries no authority of its own.
            const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
            const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
            const otherTeam = await db.team.create({ data: { name: 'Recency other Team' } });
            try {
                await db.teamMembership.createMany({ data: [
                    { teamId: team.id, accountId: guest.id, role: 'guest' },
                    { teamId: otherTeam.id, accountId: outsider.id, role: 'owner' },
                ] });
                const empty = { resources: [], nextCursor: null };
                // Another Team's owner, a Guest of the granted Team, and either of them naming the granted Team.
                for (const reader of [outsider, guest]) {
                    expect(await listSharedCollectionResources(reader.id, sharedRequest)).toMatchObject(empty);
                    expect(await listSharedCollectionResources(reader.id, { ...sharedRequest, sharedWithTeamId: team.id }))
                        .toMatchObject(empty);
                }
                // A granted member selecting a Team it does not belong to.
                expect(await listSharedCollectionResources(member.id, { ...sharedRequest, sharedWithTeamId: otherTeam.id }))
                    .toMatchObject(empty);
                // Another person's cursor is refused, not reinterpreted in the reader's scope.
                await expect(listSharedCollectionResources(outsider.id, { ...sharedRequest, query: { ...query, cursor: first.nextCursor! } }))
                    .rejects.toMatchObject({ code: 'collection_cursor_invalid' });
                await expect(listSharedCollectionResources(member.id, { ...sharedRequest, sharedWithTeamId: team.id,
                    query: { ...query, cursor: first.nextCursor! } })).rejects.toMatchObject({ code: 'collection_cursor_invalid' });
                // The cursor's position is not secret. A forged position above the ungranted newest row stays inside the grant.
                const firstRow = rows.find(row => row.rowId === tiedOrder[0])!;
                const minted = decodeBase64(first.nextCursor!, 'base64url');
                const mintedKey = new TextEncoder().encode(JSON.stringify([tied.getTime(), firstRow.id]));
                const header = minted.slice(0, minted.byteLength - mintedKey.byteLength);
                const forgedKey = new TextEncoder().encode(JSON.stringify([newest.getTime() + 1, 'zzzzzzzzzzzzzzzzzzzzzzzzz']));
                const forged = new Uint8Array(header.byteLength + forgedKey.byteLength);
                forged.set(header);
                new DataView(forged.buffer).setUint16(header.byteLength - 2, forgedKey.byteLength, false);
                forged.set(forgedKey, header.byteLength);
                const forgedPage = await listSharedCollectionResources(member.id, {
                    ...sharedRequest, query: { ...query, cursor: encodeBase64(forged, 'base64url') } });
                expect(forgedPage.resources.map(row => row.rowId)).toEqual([tiedOrder[0]]);
                // Revocation takes effect at the next page: the held cursor no longer reaches the revoked row.
                const revokedRow = rows.find(row => row.rowId === tiedOrder[1])!;
                await db.pluginCollectionGrant.deleteMany({ where: { rowDbId: revokedRow.id } });
                const afterRevoke = await listSharedCollectionResources(member.id, {
                    ...sharedRequest, query: { ...query, cursor: first.nextCursor! } });
                expect(afterRevoke.resources).toHaveLength(1);
                expect(afterRevoke.resources.map(row => row.rowId)).not.toContain(tiedOrder[1]);
                expect(afterRevoke.resources.map(row => row.rowId)).not.toContain('issue-2');
                // The owner's own recency page is scoped to the requesting Account.
                await expect(queryPluginCollection({ accountId: outsider.id, request: ownRequest }))
                    .rejects.toMatchObject({ code: 'collection_unavailable' });

                // A shared write advances the viewer's own AccountChange cursor in the same snapshot as the page.
                // A private owner write must not disclose a new cursor to the viewer.
                const rewrite = async (rowId: string) => await mutatePluginCollection({ accountId: owner.id, authentication, request: {
                    ...identity, writerContext: { schemaVersion, contractDigest },
                    operations: [{ kind: 'put', rowId, expectedRevision: 1,
                        content: { t: 'plain', v: {} }, projection: { environment: 'rewritten' } }],
                } });
                const before = await listSharedCollectionResources(member.id, sharedRequest);
                const viewerBefore = await db.account.findUniqueOrThrow({ where: { id: member.id }, select: { seq: true } });
                expect(before.changeCursor).toBe(viewerBefore.seq);
                expect((await rewrite('issue-2')).status).toBe('updated');
                expect((await listSharedCollectionResources(member.id, sharedRequest)).changeCursor).toBe(before.changeCursor);
                expect((await rewrite(tiedOrder[0])).status).toBe('updated');
                const after = await listSharedCollectionResources(member.id, sharedRequest);
                expect(after.changeCursor).toBe(viewerBefore.seq + 1);
                expect((await listSharedCollectionResources(member.id, { ...identity, readerContext: ref, limit: 1 })).changeCursor)
                    .toBeUndefined();
            } finally {
                await db.team.delete({ where: { id: otherTeam.id } });
                await db.teamMembership.deleteMany({ where: { accountId: { in: [outsider.id, guest.id] } } });
                await db.account.deleteMany({ where: { id: { in: [outsider.id, guest.id] } } });
            }
        } finally {
            snapshots.mockRestore();
            await db.team.delete({ where: { id: team.id } });
            await db.account.deleteMany({ where: { id: { in: [owner.id, member.id] } } });
            await db.pluginCollectionContract.deleteMany({ where: { pluginId } });
        }
    });

    it.skipIf(provider !== 'postgres')('counts a Team Collection from its own grants without reading rows one by one or their bodies', async () => {
        const databaseUrl = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
        if (!databaseUrl) throw new Error('Use the disposable PostgreSQL DB-contract harness');
        const statements: DriverStatementEvent[] = [];
        const client = await createDbMaintenanceClient('postgres', databaseUrl, {
            onDriverStatement: recordDriverStatements(event => statements.push(event)),
        });
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Collection aggregate' } });
        const pluginId = `example.sharing.aggregate.${randomUUID()}`;
        const collectionId = 'documents';
        const contract = await db.pluginCollectionContract.create({ data: {
            pluginId, collectionId, schemaVersion: 1, contractDigest: randomBytes(32).toString('base64url'),
            normalizedSchema: {}, indexes: [], relations: [], privacyProjection: {},
        } });
        try {
            await db.teamMembership.createMany({ data: [owner, viewer].map(account => ({
                accountId: account.id, teamId: team.id, role: 'member',
            })) });
            const row = await db.pluginCollectionRow.create({ data: { accountId: owner.id, pluginId, collectionId,
                rowId: 'shared', revision: 1, contractId: contract.id, contractDigest: contract.contractDigest,
                schemaVersion: 1, contentEnvelope: { t: 'plain', v: {} } } });
            await db.pluginCollectionGrant.create({ data: { rowDbId: row.id, principalKind: 'team', teamId: team.id,
                accessLevel: 'view', createdByAccountId: owner.id } });
            expect(await client.$transaction(tx => countTeamSharedCollectionsInTx(tx, {
                actorAccountId: viewer.id, sharedWithTeamId: team.id,
            }))).toEqual({ ok: true, collections: [{ collection: { pluginId, collectionId }, count: 1 }] });
            const reads = statements.filter(event => /^SELECT\b/i.test(event.query));
            expect(reads.some(event => /COUNT\(/i.test(event.query) && event.query.includes('"PluginCollectionRow"'))).toBe(true);
            const grantReads = reads.filter(event => /^SELECT\s+[^()]+\bFROM "(?:public"\.)?"PluginCollectionGrant"/i.test(event.query));
            expect(grantReads, 'one read of the Team grants through their own index').toHaveLength(1);
            expect(reads.filter(event => event.query.includes('"contentEnvelope"'))).toEqual([]);
        } finally {
            await client.$disconnect();
            await db.team.delete({ where: { id: team.id } });
            await db.account.deleteMany({ where: { id: { in: [owner.id, viewer.id] } } });
            await db.pluginCollectionContract.delete({ where: { id: contract.id } });
        }
    });

    it('preserves private relation edges for editor content writes and refuses target changes', async () => {
        const pluginId = `example.sharing.relations.${randomUUID()}`;
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const peer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const authentication = createPresentUserSessionAccessAuthentication();
        const manifest = { schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Sharing relation contract',
            engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: { accountCollections: [{
                id: 'documents', schemaVersion: 1, rowIdField: 'id', schema: { type: 'object', properties: {
                    id: { type: 'string', maxLength: 256 }, title: { type: 'string' },
                    parent: { type: 'string', maxLength: 256 },
                }, required: ['id', 'title'], additionalProperties: false }, serverReadable: ['title', 'parent'], indexes: [],
                relations: [{ id: 'parent', kind: 'collection', field: 'parent', collectionId: 'documents',
                    required: false, unique: false, onDelete: 'nullify' }],
            }] } };
        try {
            const [ref] = await inTx(tx => materializePluginCollectionContractsFromManifestTx({ tx, manifest }));
            if (!ref) throw new Error('Expected materialized collection');
            await db.accountPluginIntent.create({ data: { accountId: owner.id, pluginId, enabled: true,
                desiredVersion: null, offlineUiHosting: 'disabled', writableCollections: json([ref]) } });
            await db.userRelationship.create({ data: { fromUserId: peer.id, toUserId: owner.id, status: 'friend' } });
            for (const [rowId, parent] of [['private', null], ['shared', 'private']] as const) {
                expect((await mutatePluginCollection({ accountId: owner.id, authentication, request: { pluginId,
                    collectionId: ref.collectionId, writerContext: { schemaVersion: ref.schemaVersion, contractDigest: ref.contractDigest },
                    operations: [{ kind: 'put', rowId, expectedRevision: 'absent', expectedAbsenceEpoch: 0,
                        content: { t: 'plain', v: {} }, projection: { title: rowId, parent } }] } })).status).toBe('updated');
            }
            const address = { ownerAccountId: owner.id, pluginId, collectionId: ref.collectionId, rowId: 'shared' };
            await setCollectionGrant(owner.id, { ...address, principal: { kind: 'account', accountId: peer.id },
                accessLevel: 'edit', expectedRevision: 1 }, authentication);
            const mutation = { ...address, writerContext: ref, expectedRevision: 1,
                content: { t: 'plain' as const, v: {} }, projection: { title: 'Edited', parent: 'private' } };
            expect((await putSharedCollectionResource(peer.id, mutation, authentication)).row.revision).toBe(2);
            for (const parent of ['missing', null]) {
                await expect(putSharedCollectionResource(peer.id, { ...mutation, expectedRevision: 2,
                    projection: { ...mutation.projection, parent } }, authentication))
                    .rejects.toMatchObject({ code: 'collection_relation_unavailable' });
            }
            const source = await db.pluginCollectionRow.findFirstOrThrow({ where: { accountId: owner.id, rowId: 'shared' } });
            expect(await db.pluginCollectionRelation.findMany({ where: { sourceRowDbId: source.id, deletedAt: null },
                select: { targetRowId: true, sourceRevision: true } })).toEqual([{ targetRowId: 'private', sourceRevision: 2 }]);
        } finally {
            await db.account.deleteMany({ where: { id: { in: [owner.id, peer.id] } } });
            await db.pluginCollectionContract.deleteMany({ where: { pluginId } });
        }
    });

    it.each(['plain', 'e2ee'] as const)('creates, changes and revokes explicit guest grants through stored-content owners (%s)', async mode => {
        const pluginId = `example.sharing.guests.${randomUUID()}`;
        const account = async () => mode === 'e2ee' ? createEnrolledE2eeFixtureAccount()
            : { ...await db.account.create({ data: { encryptionMode: mode } }), cliEncryption: null };
        const [owner, teamGuest, groupGuest, directGuest] = await Promise.all(Array.from({ length: 4 }, account));
        const artifactId = randomUUID();
        const keyless = await db.account.create({ data: { encryptionMode: 'e2ee' } });
        const team = await db.team.create({ data: { name: 'Collection guest lifecycle' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            ...[teamGuest, groupGuest, directGuest, keyless].map(actor => ({ teamId: team.id, accountId: actor.id, role: 'guest' as const })),
        ] });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: 'Explicit collection guests' } });
        const membership = await db.teamMembership.findUniqueOrThrow({ where: { teamId_accountId: { teamId: team.id, accountId: groupGuest.id } } });
        await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id, nativeContribution: true } });
        const authentication = createPresentUserSessionAccessAuthentication();
        const manifest = { schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Guest lifecycle contract',
            engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: { accountCollections: [{
                id: 'documents', schemaVersion: 1, rowIdField: 'id', schema: { type: 'object', properties: {
                    id: { type: 'string', maxLength: 256 }, title: { type: 'string' },
                }, required: ['id', 'title'], additionalProperties: false }, serverReadable: ['title'], indexes: [],
            }] } };
        const dataKey = randomBytes(32);
        const recipients = await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx,
            [owner, teamGuest, groupGuest, directGuest].map(actor => actor.id)));
        const kem = await loadXWingDraft11();
        const wrap = (actor: typeof owner) => {
            const current = recipients.get(actor.id);
            if (!current) throw new Error('Encrypted fixture needs a verified recipient key');
            return prepareVerifiedOtherResourceRecipientEnvelopeV1({ purpose: 'collection', recipient: current.recipient, dataKey, kem, randomBytes });
        };
        try {
            const [ref] = await inTx(tx => materializePluginCollectionContractsFromManifestTx({ tx, manifest }));
            if (!ref) throw new Error('Expected materialized collection');
            const contractContext = { schemaVersion: ref.schemaVersion, contractDigest: ref.contractDigest };
            await db.accountPluginIntent.create({ data: { accountId: owner.id, pluginId, enabled: true,
                desiredVersion: null, offlineUiHosting: 'disabled', writableCollections: json([ref]) } });
            const address = { ownerAccountId: owner.id, pluginId, collectionId: ref.collectionId, rowId: 'guest-document' };
            const content = mode === 'plain' ? { t: 'plain' as const, v: {} } : { t: 'encrypted' as const,
                c: sealPluginCollectionPrivatePayloadV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
                    material: { type: 'contentRoot', contentRoot: randomBytes(32) }, payload: {}, randomBytes }) };
            const created = await mutatePluginCollection({ accountId: owner.id, authentication, request: {
                pluginId, collectionId: ref.collectionId, writerContext: contractContext, operations: [{ kind: 'put', rowId: address.rowId,
                    expectedRevision: 'absent', expectedAbsenceEpoch: 0, content, projection: { title: 'Guest document' } }],
            } });
            expect(created.status).toBe('updated');
            if (created.status !== 'updated') throw new Error('Expected stored-content create');
            let revision = created.results[0]!.revision;
            const resourceContent = mode === 'plain' ? content : { t: 'encrypted' as const, k: 'collection' as const,
                c: sealPluginCollectionPrivatePayloadV1({ resourceDataKey: dataKey, sealedFor: address, payload: {}, randomBytes }) };
            const sealOwn = (contentRoot: Uint8Array) => ({
                recipientAccountId: owner.id,
                recipientContentPublicKeyFingerprint: recipients.get(owner.id)!.recipient.bindingFingerprint,
                encryptedDataKey: encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'collection', dataKey, contentRoot, randomBytes })),
            });
            const ownerWrap = owner.cliEncryption ? sealOwn(owner.cliEncryption.contentRoot) : null;
            let ownCopy = ownerWrap?.encryptedDataKey ?? null;
            await setCollectionGrant(owner.id, { ...address, principal: { kind: 'team', teamId: team.id }, accessLevel: 'edit', expectedRevision: revision,
                ...(ownerWrap ? { promotion: { expectedRevision: revision, content: resourceContent, ownerKeyEnvelope: ownerWrap, recipientKeyEnvelopes: [] } } : {}) }, authentication);
            if (ownerWrap) revision++;
            const read = (actor: { id: string }) => readSharedCollectionResource(actor.id, { ...address, readerContext: ref });
            await expect(read(owner)).resolves.toMatchObject({ encryptedDataKey: ownCopy });
            await expect(read(teamGuest)).rejects.toMatchObject({ code: 'collection_unavailable' });
            const explicit: readonly { principal: PrincipalRefV1; actor: typeof owner }[] = [
                { principal: { kind: 'group', teamId: team.id, groupId: group.id }, actor: groupGuest },
                { principal: { kind: 'account', accountId: directGuest.id }, actor: directGuest },
            ];
            for (const { principal, actor } of explicit) await setCollectionGrant(owner.id, { ...address, principal,
                accessLevel: 'view', expectedRevision: revision, ...(ownerWrap ? { recipientKeyEnvelopes: [wrap(actor)] } : {}) }, authentication);
            await setCollectionGrant(owner.id, { ...address, principal: { kind: 'account', accountId: keyless.id },
                accessLevel: 'view', expectedRevision: revision }, authentication);
            const listed = await listCollectionGrants(owner.id, address);
            expect(listed.grants.map(grant => grant.principal)).toEqual(expect.arrayContaining([
                { kind: 'team', teamId: team.id },
                ...explicit.map(grant => grant.principal),
                { kind: 'account', accountId: keyless.id },
            ]));
            expect(listed.grants).toHaveLength(4);
            // A scoped Team page includes an independently admitted owner;
            // the ordinary shared-with-me projection continues to omit it.
            const scoped = { pluginId, collectionId: ref.collectionId, readerContext: ref, sharedWithTeamId: team.id };
            expect(await listSharedCollectionResources(owner.id, scoped)).toMatchObject({ resources: [{ rowId: address.rowId, sharedWithTeamScope: 'team_and_group' }] });
            expect(await listSharedCollectionResources(groupGuest.id, scoped)).toMatchObject({ resources: [{ rowId: address.rowId, sharedWithTeamScope: 'group' }] });
            const identities = { ...scoped, projection: 'identity' as const };
            expect(await listSharedCollectionResources(groupGuest.id, identities)).toEqual({
                resources: [], identities: [{ ownerAccountId: owner.id, rowId: address.rowId, sharedWithTeamScope: 'group' }], nextCursor: null,
            });
            expect(await listSharedCollectionResources(directGuest.id, identities)).toEqual({
                resources: [], identities: [{ ownerAccountId: owner.id, rowId: address.rowId }], nextCursor: null,
            });
            expect(await listSharedCollectionResources(teamGuest.id, identities)).toEqual({ resources: [], identities: [], nextCursor: null });
            expect(await listSharedCollectionResources(owner.id, { ...scoped, sharedWithTeamId: undefined }))
                .toMatchObject({ resources: [] });
            const { countTeamSharedCollectionsInTx } = await import('./sharingResourceService');
            for (const actor of [owner, groupGuest, directGuest]) {
                expect(await inTx(tx => countTeamSharedCollectionsInTx(tx, { actorAccountId: actor.id, sharedWithTeamId: team.id })))
                    .toEqual({ ok: true, collections: [{ collection: { pluginId, collectionId: ref.collectionId }, count: 1 }] });
            }
            expect(await inTx(tx => countTeamSharedCollectionsInTx(tx, { actorAccountId: teamGuest.id, sharedWithTeamId: team.id })))
                .toEqual({ ok: true, collections: [] });
            const mutation = () => ({ ...address, writerContext: ref, expectedRevision: revision,
                content: resourceContent, projection: { title: 'Guest edit' } });
            for (const { actor } of explicit) {
                expect(await read(actor)).toMatchObject({ access: 'view', encryptionMode: mode,
                    encryptedDataKey: ownerWrap ? expect.any(String) : null });
                await expect(putSharedCollectionResource(actor.id, mutation(), authentication)).rejects.toMatchObject({ code: 'collection_unavailable' });
            }
            const census = await readCollectionRecipientCensus(owner.id, address);
            expect(census.recipients.map(row => row.recipientAccountId).sort()).toEqual([owner.id, groupGuest.id, directGuest.id, keyless.id].sort());
            expect(census.recipients.find(row => row.recipientAccountId === keyless.id))
                .toMatchObject({ contentPublicKeyFingerprint: null, encryptedDataKey: null });
            if (ownerWrap && owner.cliEncryption) {
                await expect(read(keyless)).rejects.toMatchObject({ code: 'collection_content_unavailable' });
                const keys = await commitCollectionRecipientKeys(owner.id, { ...address, expectedDataEncryptionKey: ownerWrap.encryptedDataKey,
                    recipientKeyEnvelopes: [wrap(teamGuest), { ...wrap(directGuest), recipientAccountId: keyless.id }] });
                expect(keys).toEqual({ appliedRecipientAccountIds: [], skippedRecipientAccountIds: [teamGuest.id, keyless.id] });
                const refreshed = sealOwn(owner.cliEncryption.contentRoot);
                await expect(commitCollectionRecipientKeys(owner.id, { ...address, expectedDataEncryptionKey: ownerWrap.encryptedDataKey,
                    recipientKeyEnvelopes: [refreshed] })).resolves.toEqual({ appliedRecipientAccountIds: [owner.id], skippedRecipientAccountIds: [] });
                ownCopy = refreshed.encryptedDataKey;
                await expect(read(owner)).resolves.toMatchObject({ encryptedDataKey: ownCopy });
            } else {
                expect(await read(keyless)).toMatchObject({ access: 'view', encryptedDataKey: null });
                expect(census).toMatchObject({ dataEncryptionKey: null, callerDataEncryptionKey: null });
            }
            const row = await db.pluginCollectionRow.findFirstOrThrow({ where: { accountId: owner.id, pluginId, rowId: address.rowId } });
            const envelopes = () => db.pluginCollectionKeyEnvelope.findMany({ where: { rowDbId: row.id }, orderBy: { recipientAccountId: 'asc' } });
            const before = await envelopes();
            expect(before.map(row => row.recipientAccountId).sort()).toEqual(ownerWrap ? [owner.id, groupGuest.id, directGuest.id].sort() : []);
            await revokeCollectionGrant(owner.id, { ...address, principal: { kind: 'team', teamId: team.id } });
            await expect(read(directGuest)).resolves.toMatchObject({ access: 'view' });
            if (mode === 'plain') {
                vi.stubEnv('HAPPIER_FEATURE_SESSIONS__ENABLED', '1');
                vi.stubEnv('HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED', '1');
                onTestFinished(() => { vi.unstubAllEnvs(); });
                await db.artifact.create({ data: {
                    id: artifactId, accountId: owner.id, kind: 'v1:other:contributed.v1',
                    header: decodeBase64(encodePlainArtifactStoredContent({ title: 'Group Artifact' })),
                    body: decodeBase64(encodePlainArtifactStoredContent('Private body')),
                    dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                } });
                const created = await createDiscussion({ actorAccountId: owner.id, authentication, request: {
                    creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Group Discussion' } },
                    firstMessage: { localId: randomUUID(), content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Start' }] } },
                        mentionedAccountIds: [] },
                } });
                if (!created.ok) throw new Error(created.error);
                const discussion = created.value.discussion;
                const grants = [
                    { principalKind: 'group', teamGroupId: group.id, createdByAccountId: owner.id, accessLevel: 'view' as const },
                    { principalKind: 'account', accountId: directGuest.id, createdByAccountId: owner.id, accessLevel: 'view' as const },
                ];
                await db.artifactGrant.createMany({ data: grants.map(grant => ({ ...grant, artifactId })) });
                await db.discussionGrant.createMany({ data: grants.map(grant => ({ ...grant, discussionId: discussion.id })) });
                const readTeamResources = async (actorAccountId: string) => {
                    const selection = { actorAccountId, sharedWithTeamId: team.id };
                    const [summary, artifacts, discussions, collections] = await Promise.all([
                        inTx(tx => readTeamSharedResourcesSummaryInTx(tx, {
                            actorAccountId, teamId: team.id,
                            authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
                            sessionAuthentication: authentication,
                        })),
                        listArtifactHeaderPageForCaller({ ...selection, teamResourceKind: 'otherArtifacts', limit: 10, cursor: null }),
                        listDiscussions({ ...selection, authentication }),
                        listSharedCollectionResources(actorAccountId, scoped),
                    ]);
                    return { summary, artifacts: artifacts.items, discussions, collections: collections.resources };
                };
                await expect(readTeamResources(directGuest.id)).resolves.toMatchObject({
                    summary: { ok: true, summary: { kinds: expect.arrayContaining([
                        { kind: 'otherArtifacts', status: 'available', count: 1 },
                        { kind: 'discussions', status: 'available', count: 1 },
                        { kind: TEAM_SHAREABLE_COLLECTION_RESOURCE_KIND_V1, collection: { pluginId, collectionId: ref.collectionId }, status: 'available', count: 1 },
                    ]) } },
                    artifacts: [{ id: artifactId }],
                    discussions: { ok: true, value: { discussions: [{ id: discussion.id }] } },
                    collections: [{ rowId: address.rowId }],
                });
                await expect(readTeamResources(teamGuest.id)).resolves.toMatchObject({
                    summary: { ok: true, summary: { kinds: expect.arrayContaining([
                        { kind: 'otherArtifacts', status: 'available', count: 0 },
                        { kind: 'discussions', status: 'available', count: 0 },
                    ]) } },
                    artifacts: [], discussions: { ok: true, value: { discussions: [] } }, collections: [],
                });
            }
            await expect(Promise.all([
                listSharedCollectionResources(directGuest.id, scoped),
                inTx(tx => countTeamSharedCollectionsInTx(tx, { actorAccountId: directGuest.id, sharedWithTeamId: team.id })),
            ])).resolves.toMatchObject([
                { resources: [{ rowId: address.rowId }], nextCursor: null },
                { ok: true, collections: [{ collection: { pluginId, collectionId: ref.collectionId }, count: 1 }] },
            ]);
            await expect(listSharedCollectionResources(groupGuest.id, scoped)).resolves.toMatchObject({ resources: [{ rowId: address.rowId, sharedWithTeamScope: 'group' }] });
            await expect(listSharedCollectionResources(owner.id, scoped)).resolves.toMatchObject({ resources: [{ rowId: address.rowId, sharedWithTeamScope: 'group' }] });
            for (const { principal } of explicit) await setCollectionGrant(owner.id, { ...address, principal,
                accessLevel: 'edit', expectedRevision: revision }, authentication);
            for (const { actor } of explicit) {
                const edited = await putSharedCollectionResource(actor.id, mutation(), authentication);
                expect(edited).toMatchObject({ access: 'edit', row: { revision: revision + 1 } });
                revision++;
            }
            for (const { principal } of explicit) await revokeCollectionGrant(owner.id, { ...address, principal });
            await expect(read(owner)).resolves.toMatchObject({ encryptedDataKey: ownCopy, row: { revision } });
            for (const actor of [teamGuest, groupGuest, directGuest]) await expect(read(actor)).rejects.toMatchObject({ code: 'collection_unavailable' });
            expect((await listSharedCollectionResources(groupGuest.id, { pluginId, collectionId: ref.collectionId, readerContext: ref })).resources).toEqual([]);
            expect(await envelopes()).toEqual(before);
        } finally {
            await db.artifact.deleteMany({ where: { id: artifactId } });
            await db.account.deleteMany({ where: { id: { in: [owner.id, teamGuest.id, groupGuest.id, directGuest.id, keyless.id] } } });
            await db.team.delete({ where: { id: team.id } });
            await db.pluginCollectionContract.deleteMany({ where: { pluginId } });
        }
    });

    it('preserves the one writer CAS, live grants, recipient invalidations and keyless Plain storage', async () => {
        const pluginId = `example.sharing.${randomUUID()}`;
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const peer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const authentication = createPresentUserSessionAccessAuthentication();
        const manifest = { schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Sharing contract',
            engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: { accountCollections: [{
                id: 'documents', schemaVersion: 1, rowIdField: 'id', schema: { type: 'object', properties: {
                    id: { type: 'string', maxLength: 256 }, title: { type: 'string' }, note: { type: 'string' },
                }, required: ['id', 'title', 'note'], additionalProperties: false }, serverReadable: ['title'], indexes: [],
            }] } };
        try {
            const [ref] = await inTx(tx => materializePluginCollectionContractsFromManifestTx({ tx, manifest }));
            if (!ref) throw new Error('Expected materialized collection');
            await db.accountPluginIntent.create({ data: { accountId: owner.id, pluginId, enabled: true,
                desiredVersion: null, offlineUiHosting: 'disabled', writableCollections: json([ref]) } });
            await db.userRelationship.create({ data: { fromUserId: peer.id, toUserId: owner.id, status: 'friend' } });
            const address = { ownerAccountId: owner.id, pluginId, collectionId: ref.collectionId, rowId: 'document' };
            const created = await mutatePluginCollection({ accountId: owner.id, authentication, request: {
                pluginId, collectionId: ref.collectionId, writerContext: { schemaVersion: ref.schemaVersion, contractDigest: ref.contractDigest }, operations: [{ kind: 'put', rowId: address.rowId,
                    expectedRevision: 'absent', expectedAbsenceEpoch: 0, content: { t: 'plain', v: { note: 'Private original' } }, projection: { title: 'Original' } }],
            } });
            expect(created.status).toBe('updated');
            if (created.status !== 'updated') throw new Error('Expected first write');
            const revision = created.results[0]!.revision;
            const principal = { kind: 'account' as const, accountId: peer.id };
            await expect(readSharedCollectionResource(peer.id, { ...address, readerContext: ref })).rejects.toMatchObject({ code: 'collection_unavailable' });
            await setCollectionGrant(owner.id, { ...address, principal, accessLevel: 'view', expectedRevision: revision }, authentication);
            const read = await readSharedCollectionResource(peer.id, { ...address, readerContext: ref });
            expect(read).toMatchObject({ access: 'view', encryptedDataKey: null, row: { revision } });
            const mutation = { ...address, writerContext: ref, expectedRevision: revision,
                content: { t: 'plain' as const, v: { note: 'Private peer edit' } }, projection: { title: 'Edited' } };
            await expect(putSharedCollectionResource(peer.id, { ...mutation, expectedRevision: 999 }, authentication)).rejects.toMatchObject({ code: 'collection_unavailable' });
            await setCollectionGrant(owner.id, { ...address, principal, accessLevel: 'edit', expectedRevision: revision }, authentication);
            const updated = await putSharedCollectionResource(peer.id, mutation, authentication);
            expect(updated.row).toMatchObject({ revision: revision + 1, content: mutation.content });
            await expect(putSharedCollectionResource(peer.id, mutation, authentication)).rejects.toMatchObject({ code: 'collection_revision_conflict' });
            expect((await listSharedCollectionResources(peer.id, { pluginId, collectionId: ref.collectionId, readerContext: ref })).resources).toEqual([updated]);
            expect(await readCollectionRecipientCensus(owner.id, address)).toMatchObject({ encryptionMode: 'plain', dataEncryptionKey: null });
            expect(await db.pluginCollectionKeyEnvelope.count({ where: { row: { accountId: owner.id } } })).toBe(0);
            const beforeRevoke = await db.account.findUniqueOrThrow({ where: { id: peer.id }, select: { seq: true } });
            await revokeCollectionGrant(owner.id, { ...address, principal });
            expect((await db.account.findUniqueOrThrow({ where: { id: peer.id }, select: { seq: true } })).seq).toBeGreaterThan(beforeRevoke.seq);
            await expect(readSharedCollectionResource(peer.id, { ...address, readerContext: ref })).rejects.toMatchObject({ code: 'collection_unavailable' });
            await setCollectionGrant(owner.id, { ...address, principal, accessLevel: 'edit', expectedRevision: revision + 1 }, authentication);
            const deleted = await mutatePluginCollection({ accountId: owner.id, authentication, request: {
                pluginId, collectionId: ref.collectionId, writerContext: { schemaVersion: ref.schemaVersion, contractDigest: ref.contractDigest },
                operations: [{ kind: 'delete', rowId: address.rowId, expectedRevision: revision + 1 }],
            } });
            expect(deleted.status).toBe('updated');
            expect(await db.pluginCollectionGrant.count({ where: { row: { accountId: owner.id } } })).toBe(0);
            const recreated = await mutatePluginCollection({ accountId: owner.id, authentication, request: {
                pluginId, collectionId: ref.collectionId, writerContext: { schemaVersion: ref.schemaVersion, contractDigest: ref.contractDigest },
                operations: [{ kind: 'put', rowId: address.rowId, expectedRevision: revision + 2,
                    content: mutation.content, projection: mutation.projection }],
            } });
            expect(recreated.status).toBe('updated');
            await expect(readSharedCollectionResource(peer.id, { ...address, readerContext: ref })).rejects.toMatchObject({ code: 'collection_unavailable' });
            expect((await listSharedCollectionResources(peer.id, { pluginId, collectionId: ref.collectionId, readerContext: ref })).resources).toEqual([]);
            const changes = await db.accountChange.findMany({ where: { accountId: peer.id } });
            expect(JSON.stringify(changes)).not.toContain('Private peer edit');
            expect(JSON.stringify(changes)).not.toContain('Edited');
        } finally {
            await db.account.deleteMany({ where: { id: { in: [owner.id, peer.id] } } });
            await db.pluginCollectionContract.deleteMany({ where: { pluginId } });
        }
    });
});
