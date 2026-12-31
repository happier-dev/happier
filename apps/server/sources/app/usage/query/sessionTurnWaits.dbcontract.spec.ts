import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import {
    createPlainSessionOwnerMetadataEnvelopeV1, encodeSessionOwnerMetadataEnvelopeV1,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { resolveUsageHowYouWork } from '@happier-dev/protocol/usage/resolveUsageHowYouWork';
import { createUsageWorkEvidencePackedDecoder, USAGE_WORK_EVIDENCE_PACKED_ACCEPT,
    UsageSessionEvidenceResponseSchema, type UsageSessionEvidenceResponse } from '@happier-dev/protocol/usage/usageSessionEvidence';
import { projectSessionUsageWorkEvidence } from '@happier-dev/protocol/usage/usageWorkEvidence';
import { registerAccountUsageRoutes } from '@/app/api/routes/account/registerAccountUsageRoutes';
import { readSessionTurns } from '@/app/api/routes/session/readSessionTurns';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { initializeSessionSystemRecordsProtocolV1Activation,
    resetSessionSystemRecordsProtocolV1ActivationForTests } from '@/app/session/systemRecords/sessionSystemRecordProtocolContract';
import { applySessionTurnMutation } from '@/app/session/sessionWriteService';
import { decryptDataKeyBase64, encryptDataKeyBase64 } from '../../../../../../packages/tests/src/testkit/rpcCrypto';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

describe('private Turn wait history in Usage', () => {
    let sqlite: LightSqliteHarness | undefined;
    beforeAll(async () => {
        if (process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            if (process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
                throw new Error('Requires the disposable PostgreSQL DB-contract owner');
            }
            initDbPostgres();
            await db.$connect();
        } else {
            sqlite = await createLightSqliteHarness({ tempDirPrefix: 'usage-turn-waits-', initAuth: false });
        }
        await expect(initializeSessionSystemRecordsProtocolV1Activation(db)).resolves.toBe(true);
    }, 120_000);
    afterAll(async () => {
        resetSessionSystemRecordsProtocolV1ActivationForTests();
        if (sqlite) await sqlite.close();
        else await shutdownDbClient();
    });

    it.each(['plain', 'e2ee'] as const)('keeps retired approvals and questions in %s Usage', async mode => {
        const createAccount = () => db.account.create({ data: { encryptionMode: mode,
            ...(mode === 'e2ee' ? createSignedAccountContentBinding() : { publicKey: randomUUID() }) } });
        const owner = await createAccount();
        const key = new Uint8Array(32).fill(81);
        const ownerMetadata = mode === 'plain' ? createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 })
            : sealSessionOwnerMetadataEnvelopeV1({
                writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
                ownerMetadata: { v: 1 }, material: { type: 'dataKey', machineKey: key }, randomBytes,
            });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(),
            encryptionMode: mode, metadataLayoutVersion: 1,
            metadata: mode === 'plain' ? JSON.stringify({ v: 1 }) : 'opaque',
            ownerMetadata: encodeSessionOwnerMetadataEnvelopeV1(ownerMetadata) } });
        const authentication = createPresentUserSessionAccessAuthentication();
        const mutate = (turnId: string, action: 'begin' | 'complete' | 'wait' | 'cancel', observedAt: number, usageWaits?: unknown) =>
            applySessionTurnMutation({ actorUserId: owner.id, authentication, mutation: {
                v: 1, sessionId: session.id, turnId, action, observedAt,
                mutationId: `${session.id}:${turnId}:${action}:${observedAt}`,
                ...(action === 'cancel' ? { reason: 'explicit_stop' } : {}),
                ...(usageWaits === undefined ? {} : { usageWaits }),
            } });
        const approval = { requestId: 'approval-1', kind: 'permission', requestedAt: 120, decidedAt: 180 };
        const question = { requestId: 'question-2', kind: 'user_action', requestedAt: 220, decidedAt: 270 };
        for (const [id, at, waits] of [
            ['approval', 100, [approval]], ['question', 200, [question]], ['none', 300, []], ['legacy', 400, undefined],
        ] as const) {
            expect(await mutate(id, 'begin', at)).toMatchObject({ ok: true, didApply: true });
            expect(await mutate(id, id === 'question' ? 'wait' : 'complete', at + 100, waits)).toMatchObject({ ok: true, didApply: true });
        }
        expect(await mutate('approval', 'complete', 200, [approval])).toMatchObject({ ok: true, didApply: false });
        expect(await mutate('approval', 'complete', 520)).toMatchObject({ ok: true, didApply: false });
        expect(await mutate('question', 'cancel', 540)).toMatchObject({ ok: true, didApply: true });
        const rows = await db.sessionTurn.findMany({ where: { sessionId: session.id }, orderBy: { startedAt: 'asc' } });
        expect(rows.map(row => row.usageWaitsJson)).toEqual([
            JSON.stringify([approval]), JSON.stringify([question]), '[]', null,
        ]);

        const recipient = await createAccount();
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id,
            accountId: recipient.id, accessLevel: 'view', createdByAccountId: owner.id } });
        const agentState = { completedRequests: { [question.requestId]: {
            tool: 'private-tool', kind: 'user_action', turnId: 'question', status: 'approved', createdAt: 220, completedAt: 270,
        } } };
        await db.session.update({ where: { id: session.id }, data: {
            agentState: mode === 'plain' ? JSON.stringify(agentState) : encryptDataKeyBase64(agentState, key),
            agentStateVersion: 1,
        } });
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const read = async (userId: string, readWorkFacts = false) => {
                const response = await app.inject({ method: 'POST', url: '/v2/usage/session-evidence',
                    headers: { 'x-test-user-id': userId, ...currentAccountStoredContentCompatibilityHeaders,
                        ...(readWorkFacts ? { accept: USAGE_WORK_EVIDENCE_PACKED_ACCEPT } : {}) },
                    payload: { nowMs: 600, ...(readWorkFacts ? { readWorkFacts: true } : {}), requests: [{ sessionIds: [session.id],
                        query: normalizeUsageQuery({ period: { startMs: 0, endMs: 600 },
                            includeSessionEvidence: true, includeWorkEvidence: true }) }] } });
                expect(response.statusCode).toBe(200);
                if (!readWorkFacts) return UsageSessionEvidenceResponseSchema.parse(response.json()).results[0];
                const rows: UsageSessionEvidenceResponse['results'] = [];
                const decoder = createUsageWorkEvidencePackedDecoder({ onRequests() {}, onResult: row => rows.push(row) });
                decoder.write(response.rawPayload);
                decoder.finish();
                return rows[0];
            };
            const result = await read(owner.id);
            expect(result?.turns?.status).toBe(200);
            if (result?.turns?.status !== 200 || result.detail?.status !== 200) throw new Error('Missing Usage detail');
            expect(result.turns.body.turns.map(turn => [turn.turnId, turn.usageWaits])).toEqual(expect.arrayContaining([
                ['approval', [approval]], ['question', [question]], ['none', []], ['legacy', undefined],
            ]));
            const wireState = result.detail.body.session.agentState;
            const openedState = mode === 'e2ee' && typeof wireState === 'string' ? decryptDataKeyBase64(wireState, key) : null;
            if (mode === 'e2ee') expect(openedState).toEqual(agentState);
            else expect(result.stateEvidence?.permissions.map(row => row.requestId)).toEqual([question.requestId]);
            const evidence = projectSessionUsageWorkEvidence({ id: session.id, metadata: null, agentState: openedState,
                stateEvidence: result.stateEvidence, sessionTurns: result.turns.body });
            expect(evidence.permissions?.map(row => row.requestId).sort()).toEqual(['approval-1', 'question-2']);
            expect(evidence.facts?.filter(row => row.kind.endsWith('_wait')).map(row =>
                [row.kind, row.startMs, row.endMs]).sort()).toEqual([
                ['permission_wait', 120, 180], ['user_wait', 220, 270],
            ]);
            expect(evidence.status).toBe('partial');
            const usage = resolveUsageHowYouWork({
                detail: evidence, period: { startMs: 0, endMs: 600 }, timeZoneOffsetMinutes: 0, nowMs: 600,
            });
            expect(usage.intervals?.elapsedWaitMs).toBe(110);
            expect(usage.permissions).toMatchObject({ requestCount: 2, pairedDecisionCount: 2, decisionLatencyMs: 110 });
            const compact = await read(owner.id, true);
            expect(compact?.turns).toMatchObject({
                status: 200, body: { turns: expect.arrayContaining([expect.objectContaining({ usageWaits: [approval] })]) },
            });
            for (const compactRecipient of [false, true]) {
                const shared = await read(recipient.id, compactRecipient);
                expect(shared?.turns?.status).toBe(200);
                expect(JSON.stringify(shared)).not.toContain('usageWaits');
                expect(JSON.stringify(shared)).not.toContain(approval.requestId);
            }
        });
        const readTranscriptTurns = (userId: string) => readSessionTurns({ userId, authentication, sessionId: session.id });
        const exactTurn = await readSessionTurns({ userId: owner.id, authentication, sessionId: session.id, turnIds: ['approval'] });
        for (const transcript of [exactTurn, await readTranscriptTurns(owner.id)]) {
            expect(transcript).toMatchObject({ status: 200, body: { turns: expect.arrayContaining([
                expect.objectContaining({ turnId: 'approval', workedDurationMs: 40 }),
            ]) } });
            expect(JSON.stringify(transcript)).not.toContain('approval-1');
        }
        const sharedTranscript = await readTranscriptTurns(recipient.id);
        expect(sharedTranscript.status).toBe(200);
        expect(JSON.stringify(sharedTranscript)).not.toContain('workedDurationMs');
    });
});
