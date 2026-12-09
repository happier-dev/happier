import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildSessionFollowRulePhysicalKeyV1, SessionFollowRuleStoredRowV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';

import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { listAccountFollowRules } from './accountFollowRuleService';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

describe('W58-D accountFollowRuleService readRuleSourceRangesInTx SQL cost contract (SQLite)', () => {
    let harness: LightSqliteHarness;
    const authentication = createPresentUserSessionAccessAuthentication();

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w58d-follow-rule-cost-',
            initAuth: false,
            env: { HAPPIER_SQL_TELEMETRY: '1', HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1' },
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.sessionMessage.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.userKVStore.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('batches SessionMessage inception cutoff groupBy queries across 20 distinct rule createdAt timestamps (20 -> 1)', async () => {
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 100, changesFloor: 0 },
        });
        const destination = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `dest-${randomUUID()}`,
                encryptionMode: 'plain',
                metadata: '{}',
                seq: 0,
            },
        });

        const baseMs = 1_700_000_000_000;
        const sourceCount = 12;
        const ruleCount = 20;
        const sources: Array<{ id: string }> = [];

        for (let i = 0; i < sourceCount; i += 1) {
            const source = await db.session.create({
                data: {
                    accountId: owner.id,
                    tag: `src-${i}-${randomUUID()}`,
                    encryptionMode: 'plain',
                    metadata: '{}',
                    seq: 3,
                },
            });
            sources.push(source);

            // Three messages at baseMs + 1_000 (seq 1), baseMs + 5_000 (seq 2), baseMs + 25_000 (seq 3).
            await db.sessionMessage.createMany({
                data: [
                    {
                        id: randomUUID(),
                        sessionId: source.id,
                        seq: 1,
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'm1' } } },
                        createdAt: new Date(baseMs + 1_000),
                    },
                    {
                        id: randomUUID(),
                        sessionId: source.id,
                        seq: 2,
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'm2' } } },
                        createdAt: new Date(baseMs + 5_000),
                    },
                    {
                        id: randomUUID(),
                        sessionId: source.id,
                        seq: 3,
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'm3' } } },
                        createdAt: new Date(baseMs + 25_000),
                    },
                ],
            });

            await db.accountChange.create({
                data: {
                    accountId: owner.id,
                    kind: 'session',
                    entityId: source.id,
                    cursor: 50 + i,
                    changedAt: new Date(baseMs + 30_000),
                },
            });
        }

        // Create 20 rules targeting destination with 20 distinct inception timestamps:
        // rule 0 has createdAt = baseMs + 2_000 (after seq 1, before seq 2 -> cutoff seq 1)
        // rules 1..19 have createdAt = baseMs + 6_000 + r*100 (after seq 2, before seq 3 -> cutoff seq 2)
        // Because all 20 rules match all 12 source sessions via accountChange cursor > 10,
        // the earliest cutoff per source session is seq 1 (from rule 0).
        for (let r = 0; r < ruleCount; r += 1) {
            const createdAt = r === 0 ? baseMs + 2_000 : baseMs + 6_000 + r * 100;
            await db.userKVStore.create({
                data: {
                    accountId: owner.id,
                    key: buildSessionFollowRulePhysicalKeyV1(`rule-${r}`),
                    version: 1,
                    createdAt: new Date(createdAt),
                    value: new TextEncoder().encode(JSON.stringify(SessionFollowRuleStoredRowV1Schema.parse({
                        version: 1,
                        inception: { createdAt, accountChangeCursor: 10 },
                        receiver: { kind: 'session', sessionId: destination.id },
                        content: {
                            t: 'plain',
                            v: { v: 1, enabled: true, filter: normalizeSessionListFilterV1(), policy: { preset: 'important' } },
                        },
                    }))),
                },
            });
        }

        // Warm up SQLite read-snapshot connection.
        await listAccountFollowRules({ accountId: owner.id, authentication, destinationSessionId: destination.id });

        const measured = await captureSqlTelemetry(() =>
            listAccountFollowRules({
                accountId: owner.id,
                authentication,
                destinationSessionId: destination.id,
            }),
        );

        expect(measured.result.ok).toBe(true);
        if (measured.result.ok) {
            expect(measured.result.value.rules).toHaveLength(ruleCount);
            expect(measured.result.value.sourceRanges?.status).toBe('available');
            const rangeSources = measured.result.value.sourceRanges?.sources ?? [];
            expect(rangeSources).toHaveLength(sourceCount);
            for (const entry of rangeSources) {
                expect(entry.delivered.transcriptSeq).toBe(1);
                expect(entry.throughSeq).toBe(3);
            }
        }

        const sessionMessageQueries = (measured.summary?.sqlFingerprints ?? [])
            .filter((fp) => fp.table?.toLowerCase() === 'sessionmessage')
            .reduce((sum, fp) => sum + fp.count, 0);
        // Before: 20 separate SessionMessage.groupBy queries (1 per distinct rule createdAt), total ormCount = 31.
        // After: 1 batched SessionMessage.groupBy query for all sources, total ormCount = 12 (<= 15).
        expect(sessionMessageQueries).toBe(1);
        expect(measured.summary?.ormCount ?? 0).toBeLessThanOrEqual(15);
    });
});
