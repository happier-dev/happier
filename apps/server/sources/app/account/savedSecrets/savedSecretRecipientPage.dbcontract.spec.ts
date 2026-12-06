import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, initDbPostgres, initDbMysql } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { createDbMaintenanceClient, getDbProviderFromEnv, onDbClientQuery } from '@/storage/prisma';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerSavedSecretResourceRoutes } from '@/app/api/routes/account/registerSavedSecretResourceRoutes';
import { SavedSecretResourceEnvelopeCensusResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { listOwedSavedSecretResourceEnvelopesInTx, listSavedSecretResourceEnvelopeCensusInTx } from './savedSecretResourceService';
import { readSavedSecretAuthorizedAccountIdsInTx } from './savedSecretRecipientAudience';

describe('Saved Secret recipient SQL page contract', () => {
    let sqlite: LightSqliteHarness | undefined;
    beforeAll(async () => {
        const provider = process.env.HAPPIER_DB_PROVIDER;
        if (provider === 'postgres' || provider === 'mysql') {
            const testUrl = process.env[provider === 'postgres' ? 'HAPPIER_TEST_POSTGRES_DATABASE_URL' : 'HAPPIER_TEST_MYSQL_DATABASE_URL'];
            if (!testUrl || testUrl !== process.env.DATABASE_URL) throw new Error('Disposable database required');
            if (provider === 'postgres') initDbPostgres();
            else await initDbMysql();
            await db.$connect();
        } else sqlite = await createLightSqliteHarness({ tempDirPrefix: 'happier-recipient-page-' });
    }, 120_000);
    afterAll(async () => { if (sqlite) await sqlite.close(); else await db.$disconnect(); });

    it('captures owed recipient metadata and matches fingerprints in two data statements', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        const recipient = await db.account.create({ data: { name: 'Recipient', encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        const resource = await db.savedSecretResource.create({ data: { ownerAccountId: owner.id, displayName: 'Synthetic',
            kind: 'token', encryptionMode: 'e2ee', storedContent: '{}',
            accountGrants: { create: { accountId: recipient.id, createdByAccountId: owner.id } } } });
        const statements: string[] = [];
        const client = await createDbMaintenanceClient(getDbProviderFromEnv(process.env, 'sqlite'), undefined, {
            log: [{ emit: 'event', level: 'query' }],
        });
        onDbClientQuery(client, event => statements.push(event.query));
        try {
            const read = () => client.$transaction(tx => listOwedSavedSecretResourceEnvelopesInTx(tx, { accountId: owner.id }));
            const owed = await read();
            expect(owed).toHaveLength(1);
            expect(owed[0]).toMatchObject({ resourceId: resource.id, recipients: expect.arrayContaining([
                expect.objectContaining({ account: expect.objectContaining({ accountId: recipient.id, name: 'Recipient' }),
                    readiness: expect.objectContaining({ status: 'available' }), envelopeStatus: 'missing' }),
            ]) });
            expect(statements.filter(query => /^\s*(SELECT|WITH)\b/i.test(query))).toHaveLength(2);
            await db.account.update({ where: { id: recipient.id }, data: { status: 'suspended' } });
            expect((await read())[0]?.recipients.map(row => row.account.accountId)).toEqual([owner.id]);
        } finally { await client.$disconnect(); }
    });

    it('returns only page plus lookahead IDs, deduplicates grant arms and uses the same cursor order on every engine', async () => {
        const prefix = randomUUID();
        // ASCII IDs deliberately distinguish binary cursor order from localeCompare.
        const ids = ['Z-owner', 'a-direct', 'B-member', '_groupGuest', 'y-inactive', 'x-teamGuest',
            ...Array.from({ length: 23 }, (_, i) => `m${String(i).padStart(2, '0')}`)].map(id => `${prefix}-${id}`);
        const [owner, direct, member, groupGuest, inactive, teamGuest] = ids;
        await db.account.createMany({ data: ids.map(id => ({ id, encryptionMode: 'plain', status: id === inactive ? 'suspended' : 'active' })) });
        const resource = await db.savedSecretResource.create({ data: { ownerAccountId: owner, displayName: 'Page', kind: 'token',
            encryptionMode: 'e2ee', storedContent: '{}', revision: 7 } });
        const team = await db.team.create({ data: { name: 'Page' } });
        await db.teamMembership.createMany({ data: ids.map(accountId => ({ accountId, teamId: team.id,
            role: accountId === groupGuest || accountId === teamGuest ? 'guest' : 'member' })) });
        const guestMembership = await db.teamMembership.findFirstOrThrow({ where: { teamId: team.id, accountId: groupGuest } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Page') } });
        await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: guestMembership.id } });
        await db.savedSecretTeamGrant.create({ data: { resourceId: resource.id, teamId: team.id, createdByAccountId: owner } });
        await db.savedSecretGroupGrant.create({ data: { resourceId: resource.id, teamGroupId: group.id, createdByAccountId: owner } });
        await db.savedSecretAccountGrant.createMany({ data: [owner, direct, member, inactive].map(accountId => ({
            resourceId: resource.id, accountId, createdByAccountId: owner })) });
        const fullAudience = ids.filter(id => id !== teamGuest).sort();
        expect([...(await inTx(tx => readSavedSecretAuthorizedAccountIdsInTx(tx, [resource.id])))].sort()).toEqual(fullAudience);
        const app = createAuthenticatedTestApp();
        registerSavedSecretResourceRoutes(app);
        try {
            const response = await app.inject({ method: 'GET',
                url: `/v1/account/saved-secrets/resources/envelope-census?resourceId=${resource.id}&limit=4`,
                headers: { 'x-test-user-id': owner } });
            expect(response.statusCode, response.body).toBe(200);
            expect(SavedSecretResourceEnvelopeCensusResponseV1Schema.safeParse(response.json()).success).toBe(true);
        } finally { await app.close(); }
        let rowsReturned = 0;
        let cursor: string | undefined;
        const actual: string[] = [];
        const limit = 4;
        let pages = 0;
        do {
            const result = await inTx(tx => listSavedSecretResourceEnvelopeCensusInTx(new Proxy(tx, {
                get(target, property, receiver) {
                    if (property !== '$queryRaw') return Reflect.get(target, property, receiver);
                    // Observe the real database boundary without replacing internal logic.
                    return async (...args: Parameters<Tx['$queryRaw']>) => {
                        const rows = await Reflect.apply(target.$queryRaw, target, args);
                        if (Array.isArray(rows) && rows.some(row => 'recipient_id' in row)) rowsReturned += rows.length;
                        return rows;
                    };
                },
            }), { accountId: owner, resourceId: resource.id, cursor, limit }));
            expect(result.ok).toBe(true);
            if (!result.ok) throw new Error(result.error);
            expect(result.value.revision).toBe(7);
            actual.push(...result.value.recipients.map(recipient => recipient.account.accountId));
            cursor = result.value.nextCursor ?? undefined;
            pages++;
        } while (cursor);
        console.info('RECIPIENT_PAGE_ROWS', { audience: fullAudience.length, pages, rowsReturned, limit });
        expect(rowsReturned).toBe(fullAudience.length + pages - 1);
        expect(rowsReturned).toBeLessThanOrEqual(pages * (limit + 1));
        expect(actual).toEqual(fullAudience.filter(id => id !== inactive));
        expect(await inTx(tx => listSavedSecretResourceEnvelopeCensusInTx(tx, {
            accountId: direct, resourceId: resource.id, limit,
        }))).toMatchObject({ ok: false });
        // Publication still sees the complete audience after the paged reader runs.
        expect([...(await inTx(tx => readSavedSecretAuthorizedAccountIdsInTx(tx, [resource.id])))].sort()).toEqual(fullAudience);
    });
});
