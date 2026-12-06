import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import {
    listSessionFollowers,
    listSessionFollowSources,
    setSessionFollowSource,
} from './sessionFollowEdgeService';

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

describe('Session follow graph list SQL cost contract (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-follow-list-cost-' });
    }, 120_000);

    afterEach(async () => {
        await db.sessionFollowEdge.deleteMany();
        await db.sessionGrant.deleteMany();
        await db.session.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('resolves followed source sessions and follower sessions in O(1) batched queries instead of per-edge N+1', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const colleague = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });

        const destination = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        const hubSource = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });

        // 8 followed source sessions (6 owned + 1 shared + 1 later revoked to prove unreadable omission)
        const sourceSessions = [];
        for (let i = 0; i < 6; i++) {
            sourceSessions.push(await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            }));
        }
        const sharedSource = await db.session.create({
            data: { accountId: colleague.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        const revokedSource = await db.session.create({
            data: { accountId: colleague.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        await db.sessionGrant.createMany({
            data: [
                {
                    principalKind: 'account',
                    sessionId: sharedSource.id,
                    accountId: owner.id,
                    createdByAccountId: colleague.id,
                    accessLevel: 'view',
                    canApprovePermissions: false,
                },
                {
                    principalKind: 'account',
                    sessionId: revokedSource.id,
                    accountId: owner.id,
                    createdByAccountId: colleague.id,
                    accessLevel: 'view',
                    canApprovePermissions: false,
                },
            ],
        });
        for (const source of [...sourceSessions, sharedSource, revokedSource]) {
            const attached = await setSessionFollowSource({
                accountId: owner.id,
                destinationSessionId: destination.id,
                sourceSessionId: source.id,
                policy: { preset: 'everything' },
                authentication,
            });
            expect(attached.ok).toBe(true);
        }
        // Revoke access to revokedSource to ensure unreadable sources remain omitted after batching.
        await db.sessionGrant.deleteMany({ where: { sessionId: revokedSource.id, accountId: owner.id } });

        // 8 follower sessions following hubSource (6 owned + 1 shared + 1 unshared colleague follower)
        for (let i = 0; i < 6; i++) {
            const follower = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            });
            const attached = await setSessionFollowSource({
                accountId: owner.id,
                destinationSessionId: follower.id,
                sourceSessionId: hubSource.id,
                policy: { preset: 'everything' },
                authentication,
            });
            expect(attached.ok).toBe(true);
        }
        const sharedFollower = await db.session.create({
            data: { accountId: colleague.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        const privateFollower = await db.session.create({
            data: { accountId: colleague.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        await db.sessionGrant.createMany({
            data: [
                {
                    principalKind: 'account',
                    sessionId: hubSource.id,
                    accountId: colleague.id,
                    createdByAccountId: owner.id,
                    accessLevel: 'view',
                    canApprovePermissions: false,
                },
                {
                    principalKind: 'account',
                    sessionId: sharedFollower.id,
                    accountId: owner.id,
                    createdByAccountId: colleague.id,
                    accessLevel: 'view',
                    canApprovePermissions: false,
                },
            ],
        });
        for (const follower of [sharedFollower, privateFollower]) {
            const attached = await setSessionFollowSource({
                accountId: colleague.id,
                destinationSessionId: follower.id,
                sourceSessionId: hubSource.id,
                policy: { preset: 'everything' },
                authentication,
            });
            expect(attached.ok).toBe(true);
        }

        // 1. Measure listSessionFollowSources across 8 edges
        const { result: sourcesRes, summary: sourcesSummary } = await captureSqlTelemetry(() =>
            listSessionFollowSources({
                accountId: owner.id,
                destinationSessionId: destination.id,
                authentication,
            }),
        );
        expect(sourcesRes.ok).toBe(true);
        if (!sourcesRes.ok) throw new Error('expected ok');
        expect(sourcesRes.value.sources).toHaveLength(7);
        const listedSourceIds = new Set(
            sourcesRes.value.sources.flatMap((row) => ('sourceSessionId' in row ? [row.sourceSessionId] : [])),
        );
        expect(listedSourceIds.has(sharedSource.id)).toBe(true);
        expect(listedSourceIds.has(revokedSource.id)).toBe(false);

        const sourcesSessionSelects = countTableVerb(sourcesSummary!, 'SELECT', 'Session');
        const sourcesDiag = `sources sql=${sourcesSummary!.sqlCount} orm=${sourcesSummary!.ormCount} tx=${sourcesSummary!.txCount} sessSel=${sourcesSessionSelects} fp=${JSON.stringify(sourcesSummary!.sqlFingerprints)}`;
        // Destination read/access + 1 batched access read + 1 batched session metadata read (not 8 * 2 = 16+).
        expect(sourcesSessionSelects, sourcesDiag).toBeLessThanOrEqual(4);
        expect(sourcesSummary!.ormCount, sourcesDiag).toBeLessThanOrEqual(12);

        // 2. Measure listSessionFollowers across 8 edges
        const { result: followersRes, summary: followersSummary } = await captureSqlTelemetry(() =>
            listSessionFollowers({
                accountId: owner.id,
                sourceSessionId: hubSource.id,
                authentication,
            }),
        );
        expect(followersRes.ok).toBe(true);
        if (!followersRes.ok) throw new Error('expected ok');
        expect(followersRes.value.sources).toHaveLength(7);
        const listedFollowerIds = new Set(followersRes.value.sources.map((row) => row.destinationSessionId));
        expect(listedFollowerIds.has(sharedFollower.id)).toBe(true);
        expect(listedFollowerIds.has(privateFollower.id)).toBe(false);

        const followersSessionSelects = countTableVerb(followersSummary!, 'SELECT', 'Session');
        const followersDiag = `followers sql=${followersSummary!.sqlCount} orm=${followersSummary!.ormCount} tx=${followersSummary!.txCount} sessSel=${followersSessionSelects} fp=${JSON.stringify(followersSummary!.sqlFingerprints)}`;
        expect(followersSessionSelects, followersDiag).toBeLessThanOrEqual(4);
        expect(followersSummary!.ormCount, followersDiag).toBeLessThanOrEqual(14);
    });
});
