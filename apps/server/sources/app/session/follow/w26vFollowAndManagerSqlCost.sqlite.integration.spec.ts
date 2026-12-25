import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
    buildSessionFollowRulePhysicalKeyV1,
    SessionFollowRuleStoredRowV1Schema,
} from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';

import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import {
    listAccountFollowRules,
    readAccountFollowRuleProjectionRowsInTx,
    resolveAccountFollowCandidateWhereInTx,
} from './accountFollowRuleService';
import {
    getSessionManagerOptions,
    setSessionManager,
} from './sessionManagerService';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

describe('W26-V follow rule & session manager SQL cost contracts (SQLite)', () => {
    let harness: LightSqliteHarness;
    const authentication = createPresentUserSessionAccessAuthentication();

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w26v-follow-sqlcost-',
            initAuth: false,
            env: { HAPPIER_SQL_TELEMETRY: '1', HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1' },
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.sessionFollowEdge.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.userKVStore.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('reads listAccountFollowRules in 1 joined SQL query instead of 3 and skips redundant Account.changesFloor reads', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const receiver = await db.session.create({
            data: { accountId: owner.id, tag: `recv-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
        });
        await db.userKVStore.create({
            data: {
                accountId: owner.id,
                key: buildSessionFollowRulePhysicalKeyV1('rule-account'),
                version: 1,
                value: new TextEncoder().encode(JSON.stringify(SessionFollowRuleStoredRowV1Schema.parse({
                    version: 1,
                    receiver: { kind: 'account' },
                    inception: { createdAt: Date.now(), accountChangeCursor: 0 },
                    content: { t: 'plain', v: { v: 1, enabled: true, filter: normalizeSessionListFilterV1(), policy: { preset: 'important' } } },
                }))),
            },
        });
        await db.userKVStore.create({
            data: {
                accountId: owner.id,
                key: buildSessionFollowRulePhysicalKeyV1('rule-session'),
                version: 1,
                value: new TextEncoder().encode(JSON.stringify(SessionFollowRuleStoredRowV1Schema.parse({
                    version: 1,
                    receiver: { kind: 'session', sessionId: receiver.id },
                    inception: { createdAt: Date.now(), accountChangeCursor: 0 },
                    content: { t: 'plain', v: { v: 1, enabled: true, filter: normalizeSessionListFilterV1(), policy: { preset: 'important' } } },
                }))),
            },
        });

        // Warm SQLite read-snapshot client.
        await listAccountFollowRules({ accountId: owner.id, authentication });

        // 1. listAccountFollowRules without destinationSessionId:
        // BEFORE: 3 ORM queries (Account.findUnique + Account.findUnique + UserKVStore.findMany).
        // AFTER: 1 joined SQL query!
        const listed = await captureSqlTelemetry(() =>
            listAccountFollowRules({ accountId: owner.id, authentication }),
        );
        expect(listed.result.ok).toBe(true);
        if (listed.result.ok) {
            expect(listed.result.value.rules).toHaveLength(2);
        }
        expect(listed.summary?.ormCount).toBe(1);

        // 2. readAccountFollowRuleProjectionRowsInTx + resolveAccountFollowCandidateWhereInTx:
        // BEFORE: 2 SQL queries (1 joined Account+KV + 1 extra Account.findUniqueOrThrow for changesFloor).
        // AFTER: 1 SQL query (changesFloor comes from the joined Account row!).
        const candidateWhere = await captureSqlTelemetry(() => inReadSnapshot(async (tx) => {
            const rows = await readAccountFollowRuleProjectionRowsInTx(tx, { accountId: owner.id, authentication });
            return await resolveAccountFollowCandidateWhereInTx(tx, owner.id, rows);
        }));
        expect(candidateWhere.result).toBeDefined();
        expect(candidateWhere.summary?.ormCount).toBe(1);
    });

    it('reads the access of all offered lead Sessions together', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const child = await db.session.create({
            data: { accountId: owner.id, tag: `child-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
        });
        const lead = await db.session.create({
            data: { accountId: owner.id, tag: `lead-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
        });
        const alt = await db.session.create({
            data: { accountId: owner.id, tag: `alt-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
        });

        const attached = await setSessionManager({
            accountId: owner.id,
            sessionId: child.id,
            managerSessionId: lead.id,
            expectedManagerSessionId: null,
            authentication,
        });
        expect(attached.ok).toBe(true);

        // Warm SQLite read-snapshot client.
        await getSessionManagerOptions({
            accountId: owner.id,
            sessionId: child.id,
            candidateSessionIds: [lead.id, alt.id],
            authentication,
        });

        // The access of every offered Session is read together, so offering more of them costs no further statement.
        const measure = async (candidateSessionIds: readonly string[]) => {
            const measured = await captureSqlTelemetry(() => getSessionManagerOptions({
                accountId: owner.id, sessionId: child.id, candidateSessionIds, authentication,
            }));
            expect(measured.result).toMatchObject({ currentManagerSessionId: lead.id,
                candidates: candidateSessionIds.map(sessionId => ({ sessionId, allowed: true })) });
            const statements = measured.summary?.sqlFingerprints;
            if (!statements) throw new Error('Expected the statements of the measured read');
            return statements.filter(entry => entry.verb === 'SELECT').reduce((total, entry) => total + entry.count, 0);
        };
        const moreSessionIds = await Promise.all(Array.from({ length: 6 }, async () => (await db.session.create({
            data: { accountId: owner.id, tag: `more-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
        })).id));
        const forTwo = await measure([lead.id, alt.id]);
        expect(forTwo).toBeGreaterThan(0);
        expect(await measure([lead.id, alt.id, ...moreSessionIds])).toBe(forTwo);
    });
});
