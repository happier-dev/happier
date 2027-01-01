import { Readable } from 'node:stream';
import { rm } from 'node:fs/promises';
import { z } from 'zod/mini';
import {
    ARTIFACT_DESIGN_BUILD_ADMISSION_PATH_V1, ARTIFACT_DESIGN_BUILD_UPLOAD_PATH_V1, ArtifactDesignBuildAdmissionResultV1Schema,
    ArtifactDesignBuildAdmissionV1Schema, ArtifactDesignBuildAudienceWidenedV1Schema, ArtifactDesignBuildUploadV1Schema,
} from '@happier-dev/protocol/artifacts/artifactDesignBuildUploadV1';
import { ArtifactDesignBuildNumberResultV1Schema } from '@happier-dev/protocol/artifacts/artifactDesignBuildV1';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import { ArtifactQuotaExceededV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { decodeBinaryUploadMetadataV1, readBinaryUploadFrameV1, BinaryUploadFrameErrorV1 } from '@happier-dev/transfers';
import { type TransferSessionStore, type createTransferSessionLifecycle, type readFiniteTransferConfig } from '@happier-dev/transfers/node';
import { appendArtifactDesignBuild, inspectArtifactDesignBuildAppend, inspectArtifactDesignBuildAudience, type BuildBlob } from '@/app/artifacts/artifactDesignBuildService';
import { resolveSessionAccessForOperation } from '@/app/session/access/sessionAccess';
import { readCurrentSessionPublicationAudienceInTx } from '@/app/session/access/sessionRecipients';
import { readSessionAccessAuthenticationFromRequest, asksWithLimitedAccess, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { discardAfterRefusal } from '@/storage/privateFiles/accountPrivateFileCustody';
import { readArtifactPrivateStorageHttpRefusal } from '@/app/artifacts/artifactMutationHttpResponse';
import type { Tx } from '@/storage/inTx';
import type { Fastify } from '../../types';
import { restoreExternalActionHttpRequestBody } from '../../utils/externalActionHttpBody';

const typedRefusal = z.looseObject({ error: z.string() });
type AppendRefusal = Exclude<Awaited<ReturnType<typeof appendArtifactDesignBuild>>, { ok: true }>
    | { ok: false; error: 'credential_scope_denied' };
type AppendResult = AppendRefusal | { ok: true; number: number };
function statusFor(error: AppendRefusal['error']) {
    switch (error) {
        case 'artifact_not_found': return 404 as const;
        case 'artifact_design_build_deleted': return 410 as const;
        case 'artifact_design_build_audience_widened': return 409 as const;
        case 'artifact_content_unavailable': return 503 as const;
        default: return 403 as const;
    }
}

class AppendRefused extends Error {
    constructor(readonly result: AppendResult) {
        super('Build append settled at admission');
    }
}

type Receiver = Readonly<{
    config: ReturnType<typeof readFiniteTransferConfig>;
    store: TransferSessionStore;
    lifecycle: ReturnType<typeof createTransferSessionLifecycle>;
}>;

function admitBuildSource(input: {
    actorAccountId: string; sessionId: string; authentication: SessionAccessAuthentication;
}) {
    return async (tx: Tx) => {
        const { actorAccountId, sessionId, authentication } = input;
        const capturedSessionId = authentication.contentDisclosureSessionId;
        if (asksWithLimitedAccess(authentication)
            || (capturedSessionId ? capturedSessionId !== sessionId || !authentication.contentDisclosureForOwnAccount
                : !authentication.verifiedPresentAccountCredential && !authentication.externalActionExecutionAuthorized)) return null;
        const source = await resolveSessionAccessForOperation(tx, { accountId: actorAccountId, sessionId,
            authentication, capability: 'readTranscript', routing: 'owner' });
        if (source.status !== 'allowed' || source.routingSession?.accountId !== actorAccountId) return null;
        const audience = await readCurrentSessionPublicationAudienceInTx(tx, { sessionId });
        if (!audience.recipientAccountIds.includes(actorAccountId)) return null;
        return { admittedSourceAudiences: [audience.recipientAccountIds.map(accountId => ({ kind: 'account' as const, accountId }))] };
    };
}

const restrictedCredentialBinding = { scope: 'session', session: 'body.sessionId', allowSessionRuntime: false } as const;

export function registerArtifactDesignBuildUpload(app: Fastify, receiver: Receiver): void {
    app.post(ARTIFACT_DESIGN_BUILD_ADMISSION_PATH_V1, {
        preHandler: app.authenticate,
        config: { restrictedCredentialBinding },
        schema: { params: z.strictObject({ id: z.string() }), body: ArtifactDesignBuildAdmissionV1Schema, response: {
            200: ArtifactDesignBuildAdmissionResultV1Schema, 403: typedRefusal, 404: typedRefusal,
            409: ArtifactDesignBuildAudienceWidenedV1Schema, 410: typedRefusal, 503: typedRefusal,
        } },
    }, async (request, reply) => {
        const source = { actorAccountId: request.userId, sessionId: request.body.sessionId,
            authentication: readSessionAccessAuthenticationFromRequest(request) };
        const result = await inspectArtifactDesignBuildAudience({ ...source, requestId: request.body.requestId, artifactId: request.params.id,
            admitSourcesInTx: admitBuildSource(source) });
        if (result.ok) return reply.send({ readers: [], savedBuildNumber: result.savedBuildNumber });
        const { ok: _ok, ...refusal } = result;
        return reply.code(statusFor(result.error)).send(refusal);
    });
    app.post(ARTIFACT_DESIGN_BUILD_UPLOAD_PATH_V1, {
        config: { restrictedCredentialBinding },
        schema: { params: z.strictObject({ id: z.string() }), response: {
            200: ArtifactDesignBuildNumberResultV1Schema, 400: typedRefusal, 403: typedRefusal,
            404: typedRefusal, 409: ArtifactDesignBuildAudienceWidenedV1Schema, 410: typedRefusal,
            413: z.union([ArtifactQuotaExceededV1Schema, typedRefusal]), 415: typedRefusal, 503: typedRefusal,
        } },
    }, async (request, reply) => {
        const stream = request.body;
        if (!(stream instanceof Readable)) return reply.code(415).send({ error: 'artifact_upload_media_type_required' });
        const artifactId = request.params.id;
        let admission: Readonly<{
            input: Parameters<typeof inspectArtifactDesignBuildAppend>[0];
            uploads: NonNullable<ReturnType<typeof ArtifactDesignBuildUploadV1Schema.parse>['blobs'][number]['upload']>[];
            result: Exclude<Awaited<ReturnType<typeof inspectArtifactDesignBuildAppend>>, { ok: boolean }>;
        }> | undefined;
        const staged: Array<Readonly<{ t: 'plain' | 'encrypted'; staged: { tempPath: string; sizeBytes: number; sha256: string } }>> = [];
        try {
            const metadata = await readBinaryUploadFrameV1(stream, {
                metadataMaxBytes: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1,
                decodeMetadata: bytes => {
                    const raw = decodeBinaryUploadMetadataV1(bytes);
                    if (!restoreExternalActionHttpRequestBody(request, raw)) request.body = raw;
                    return ArtifactDesignBuildUploadV1Schema.parse(request.body);
                },
                onMetadata: async value => {
                    // Authenticate the logical metadata before opening any picture segment.
                    await app.authenticate(request, reply);
                    if (reply.sent) throw new Error('Artifact upload authentication refused');
                    const { sessionId, audienceApproval } = value;
                    const authentication = readSessionAccessAuthenticationFromRequest(request);
                    if (audienceApproval) {
                        const reviewedChild = 'artifactId' in audienceApproval;
                        const authorized = reviewedChild
                            ? request.externalActionExecutionAuthorized === true && request.externalActionReviewedChildAdmission
                                && request.authAuthority === 'present_user'
                            : authentication.verifiedPresentAccountCredential && !authentication.contentDisclosureSessionId
                                && request.externalActionExecutionAuthorized !== true && !asksWithLimitedAccess(authentication)
                                && audienceApproval.requesterAccountId === request.userId
                                && audienceApproval.sessionId === sessionId && audienceApproval.designArtifactId === artifactId;
                        if (!sessionId || !authorized) throw new AppendRefused({ ok: false, error: 'credential_scope_denied' });
                    }
                    const source = { actorAccountId: request.userId, sessionId, authentication };
                    const presentPicture = sessionId === undefined && authentication.verifiedPresentAccountCredential
                        && !authentication.contentDisclosureSessionId
                        && request.externalActionExecutionAuthorized !== true && !asksWithLimitedAccess(authentication);
                    if (sessionId === undefined && !presentPicture) {
                        throw new AppendRefused({ ok: false, error: 'artifact_content_unavailable' });
                    }
                    const admitSourcesInTx = sessionId === undefined
                        ? async () => 'direct_picture' as const
                        : admitBuildSource({ ...source, sessionId });
                    const uploads = value.blobs.flatMap(blob => blob.upload ? [blob.upload] : []);
                    const { audienceApproval: _approval, ...metadata } = value;
                    const input = { ...source, artifactId, ...metadata, admitSourcesInTx,
                        approvedPrincipals: audienceApproval?.principals, pictureModes: uploads.map(upload => upload.t) };
                    const result = await inspectArtifactDesignBuildAppend(input);
                    if (result.ok !== undefined) throw new AppendRefused(result);
                    admission = { input, result, uploads };
                    return uploads;
                },
                onSegment: async (index, chunks) => {
                    const upload = admission?.uploads[index];
                    if (!upload) throw new Error('Artifact upload segment is missing');
                    const session = await receiver.lifecycle.openUploadTransferSession({ target: {
                        destPath: request.userId, destDisplayPath: artifactId, overwrite: false, expectedSizeBytes: upload.storedSizeBytes,
                        finalizeUpload: async ({ tempPath, sizeBytes, sha256 }) => {
                            staged.push({ t: upload.t, staged: { tempPath, sizeBytes, sha256 } });
                            return { success: true, path: artifactId, sizeBytes };
                        },
                    } });
                    const release = receiver.store.beginUploadSessionOperation(session.uploadId)?.release;
                    try {
                        let part = 0;
                        for await (const chunk of chunks) {
                            for (let from = 0; from < chunk.length; from += receiver.config.chunkSizeBytes) {
                                const result = await receiver.lifecycle.writeUploadTransferChunk({ uploadId: session.uploadId, index: part++,
                                    contentBytes: chunk.subarray(from, from + receiver.config.chunkSizeBytes) });
                                if (!result.success) throw new Error('Artifact upload chunk refused');
                            }
                        }
                        if (!(await receiver.lifecycle.finalizeUploadTransferSession(session)).success) throw new Error('Artifact upload incomplete');
                    } finally {
                        release?.();
                        await discardAfterRefusal(async () => { await receiver.lifecycle.abortUploadTransferSession(session); });
                    }
                },
            });
            let index = 0;
            const blobs: BuildBlob[] = metadata.blobs.map(({ blobId, upload }) => upload
                ? { blobId, content: staged[index++]! } : { blobId });
            if (!admission) throw new Error('Artifact upload admission is missing');
            const result = await appendArtifactDesignBuild({ ...admission.input, blobs }, admission.result);
            if (result.ok) return reply.send({ number: result.number });
            const { ok: _ok, ...refusal } = result;
            return reply.code(result.error === 'quota_exceeded' ? 413 : statusFor(result.error)).send(refusal);
        } catch (error) {
            if (reply.sent) return;
            if (error instanceof AppendRefused) {
                const { result } = error;
                if (result.ok) return reply.send({ number: result.number });
                const { ok: _ok, ...refusal } = result;
                return reply.code(result.error === 'quota_exceeded' ? 413 : statusFor(result.error)).send(refusal);
            }
            const refusal = readArtifactPrivateStorageHttpRefusal(error);
            if (refusal) return reply.code(503).send(refusal.body);
            if (error instanceof BinaryUploadFrameErrorV1) return reply.code(413).send({ error: 'artifact_upload_metadata_too_large' });
            return reply.code(400).send({ error: 'artifact_upload_failed' });
        } finally {
            await Promise.all(staged.map(({ staged: file }) => discardAfterRefusal(() => rm(file.tempPath, { force: true }))));
        }
    });
}
