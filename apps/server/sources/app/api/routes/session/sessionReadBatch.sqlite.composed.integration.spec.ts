import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SESSION_LIST_PAGE_MAX_LIMIT } from '@happier-dev/protocol/sessions/listing/query';
import { V2SessionListResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { SessionReadBatchResponseV1Schema, SessionWorkTimelinePageV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { deriveSessionFollowOriginalOccurrenceKeyV1, SessionFollowInputV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { deriveSessionMessageReplyReturnLocalIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { buildHappierWorkTimeline } from '@happier-dev/plugin-ui/presentation';
import { deriveAgentActivityEntries, NO_SESSION_AGENT_ACTIVITY_ATTENTION, toLocalAgentActivityEntry } from '@happier-dev/session-core/transcript';
import { createPlainSessionOwnerMetadataEnvelopeV1, encodeSessionOwnerMetadataEnvelopeV1,
    projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { db } from '@/storage/db';
import { SqliteDriverAdapterFactory } from '@/storage/sqliteDriverAdapter';
import { auth } from '@/app/auth/auth';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createMaterializedEphemeralRunnerFixture } from '@/app/ephemeralRunner/materializedRunner.testkit';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { setSessionManager } from '@/app/session/follow/sessionManagerService';
import { registerSessionCreateOrLoadRoute } from './registerSessionCreateOrLoadRoute';
import { registerSessionDeleteRoute } from './registerSessionDeleteRoute';
import { registerSessionListingRoutes } from './registerSessionListingRoutes';
import { registerSessionReadBatchRoute } from './registerSessionReadBatchRoute';
import { encodeBase64 } from '../../../../../../ui/sources/encryption/base64';
import { Encryption } from '../../../../../../ui/sources/sync/encryption/encryption';
import { createFakeCryptoWorker } from '../../../../../../ui/sources/sync/encryption/nativeCryptoWorker/fakeCryptoWorker';
import { createSessionReadBatchHttpBoundary } from '../../../../../../ui/sources/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createDeferred } from '../../../../../../ui/sources/dev/testkit/hooks/createDeferred';
import { createDataKeyAccountEncryptionCurrentnessFixture } from '../../../../../../ui/sources/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createCapturedServerReadTransport } from '../../../../../../ui/sources/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { fetchAndApplySessionById } from '../../../../../../ui/sources/sync/engine/sessions/sessionById';
import { createSessionReadObservation, reconcileSessionSnapshotMembership } from '../../../../../../ui/sources/sync/engine/sessions/snapshotMembership';
import { readSessionWorkTimelineHistory } from '../../../../../../ui/sources/sync/domains/session/listing/workTimelineHistory';
import { projectSessionWorkTimeline } from '../../../../../../ui/sources/components/sessions/work/workTimelineProducer';
import { projectWork } from '../../../../../../ui/sources/components/sessions/work/workProjection';
import { deriveExecutionRunSubagents } from '../../../../../../ui/sources/sync/domains/session/subagents/executionRuns/deriveExecutionRunSubagents';

describe('Session batch observation → held UI read → list omission (SQLite)', () => {
    let harness: LightSqliteHarness;
    let measure: { calls: number; rows: number; turnRows: number } | undefined;
    const connect = SqliteDriverAdapterFactory.prototype.connect;
    beforeAll(async () => {
        vi.spyOn(SqliteDriverAdapterFactory.prototype, 'connect').mockImplementation(async function (this: SqliteDriverAdapterFactory) {
            const adapter = await connect.call(this);
            const startTransaction = adapter.startTransaction.bind(adapter);
            adapter.startTransaction = async (...args) => {
                const transaction = await startTransaction(...args);
                const queryRaw = transaction.queryRaw.bind(transaction);
                transaction.queryRaw = async query => {
                    const result = await queryRaw(query);
                    if (measure) {
                        measure.calls++;
                        measure.rows += result.rows.length;
                        if (/FROM .*["`]SessionTurn["`]/.test(query.sql)) measure.turnRows += result.rows.length;
                    }
                    return result;
                };
                return transaction;
            };
            return adapter;
        });
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-session-batch-membership-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    }, 120_000);
    afterAll(async () => {
        await harness?.close();
        vi.restoreAllMocks();
    });

    it.each(['plain', 'e2ee'] as const)('distinguishes Happier notices from helper messages on a %s Timeline', async mode => {
        const keys = tweetnacl.box.keyPair();
        const owner = await db.account.create({ data: {
            encryptionMode: mode,
            ...(mode === 'e2ee' ? createSignedAccountContentBinding(keys.publicKey) : {}),
        } });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' };
        const lead = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), encryptionMode: mode, metadata: '{}' } });
        const helper = await db.session.create({ data: {
            accountId: owner.id, tag: randomUUID(), encryptionMode: mode, metadata: '{}', originSessionId: lead.id,
        } });
        await db.sessionTurn.create({ data: { sessionId: helper.id, turnId: 'stopped', status: 'cancelled',
            startedAt: 1n, updatedAt: 2n, terminalAt: 2n } });
        const kinds = ['helper_quiet', 'failed_or_stopped', 'message', 'update_posted', 'ask'] as const;
        const messages = await Promise.all(kinds.map(async (kind, seq) => {
            const followDeliveryV1 = SessionFollowInputV1Schema.parse(kind === 'ask' ? {
                v: 1, delivery: 'wake', original: { sourceSessionId: helper.id,
                    sourceRequests: { agentStateVersion: 4, requests: [{ requestId: 'question', createdAt: 3 }] },
                },
                requestEvents: [{ requestId: 'question', event: { kind: 'needs_you', type: 'decision', handling: 'manager' } }],
            } : {
                v: 1, delivery: 'wake', event: { kind }, original: { sourceSessionId: helper.id,
                    ...(kind === 'failed_or_stopped' ? { sourceTurn: { id: 'stopped', status: 'cancelled' } }
                        : { sourceMessage: { localId: kind, seq: seq + 1 } }),
                },
            });
            return db.sessionMessage.create({ data: { sessionId: lead.id, seq: seq + 1, messageRole: 'user',
                content: mode === 'e2ee' ? { t: 'encrypted', c: 'opaque-timeline-fixture' }
                    : { t: 'plain', v: { role: 'user', text: 'opaque-timeline-fixture' } },
                acceptedFollowOriginalKey: deriveSessionFollowOriginalOccurrenceKeyV1(followDeliveryV1.original),
                inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine', followDeliveryV1 },
            } });
        }));
        await withAuthenticatedTestApp(registerSessionReadBatchRoute, async app => {
            const requests: string[] = [];
            const readTransport = createCapturedServerReadTransport({ serverId: `composed-${owner.id}`, credentials: { token }, prepared: {
                endpointUrl: 'https://work-timeline.test', generation: 1,
                request: async (path, _init, _options, consume) => {
                    requests.push(path);
                    const response = await app.inject({ method: 'GET', url: path, headers });
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.body).not.toContain('opaque-timeline-fixture');
                    return consume(new Response(response.body, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } }));
                },
            } });
            expect(await readSessionWorkTimelineHistory({ sessionId: lead.id, active: false, readTransport })).toBeNull();
            expect(requests).toEqual([]);
            const history = await readSessionWorkTimelineHistory({ sessionId: lead.id, active: true, readTransport });
            if (history?.kind !== 'ready') throw new Error(JSON.stringify(history));
            const work = projectWork({ sessionId: lead.id, reportSessions: [], agentEntries: [], workflowHeadlineRuns: [], managedRuns: [],
                ownTriggerRunIds: new Set(), describeAgentStatus: () => '', describeProgress: () => '' });
            const timeline = projectSessionWorkTimeline({ active: true, history, projection: work,
                lead: { key: `session:${lead.id}`, title: 'Lead', agentId: null, startedAtMs: null } })!;
            const exchangeFor = (index: number) => history.pages.flatMap(({ exchanges }) => exchanges)
                .find(exchange => exchange.kind === 'delivered' && exchange.recipient.messageId === messages[index]?.id);
            const eventFor = (index: number) => timeline.events.find(event => event.key.endsWith(`:${messages[index]?.id}`));
            expect(exchangeFor(2)).toMatchObject({ senderSessionId: helper.id, returned: false });
            expect(eventFor(2)).toMatchObject({ kind: 'exchange', senderKey: `session:${helper.id}` });
            expect(eventFor(2)).not.toHaveProperty('messageKind');
            expect(eventFor(3)).toMatchObject({ kind: 'exchange', senderKey: `session:${helper.id}`, messageKind: 'report' });
            expect(eventFor(4)).toMatchObject({ kind: 'exchange', senderKey: `session:${helper.id}`, messageKind: 'ask' });
            expect.soft(exchangeFor(0)).toMatchObject({ notice: 'helper_quiet' });
            expect.soft(exchangeFor(1)).toMatchObject({ notice: 'failed_or_stopped' });
            expect.soft(eventFor(0)).toMatchObject({ kind: 'notice', branchKey: `session:${helper.id}`, about: 'quiet' });
            expect(eventFor(1)).toMatchObject({ kind: 'notice', branchKey: `session:${helper.id}`, about: 'stopped' });
        }, { authentication: 'real' });
    });

    it('uses the readable attempt agent for a Background Run in each lead Timeline', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        await withAuthenticatedTestApp(registerSessionReadBatchRoute, async app => {
            for (const agentId of ['claude', 'codex'] as const) {
                const lead = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
                const readTransport = createCapturedServerReadTransport({ serverId: `composed-${owner.id}`, credentials: { token }, prepared: {
                    endpointUrl: 'https://work-timeline.test', generation: 1,
                    request: async (path, _init, _options, consume) => {
                        const response = await app.inject({ method: 'GET', url: path, headers: { authorization: `Bearer ${token}` } });
                        expect(response.statusCode, response.body).toBe(200);
                        return consume(new Response(response.body, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } }));
                    },
                } });
                const history = await readSessionWorkTimelineHistory({ sessionId: lead.id, active: true, readTransport });
                if (history?.kind !== 'ready') throw new Error(JSON.stringify(history));
                const runId = `attempt-${agentId}`;
                const local = deriveExecutionRunSubagents({ messages: [], activeExecutionRuns: [
                    { runId, status: 'succeeded', startedAtMs: 1, finishedAtMs: 2, backendTarget: { kind: 'builtInAgent', agentId },
                        launchOrigin: { kind: 'session', sessionId: lead.id }, intent: 'delegate', runClass: 'bounded' },
                    { runId: `unknown-${agentId}`, status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
                        launchOrigin: { kind: 'session', sessionId: lead.id }, intent: 'delegate', runClass: 'bounded' },
                ] }).map(subagent => toLocalAgentActivityEntry({ subagent, attentionKinds: NO_SESSION_AGENT_ACTIVITY_ATTENTION }));
                const { entries } = deriveAgentActivityEntries({ headline: null, local });
                const work = projectWork({ sessionId: lead.id, reportSessions: [], agentEntries: entries, workflowHeadlineRuns: [], managedRuns: [],
                    ownTriggerRunIds: new Set(), describeAgentStatus: () => '', describeProgress: () => '' });
                const timeline = projectSessionWorkTimeline({ active: true, history, projection: work,
                    lead: { key: `session:${lead.id}`, title: 'Lead', agentId: null, startedAtMs: null } })!;
                expect(timeline.branches.find(branch => branch.key === `agent:execution_run:unknown-${agentId}`)).toMatchObject({
                    agentId: null, end: { kind: 'ended', atMs: 2 },
                });
                expect.soft(timeline.branches.find(branch => branch.key === `agent:execution_run:${runId}`)).toMatchObject({
                    agentId, starterKey: `session:${lead.id}`, end: { kind: 'ended', atMs: 2 },
                });
            }
        }, { authentication: 'real' });
    });

    it('measures SQL calls and rows across two Timeline pages at three crew sizes', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        await withAuthenticatedTestApp(registerSessionReadBatchRoute, async app => {
            for (const helpers of [2, 20, 475]) {
                const leadId = `timeline-cost-${helpers}-0000`;
                const helperIds = Array.from({ length: helpers }, (_, index) =>
                    `timeline-cost-${helpers}-${String(index + 1).padStart(4, '0')}`);
                const row = { accountId: owner.id, metadata: '{}', encryptionMode: 'plain' as const };
                await db.session.create({ data: { ...row, id: leadId, tag: leadId } });
                for (let begin = 0; begin < helpers; begin += 100) {
                    const chunk = helperIds.slice(begin, begin + 100);
                    await db.session.createMany({ data: chunk.map(id => ({ ...row, id, tag: id, originSessionId: leadId })) });
                    await db.sessionTurn.createMany({ data: chunk.map(sessionId => ({ sessionId,
                        turnId: 'done', status: 'completed', startedAt: 1n, updatedAt: 2n, terminalAt: 2n,
                    })) });
                    await db.sessionMessage.createMany({ data: chunk.map((sessionId, index) => {
                        const followDeliveryV1 = SessionFollowInputV1Schema.parse({ v: 1, delivery: 'wake',
                            event: { kind: 'finished' }, original: { sourceSessionId: helperIds[(begin + index + 1) % helpers]!, sourceTurn: { id: 'done', status: 'completed' } } });
                        return { sessionId, seq: 1, messageRole: 'user', content: { t: 'plain', v: { role: 'user', text: 'fixture' } },
                            acceptedFollowOriginalKey: deriveSessionFollowOriginalOccurrenceKeyV1(followDeliveryV1.original),
                            inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine', followDeliveryV1 },
                        };
                    }) });
                }
                let after: string | null = null;
                for (const page of [1, 2]) {
                    const count = { calls: 0, rows: 0, turnRows: 0 };
                    measure = count;
                    const response = await app.inject({ method: 'GET', headers: { 'x-test-user-id': owner.id },
                        url: `/v2/sessions/${leadId}/work-timeline?limit=2${after ? `&after=${encodeURIComponent(after)}` : ''}` })
                        .finally(() => { measure = undefined; });
                    expect(response.statusCode, response.body).toBe(200);
                    const result = SessionWorkTimelinePageV1Schema.parse(response.json());
                    expect(result.members.map(member => member.sessionId)).toEqual(page === 1 ? [leadId, helperIds[0]]
                        : helperIds.slice(1, 3));
                    after = result.nextCursor;
                    expect(count.calls).toBeGreaterThan(0);
                    console.info('timeline-sql', JSON.stringify({ helpers, page, ...count }));
                    const helpersOnPage = result.members.filter(member => member.sessionId !== leadId).length;
                    expect(result.exchanges).toHaveLength(helpersOnPage);
                    expect.soft(count.turnRows, `turn rows for ${helpers} helpers on page ${page}`).toBe(helpersOnPage * 2);
                }
            }
        });
    });

    it('reopens the historical Work Timeline through two authenticated Home pages', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${token}` };
        const create = (accountId: string, createdAt: number, originSessionId?: string, id?: string) => db.session.create({ data: {
            id, accountId, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', originSessionId, createdAt: new Date(createdAt),
        } });
        const lead = await create(owner.id, 0);
        const helper = await create(owner.id, 1, lead.id);
        const nested = await create(owner.id, 2, helper.id);
        const hidden = await create(outsider.id, 3, lead.id);
        // Siblings with an identical recorded start are deliberately folded by the drawing.
        const siblings = await Promise.all(Array.from({ length: SESSION_LIST_PAGE_MAX_LIMIT }, (_, index) => create(owner.id, index + 4, lead.id)));
        const [replacement, silent] = siblings;
        const outsideHelper = await create(owner.id, 0, undefined, `000-${owner.id}`);
        const receiverOnLastPage = [...siblings].sort((a, b) => a.id < b.id ? -1 : 1).at(-1)!;
        const authentication = { env: process.env, authority: 'present_user', authenticationEvidence: undefined } as const;
        const manager = (managerSessionId: string, expectedManagerSessionId: string | null) => setSessionManager({
            accountId: owner.id, authentication, sessionId: helper.id, managerSessionId, expectedManagerSessionId,
        });
        expect(await manager(lead.id, null)).toMatchObject({ ok: true, managerSessionId: lead.id });
        const stamp = (sessionId: string, turnId: string, status: string, startedAt: bigint) => db.sessionTurn.create({
            data: { sessionId, turnId, status, startedAt, updatedAt: startedAt + 1n, terminalAt: startedAt + 1n,
                initiator: 'agent_session', agentId: 'codex' },
        });
        await stamp(helper.id, 'first', 'completed', 10n);
        await stamp(helper.id, 'second', 'completed', 20n);
        await stamp(hidden.id, 'hidden-turn', 'completed', 22n);
        await stamp(outsideHelper.id, 'outside-turn', 'completed', 24n);
        await stamp(silent!.id, 'no-result', 'failed', 30n);
        await db.session.update({ where: { id: silent!.id }, data: { archivedAt: new Date(35) } });
        await db.usageEvent.createMany({ data: [
            { accountId: owner.id, sessionId: helper.id, turnId: 'first', agentId: 'codex',
                modelId: 'model-a', observedAt: new Date(11), scope: 'turn_delta', source: 'runtime' },
            { accountId: owner.id, sessionId: helper.id, turnId: 'second', agentId: 'team_credential_broker',
                modelId: 'broker-request-model', observedAt: new Date(19), scope: 'turn_delta', source: 'team_credential_admission' },
            { accountId: owner.id, sessionId: helper.id, turnId: 'second', agentId: 'codex',
                modelId: 'model-b', observedAt: new Date(21), scope: 'turn_delta', source: 'runtime' },
            { accountId: outsider.id, sessionId: helper.id, turnId: 'second', agentId: 'codex',
                modelId: 'other-account-model', observedAt: new Date(23), scope: 'turn_delta', source: 'runtime' },
        ] });
        const notice = async (sourceSessionId: string, turnId: string, receiverId: string, seq: number) => {
            const followDeliveryV1 = SessionFollowInputV1Schema.parse({ v: 1, delivery: 'wake',
                original: { sourceSessionId, sourceTurn: { id: turnId, status: 'completed' } }, event: { kind: 'finished' } });
            return db.sessionMessage.create({ data: { sessionId: receiverId, seq, createdAt: new Date(100 + seq), messageRole: 'user',
                content: { t: 'plain', v: { role: 'user', text: 'do not select transcript text' } },
                acceptedFollowOriginalKey: deriveSessionFollowOriginalOccurrenceKeyV1(followDeliveryV1.original),
                inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine', followDeliveryV1 },
            } });
        };
        const previous = await notice(helper.id, 'first', lead.id, 1);
        const outsideNotice = await notice(outsideHelper.id, 'outside-turn', receiverOnLastPage.id, 5);
        await notice(hidden.id, 'hidden-turn', lead.id, 2);
        expect(await manager(replacement!.id, lead.id)).toMatchObject({ ok: true, managerSessionId: replacement!.id });
        const incomingId = 'returned-request';
        const returnedLocalId = deriveSessionMessageReplyReturnLocalIdV1({ sessionId: helper.id, localId: incomingId, acceptedTurnId: 'second' });
        const result = await db.sessionMessage.create({ data: { sessionId: helper.id, seq: 2, messageRole: 'agent',
            content: { t: 'plain', v: { role: 'agent', text: 'result body stays in chat' } } } });
        await db.sessionMessage.create({ data: { sessionId: helper.id, seq: 1, localId: incomingId, messageRole: 'user',
            content: { t: 'plain', v: { role: 'user', text: 'body stays in chat' } },
            replySourceSessionId: replacement!.id, replySourceTurnId: 'receive', replyDisposition: 'returned',
            replyProgress: { v: 1, mode: 'return', disposition: 'returned', acceptedTurnId: 'second', returnedInputLocalId: returnedLocalId,
                sourceSession: { sourceSessionId: replacement!.id, sourceTurnId: 'receive', via: 'action' },
                outcome: { kind: 'answer', result: { sessionId: helper.id, messageId: result.id } } },
        } });
        const returned = await db.sessionMessage.create({ data: {
            sessionId: replacement!.id, seq: 1, localId: returnedLocalId, messageRole: 'user', createdAt: new Date(200),
            content: { t: 'plain', v: { role: 'user', text: 'exact returned body stays in chat' } },
            autonomousExchangeCause: 'returned_answer', inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' },
        } });
        await db.sessionMessage.create({ data: { sessionId: lead.id, seq: 3, messageRole: 'user', acceptedTurnId: 'person',
            content: { t: 'plain', v: { role: 'user', text: 'person input stays in chat' } },
            inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', sessionRelationship: 'owner',
                actorAccountId: owner.id, verifiedPresentUser: true },
        } });
        const wroteToHelper = SessionFollowInputV1Schema.parse({ v: 1, delivery: 'next_turn',
            original: { sourceSessionId: helper.id, sourceMessage: { localId: incomingId, seq: 1 } }, event: { kind: 'person_wrote' } });
        await db.sessionMessage.create({ data: { sessionId: lead.id, seq: 4, messageRole: 'user',
            content: { t: 'plain', v: { role: 'user', text: 'a person wrote to the helper' } },
            acceptedFollowOriginalKey: deriveSessionFollowOriginalOccurrenceKeyV1(wroteToHelper.original),
            inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine', followDeliveryV1: wroteToHelper },
        } });
        const indexPlan = await db.$queryRaw<Array<{ detail: string }>>`EXPLAIN QUERY PLAN
            SELECT id, originSessionId, createdAt, archivedAt FROM Session WHERE originSessionId IN (${lead.id}, ${helper.id})`;
        expect(indexPlan.map(step => step.detail)).toEqual([expect.stringContaining('SEARCH Session USING INDEX Session_originSessionId_idx')]);
        await withAuthenticatedTestApp(app => {
            registerSessionListingRoutes(app);
            registerSessionReadBatchRoute(app);
        }, async app => {
            const requests: string[] = [];
            const readTransport = createCapturedServerReadTransport({ serverId: `composed-${owner.id}`, credentials: { token }, prepared: {
                endpointUrl: 'https://work-timeline.test', generation: 1,
                request: async (path, _init, _options, consume) => {
                    requests.push(path);
                    const response = await app.inject({ method: 'GET', url: path, headers });
                    return consume(new Response(response.body, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } }));
                },
            } });
            const demand = (active: boolean) => readSessionWorkTimelineHistory({ sessionId: lead.id, active, readTransport });
            const work = projectWork({ sessionId: lead.id, reportSessions: [], agentEntries: [], workflowHeadlineRuns: [], managedRuns: [],
                ownTriggerRunIds: new Set(), describeAgentStatus: () => '', describeProgress: () => '' });
            const read = async () => {
                const history = await demand(true);
                if (history?.kind !== 'ready') throw new Error(JSON.stringify(history));
                expect(history.pages).toHaveLength(2);
                expect(history.pages[0]?.members).toHaveLength(SESSION_LIST_PAGE_MAX_LIMIT);
                // Membership proof can be on a different page from its visible sender.
                expect(history.pages[0]?.members[0]?.sessionId).toBe(outsideHelper.id);
                expect(history.pages[1]?.members.some(member => member.sessionId === receiverOnLastPage.id)).toBe(true);
                expect(history.pages[1]?.exchanges).toContainEqual(expect.objectContaining({
                    kind: 'delivered', senderSessionId: outsideHelper.id,
                    recipient: { sessionId: receiverOnLastPage.id, messageId: outsideNotice.id, seq: 5 },
                }));
                expect(history.pages[0]?.nextCursor).toEqual(expect.any(String));
                expect(history.pages[1]?.nextCursor).toBeNull();
                const members = history.pages.flatMap(({ members }) => members);
                expect(members.map(member => member.sessionId).sort()).toEqual([outsideHelper.id, lead.id, helper.id, nested.id, ...siblings.map(session => session.id)].sort());
                expect(members.find(member => member.sessionId === nested.id)?.starterSessionId).toBe(helper.id);
                expect(members.find(member => member.sessionId === helper.id)).toMatchObject({
                    starterSessionId: lead.id,
                    turns: [expect.objectContaining({ startedAt: 10, endedAt: 11, initiator: 'agent_session' }),
                        expect.objectContaining({ startedAt: 20, endedAt: 21, initiator: 'agent_session' })],
                });
                expect(history.pages.flatMap(page => page.exchanges)).toEqual(expect.arrayContaining([
                    expect.objectContaining({ kind: 'delivered', senderSessionId: helper.id, returned: false,
                        recipient: { sessionId: lead.id, messageId: previous.id, seq: 1 } }),
                    expect.objectContaining({ kind: 'delivered', senderSessionId: helper.id, returned: true,
                        recipient: { sessionId: replacement!.id, messageId: returned.id, seq: 1 } }),
                    { kind: 'withheld', sessionId: lead.id },
                ]));
                // The helper told its lead once; that a person wrote to it is no second report.
                expect(history.pages.flatMap(page => page.exchanges).filter(exchange => exchange.kind === 'delivered' && exchange.recipient.sessionId === lead.id))
                    .toHaveLength(1);
                expect(JSON.stringify(history)).not.toMatch(new RegExp(`${hidden.id}|hidden-turn|body stays in chat|other-account-model|broker-request-model`));
                const projection = projectSessionWorkTimeline({ active: true, history, projection: work,
                    lead: { key: `session:${lead.id}`, title: 'Lead', agentId: null, startedAtMs: null } })!;
                const timeline = buildHappierWorkTimeline(projection);
                expect(projection.branches.find(branch => branch.key === `session:${helper.id}`)?.end).toMatchObject({
                    kind: 'returned', messageKind: 'answer',
                });
                const line = (id: string) => timeline.lines.find(item => item.key === `session:${id}`);
                expect(line(helper.id)).toMatchObject({ startFromKey: `session:${lead.id}`, returnToKey: `session:${replacement!.id}` });
                expect(line(nested.id)).toMatchObject({ depth: 2, startFromKey: `session:${helper.id}` });
                expect(line(silent!.id)).toMatchObject({ endRow: expect.any(Number), returnToKey: null });
                expect(projection.events).toContainEqual(expect.objectContaining({ kind: 'agent_changed', modelId: 'model-b', atMs: 21 }));
                expect(projection.events).toContainEqual(expect.objectContaining({ kind: 'person_step', step: 'input' }));
                expect(projection.events).toContainEqual(expect.objectContaining({ kind: 'exchange', open: null, atMs: null }));
                return timeline;
            };
            expect(await demand(false)).toBeNull();
            expect(requests).toEqual([]);
            const first = await read();
            expect(requests).toHaveLength(2);
            expect(await demand(false)).toBeNull();
            expect(requests).toHaveLength(2);
            expect(await read()).toEqual(first);
            expect(requests).toHaveLength(4);
            const denied = await app.inject({ method: 'GET', url: `/v2/sessions/${hidden.id}/work-timeline`, headers });
            expect(denied.json()).toEqual({ error: 'Session not found' });
        }, { authentication: 'real' });
    });

    it('publishes only the typed issue of a Timeline turn the reader may see', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const create = (accountId: string, originSessionId?: string) => db.session.create({ data: {
            accountId, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', originSessionId,
        } });
        const lead = await create(reader.id);
        const hiddenHelper = await create(owner.id, lead.id);
        const visibleHelper = await create(reader.id, lead.id);
        const issue = {
            v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit',
            occurredAt: 9, sanitizedPreview: 'private account and provider message',
            usageLimit: {
                v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'unknown',
                connectedService: { serviceId: 'openai-codex', profileId: 'private-profile', groupId: null },
            },
        };
        for (const helper of [hiddenHelper, visibleHelper]) {
            await db.sessionTurn.create({ data: { sessionId: helper.id, turnId: 'limit', status: 'failed',
                initiator: 'user', startedAt: 5n, updatedAt: 10n, terminalAt: 10n, lastRuntimeIssueJson: JSON.stringify(issue) } });
        }
        const token = await auth.createToken(reader.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        await withAuthenticatedTestApp(registerSessionReadBatchRoute, async app => {
            const response = await app.inject({ method: 'GET', url: `/v2/sessions/${lead.id}/work-timeline`,
                headers: { authorization: `Bearer ${token}` } });
            expect(response.statusCode, response.body).toBe(200);
            const { members } = SessionWorkTimelinePageV1Schema.parse(response.json());
            expect(members.map(member => member.sessionId)).not.toContain(hiddenHelper.id);
            expect(members.find(member => member.sessionId === visibleHelper.id)?.turns).toEqual([{
                turnId: 'limit', status: 'failed', agentId: null, initiator: 'user', startedAt: 5, endedAt: 10,
                lastRuntimeIssue: { source: 'usage_limit', code: 'usage_limit', occurredAt: 9 },
            }]);
            expect(response.body).not.toContain('private');
        }, { authentication: 'real' });
    });

    it('keeps a held batch read through list omissions and learns a withdrawal from the exact read', async () => {
        const machineKey = new Uint8Array(32).fill(7);
        const pair = tweetnacl.box.keyPair.fromSecretKey(machineKey);
        const owner = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(pair.publicKey) } });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const credentials = { token, encryption: { publicKey: encodeBase64(pair.publicKey, 'base64'), machineKey: encodeBase64(machineKey, 'base64') } };
        const headers = { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' };
        const author = await Encryption.createFromContentKeyPair({ publicKey: pair.publicKey, machineKey });
        author.configureNativeCryptoWorker({ routing: { mode: 'off' } });
        const authorId = randomUUID();
        const key = new Uint8Array(32).fill(8);
        await author.initializeSessions(new Map([[authorId, key]]));
        const metadata = await author.getSessionEncryption(authorId)!.encryptRaw({ name: 'New readable Session' });
        const dataEncryptionKey = encodeBase64(await author.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'session' }), 'base64');

        await withAuthenticatedTestApp(app => {
            registerSessionCreateOrLoadRoute(app);
            registerSessionDeleteRoute(app);
            registerSessionListingRoutes(app);
            registerSessionReadBatchRoute(app);
        }, async app => {
            const earlierResponse = await app.inject({ method: 'GET', url: '/v2/sessions', headers });
            expect(earlierResponse.statusCode, earlierResponse.body).toBe(200);
            const earlier = V2SessionListResponseSchema.parse(earlierResponse.json());
            expect(earlier.sessions).toEqual([]);
            expect(earlier.observationCursor).toEqual(expect.any(Number));

            const created = await app.inject({ method: 'POST', url: '/v1/sessions', headers,
                payload: { tag: randomUUID(), metadata, dataEncryptionKey, encryptionMode: 'e2ee' } });
            expect(created.statusCode, created.body).toBe(200);
            const sessionId: string = created.json().session.id;
            const reader = await Encryption.createFromContentKeyPair({ publicKey: pair.publicKey, machineKey });
            const entered = createDeferred<void>();
            const release = createDeferred<void>();
            const worker = createFakeCryptoWorker();
            // Native crypto is the system boundary: keep real hydration pending
            // after the batch response's access/cursor observation is consumed.
            reader.configureNativeCryptoWorker({ worker: { ...worker, decryptDataKeyEnvelopeV1: async request => {
                entered.resolve();
                await release.promise;
                return worker.decryptDataKeyEnvelopeV1(request);
            } }, routing: { mode: 'auto', minPayloadBytes: 0 } });
            const physicalReads: string[] = [];
            const boundary = createSessionReadBatchHttpBoundary(async observation => {
                if (observation.path !== '/v2/sessions/read-batch') throw new Error('Expected the real batch HTTP route');
                physicalReads.push(observation.path);
                const response = await app.inject({ method: 'POST', url: observation.path, headers, payload: observation.body });
                // Preserve the actual HTTP envelope; never synthesize it from
                // scalar fixtures, which would hide the decorating-route defect.
                return new Response(response.body, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
            });
            const request = async (path: string, init: RequestInit) => {
                const url = new URL(path, 'https://session-batch.test');
                const response = await boundary.handle({ home: url.origin, accountId: owner.id, url, path: url.pathname,
                    method: init.method ?? 'GET', headers: new Headers(init.headers), signal: init.signal,
                    body: init.body ? JSON.parse(String(init.body)) : undefined });
                if (!response) throw new Error('Missing real Session batch response');
                return response;
            };
            const serverId = `composed-${owner.id}`;
            const readTransport = createCapturedServerReadTransport({ serverId, credentials, prepared: {
                endpointUrl: 'https://session-batch.test', generation: 1,
                request: async (path, init, _options, consume) => consume(await request(path, init ?? {})),
            } });
            const pending = createSessionReadObservation();
            const applySessions = vi.fn();
            const read = fetchAndApplySessionById({ sessionId, serverId, credentials, encryption: reader,
                accountCurrentness: createDataKeyAccountEncryptionCurrentnessFixture({ machineKey, publicKey: pair.publicKey }),
                sessionDataKeys: new Map(), request, readTransport, includeTurnsProjection: false,
                accessProjectionVersion: 1, onSessionObservation: pending.observe,
                applySessions, log: { log() {} } });
            let membership = new Set([sessionId]);
            try {
                await Promise.race([entered.promise, read.then(result => {
                    throw new Error(`Session read settled before the native crypto hold: ${result.errorCode ?? result.ok}`);
                })]);
                expect(applySessions).not.toHaveBeenCalled();
                membership = reconcileSessionSnapshotMembership({ previous: membership, sessionIds: earlier.sessions.map(row => row.id) });
                expect([...membership]).toEqual([sessionId]);
                expect(pending.read()?.observationCursor).toBeGreaterThan(earlier.observationCursor!);
            } finally { release.resolve(); await read; }
            await expect(read).resolves.toMatchObject({ ok: true, session: { id: sessionId, metadata: { name: 'New readable Session' } } });
            expect(applySessions).toHaveBeenCalledWith([expect.objectContaining({ id: sessionId })]);
            expect(physicalReads).toEqual(['/v2/sessions/read-batch']);
            expect(boundary.componentRequests).toEqual([]);

            const restrictedReader = await createMaterializedEphemeralRunnerFixture();
            await db.session.update({ where: { id: restrictedReader.sessionId }, data: {
                metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata: { summary: { text: 'Restricted Session', updatedAt: 0 } } })),
                ownerMetadata: encodeSessionOwnerMetadataEnvelopeV1(createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 })),
            } });
            const restricted = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch',
                headers: { ...headers, authorization: `Bearer ${restrictedReader.token}` },
                payload: { sessionIds: [restrictedReader.sessionId], underSessionId: restrictedReader.sessionId,
                    accessProjectionVersion: 1, includeSnapshot: true, includeTurns: false, includeMessages: false } });
            expect(restricted.statusCode, restricted.body).toBe(200);
            const restrictedDetail = SessionReadBatchResponseV1Schema.parse(restricted.json()).results[0]?.detail;
            expect(restrictedDetail?.status, JSON.stringify(restrictedDetail)).toBe(200);
            expect(restrictedDetail?.body).not.toHaveProperty('observationCursor');

            const deleted = await app.inject({ method: 'DELETE', url: `/v1/sessions/${sessionId}`, headers });
            expect(deleted.statusCode, deleted.body).toBe(200);
            const laterResponse = await app.inject({ method: 'GET', url: '/v2/sessions', headers });
            expect(laterResponse.statusCode, laterResponse.body).toBe(200);
            const later = V2SessionListResponseSchema.parse(laterResponse.json());
            expect(later.observationCursor).toBeGreaterThan(pending.read()!.observationCursor!);
            membership = reconcileSessionSnapshotMembership({ previous: membership, sessionIds: later.sessions.map(row => row.id) });
            // A page that no longer lists the Session says nothing about access;
            // only its exact read does.
            expect([...membership]).toEqual([sessionId]);
            const withdrawn = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch', headers,
                payload: { sessionIds: [sessionId], accessProjectionVersion: 1,
                    includeSnapshot: true, includeTurns: false, includeMessages: false } });
            expect(withdrawn.statusCode, withdrawn.body).toBe(200);
            expect(SessionReadBatchResponseV1Schema.parse(withdrawn.json()).results[0]?.detail).toMatchObject({ status: 404 });
        }, { authentication: 'real' });
    }, 120_000);
});
