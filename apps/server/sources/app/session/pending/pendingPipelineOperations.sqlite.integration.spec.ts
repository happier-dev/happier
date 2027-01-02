import { INPUT_STOPPED_BEFORE_READ, INPUT_STOPPED_DELIVERY_UNCERTAIN } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { registerSessionMessageRoutes } from '@/app/api/routes/session/registerSessionMessageRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { eventRouter } from '@/app/events/eventRouter';
import { publishAcceptedPendingSettlement, publishPendingInputAdmissionSettlement } from './publishPendingSettlement';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { buildAttachmentMessageMeta, buildUploadedAttachment } from '@happier-dev/protocol/messages/structured/sessionAttachmentsInputV1';
import { buildReviewCommentsV1MessageMeta } from '@happier-dev/protocol/messages/structured/reviewCommentsInput';
import { withParticipantRecipientV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import { WORKER_UPDATE_META_KIND_V1 } from '@happier-dev/protocol/messages/structured/HappierMetaEnvelope';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { encodeSessionTeamCredentialSlotKeyV1 } from '@happier-dev/protocol/teams';
import { createPlannedSessionTeamCredentialFixture } from '@/app/teams/credentials/sessionBinding.testkit';
import { readSessionMemoryPushedFactsV1 } from '@happier-dev/protocol/changes';
import { isHostSentInput, isHostWrittenInput } from '@happier-dev/session-core/messages';
import { CONTINUATION_LOCAL_ID_PREFIX, deriveManagerNoticeLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import {
    buildProtectedSessionInputTextRecordV1, buildTrustedHostSessionInputAdmissionV1, projectSettledSessionInputMeta,
    readSessionInputRequest, settleSessionInputRequest,
} from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { WorkerUpdateV1Schema } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { db, getActivePrismaRuntime } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { drainHomeCloudPendingInputs } from '@/app/session/cloud/drainHomeCloudPendingInputs';
import { enqueueAdmittedHomeCloudInput } from '@/app/session/cloud/enqueueAdmittedHomeCloudInput';
import { createHomeCloudTurnPort } from '@/app/session/cloud/homeCloudTurnPort';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { applySessionTurnMutation } from '@/app/session/sessionWriteService';
import { readCommittedSessionMessageInTx } from '@/app/session/messages/readCommittedSessionMessage';
import { inTx } from '@/storage/inTx';
import { publishSessionTurnMutationUpdate } from '@/app/session/turns/publishSessionTurnMutationUpdate';
import { readSessionDetail } from '@/app/api/routes/session/registerSessionListingRoutes';
import { evaluateAccountStoredContentCompatibility } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { parseAccountStoredContentCompatibilityHttpHeadersV1 } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { createFakeSocket } from '@/app/api/testkit/socketHarness';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { publishSessionUsageLimitWaitInTx } from '@/app/session/metadata/sessionUsageLimitWait';
import { blockPendingDelivery, deletePendingMessage, discardPendingMessage, enqueuePendingMessage, listPendingMessages, materializeNextPendingMessage, resolveAcceptedPendingDelivery, restorePendingMessage, sendPendingDeliveryAsNew, settlePendingInputAdmission, updatePendingMessage, updatePendingRequestedAction } from './pendingMessageService';

const SERVER_IDENTITY_ID = 'srv_01234567890123456789012345678901';
const authentication = createPresentUserSessionAccessAuthentication();

/** Prisma operations per hot-turn event on the shipped SQLite light server (real IO, observed at Prisma's request adapter). */
describe('pending pipeline operations per turn event (real SQLite)', () => {
    let harness: LightSqliteHarness;
    const statementKinds = new AsyncLocalStorage<string[]>();
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-pending-pipeline-ops-', initAuth: false,
            onSqliteStatementAttempt: sql => { statementKinds.getStore()?.push(sql.trimStart().split(/\s+/, 1)[0].toUpperCase()); },
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
                HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID } });
    }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });
    afterEach(() => { harness.resetEnv(); });

    /** The turn harness shape: an owner's Session placed on the owner's own installed Machine. */
    async function placedSession() {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } }, operationProtocolCapabilitiesRevision: 1 } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', active: true } });
        await db.accessKey.create({ data: { accountId: owner.id, sessionId: session.id, machineId: machine.id, data: 'private-key-ciphertext' } });
        await db.session.update({ where: { id: session.id }, data: { runtimeMachineTarget: {
            homeId: SERVER_IDENTITY_ID, accountId: owner.id, sessionId: session.id, machineId: machine.id, installationId: machine.installationId,
        } } });
        return { owner, machine, session };
    }

    it.each(['text', 'picture-only'] as const)('resolves a live %s Message Action reference before and after provider acceptance', async kind => {
        const { owner, machine, session } = await placedSession();
        const socket = createFakeSocket() as unknown as Socket;
        const presence = createSessionPublisherPresence();
        const binding = { accountId: owner.id, sessionId: session.id, machineId: machine.id };
        const registered = await presence.registerPublisher({ socket, binding,
            completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registered.status !== 'registered') throw new Error('Expected the placed publisher to be admitted');
        const publisherAuthority = { ...binding, committedFence: registered.committedFence };
        const localId = randomUUID();
        const turnId = randomUUID();
        const context = { actorUserId: owner.id, sessionId: session.id };
        const picture = buildUploadedAttachment({
            id: 'uploaded-picture', name: 'Screenshot.png', mimeType: 'image/png',
            path: 'uploads/Screenshot.png', sizeBytes: 42,
            attachmentHandle: { v: 1, sessionId: session.id, id: 'picture-storage-handle' },
        });
        const content = { t: 'plain', v: { role: 'user',
            content: { type: 'text', text: kind === 'text' ? 'Follow-up prompt' : 'Agent-facing input' },
            ...(kind === 'picture-only' ? { meta: {
                displayText: formatInlineReferenceTokenV1({ label: 'Image #1', ref: `attachment:${picture.id}` }),
                ...buildAttachmentMessageMeta([picture]),
            } } : {}),
        } } as const;

        expect(await enqueuePendingMessage({ ...context, authentication, localId, messageRole: 'user',
            requestedAction: { v: 1, kind: 'send_now' }, content })).toMatchObject({ ok: true, didWrite: true });
        expect(await materializeNextPendingMessage({ ...context, publisherAuthority, deliveryState: 'provider',
            deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' })).toMatchObject({ ok: true, didMaterialize: true });
        const admitted = await settlePendingInputAdmission({ ...context, publisherAuthority, localId,
            decision: { kind: 'admit', finalContent: content } });
        expect(admitted).toMatchObject({ ok: true, result: { status: 'accepted' } });
        if (!admitted.ok || !admitted.message) throw new Error('Expected admission to publish the transcript input');
        const messageId = admitted.message.id;

        const emit = vi.spyOn(eventRouter, 'emitUpdate');
        function readPublishedReference() {
            const update = emit.mock.calls.map(([event]) => event.payload.body).find(body =>
                (body.t === 'new-message' || body.t === 'message-updated') && body.delivery === 'full' && body.message.id === messageId);
            if (!update || !('message' in update) || !update.message?.messageActionReference) {
                throw new Error('Expected the live transcript update to carry the Message Action reference');
            }
            return update.message.messageActionReference;
        }
        try {
            await publishPendingInputAdmissionSettlement({ ...context, result: admitted });
            const admittedReference = readPublishedReference();

            await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
                async function resolveReference(reference: typeof admittedReference) {
                    const response = await app.inject({ method: 'POST',
                        url: `/v1/sessions/${session.id}/messages/action-reference/resolve`,
                        headers: { 'x-test-user-id': owner.id }, payload: reference });
                    expect(response.statusCode).toBe(200);
                    return response.json();
                }
                const available = { status: 'available', message: { messageId, messageRole: 'user' } };
                expect(await resolveReference(admittedReference)).toMatchObject(available);
                expect(await applySessionTurnMutation({ ...context, authentication, mutation: {
                    v: 1, sessionId: session.id, mutationId: randomUUID(), action: 'begin', turnId,
                    startingInputId: localId, observedAt: Date.now(),
                } })).toMatchObject({ ok: true, didApply: true });
                expect(await resolveReference(admittedReference)).toMatchObject(available);

                const delivery = { kind: 'newTurn', turnId } as const;
                const delivered = await resolveAcceptedPendingDelivery({ ...context, publisherAuthority, localId, acceptedTurn: delivery,
                    acceptedDelivery: { t: 'plain', v: { v: 1, acceptedAtMs: Date.now(), delivery } } });
                expect(delivered).toMatchObject({ ok: true, didResolve: true, message: { id: messageId } });
                emit.mockClear();
                await publishAcceptedPendingSettlement({ ...context, result: delivered });
                expect(await resolveReference(readPublishedReference())).toMatchObject(available);
            });
        } finally {
            emit.mockRestore();
        }
    });

    it.each(['attachments.v1', 'review_comments.v1', WORKER_UPDATE_META_KIND_V1, 'another Run'] as const)(
        'settles a plain Pending Run input using its row target (%s)', async kind => {
            const { owner, machine, session } = await placedSession();
            const binding = { accountId: owner.id, sessionId: session.id, machineId: machine.id };
            const registered = await createSessionPublisherPresence().registerPublisher({
                socket: createFakeSocket() as unknown as Socket, binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 },
            });
            if (registered.status !== 'registered') throw new Error('Expected the placed publisher to be admitted');
            const publisherAuthority = { ...binding, committedFence: registered.committedFence };
            const targetExecutionRunId = `run-${randomUUID()}`;
            const expectedSidechainId = randomUUID();
            const localId = randomUUID();
            const target = { actorUserId: owner.id, sessionId: session.id, targetExecutionRunId };
            const claim = { ...target, publisherAuthority, expectedSidechainId };
            const attachment = buildUploadedAttachment({
                id: 'run-picture', name: 'Screenshot.png', mimeType: 'image/png',
                path: 'uploads/Screenshot.png', sizeBytes: 42,
                attachmentHandle: { v: 1, sessionId: session.id, id: 'picture-storage-handle' },
            });
            const meta = {
                'attachments.v1': buildAttachmentMessageMeta([attachment]),
                'review_comments.v1': buildReviewCommentsV1MessageMeta({ payload: { sessionId: session.id, comments: [] } }),
                [WORKER_UPDATE_META_KIND_V1]: { happier: { kind: WORKER_UPDATE_META_KIND_V1, payload: { workerId: 'helper-run' } } },
                'another Run': {},
            }[kind];
            const content = { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Run input' },
                meta: withParticipantRecipientV1(meta, {
                    kind: 'execution_run', runId: kind === 'another Run' ? `run-${randomUUID()}` : targetExecutionRunId,
                }),
            } } as const;

            expect(await enqueuePendingMessage({ ...target, authentication, localId, messageRole: 'user',
                requestedAction: { v: 1, kind: 'send_now' }, content })).toMatchObject({ ok: true, didWrite: true });
            expect(await materializeNextPendingMessage({ ...claim, deliveryState: 'provider',
                deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' })).toMatchObject({
                ok: true, didMaterialize: true, message: { localId },
            });
            const delivery = { kind: 'newTurn', turnId: randomUUID() } as const;
            const settle = () => resolveAcceptedPendingDelivery({ ...claim, localId, acceptedTurn: delivery,
                acceptedDelivery: { t: 'plain', v: { v: 1, acceptedAtMs: 1, delivery } },
            });
            if (kind === 'another Run') {
                expect(await settle()).toEqual({ ok: false, error: 'transcript-conflict' });
                expect(await db.sessionMessage.findUnique({ where: { sessionId_localId: { sessionId: session.id, localId } } })).toBeNull();
                return;
            }
            const accepted = await settle();
            expect(accepted).toMatchObject({ ok: true, didResolve: true, message: { localId, sidechainId: expectedSidechainId, content } });
            if (!accepted.ok || !accepted.message) throw new Error('Expected settlement to publish the input');
            expect(await settle()).toMatchObject({ ok: true, didResolve: false, message: { id: accepted.message.id } });
        },
    );

    /** Operations caused by `run`, attributed by async context (as the live per-context counter does), so a prior event's after-commit work is excluded. */
    async function operations<T>(run: () => Promise<T>): Promise<{ result: T; operations: string[] }> {
        const observed: string[] = [];
        const context = new AsyncLocalStorage<true>();
        const stop = observeSqliteRequests({ before: request => {
            if (context.getStore()) observed.push(`${request.model ?? 'raw'}.${request.action}`);
        } });
        try {
            return { result: await context.run(true, run), operations: observed };
        } finally { stop(); }
    }

    function send(f: Awaited<ReturnType<typeof placedSession>>) {
        return enqueuePendingMessage({ actorUserId: f.owner.id, authentication, sessionId: f.session.id, localId: randomUUID(),
            requestedAction: { v: 1, kind: 'send_now' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'prompt' } } } });
    }

    const count = (operations: readonly string[], predicate: (operation: string) => boolean) => operations.filter(predicate).length;
    const placementRead = (operation: string) => /^(Machine|ManagedMachine|AccessKey)\./.test(operation);
    const sessionRead = (operation: string) => operation.startsWith('Session.find');

    async function bindTeamModel(sessionId: string, mode: 'direct' | 'brokered') {
        const { team, resource } = await createPlannedSessionTeamCredentialFixture('personal_allowed');
        if (mode === 'direct') {
            await db.teamCredentialResource.update({ where: { id: resource.id }, data: { disclosureCeiling: 'direct_allowed' } });
        }
        await db.sessionTeamCredentialBinding.create({ data: {
            sessionId,
            slotKind: `provider_model:${mode}`,
            slotKey: Buffer.from(encodeSessionTeamCredentialSlotKeyV1({ kind: 'provider_model' })),
            resourceId: resource.id,
            resourceRevision: resource.revision,
        } });
        async function grant(accountId: string) {
            const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId, role: 'member' } });
            await db.teamCredentialMemberGrant.create({ data: { resourceId: resource.id, teamMembershipId: membership.id, deliveryMode: mode } });
            return (status: 'active' | 'suspended') => db.teamMembership.update({ where: { id: membership.id }, data: { status } });
        }
        return { grant, resourceId: resource.id };
    }

    async function inviteEditor(ownerId: string, sessionId: string) {
        const editor = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId, createdByAccountId: ownerId,
            accountId: editor.id, accessLevel: 'edit', canApprovePermissions: false } });
        return editor.id;
    }

    it.each(['continuation', 'manager notice', 'worker update', 'notice'] as const)(
        'keeps the recorded editor and text on %s input while waiting and after delivery', async kind => {
        const { owner, machine, session } = await placedSession();
        const editor = await inviteEditor(owner.id, session.id);
        await db.account.update({ where: { id: editor }, data: { name: 'Bob' } });
        const context = { actorUserId: owner.id, sessionId: session.id };
        const localId = kind === 'continuation' ? CONTINUATION_LOCAL_ID_PREFIX + randomUUID()
            : kind === 'manager notice' ? deriveManagerNoticeLocalId({ sessionId: session.id, version: 1, managerSessionId: null })
                : randomUUID();
        const words = 'Please check the latest changes';
        const workerUpdate = kind === 'worker update' ? WorkerUpdateV1Schema.parse({
            v: 1, workerKind: 'session', workerId: session.id, ownerState: 'settled', wake: 'finished',
            headline: 'Review complete', canInspect: false,
        }) : undefined;
        const content = { t: 'plain', v: buildProtectedSessionInputTextRecordV1({
            text: words, admission: buildTrustedHostSessionInputAdmissionV1('agent'),
            ...(workerUpdate ? { meta: { happier: { kind: WORKER_UPDATE_META_KIND_V1, payload: workerUpdate } } } : {}),
        }) } as const;

        expect(await enqueuePendingMessage({ ...context, actorUserId: editor, authentication, localId,
            messageRole: 'user', requestedAction: { v: 1, kind: 'send_now' }, content })).toMatchObject({ ok: true, didWrite: true });

        const waiting = await listPendingMessages({ ...context, authentication });
        expect(waiting).toMatchObject({ ok: true, pending: [expect.objectContaining({ localId })] });
        if (!waiting.ok) throw new Error('Pending list unavailable');
        const assertEditorLine = (row: typeof waiting.pending[number]) => {
            expect(row).toMatchObject({ localId, content: { t: 'plain', v: { content: { text: words } } },
                accountActor: { accountId: editor, profile: { firstName: 'Bob' } } });
            if (row.content.t !== 'plain') throw new Error('Expected plaintext input');
            const { meta } = row.content.v as typeof content.v;
            const message = { localId: row.localId, meta, accountActor: row.accountActor };
            expect.soft(isHostSentInput(message, owner.id)).toBe(false);
            expect.soft(isHostWrittenInput(message, undefined, owner.id)).toBe(false);
        };
        assertEditorLine(waiting.pending[0]!);

        const binding = { accountId: owner.id, sessionId: session.id, machineId: machine.id };
        const registered = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registered.status !== 'registered') throw new Error('Expected the placed publisher to be admitted');
        const publisherAuthority = { ...binding, committedFence: registered.committedFence };
        const claimed = await materializeNextPendingMessage({ ...context, publisherAuthority, deliveryState: 'provider',
            deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' });
        if (!claimed.ok || !claimed.didMaterialize || claimed.message.content.t !== 'plain') {
            throw new Error('Expected the waiting input to be claimed');
        }
        const claimedRecord = claimed.message.content.v as typeof content.v;
        const request = readSessionInputRequest(claimedRecord.meta);
        if (!request) throw new Error('Expected the claimed input to carry its protected request');
        const inputAdmissionReceipt = claimed.message.inputAdmissionReceipt;
        const authority = settleSessionInputRequest({ request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt });
        const meta = projectSettledSessionInputMeta({ meta: claimedRecord.meta, request, authority, inputAdmissionReceipt });
        expect(await settlePendingInputAdmission({ ...context, publisherAuthority, localId,
            decision: { kind: 'admit', finalContent: { t: 'plain', v: { ...claimedRecord, meta } } } })).toMatchObject({
            ok: true, result: { status: 'accepted' },
        });
        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            const response = await app.inject({ method: 'GET', url: `/v1/sessions/${session.id}/messages`,
                headers: { 'x-test-user-id': owner.id, ...currentAccountStoredContentCompatibilityHeaders } });
            expect(response.statusCode).toBe(200);
            const { messages } = response.json();
            expect(messages).toHaveLength(1);
            assertEditorLine(messages[0]);
        });
    });

    function beginMutation(sessionId: string, turnId: string = randomUUID(), startingInputId?: string) {
        return { v: 1, action: 'begin', sessionId, turnId, startingInputId, mutationId: randomUUID(), observedAt: Date.now() } as const;
    }

    async function expectNoWithdrawnEffect(sessionId: string, localId: string) {
        expect(await db.sessionMessage.findUnique({ where: { sessionId_localId: { sessionId, localId } } })).toBeNull();
        expect(await db.usageEvent.count({ where: { sessionId } })).toBe(0);
    }

    async function placedTeamInput(mode: 'direct' | 'brokered', encryptionMode: 'plain' | 'e2ee') {
        const { owner, machine, session } = await placedSession();
        await db.session.update({ where: { id: session.id }, data: { encryptionMode } });
        const { grant, resourceId } = await bindTeamModel(session.id, mode);
        const setOwnerStatus = await grant(owner.id);
        const binding = { accountId: owner.id, sessionId: session.id, machineId: machine.id };
        const registered = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registered.status !== 'registered') throw new Error('Expected the placed publisher to be admitted');
        const publisherAuthority = { ...binding, committedFence: registered.committedFence };
        const context = { actorUserId: owner.id, sessionId: session.id };
        const content = encryptionMode === 'e2ee' ? { t: 'encrypted', c: 'sealed-by-the-sender' } as const
            : { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'prompt' } } } as const;
        const enqueue = async (localId: string, actorUserId = owner.id, reply?: { mode: 'wait' }) => {
            expect(await enqueuePendingMessage({ ...context, actorUserId, localId, authentication, content, messageRole: 'user',
                requestedAction: { v: 1, kind: 'send_now' }, ...(reply ? { reply } : {}) })).toMatchObject({ ok: true, didWrite: true });
        };
        return {
            owner, session, context, enqueue, grant, resourceId, setOwnerStatus,
            begin: (turnId?: string, startingInputId?: string) => applySessionTurnMutation({
                actorUserId: owner.id, authentication, mutation: beginMutation(session.id, turnId, startingInputId),
            }),
            claim: () => materializeNextPendingMessage({ ...context, publisherAuthority, deliveryState: 'provider',
                deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' }),
            accept: async (localId: string) => {
                expect(await settlePendingInputAdmission({ ...context, localId, publisherAuthority,
                    decision: { kind: 'admit', finalContent: content } })).toMatchObject({ ok: true, result: { status: 'accepted', localId } });
                expect(await resolveAcceptedPendingDelivery({ ...context, publisherAuthority, localId }))
                    .toMatchObject({ ok: true, didResolve: true, message: { localId } });
            },
        };
    }

    it.each([
        ['direct', 'plain'], ['direct', 'e2ee'], ['brokered', 'plain'], ['brokered', 'e2ee'],
    ] as const)('checks a %s Team binding at the first claim of a %s input', async (mode, encryptionMode) => {
        const f = await placedTeamInput(mode, encryptionMode);
        await f.enqueue('handed-out');
        expect(await f.claim()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: 'handed-out', providerAction: 'send' } });

        await f.enqueue('withdrawn', f.owner.id, { mode: 'wait' });
        await f.setOwnerStatus('suspended');
        expect(await f.claim()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: 'handed-out', providerAction: 'send' } });
        await f.accept('handed-out');

        expect(await f.claim()).toMatchObject({ ok: true, didMaterialize: false, pendingStateChanged: true, pendingCount: 0, pendingBlockedCount: 0 });
        expect(await listPendingMessages({ ...f.context, authentication })).toMatchObject({
            ok: true,
            pending: [expect.objectContaining({ localId: 'withdrawn', deliveryStatus: expect.objectContaining({
                status: 'blocked', reason: 'team_access_removed', disposition: 'rejected_before_effect',
                runtimeIssueV1: expect.objectContaining({ code: 'team_access_removed', source: 'team_credential',
                    failureCause: expect.objectContaining({ providerErrorCode: 'access_removed' }) }),
            }) })],
        });
        expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: f.session.id, localId: 'withdrawn' } } }))
            .toMatchObject({ providerAction: null,
                replyProgress: { outcome: { kind: 'failed', runtimeIssueV1: { code: 'team_access_removed' } } } });

        if (mode === 'brokered') {
            const turnId = randomUUID();
            expect(await f.begin(turnId, 'handed-out')).toMatchObject({ ok: true, didApply: true });
            expect(await db.sessionTurn.findUniqueOrThrow({ where: { sessionId_turnId: { sessionId: f.session.id, turnId } } }))
                .toMatchObject({ usageActorAccountId: f.owner.id, teamCredentialResourceId: f.resourceId, credentialDeliveryMode: mode });
        } else {
            expect(await f.begin()).toMatchObject({ ok: false, code: 'session_team_credential_binding_rejected', reason: 'access_removed' });
        }
        await expectNoWithdrawnEffect(f.session.id, 'withdrawn');

        await f.setOwnerStatus('active');
        const sentAgain = await sendPendingDeliveryAsNew({ ...f.context, authentication, localId: 'withdrawn' });
        expect(sentAgain).toMatchObject({ ok: true, didWrite: true });
        if (!sentAgain.ok) throw new Error('Expected Send Again to create a new input');
        expect(await f.claim()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: sentAgain.newLocalId } });
    });

    it.each(['direct', 'brokered'] as const)('hands out an invited editor’s input on a Machine with the owner’s %s Team access', async mode => {
        const f = await placedTeamInput(mode, 'plain');
        const editorId = await inviteEditor(f.owner.id, f.session.id);
        expect(await applySessionTurnMutation({ actorUserId: editorId, authentication, mutation: beginMutation(f.session.id) }))
            .toMatchObject({ ok: false, code: 'session_team_credential_binding_rejected', reason: 'session_owner_mismatch' });
        await f.enqueue('invited-editor', editorId);

        expect(await f.claim()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: 'invited-editor' } });
        await f.accept('invited-editor');
        const turnId = randomUUID();
        expect(await f.begin(turnId)).toMatchObject({ ok: true, didApply: true });
        expect(await db.sessionTurn.findUniqueOrThrow({ where: { sessionId_turnId: { sessionId: f.session.id, turnId } } }))
            .toMatchObject({ usageActorAccountId: f.owner.id, teamCredentialResourceId: f.resourceId, credentialDeliveryMode: mode });
    });

    it.each(['direct', 'brokered'] as const)('blocks an invited Team member’s input after the Machine publisher loses %s access', async mode => {
        const f = await placedTeamInput(mode, 'plain');
        const editorId = await inviteEditor(f.owner.id, f.session.id);
        await f.grant(editorId);
        if (mode === 'brokered') {
            await f.enqueue('accepted', editorId);
            expect(await f.claim()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: 'accepted' } });
            await f.accept('accepted');
        }
        await f.enqueue('invited-member', editorId);
        await f.setOwnerStatus('suspended');

        expect(await f.claim()).toMatchObject({ ok: true, didMaterialize: false, pendingStateChanged: true });
        expect(await listPendingMessages({ ...f.context, authentication })).toMatchObject({
            ok: true, pending: [{ localId: 'invited-member', deliveryStatus: { status: 'blocked', reason: 'team_access_removed' } }],
        });
        if (mode === 'brokered') {
            const turnId = randomUUID();
            expect(await f.begin(turnId, 'accepted')).toMatchObject({ ok: true, didApply: true });
            expect(await db.sessionTurn.findUniqueOrThrow({ where: { sessionId_turnId: { sessionId: f.session.id, turnId } } }))
                .toMatchObject({ usageActorAccountId: f.owner.id, teamCredentialResourceId: f.resourceId, credentialDeliveryMode: mode });
        } else {
            expect(await f.begin()).toMatchObject({ ok: false, code: 'session_team_credential_binding_rejected', reason: 'access_removed' });
        }
        await expectNoWithdrawnEffect(f.session.id, 'invited-member');
    });

    it.each(['direct', 'brokered'] as const)('uses the admitted requester at claim and begin on Home with a %s Team binding', async mode => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', active: true } });
        const placement = { kind: 'home', homeId: await getOrCreateServerIdentityId(), accountId: owner.id, sessionId: session.id } as const;
        const publisher = { ...placement, publisherGeneration: 4n };
        const activeAt = new Date();
        await db.session.update({ where: { id: session.id }, data: { runtimeMachineTarget: placement,
            lastActiveAt: activeAt, publisherGeneration: publisher.publisherGeneration, publisherGenerationLastActiveAt: activeAt } });
        const { grant, resourceId } = await bindTeamModel(session.id, mode);
        await grant(owner.id);
        const removedId = await inviteEditor(owner.id, session.id);
        const allowedId = await inviteEditor(owner.id, session.id);
        const setRemovedStatus = await grant(removedId);
        await grant(allowedId);
        const removedRequester = { accountId: removedId, requestId: 'request-removed', authentication };
        const allowedRequester = { accountId: allowedId, requestId: 'request-allowed', authentication };
        const reportPublicationFailure = (error: unknown) => { throw error; };
        const enqueue = async (localId: string, requester: typeof removedRequester) => {
            expect(await enqueueAdmittedHomeCloudInput({ placement, localId, text: localId, requester, reportPublicationFailure }))
                .toMatchObject({ ok: true, didWrite: true });
        };
        const target = { actorUserId: owner.id, sessionId: session.id, publisherAuthority: publisher };
        const drain = (dispatchTurn: Parameters<typeof drainHomeCloudPendingInputs>[0]['dispatchTurn']) => drainHomeCloudPendingInputs({
            publisher, signal: new AbortController().signal, readPermissionCeiling: () => 'default',
            readDispatchSelection: async admission => ({ ok: true, modelRef: 'automatic', sessionSelection: admission?.sessionSelection }),
            reportPublicationFailure,
            dispatchTurn,
        });
        if (mode === 'brokered') {
            await enqueue('accepted', removedRequester);
            await drain(async ({ turn, localId }) => {
                expect(localId).toBe('accepted');
                expect(turn.requester?.accountId).toBe(removedId);
                expect(await resolveAcceptedPendingDelivery({ ...target, localId }))
                    .toMatchObject({ ok: true, didResolve: true, message: { localId } });
            });
        }
        await enqueue('removed', removedRequester);
        await enqueue('allowed', allowedRequester);
        await setRemovedStatus('suspended');

        const dispatched: string[] = [];
        await drain(async ({ turn, localId }) => {
            dispatched.push(localId);
            const mutation = beginMutation(session.id, randomUUID(), localId);
            await createHomeCloudTurnPort(publisher).enqueueSessionTurnMutation(mutation, turn.requester);
            expect(await db.sessionTurn.findUniqueOrThrow({ where: { sessionId_turnId: { sessionId: session.id, turnId: mutation.turnId } } }))
                .toMatchObject({ usageActorAccountId: allowedId, teamCredentialResourceId: resourceId, credentialDeliveryMode: mode });
            expect(await resolveAcceptedPendingDelivery({ ...target, localId })).toMatchObject({ ok: true, didResolve: true });
        });
        expect(dispatched).toEqual(['allowed']);
        expect(await listPendingMessages({ actorUserId: owner.id, sessionId: session.id, authentication })).toMatchObject({
            ok: true, pending: [{ localId: 'removed', deliveryStatus: { status: 'blocked', reason: 'team_access_removed' } }],
        });
        if (mode === 'brokered') {
            const mutation = beginMutation(session.id, randomUUID(), 'accepted');
            expect(await applySessionTurnMutation({ homePublisher: publisher, homeTurnRequester: removedRequester, mutation }))
                .toMatchObject({ ok: true, didApply: true });
            expect(await db.sessionTurn.findUniqueOrThrow({ where: { sessionId_turnId: { sessionId: session.id, turnId: mutation.turnId } } }))
                .toMatchObject({ usageActorAccountId: removedId, teamCredentialResourceId: resourceId, credentialDeliveryMode: mode });
        } else {
            expect(await applySessionTurnMutation({ homePublisher: publisher, homeTurnRequester: removedRequester, mutation: beginMutation(session.id) }))
                .toMatchObject({ ok: false, code: 'session_team_credential_binding_rejected', reason: 'access_removed' });
        }
        await expectNoWithdrawnEffect(session.id, 'removed');
    });

    it.each(['provider_rejected_before_acceptance', 'provider_unavailable_before_acceptance'] as const)(
        'clears a claimed automatic Continue on %s and keeps a refused typed input',
        async reason => {
            const { owner, machine, session } = await placedSession();
            const context = { actorUserId: owner.id, sessionId: session.id };
            const continuation = CONTINUATION_LOCAL_ID_PREFIX + randomUUID();
            const binding = { accountId: owner.id, sessionId: session.id, machineId: machine.id };
            const registered = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
                binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
            if (registered.status !== 'registered') throw new Error('Expected the placed publisher to be admitted');
            const publisherAuthority = { ...binding, committedFence: registered.committedFence };
            const claim = () => materializeNextPendingMessage({ ...context, deliveryState: 'provider',
                deliveryTiming: 'after_foreground_ready', foregroundState: 'ready', publisherAuthority });
            const content = (text: string) => ({ t: 'plain', v: { role: 'user', content: { type: 'text', text } } } as const);
            const send = async (localId: string, text: string) => {
                expect(await enqueuePendingMessage({ ...context, authentication, localId, messageRole: 'user',
                    requestedAction: { v: 1, kind: 'enqueue' }, content: content(text) })).toMatchObject({ ok: true, didWrite: true });
            };
            const block = (localId: string) => blockPendingDelivery({ ...context, publisherAuthority, localId, reason });

            await send(continuation, 'Continue where you left off');
            expect(await claim()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: continuation } });
            await send('typed-before-stop', 'first');
            const settled = await block(continuation);
            await send('typed-after-stop', 'second');

            expect.soft(settled).toMatchObject({ ok: true, didUpdate: true, pendingCount: 1, pendingBlockedCount: 0 });
            expect.soft(await block(continuation)).toMatchObject({ ok: true, didUpdate: false, pendingCount: 2, pendingBlockedCount: 0 });
            expect(await claim()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: 'typed-before-stop' } });
            expect(await settlePendingInputAdmission({ ...context, publisherAuthority, localId: 'typed-before-stop',
                decision: { kind: 'admit', finalContent: content('first') } })).toMatchObject({ ok: true, result: { status: 'accepted' } });
            expect(await resolveAcceptedPendingDelivery({ ...context, publisherAuthority, localId: 'typed-before-stop' }))
                .toMatchObject({ ok: true, didResolve: true });
            expect(await claim()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: 'typed-after-stop' } });
            expect(await block('typed-after-stop')).toMatchObject({ ok: true, didUpdate: true, pendingCount: 1, pendingBlockedCount: 1 });
        },
    );

    it.each([false, true])('only releases a successor past uncertain steer custody after the person stopped it (%s)', async stopped => {
        const { owner, machine, session } = await placedSession();
        const binding = { accountId: owner.id, sessionId: session.id, machineId: machine.id };
        const registered = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registered.status !== 'registered') throw new Error('Expected the placed publisher to be admitted');
        const publisherAuthority = { ...binding, committedFence: registered.committedFence };
        const actor = { actorUserId: owner.id, sessionId: session.id };
        const queue = (localId: string, kind: 'enqueue' | 'steer_now' = 'enqueue') => enqueuePendingMessage({ ...actor, localId, authentication,
            messageRole: 'user', requestedAction: { v: 1, kind },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: localId } } } });
        const claim = (foregroundState: 'active_steerable' | 'ready' = 'ready') => materializeNextPendingMessage({ ...actor, deliveryState: 'provider',
            deliveryTiming: 'after_foreground_ready', foregroundState, publisherAuthority });
        await queue('second', 'steer_now');
        expect(await claim('active_steerable')).toMatchObject({ ok: true, didMaterialize: true, message: { localId: 'second' } });
        expect(await blockPendingDelivery({ ...actor, localId: 'second', publisherAuthority, reason: 'delivery_outcome_uncertain',
            ...(stopped ? { runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed',
                source: 'agent_session_error', code: INPUT_STOPPED_DELIVERY_UNCERTAIN, occurredAt: Date.now() } } : {}),
        })).toMatchObject({ ok: true, didUpdate: true });
        await queue('third');
        const next = await claim();
        expect(next).toMatchObject(stopped
            ? { ok: true, didMaterialize: true, message: { localId: 'third' } }
            : { ok: true, didMaterialize: false, deferredReason: 'waiting_for_predecessor' });
        if (stopped) {
            const successor = { ...actor, publisherAuthority, localId: 'third' };
            expect(await settlePendingInputAdmission({ ...successor, decision: { kind: 'admit',
                finalContent: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'third' } } } } }))
                .toMatchObject({ ok: true, result: { status: 'accepted' } });
            expect(await resolveAcceptedPendingDelivery(successor)).toMatchObject({ ok: true, didResolve: true });
            expect(await claim()).toMatchObject({ ok: true, didMaterialize: false });
        }
        expect(await listPendingMessages({ ...actor, authentication })).toMatchObject({ ok: true, pending: expect.arrayContaining([
            expect.objectContaining({
                localId: 'second', status: 'queued',
                deliveryStatus: expect.objectContaining({
                    status: 'blocked', reason: 'delivery_outcome_uncertain',
                    ...(stopped ? { runtimeIssueV1: expect.objectContaining({ code: INPUT_STOPPED_DELIVERY_UNCERTAIN }) } : {}),
                }),
            }),
        ]) });
    });

    it('offers later ordinary input after a definitive attachment refusal and retains exact retry', async () => {
        const { owner, machine, session } = await placedSession();
        const binding = { accountId: owner.id, sessionId: session.id, machineId: machine.id };
        const registered = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registered.status !== 'registered') throw new Error('Expected the placed publisher to be admitted');
        const publisherAuthority = { ...binding, committedFence: registered.committedFence };
        const actor = { actorUserId: owner.id, sessionId: session.id };
        const queue = (localId: string) => enqueuePendingMessage({ ...actor, localId, authentication,
            messageRole: 'user', requestedAction: { v: 1, kind: 'enqueue' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: localId } } } });
        const claim = () => materializeNextPendingMessage({ ...actor, deliveryState: 'provider',
            deliveryTiming: 'after_foreground_ready', foregroundState: 'ready', publisherAuthority });
        const original = { ...actor, localId: 'attachment', publisherAuthority };
        const successor = { ...actor, localId: 'ordinary', publisherAuthority };
        expect(await queue(original.localId)).toMatchObject({ ok: true, didWrite: true });
        expect(await claim()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: original.localId } });
        expect(await blockPendingDelivery({ ...original, reason: 'provider_rejected_before_acceptance',
            runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', source: 'dependency_failure',
                code: 'composer_attachment_resolution_failed', occurredAt: Date.now(),
                failureCause: { phase: 'turn_start', failureReason: 'unknown', code: 'composer_attachment_resolution_failed', retryable: false } },
        })).toMatchObject({ ok: true, didUpdate: true });
        expect(await queue(successor.localId)).toMatchObject({ ok: true, didWrite: true });
        expect(await claim()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: successor.localId } });
        expect(await settlePendingInputAdmission({ ...successor, decision: { kind: 'admit',
            finalContent: { t: 'plain', v: { role: 'user', content: { type: 'text', text: successor.localId } } } } }))
            .toMatchObject({ ok: true, result: { status: 'accepted' } });
        expect(await resolveAcceptedPendingDelivery(successor)).toMatchObject({ ok: true, didResolve: true });
        expect(await claim()).toMatchObject({ ok: true, didMaterialize: false });
        expect(await listPendingMessages({ ...actor, authentication })).toMatchObject({ ok: true, pending: expect.arrayContaining([
            expect.objectContaining({ localId: original.localId, status: 'queued',
                deliveryStatus: expect.objectContaining({ status: 'blocked', reason: 'provider_rejected_before_acceptance' }) }),
        ]) });
        expect(await updatePendingRequestedAction({ ...actor, localId: original.localId, authentication,
            requestedAction: { v: 1, kind: 'send_now' } })).toMatchObject({ ok: true, didUpdate: true });
        expect(await claim()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: original.localId } });
    });

    it.each(['accepted', 'refused before acceptance'] as const)(
        'offers the waiting person’s input when quota clears without a continuation (%s)', async failure => {
        const { owner, machine, session } = await placedSession();
        const binding = { accountId: owner.id, sessionId: session.id, machineId: machine.id };
        const registered = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registered.status !== 'registered') throw new Error('Expected the placed publisher to be admitted');
        const publisherAuthority = { ...binding, committedFence: registered.committedFence };
        const actor = { actorUserId: owner.id, sessionId: session.id };
        const original = { ...actor, localId: randomUUID(), publisherAuthority };
        const person = { ...actor, localId: randomUUID() };
        const sendInput = (input: typeof person, text: string) => enqueuePendingMessage({ ...input, authentication,
            messageRole: 'user', requestedAction: { v: 1, kind: 'enqueue' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text } } } });
        const claim = () => materializeNextPendingMessage({ ...actor, deliveryState: 'provider',
            deliveryTiming: 'after_foreground_ready', foregroundState: 'ready', publisherAuthority });
        expect(await sendInput(original, 'Workflow input')).toMatchObject({ ok: true, didWrite: true });
        expect(await claim()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: original.localId } });
        const refusal = { v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit',
            code: 'insufficient_quota', occurredAt: Date.now() } as const;
        if (failure === 'refused before acceptance') {
            expect(await blockPendingDelivery({ ...original, reason: 'provider_rejected_before_acceptance',
                runtimeIssueV1: refusal })).toMatchObject({ ok: true, didUpdate: true });
        } else {
            expect(await settlePendingInputAdmission({ ...original, decision: { kind: 'admit',
                finalContent: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Workflow input' } } } } }))
                .toMatchObject({ ok: true, result: { status: 'accepted' } });
            expect(await resolveAcceptedPendingDelivery(original)).toMatchObject({ ok: true, didResolve: true });
        }
        const publishWait = (intentRevision: number, wait: Parameters<typeof publishSessionUsageLimitWaitInTx>[1]['wait']) =>
            inTx(tx => publishSessionUsageLimitWaitInTx(tx, { sessionId: session.id, accountId: owner.id,
                archived: false, intentRevision, wait }));
        await publishWait(1, { status: 'armed', dueAtMs: Date.now() + 60_000 });
        expect(await sendInput(person, 'Person already waiting')).toMatchObject({ ok: true, didWrite: true });
        expect(await claim()).toMatchObject({ ok: true, didMaterialize: false, deferredReason: 'waiting_for_quota_reset' });

        const stop = (occurredAt: number) => blockPendingDelivery({ ...actor, localId: original.localId, authentication,
            reason: 'provider_rejected_before_acceptance',
            runtimeIssueV1: { ...refusal, code: INPUT_STOPPED_BEFORE_READ, occurredAt },
        });
        expect(await stop(refusal.occurredAt - 1)).toMatchObject({ ok: false,
            error: failure === 'accepted' ? 'not-found' : 'delivery-settlement-conflict' });
        if (failure === 'refused before acceptance') {
            expect(await stop(refusal.occurredAt)).toMatchObject({ ok: true, didUpdate: true });
            expect(await stop(refusal.occurredAt)).toMatchObject({ ok: true, didUpdate: false });
            expect(await listPendingMessages({ ...actor, authentication })).toMatchObject({ ok: true, pending: expect.arrayContaining([
                expect.objectContaining({ localId: original.localId, deliveryStatus: expect.objectContaining({ runtimeIssueV1: expect.objectContaining({ code: INPUT_STOPPED_BEFORE_READ }) }) }),
                expect.objectContaining({ localId: person.localId, status: 'queued' }),
            ]) });
        } else {
            expect(await stop(refusal.occurredAt)).toMatchObject({ ok: false, error: 'not-found' });
        }
        // Isolate Home's decision after the owner's cancelled wait has reached its projection.
        await publishWait(2, { status: 'cleared', dueAtMs: null });
        expect(await claim()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: person.localId } });
    });

    it.each([1, 5, 20])('measures a scalar claim with %i waiting messages', async waiting => {
        const { owner, machine, session } = await placedSession();
        const binding = { accountId: owner.id, sessionId: session.id, machineId: machine.id };
        const registered = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registered.status !== 'registered') throw new Error('Expected the placed publisher to be admitted');
        const context = { actorUserId: owner.id, sessionId: session.id };
        for (let index = 0; index < waiting; index++) {
            const localId = `pending-${index}`;
            expect(await enqueuePendingMessage({ ...context, authentication, localId, messageRole: 'user',
                requestedAction: { v: 1, kind: 'enqueue' },
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: localId } } },
            })).toMatchObject({ ok: true, didWrite: true });
        }
        const sql: string[] = [];
        const measured = await statementKinds.run(sql, () => operations(() => materializeNextPendingMessage({ ...context, deliveryState: 'provider',
            deliveryTiming: 'after_foreground_ready', foregroundState: 'ready',
            publisherAuthority: { ...binding, committedFence: registered.committedFence } })));
        expect(measured.result).toMatchObject({ ok: true, didMaterialize: true, message: { localId: 'pending-0' } });
        expect(sql.length).toBeGreaterThan(0);
        process.stdout.write(`STEERMANY_SCALAR_SQLITE_OPS waiting=${waiting} sql=${sql.length} requests=${measured.operations.length} statements=${sql.join(',')}\n`);
    });

    it('sends one message deciding the Machine target once', async () => {
        const f = await placedSession();
        await send(f);
        const measured = await operations(() => send(f));
        expect(measured.result).toMatchObject({ ok: true, activationTarget: { machinePublication: { target: { machineId: f.machine.id } } } });
        console.info('PENDING_SEND_OPS', measured.operations.length, JSON.stringify(measured.operations));
        // A Send without helpers has no return bookkeeping. Count reads and writes across the whole path.
        expect(measured.operations).toHaveLength(23);
        // The lock audience reads stored placement and its controllers once (single writer: nothing to re-check);
        // Machine admission runs once under the lock and arming reuses it. RED (HEAD 16752d681eb): 26 placement reads.
        expect(count(measured.operations, placementRead)).toBe(7);
        // One read of each retained row for the localId serves reply, suppression and idempotency checks. RED: 4 + 2.
        expect(count(measured.operations, operation => operation === 'SessionMessage.findUnique')).toBe(1);
        // Reservation reads the counter inside its update and arming uses the locked Session projection.
        expect(count(measured.operations, sessionRead)).toBe(4);
    });

    it('applies one turn status update from one locked Session read and one of the settled result', async () => {
        const f = await placedSession();
        const turnId = `turn-${randomUUID()}`;
        const begun = await operations(() => applySessionTurnMutation({ actorUserId: f.owner.id, authentication, mutation: {
            v: 1, sessionId: f.session.id, mutationId: randomUUID(), action: 'begin', turnId, observedAt: Date.now() - 1_000 } }));
        expect(begun.result).toMatchObject({ ok: true, didApply: true });
        // The Turn's Team credential witness reads every delivery route's binding in one read. RED (HEAD 660e99616d9): 3.
        expect(count(begun.operations, operation => operation.startsWith('SessionTeamCredentialBinding.'))).toBe(1);
        const measured = await operations(() => applySessionTurnMutation({ actorUserId: f.owner.id, authentication, mutation: {
            v: 1, sessionId: f.session.id, mutationId: randomUUID(), action: 'complete', turnId, observedAt: Date.now() } }));
        expect(measured.result).toMatchObject({ ok: true, didApply: true, latestTurnStatus: 'completed' });
        if (!measured.result.ok) throw new Error('Expected the turn status update to apply');
        const appliedResult = measured.result;
        const published = await operations(() => publishSessionTurnMutationUpdate({ sessionId: f.session.id, actorUserId: f.owner.id,
            result: appliedResult }));
        console.info('TURN_STATUS_OPS', measured.operations.length, JSON.stringify(measured.operations), JSON.stringify(published.operations));
        // The after-commit push uses the committed update's own recipient projection. RED (HEAD 660e99616d9): 1 Session read.
        expect(count(published.operations, sessionRead)).toBe(0);
        // Context, storage authority and turn facts share one locked read; the update returns the publication
        // fields; notify-once acceptance stops at one witness read when nobody holds one. RED: 7 Session reads, 4 Account ops.
        // The change row links the Session the update just wrote without an existence read. RED (HEAD 660e99616d9): 2.
        // The second read is the settled Session, and its manager's, for the Finished notice (0dfb183f99e).
        expect(count(measured.operations, sessionRead)).toBe(2);
        expect(count(measured.operations, operation => operation.startsWith('Account.'))).toBe(2);
    });

    it('materializes, settles and accepts one Pending input reading its retained row once per decision', async () => {
        const f = await placedSession();
        const content = { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'prompt' } } } as const;
        const localId = randomUUID();
        expect(await enqueuePendingMessage({ actorUserId: f.owner.id, authentication, sessionId: f.session.id, localId,
            requestedAction: { v: 1, kind: 'send_now' }, content })).toMatchObject({ ok: true });
        const binding = { accountId: f.owner.id, sessionId: f.session.id, machineId: f.machine.id };
        const registered = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registered.status !== 'registered') throw new Error('Expected the placed publisher to be admitted');
        const publisherAuthority = { ...binding, committedFence: registered.committedFence };
        const materialized = await operations(() => materializeNextPendingMessage({ actorUserId: f.owner.id, sessionId: f.session.id,
            deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready', publisherAuthority }));
        expect(materialized.result).toMatchObject({ ok: true, didMaterialize: true });
        const settled = await operations(() => settlePendingInputAdmission({ actorUserId: f.owner.id, sessionId: f.session.id,
            localId, publisherAuthority, decision: { kind: 'admit', finalContent: content } }));
        expect(settled.result).toMatchObject({ ok: true, result: { status: 'accepted', localId } });
        const accepted = await operations(() => resolveAcceptedPendingDelivery({ actorUserId: f.owner.id, sessionId: f.session.id,
            localId, publisherAuthority }));
        expect(accepted.result).toMatchObject({ ok: true, didResolve: true });
        console.info('MATERIALIZE_OPS', materialized.operations.length, JSON.stringify(materialized.operations));
        console.info('SETTLE_OPS', settled.operations.length, JSON.stringify(settled.operations));
        console.info('ACCEPTED_OPS', accepted.operations.length, JSON.stringify(accepted.operations));
        const pendingRowRead = (operation: string) => operation === 'SessionPendingMessage.findUnique';
        // One read of the fenced Session row serves admission, rejoin and the drain decision (the other three are the
        // publisher fence, the activation reconcile and the post-update publication read). RED (HEAD e4edd8f0a7d): 7.
        expect(count(materialized.operations, operation => /^Session\.findUnique(OrThrow)?$/.test(operation))).toBe(5);
        expect(count(materialized.operations, operation => operation.startsWith('SessionTeamCredentialBinding.'))).toBeLessThanOrEqual(1);
        // The retained row: one read under the lock that also serves domain validation and the reply check, and
        // one custody carry onto the Message. SQLite's fence locks no rows, so it runs no lock-audience census
        // and reads no row before it. RED: 6, then 3 (HEAD 3ba6310f489).
        expect(count(settled.operations, pendingRowRead)).toBe(2);
        // The publisher-authority read carries the owner, encryption mode and storage state into the commit.
        // The remaining reads return the updated Session and link the Account change.
        expect(count(settled.operations, operation => /^Session\.findUnique(OrThrow)?$/.test(operation))).toBe(3);
        // The resolved row and one custody carry. RED: 3.
        expect(count(accepted.operations, pendingRowRead)).toBe(2);
    });

    it.each(['accepted', 'returned at quota'] as const)('steers the compatible waiting prefix with separate custody (%s)', async (result) => {
        const { owner, machine, session } = await placedSession();
        const editor = await inviteEditor(owner.id, session.id);
        const binding = { accountId: owner.id, sessionId: session.id, machineId: machine.id };
        const registered = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registered.status !== 'registered') throw new Error('Expected the placed publisher to be admitted');
        const context = { actorUserId: owner.id, sessionId: session.id };
        const publisherAuthority = { ...binding, committedFence: registered.committedFence };
        const content = (text: string) => ({ t: 'plain', v: { role: 'user', content: { type: 'text', text } } } as const);
        const enqueue = async (localId: string, actorUserId = owner.id) => {
            expect(await enqueuePendingMessage({ ...context, actorUserId, localId, authentication, messageRole: 'user',
                requestedAction: { v: 1, kind: 'enqueue' }, content: content(localId) })).toMatchObject({ ok: true, didWrite: true });
        };
        const claim = (foregroundState: 'ready' | 'active_steerable', togetherWithLocalId?: string) =>
            materializeNextPendingMessage({ ...context, publisherAuthority, deliveryState: 'provider',
                deliveryTiming: 'after_foreground_ready', foregroundState, togetherWithLocalId });
        const turnId = randomUUID();
        const accept = async (localId: string, kind: 'newTurn' | 'steer', text = localId, acceptedTurnId = turnId) => {
            expect(await settlePendingInputAdmission({ ...context, publisherAuthority, localId,
                decision: { kind: 'admit', finalContent: content(text) } })).toMatchObject({ ok: true, result: { status: 'accepted' } });
            expect(await resolveAcceptedPendingDelivery({ ...context, publisherAuthority, localId,
                acceptedTurn: { kind, turnId: acceptedTurnId } })).toMatchObject({ ok: true, didResolve: true });
        };

        for (const localId of ['first', 'second', 'removed', 'third']) await enqueue(localId);
        await enqueue('from-editor', editor);
        await enqueue('same-person-after-editor');
        expect(await claim('ready')).toMatchObject({ ok: true, didMaterialize: true, message: { localId: 'first', providerAction: 'send' } });
        expect(await applySessionTurnMutation({ ...context, authentication, mutation: {
            v: 1, sessionId: session.id, mutationId: randomUUID(), action: 'begin', turnId, observedAt: Date.now(),
        } })).toMatchObject({ ok: true, didApply: true });
        await accept('first', 'newTurn');

        expect(await claim('active_steerable')).toMatchObject({ ok: true, didMaterialize: false });
        expect(await updatePendingMessage({ ...context, authentication, localId: 'second', messageRole: 'user',
            content: content('edited') })).toMatchObject({ ok: true });
        expect(await deletePendingMessage({ ...context, authentication, localId: 'removed' })).toMatchObject({ ok: true });

        const steer = await operations(() => claim('active_steerable', 'first'));
        expect(steer.result).toMatchObject({
            ok: true, didMaterialize: true, message: { localId: 'second', providerAction: 'steer', content: content('edited') },
        });
        // The FIFO position and rows also serve steering when the FIFO head can steer.
        expect.soft(count(steer.operations, operation => operation === 'SessionPendingMessage.findFirst')).toBe(2);
        expect.soft(count(steer.operations, operation => operation === 'SessionPendingMessage.findMany')).toBe(2);
        // The opener receipt and the selected input's transcript conflict are separate reads.
        expect(count(steer.operations, operation => operation === 'SessionMessage.findFirst')).toBe(2);
        if (result === 'returned at quota') {
            expect(await blockPendingDelivery({ ...context, publisherAuthority, localId: 'second',
                reason: 'conditional_steer_unavailable' })).toMatchObject({ ok: true, didUpdate: true });
            expect(await blockPendingDelivery({ ...context, publisherAuthority, localId: 'second',
                reason: 'conditional_steer_unavailable' })).toMatchObject({ ok: true, didUpdate: false });
            expect(await claim('active_steerable', 'first')).toMatchObject({ ok: true, didMaterialize: false });
            const publishWait = (intentRevision: number, wait: Parameters<typeof publishSessionUsageLimitWaitInTx>[1]['wait']) =>
                inTx(tx => publishSessionUsageLimitWaitInTx(tx, { sessionId: session.id, accountId: owner.id,
                    archived: false, intentRevision, wait }));
            await publishWait(1, { status: 'armed', dueAtMs: Date.now() + 60_000 });
            expect(await claim('ready')).toMatchObject({ ok: true, didMaterialize: false, deferredReason: 'waiting_for_quota_reset' });
            const publishTurn = async (action: 'begin' | 'complete', id: string) => {
                expect(await applySessionTurnMutation({ ...context, authentication, mutation: {
                    v: 1, sessionId: session.id, mutationId: randomUUID(), action, turnId: id, observedAt: Date.now(),
                } })).toMatchObject({ ok: true, didApply: true });
            };
            await publishTurn('complete', turnId);

            const continuationId = CONTINUATION_LOCAL_ID_PREFIX + randomUUID();
            const enqueueContinuation = () => enqueuePendingMessage({ ...context, authentication, localId: continuationId,
                messageRole: 'user', requestedAction: { v: 1, kind: 'send_now' }, content: content('Continue where you left off'),
            });
            expect(await enqueueContinuation()).toMatchObject({ ok: true, didWrite: true });
            await publishWait(2, { status: 'cleared', dueAtMs: null });
            expect(await claim('ready')).toMatchObject({
                ok: true, didMaterialize: true, message: { localId: continuationId, providerAction: 'send' },
            });
            const continuationTurn = randomUUID();
            await publishTurn('begin', continuationTurn);
            await accept(continuationId, 'newTurn', 'Continue where you left off', continuationTurn);
            expect(await enqueueContinuation()).toMatchObject({ ok: true, didWrite: false });
            expect(await claim('active_steerable', continuationId)).toMatchObject({ ok: true, didMaterialize: false });
            await publishTurn('complete', continuationTurn);

            expect(await claim('ready')).toMatchObject({
                ok: true, didMaterialize: true, message: { localId: 'second', providerAction: 'send', content: content('edited') },
            });
            const nextTurn = randomUUID();
            await publishTurn('begin', nextTurn);
            await accept('second', 'newTurn', 'edited', nextTurn);
            expect(await claim('active_steerable', 'second')).toMatchObject({
                ok: true, didMaterialize: true, message: { localId: 'third', providerAction: 'steer' },
            });
            await accept('third', 'steer', 'third', nextTurn);
            expect(await claim('active_steerable', 'second')).toMatchObject({ ok: true, didMaterialize: false });
            const recoveredTranscript = await db.sessionMessage.findMany({ where: { sessionId: session.id, messageRole: 'user' },
                orderBy: { seq: 'asc' }, select: { localId: true, acceptedTurnId: true } });
            expect(recoveredTranscript).toEqual([
                { localId: 'first', acceptedTurnId: turnId },
                { localId: continuationId, acceptedTurnId: continuationTurn },
                { localId: 'second', acceptedTurnId: nextTurn },
                { localId: 'third', acceptedTurnId: nextTurn },
            ]);
            return;
        }
        await accept('second', 'steer', 'edited');
        expect(await claim('active_steerable', 'first')).toMatchObject({
            ok: true, didMaterialize: true, message: { localId: 'third', providerAction: 'steer' },
        });
        await accept('third', 'steer');
        expect(await claim('active_steerable', 'first')).toMatchObject({ ok: true, didMaterialize: false });
        const transcript = await db.sessionMessage.findMany({ where: { sessionId: session.id, messageRole: 'user' },
            orderBy: { seq: 'asc' }, select: { localId: true, acceptedTurnId: true } });
        expect(transcript).toEqual(['first', 'second', 'third'].map(localId => ({ localId, acceptedTurnId: turnId })));
        expect(await claim('ready')).toMatchObject({
            ok: true, didMaterialize: true, message: { localId: 'from-editor', providerAction: 'send' },
        });
    });

    describe('a Session whose conversation is kept outside the Home', () => {
        const text = 'words the Home must not keep';
        const cases = {
            plain: { sent: { t: 'plain', v: { role: 'user', content: { type: 'text', text } } },
                settled: { t: 'plain', v: { role: 'user', content: { type: 'text', text } } } },
            e2ee: { sent: { t: 'encrypted', c: 'sealed-by-the-sender' }, settled: { t: 'encrypted', c: 'sealed-by-the-runner' } },
        } as const;

        async function claimedInput(encryptionMode: keyof typeof cases, reply?: Parameters<typeof enqueuePendingMessage>[0]['reply']) {
            const { owner, machine, session } = await placedSession();
            await db.session.update({ where: { id: session.id }, data: { currentStorageState: 'machine_only', encryptionMode } });
            const { sent, settled } = cases[encryptionMode];
            const localId = randomUUID();
            const context = { actorUserId: owner.id, sessionId: session.id, localId };
            const enqueue = () => enqueuePendingMessage({ ...context, authentication, content: sent, messageRole: 'user',
                requestedAction: { v: 1, kind: 'send_now' }, ...(reply ? { reply } : {}) });
            expect(await enqueue()).toMatchObject({ ok: true, didWrite: true });
            const binding = { accountId: owner.id, sessionId: session.id, machineId: machine.id };
            const registered = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
                binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
            if (registered.status !== 'registered') throw new Error('Expected the placed publisher to be admitted');
            const publisherAuthority = { ...binding, committedFence: registered.committedFence };
            expect(await materializeNextPendingMessage({ ...context, deliveryState: 'provider',
                deliveryTiming: 'after_foreground_ready', foregroundState: 'ready', publisherAuthority })).toMatchObject({ ok: true, didMaterialize: true });
            return { context, session, enqueue,
                settle: () => settlePendingInputAdmission({ ...context, publisherAuthority, decision: { kind: 'admit', finalContent: settled } }),
                accept: (acceptedTurn?: Parameters<typeof resolveAcceptedPendingDelivery>[0]['acceptedTurn']) => resolveAcceptedPendingDelivery({ ...context, publisherAuthority,
                    ...(acceptedTurn ? { acceptedTurn } : {}) }),
                storedRows: () => db.sessionMessage.count({ where: { sessionId: session.id } }) };
        }

        it.each(['plain', 'e2ee'] as const)('delivers a %s message once and then forgets its text', async (encryptionMode) => {
            const f = await claimedInput(encryptionMode);
            // What an earlier refused start and a requester's first message leave on the entry.
            await db.sessionPendingMessage.updateMany({ where: { sessionId: f.session.id }, data: {
                deliveryFailure: { code: 'resume_failed', errorDetail: text }, requesterBootstrap: { sealed: 'requester-custody' } } });
            expect(await f.settle()).toMatchObject({ ok: true, result: { status: 'accepted', localId: f.context.localId } });
            expect(await f.storedRows()).toBe(0);
            // The runner repeats a settlement and an acceptance whose answers were lost.
            expect(await f.settle()).toMatchObject({ ok: true });
            expect(await f.accept()).toMatchObject({ ok: true, didResolve: true, pendingCount: 0, pendingBlockedCount: 0 });
            expect(await f.accept()).toMatchObject({ ok: true, didResolve: true, pendingCount: 0 });
            expect(await f.settle()).toMatchObject({ ok: true, result: { status: 'alreadyAccepted' } });

            expect(await f.storedRows()).toBe(0);
            const kept = await db.sessionPendingMessage.findMany({ where: { sessionId: f.session.id } });
            expect(kept).toHaveLength(1);
            for (const words of [text, 'sealed-by-the-sender', 'sealed-by-the-runner', 'requester-custody']) expect(JSON.stringify(kept)).not.toContain(words);
        });

        it.each(['plain', 'e2ee'] as const)('counts the turn a %s message started, without a message row', async (encryptionMode) => {
            const f = await claimedInput(encryptionMode);
            await f.settle();
            const turnId = `turn-${randomUUID()}`;
            const turn = (action: 'begin' | 'complete') => applySessionTurnMutation({ actorUserId: f.context.actorUserId, authentication, mutation: {
                v: 1, sessionId: f.session.id, mutationId: randomUUID(), action, turnId, observedAt: Date.now() } });
            const accept = () => f.accept({ kind: 'newTurn', turnId });
            expect(await accept()).toMatchObject({ ok: false, error: 'turn-publication-pending' });
            expect(await turn('begin')).toMatchObject({ ok: true, didApply: true, latestTurnStatus: 'in_progress' });
            expect(await accept()).toMatchObject({ ok: true, didResolve: true, pendingCount: 0 });
            expect(await turn('complete')).toMatchObject({ ok: true, didApply: true, latestTurnStatus: 'completed' });
            expect(await f.storedRows()).toBe(0);
            expect(await db.session.findUniqueOrThrow({ where: { id: f.session.id }, select: { seq: true, latestTurnId: true, latestTurnStatus: true } }))
                .toEqual({ seq: 0, latestTurnId: turnId, latestTurnStatus: 'completed' });
        });

        it.each([['plain', 'before'], ['plain', 'after'], ['e2ee', 'before'], ['e2ee', 'after']] as const)(
            'tells the waiting sender of a %s message that its turn ended, when the Agent\'s receipt arrives %s that', async (encryptionMode, receipt) => {
            const f = await claimedInput(encryptionMode, { mode: 'wait' });
            await f.settle();
            const turnId = `turn-${randomUUID()}`;
            const turn = async (action: 'begin' | 'complete') => expect(await applySessionTurnMutation({ actorUserId: f.context.actorUserId, authentication, mutation: {
                v: 1, sessionId: f.session.id, mutationId: randomUUID(), action, turnId, observedAt: Date.now() } })).toMatchObject({ ok: true });
            const accept = async () => expect(await f.accept({ kind: 'newTurn', turnId })).toMatchObject({ ok: true });
            await turn('begin');
            if (receipt === 'before') await accept();
            await turn('complete');
            if (receipt === 'after') await accept();
            expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: f.session.id, localId: f.context.localId } },
                select: { replyProgress: true } })).toMatchObject({ replyProgress: { acceptedTurnId: turnId, outcome: { kind: 'terminal_no_result' } } });
        });

        it.each(['plain', 'e2ee'] as const)('gives the %s message a runner claimed back to its own check only', async (encryptionMode) => {
            const f = await claimedInput(encryptionMode);
            const read = async (accountId = f.context.actorUserId, localId: string = f.context.localId, includeClaimedInput = true) => (await inTx(tx => readCommittedSessionMessageInTx(tx, { accountId,
                sessionId: f.session.id, localId, authentication, includeClaimedInput }))).row;
            const friend = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: f.session.id,
                createdByAccountId: f.context.actorUserId, accountId: friend.id, accessLevel: 'view' } });
            const waiting = randomUUID();
            await enqueuePendingMessage({ ...f.context, localId: waiting, authentication, content: cases[encryptionMode].sent,
                messageRole: 'user', requestedAction: { v: 1, kind: 'enqueue' } });
            expect(await read(undefined, waiting)).toBeNull();
            await f.settle();
            expect(await read()).toMatchObject({ localId: f.context.localId, content: cases[encryptionMode].settled,
                inputAdmissionReceipt: { issuer: 'authenticatedAccount' } });
            expect(await read(friend.id)).toBeNull();
            // Every other reader takes a found message's seq for its place in the conversation.
            expect(await read(undefined, undefined, false)).toBeNull();
            await f.accept();
            expect(await read()).toBeNull();
        });

        it.each(['plain', 'e2ee'] as const)('answers a repeated %s send without delivering it again', async (encryptionMode) => {
            const f = await claimedInput(encryptionMode);
            await f.settle();
            await f.accept();
            expect(await f.enqueue()).toMatchObject({ ok: true, terminal: true, didWrite: false, pendingCount: 0,
                message: { localId: f.context.localId } });
            // Nothing a person can do with a waiting message brings a delivered one back.
            expect(await restorePendingMessage({ ...f.context, authentication })).toMatchObject({ ok: false, error: 'not-found' });
            expect(await updatePendingMessage({ ...f.context, authentication, content: cases[encryptionMode].sent, messageRole: 'user' }))
                .toMatchObject({ ok: false });
            expect(await deletePendingMessage({ ...f.context, authentication })).toMatchObject({ ok: true });
            expect(await listPendingMessages({ ...f.context, authentication, includeDiscarded: true })).toMatchObject({ ok: true, pending: [] });
            expect(await f.enqueue()).toMatchObject({ ok: true, terminal: true, didWrite: false });
        });
    });

    describe('a message still queued by 0.2, which has no admission receipt', () => {
        const prompt = (text: string) => ({ t: 'plain', v: { role: 'user', content: { type: 'text', text } } }) as const;

        /** The 0.2 row as the migration leaves it, a 0.3 message behind it, and the runner that claimed the first. */
        async function claimedReleasedInput() {
            const { owner, machine, session } = await placedSession();
            const context = { actorUserId: owner.id, sessionId: session.id };
            const released = { localId: 'automation:run:released', content: prompt('queued before the upgrade') };
            const later = { localId: randomUUID(), content: prompt('sent after the upgrade') };
            for (const input of [released, later]) {
                expect(await enqueuePendingMessage({ ...context, authentication, localId: input.localId,
                    requestedAction: { v: 1, kind: 'enqueue' }, content: input.content })).toMatchObject({ ok: true });
            }
            const where = { sessionId_localId: { sessionId: session.id, localId: released.localId } };
            await db.sessionPendingMessage.update({ where, data: { inputAdmissionReceipt: getActivePrismaRuntime().DbNull } });
            const binding = { accountId: owner.id, sessionId: session.id, machineId: machine.id };
            const registered = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
                binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
            if (registered.status !== 'registered') throw new Error('Expected the placed publisher to be admitted');
            const publisherAuthority = { ...binding, committedFence: registered.committedFence };
            const claim = () => materializeNextPendingMessage({ ...context, deliveryState: 'provider',
                deliveryTiming: 'after_foreground_ready', foregroundState: 'ready', publisherAuthority });
            const settle = (localId: string, finalContent: ReturnType<typeof prompt>) => settlePendingInputAdmission({ ...context,
                localId, publisherAuthority, decision: { kind: 'admit', finalContent } });
            const expectLaterDelivered = async () => {
                expect(await claim()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: later.localId } });
                expect(await settle(later.localId, later.content)).toMatchObject({ ok: true, result: { status: 'accepted' } });
            };
            expect(await claim()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: released.localId } });
            return { context, owner, session, released, later, where, publisherAuthority, settle, expectLaterDelivered,
                readTranscript: async () => (await db.sessionMessage.findMany({ where: { sessionId: session.id },
                    orderBy: { seq: 'asc' }, select: { localId: true } })).map(row => row.localId) };
        }

        it('is delivered once, before the message behind it', async () => {
            const f = await claimedReleasedInput();
            const { released, later } = f;
            expect(await f.settle(released.localId, released.content)).toMatchObject({ ok: true, result: { status: 'accepted', localId: released.localId } });
            // The runner repeats a settlement whose answer was lost.
            expect(await f.settle(released.localId, released.content)).toMatchObject({ ok: true, result: { status: 'alreadyAccepted' } });
            expect(await resolveAcceptedPendingDelivery({ ...f.context, localId: released.localId, publisherAuthority: f.publisherAuthority }))
                .toMatchObject({ ok: true, didResolve: true });
            await f.expectLaterDelivered();
            expect(await f.readTranscript()).toEqual([released.localId, later.localId]);
        });

        it.each([
            ['changed content', {}, prompt('something else')],
            ['a receipt that is present but invalid', { inputAdmissionReceipt: { v: 1, issuer: 'unknown' } }, null],
            ['a detached Run as its target', { targetExecutionRunId: 'run-1' }, null],
        ] as const)('is refused with %s', async (_case, stored, finalContent) => {
            const f = await claimedReleasedInput();
            await db.sessionPendingMessage.update({ where: f.where, data: stored });
            expect(await f.settle(f.released.localId, finalContent ?? f.released.content)).toMatchObject({ ok: false });
            expect(await f.readTranscript()).toEqual([]);
        });

        it.each(['the runner', 'a person'] as const)('can be removed by %s without delivery', async (actor) => {
            const f = await claimedReleasedInput();
            expect(actor === 'a person'
                ? await discardPendingMessage({ ...f.context, authentication, localId: f.released.localId })
                : await settlePendingInputAdmission({ ...f.context, localId: f.released.localId, publisherAuthority: f.publisherAuthority,
                    decision: { kind: 'reject', code: 'session_input_cancelled' } })).toMatchObject({ ok: true });
            await f.expectLaterDelivered();
            expect(await f.readTranscript()).toEqual([f.later.localId]);
        });

        it('is shown as blocked when another person wrote it, and lets the message behind it through', async () => {
            const f = await claimedReleasedInput();
            const editor = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            await db.sessionPendingMessage.update({ where: f.where, data: { authorAccountId: editor.id } });
            expect(await f.settle(f.released.localId, f.released.content)).toMatchObject({ ok: true, result: { status: 'held' } });
            expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: f.where, select: { status: true, deliveryState: true,
                deliveryBlockedReason: true, authorAccountId: true, inputAdmissionReceipt: true } })).toEqual({ status: 'queued', deliveryState: 'blocked',
                deliveryBlockedReason: 'author_must_resend', authorAccountId: editor.id, inputAdmissionReceipt: null });
            await f.expectLaterDelivered();
            expect(await f.readTranscript()).toEqual([f.later.localId]);
        });
    });

    it('keeps the Memory locality proof through Pending admission and terminal delivery', async () => {
        const { owner, machine, session } = await placedSession();
        const content = { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'prompt' } } } as const;
        const localId = randomUUID();
        const context = { actorUserId: owner.id, sessionId: session.id };
        expect(await enqueuePendingMessage({ ...context, authentication, localId,
            requestedAction: { v: 1, kind: 'send_now' }, content })).toMatchObject({ ok: true });
        const binding = { accountId: owner.id, sessionId: session.id, machineId: machine.id };
        const registered = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registered.status !== 'registered') throw new Error('Expected the placed publisher to be admitted');
        const publisherAuthority = { ...binding, committedFence: registered.committedFence };
        expect(await materializeNextPendingMessage({ ...context, deliveryState: 'provider',
            deliveryTiming: 'after_foreground_ready', foregroundState: 'ready', publisherAuthority })).toMatchObject({ ok: true, didMaterialize: true });
        const readChange = () => db.accountChange.findUniqueOrThrow({ where: {
            accountId_kind_entityId: { accountId: owner.id, kind: 'session', entityId: session.id },
        } });
        const beforeSettlement = await readChange();
        expect(await settlePendingInputAdmission({ ...context, localId, publisherAuthority,
            decision: { kind: 'admit', finalContent: content } })).toMatchObject({ ok: true, result: { status: 'accepted', localId } });
        const settlement = await readChange();
        expect(await resolveAcceptedPendingDelivery({ ...context, localId, publisherAuthority })).toMatchObject({ ok: true, didResolve: true });
        const delivered = await readChange();
        expect([
            readSessionMemoryPushedFactsV1(settlement, beforeSettlement.cursor),
            readSessionMemoryPushedFactsV1(delivered, settlement.cursor),
        ]).toMatchObject([
            { transcriptSeq: 1, localityUnchanged: true },
            { transcriptSeq: 1, localityUnchanged: true },
        ]);
    });

    it('reads the Session runner snapshot without viewer or launch facts', async () => {
        const f = await placedSession();
        const storedContentCompatibility = evaluateAccountStoredContentCompatibility(
            parseAccountStoredContentCompatibilityHttpHeadersV1(currentAccountStoredContentCompatibilityHeaders));
        const full = await operations(() => readSessionDetail({ userId: f.owner.id, sessionId: f.session.id, authentication, storedContentCompatibility }));
        const snapshot = await operations(() => readSessionDetail({ userId: f.owner.id, sessionId: f.session.id, authentication,
            storedContentCompatibility, runtimeSnapshot: true }));
        console.info('DRAIN_READ_OPS', full.operations.length, snapshot.operations.length, JSON.stringify(snapshot.operations));
        if (full.result.status !== 200 || snapshot.result.status !== 200) throw new Error('Expected both detail reads to succeed');
        const { viewer: _viewer, lastViewedSessionSeq: _seq, unreadSince: _unread, hasOtherNamedCollaborator: _named,
            acceptedTeamCredentialBinding: _binding, receivedRuleCount: _rules,
            pendingFromOthersCount: _others, primaryTeamId: _team, pendingDeliveringInputAt, ...shared } = full.result.body.session;
        // The runner's consumed state is identical; personal and launch facts are absent rather than defaulted.
        // It also learns whether a Workflow started this Session.
        expect(snapshot.result.body.session).toEqual({ ...shared, workflowOriginBound: false });
        expect(snapshot.result.body.session).not.toHaveProperty('viewer');
        expect(pendingDeliveringInputAt).toBeNull();
        expect(snapshot.result.body.session).not.toHaveProperty('pendingDeliveringInputAt');
        // RED (HEAD): the runner read loaded the viewer's rule KV, Discussions, failure sequence and named collaborators,
        // and the owner's launch bindings and activation (15 ops).
        expect(snapshot.operations.filter(operation => /^(UserKVStore|Discussion|SessionTeamCredentialBinding|SessionGrant)\./.test(operation)))
            .toEqual([]);
        // Two of the five answer workflowOriginBound: a Workflow it started, else one whose result was handed to it.
        expect(snapshot.operations).toHaveLength(5);
    });
});
