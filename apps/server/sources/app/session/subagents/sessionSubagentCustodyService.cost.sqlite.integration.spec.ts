import { randomUUID } from 'node:crypto';
import {
    createSessionSubagentCustodyKeyV1,
    createSessionSubagentCustodyPlainContentFingerprintV1,
    type SessionSubagentCustodyScopeV1,
} from '@happier-dev/protocol';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db } from '@/storage/db';
import { createEnvPatcher } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import {
    listSessionSubagentCustody,
    mutateSessionSubagentCustody,
} from './sessionSubagentCustodyService';

const authentication = createPresentUserSessionAccessAuthentication();

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('sessionSubagentCustodyService SQL cost contract (SQLite integration)', () => {
    let harness: LightSqliteHarness;
    const storagePolicyEnv = createEnvPatcher(['HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY']);

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-subagent-custody-cost-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            env: { HAPPIER_SQLITE_CONNECTION_LIMIT: '2' },
        });
    }, 120_000);

    beforeEach(async () => {
        harness.resetEnv();
        storagePolicyEnv.restore();
        storagePolicyEnv.set('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        await db.account.deleteMany();
    });

    afterAll(async () => {
        storagePolicyEnv.restore();
        await harness.close();
    });

    function custodyScope(): SessionSubagentCustodyScopeV1 {
        return {
            pluginId: 'acme.agent',
            contributionId: 'assistant',
            sourceCustody: { kind: 'managed', immutableGenerationId: `gen-${randomUUID()}`, installSource: 'npm' },
        };
    }

    function buildMutation(
        sessionId: string,
        scope: SessionSubagentCustodyScopeV1,
        overrides: Partial<Parameters<typeof mutateSessionSubagentCustody>[0]['request']> = {},
    ) {
        const content = overrides.content ?? { t: 'plain' as const, v: { step: 'working', payload: 'x'.repeat(256) } };
        return {
            operationId: `op-${randomUUID()}`,
            scope,
            custodyKey: createSessionSubagentCustodyKeyV1({ ...scope, sessionId }),
            subagentId: `subagent-${randomUUID()}`,
            groupId: 'workers',
            expectedRevision: null,
            status: 'running' as const,
            contentFingerprint: content.t === 'plain'
                ? createSessionSubagentCustodyPlainContentFingerprintV1(content.v)
                : `hmac-sha256:${'a'.repeat(64)}` as const,
            content,
            ...overrides,
        };
    }

    it('eliminates redundant subset COUNTs on create, post-update reread on update, and prune scan on live replay', async () => {
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` } });
        const session = await db.session.create({
            data: { accountId: account.id, tag: `tag-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
        });
        const scope = custodyScope();
        const createReq = buildMutation(session.id, scope);

        // 1. Create: 1 aggregate receipt COUNT (not 2) and 1 aggregate record COUNT (not 2).
        const createCaptured = await captureSqlTelemetry(() =>
            mutateSessionSubagentCustody({
                actorUserId: account.id,
                authentication,
                sessionId: session.id,
                request: createReq,
            }),
        );
        expect(createCaptured.result).toMatchObject({ ok: true, replayed: false, record: { revision: 0 } });
        const createSummary = createCaptured.summary!;
        // Existing lookup + 1 aggregate count (eliminating redundant custodyKey subset count).
        expect(countTableVerb(createSummary, 'SELECT', 'SessionSubagentCustody')).toBeLessThanOrEqual(2);
        // Existing receipt + prune candidate check + 1 aggregate receipt count (eliminating redundant custodyKey subset count).
        expect(countTableVerb(createSummary, 'SELECT', 'SessionSubagentCustodyReceipt')).toBeLessThanOrEqual(3);

        // 2. Live idempotent replay: skips pruneExpiredReceipts scan completely (1 receipt SELECT, 0 DELETEs).
        const replayCaptured = await captureSqlTelemetry(() =>
            mutateSessionSubagentCustody({
                actorUserId: account.id,
                authentication,
                sessionId: session.id,
                request: createReq,
            }),
        );
        expect(replayCaptured.result).toMatchObject({ ok: true, replayed: true, record: { revision: 0 } });
        const replaySummary = replayCaptured.summary!;
        expect(countTableVerb(replaySummary, 'SELECT', 'SessionSubagentCustodyReceipt')).toBe(1);
        expect(countTableVerb(replaySummary, 'DELETE', 'SessionSubagentCustodyReceipt')).toBe(0);

        // 3. Update: eliminates redundant receipt subset COUNT AND post-update findUnique reread.
        const updateReq = buildMutation(session.id, scope, {
            subagentId: createReq.subagentId,
            expectedRevision: 0,
            status: 'completed',
        });
        const updateCaptured = await captureSqlTelemetry(() =>
            mutateSessionSubagentCustody({
                actorUserId: account.id,
                authentication,
                sessionId: session.id,
                request: updateReq,
            }),
        );
        expect(updateCaptured.result).toMatchObject({
            ok: true,
            replayed: false,
            record: { subagentId: createReq.subagentId, revision: 1, status: 'completed' },
        });
        const updateSummary = updateCaptured.summary!;
        // Only the initial existing lookup SELECT — zero post-update findUnique reread.
        expect(countTableVerb(updateSummary, 'SELECT', 'SessionSubagentCustody')).toBe(1);
        expect(countTableVerb(updateSummary, 'SELECT', 'SessionSubagentCustodyReceipt')).toBeLessThanOrEqual(3);

        // Verify persisted row matches returned updatedAt/revision.
        if (!updateCaptured.result.ok) throw new Error('Expected ok update');
        const persisted = await db.sessionSubagentCustody.findFirstOrThrow({
            where: { sessionId: session.id, subagentId: createReq.subagentId },
        });
        expect(persisted.revision).toBe(1);
        expect(persisted.status).toBe('completed');
        expect(persisted.updatedAt.getTime()).toBe(updateCaptured.result.record.updatedAt);

        // 4. List returns exact public projection in 1 custody SELECT without fetching content blobs.
        const listCaptured = await captureSqlTelemetry(() =>
            listSessionSubagentCustody({
                actorUserId: account.id,
                authentication,
                sessionId: session.id,
                query: {
                    pluginId: scope.pluginId,
                    contributionId: scope.contributionId,
                    sourceCustody: scope.sourceCustody,
                    custodyKey: createReq.custodyKey,
                },
            }),
        );
        expect(listCaptured.result).toMatchObject({
            ok: true,
            records: [{ subagentId: createReq.subagentId, groupId: 'workers', status: 'completed', revision: 1 }],
        });
        expect(countTableVerb(listCaptured.summary!, 'SELECT', 'SessionSubagentCustody')).toBe(1);
    });
});
