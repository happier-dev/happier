import { randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createPlannedSessionTeamCredentialFixture } from '@/app/teams/credentials/sessionBinding.testkit';
import { encodeSessionTeamCredentialSlotKeyV1 } from '@happier-dev/protocol/teams';

import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { registerSessionTurnMutationRoute } from './registerSessionTurnMutationRoute';
import { createRuntimeSessionClientDurableMutationOutbox } from '../../../../../../cli/src/api/session/client/transport/mutations/createRuntimeSessionClientDurableMutationOutbox';
import { reloadConfiguration } from '../../../../../../cli/src/configuration';
import { loadSessionClientDurableMutationOutbox, loadSessionClientDurableMutationDeadLetters } from '../../../../../../cli/src/api/session/client/transport/mutations/sessionClientDurableMutationPersistence';
import { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';

describe('Session turn outbox → real HTTP admission', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-turnend-', initAuth: false, env: { HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1' } });
        harness.resetEnv({ HAPPIER_HOME_DIR: harness.baseDir, HAPPIER_ACTIVE_SERVER_ID: 'turnend' });
        reloadConfiguration();
    }, 120_000);

    afterAll(async () => {
        if (harness) await harness.close();
        reloadConfiguration();
    });

    it('preserves the Direct Team withdrawal refusal through HTTP and awaited Turn publication', async () => {
        const f = await createPlannedSessionTeamCredentialFixture('personal_allowed');
        await db.teamCredentialResource.update({ where: { id: f.resource.id }, data: { disclosureCeiling: 'direct_allowed' } });
        await db.teamCredentialMemberGrant.updateMany({ where: { resourceId: f.resource.id, teamMembershipId: f.creatorMembership.id },
            data: { deliveryMode: 'direct' } });
        const session = await db.session.create({ data: { accountId: f.creator.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}', active: true } });
        await db.sessionTeamCredentialBinding.create({ data: { sessionId: session.id,
            slotKind: 'provider_model:direct', slotKey: Buffer.from(encodeSessionTeamCredentialSlotKeyV1({ kind: 'provider_model' })),
            resourceId: f.resource.id, resourceRevision: f.resource.revision } });
        const app = createAuthenticatedTestApp();
        app.addHook('onRequest', async (request: FastifyRequest) => { request.headers['x-test-user-id'] = f.creator.id; });
        registerSessionTurnMutationRoute(app);
        const serverUrl = await app.listen({ host: '127.0.0.1', port: 0 });
        const outbox = createRuntimeSessionClientDurableMutationOutbox({ token: 'fixture', serverUrl,
            sessionId: session.id, getSocket: () => null, requestReconnect: () => undefined });
        const begin = (turnId: string, observedAt: number) => outbox.enqueueSessionTurnMutation({
            v: 1, sessionId: session.id, turnId, action: 'begin', mutationId: turnId, observedAt,
            agentId: 'claude', startingInputId: 'e180e7dc-d935-4a19-90a1-e9fe9b65ce8a', initiator: 'user', workDepth: 0,
        }, { awaitDelivery: true });
        try {
            await outbox.awaitReady();
            await begin('admitted-turn', 100);
            await db.teamCredentialMemberGrant.deleteMany({ where: { resourceId: f.resource.id, teamMembershipId: f.creatorMembership.id } });
            // The admitted Turn can finish. A new Direct Turn must pass the binding check.
            await outbox.enqueueSessionTurnMutation({ v: 1, sessionId: session.id, turnId: 'admitted-turn',
                action: 'complete', mutationId: 'complete-admitted', observedAt: 200 });
            await outbox.flush('flush');
            expect(await db.sessionTurn.findUniqueOrThrow({ where: {
                sessionId_turnId: { sessionId: session.id, turnId: 'admitted-turn' },
            } })).toMatchObject({ status: 'completed' });
            await expect(begin('withdrawn-turn', 1794531278625)).rejects.toMatchObject({ failureCause: {
                code: 'session_team_credential_binding_rejected', phase: 'turn_start',
                failureReason: 'permission_denied', providerErrorCode: 'access_removed',
            } });
            expect(await db.sessionTurn.count({ where: { sessionId: session.id, turnId: 'withdrawn-turn' } })).toBe(0);
            await db.teamCredentialMemberGrant.create({ data: { resourceId: f.resource.id, teamMembershipId: f.creatorMembership.id, deliveryMode: 'direct' } });
            await begin('fresh-turn-after-regrant', 1794531279625);
            expect(await db.sessionTurn.count({ where: { sessionId: session.id, turnId: 'fresh-turn-after-regrant' } })).toBe(1);
        } finally { await outbox.close(); await app.close(); }
    });

    it.each([
        { name: 'publishes the authority supplier across steering and cold reads', clockOnly: false },
        { name: 'preserves the Turn status clock during accepted steering', clockOnly: true },
    ])('$name', async ({ clockOnly }) => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
        } });
        const app = createAuthenticatedTestApp();
        app.addHook('onRequest', async (request: FastifyRequest) => { request.headers['x-test-user-id'] = account.id; });
        registerSessionTurnMutationRoute(app);
        const serverUrl = await app.listen({ host: '127.0.0.1', port: 0 });
        const outbox = createRuntimeSessionClientDurableMutationOutbox({ token: 'fixture', serverUrl,
            sessionId: session.id, getSocket: () => null, requestReconnect: () => undefined });
        const base = { v: 1 as const, sessionId: session.id, turnId: 'external-turn' };
        const startingInputId = randomUUID();
        const steeredInputId = randomUUID();
        const read = async () => {
            const response = await app.inject({ method: 'GET', url: `/v1/sessions/${session.id}/turns` });
            expect(response.statusCode).toBe(200);
            return SessionTurnsProjectionV1Schema.parse(response.json());
        };
        try {
            await outbox.awaitReady();
            await outbox.enqueueSessionTurnMutation({
                ...base, action: 'begin', mutationId: 'external-begin', observedAt: 100, startingInputId, currentAuthorityInputId: startingInputId,
            }, { awaitDelivery: true });
            expect(await read()).toMatchObject({
                latestTurnId: 'external-turn',
                latestTurnAuthorityInput: { turnId: 'external-turn', localId: startingInputId, observedAt: 100 },
                turns: [{ turnId: 'external-turn', status: 'in_progress' }],
            });
            await outbox.enqueueSessionTurnMutation({
                ...base, action: 'touch_active', mutationId: 'accepted-steer', observedAt: 150,
                currentAuthorityInputId: steeredInputId,
            }, { awaitDelivery: true });
            if (clockOnly) {
                expect((await db.session.findUniqueOrThrow({ where: { id: session.id } })).latestTurnStatusObservedAt).toBe(100n);
                return;
            }
            // Every read reconstructs the projection from persisted Turn state.
            expect(await read()).toMatchObject({
                latestTurnAuthorityInput: { turnId: 'external-turn', localId: steeredInputId, observedAt: 150 },
            });
            await outbox.enqueueSessionTurnMutation({
                ...base, action: 'append_transcript_anchors', mutationId: 'ordinary-progress', observedAt: 175,
                transcriptAnchors: { admittedAuthorityInput: { turnId: 'external-turn', localId: startingInputId, observedAt: 999 } },
            }, { awaitDelivery: true });
            expect(await read()).toMatchObject({
                latestTurnAuthorityInput: { turnId: 'external-turn', localId: steeredInputId, observedAt: 150 },
            });
            await outbox.enqueueSessionTurnMutation({
                ...base, action: 'complete', mutationId: 'external-complete', observedAt: 200,
                transcriptAnchors: { admittedAuthorityInput: { turnId: 'forged', localId: randomUUID(), observedAt: 999 } },
            }, { awaitDelivery: true });
            expect(await read()).not.toHaveProperty('latestTurnAuthorityInput');
            await outbox.enqueueSessionTurnMutation({
                ...base, turnId: 'ordinary-turn', action: 'begin', mutationId: 'ordinary-begin', observedAt: 300,
                transcriptAnchors: { admittedAuthorityInput: { turnId: 'forged', localId: randomUUID(), observedAt: 999 } },
            }, { awaitDelivery: true });
            const projection = await read();
            expect(projection.latestTurnId).toBe('ordinary-turn');
            expect(projection.turns.find(turn => turn.turnId === 'external-turn')).toMatchObject({
                status: 'completed',
            });
            expect(projection).not.toHaveProperty('latestTurnAuthorityInput');
            for (const turn of projection.turns) {
                expect(turn).not.toHaveProperty('transcriptAnchors.admittedAuthorityInput');
            }
        } finally {
            await outbox.close();
            await app.close();
        }
    });

    it.each(['complete', 'fail', 'cancel'] as const)('retains exact quiet Workflow correspondence after %s through HTTP and the strict reader', async (action) => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
        } });
        const app = createAuthenticatedTestApp();
        app.addHook('onRequest', async (request: FastifyRequest) => { request.headers['x-test-user-id'] = account.id; });
        registerSessionTurnMutationRoute(app);
        const serverUrl = await app.listen({ host: '127.0.0.1', port: 0 });
        const outbox = createRuntimeSessionClientDurableMutationOutbox({ token: 'fixture', serverUrl,
            sessionId: session.id, getSocket: () => null, requestReconnect: () => undefined });
        const base = { v: 1 as const, sessionId: session.id, turnId: 'quiet-turn' };
        const facts = { initiator: 'workflow' as const, workDepth: 1,
            workflowInvocation: { runId: 'own-run', invocationRecordId: 'own-input' } };
        try {
            await outbox.awaitReady();
            await outbox.enqueueSessionTurnMutation({ ...base, action: 'begin', mutationId: 'begin', observedAt: 100, ...facts });
            const terminal = { ...base, mutationId: 'terminal', observedAt: 200 };
            await outbox.enqueueSessionTurnMutation(action === 'fail'
                ? { ...terminal, action, issue: { v: 1, scope: 'primary_session', status: 'failed',
                    code: 'claude_error_during_execution', source: 'agent_session_error', occurredAt: 200 } }
                : { ...terminal, action });
            await outbox.flush('flush');
            expect(await loadSessionClientDurableMutationDeadLetters(session.id)).toEqual([]);
            const response = await app.inject({ method: 'GET', url: `/v1/sessions/${session.id}/turns` });
            expect(response.statusCode).toBe(200);
            const projection = SessionTurnsProjectionV1Schema.parse(response.json());
            expect(projection.turns).toEqual([expect.objectContaining({ ...facts,
                status: action === 'complete' ? 'completed' : action === 'fail' ? 'failed' : 'cancelled' })]);
        } finally {
            await outbox.close();
            await app.close();
        }
    });

    it('retains each completed turn lifecycle fact through a cold read without accepting terminal overwrites', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
        } });
        const app = createAuthenticatedTestApp();
        app.addHook('onRequest', async (request: FastifyRequest) => { request.headers['x-test-user-id'] = account.id; });
        registerSessionTurnMutationRoute(app);
        const serverUrl = await app.listen({ host: '127.0.0.1', port: 0 });
        const outbox = createRuntimeSessionClientDurableMutationOutbox({ token: 'fixture', serverUrl,
            sessionId: session.id, getSocket: () => null, requestReconnect: () => undefined });
        const cases = [
            { changedFiles: true, launchProfileId: 'a'.repeat(64) },
            { changedFiles: false, prAction: 'merged' as const, prActions: ['opened' as const, 'merged' as const, 'updated' as const] },
            { changedFiles: null },
            {},
            undefined,
        ];
        try {
            await outbox.awaitReady();
            for (const [index, automationLifecycleFacts] of cases.entries()) {
                const base = { v: 1 as const, sessionId: session.id, turnId: `facts-${index}` };
                await outbox.enqueueSessionTurnMutation({ ...base, action: 'begin', mutationId: `begin-${index}`,
                    observedAt: index * 100 + 100, automationLifecycleFacts: { changedFiles: true } });
                await outbox.enqueueSessionTurnMutation({ ...base, action: 'complete', mutationId: `complete-${index}`,
                    observedAt: index * 100 + 150,
                    ...(automationLifecycleFacts !== undefined ? { automationLifecycleFacts } : {}),
                });
                await outbox.flush('flush');
            }
            // Retry the original receipt with different facts, then a distinct late
            // terminal mutation. Neither may replace the admitted completion fact.
            for (const mutationId of ['complete-0', 'late-complete-0']) {
                await outbox.enqueueSessionTurnMutation({ v: 1, sessionId: session.id, turnId: 'facts-0',
                    action: 'complete', mutationId, observedAt: 999,
                    automationLifecycleFacts: { changedFiles: false } });
                await outbox.flush('flush');
            }
            expect(await loadSessionClientDurableMutationDeadLetters(session.id)).toEqual([]);
            const response = await app.inject({ method: 'GET', url: `/v1/sessions/${session.id}/turns` });
            expect(response.statusCode).toBe(200);
            const projection = SessionTurnsProjectionV1Schema.parse(response.json());
            expect(projection.latestTurnId).toBe('facts-4');
            expect(projection.turns).toHaveLength(cases.length);
            for (const [index, automationLifecycleFacts] of cases.entries()) {
                const turn = projection.turns.find((candidate) => candidate.turnId === `facts-${index}`);
                expect(turn?.status).toBe('completed');
                expect(turn?.automationLifecycleFacts).toEqual(automationLifecycleFacts);
                if (automationLifecycleFacts === undefined) expect(turn).not.toHaveProperty('automationLifecycleFacts');
            }
        } finally {
            await outbox.close();
            await app.close();
        }
    });

    it.each([false, true])('settles completion (invalid anchor: %s) and delivers the next turn', async (invalidAnchor) => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
        } });
        await db.sessionMessage.createMany({ data: [
            { sessionId: session.id, seq: 1, localId: 'prompt', messageRole: 'user', sidechainId: null, content: '{}' },
            { sessionId: session.id, seq: 2, localId: 'answer', messageRole: 'agent', sidechainId: null, content: '{}' },
        ] });
        const app = createAuthenticatedTestApp();
        // Only authentication is a fixture boundary. HTTP, route validation,
        // turn application, receipts and the disk journal are real.
        app.addHook('onRequest', async (request: FastifyRequest) => {
            request.headers['x-test-user-id'] = account.id;
        });
        registerSessionTurnMutationRoute(app);
        const serverUrl = await app.listen({ host: '127.0.0.1', port: 0 });
        const outbox = createRuntimeSessionClientDurableMutationOutbox({
            token: 'fixture', serverUrl, sessionId: session.id, getSocket: () => null,
            requestReconnect: () => undefined,
        });
        const base = { v: 1 as const, sessionId: session.id, turnId: 'turn-1' };
        try {
            await outbox.awaitReady();
            await outbox.enqueueSessionTurnMutation({ ...base, action: 'begin', mutationId: 'begin', observedAt: 100 });
            await outbox.flush('flush');
            expect(await loadSessionClientDurableMutationOutbox(session.id)).toEqual([]);
            await outbox.enqueueSessionTurnMutation({ ...base, action: 'complete', mutationId: 'complete', observedAt: 200,
                transcriptAnchors: invalidAnchor
                    ? { finalAssistantMessageSeq: 2 }
                    : { startUserMessageSeq: 1, userMessageSeqs: [1], startSeqInclusive: 1,
                        endSeqInclusive: 2, finalAssistantMessageSeq: 2 },
            });
            await outbox.flush('flush');
            expect(await loadSessionClientDurableMutationOutbox(session.id)).toEqual([]);
            const letters = await loadSessionClientDurableMutationDeadLetters(session.id);
            if (invalidAnchor) {
                expect(letters).toEqual([expect.objectContaining({
                    mutationId: 'complete', reason: 'session_turn_mutation_rejected', attempts: 1,
                    lastAttempt: expect.objectContaining({ reason: 'session_turn_mutation_rejected' }),
                })]);
                expect(await db.sessionTurnMutationReceipt.count({ where: { sessionId: session.id, mutationId: 'complete' } })).toBe(0);
            } else {
                expect(letters).toEqual([]);
                expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toMatchObject({ latestTurnStatus: 'completed' });
                expect(await db.sessionTurnMutationReceipt.findUniqueOrThrow({
                    where: { sessionId_mutationId: { sessionId: session.id, mutationId: 'complete' } },
                })).toMatchObject({ decision: 'applied' });
            }
            await outbox.enqueueSessionTurnMutation({ ...base, turnId: 'turn-2', action: 'begin', mutationId: 'next', observedAt: 300 });
            await outbox.flush('flush');
            expect(await loadSessionClientDurableMutationOutbox(session.id)).toEqual([]);
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toMatchObject({
                latestTurnId: 'turn-2', latestTurnStatus: 'in_progress',
            });
        } finally {
            await outbox.close();
            await app.close();
        }
    });
});
