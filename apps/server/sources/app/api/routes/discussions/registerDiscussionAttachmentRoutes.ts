import { Readable } from 'node:stream';
import { rm } from 'node:fs/promises';
import { z } from 'zod/mini';
import { DISCUSSION_HTTP_PATHS_V1, DiscussionPostSlotNoticeQueryV1Schema, projectDiscussionPostResponseV1, DiscussionErrorResponseV1Schema, type DiscussionAgentPublisherPublicationV1 } from '@happier-dev/protocol/discussions/api';
import { DiscussionAttachmentReadRequestV1Schema, DiscussionAttachmentReadResponseV1Schema,
    DiscussionAttachmentRemovedV1Schema } from '@happier-dev/protocol/discussions/attachments';
import { discussionAttachmentAgentSigningPayloadV1, readDiscussionAttachmentAgentPublicationV1,
    type DiscussionAttachmentUploadRequestV1 } from '@happier-dev/protocol/discussions/attachmentsUpload';
import { verifyMachineInstallationStatement } from '@happier-dev/protocol/machines/identity/installationSignature';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import { DISCUSSION_UPLOAD_CONTENT_TYPE_V1, decodeDiscussionUploadMetadataV1, readBinaryUploadFrameV1 } from '@happier-dev/transfers';
import { TransferSessionStore, createTransferSessionLifecycle, readFiniteTransferConfig } from '@happier-dev/transfers/node';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { assertPrivateStorageAvailable, PrivateStorageUnavailableError } from '@/storage/blob/files';
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from '@/app/encryption/accountEncryptionMode';
import { isInternalTaskReferenceV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { resolveDiscussionCreationModeV1 } from '@happier-dev/protocol/discussions/artifactCommentRecipientsV1';
import { readDiscussionCreationItemInTx } from '@/app/discussions/docPassages';
import { resolveDiscussionContextInTx } from '@/app/discussions/access';
import { admitTaskDiscussionCreationInTx, createDiscussion, postDiscussionMessage, createDiscussionInTx, postPreparedDiscussionMessageInTx,
    prepareDiscussionCreationMutationAccounts, prepareDiscussionPostMutationAccounts } from '@/app/discussions/mutations';
import { reconcileDiscussionCreationIdentityRace } from '@/app/discussions/createIdentityReconciliation';
import { hasCurrentSessionActionRpcSourceBinding } from '@/app/api/socket/sessionScopedBinding';
import { admitInstalledDiscussionPublisherInTx } from '@/app/discussions/installedPublisherAdmission';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { readDiscussionAttachment, removeDiscussionAttachment, prepareDiscussionAttachmentWrite, discardDiscussionAttachmentCandidate,
    cleanupRejectedDiscussionAttachmentUploads, type PreparedDiscussionAttachmentWrite } from '@/app/discussions/attachmentService';
import { stageDiscussionAttachmentAccountEncryptionConversion, cancelDiscussionAttachmentAccountEncryptionConversion } from '@/app/discussions/attachmentEncryptionConversion';
import { readSessionAccessAuthenticationFromRequest, readSignedSessionAuthenticationFromRequest, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { createServerFeatureGatedRouteApp } from '@/app/features/catalog/serverFeatureGate';
import { requireRouteActionAuthority } from '@/app/api/utils/requireRouteActionAuthority';
import { DISCUSSION_ATTACHMENT_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/discussions/idsV1';
import { PresentUserRequiredResponseSchema } from '@/app/api/utils/requirePresentUser';
import { logUnexpectedRequestError } from '@/app/api/utils/logUnexpectedRequestError';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { discussionFailure, discussionFailureBody, type DiscussionFailureCode } from '@/app/discussions/serviceTypes';
import type { Fastify } from '../../types';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { log } from '@/utils/logging/log';

/** The Discussion family's typed failure statuses, each carrying its Protocol error body. */
const DiscussionAttachmentErrorResponses = {
    400: DiscussionErrorResponseV1Schema,
    403: DiscussionErrorResponseV1Schema,
    404: DiscussionErrorResponseV1Schema,
    409: DiscussionErrorResponseV1Schema,
} as const;

class DiscussionUploadRefusal extends Error {
    constructor(readonly code: DiscussionFailureCode) { super(code); }
}

/** The installed host attests the admitted publication, never caller-authored provenance. */
async function isCurrentAgentUploadInTx(tx: Tx, input: Readonly<{
    accountId: string; homeId: string; metadata: DiscussionAttachmentUploadRequestV1;
    publication: DiscussionAgentPublisherPublicationV1;
}>): Promise<boolean> {
    const { metadata } = input;
    if (metadata.operation === 'encryption-conversion' || !metadata.agent) return false;
    const agent = metadata.agent;
    const publication = input.publication;
    const admitted = await admitInstalledDiscussionPublisherInTx(tx, { accountId: input.accountId,
        machineId: agent.machineId, installationId: agent.installationId,
        source: { sessionId: publication.sessionId, sourceSession: publication.sourceSession } });
    if (!admitted.ok) return false;
    const machine = await tx.machine.findUnique({ where: { id: agent.machineId }, select: {
        installationId: true, installationMlDsa65PublicKey: true,
    } });
    if (!machine || machine.installationId !== agent.installationId || !machine.installationMlDsa65PublicKey
        || !verifyMachineInstallationStatement(discussionAttachmentAgentSigningPayloadV1({ homeId: input.homeId,
            accountId: input.accountId, metadata }), agent.signature, machine.installationMlDsa65PublicKey)) return false;
    return true;
}

/** Admitted bytes enter the same publisher transaction and retry reconciliation as socket posts. */
async function publishAgentUpload(input: Readonly<{
    accountId: string; authentication: SessionAccessAuthentication;
    publication: DiscussionAgentPublisherPublicationV1;
    preparedAttachments: readonly PreparedDiscussionAttachmentWrite[];
}>) {
    const publication = input.publication;
    const actor = { actorAccountId: input.accountId, authentication: input.authentication,
        preparedAttachments: input.preparedAttachments,
        producer: { v: 1 as const, kind: 'agent' as const, sessionId: publication.sessionId,
            ...(publication.sourceSession ? { sourceSession: publication.sourceSession } : {}),
            ...(publication.runId ? { runId: publication.runId } : {}),
            ...(publication.toolCallId ? { toolCallId: publication.toolCallId } : {}) } };
    if ('operation' in publication) {
        const creation = { ...actor, request: publication.request };
        return reconcileDiscussionCreationIdentityRace(() => inTx(tx => createDiscussionInTx(tx, creation),
            { prepare: () => prepareDiscussionCreationMutationAccounts(creation) }));
    }
    const append = { ...actor, discussionId: publication.discussionId, request: publication.request,
        ...(publication.draftReview ? { draftReview: publication.draftReview } : {}),
        ...(publication.terminalReturn ? { terminalReturn: publication.terminalReturn } : {}),
        ...(publication.replyReturn ? { replyReturn: publication.replyReturn } : {}) };
    return inTx(tx => postPreparedDiscussionMessageInTx(tx, append),
        { prepare: () => prepareDiscussionPostMutationAccounts(append) });
}

/** Byte admission binds custody and mode; the ordinary message writer owns append validity. */
async function admitUpload(accountId: string, authentication: SessionAccessAuthentication, metadata: DiscussionAttachmentUploadRequestV1) {
    return inReadSnapshot(async tx => {
        if (metadata.operation === 'create') {
            const account = await tx.account.findUnique({ where: { id: accountId }, select: { encryptionMode: true, status: true } });
            if (!account || account.status !== 'active') throw new DiscussionUploadRefusal('discussion_post_denied');
            const { anchor } = metadata.input;
            let ownerAccountId = accountId;
            let storageMode: 'plain' | 'e2ee';
            if (anchor?.kind === 'task' && isInternalTaskReferenceV1(anchor.entry)) {
                const task = await admitTaskDiscussionCreationInTx(tx, { actorAccountId: accountId, authentication, ref: anchor.entry });
                if (!task.ok) throw new DiscussionUploadRefusal(task.error);
                ownerAccountId = task.value.address.ownerAccountId;
                storageMode = task.value.access.encryptionMode;
            } else {
                const mode = resolveEffectiveAccountEncryptionModeFromAccountRow(account);
                if (mode.status !== 'ready') throw new DiscussionUploadRefusal('discussion_content_unavailable');
                const item = await readDiscussionCreationItemInTx(tx, { actorAccountId: accountId, authentication, request: metadata.input });
                if (!item.ok) throw new DiscussionUploadRefusal(item.error);
                storageMode = resolveDiscussionCreationModeV1(mode.mode, item.value.encryptionMode);
            }
            const envelope = storageMode === 'plain' ? 'plain' : 'encrypted';
            if (envelope !== metadata.input.titleContent.t || envelope !== metadata.input.firstMessage.content.t)
                throw new DiscussionUploadRefusal('discussion_encryption_mode_mismatch');
            return ownerAccountId;
        }
        const context = await resolveDiscussionContextInTx(tx, { discussionId: metadata.input.discussionId, accountId, authentication });
        if (!context) throw new DiscussionUploadRefusal('discussion_post_denied');
        if (!context.keyReadiness) throw new DiscussionUploadRefusal('discussion_content_unavailable');
        const discussion = await tx.discussion.findUnique({ where: { id: metadata.input.discussionId }, select: { archivedAt: true } });
        if (metadata.operation === 'encryption-conversion') {
            if (context.ownerAccountId !== accountId || metadata.attachments[0]?.t === (context.storageMode === 'plain' ? 'plain' : 'encrypted'))
                throw new DiscussionUploadRefusal('discussion_encryption_mode_mismatch');
        } else {
            const retry = await tx.discussionMessage.findUnique({ where: { discussionId_localId: {
                discussionId: metadata.input.discussionId, localId: metadata.input.localId,
            } }, select: { authorAccountId: true } });
            if (retry?.authorAccountId !== accountId) {
                if (context.access.level === 'view') throw new DiscussionUploadRefusal('discussion_post_denied');
                if (discussion?.archivedAt) throw new DiscussionUploadRefusal('discussion_archived');
                if (context.plainReplyBlockedByItemMode) throw new DiscussionUploadRefusal('discussion_encryption_mode_mismatch');
            }
            if (metadata.input.content.t !== (context.storageMode === 'plain' ? 'plain' : 'encrypted'))
                throw new DiscussionUploadRefusal('discussion_encryption_mode_mismatch');
        }
        return context.ownerAccountId;
    });
}

const AttachmentReadQuerySchema = z.strictObject({ throughSeq: z.optional(z.coerce.number().check(z.int(), z.nonnegative())) });

/** Streamed bytes are a representation of create/post/reply, never an alternate append authority. */
export function registerDiscussionAttachmentRoutes(app: Fastify,
    statusForFailure: (error: DiscussionFailureCode) => keyof typeof DiscussionAttachmentErrorResponses,
    errorHandler: (error: FastifyError, request: FastifyRequest, reply: FastifyReply) => unknown): void {
    app.register(async plugin => {
        // A registered scope does not inherit the parent's schema type provider.
        const scoped = plugin.withTypeProvider<ZodTypeProvider>();
        const routes = createServerFeatureGatedRouteApp(scoped, 'sessions.conversations', process.env, { error: 'discussions_unavailable' });
        const rateLimit = resolveApiHotEndpointRateLimit(process.env, 'session.discussions');
        const config = readFiniteTransferConfig(process.env);
        const store = new TransferSessionStore({ ttlMs: config.ttlMs });
        const lifecycle = createTransferSessionLifecycle({ store, chunkSizeBytes: config.chunkSizeBytes });
        scoped.addHook('onClose', async () => { await store.dispose(); });
        scoped.addContentTypeParser(DISCUSSION_UPLOAD_CONTENT_TYPE_V1, (_request, payload, done) => done(null, payload));
        routes.get(DISCUSSION_HTTP_PATHS_V1.attachment, { preHandler: scoped.authenticate, config: { allowApiToken: true, rateLimit }, errorHandler,
            schema: { params: DiscussionAttachmentReadRequestV1Schema, querystring: AttachmentReadQuerySchema,
                response: { 200: DiscussionAttachmentReadResponseV1Schema, ...DiscussionAttachmentErrorResponses } },
        }, async (request, reply) => {
            const result = await readDiscussionAttachment({ ...request.params, ...request.query, actorAccountId: request.userId,
                authentication: readSessionAccessAuthenticationFromRequest(request) });
            return result.ok ? reply.send(result.value) : reply.code(statusForFailure(result.error)).send(discussionFailureBody(result));
        });
        routes.get('/v2/sessions/:sessionId/discussions/:discussionId/messages/:messageId/attachments/:blobId', { preHandler: scoped.authenticate, config: { rateLimit }, errorHandler,
            schema: { params: z.extend(DiscussionAttachmentReadRequestV1Schema, { sessionId: z.string().check(z.minLength(1)) }), querystring: AttachmentReadQuerySchema,
                response: { 200: DiscussionAttachmentReadResponseV1Schema, ...DiscussionAttachmentErrorResponses } },
        }, async (request, reply) => {
            const { sessionId: _sessionId, ...attachment } = request.params;
            const authentication = readSignedSessionAuthenticationFromRequest(request);
            const result = authentication ? await readDiscussionAttachment({ ...attachment, ...request.query, actorAccountId: request.userId, authentication })
                : discussionFailure('discussion_not_found');
            return result.ok ? reply.send(result.value) : reply.code(statusForFailure(result.error)).send(discussionFailureBody(result));
        });
        routes.delete(DISCUSSION_HTTP_PATHS_V1.attachment, {
            preHandler: [scoped.authenticate, requireRouteActionAuthority(DISCUSSION_ATTACHMENT_REMOVE_ACTION_ID_V1, 'account')],
            config: { rateLimit }, errorHandler,
            schema: { params: DiscussionAttachmentReadRequestV1Schema,
                response: { 200: DiscussionAttachmentRemovedV1Schema, ...DiscussionAttachmentErrorResponses,
                    403: z.union([DiscussionErrorResponseV1Schema, PresentUserRequiredResponseSchema]) } },
        }, async (request, reply) => {
            const result = await removeDiscussionAttachment({ ...request.params, actorAccountId: request.userId,
                authentication: readSessionAccessAuthenticationFromRequest(request) });
            return result.ok ? reply.send(result.value) : reply.code(statusForFailure(result.error)).send({ error: result.error });
        });
        routes.post(DISCUSSION_HTTP_PATHS_V1.upload, { preHandler: scoped.authenticate, config: { rateLimit }, errorHandler,
            schema: { querystring: DiscussionPostSlotNoticeQueryV1Schema },
        }, async (request, reply) => {
            const prepared: PreparedDiscussionAttachmentWrite[] = [];
            const uploadIds: string[] = [];
            let stageId: string | null = null;
            let conversionResult: unknown;
            let response: Readonly<{ statusCode: number; body: unknown }> | undefined;
            let canceled = request.raw.aborted;
            const cancelStage = async () => {
                if (!stageId) return;
                await cancelDiscussionAttachmentAccountEncryptionConversion({ accountId: request.userId, uploadId: stageId });
            };
            const onAbort = () => { canceled = true; };
            const onResponseClose = () => {
                if (reply.raw.writableFinished) return;
                canceled = true;
                void cancelStage().catch(() => log({ module: 'api', level: 'warn' }, 'Discussion conversion retained private cleanup custody'));
            };
            request.raw.once('aborted', onAbort);
            reply.raw.once('close', onResponseClose);
            reply.raw.once('finish', () => reply.raw.off('close', onResponseClose));
            const authentication = readSessionAccessAuthenticationFromRequest(request);
            try {
                if (!(request.body instanceof Readable)) throw new DiscussionUploadRefusal('discussion_invalid_content');
                let ownerAccountId = request.userId;
                let destination: DiscussionAttachmentUploadRequestV1 | undefined;
                let agentPublication: DiscussionAgentPublisherPublicationV1 | null = null;
                const metadata = await readBinaryUploadFrameV1(request.body, {
                    metadataMaxBytes: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1,
                    decodeMetadata: decodeDiscussionUploadMetadataV1,
                    onMetadata: async value => {
                        destination = value;
                        if (value.operation !== 'encryption-conversion' && value.agent) {
                            // Like the trusted socket publisher, this installed-host
                            // carrier attests upstream Action approval and provenance.
                            // Raw credentials cannot supply that publisher authority.
                            if ((request.authTokenKind !== 'account' && request.authTokenKind !== 'terminal')
                                || request.externalActionExecutionAuthorized)
                                throw new DiscussionUploadRefusal('discussion_post_denied');
                            const homeId = await getOrCreateServerIdentityId();
                            const publication = readDiscussionAttachmentAgentPublicationV1(value);
                            if (!publication) throw new DiscussionUploadRefusal('discussion_post_denied');
                            agentPublication = publication;
                            if (!await inReadSnapshot(tx => isCurrentAgentUploadInTx(tx, {
                                accountId: request.userId, homeId, metadata: value, publication,
                            }))) throw new DiscussionUploadRefusal('discussion_post_denied');
                            const reviewed = 'draftReview' in publication && publication.draftReview;
                            // Reviewed replay already belongs to the installed Machine
                            // after its original Session publisher disconnects.
                            if (reviewed ? !publication.sourceSession && !('replyReturn' in publication && publication.replyReturn)
                                : !await hasCurrentSessionActionRpcSourceBinding({ accountId: request.userId,
                                    machineId: value.agent.machineId, installationId: value.agent.installationId,
                                    sourceSessionId: publication.sessionId, resolveCurrentSessionMachine: app.resolveCurrentSessionMachine }))
                                throw new DiscussionUploadRefusal('discussion_post_denied');
                        } else {
                            const actionId = value.operation === 'create' ? 'discussion.create'
                                : value.operation === 'reply' ? 'discussion.reply' : 'discussion.post';
                            // Unsigned uploads retain the ordinary route authority floor.
                            const authority = await requireRouteActionAuthority(actionId)({ ...request, body: value.input }, reply);
                            if (reply.sent || authority !== undefined) throw new DiscussionUploadRefusal('discussion_post_denied');
                        }
                        ownerAccountId = await admitUpload(request.userId, authentication, value);
                        if (value.attachments.length > 0) {
                            await assertPrivateStorageAvailable();
                            await cleanupRejectedDiscussionAttachmentUploads(ownerAccountId);
                        }
                        return value.attachments;
                    },
                    onSegment: async (index, chunks) => {
                        const target = destination;
                        const segment = target?.attachments[index];
                        if (!target || !segment || canceled) throw new DiscussionUploadRefusal('discussion_invalid_content');
                        const opened = await lifecycle.openUploadTransferSession<unknown>({ target: {
                            destPath: ownerAccountId, destDisplayPath: segment.blobId, overwrite: false,
                            expectedSizeBytes: segment.storedSizeBytes,
                            finalizeUpload: async ({ tempPath, sizeBytes, sha256 }) => {
                                try {
                                    if (canceled) throw new Error('Discussion upload canceled');
                                    const content = { t: segment.t, staged: { tempPath, sizeBytes, sha256 } };
                                    if (target.operation === 'encryption-conversion') {
                                        const stage = await stageDiscussionAttachmentAccountEncryptionConversion({ accountId: request.userId,
                                            ...target.input, content });
                                        stageId = stage.uploadId;
                                        if (canceled) { await cancelStage(); throw new Error('Discussion upload canceled'); }
                                        return { success: true, path: segment.blobId, sizeBytes, result: stage };
                                    }
                                    const candidate = await prepareDiscussionAttachmentWrite({ accountId: ownerAccountId, blobId: segment.blobId, content });
                                    // Preparation retains only lengths/digests after persisting this file.
                                    prepared.push(candidate);
                                    return { success: true, path: segment.blobId, sizeBytes };
                                } catch (error) {
                                    if (!(error instanceof PrivateStorageUnavailableError)) throw error;
                                    return { success: true, path: segment.blobId, sizeBytes, result: error };
                                } finally { await rm(tempPath, { force: true }); }
                            },
                        } });
                        uploadIds.push(opened.uploadId);
                        // The request owns this segment across waits for its next bytes.
                        const releaseUpload = store.beginUploadSessionOperation(opened.uploadId)?.release;
                        try {
                            let chunkIndex = 0;
                            for await (const chunk of chunks) for (let offset = 0; offset < chunk.byteLength; offset += config.chunkSizeBytes) {
                                if (canceled) throw new Error('Discussion upload canceled');
                                const written = await lifecycle.writeUploadTransferChunk({ uploadId: opened.uploadId, index: chunkIndex++,
                                    contentBytes: chunk.subarray(offset, offset + config.chunkSizeBytes) });
                                if (!written.success) throw new Error('Discussion upload chunk refused');
                            }
                            const finalized = await lifecycle.finalizeUploadTransferSession({ uploadId: opened.uploadId });
                            if (!finalized.success) throw new Error('Discussion upload incomplete');
                            const result = finalized.finalized.result;
                            if (result instanceof PrivateStorageUnavailableError) throw result;
                            if (target.operation === 'encryption-conversion') conversionResult = result;
                        } finally { releaseUpload?.(); }
                    },
                });
                if (canceled) throw new DiscussionUploadRefusal('discussion_invalid_content');
                if (metadata.operation === 'encryption-conversion') response = { statusCode: 200, body: conversionResult };
                else {
                    const actor = { actorAccountId: request.userId, authentication, preparedAttachments: prepared };
                    const result = await (async () => {
                        if (metadata.agent && agentPublication) {
                            return publishAgentUpload({ accountId: request.userId, authentication,
                                publication: agentPublication, preparedAttachments: prepared });
                        }
                        if (metadata.operation === 'create') return createDiscussion({ ...actor, request: metadata.input });
                        const { discussionId, ...postRequest } = metadata.input;
                        const post = await postDiscussionMessage({ ...actor, discussionId, request: postRequest });
                        reply.header('Vary', 'Accept');
                        return post.ok ? { ...post, value: projectDiscussionPostResponseV1(post.value, request.headers.accept,
                            request.query.slotNotice === '1') } : post;
                    })();
                    response = result.ok ? { statusCode: 200, body: result.value }
                        : { statusCode: statusForFailure(result.error), body: discussionFailureBody(result) };
                }
            } catch (error) {
                const refusal = error instanceof DiscussionUploadRefusal ? error.code
                    : error instanceof PrivateStorageUnavailableError ? 'discussion_content_unavailable' : undefined;
                if (!refusal) logUnexpectedRequestError(error, { module: 'fastify-error', httpRequestId: request.id });
                await cancelStage();
                if (reply.sent) return;
                const code = refusal ?? 'discussion_invalid_content';
                response = { statusCode: statusForFailure(code), body: { error: code } };
            } finally {
                request.raw.off('aborted', onAbort);
                reply.raw.off('close', onResponseClose);
                for (const uploadId of uploadIds) await lifecycle.abortUploadTransferSession({ uploadId });
                for (const candidate of prepared) {
                    try { await discardDiscussionAttachmentCandidate(candidate); }
                    catch {
                        // The shared rejected custody row retains the exact locator for the next upload/erasure.
                        log({ module: 'api', level: 'warn' }, 'Discussion upload retained private cleanup custody');
                    }
                }
            }
            if (response) return reply.code(response.statusCode).send(response.body);
        });
        routes.delete(DISCUSSION_HTTP_PATHS_V1.attachmentUpload, { preHandler: scoped.authenticate, errorHandler,
            schema: { params: z.strictObject({ uploadId: z.string().check(z.uuid()) }) },
        }, async (request, reply) => {
            await cancelDiscussionAttachmentAccountEncryptionConversion({ accountId: request.userId, uploadId: request.params.uploadId });
            return reply.send({ success: true });
        });
    });
}
