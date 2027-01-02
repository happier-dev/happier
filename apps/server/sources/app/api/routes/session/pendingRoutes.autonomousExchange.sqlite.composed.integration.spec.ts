import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { readAutonomousExchangeStatus } from '../../../../../../cli/src/api/sessionAutonomousExchangeTransport';
import { installAxiosFastifyAdapter } from '../../../../../../cli/src/testkit/http/axiosAdapter';
import { readSessionExchangeStatus } from '../../../../../../ui/sources/sync/api/session/sessionExchangeApi';

type Participant = { sessionId: string; executionRunId?: string };

const content = { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Exchange input' } } };

describe('Home autonomous exchange check-in status', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-exchange-status-', initAuth: true });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
        vi.unstubAllEnvs();
    });

    async function setup() {
        const newAccount = () => db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const owner = await newAccount();
        const newSession = (accountId = owner.id) => db.session.create({
            data: { accountId, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            select: { id: true, accountId: true },
        });
        const origin = await newSession();
        const peer = await newSession();
        const state = { v: 1, observedStarts: 2, pauseAtStarts: null, stopped: false, afterTurns: 2 };
        const root = await db.sessionMessage.create({
            data: {
                sessionId: origin.id, seq: 1, localId: 'original', messageRole: 'user', content,
                autonomousExchangeState: state,
                inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: owner.id, sessionRelationship: 'owner' },
            },
        });
        const exchange = {
            autonomousExchangeRootSessionId: origin.id,
            autonomousExchangeRootLocalId: root.localId,
            autonomousExchangeCause: 'agent_session',
        };
        const token = (accountId: string) => auth.createToken(accountId, undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        let seq = 1;

        async function input(source: Participant, receiver: Participant, held: boolean, options: {
            discussionSessionIds?: string[]; missingSource?: boolean;
        } = {}) {
            const sourceInputId = randomUUID();
            const sourceTurnId = randomUUID();
            if (!options.missingSource) {
                await db.sessionMessage.create({
                    data: {
                        sessionId: source.sessionId, seq: ++seq, localId: sourceInputId, messageRole: 'user', content,
                        targetExecutionRunId: source.executionRunId,
                        acceptedTurnId: sourceTurnId, acceptedTurnKind: 'newTurn', turnStartWitnessId: sourceTurnId,
                    },
                });
                if (!source.executionRunId) {
                    await db.sessionTurn.create({ data: {
                        sessionId: source.sessionId, turnId: sourceTurnId, status: 'completed', startedAt: 1n, updatedAt: 2n,
                    } });
                }
            }
            let discussion;
            if (options.discussionSessionIds) {
                const topic = await db.discussion.create({ data: {
                    ownerAccountId: owner.id, encryptionMode: 'plain', dataEncryptionKey: Buffer.alloc(0),
                    creationLocalId: randomUUID(), creationEqualityEvidenceV1: {}, titleContent: content, lastMessageAt: new Date(),
                    messages: { create: {
                        localId: randomUUID(), seq: 1, requestEqualityEvidenceV1: {}, content,
                        producerV1: { v: 1, kind: 'agent', sessionId: source.sessionId,
                            sourceSession: { sourceSessionId: source.sessionId, sourceTurnId, sourceInputId, via: 'mcp' } },
                        addressingV1: { throughSeq: 1, participantSessionIds: options.discussionSessionIds },
                    } },
                }, include: { messages: { select: { id: true } } } });
                discussion = { discussionId: topic.id, messageId: topic.messages[0]!.id,
                    throughSeq: 1, participantSessionId: receiver.sessionId };
            }
            const receiverSession = await db.session.findUniqueOrThrow({ where: { id: receiver.sessionId } });
            const data = {
                ...exchange, sessionId: receiver.sessionId, localId: randomUUID(), targetExecutionRunId: receiver.executionRunId,
                messageRole: 'user', content,
                inputAdmissionReceipt: {
                    v: 1, issuer: 'authenticatedMachine',
                    admittedTarget: {
                        homeId: 'home', accountId: receiverSession.accountId, sessionId: receiver.sessionId,
                        machineId: 'machine', installationId: 'installation',
                    },
                    ...(discussion ? { discussionAddressing: discussion } : {}),
                },
                ...(!options.missingSource ? { replyProgress: {
                    v: 1, mode: 'return', disposition: 'observing',
                    sourceSession: { sourceSessionId: source.sessionId, sourceTurnId, sourceInputId, via: 'mcp' },
                    ...(discussion ? { discussion } : {}),
                } } : {}),
            };
            const heldFields = { requestedAction: { v: 1, kind: 'enqueue' }, position: ++seq,
                deliveryState: 'blocked', deliveryBlockedReason: 'autonomous_check_in' };
            const countedFields = { seq: ++seq, acceptedTurnCounted: true, acceptedTurnKind: 'newTurn',
                acceptedTurnId: randomUUID() };
            const row = held
                ? await db.sessionPendingMessage.create({ data: { ...data, ...heldFields } })
                : await db.sessionMessage.create({ data: { ...data, ...countedFields } });
            return { row, sourceInputId, data, countedFields };
        }

        const path = `/v2/sessions/${origin.id}/exchanges/${root.localId}`;

        async function withStatus(check: (read: (accountId?: string) => Promise<{ statusCode: number; body: Record<string, unknown> }>) => Promise<void>) {
            await withAuthenticatedTestApp(sessionPendingRoutes, async app => {
                await check(async (accountId = owner.id) => {
                    const response = await app.inject({
                        method: 'GET', url: path,
                        headers: { authorization: `Bearer ${await token(accountId)}` },
                    });
                    return { statusCode: response.statusCode, body: response.json() };
                });
            }, { authentication: 'real' });
        }

        return { origin, peer, root, state, newAccount, newSession, input, withStatus, owner, token, path };
    }

    it.each(['two chats', 'two Runs of one chat', 'a chat and a Run', 'two Discussion participants'] as const)('names %s after reciprocal inputs', async kind => {
        const fixture = await setup();
        const left = { sessionId: fixture.origin.id, ...(kind === 'two Runs of one chat' ? { executionRunId: 'left-run' } : {}) };
        const right = kind === 'two Runs of one chat' ? { sessionId: fixture.origin.id, executionRunId: 'right-run' }
            : { sessionId: fixture.peer.id, ...(kind === 'a chat and a Run' ? { executionRunId: 'right-run' } : {}) };
        const options = kind === 'two Discussion participants' ? { discussionSessionIds: [left.sessionId, right.sessionId] } : {};
        await fixture.input(left, right, false, options);
        await fixture.input(left, right, false, options);
        await fixture.input(right, left, true, options);

        await fixture.withStatus(async read => {
            const response = await read();
            expect(response.statusCode).toBe(200);
            expect(response.body.state).toEqual(fixture.state);
            expect(response.body.participants).toHaveLength(2);
            expect(response.body.participants).toEqual(expect.arrayContaining([left, right]));
        });
    });

    it.each(['third agent', 'one direction', 'Discussion with a third agent', 'foreign sender', 'foreign receiver', 'missing sender'] as const)(
        'omits names for %s', async kind => {
            const fixture = await setup();
            const left = { sessionId: fixture.origin.id };
            const right = { sessionId: fixture.peer.id };
            await fixture.input(left, right, false);
            await fixture.input(kind === 'one direction' ? left : right, kind === 'one direction' ? right : left, false);
            if (kind === 'third agent') {
                await fixture.input(left, { sessionId: (await fixture.newSession()).id }, true);
            }
            if (kind === 'Discussion with a third agent') {
                await fixture.input(left, right, true, { discussionSessionIds: [left.sessionId, right.sessionId, (await fixture.newSession()).id] });
            }
            if (kind === 'foreign sender' || kind === 'foreign receiver') {
                const outsider = await fixture.newAccount();
                const foreign = { sessionId: (await fixture.newSession(outsider.id)).id };
                await fixture.input(kind === 'foreign sender' ? foreign : left, kind === 'foreign receiver' ? foreign : right, true);
                await fixture.withStatus(async read => expect((await read(outsider.id)).statusCode).toBe(403));
            }
            if (kind === 'missing sender') await fixture.input(left, right, true, { missingSource: true });

            await fixture.withStatus(async read => {
                const response = await read();
                expect(response.statusCode).toBe(200);
                expect(response.body.state).toEqual(fixture.state);
                expect(response.body).not.toHaveProperty('participants');
            });
        },
    );

    it('recomputes after a held input settles and falls back when counted evidence is removed', async () => {
        const fixture = await setup();
        const left = { sessionId: fixture.origin.id };
        const right = { sessionId: fixture.peer.id };
        const first = await fixture.input(left, right, false);
        await fixture.input(left, right, false);
        const held = await fixture.input(right, left, true);

        await fixture.withStatus(async read => {
            expect((await read()).body.participants).toEqual(expect.arrayContaining([left, right]));
            await db.$transaction([
                db.sessionPendingMessage.delete({ where: { id: held.row.id } }),
                db.sessionMessage.create({ data: { ...held.data, ...held.countedFields } }),
                db.sessionMessage.update({ where: { id: fixture.root.id },
                    data: { autonomousExchangeState: { ...fixture.state, observedStarts: 3 } } }),
            ]);
            expect((await read()).body.participants).toEqual(expect.arrayContaining([left, right]));
            await db.sessionMessage.delete({ where: { id: first.row.id } });
            expect((await read()).body).not.toHaveProperty('participants');
        });
    });


    it('pages the root evidence and stops before held reads after a third counted participant', async () => {
        const fixture = await setup();
        const left = { sessionId: fixture.origin.id };
        const right = { sessionId: fixture.peer.id };
        await fixture.input(right, left, false);
        for (let index = 0; index < 32; index++) await fixture.input(left, right, false);
        await fixture.input(right, left, true);
        const setCount = (observedStarts: number) => db.sessionMessage.update({
            where: { id: fixture.root.id }, data: { autonomousExchangeState: { ...fixture.state, observedStarts } },
        });
        await setCount(33);

        await fixture.withStatus(async read => {
            const found = await captureSqlTelemetry(() => read());
            expect(found.result.body.participants).toEqual(expect.arrayContaining([left, right]));
            expect(found.summary?.sqlFingerprints).toEqual(expect.arrayContaining([
                expect.objectContaining({ table: 'SessionPendingMessage', verb: 'SELECT' }),
            ]));

            await fixture.input(left, { sessionId: (await fixture.newSession()).id }, false);
            await setCount(34);
            const ambiguous = await captureSqlTelemetry(() => read());
            expect(ambiguous.result.body).not.toHaveProperty('participants');
            expect(ambiguous.summary?.sqlFingerprints).toBeDefined();
            expect(ambiguous.summary?.sqlFingerprints).not.toEqual(expect.arrayContaining([
                expect.objectContaining({ table: 'SessionPendingMessage', verb: 'SELECT' }),
            ]));
        });
    });

    it('opens the older response shape in the App and CLI transports', async () => {
        const fixture = await setup();
        const headers = { authorization: `Bearer ${await fixture.token(fixture.owner.id)}` };
        const olderAnswer = { state: fixture.state, observedRevision: 'session-message-row-revision:v1:0' };
        await withAuthenticatedTestApp(sessionPendingRoutes, async app => {
            const account = {
                assertCurrent() {},
                async request(url: string) {
                    const response = await app.inject({ method: 'GET', url, headers });
                    return new Response(response.body, { status: response.statusCode });
                },
            };
            const origin = 'https://exchange-status.test';
            const uninstall = installAxiosFastifyAdapter({ app, origin });
            try {
                await expect(readSessionExchangeStatus(account, fixture.origin.id, fixture.root.localId!)).resolves.toEqual(olderAnswer);
                await expect(readAutonomousExchangeStatus({ serverHttpBaseUrl: origin, path: fixture.path, headers })).resolves.toEqual(olderAnswer);
            } finally {
                uninstall();
            }
        }, { authentication: 'real' });
    });
});
