import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { initEncrypt } from '@/modules/encrypt';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createTeamDirectActionMaterialFixture } from './directActionMaterial.testkit';
import { registerTeamCredentialResourceRoutes } from './registerTeamCredentialResourceRoutes';
import { TEST_TEAM_AUTHENTICATION } from './sessionBinding.testkit';
import { updateTeamInTx } from '../lifecycle';

// Team writers that publish under the Team row upgrade their Account cohort to
// NO KEY UPDATE at terminal publication. A writer that already holds NO KEY
// UPDATE on that cohort must therefore never wait for the Team row, or the two
// form an Account/Team cycle that PostgreSQL breaks by aborting one of them.
describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')(
    'Team credential direct-material PUT and withdrawal lock order (PostgreSQL)',
    () => {
        const previousEnv = new Map<string, string | undefined>();
        let app: ReturnType<typeof createAuthenticatedTestApp> | undefined;

        beforeAll(async () => {
            const supplied = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
            if (!supplied || process.env.DATABASE_URL !== supplied) {
                throw new Error('Use the disposable PostgreSQL DB-contract harness');
            }
            for (const [key, value] of Object.entries({
                HANDY_MASTER_SECRET: 'direct-material-lock-order-disposable',
                HAPPIER_FEATURE_TEAMS__ENABLED: '1',
                HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
                HAPPIER_SERVER_IDENTITY_ID: `srv_${'c'.repeat(32)}`,
                HAPPIER_DB_CONNECTION_LIMIT: '10',
            })) {
                previousEnv.set(key, process.env[key]);
                process.env[key] = value;
            }
            await initEncrypt();
            initDbPostgres();
            await db.$connect();
            app = createAuthenticatedTestApp();
            registerTeamCredentialResourceRoutes(app);
            await app.ready();
        });

        afterAll(async () => {
            await app?.close();
            await shutdownDbClient();
            for (const [key, value] of previousEnv) {
                if (value === undefined) delete process.env[key];
                else process.env[key] = value;
            }
        });

        async function waitForBackendBlockedBy(blockerPid: number, exceptPid?: number): Promise<number> {
            for (;;) {
                const rows = await db.$queryRaw<Array<{ pid: number }>>`
                    SELECT pid FROM pg_stat_activity
                    WHERE ${blockerPid}::int = ANY(pg_blocking_pids(pid)) AND pid <> ${exceptPid ?? -1}::int
                `;
                if (rows[0]) return rows[0].pid;
                await new Promise(resolve => setTimeout(resolve, 10));
            }
        }

        /**
         * Queue `first` and then `second` behind a held Team row, release it, and
         * count native transactions: a deadlock victim is replayed by inTx.
         */
        async function contendBehindTeamRow<A, B>(teamId: string, first: () => Promise<A>, second: () => Promise<B>) {
            let releaseHolder!: () => void;
            let holderPid: number | undefined;
            const released = new Promise<void>(release => { releaseHolder = release; });
            const holder = inTx(async tx => {
                const [row] = await tx.$queryRaw<Array<{ pid: number }>>`
                    SELECT pg_backend_pid() AS pid FROM "Team" WHERE "id" = ${teamId} FOR NO KEY UPDATE
                `;
                holderPid = row.pid;
                await released;
            }, { isolationLevel: 'ReadCommitted' });
            while (holderPid === undefined) await new Promise(resolve => setTimeout(resolve, 10));
            const originalTransaction = db.$transaction;
            let transactions = 0;
            db.$transaction = new Proxy(originalTransaction, { apply(target, receiver, args) {
                transactions += 1;
                return Reflect.apply(target, receiver, args);
            } });
            try {
                const firstResult = first();
                const firstPid = await waitForBackendBlockedBy(holderPid);
                const secondResult = second();
                // The second writer waits on the first: at the Team row or at a
                // conflicting Account admission.
                await waitForBackendBlockedBy(firstPid, holderPid);
                releaseHolder();
                const results = await Promise.all([firstResult, secondResult]);
                return { results, transactions };
            } finally {
                db.$transaction = originalTransaction;
                releaseHolder();
                await holder;
            }
        }

        async function directMaterialFixture() {
            const recipient = await db.account.create({ data: { encryptionMode: 'plain', publicKey: null } });
            // The fixture leaves this member's tuple unpublished, so the PUT changes it.
            const f = await createTeamDirectActionMaterialFixture({ recipientAccountId: recipient.id });
            const path = `/v2/teams/${f.team.id}/credential-resources/${f.resource.id}/direct-material`;
            const headers = { 'x-test-user-id': f.custodian.id };
            const put = () => app!.inject({ method: 'PUT', url: path, headers, payload: { items: [{
                recipientAccountId: recipient.id, sourceMemberKey: f.sourceMemberKey, sourceVersion: f.sourceVersion,
                expectedPublishedSourceVersion: null, recipientMode: 'plain', recipientContentPublicKeyFingerprint: null,
                stored: f.stored, expectedResourceRevision: f.resource.revision, expectedStoredSourceVersion: null,
            }] } });
            const stored = { results: [{
                status: 'stored', recipientAccountId: recipient.id, sourceMemberKey: f.sourceMemberKey, sourceVersion: f.sourceVersion,
            }] };
            return { ...f, recipient, path, headers, put, stored };
        }

        it('stores and then withdraws without replaying either transaction', async () => {
            const f = await directMaterialFixture();
            const { results: [put, withdrawal], transactions } = await contendBehindTeamRow(f.team.id, f.put,
                () => app!.inject({ method: 'DELETE', url: f.path, headers: f.headers, payload: {
                    sourceMemberKey: f.sourceMemberKey, expectedResourceRevision: f.resource.revision,
                    expectedPublishedSourceVersion: f.sourceVersion,
                } }));
            expect(put.statusCode, put.body).toBe(200);
            expect(put.json()).toEqual(f.stored);
            expect(withdrawal.statusCode, withdrawal.body).toBe(200);
            expect(withdrawal.json()).toEqual({ status: 'withdrawn' });
            expect(transactions).toBe(2);
            expect(await db.teamCredentialRecipientMaterial.count({ where: { resourceId: f.resource.id } })).toBe(0);
        });

        it('stores after an ordinary Team writer that publishes under the Team row, without replaying either', async () => {
            const f = await directMaterialFixture();
            const { results: [renamed, put], transactions } = await contendBehindTeamRow(f.team.id,
                () => inTx(tx => updateTeamInTx(tx, { actorAccountId: f.custodian.id, teamId: f.team.id,
                    name: 'Renamed while storing', authentication: TEST_TEAM_AUTHENTICATION }), { isolationLevel: 'ReadCommitted' }),
                f.put);
            expect(renamed).toMatchObject({ ok: true, team: { name: 'Renamed while storing' } });
            expect(put.statusCode, put.body).toBe(200);
            expect(put.json()).toEqual(f.stored);
            expect(transactions).toBe(2);
        });
    },
);
