import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { randomUUID, randomBytes } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { projectUsageSessionTimingV1 } from '@happier-dev/protocol/usage/usageWorkEvidence';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { registerAccountUsageRoutes } from '@/app/api/routes/account/registerAccountUsageRoutes';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { inReadSnapshot } from '@/storage/inTx';
import { readSessionStateEvidenceRowsInTx } from './readSessionStateEvidenceRows';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { encodeSessionOwnerMetadataEnvelopeV1, projectSessionOwnerCompatibilityViewV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

describe('Usage evidence component admission', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'usage-evidence-access-',
        initAuth: true, initEncrypt: true, env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } }); }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('selects one historical Session window for evidence demands that differ only in their output', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const prefix = owner.id + '-history-';
        const sessionCount = 3_044;
        const historyCount = 106_868;
        await db.session.createMany({ data: Array.from({ length: sessionCount }, (_, index) => ({
            id: prefix + index, tag: prefix + index, accountId: owner.id, encryptionMode: 'plain', originKind: 'session',
            metadata: JSON.stringify({ machineId: 'machine-' + index % 74 }),
            createdAt: new Date(index === 0 ? 250 : 10), updatedAt: new Date(10), lastActiveAt: new Date(10),
            usageTimingV1: { v: 1, metadata: { v: 1, minMs: null, maxMs: null }, agentState: { v: 1, minMs: null, maxMs: null } },
        })) });
        await db.$executeRaw`
            WITH RECURSIVE history(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM history WHERE n + 1 < ${historyCount})
            INSERT INTO "SessionMessage" ("id", "sessionId", "seq", "content", "createdAt", "updatedAt", "usageTimingV1")
            SELECT ${prefix} || 'message-' || n, ${prefix} || (1 + n % ${sessionCount - 1}), n + 1,
                '{"t":"plain","v":{}}', 10, 10, '{"v":1,"minMs":null,"maxMs":null}' FROM history
        `;
        const query = normalizeUsageQuery({ period: { startMs: 200, endMs: 400 },
            includeWorkEvidence: false, includeTranscriptEvidence: false });
        const requests = [
            { query },
            { query: { ...query, includeTranscriptEvidence: true } },
            { query: { ...query, period: { startMs: 251, endMs: 400 } } },
            { query, candidateSessionIds: [prefix + '1'] },
        ];
        let windowStatements = 0;
        const stop = observeSqliteRequests({ before(request) {
            if (request.action === 'queryRaw' && JSON.stringify(request.args).includes('terminalAt')) windowStatements++;
        } });
        try {
            await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
                const read = (demands: typeof requests) => app.inject({ method: 'POST', url: '/v2/usage/session-evidence',
                    headers: { 'x-test-user-id': owner.id, ...currentAccountStoredContentCompatibilityHeaders },
                    payload: { nowMs: 400, requests: demands } });
                const control = await read(requests.slice(1));
                expect(control.statusCode, control.body).toBe(200);
                const controlStatements = windowStatements;
                windowStatements = 0;
                const batch = await read(requests);
                expect(batch.statusCode, batch.body).toBe(200);
                expect(batch.json().requests.map((row: { sessionIds: string[] }) => row.sessionIds))
                    .toEqual([[prefix + '0'], [prefix + '0'], [], []]);
                expect(batch.json().results).toEqual(control.json().results);
                console.info(JSON.stringify({ boundary: 'evidence-window', historyCount, sessionCount,
                    controlStatements, batchStatements: windowStatements }));
                expect(controlStatements).toBe(3);
                expect(windowStatements, 'output-only differences must share the same historical window read').toBe(controlStatements);
            });
        } finally { stop(); }
    }, 120_000);

    it('selects only admitted changed Sessions when the candidate list exceeds SQLite bindings', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const foreign = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const make = (accountId: string, createdAt: number) => db.session.create({ data: { accountId,
            tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', originKind: 'session',
            createdAt: new Date(createdAt), updatedAt: new Date(createdAt), lastActiveAt: new Date(createdAt),
            usageTimingV1: { v: 1, metadata: { v: 1, minMs: null, maxMs: null }, agentState: { v: 1, minMs: null, maxMs: null } } } });
        const [inside, unrelated, outside, denied, shared] = await Promise.all([
            make(owner.id, 250), make(owner.id, 250), make(owner.id, 10), make(foreign.id, 250), make(foreign.id, 250),
        ]);
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: shared.id,
            accountId: owner.id, createdByAccountId: foreign.id, accessLevel: 'view' } });
        const absent = Array.from({ length: 1_200 }, () => randomUUID());
        const timingQueries: string[] = [];
        const stop = observeSqliteRequests({ before(request) {
            if (request.action !== 'queryRaw') return;
            const args = JSON.stringify(request.args);
            if (args.includes('terminalAt')) timingQueries.push(args);
        } });
        try { await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v2/usage/session-evidence',
                headers: { 'x-test-user-id': owner.id, ...currentAccountStoredContentCompatibilityHeaders },
                payload: { nowMs: 400, requests: [{ query: normalizeUsageQuery({ period: { startMs: 200, endMs: 400 },
                    includeWorkEvidence: false, includeTranscriptEvidence: false }),
                    candidateSessionIds: [inside.id, outside.id, ...absent, denied.id, shared.id, inside.id] }] } });
            const expected = [inside.id, shared.id].sort();
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json().requests[0].sessionIds.sort()).toEqual(expected);
            expect(response.json().results.map((row: { sessionId: string }) => row.sessionId).sort()).toEqual(expected);
            expect(timingQueries).toHaveLength(1);
            expect(timingQueries[0]).toContain(inside.id);
            expect(timingQueries[0]).toContain(outside.id);
            expect(timingQueries[0]).toContain(shared.id);
            expect(timingQueries[0]).not.toContain(denied.id);
            expect(timingQueries[0]).not.toContain(unrelated.id);
        }); } finally { stop(); }
    });

    it('reads the Session access headers once for plain and opaque evidence', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
        const sessions = await Promise.all(['plain', 'e2ee'].map(encryptionMode => db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), encryptionMode, metadata: '{}' },
        })));
        let headerReads = 0;
        const stop = observeSqliteRequests({ after(request, rows) {
            if (request.model === 'Session' && Array.isArray(rows) && rows.some(row =>
                row && typeof row === 'object' && 'latestTurnId' in row && 'currentStorageState' in row)) headerReads++;
        } });
        try {
            await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
                const response = await app.inject({ method: 'POST', url: '/v2/usage/session-evidence',
                    headers: { 'x-test-user-id': owner.id, ...currentAccountStoredContentCompatibilityHeaders },
                    payload: { nowMs: 400, requests: [{ query: normalizeUsageQuery({
                        period: { startMs: 200, endMs: 400 }, includeWorkEvidence: false,
                    }), sessionIds: sessions.map(row => row.id) }] } });
                expect(response.statusCode, response.body).toBe(200);
                const [plain, opaque] = response.json().results;
                expect(plain).toMatchObject({ sessionId: sessions[0].id, detail: { status: 200 }, turns: { status: 200 }, messagesComplete: true });
                expect(opaque).toMatchObject({ sessionId: sessions[1].id, detail: { status: 200 }, turns: { status: 200 },
                    messages: { status: 200 }, messagesComplete: true });
                expect(headerReads).toBe(1);
            });
        } finally { stop(); }
    });

    it('keeps an explicit foreign Session denied without projecting transcript evidence', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const requester = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}' } });
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v2/usage/session-evidence',
                headers: { 'x-test-user-id': requester.id, ...currentAccountStoredContentCompatibilityHeaders },
                payload: { nowMs: 400, requests: [{ query: normalizeUsageQuery({ period: { startMs: 200, endMs: 400 },
                    includeWorkEvidence: false }), sessionIds: [session.id] }] } });
            expect(response.statusCode).toBe(200);
            const row = response.json().results[0];
            expect(row.detail.status).toBe(404);
            expect(row).not.toHaveProperty('messages');
            expect(row).not.toHaveProperty('messageEvidence');
        });
    });
    it('retains opaque subjects whose hidden state may contain in-window permission or relationship facts', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(),
            createdAt: new Date(10), encryptionMode: 'e2ee', metadata: 'sealed-relationship', agentState: 'sealed-permission' } });
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v2/usage/session-evidence',
                headers: { 'x-test-user-id': owner.id, ...currentAccountStoredContentCompatibilityHeaders },
                payload: { nowMs: 400, requests: [{ query: normalizeUsageQuery({ period: { startMs: 200, endMs: 400 },
                    includeWorkEvidence: false }) }] } });
            expect(response.statusCode).toBe(200);
            expect(response.json().requests[0].sessionIds).toEqual([session.id]);
        });
    });
    it('retains encrypted owner facts independently of a plain Session content mode and Machine filter', async () => {
        const content = tweetnacl.box.keyPair();
        const owner = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(content.publicKey) } });
        const envelope = sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), ownerMetadata: { v: 1, workspace: { machineId: 'requested-machine' },
            history: { forkV1: { v: 1, parentSessionId: 'parent', parentCutoffSeqInclusive: 0, createdAtMs: 250, strategy: 'native' } } },
            material: { type: 'dataKey', machineKey: content.secretKey }, randomBytes });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(),
            createdAt: new Date(10), encryptionMode: 'plain', metadataLayoutVersion: 1,
            metadata: JSON.stringify({ v: 1 }), ownerMetadata: encodeSessionOwnerMetadataEnvelopeV1(envelope) } });
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const query = normalizeUsageQuery({ period: { startMs: 200, endMs: 400 }, machines: ['requested-machine'],
                includeWorkEvidence: false, includeTranscriptEvidence: false });
            const response = await app.inject({ method: 'POST', url: '/v2/usage/session-evidence',
                headers: { 'x-test-user-id': owner.id, ...currentAccountStoredContentCompatibilityHeaders },
                payload: { nowMs: 400, requests: [{ query }] } });
            expect(response.statusCode).toBe(200);
            expect(response.json().requests[0].sessionIds).toEqual([session.id]);
            expect(response.json().results[0].detail.status).toBe(200);
        });
    });

    it('reads permission leaves without transporting private arguments and keeps their canonical facts', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const state = (padding: string) => JSON.stringify({ completedRequests: { permission: { tool: 'Read',
            createdAt: 100, completedAt: 250, status: 'approved', turnId: 'permission-turn', arguments: { body: padding } } } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: JSON.stringify({ machineId: 'machine' }), agentState: state('small') } });
        await db.sessionTurn.create({ data: { sessionId: session.id, turnId: 'permission-turn', agentId: 'codex',
            status: 'completed', startedAt: 50, terminalAt: 300, updatedAt: 300 } });
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const read = () => app.inject({ method: 'POST', url: '/v2/usage/session-evidence',
                headers: { 'x-test-user-id': owner.id, ...currentAccountStoredContentCompatibilityHeaders },
                payload: { nowMs: 400, requests: [{ query: normalizeUsageQuery({ period: { startMs: 200, endMs: 400 },
                    includeWorkEvidence: false }), sessionIds: [session.id] }] } });
            const before = await read();
            expect(before.statusCode).toBe(200);
            expect(before.json().results[0].stateEvidence).toMatchObject({ permissions: [{ requestId: 'permission',
                requestedAtMs: 100, decidedAtMs: 250, toolId: 'Read' }], waits: [{ startMs: 100, endMs: 250, machineId: 'machine' }] });
            const storageRead = () => inReadSnapshot(tx => readSessionStateEvidenceRowsInTx(tx, owner.id, [{ id: session.id, privateState: true }]));
            const storedBefore = await storageRead();
            await db.session.update({ where: { id: session.id }, data: { agentState: state('private-permission-body'.repeat(100_000)), updatedAt: session.updatedAt } });
            const after = await read();
            expect(after.json()).toEqual(before.json());
            expect(after.rawPayload.byteLength).toBe(before.rawPayload.byteLength);
            expect(after.body).not.toContain('private-permission-body');
            expect(await storageRead()).toEqual(storedBefore);
            const storageJson = JSON.stringify(storedBefore, (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value);
            expect(storageJson).not.toContain('arguments');
            console.info(JSON.stringify({ phase: 'permission-padding-cost', projectedSqlRowJsonBytes: Buffer.byteLength(storageJson),
                responseBytes: before.rawPayload.byteLength, argumentPaddingBytes: Buffer.byteLength('private-permission-body'.repeat(100_000)) }));
            await db.session.update({ where: { id: session.id }, data: { updatedAt: session.updatedAt,
                agentState: JSON.stringify({ requests: { bad: { tool: 'Read', createdAt: 'invalid-requested-time' } } }) } });
            const malformed = await read();
            expect(malformed.json().results[0]).not.toHaveProperty('stateEvidence');
            expect(malformed.json().results[0].turns.status).toBe(200);
        });
    });
    it('selects layout-one relationship-only Sessions from their canonical owner partitions', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        // Producer timing selects relationship facts; recent unknown activity must not mask the predicate.
        const make = (document: object) => {
            const metadata = { v: 1, ...document };
            return db.session.create({ data: { accountId: owner.id, tag: randomUUID(),
                createdAt: new Date(10), updatedAt: new Date(10), lastActiveAt: new Date(10),
                encryptionMode: 'plain', metadataLayoutVersion: 1,
                usageTimingV1: projectUsageSessionTimingV1({ metadata: projectSessionOwnerCompatibilityViewV1({
                    sharedMetadata: { v: 1 }, ownerMetadata: metadata }), agentState: {} }),
                metadata: JSON.stringify({ v: 1 }), ownerMetadata: JSON.stringify({ t: 'plain', v: metadata }) } });
        };
        const fork = await make({ history: { forkV1: { v: 1, parentSessionId: 'parent', parentCutoffSeqInclusive: 0,
            createdAtMs: 250, strategy: 'native' } } });
        const replay = await make({ history: { replaySeedV1: { v: 1, sourceSessionId: 'source', sourceCutoffSeqInclusive: 0,
            createdAtMs: 250, seedText: 'private seed' } } });
        const handoff = await make({ handoff: { handoffV1: { v: 1, sourceMachineId: 'source', targetMachineId: 'target',
            agentId: 'codex', sessionStorageBefore: 'direct', sessionStorageAfter: 'persisted',
            transportStrategy: 'direct_peer', completedAtMs: 250 } } });
        await make({ history: { forkV1: { v: 1, parentSessionId: 'parent', parentCutoffSeqInclusive: 0,
            createdAtMs: 100, strategy: 'native' } } });
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v2/usage/session-evidence',
                headers: { 'x-test-user-id': owner.id, ...currentAccountStoredContentCompatibilityHeaders },
                payload: { nowMs: 400, requests: [{ query: normalizeUsageQuery({ period: { startMs: 200, endMs: 400 },
                    includeWorkEvidence: false }) }] } });
            expect(response.statusCode).toBe(200);
            expect(response.json().requests[0].sessionIds.sort()).toEqual([fork.id, replay.id, handoff.id].sort());
        });
    });

    it('tells a person the Session is shared with nothing about the computer in its owner document', async () => {
        const [owner, guest] = await Promise.all([0, 1].map(() =>
            db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } })));
        const actionConfirmationsV1 = { v: 1, requests: {}, completedRequests: { permission: { tool: 'Read',
            createdAt: 210, completedAt: 250, status: 'approved', turnId: 'turn' } } };
        const session = await db.session.create({ data: { accountId: owner!.id, tag: randomUUID(), encryptionMode: 'plain',
            originKind: 'session', createdAt: new Date(250), updatedAt: new Date(250), lastActiveAt: new Date(250), metadataLayoutVersion: 1,
            metadata: JSON.stringify({ v: 1, actionConfirmationsV1 }),
            ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1, workspace: { machineId: 'private-computer' } } }) } });
        await db.sessionTurn.create({ data: { sessionId: session.id, turnId: 'turn', agentId: 'codex',
            status: 'completed', startedAt: 200, terminalAt: 300, updatedAt: 300 } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id,
            accountId: guest!.id, createdByAccountId: owner!.id, accessLevel: 'view' } });
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const read = async (accountId: string, machine: string, candidates = {}, agents?: string[]) => {
                const response = await app.inject({ method: 'POST', url: '/v2/usage/session-evidence',
                    headers: { 'x-test-user-id': accountId, ...currentAccountStoredContentCompatibilityHeaders },
                    payload: { nowMs: 400, requests: [{ query: normalizeUsageQuery({ period: { startMs: 200, endMs: 400 },
                        ...(agents ? { agents } : { machines: [machine] }), includeWorkEvidence: false }), ...candidates }] } });
                expect(response.statusCode, response.body).toBe(200);
                return response;
            };
            for (const candidates of [{}, { candidateSessionIds: [session.id] }]) {
                const ids = async (accountId: string, machine: string) =>
                    (await read(accountId, machine, candidates)).json().requests[0].sessionIds;
                expect(await ids(owner!.id, 'private-computer')).toEqual([session.id]);
                expect(await ids(owner!.id, 'other-computer')).toEqual([]);
                expect(await ids(guest!.id, 'other-computer')).toEqual(await ids(guest!.id, 'private-computer'));
            }
            const waits = (response: Awaited<ReturnType<typeof read>>) => response.json().results[0].stateEvidence.waits;
            expect(waits(await read(owner!.id, 'private-computer'))).toMatchObject([{ startMs: 210, endMs: 250, machineId: 'private-computer' }]);
            const shared = await read(guest!.id, 'private-computer');
            expect(waits(shared)).toMatchObject([{ startMs: 210, endMs: 250, machineId: null }]);
            expect(shared.json().results[0]).not.toHaveProperty('ownerMetadata');
            expect(JSON.stringify(shared.json().results)).not.toContain('private-computer');

            // Whether the owner's document is encrypted doesn't show in what the Agent filter returns either.
            await db.session.update({ where: { id: session.id }, data: { ownerMetadata: JSON.stringify({ t: 'encrypted', c: 'opaque' }) } });
            for (const candidates of [{}, { candidateSessionIds: [session.id] }]) {
                expect((await read(guest!.id, '', candidates, ['claude'])).json().requests[0].sessionIds).toEqual([]);
                expect((await read(guest!.id, '', candidates, ['codex'])).json().requests[0].sessionIds).toEqual([session.id]);
            }
        });
    });

    it('retains admitted intervals when every requested message witness is malformed', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}' } });
        await db.sessionTurn.create({ data: { sessionId: session.id, turnId: 'busy', status: 'completed',
            startedAt: 200, terminalAt: 300, updatedAt: 300 } });
        await db.sessionMessage.create({ data: { sessionId: session.id, seq: 1, createdAt: new Date(250),
            content: { t: 'plain', v: { role: 'agent', content: { type: 'event', data: {
                type: 'context-compaction', phase: 'malformed-requested-phase' } } } } } });
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v2/usage/session-evidence',
                headers: { 'x-test-user-id': owner.id, ...currentAccountStoredContentCompatibilityHeaders },
                payload: { nowMs: 400, requests: [{ query: normalizeUsageQuery({ period: { startMs: 200, endMs: 400 },
                    includeWorkEvidence: false }) }] } });
            expect(response.statusCode).toBe(200);
            const row = response.json().results[0];
            expect(row.turns.status).toBe(200);
            expect(row.turns.body.turns[0].turnId).toBe('busy');
            expect(row.messageEvidence).toEqual({});
            expect(row.messagesComplete).toBe(false);
        });
    });

});
