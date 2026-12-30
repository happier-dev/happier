import { randomUUID } from 'node:crypto';
import type { SessionActionConfirmationsV1 } from '@happier-dev/protocol/sessions/metadata/sessionActionConfirmationsV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { PENDING_NATIVE_ANSWER_REQUESTED_ACTION } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { countSessionPersonalAttentionRowsInTx } from './queries';
import { loadSessionViewerProjection } from './projection';

describe('Native request Inbox attention across database providers', () => {
    let database: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        database = await createDatabaseIntegrationHarness({ tempDirPrefix: 'away-request-', initAuth: false });
    }, 180_000);
    afterAll(async () => { await database?.close(); });

    it('agrees across the Inbox index and the exact Session read for a retained publisher', async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'e2ee' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const homeId = randomUUID();
        const installationId = randomUUID();
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId, installationId, metadata: '{}', active: false } });
        const lastActiveAt = new Date();
        const pending = { accountId, tag: randomUUID(), metadata: '{}', active: false, lastActiveAt, pendingUserActionRequestCount: 1 };
        const sessionId = randomUUID();
        await db.session.create({ data: {
            ...pending, id: sessionId, publisherGeneration: 1, publisherGenerationLastActiveAt: lastActiveAt,
            runtimeMachineTarget: { homeId, accountId, sessionId, machineId: machine.id, installationId },
        } });
        // Legacy pressure without an exact publisher and committed placement is not evidence of an outage.
        await db.session.create({ data: { ...pending, tag: randomUUID() } });
        const authentication = createPresentUserSessionAccessAuthentication();
        const count = (viewerId: string) => inTx(tx => countSessionPersonalAttentionRowsInTx(tx, { accountId: viewerId, authentication, where: {} }));
        const keepAnswer = (position: number, observedAgentStateVersion?: number) => db.sessionPendingMessage.create({ data: {
            sessionId, position, localId: randomUUID(), authorAccountId: accountId,
            requestedAction: PENDING_NATIVE_ANSWER_REQUESTED_ACTION, content: { t: 'encrypted', c: 'answer' },
            inputAdmissionReceipt: { v: 1, kind: 'native_answer', method: RPC_METHODS.SESSION_USER_ACTION_ANSWER,
                authorization: { kind: 'session.permission.respond', sessionId,
                    actor: { kind: 'accountUser', accountId, relationship: 'owner' } },
                target: { homeId, machineId: machine.id, accountId, sessionId, installationId },
                ...(observedAgentStateVersion === undefined ? {} : { observedAgentStateVersion }) },
        } });
        const point = () => loadSessionViewerProjection({ accountId, sessionId, authentication });

        expect(await count(accountId)).toBe(1);
        expect(await count(outsider.id)).toBe(0);
        expect((await point())?.attention.reasons).toContain('user_action_required');
        await keepAnswer(1);
        expect(await count(accountId)).toBe(1);
        expect((await point())?.remainingNativeRequestCountsV1).toMatchObject({ userAction: 1 });
        await keepAnswer(2, 0);
        expect(await count(accountId)).toBe(0);
        expect((await point())?.attention.reasons).not.toContain('user_action_required');

        await keepAnswer(3, 0);
        await db.session.update({ where: { id: sessionId }, data: { pendingUserActionRequestCount: 2 } });
        expect(await count(accountId)).toBe(1);
        expect((await point())?.attention.reasons).toContain('user_action_required');

        await db.machine.update({ where: { id: machine.id }, data: { active: true } });
        expect(await count(accountId)).toBe(0);
        expect((await point())?.attention.reasons).not.toContain('user_action_required');
    });

    it.each(['e2ee', 'plain'] as const)('takes off the request a kept answer belongs to, whichever call answered it (%s)', async mode => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: mode } });
        const homeId = randomUUID();
        const installationId = randomUUID();
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId, installationId, metadata: '{}', active: false } });
        const authentication = createPresentUserSessionAccessAuthentication();
        const count = () => inTx(tx => countSessionPersonalAttentionRowsInTx(tx, { accountId, authentication, where: {} }));
        const request = (tool: string, kind: 'permission' | 'user_action') => ({ tool, kind, arguments: {}, turnId: 'turn', createdAt: 1 });
        const plan = request('ExitPlanMode', 'user_action');
        const open = async (requests: Record<string, ReturnType<typeof request>>, answered: string, confirmations = 0) => {
            const sessionId = randomUUID();
            const lastActiveAt = new Date();
            const kinds = Object.values(requests).map(({ kind }) => kind);
            await db.session.create({ data: {
                id: sessionId, accountId, tag: randomUUID(), metadata: '{}', encryptionMode: mode, active: false, lastActiveAt,
                publisherGeneration: 1, publisherGenerationLastActiveAt: lastActiveAt,
                runtimeMachineTarget: { homeId, accountId, sessionId, machineId: machine.id, installationId },
                agentState: mode === 'plain' ? JSON.stringify({ requests }) : 'ciphertext',
                pendingPermissionRequestCount: kinds.filter(kind => kind === 'permission').length,
                pendingUserActionRequestCount: kinds.filter(kind => kind === 'user_action').length,
                pendingSharedActionConfirmationCount: confirmations,
            } });
            await db.sessionPendingMessage.create({ data: {
                sessionId, position: 1, localId: randomUUID(), authorAccountId: accountId,
                requestedAction: PENDING_NATIVE_ANSWER_REQUESTED_ACTION,
                content: mode === 'plain' ? { t: 'plain', v: { id: answered, approved: true, turnId: 'turn', requestCreatedAt: 1 } } : { t: 'encrypted', c: 'answer' },
                inputAdmissionReceipt: { v: 1, kind: 'native_answer', method: RPC_METHODS.SESSION_PERMISSION_RESPOND,
                    authorization: { kind: 'session.permission.respond', sessionId,
                        actor: { kind: 'accountUser', accountId, relationship: 'owner' } },
                    target: { homeId, machineId: machine.id, accountId, sessionId, installationId },
                    ...(mode === 'e2ee' ? { observedAgentStateVersion: 0 } : {}) },
            } });
            return (await loadSessionViewerProjection({ accountId, sessionId, authentication }))?.attention.reasons;
        };

        // A plan counts as a question to the person, but is answered through the permission call.
        expect(await open({ plan }, 'plan')).toEqual([]);
        expect(await count()).toBe(0);
        // The answer belongs to a Happier Action's confirmation, so the Agent's own request still waits.
        expect(await open({ permission: request('Bash', 'permission') }, 'confirmation', 1)).toContain('permission_required');
        expect(await open({ question: request('AskUserQuestion', 'user_action') }, 'confirmation', 1)).toContain('user_action_required');
        if (mode === 'e2ee') {
            // An AgentState revision cannot prove which occurrence was answered in encrypted metadata.
            expect(await open({}, 'confirmation', 1)).toContain('permission_required');
        }
    });

    it('counts shared Action confirmations by their matching kept answer occurrence', async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const sessionId = randomUUID();
        const homeId = randomUUID();
        const installationId = randomUUID();
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId, installationId, metadata: '{}', active: false } });
        const target = { homeId, machineId: machine.id, accountId, sessionId, installationId };
        const lastActiveAt = new Date();
        const request = (requestId: string): SessionActionConfirmationsV1['requests'][string] => ({
            tool: 'Happier Action confirmation', kind: 'user_action', source: 'happier_action',
            arguments: { actionId: 'session.activity.get', sessionId, turnId: 'turn', preview: {} },
            createdAt: 2, turnId: 'turn',
            responseTarget: { kind: 'happier_action_confirmation_v1', requestId, actionId: 'session.activity.get',
                inputDigestV1: 'sha256:' + '0'.repeat(64), runtimeAccountId: accountId, sessionId, turnId: 'turn' },
        });
        await db.session.create({ data: {
            id: sessionId, accountId, tag: randomUUID(), encryptionMode: 'plain', metadataLayoutVersion: 1,
            metadata: JSON.stringify({ v: 1, actionConfirmationsV1: {
                v: 1, requests: { first: request('first'), second: request('second') }, completedRequests: {},
            } }),
            agentState: JSON.stringify({}), pendingSharedActionConfirmationCount: 2, active: false, lastActiveAt,
            publisherGeneration: 1, publisherGenerationLastActiveAt: lastActiveAt, runtimeMachineTarget: target,
        } });
        const authentication = createPresentUserSessionAccessAuthentication();
        const count = () => inTx(tx => countSessionPersonalAttentionRowsInTx(tx, { accountId, authentication, where: {} }));
        const exact = () => loadSessionViewerProjection({ accountId, sessionId, authentication });
        let position = 0;
        const keepAnswer = (id: string, turnId: string, requestCreatedAt: number) => db.sessionPendingMessage.create({ data: {
            sessionId, position: ++position, localId: randomUUID(), authorAccountId: accountId,
            requestedAction: PENDING_NATIVE_ANSWER_REQUESTED_ACTION,
            content: { t: 'plain', v: { id, turnId, requestCreatedAt, approved: true } },
            inputAdmissionReceipt: { v: 1, kind: 'native_answer', method: RPC_METHODS.SESSION_PERMISSION_RESPOND,
                authorization: { kind: 'session.permission.respond', sessionId,
                    actor: { kind: 'accountUser', accountId, relationship: 'owner' } }, target },
        } });

        expect(await count()).toBe(1);
        await keepAnswer('first', 'turn', 1);
        await keepAnswer('second', 'old-turn', 2);
        await keepAnswer('other', 'turn', 2);
        expect((await exact())?.remainingNativeRequestCountsV1).toMatchObject({ sharedActionConfirmation: 2 });

        await keepAnswer('first', 'turn', 2);
        await keepAnswer('first', 'turn', 2);
        expect(await count()).toBe(1);
        expect.soft((await exact())?.remainingNativeRequestCountsV1).toMatchObject({ permission: 0, userAction: 0, sharedActionConfirmation: 1 });

        await db.session.update({ where: { id: sessionId }, data: {
            pendingPermissionRequestCount: 1,
            agentState: JSON.stringify({ requests: {
                nativePermission: { tool: 'Bash', kind: 'permission', arguments: {}, turnId: 'turn', createdAt: 2 },
            } }),
        } });
        await keepAnswer('second', 'turn', 2);
        expect.soft(await count()).toBe(1);
        const permissionStillOpen = await exact();
        expect.soft(permissionStillOpen?.attention.reasons).toContain('permission_required');
        expect.soft(permissionStillOpen?.remainingNativeRequestCountsV1).toMatchObject({
            permission: 1, userAction: 0, sharedActionConfirmation: 0,
        });

        await keepAnswer('nativePermission', 'turn', 2);
        expect.soft(await count()).toBe(0);
        const answered = await exact();
        expect.soft(answered?.attention.reasons).not.toContain('permission_required');
        expect(answered?.remainingNativeRequestCountsV1).toMatchObject({
            permission: 0, userAction: 0, sharedActionConfirmation: 0,
        });
    });

    it.each(['earlier handover', 'legacy answer'] as const)('keeps asking when a queued answer is stale: %s', async scenario => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const sessionId = randomUUID();
        const homeId = randomUUID();
        const installationId = randomUUID();
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId, installationId, metadata: '{}', active: false } });
        const lastActiveAt = new Date();
        const earlierHandover = randomUUID();
        const currentHandover = randomUUID();
        const isHandover = scenario === 'earlier handover';
        const request = { tool: 'AskUserQuestion', kind: 'user_action', arguments: {}, turnId: 'turn', createdAt: 1,
            ...(isHandover ? { currentHandler: { kind: 'person', accountId, handover: { localId: currentHandover, byAccountId: accountId } } } : {}) };
        await db.session.create({ data: {
            id: sessionId, accountId, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', active: false, lastActiveAt,
            publisherGeneration: 1, publisherGenerationLastActiveAt: lastActiveAt,
            runtimeMachineTarget: { homeId, accountId, sessionId, machineId: machine.id, installationId },
            agentState: JSON.stringify({ requests: { question: request } }), pendingUserActionRequestCount: 1,
        } });
        const authentication = createPresentUserSessionAccessAuthentication();
        const count = () => inTx(tx => countSessionPersonalAttentionRowsInTx(tx, { accountId, authentication, where: {} }));
        const exact = () => loadSessionViewerProjection({ accountId, sessionId, authentication });
        const keepAnswer = (position: number, facts: { requestCreatedAt?: number; handoverLocalId?: string }) => db.sessionPendingMessage.create({ data: {
            sessionId, position, localId: randomUUID(), authorAccountId: accountId,
            requestedAction: PENDING_NATIVE_ANSWER_REQUESTED_ACTION,
            content: { t: 'plain', v: { id: 'question', approved: true, turnId: 'turn', ...facts } },
            inputAdmissionReceipt: { v: 1, kind: 'native_answer', method: RPC_METHODS.SESSION_USER_ACTION_ANSWER,
                authorization: { kind: 'session.permission.respond', sessionId,
                    actor: { kind: 'accountUser', accountId, relationship: 'owner' } },
                target: { homeId, machineId: machine.id, accountId, sessionId, installationId } },
        } });

        expect(await count()).toBe(1);
        expect((await exact())?.remainingNativeRequestCountsV1).toMatchObject({ userAction: 1 });
        await keepAnswer(1, isHandover ? { requestCreatedAt: 1, handoverLocalId: earlierHandover } : {});
        if (!isHandover) {
            // Legacy callers may omit the creation time for the original request. The provider then reuses its id in the same turn.
            expect(await count()).toBe(0);
            const replacement = { ...request, createdAt: 2, replacedRequestCreatedAt: 1 };
            await db.session.update({ where: { id: sessionId }, data: { agentStateVersion: 1,
                agentState: JSON.stringify({ requests: { question: replacement } }) } });
        }
        expect.soft(await count()).toBe(1);
        expect.soft((await exact())?.remainingNativeRequestCountsV1).toMatchObject({ userAction: 1 });
        await keepAnswer(2, isHandover ? { requestCreatedAt: 1, handoverLocalId: currentHandover } : { requestCreatedAt: 2 });
        expect(await count()).toBe(0);
        expect((await exact())?.remainingNativeRequestCountsV1).toMatchObject({ userAction: 0 });
    });

    it('asks for the open question of a Session whose process was lost, however long ago, until it is resumed or archived', async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'e2ee' } });
        const longAgo = new Date(Date.now() - 60 * 86_400_000);
        const issue = (code: string) => JSON.stringify({ v: 1, scope: 'primary_session', status: 'failed', code,
            source: 'stream_error', occurredAt: longAgo.getTime() });
        const lost = { accountId, metadata: 'ciphertext', active: false, lastActiveAt: longAgo, createdAt: longAgo, publisherGeneration: 1,
            latestTurnId: 'turn', latestTurnStatus: 'failed', lastRuntimeIssue: issue('session_host_lost') };
        const authentication = createPresentUserSessionAccessAuthentication();
        const count = () => inTx(tx => countSessionPersonalAttentionRowsInTx(tx, { accountId, authentication, where: {} }));
        const reasons = async (sessionId: string) => (await loadSessionViewerProjection({ accountId, sessionId, authentication }))?.attention.reasons;
        const keepAnswer = (sessionId: string, position: number) => db.sessionPendingMessage.create({ data: {
            sessionId, position, localId: randomUUID(), authorAccountId: accountId,
            requestedAction: PENDING_NATIVE_ANSWER_REQUESTED_ACTION, content: { t: 'encrypted', c: 'answer' },
        } });
        // A permission ended with its process, and another failure or a stopped turn leaves nothing to answer.
        for (const data of [
            { pendingPermissionRequestCount: 1 },
            { pendingUserActionRequestCount: 1, lastRuntimeIssue: issue('provider_error') },
            { pendingUserActionRequestCount: 1, latestTurnStatus: 'cancelled' },
        ]) {
            const closed = await db.session.create({ data: { ...lost, tag: randomUUID(), ...data } });
            expect(await reasons(closed.id)).toEqual([]);
        }
        expect(await count()).toBe(0);

        const asking = await db.session.create({ data: { ...lost, tag: randomUUID(), pendingUserActionRequestCount: 1 } });
        expect(await count()).toBe(1);
        expect(await reasons(asking.id)).toEqual(['user_action_required']);
        // Nobody sends a kept answer or Dismiss before the person resumes the Session, so it goes on asking for them.
        await keepAnswer(asking.id, 1);
        expect(await count()).toBe(1);
        expect(await reasons(asking.id)).toEqual(['user_action_required']);
        // The resumed runner took the words and closed the old question.
        await db.session.update({ where: { id: asking.id }, data: { active: true, lastActiveAt: new Date(), pendingUserActionRequestCount: 0 } });
        expect(await count()).toBe(0);
        expect(await reasons(asking.id)).toEqual([]);

        // An answer kept while the computer only seemed to be away: the process turns out to be lost, so it needs a resume too.
        const away = await db.session.create({ data: { ...lost, tag: randomUUID(), pendingUserActionRequestCount: 1,
            latestTurnStatus: null, lastRuntimeIssue: null } });
        await keepAnswer(away.id, 1);
        expect(await reasons(away.id)).toEqual([]);
        await db.session.update({ where: { id: away.id }, data: { latestTurnStatus: 'failed', lastRuntimeIssue: issue('session_host_lost') } });
        expect(await count()).toBe(1);
        expect(await reasons(away.id)).toEqual(['user_action_required']);
        await db.session.update({ where: { id: away.id }, data: { archivedAt: new Date() } });
        expect(await count()).toBe(0);

        const several = await db.session.create({ data: { ...lost, tag: randomUUID(), pendingUserActionRequestCount: 1, pendingPermissionRequestCount: 1 } });
        await keepAnswer(several.id, 1);
        await keepAnswer(several.id, 2);
        expect(await count()).toBe(1);
        expect(await reasons(several.id)).toEqual(['user_action_required']);
        await db.session.update({ where: { id: several.id }, data: { archivedAt: new Date() } });
        expect(await count()).toBe(0);
        expect(await reasons(several.id)).toEqual([]);
    });
});
