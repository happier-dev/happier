import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LocalServicePublicExposureAudienceV1 } from '@happier-dev/protocol/local/services/public/v1';

import { db } from '@/storage/db';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { isLocalServicePublicAudienceEligible, readLocalServicePublicAudienceMembership } from './peopleAudience';

/**
 * W34-J Pass 5 cost contract (Flow #32 Server — Local Services Public Audience):
 *
 * `isLocalServicePublicAudienceEligible` validates N share principals inside a
 * transaction. Calling the single-principal validator in a loop executes O(N)
 * SQL queries (2N for accounts, up to 4N for mixed principals). Calling the
 * canonical batch owner `validateResourceGrantPrincipalsInTx` keeps statement
 * count O(1) independent of audience size.
 */
describe('isLocalServicePublicAudienceEligible cost contract (SQLite)', () => {
    let harness: LightSqliteHarness;
    let writeTransactions = 0;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w34j-people-audience-',
            initAuth: false,
            env: { HAPPIER_SQL_TELEMETRY: '1' },
            onSqliteStatementAttempt: sql => {
                if (/^BEGIN IMMEDIATE\b/i.test(sql)) writeTransactions += 1;
            },
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    it('validates a 25-principal audience in O(1) SQL queries instead of O(N) N+1', async () => {
        const actor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'W34J Batch Audience Team' } });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: actor.id, role: 'owner' },
        });

        const peers: string[] = [];
        for (let index = 0; index < 24; index += 1) {
            const peer = await db.account.create({ data: { encryptionMode: 'plain' } });
            peers.push(peer.id);
        }
        await db.teamMembership.createMany({
            data: peers.map((accountId) => ({
                teamId: team.id,
                accountId,
                role: 'member' as const,
            })),
        });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });

        const eligibleAudience: LocalServicePublicExposureAudienceV1 = [
            { kind: 'team', teamId: team.id },
            ...peers.map((accountId) => ({ kind: 'account' as const, accountId })),
        ];

        writeTransactions = 0;
        const eligible = await captureSqlTelemetry(() => isLocalServicePublicAudienceEligible({
            actorAccountId: actor.id,
            ownerAccountId: actor.id,
            audience: eligibleAudience,
        }));
        expect(eligible.result).toBe(true);
        expect(eligible.summary!.ormCount).toBeGreaterThan(0);
        expect(eligible.summary!.ormCount).toBeLessThanOrEqual(8);
        const creationWriteTransactions = writeTransactions;

        const ineligible = await captureSqlTelemetry(() => isLocalServicePublicAudienceEligible({
            actorAccountId: actor.id,
            ownerAccountId: actor.id,
            audience: [...eligibleAudience, { kind: 'account', accountId: stranger.id }],
        }));
        expect(ineligible.result).toBe(false);
        expect(ineligible.summary!.ormCount).toBeLessThanOrEqual(8);

        writeTransactions = 0;
        const audience = [{ kind: 'team' as const, teamId: team.id }];
        for (const [viewerAccountId, inAudience] of [[peers[0]!, true], [stranger.id, false]] as const) {
            await expect(readLocalServicePublicAudienceMembership({
                sharerAccountId: actor.id, audience, viewerAccountId,
            })).resolves.toEqual({ inAudience });
        }
        expect({ creation: creationWriteTransactions, viewing: writeTransactions }).toEqual({ creation: 0, viewing: 0 });
    });
});
