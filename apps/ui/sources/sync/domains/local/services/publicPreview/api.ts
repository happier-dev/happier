import type {
    DaemonLocalServicePublicPreviewCopyUrlRequestV1,
    DaemonLocalServicePublicPreviewCopyUrlResponseV1,
    DaemonLocalServicePublicPreviewCreateRequestV1,
    DaemonLocalServicePublicPreviewCreateResponseV1,
    DaemonLocalServicePublicPreviewRevokeRequestV1,
    DaemonLocalServicePublicPreviewRevokeResponseV1,
    DaemonLocalServicePublicPreviewStatusRequestV1,
    LocalServicePublicExposureV1,
    LocalServicePublicPreviewSnapshotV1,
} from '@happier-dev/protocol/local/services/public/v1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import type { LocalServicePreviewServiceTargetV1 } from '@happier-dev/protocol/local/services/preview/v1';
import type { LocalServiceRpcFailureMetadata } from '../rpcFailure';

export type LocalServicePublicPreviewFailureReason =
    | 'unavailable'
    | 'feature_disabled'
    | 'request_failed'
    | 'invalid_response';

type LocalServicePublicPreviewFailureResult = LocalServiceRpcFailureMetadata & Readonly<{
    ok: false;
    reason: LocalServicePublicPreviewFailureReason;
}>;

export type LocalServicePublicPreviewStatusClientInput = Readonly<{
    request: DaemonLocalServicePublicPreviewStatusRequestV1;
    serverId?: string | null;
    accountId?: string | null;
    signal?: AbortSignal;
}>;

export type LocalServicePublicPreviewCreateClientInput = Readonly<{
    request: DaemonLocalServicePublicPreviewCreateRequestV1;
    serverId?: string | null;
    signal?: AbortSignal;
}>;

export type LocalServicePublicPreviewRevokeClientInput = Readonly<{
    request: DaemonLocalServicePublicPreviewRevokeRequestV1;
    serverId?: string | null;
    signal?: AbortSignal;
}>;

export type LocalServicePublicPreviewCopyUrlClientInput = Readonly<{
    request: DaemonLocalServicePublicPreviewCopyUrlRequestV1;
    serverId?: string | null;
    signal?: AbortSignal;
}>;

export type LocalServicePublicPreviewStatusClientResult =
    | Readonly<{ ok: true; snapshot: LocalServicePublicPreviewSnapshotV1 }>
    | LocalServicePublicPreviewFailureResult;

export type LocalServicePublicPreviewCreateClientResult =
    | Readonly<{ ok: true; response: DaemonLocalServicePublicPreviewCreateResponseV1 }>
    | LocalServicePublicPreviewFailureResult;

export type LocalServicePublicPreviewRevokeClientResult =
    | Readonly<{ ok: true; response: DaemonLocalServicePublicPreviewRevokeResponseV1 }>
    | LocalServicePublicPreviewFailureResult;

export type LocalServicePublicPreviewCopyUrlClientResult =
    | Readonly<{ ok: true; response: DaemonLocalServicePublicPreviewCopyUrlResponseV1 }>
    | LocalServicePublicPreviewFailureResult;

function exposureMatchesRequest(
    exposure: LocalServicePublicExposureV1,
    request: Readonly<{
        machineId: string;
        sessionId?: string;
        serviceTarget?: LocalServicePreviewServiceTargetV1;
        previewId: string;
        exposureId?: string;
    }>,
): boolean {
    return exposure.machineId === request.machineId
        && exposure.sessionId === request.sessionId
        && matchesLocalServicePublicPreviewServiceBinding(exposure.serviceTarget, request.serviceTarget)
        && exposure.previewId === request.previewId
        && (!request.exposureId || exposure.exposureId === request.exposureId);
}

export function matchesLocalServicePublicPreviewServiceBinding(actual: LocalServicePreviewServiceTargetV1 | undefined, expected: LocalServicePreviewServiceTargetV1 | undefined): boolean {
    if (!actual || !expected) return actual === expected;
    return createCanonicalJsonSigningInput(actual) === createCanonicalJsonSigningInput(expected);
}

function snapshotMatchesRequest(
    snapshot: LocalServicePublicPreviewSnapshotV1,
    request: DaemonLocalServicePublicPreviewStatusRequestV1,
): boolean {
    return snapshot.machineId === request.machineId
        && (!request.sessionId || snapshot.sessionId === request.sessionId)
        && (!request.previewId || snapshot.previewId === request.previewId)
        && (!request.serviceTarget || snapshot.exposures.every(exposure => matchesLocalServicePublicPreviewServiceBinding(exposure.serviceTarget, request.serviceTarget)))
        && (!request.exposureId || snapshot.exposures.every((exposure) => exposure.exposureId === request.exposureId));
}

export function isPublicPreviewSnapshotForRequest(
    snapshot: LocalServicePublicPreviewSnapshotV1,
    request: DaemonLocalServicePublicPreviewStatusRequestV1,
): boolean {
    return snapshotMatchesRequest(snapshot, request);
}

export function isPublicPreviewCreateResponseForRequest(
    response: DaemonLocalServicePublicPreviewCreateResponseV1,
    request: DaemonLocalServicePublicPreviewCreateRequestV1,
): boolean {
    return exposureMatchesRequest(response.exposure, request)
        && response.exposure.temporaryRoute?.provider === request.temporaryProvider
        && (!response.snapshot || snapshotMatchesRequest(response.snapshot, request));
}

export function isPublicPreviewRevokeResponseForRequest(
    response: DaemonLocalServicePublicPreviewRevokeResponseV1,
    request: DaemonLocalServicePublicPreviewRevokeRequestV1,
): boolean {
    return response.exposureId === request.exposureId
        && snapshotMatchesRequest(response.snapshot, request);
}

export function isPublicPreviewCopyUrlResponseForRequest(
    response: DaemonLocalServicePublicPreviewCopyUrlResponseV1,
    request: DaemonLocalServicePublicPreviewCopyUrlRequestV1,
): boolean {
    return response.machineId === request.machineId
        && response.sessionId === request.sessionId
        && matchesLocalServicePublicPreviewServiceBinding(response.serviceTarget, request.serviceTarget)
        && response.previewId === request.previewId
        && response.exposureId === request.exposureId;
}
