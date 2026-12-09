import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { readSessionDetails } from './registerSessionListingRoutes';
import { readSessionTurnsForRowsInTx } from './readSessionTurns';
import {
    applyInitialSessionAccessInTx,
    readInitialSessionAccessFenceAccountIdsInTx,
} from '@/app/session/access/sessionAccessGrantService';
import { replaceAccountSessionVoiceInclusions } from '@/app/session/follow/accountFollowService';
import { readSessionTranscriptRowsInTx } from '@/app/session/access/readSessionTranscriptRows';

const authentication = createPresentUserSessionAccessAuthentication({ env: {} });

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('Session routes, grants & voice follow batch SQL cost contracts (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-session-routes-batch-cost-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    afterEach(async () => {
        await db.sessionFollowEdge.deleteMany();
        await db.accountSessionFollow.deleteMany();
        await db.accountSessionReadState.deleteMany();
        await db.sessionTurn.deleteMany();
        await db.sessionGrant.deleteMany();
        await db.teamGroupMembership.deleteMany();
        await db.teamGroup.deleteMany();
        await db.teamMembership.deleteMany();
        await db.team.deleteMany();
        await db.session.deleteMany();
        await db.accountChange.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('avoids duplicate Session table re-read in readSessionDetails when finishedTurn is requested', async () => {
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const now = new Date();
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: randomUUID(),
                metadata: '{}',
                encryptionMode: 'plain',
                active: true,
                lastActiveAt: now,
                latestTurnId: 'turn-1',
                latestTurnStatus: 'completed',
                latestTurnStatusObservedAt: BigInt(now.getTime()),
            },
            select: { id: true },
        });

        const { result, summary } = await captureSqlTelemetry(() =>
            readSessionDetails({
                userId: owner.id,
                sessionIds: [session.id],
                authentication,
                storedContentCompatibility: {
                    supportsCurrentProtocol: true,
                    supportsPluginDataProtocol: true,
                    supportsSessionAccessWitnessProtocol: true,
                    supportsMachinePoolChangeProtocol: true,
                    supportsSavedSecretResourceChangeProtocol: true,
                    outcome: 'accepted',
                    declaration: null,
                    upgradeRequired: null,
                },
                runtimeSnapshot: true,
                finishedTurn: true,
            }),
        );

        const settled = result.get(session.id);
        expect(settled?.status).toBe('fulfilled');
        if (settled?.status !== 'fulfilled' || settled.value.status !== 200) {
            throw new Error('Expected 200 session detail response');
        }
        expect(settled.value.body.session.finishedTurnId).toBe('turn-1');

        const sessionSelects = countTableVerb(summary!, 'SELECT', 'Session');
        const diag = `finishedTurn sessionSelects=${sessionSelects} sql=${summary!.sqlCount}`;
        expect(sessionSelects, diag).toBeLessThanOrEqual(2);
    });

    it('uses an explicit narrow select on SessionTurn in readSessionTurnsForRowsInTx', async () => {
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const nowMs = Date.now();
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: randomUUID(),
                metadata: '{}',
                encryptionMode: 'plain',
                latestTurnId: 'turn-narrow-1',
            },
            select: { id: true },
        });
        await db.sessionTurn.create({
            data: {
                sessionId: session.id,
                turnId: 'turn-narrow-1',
                status: 'completed',
                startedAt: BigInt(nowMs - 1000),
                updatedAt: BigInt(nowMs),
                terminalAt: BigInt(nowMs),
                usageActorAccountId: owner.id,
            },
        });

        const observedSelects: Array<Record<string, unknown> | undefined> = [];
        const response = await inReadSnapshot(async (tx) => {
            const access = await readSessionTranscriptRowsInTx(tx, {
                accountId: owner.id,
                sessionIds: [session.id],
                authentication,
            });
            const origFindMany = tx.sessionTurn.findMany.bind(tx.sessionTurn);
            const wrappedTx = new Proxy(tx, {
                get(target, prop, receiver) {
                    if (prop === 'sessionTurn') {
                        return new Proxy(target.sessionTurn, {
                            get(modelTarget, modelProp, modelReceiver) {
                                if (modelProp === 'findMany') {
                                    return (args: Record<string, unknown>) => {
                                        observedSelects.push(args?.select as Record<string, unknown> | undefined);
                                        return origFindMany(args as never);
                                    };
                                }
                                return Reflect.get(modelTarget, modelProp, modelReceiver);
                            },
                        });
                    }
                    return Reflect.get(target, prop, receiver);
                },
            });
            return await readSessionTurnsForRowsInTx(wrappedTx, {
                userId: owner.id,
                authentication,
                sessionIds: [session.id],
                rows: access.rows,
                decisions: access.decisions,
            });
        });

        const settled = response.get(session.id);
        expect(settled?.status).toBe('fulfilled');
        if (settled?.status !== 'fulfilled' || settled.value.status !== 200) {
            throw new Error('Expected 200 turns response');
        }
        expect(settled.value.body.turns).toHaveLength(1);
        expect(observedSelects).toHaveLength(1);
        expect(observedSelects[0], 'SessionTurn findMany must use explicit narrow select').toBeDefined();
        expect(observedSelects[0]?.usageActorAccountId).toBeUndefined();
        expect(observedSelects[0]?.teamCredentialResourceId).toBeUndefined();
        expect(observedSelects[0]?.credentialDeliveryMode).toBeUndefined();
    });

    it('batches team and group member lookups and SessionGrant inserts across 8 collective initial grants', async () => {
        const creator = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const member = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });

        const teamGrants: Array<{ subject: { kind: 'team'; teamId: string }; accessLevel: 'view'; canApprovePermissions: false }> = [];
        const groupGrants: Array<{ subject: { kind: 'group'; teamId: string; groupId: string }; accessLevel: 'view'; canApprovePermissions: false }> = [];

        for (let i = 0; i < 4; i += 1) {
            const team = await db.team.create({ data: { name: `Team ${i}` }, select: { id: true } });
            await db.teamMembership.createMany({
                data: [
                    { teamId: team.id, accountId: creator.id, role: 'owner' },
                    { teamId: team.id, accountId: member.id, role: 'member' },
                ],
            });
            const memberRow = await db.teamMembership.findFirstOrThrow({
                where: { teamId: team.id, accountId: member.id },
                select: { id: true },
            });
            const group = await db.teamGroup.create({
                data: { teamId: team.id, name: `Group ${i}` },
                select: { id: true },
            });
            await db.teamGroupMembership.create({
                data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: memberRow.id },
            });
            teamGrants.push({ subject: { kind: 'team', teamId: team.id }, accessLevel: 'view', canApprovePermissions: false });
            groupGrants.push({ subject: { kind: 'group', teamId: team.id, groupId: group.id }, accessLevel: 'view', canApprovePermissions: false });
        }

        const allGrants = [...teamGrants, ...groupGrants];

        const { result: fenceAccounts, summary: fenceSummary } = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) =>
                readInitialSessionAccessFenceAccountIdsInTx(tx, {
                    initialAccess: { grants: allGrants },
                    primaryTeamId: null,
                }),
            ),
        );
        expect(fenceAccounts).toEqual([creator.id, member.id].sort());
        const fenceTeamMembershipSelects = countTableVerb(fenceSummary!, 'SELECT', 'TeamMembership');
        const fenceGroupMembershipSelects = countTableVerb(fenceSummary!, 'SELECT', 'TeamGroupMembership');
        expect(fenceTeamMembershipSelects, `fenceTeamSel=${fenceTeamMembershipSelects}`).toBeLessThanOrEqual(2);
        expect(fenceGroupMembershipSelects, `fenceGroupSel=${fenceGroupMembershipSelects}`).toBeLessThanOrEqual(1);

        const session = await db.session.create({
            data: {
                accountId: creator.id,
                tag: randomUUID(),
                metadata: '{}',
                encryptionMode: 'plain',
            },
            select: { id: true },
        });

        const { result: applied, summary: applySummary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                applyInitialSessionAccessInTx(tx, {
                    sessionId: session.id,
                    creatorAccountId: creator.id,
                    authentication,
                    initialAccess: { grants: allGrants },
                }),
            ),
        );
        expect(applied.ok).toBe(true);

        const grantInserts = countTableVerb(applySummary!, 'INSERT', 'SessionShare');
        const diag = `apply 8 collective grants: grantInserts=${grantInserts} sql=${applySummary!.sqlCount}`;
        expect(grantInserts, diag).toBeLessThanOrEqual(2);

        const persistedGrants = await db.sessionGrant.count({ where: { sessionId: session.id } });
        expect(persistedGrants).toBe(8);
    });

    it('batches follow creation, read-state seeding, and skips trailing re-read in replaceAccountSessionVoiceInclusions across 10 shared sessions', async () => {
        const viewer = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const colleague = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });

        const sessionIds: string[] = [];
        for (let i = 0; i < 10; i += 1) {
            const s = await db.session.create({
                data: {
                    accountId: colleague.id,
                    tag: randomUUID(),
                    metadata: '{}',
                    encryptionMode: 'plain',
                    seq: i + 5,
                },
                select: { id: true },
            });
            sessionIds.push(s.id);
        }
        await db.sessionGrant.createMany({
            data: sessionIds.map((sessionId) => ({
                principalKind: 'account',
                sessionId,
                accountId: viewer.id,
                createdByAccountId: colleague.id,
                accessLevel: 'view',
                canApprovePermissions: false,
            })),
        });

        const { result, summary } = await captureSqlTelemetry(() =>
            replaceAccountSessionVoiceInclusions({
                accountId: viewer.id,
                sessionIds,
                authentication,
            }),
        );

        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.error);
        expect(result.value.changed).toBe(true);
        expect(result.value.sessionIds).toEqual([...sessionIds].sort());

        const sessionSelects = countTableVerb(summary!, 'SELECT', 'Session');
        const followSelects = countTableVerb(summary!, 'SELECT', 'AccountSessionFollow');
        const followInserts = countTableVerb(summary!, 'INSERT', 'AccountSessionFollow');
        const readStateInserts = countTableVerb(summary!, 'INSERT', 'AccountSessionReadState');
        const diag = `voice replace 10 shared: sessSel=${sessionSelects} followSel=${followSelects} followIns=${followInserts} readIns=${readStateInserts} sql=${summary!.sqlCount}`;

        expect(sessionSelects, diag).toBeLessThanOrEqual(2);
        expect(followSelects, diag).toBeLessThanOrEqual(1);
        expect(followInserts, diag).toBeLessThanOrEqual(2);
        expect(readStateInserts, diag).toBeLessThanOrEqual(2);

        const readStates = await db.accountSessionReadState.findMany({
            where: { accountId: viewer.id, sessionId: { in: sessionIds } },
            select: { sessionId: true, lastViewedSessionSeq: true },
        });
        expect(readStates).toHaveLength(10);
    });
});
