import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import * as accountContentBinding from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import * as accountMlDsa65 from '@happier-dev/protocol/crypto/accountMlDsa65';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db, getDbProviderFromEnv } from '@/storage/db';
import type { Tx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { resolveArtifactAudiencesInTx } from './artifactAccessService';
import { readArtifactAudienceForPublicationInTx } from './artifactGrantStorageAdapter';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Artifact PostgreSQL audience costs', () => {
    let database: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>> | undefined;
    let statements: string[] | undefined;

    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Run with the disposable PostgreSQL DB-contract harness');
        }
        database = await createDatabaseIntegrationHarness({
            tempDirPrefix: 'artifact-audience-cost-pg-',
            initEncrypt: true,
            env: { HAPPIER_FEATURE_TEAMS__ENABLED: '1' },
            onPostgresStatement: ({ query }) => { statements?.push(query.trim()); },
        });
    });

    afterAll(async () => {
        await database?.close();
    });

    it('keeps publication audiences equal while the batched reader holds SQL statements steady', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const members = await db.account.createManyAndReturn({
            data: Array.from({ length: 20 }, () => ({ encryptionMode: 'plain' as const })),
            select: { id: true },
        });
        const team = await db.team.create({ data: { name: 'Artifact audience measurements' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const addMembers = (accounts: typeof members) => db.teamMembership.createMany({
            data: accounts.map(account => ({ teamId: team.id, accountId: account.id, role: 'member' })),
        });
        await addMembers(members.slice(0, 2));

        const artifactIds: string[] = [];
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const headers = { 'x-test-user-id': owner.id,
                'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) };
            const header = { title: 'Audience measurement', kind: 'markdown' };
            for (let index = 0; index < 20; index += 1) {
                const id = randomUUID();
                const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers, payload: {
                    id,
                    kind: deriveArtifactStoredKindV1(header),
                    header: encodePlainArtifactStoredContent(header),
                    body: encodePlainArtifactStoredContent({ body: 'Fixture body' }),
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                } });
                expect(created.statusCode, created.body).toBe(200);
                const grant = await app.inject({ method: 'PUT', url: `/v1/artifacts/${id}/access/grants`, headers,
                    payload: { artifactId: id, principal: { kind: 'team', teamId: team.id }, accessLevel: 'view' } });
                expect(grant.statusCode, grant.body).toBe(200);
                artifactIds.push(id);
            }
        });

        const verifyPq = vi.spyOn(accountMlDsa65, 'verifyAccountMlDsa65');
        const verifyLegacy = vi.spyOn(accountContentBinding, 'verifyAccountContentKeyBindingV1');
        try {
            const measure = async (label: string, ids: string[], recipientCount: number, read: (tx: Tx) => Promise<ReadonlyMap<string, readonly string[]>>) => {
                verifyPq.mockClear();
                verifyLegacy.mockClear();
                const queries: string[] = [];
                statements = queries;
                const audiences = await db.$transaction(read, { isolationLevel: 'RepeatableRead' })
                    .finally(() => { statements = undefined; });
                const expected = [owner.id, ...members.slice(0, recipientCount).map(member => member.id)].sort();
                expect(audiences).toEqual(new Map(ids.map(id => [id, expected])));
                const counts = {
                    sql: queries.length,
                    selects: queries.filter(statement => /^SELECT\b/i.test(statement)).length,
                    writes: queries.filter(statement => /^(?:INSERT|UPDATE|DELETE|TRUNCATE)\b/i.test(statement)).length,
                    tx: queries.filter(statement => /^(?:BEGIN|COMMIT|ROLLBACK|SET TRANSACTION)\b/i.test(statement)).length,
                    accountMlDsaVerifications: verifyPq.mock.calls.length,
                    legacyContentBindingVerifications: verifyLegacy.mock.calls.length,
                };
                console.info('ARTIFACT_AUDIENCE_POSTGRES_COST', JSON.stringify({ label, artifacts: ids.length, recipients: recipientCount, ...counts }));
                expect(counts.selects).toBeGreaterThan(0);
                expect(counts.writes).toBe(0);
                expect(counts.accountMlDsaVerifications).toBe(0);
                expect(counts.legacyContentBindingVerifications).toBe(0);
                return counts;
            };
            const compare = async (ids: string[], recipientCount: number) => {
                const batch = await measure('resolveArtifactAudiencesInTx', ids, recipientCount, tx => resolveArtifactAudiencesInTx(tx, ids));
                const single = await measure('readArtifactAudienceForPublicationInTx per record', ids, recipientCount, async tx => {
                    const audiences = new Map<string, readonly string[]>();
                    for (const id of ids) {
                        audiences.set(id, (await readArtifactAudienceForPublicationInTx(tx, id)).accountIds);
                    }
                    return audiences;
                });
                return { batch, single };
            };
            const selectors = artifactIds.slice(0, 2);
            const small = await compare(selectors, 2);
            await addMembers(members.slice(2));
            const recipientGrowth = await compare(selectors, 20);
            const artifactGrowth = await compare(artifactIds, 20);
            expect(recipientGrowth).toEqual(small);
            expect(artifactGrowth.batch).toEqual(recipientGrowth.batch);
            expect(artifactGrowth.single.selects).toBeGreaterThan(recipientGrowth.single.selects);
        } finally {
            verifyLegacy.mockRestore();
            verifyPq.mockRestore();
        }
    });
});
