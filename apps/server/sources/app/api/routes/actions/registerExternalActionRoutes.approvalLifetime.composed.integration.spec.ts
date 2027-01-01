import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { request as httpRequest } from 'node:http';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Server } from 'socket.io';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { createExternalActionDaemonDispatchResponse, ExternalActionDaemonDispatchRequestSchema, ExternalActionResponseEnvelopeV1Schema,
    prepareExternalActionResponseEnvelopeV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { auth } from '@/app/auth/auth';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { enqueuePendingMessage, projectPendingInputAdmissionResult } from '@/app/session/pending/pendingMessageService';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';

function deferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    const promise = new Promise<T>(accept => { resolve = accept; });
    return { promise, resolve };
}

describe('approval decision HTTP observation lifetime', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-approval-lifetime-', initAuth: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true' } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it.each(['approval.request.decide', 'deployments.deploy', 'session.spawn_new'] as const)(
        'preserves the decision and a pressed deploy but retains ordinary Action cancellation after an HTTP disconnect (%s)', async actionId => {
            const account = await db.account.create({ data: { encryptionMode: 'plain' } });
            const keys = installationKeyPairFixture();
            const machineId = randomUUID();
            const machine = await db.machine.create({ data: { id: machineId, accountId: account.id,
                metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
                installationId: randomUUID(), installationMlDsa65PublicKey: keys.publicKey, active: true,
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
            const targetLinkId = randomUUID(), environmentId = randomUUID();
            if (actionId === 'deployments.deploy') {
                const source = await db.projectSource.create({ data: { createdByAccountId: account.id, name: 'Shop',
                    owner: { kind: 'account', accountId: account.id }, audience: [], attachments: [] } });
                const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: account.id,
                    header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
                const content = { contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
                await db.deploymentEnvironment.create({ data: { id: environmentId, projectSourceId: source.id,
                    createdByAccountId: account.id, controllerMachineId: machineId, protection: 'nonProduction',
                    purpose: 'standard', deployerMode: 'managers', ...content } });
                await db.deploymentTargetLink.create({ data: { id: targetLinkId, environmentId, createdByAccountId: account.id,
                    role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer', state: 'configured',
                    machines: { create: [{ machineId, installationId: machine.installationId!, position: 0, state: 'active' }] }, ...content } });
                await db.deploymentEnvironment.update({ where: { id: environmentId }, data: { runtimeTargetLinkId: targetLinkId } });
            }
            const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const homeId = await getOrCreateServerIdentityId();
            const draftInput = { discussionId: 'discussion', localId: 'answer',
                content: { v: 1 as const, parts: [{ t: 'text' as const, text: 'Private answer' }] },
                replyTarget: { kind: 'message' as const, messageId: 'question' } };
            let stored = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
                createdBy: { surface: 'agent', sessionId: 'participant' }, discussionDraftReview: true,
                actionId: 'discussion.reply', actionArgs: draftInput, summary: 'Post answer',
                approval: { flow: 'deferred', result: 'required' }, executionOriginV1: { v: 1,
                    authority: 'account_automation', surface: 'agent', serverId: 'daemon-home', serverIdentityId: homeId,
                    accountId: account.id, machineId, sessionId: 'participant', actionId: 'discussion.reply', requestId: 'answer',
                    caller: { kind: 'host' }, discussionReplyReturn: { serverId: homeId,
                        requestLocalId: 'original', acceptedTurnId: 'original-turn' } } });
            let publicationCount = 0;
            // Only persistence, external current-Home/installation observation and
            // Discussion HTTP transport are boundaries. Domain admission,
            // decision/CAS/claim/replay use the real Protocol owner.
            const executor = createActionExecutor({
                approvalsGet: async () => stored,
                approvalsUpdate: async ({ request }) => {
                    const transition = decideApprovalRequestTransition(stored, request);
                    if (!transition.ok) return transition;
                    stored = ApprovalRequestV2Schema.parse(request);
                    return { ok: true };
                },
                isApprovalExecutionOriginCurrent: async ({ signal }) => !signal?.aborted,
                discussionAction: async ({ actionId: discussionActionId }) => {
                    if (discussionActionId === 'discussion.participants.list') return {
                        discussionId: 'discussion', ownerAccountId: account.id, access: 'owner', grants: [],
                        participants: [{ participant: { kind: 'session', sessionId: 'participant' },
                            answerPolicy: 'drafts_for_approval', createdAt: 1 }],
                    };
                    publicationCount += 1;
                    return { v: 1, serverId: 'daemon-home', messageSeq: 2, message: {
                        id: 'answer-message', discussionId: 'discussion', localId: 'answer', seq: 2,
                        authorAccountId: null, accountActor: null, producerV1: null, content: draftInput.content,
                        mentionedAccountIds: [], createdAt: 2, messageRef: { kind: 'discussion',
                            discussion: { serverId: 'daemon-home', discussionId: 'discussion' }, messageId: 'answer-message' } } };
                },
            } satisfies Partial<ActionExecutorDeps> as ActionExecutorDeps);
            const reachedDaemon = deferred<void>();
            const releaseDaemon = deferred<void>();
            const responseClosed = deferred<void>();
            const settled = deferred<void>();
            let daemonSignal: AbortSignal | undefined;
            let execution: Awaited<ReturnType<typeof executor.execute>> | undefined;
            const io = new Server();
            const dispatch = createExternalActionDaemonDispatcher({ io,
                // The network boundary parks after real Home auth/placement, just
                // before the receiving daemon begins its actual decision owner.
                forwardRpc: async call => {
                    const request = ExternalActionDaemonDispatchRequestSchema.parse(call.callParams);
                    daemonSignal = call.cancellation?.signal;
                    reachedDaemon.resolve();
                    await releaseDaemon.promise;
                    execution = actionId === 'approval.request.decide'
                        ? await executor.execute('approval.request.decide', request.envelope.v === 1 ? request.envelope.input : {}, {
                            surface: 'ui', authority: request.principal.authority, serverId: 'daemon-home',
                            serverIdentityId: homeId, runtimeAccountId: account.id,
                            ...(daemonSignal ? { signal: daemonSignal } : {}),
                        })
                        : { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
                    settled.resolve();
                    return { ok: true, result: createExternalActionDaemonDispatchResponse(prepareExternalActionResponseEnvelopeV1({
                        v: 1, actionId, requestId: request.envelope.requestId, execution })) };
                },
            });
            const app = createAuthenticatedTestApp({ authentication: 'real' });
            app.addHook('onRequest', async (_request, reply) => { reply.raw.once('close', () => responseClosed.resolve()); });
            registerExternalActionRoutes(app, { dispatch });
            const origin = await app.listen({ host: '127.0.0.1', port: 0 });
            let answered: number | undefined;
            const client = httpRequest(`${origin}/v1/actions/${actionId}`, { method: 'POST', headers: {
                authorization: `Bearer ${token}`, 'content-type': 'application/json',
            } });
            client.on('response', reply => { answered = reply.statusCode; reachedDaemon.resolve(); });
            client.on('error', () => { /* A destroyed reviewing browser has no response observer. */ });
            try {
                // Canonical public spawn operands admitted since 6324db8cb34a.
                client.end(JSON.stringify({ v: 1, requestId: randomUUID(), target: { kind: 'machine', machineId },
                    input: actionId === 'approval.request.decide' ? { artifactId: 'private-draft', decision: 'approve' }
                        : actionId === 'deployments.deploy' ? { serverId: 'daemon-home', environmentId, targetLinkId }
                        : { directory: { kind: 'path', path: '/workspace' },
                        agentTarget: { kind: 'agent', identity: { pluginId: 'native.agent', localId: 'agent' } } } }));
                await reachedDaemon.promise;
                expect(answered, 'refused before it reached the computer').toBeUndefined();
                client.destroy();
                await responseClosed.promise;
                releaseDaemon.resolve();
                await settled.promise;
                if (actionId === 'approval.request.decide') {
                    expect(daemonSignal?.aborted ?? false).toBe(false);
                    expect(execution, JSON.stringify(execution)).toMatchObject({ ok: true, result: { status: 'executed' } });
                    expect(stored).toMatchObject({ status: 'executed', execution: { ok: true } });
                    expect(publicationCount).toBe(1);
                } else if (actionId === 'deployments.deploy') {
                    // Closing the page, a phone going to sleep or a changed network never takes back a pressed deploy.
                    expect(daemonSignal?.aborted ?? false).toBe(false);
                } else {
                    expect(daemonSignal?.aborted).toBe(true);
                    expect(stored.status).toBe('open');
                    expect(publicationCount).toBe(0);
                }
            } finally {
                releaseDaemon.resolve();
                client.destroy();
                await app.close();
            }
        });

    it('stores a Session Send after its HTTP caller disconnects and rejoins the same input on retry', async () => {
        const actionId = SESSION_MESSAGE_SEND_ACTION_ID_V1;
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const installationId = randomUUID();
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id,
            metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            installationId, installationMlDsa65PublicKey: installationKeyPairFixture().publicKey, active: true,
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
                sessionInputAdmission: { protocolVersions: [1, 2] } } } });
        const homeId = await getOrCreateServerIdentityId();
        const sessionId = randomUUID();
        await db.session.create({ data: { id: sessionId, accountId: account.id, tag: randomUUID(),
            metadata: '{}', encryptionMode: 'plain', runtimeMachineTarget: {
                homeId, accountId: account.id, sessionId, machineId: machine.id, installationId,
            } } });
        await db.accessKey.create({ data: { accountId: account.id, machineId: machine.id, sessionId, data: 'binding' } });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
        const path = `/v1/actions/${actionId}`;
        const input = { sessionId, localId: randomUUID(), message: 'Continue the handover here', reply: 'none' };
        const envelope = () => ({ v: 1, requestId: randomUUID(), target: { kind: 'machine', machineId: machine.id }, input });
        const first = envelope();
        const reachedDaemon = deferred<void>();
        const releaseDaemon = deferred<void>();
        const responseClosed = deferred<void>();
        const settled = deferred<unknown>();
        const dispatch = createExternalActionDaemonDispatcher({ io: new Server(),
            // Substitute the daemon transport. The dispatched operands feed the real Pending writer.
            forwardRpc: async call => {
                const request = ExternalActionDaemonDispatchRequestSchema.parse(call.callParams);
                const isFirst = request.envelope.requestId === first.requestId;
                if (isFirst) {
                    reachedDaemon.resolve();
                    await releaseDaemon.promise;
                }
                try {
                    const execution = await (async () => {
                        if (call.cancellation?.signal.aborted) {
                            return { ok: false as const, errorCode: 'cancelled', error: 'cancelled' };
                        }
                        if (request.envelope.v !== 1) throw new Error('Expected a plain Session Send');
                        const send = getActionSpec(actionId).inputSchema.parse(request.envelope.input);
                        if (!('message' in send) || typeof send.sessionId !== 'string' || !send.localId) {
                            throw new Error('Expected a text message with a retained localId');
                        }
                        const write = await enqueuePendingMessage({
                            actorUserId: request.principal.accountId, authentication: createPresentUserSessionAccessAuthentication(),
                            sessionId: send.sessionId, localId: send.localId, targetMachineId: machine.id, messageRole: 'user',
                            requestedAction: { v: 1, kind: 'steer_if_active' },
                            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: send.message } } },
                        });
                        expect(write, JSON.stringify(write)).toMatchObject({ ok: true });
                        return { ok: true as const, result: projectPendingInputAdmissionResult(send.localId, write) };
                    })();
                    if (isFirst) settled.resolve(execution);
                    return { ok: true, result: createExternalActionDaemonDispatchResponse(prepareExternalActionResponseEnvelopeV1({
                        v: 1, actionId, requestId: request.envelope.requestId, execution })) };
                } catch (error) {
                    if (isFirst) settled.resolve(error);
                    throw error;
                }
            },
        });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        app.addHook('onRequest', async (_request, reply) => { reply.raw.once('close', () => responseClosed.resolve()); });
        registerExternalActionRoutes(app, { dispatch });
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        const client = httpRequest(`${origin}${path}`, { method: 'POST', headers });
        const answered = new Promise<number | undefined>(resolve => {
            client.on('response', reply => { reply.resume(); resolve(reply.statusCode); });
            client.on('error', () => resolve(undefined));
        });

        try {
            client.end(JSON.stringify(first));
            expect(await Promise.race([reachedDaemon.promise, answered]), 'request answered before dispatch').toBeUndefined();
            client.destroy();
            await responseClosed.promise;
            releaseDaemon.resolve();
            expect(await settled.promise).toMatchObject({ ok: true, result: { localId: input.localId } });

            const readStored = () => db.sessionPendingMessage.findMany({ where: { sessionId } });
            const stored = await readStored();
            expect(stored).toMatchObject([{ localId: input.localId,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: input.message } } } }]);
            const retry = await app.inject({ method: 'POST', url: path, headers, payload: envelope() });
            expect(retry.statusCode, retry.body).toBe(200);
            expect(ExternalActionResponseEnvelopeV1Schema.parse(retry.json()).execution).toMatchObject({
                ok: true, result: { status: 'alreadyAccepted', localId: input.localId },
            });
            expect(await readStored()).toEqual(stored);
        } finally {
            releaseDaemon.resolve();
            client.destroy();
            await app.close();
        }
    });
});
