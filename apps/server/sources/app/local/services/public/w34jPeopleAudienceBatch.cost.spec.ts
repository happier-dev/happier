import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { LocalServicePublicExposureAudienceV1 } from '@happier-dev/protocol/local/services/public/v1';

import { db } from '@/storage/db';
import * as inTxModule from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { isLocalServicePublicAudienceEligible } from './peopleAudience';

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

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w34j-people-audience-',
            initAuth: false,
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

        let queryCount = 0;
        const originalInTx = inTxModule.inTx;
        const txSpy = vi.spyOn(inTxModule, 'inTx').mockImplementation(async (callback: any, options?: any) => {
            return await originalInTx(async (tx: any) => {
                const countModelCalls = (model: any) => new Proxy(model, {
                    get(target, prop, receiver) {
                        const value = Reflect.get(target, prop, receiver);
                        if (typeof value !== 'function') return value;
                        return (...args: unknown[]) => {
                            queryCount += 1;
                            return value.apply(target, args);
                        };
                    },
                });
                const wrappedTx = new Proxy(tx, {
                    get(target, prop, receiver) {
                        const value = Reflect.get(target, prop, receiver);
                        if (
                            typeof prop === 'string'
                            && !prop.startsWith('$')
                            && value
                            && typeof value === 'object'
                        ) {
                            return countModelCalls(value);
                        }
                        return value;
                    },
                });
                return await callback(wrappedTx);
            }, options);
        });

        try {
            queryCount = 0;
            const eligible = await isLocalServicePublicAudienceEligible({
                actorAccountId: actor.id,
                ownerAccountId: actor.id,
                audience: eligibleAudience,
            });
            const eligibleQueries = queryCount;
            expect(eligible).toBe(true);
            // BEFORE (N+1 loop over 25 principals): ~51 Prisma model queries.
            // AFTER (single canonical batch call): <= 8 Prisma model queries.
            expect(eligibleQueries).toBeLessThanOrEqual(8);

            // Correctness control: a single ineligible stranger in the batch still rejects.
            queryCount = 0;
            const ineligible = await isLocalServicePublicAudienceEligible({
                actorAccountId: actor.id,
                ownerAccountId: actor.id,
                audience: [...eligibleAudience, { kind: 'account', accountId: stranger.id }],
            });
            expect(ineligible).toBe(false);
            expect(queryCount).toBeLessThanOrEqual(8);
        } finally {
            txSpy.mockRestore();
        }
    });
});
