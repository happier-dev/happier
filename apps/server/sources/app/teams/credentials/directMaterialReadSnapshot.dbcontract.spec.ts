import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { computeTeamCredentialSourceMemberKeyV1, TeamCredentialSourceMemberV1Schema } from '@happier-dev/protocol/teams';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { readTeamCredentialDirectMaterialCensusInTx, readTeamCredentialPreparationInTx } from './recipientMaterial';
import { registerTeamCredentialResourceRoutes } from './registerTeamCredentialResourceRoutes';

const provider = getDbProviderFromEnv(process.env, 'postgres');

describe.skipIf(provider !== 'postgres' && provider !== 'sqlite')('Direct material read snapshots', () => {
    let sqlite: LightSqliteHarness | undefined;
    let app: ReturnType<typeof createAuthenticatedTestApp>;

    beforeAll(async () => {
        if (provider === 'sqlite') {
            sqlite = await createLightSqliteHarness({ tempDirPrefix: 'direct-material-snapshot-' });
        } else {
            if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
                || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
                throw new Error('Run with the disposable PostgreSQL DB-contract harness');
            }
            initDbPostgres();
            await db.$connect();
        }
        vi.stubEnv('HAPPIER_FEATURE_TEAMS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED', '1');
        app = createAuthenticatedTestApp();
        registerTeamCredentialResourceRoutes(app);
        await app.ready();
    });

    afterAll(async () => {
        await app?.close();
        vi.unstubAllEnvs();
        if (sqlite) await sqlite.close();
        else if (process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) await shutdownDbClient();
    });

    it('keeps source and recipient facts coherent across a concurrent commit and captures Direct GETs on the read boundary', async () => {
        const [custodian, retained, removed] = await Promise.all(
            Array.from({ length: 3 }, () => db.account.create({ data: { encryptionMode: 'plain' } })),
        );
        const team = await db.team.create({ data: { name: 'Direct snapshot' } });
        const [, retainedMember, removedMember] = await Promise.all([custodian, retained, removed].map(account =>
            db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: account === custodian ? 'owner' : 'member' } }),
        ));
        const source = {
            v: 1, kind: 'provider_connection', connectionId: 'direct-snapshot-provider',
            connectionSecurityFingerprint: `connection-security:v1:${'a'.repeat(43)}`, credentialSlotId: 'apiKey',
        } as const;
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(TeamCredentialSourceMemberV1Schema.parse({
            kind: 'provider_credential_slot', connectionId: source.connectionId, credentialSlotId: source.credentialSlotId,
        }));
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: custodian.id, displayName: 'Direct snapshot',
            disclosureCeiling: 'direct_allowed', sessionUsePolicy: 'personal_allowed',
            sourceBindingJson: JSON.stringify(source), directSourceVersionsJson: JSON.stringify({ [sourceMemberKey]: 'v1' }),
            memberGrants: { create: [retainedMember, removedMember].map(member => ({
                teamMembershipId: member.id, deliveryMode: 'direct',
            })) },
        } });
        await db.teamCredentialRecipientMaterial.createMany({ data: [retained, removed].map(recipient => ({
            resourceId: resource.id, recipientAccountId: recipient.id, sourceMemberKey, sourceVersion: 'v1',
            recipientMode: 'plain', storedMaterial: Buffer.from('fixture material that census must never read'),
        })) });
        const readInput = { actorAccountId: custodian.id, teamId: team.id, resourceId: resource.id };
        const get = (view: 'census' | 'readiness', actorAccountId = custodian.id) => app.inject({
            method: 'GET',
            url: `/v2/teams/${team.id}/credential-resources/${resource.id}/direct-material?view=${view}`,
            headers: { 'x-test-user-id': actorAccountId },
        });

        await inReadSnapshot(async reader => {
            // Pin the real database snapshot with only the resource read. The
            // recipient grants and material are first read after the writer commits.
            await reader.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } });
            await inTx(async writer => {
                await writer.teamCredentialResource.update({
                    where: { id: resource.id },
                    data: { revision: { increment: 1 }, directSourceVersionsJson: JSON.stringify({ [sourceMemberKey]: 'v2' }) },
                });
                await writer.teamCredentialMemberGrant.deleteMany({ where: {
                    resourceId: resource.id, teamMembershipId: removedMember.id,
                } });
            });
            await expect(readTeamCredentialDirectMaterialCensusInTx(reader, { ...readInput, cursor: null })).resolves.toMatchObject({
                ok: true, resourceRevision: resource.revision, recipients: expect.arrayContaining([
                    { recipientAccountId: retained.id, readiness: 'ready' },
                    { recipientAccountId: removed.id, readiness: 'ready' },
                ]),
            });
            await expect(readTeamCredentialPreparationInTx(reader, readInput)).resolves.toMatchObject({
                ok: true, status: 'ready', counts: { pending: 0 },
            });
        });

        const originalTransaction = db.$transaction;
        const transactionFrames: unknown[] = [];
        db.$transaction = new Proxy(originalTransaction, { apply(target, receiver, args) {
            transactionFrames.push(args[1]?.isolationLevel);
            return Reflect.apply(target, receiver, args);
        } });
        try {
            const census = await get('census');
            expect(census.statusCode, census.body).toBe(200);
            expect(census.json()).toMatchObject({
                resourceRevision: resource.revision + 1,
                recipients: [{ recipientAccountId: retained.id, readiness: 'preparing' }],
            });
            const readiness = await get('readiness');
            expect(readiness.statusCode, readiness.body).toBe(200);
            expect(readiness.json()).toEqual({ status: 'not_ready', reason: 'preparation_pending', counts: { pending: 1 } });
            expect(census.body + readiness.body).not.toContain('fixture material');
            // SQLite uses the storage-owned query_only connection outside the
            // writer pool. PostgreSQL uses one Repeatable Read tx per GET.
            expect(transactionFrames).toEqual(provider === 'sqlite' ? [] : ['RepeatableRead', 'RepeatableRead']);
            const denied = await get('census', retained.id);
            expect(denied.statusCode, denied.body).toBe(400);
            expect(denied.json()).toEqual({ error: 'source_owner_required' });
        } finally {
            db.$transaction = originalTransaction;
        }
    });
});
