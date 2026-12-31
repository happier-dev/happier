import type { ApprovalProfileRulesChangeV1 } from '@happier-dev/protocol/artifacts/artifactMutationHttpV1';
import type { ReviewCreateMetadataV1, ReviewMetadataWriteV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewWorkflowLinkArtifactMutationV1Schema } from '@happier-dev/protocol/artifacts/artifactMutationHttpV1';
import { createHash } from 'node:crypto';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { projectArtifactHttpRead } from './artifactHttpRead';
import { eventRouter, buildNewArtifactUpdate, buildUpdateArtifactUpdate } from '@/app/events/eventRouter';
import type { ArtifactMutationTransactionGuard } from './artifactAccessService';
import { createArtifact, updateArtifact, updateArtifactHintsBatch, type UpdateArtifactResult } from './artifactWriteService';
import { randomKeyNaked } from '@/utils/keys/randomKeyNaked';
import { log } from '@/utils/logging/log';
import * as privacyKit from 'privacy-kit';
import type { ArtifactBlobWriteInput } from './artifactBlobService';
import type { CoordinationMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { readDatabaseErrorCode } from '@/storage/transactionErrors';
import { PrivateStorageUnavailableError } from '@/storage/blob/files';
import type { ApprovalArtifactQueryHintsV1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import type { ArtifactIdScopeV1 } from '@happier-dev/protocol';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { readArtifactWriteAccessRefusalV1, type ArtifactRecipientKeyEnvelopeInputV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import type { ArtifactKindWriteBatchInputV1, ArtifactKindWriteBatchResponseV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { ApprovalTranscriptVisualPublicationV1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';

export type ArtifactHttpMutationResult = Awaited<ReturnType<typeof createArtifactHttpMutation | typeof updateArtifactHttpMutation>>;
export type ArtifactCreateHttpInput = Readonly<{ id: string; owner?: ArtifactOwnerV1; recipientKeyEnvelopes?: readonly ArtifactRecipientKeyEnvelopeInputV1[]; idScope?: ArtifactIdScopeV1; kind?: string; reviewMetadata?: ReviewCreateMetadataV1; header: string; body: string; dataEncryptionKey: string; provenance?: string | null; provenanceDataEncryptionKey?: string | null; expectedOwnerContentPublicKeyFingerprint?: string; blob?: ArtifactBlobWriteInput; memoryDecisionSource?: CoordinationMessageRefV1 } & Partial<ApprovalArtifactQueryHintsV1>>;
export type ArtifactUpdateHttpInput = Readonly<{ updateOperationId?: string; transcriptVisualPublication?: ApprovalTranscriptVisualPublicationV1; kind?: string; reviewMetadata?: ReviewMetadataWriteV1; header?: string; expectedHeaderVersion?: number; body?: string; expectedBodyVersion?: number; expectedMetadataRevision?: import('@happier-dev/protocol/artifacts/artifactRevisionV1').ArtifactRevisionV1; provenance?: string | null; provenanceDataEncryptionKey?: string | null; expectedOwnerContentPublicKeyFingerprint?: string; blob?: ArtifactBlobWriteInput | null; memoryDecisionSource?: CoordinationMessageRefV1 } & Partial<ApprovalArtifactQueryHintsV1>>;

export function readArtifactPrivateStorageHttpRefusal(error: unknown) {
    return error instanceof PrivateStorageUnavailableError
        ? { statusCode: 503 as const, body: { error: error.code, reason: error.reason } }
        : null;
}

/** Bind a retry nonce to the exact mutation, with binary bytes identified by their admitted blob id. */
export function deriveArtifactUpdateOperationKey(input: Readonly<{
    updateOperationId?: string;
    blob?: Readonly<{ blobId: string }> | null;
}>) {
    return input.updateOperationId ? createHash('sha256').update(
        createCanonicalJsonSigningInput(projectNativeJsonValueForTransport({ ...input, blob: input.blob ? { blobId: input.blob.blobId } : input.blob })),
    ).digest('hex') : undefined;
}

function memoryDecisionHttpFailure(error: string) {
    if (error === 'memory_decision_source_unavailable') return { statusCode: 404 as const, body: { error: 'memory_decision_source_unavailable' as const } };
    if (error === 'memory_decision_source_unsupported') return { statusCode: 409 as const, body: { error: 'memory_decision_source_unsupported' as const } };
    if (error === 'memory_decision_disclosure_denied') return { statusCode: 403 as const, body: { error: 'memory_decision_disclosure_denied' as const } };
    return null;
}

function artifactUpdateHttpRefusal(result: Extract<UpdateArtifactResult, { ok: false }>) {
    const accessRefusal = readArtifactWriteAccessRefusalV1(result.error);
    if (accessRefusal) return { statusCode: 403 as const, body: { error: accessRefusal } };
    if (result.error === 'artifact_content_unavailable') return { statusCode: 503 as const, body: { error: result.error } };
    const decisionFailure = memoryDecisionHttpFailure(result.error);
    if (decisionFailure) return decisionFailure;
    if (result.error === 'artifact_binary_content_requires_explicit_update') {
        return { statusCode: 409 as const, body: { error: result.error } };
    }
    if (result.error === 'quota_exceeded') return { statusCode: 413 as const, body: { error: result.error, budget: result.budget, limitBytes: result.limitBytes, usedBytes: result.usedBytes } };
    if (result.error === 'invalid-params') return { statusCode: 400 as const, body: { error: 'Invalid parameters' as const } };
    if (result.error === 'not-found') return { statusCode: 404 as const, body: { error: 'Artifact not found' as const } };
    return { statusCode: 500 as const, body: { error: 'Failed to update artifact' as const } };
}

export async function updateArtifactHintsBatchHttpMutation(
    userId: string,
    { items }: ArtifactKindWriteBatchInputV1,
    authentication: SessionAccessAuthentication,
    writerAuthTokenKind: unknown,
) {
    if (new Set(items.map(item => item.artifactId)).size !== items.length) {
        return { statusCode: 400 as const, body: { error: 'duplicate_artifact_id' as const } };
    }
    try {
        const results = await updateArtifactHintsBatch({ actorUserId: userId, items, authentication, writerAuthTokenKind });
        const body: ArtifactKindWriteBatchResponseV1 = { items: results.map((result, index) => {
            const artifactId = items[index].artifactId;
            return result.ok ? { artifactId, success: true } : {
                artifactId, success: false,
                error: result.error === 'version-mismatch' ? result.error : artifactUpdateHttpRefusal(result).body.error,
            };
        }) };
        return { statusCode: 200 as const, body };
    } catch (error) {
        const storageRefusal = readArtifactPrivateStorageHttpRefusal(error);
        if (storageRefusal) return storageRefusal;
        const databaseError = readDatabaseErrorCode(error);
        if (databaseError) return { statusCode: 503 as const, body: { error: databaseError, statusCode: 503 as const } };
        log({ module: 'api', level: 'error', errorName: error instanceof Error ? error.name : undefined }, 'Failed to update Artifact query hints');
        return { statusCode: 500 as const, body: { error: 'Failed to update artifact' as const } };
    }
}

export async function createArtifactHttpMutation(userId: string, input: ArtifactCreateHttpInput, authentication?: SessionAccessAuthentication,
    mutationGuard?: ArtifactMutationTransactionGuard,
    /** The request's verified credential kind (never request input). */
    writerAuthTokenKind?: unknown,
) {
        const { id, header, body, dataEncryptionKey, blob } = input;
        let createSucceeded = false;

        try {
            log({ module: 'api', artifactId: id, userId }, 'Creating artifact');
            const result = await createArtifact({
                actorUserId: userId,
                artifactId: id,
                owner: input.owner,
                recipientKeyEnvelopes: input.recipientKeyEnvelopes,
                mutationGuard,
                ...(input.idScope === undefined ? {} : { idScope: input.idScope }),
                kind: input.kind,
                reviewMetadata: input.reviewMetadata,
                approvalState: input.approvalState, approvalSessionId: input.approvalSessionId,
                header: privacyKit.decodeBase64(header),
                body: privacyKit.decodeBase64(body),
                dataEncryptionKey: privacyKit.decodeBase64(dataEncryptionKey),
                provenance: input.provenance == null ? undefined : privacyKit.decodeBase64(input.provenance),
                provenanceDataEncryptionKey: input.provenanceDataEncryptionKey == null ? undefined : privacyKit.decodeBase64(input.provenanceDataEncryptionKey),
                expectedOwnerContentPublicKeyFingerprint: input.expectedOwnerContentPublicKeyFingerprint,
                blob,
                memoryDecisionSource: input.memoryDecisionSource, authentication, writerAuthTokenKind,
            });

            if (!result.ok) {
                if (result.error === 'artifact_access_forbidden' || result.error === 'team_authentication_required'
                    || result.error === 'team_authentication_unavailable') return { statusCode: 403 as const, body: { error: result.error } };
                if (result.error === 'artifact_content_unavailable') return { statusCode: 503 as const, body: { error: result.error } };
                if (result.error === 'run_not_found') return { statusCode: 404 as const, body: { error: result.error } };
                const decisionFailure = memoryDecisionHttpFailure(result.error);
                if (decisionFailure) return decisionFailure;
                if (result.error === 'quota_exceeded') return { statusCode: 413 as const, body: { error: result.error, budget: result.budget, limitBytes: result.limitBytes, usedBytes: result.usedBytes } };
                if (result.error === 'invalid-params') {
                    return { statusCode: 400 as const, body: { error: 'Invalid parameters' as const } };
                }
                if (result.error === 'conflict') {
                    return { statusCode: 409 as const, body: {
                        error: 'Artifact with this ID already exists for another account' as const
                    } };
                }

                return { statusCode: 500 as const, body: { error: 'Failed to create artifact' as const } };
            }
            createSucceeded = true;

            if (result.didWrite && result.legacySocketPublication) {
                const newArtifactPayload = buildNewArtifactUpdate(result.artifact, result.cursor.resolveCursor(), randomKeyNaked(12));
                eventRouter.emitUpdate({
                    userId,
                    payload: newArtifactPayload,
                    recipientFilter: { type: 'user-scoped-only' }
                });
            } else {
                log({ module: 'api', artifactId: id, userId }, 'Found existing artifact');
            }

            return { statusCode: 200 as const, body: { ...projectArtifactHttpRead(result.artifact), created: result.didWrite } };
        } catch (error) {
            const storageRefusal = readArtifactPrivateStorageHttpRefusal(error);
            if (storageRefusal) return storageRefusal;
            const databaseError = readDatabaseErrorCode(error);
            // A failure after the write is acknowledged cannot certify rollback.
            if (databaseError && !createSucceeded) return { statusCode: 503 as const, body: { error: databaseError, statusCode: 503 as const } };
            log({ module: 'api', level: 'error' }, `Failed to create artifact: ${error}`);
            return { statusCode: 500 as const, body: { error: 'Failed to create artifact' as const } };
        }
    }

export async function updateArtifactHttpMutation(userId: string, artifactId: string, input: ArtifactUpdateHttpInput, authentication?: SessionAccessAuthentication,
    mutationGuard?: ArtifactMutationTransactionGuard,
    /** The request's verified credential kind (never request input). */
    writerAuthTokenKind?: unknown,
    approvalProfileRulesChange?: ApprovalProfileRulesChangeV1,
) {
        const id = artifactId;
        const { header, body, expectedBodyVersion, blob, expectedMetadataRevision } = input;
        const expectedHeaderVersion = expectedMetadataRevision?.headerVersion ?? input.expectedHeaderVersion;

        try {
            if (header !== undefined && expectedHeaderVersion === undefined) {
                return { statusCode: 400 as const, body: { error: 'Invalid parameters' as const } };
            }
            if (body !== undefined && expectedBodyVersion === undefined) {
                return { statusCode: 400 as const, body: { error: 'Invalid parameters' as const } };
            }

            const headerParam = header !== undefined && expectedHeaderVersion !== undefined
                ? { bytes: privacyKit.decodeBase64(header), expectedVersion: expectedHeaderVersion }
                : undefined;
            const bodyParam = body !== undefined && expectedBodyVersion !== undefined
                ? { bytes: privacyKit.decodeBase64(body), expectedVersion: expectedBodyVersion }
                : undefined;

            const link = !headerParam && !bodyParam ? ReviewWorkflowLinkArtifactMutationV1Schema.safeParse(input) : undefined;
            const workflowRunId = link?.success ? link.data.reviewMetadata.workflowRunId : undefined;
            const reviewWorkflowLink = link?.success && workflowRunId !== undefined ? {
                roundOrdinal: link.data.reviewMetadata.currentRoundOrdinal, runId: workflowRunId,
                composedWorkflowRunId: link.data.reviewMetadata.composedWorkflowRunId,
                revision: { headerVersion: link.data.expectedHeaderVersion, bodyVersion: link.data.expectedBodyVersion },
            } : undefined;
            if (!reviewWorkflowLink && !headerParam && !bodyParam && ((input.kind === undefined && input.approvalState === undefined && input.approvalSessionId === undefined) || expectedHeaderVersion === undefined)) {
                return { statusCode: 400 as const, body: { error: 'Invalid parameters' as const } };
            }

            // The nonce distinguishes independent claims even when their content is identical.
            // Bind it to the entire admitted request; uploaded bytes already belong to blobId.
            const operationInput = approvalProfileRulesChange ? { ...input, approvalProfileRulesChange } : input;
            const updateOperationKey = deriveArtifactUpdateOperationKey(operationInput);
            const result = await updateArtifact({
                updateOperationKey,
                approvalProfileRulesChange,
                transcriptVisualPublication: input.transcriptVisualPublication,
                actorUserId: userId,
                artifactId: id,
                mutationGuard,
                kind: input.kind,
                reviewMetadata: reviewWorkflowLink ? undefined : input.reviewMetadata,
                reviewWorkflowLink,
                approvalState: input.approvalState, approvalSessionId: input.approvalSessionId,
                expectedHeaderVersion,
                expectedRevision: expectedMetadataRevision,
                header: headerParam,
                body: bodyParam,
                provenance: input.provenance == null ? undefined : privacyKit.decodeBase64(input.provenance),
                provenanceDataEncryptionKey: input.provenanceDataEncryptionKey == null ? undefined : privacyKit.decodeBase64(input.provenanceDataEncryptionKey),
                expectedOwnerContentPublicKeyFingerprint: input.expectedOwnerContentPublicKeyFingerprint,
                blob,
                memoryDecisionSource: input.memoryDecisionSource, authentication, writerAuthTokenKind,
            });

            if (!result.ok) {
                if (result.error === 'version-mismatch') {
                    return { statusCode: 200 as const, body: {
                        success: false as const,
                        error: 'version-mismatch' as const,
                        ...((headerParam || input.kind !== undefined) && result.current && {
                            currentHeaderVersion: result.current.headerVersion,
                            currentHeader: Buffer.from(result.current.header).toString('base64'),
                        }),
                        ...(expectedMetadataRevision && result.current && { currentBodyVersion: result.current.bodyVersion }),
                        ...(bodyParam && result.current?.body !== undefined && {
                            currentBodyVersion: result.current.bodyVersion,
                            currentBody: Buffer.from(result.current.body).toString('base64'),
                        }),
                    } };
                }
                if (reviewWorkflowLink && result.error === 'invalid-params') {
                    return { statusCode: 400 as const, body: { error: 'invalid-params' as const } };
                }
                return artifactUpdateHttpRefusal(result);
            }

            const headerUpdate = headerParam && result.header
                ? { value: header!, version: result.header.version }
                : undefined;
            const bodyUpdate = bodyParam && result.body
                ? { value: body!, version: result.body.version }
                : undefined;

            for (const recipient of result.legacySocketPublication ? result.recipientUpdates : []) {
                eventRouter.emitUpdate({
                    userId: recipient.accountId,
                    payload: buildUpdateArtifactUpdate(id, recipient.cursor.resolveCursor(), randomKeyNaked(12), headerUpdate, bodyUpdate, recipient),
                    recipientFilter: { type: 'user-scoped-only' }
                });
            }

            return { statusCode: 200 as const, body: {
                success: true as const,
                ...(headerUpdate && { headerVersion: headerUpdate.version }),
                ...(result.approvalProfileConnectionsNeedUpdate === undefined ? {} : {
                    approvalProfileConnectionsNeedUpdate: result.approvalProfileConnectionsNeedUpdate,
                }),
                ...(bodyUpdate ? { bodyVersion: bodyUpdate.version }
                    : expectedMetadataRevision && { bodyVersion: expectedMetadataRevision.bodyVersion }),
            } };
        } catch (error) {
            const storageRefusal = readArtifactPrivateStorageHttpRefusal(error);
            if (storageRefusal) return storageRefusal;
            const databaseError = readDatabaseErrorCode(error);
            if (databaseError) return { statusCode: 503 as const, body: { error: databaseError, statusCode: 503 as const } };
            log({ module: 'api', level: 'error' }, `Failed to update artifact: ${error}`);
            return { statusCode: 500 as const, body: { error: 'Failed to update artifact' as const } };
        }
    }
