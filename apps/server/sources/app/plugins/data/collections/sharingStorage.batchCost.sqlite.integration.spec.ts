import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1 as sharingPaths } from '@happier-dev/protocol/plugins/data/collectionSharingV1';
import { buildPluginDomainAccountChangeEntityId } from '@happier-dev/protocol/changes/pluginDomain';
import { markAccountChanged } from '@/app/changes/markAccountChanged';
import { collectionSharingRoutes } from '@/app/api/routes/plugins/data/collectionSharingRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import {
    endCollectionSharingInTx,
    publishCollectionSharingRowsChangedInTx,
} from './sharingStorage';

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('Plugin collection sharing batch SQL cost contracts (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-plugin-sharing-batch-cost-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    afterEach(async () => {
        await db.pluginCollectionKeyEnvelope.deleteMany();
        await db.pluginCollectionGrant.deleteMany();
        await db.pluginCollectionRow.deleteMany();
        await db.pluginCollectionContract.deleteMany();
        await db.accountChange.deleteMany();
        await db.teamGroup.deleteMany();
        await db.teamMembership.deleteMany();
        await db.team.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    async function seedSharedCollectionRows(rowCount: number) {
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const recipient = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const pluginId = `example.sharing.cost.${randomUUID()}`;
        const collectionId = 'items';
        const contractDigest = `digest-${randomUUID()}`;
        const contract = await db.pluginCollectionContract.create({
            data: {
                pluginId,
                collectionId,
                schemaVersion: 1,
                contractDigest,
                normalizedSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
                indexes: [],
                relations: [],
                privacyProjection: {},
            },
            select: { id: true },
        });

        const rowIds = Array.from({ length: rowCount }, (_, index) => `row-${String(index).padStart(3, '0')}`);
        const rowDbIds: string[] = [];
        for (const chunk of portableQueryChunks({ values: rowIds, bindingsPerValue: 9 })) {
            const created = await db.pluginCollectionRow.createManyAndReturn({
                data: chunk.map(rowId => ({
                    accountId: owner.id,
                    pluginId,
                    collectionId,
                    rowId,
                    schemaVersion: 1,
                    revision: 1,
                    contractId: contract.id,
                    contractDigest,
                    contentEnvelope: { t: 'plain' as const, v: { id: rowId } },
                })),
                select: { id: true },
            });
            rowDbIds.push(...created.map(row => row.id));
        }

        for (const chunk of portableQueryChunks({ values: rowDbIds, bindingsPerValue: 5 })) {
            await db.pluginCollectionGrant.createMany({
                data: chunk.map(rowDbId => ({
                    rowDbId,
                    principalKind: 'account',
                    accountId: recipient.id,
                    accessLevel: 'view',
                    createdByAccountId: owner.id,
                })),
            });
        }

        return { owner, recipient, pluginId, collectionId, rowDbIds, rowIds, contractDigest, contractId: contract.id };
    }

    it('publishes 16 shared rows changed with O(1) PluginCollectionRow reads instead of N per-row findUnique reloads', async () => {
        const { owner, recipient, pluginId, collectionId, rowIds } = await seedSharedCollectionRows(16);

        const { summary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                publishCollectionSharingRowsChangedInTx(tx, {
                    accountId: owner.id,
                    pluginId,
                    collectionId,
                    rowIds,
                }),
            ),
        );

        const rowSelects = countTableVerb(summary!, 'SELECT', 'PluginCollectionRow');
        const grantSelects = countTableVerb(summary!, 'SELECT', 'PluginCollectionGrant');
        const diag = `publish rows=16 rowSel=${rowSelects} grantSel=${grantSelects} sql=${summary!.sqlCount}`;
        expect(rowSelects, diag).toBeLessThanOrEqual(2);
        expect(grantSelects, diag).toBeLessThanOrEqual(2);

        const recipientChanges = await db.accountChange.findMany({
            where: { accountId: recipient.id, kind: 'pluginDomain' },
            select: { entityId: true },
        });
        expect(recipientChanges.length).toBeGreaterThanOrEqual(1);
    });

    it('ends sharing for 16 shared rows with O(1) PluginCollectionRow reads and deletes all grants', async () => {
        const { recipient, rowDbIds } = await seedSharedCollectionRows(16);

        const { summary } = await captureSqlTelemetry(() =>
            inTx((tx) => endCollectionSharingInTx(tx, rowDbIds)),
        );

        const rowSelects = countTableVerb(summary!, 'SELECT', 'PluginCollectionRow');
        const grantSelects = countTableVerb(summary!, 'SELECT', 'PluginCollectionGrant');
        const diag = `end rows=16 rowSel=${rowSelects} grantSel=${grantSelects} sql=${summary!.sqlCount}`;
        expect(rowSelects, diag).toBeLessThanOrEqual(2);
        expect(grantSelects, diag).toBeLessThanOrEqual(2);

        const remainingGrants = await db.pluginCollectionGrant.count({
            where: { rowDbId: { in: rowDbIds } },
        });
        expect(remainingGrants).toBe(0);

        const recipientChanges = await db.accountChange.findMany({
            where: { accountId: recipient.id, kind: 'pluginDomain' },
            select: { entityId: true },
        });
        expect(recipientChanges.length).toBeGreaterThanOrEqual(1);
    });
    it('withdraws a page in one request with the same SQL count for 2 and 20 rows', async () => {
        await withAuthenticatedTestApp(collectionSharingRoutes, async app => {
            const counts = [];
            for (const size of [2, 20]) {
                const { owner, recipient, pluginId, collectionId, rowDbIds, rowIds, contractDigest, contractId } = await seedSharedCollectionRows(size);
                const team = await db.team.create({ data: { name: 'Analytics' } });
                const teammate = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
                await db.teamMembership.create({ data: { teamId: team.id, accountId: teammate.id, role: 'member' } });
                const groupTeam = await db.team.create({ data: { name: 'Group team' } });
                const otherGroup = await db.teamGroup.create({ data: { teamId: groupTeam.id, name: 'Reviewers' } });
                const groupMember = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
                const membership = await db.teamMembership.create({ data: { teamId: groupTeam.id, accountId: groupMember.id, role: 'member' } });
                await db.teamGroupMembership.create({ data: { teamId: groupTeam.id, teamGroupId: otherGroup.id,
                    teamMembershipId: membership.id, nativeContribution: true } });
                await db.pluginCollectionGrant.createMany({ data: rowDbIds.flatMap(rowDbId => [
                    { rowDbId, principalKind: 'team', teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id },
                    { rowDbId, principalKind: 'group', teamGroupId: otherGroup.id, accessLevel: 'view', createdByAccountId: owner.id },
                ]) });
                await db.pluginCollectionKeyEnvelope.create({ data: {
                    rowDbId: rowDbIds[0]!, recipientAccountId: teammate.id,
                    encryptedDataKey: Uint8Array.of(1), recipientContentPublicKeyFingerprint: 'retained',
                } });
                const payload = { ownerAccountId: owner.id, pluginId, collectionId, rowIds };
                const withdraw = (actor = owner.id, rows = rowIds) => app.inject({ method: 'POST',
                    url: sharingPaths.revokeTeamGrants,
                    headers: { 'x-test-user-id': actor }, payload: { ...payload, rowIds: rows } });

                const denied = await withdraw(recipient.id);
                expect([denied.statusCode, denied.json()]).toEqual([403, { error: 'collection_access_forbidden' }]);
                await db.pluginCollectionRow.create({ data: { accountId: recipient.id, pluginId, collectionId,
                    rowId: 'foreign-row', schemaVersion: 1, revision: 1, contractId, contractDigest,
                    contentEnvelope: { t: 'plain', v: { id: 'foreign-row' } } } });
                const missing = await withdraw(owner.id, [...rowIds, 'foreign-row']);
                expect([missing.statusCode, missing.json()]).toEqual([404, { error: 'collection_unavailable' }]);
                expect(await db.pluginCollectionGrant.count({ where: { rowDbId: { in: rowDbIds } } })).toBe(3 * size);

                const earlierHint = { pluginDomain: 'dataCollection', pluginId, collectionId, contractDigest,
                    revision: 1, full: true } as const;
                const entityId = buildPluginDomainAccountChangeEntityId(earlierHint);
                await inTx(async tx => {
                    await markAccountChanged(tx, { accountId: owner.id, kind: 'pluginDomain', entityId, hint: earlierHint });
                });
                const earlier = await db.accountChange.findUniqueOrThrow({ where: {
                    accountId_kind_entityId: { accountId: owner.id, kind: 'pluginDomain', entityId },
                } });
                const { result, summary } = await captureSqlTelemetry(() => withdraw());
                expect([result.statusCode, result.json()]).toEqual([200, { changed: true }]);
                counts.push(summary!.sqlCount);
                const grants = await db.pluginCollectionGrant.findMany({ where: { rowDbId: { in: rowDbIds } } });
                expect(grants).toHaveLength(size);
                expect(grants.every(grant => grant.accountId === recipient.id)).toBe(true);
                expect(await db.pluginCollectionKeyEnvelope.count({ where: { rowDbId: { in: rowDbIds } } })).toBe(1);
                const changes = () => db.accountChange.findMany({
                    where: { accountId: { in: [owner.id, recipient.id, teammate.id, groupMember.id] }, kind: 'pluginDomain' },
                    orderBy: { accountId: 'asc' },
                });
                const published = await changes();
                expect(published.map(change => change.accountId).sort()).toEqual([owner.id, recipient.id, teammate.id, groupMember.id].sort());
                expect(published.find(change => change.accountId === owner.id)?.hint).toMatchObject({
                    rowIds, previousCollectionCursor: earlier.cursor,
                });

                const noOp = await captureSqlTelemetry(() => withdraw());
                expect([noOp.result.statusCode, noOp.result.json()]).toEqual([200, { changed: false }]);
                expect(noOp.summary!.sqlFingerprints?.filter(fp => ['INSERT', 'UPDATE', 'DELETE'].includes(fp.verb))).toEqual([]);
                expect(await changes()).toEqual(published);
            }
            console.info('Collection Team withdrawal SQL counts for 2 and 20 rows', counts);
            expect(counts[1]).toBe(counts[0]);
        });
    });

    it('withdraws rows across the portable SQLite binding boundary', async () => {
        const size = 1_001;
        const { owner, pluginId, collectionId, rowDbIds, rowIds } = await seedSharedCollectionRows(size);
        const team = await db.team.create({ data: { name: 'Analytics' } });
        for (const chunk of portableQueryChunks({ values: rowDbIds, bindingsPerValue: 5 })) {
            await db.pluginCollectionGrant.createMany({ data: chunk.map(rowDbId => ({
                rowDbId, principalKind: 'team', teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id,
            })) });
        }
        await withAuthenticatedTestApp(collectionSharingRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: sharingPaths.revokeTeamGrants,
                headers: { 'x-test-user-id': owner.id }, payload: { ownerAccountId: owner.id, pluginId, collectionId, rowIds } });
            expect([response.statusCode, response.json()]).toEqual([200, { changed: true }]);
        });
        expect(await db.pluginCollectionGrant.count({ where: { teamId: team.id } })).toBe(0);
        expect(await db.pluginCollectionGrant.count({ where: { principalKind: 'account' } })).toBe(size);
        const publication = await db.accountChange.findFirstOrThrow({ where: { accountId: owner.id, kind: 'pluginDomain' } });
        expect(publication.hint).toMatchObject({ full: true });
    });
});
