import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import type {
    DaemonLocalServicePublicPreviewCopyUrlRequestV1,
    DaemonLocalServicePublicPreviewCopyUrlResponseV1,
    DaemonLocalServicePublicPreviewCreateRequestV1,
    DaemonLocalServicePublicPreviewCreateResponseV1,
    DaemonLocalServicePublicPreviewRevokeRequestV1,
    DaemonLocalServicePublicPreviewRevokeResponseV1,
    DaemonLocalServicePublicPreviewStatusRequestV1,
    LocalServicePublicExposureV1,
    LocalServicePublicPolicyV1,
    LocalServicePublicPreviewSnapshotV1,
} from '@happier-dev/protocol';
import { DaemonLocalServicePublicPreviewCopyUrlResponseV1Schema, DaemonLocalServicePublicPreviewCreateResponseV1Schema, DaemonLocalServicePublicPreviewRevokeResponseV1Schema, DaemonLocalServicePublicPreviewStatusResponseV1Schema, LocalServicePublicExposureV1Schema, LocalServicePublicPolicyV1Schema, LocalServicePublicPreviewSnapshotV1Schema, LocalServicePublicPreviewCreateFailureV1Schema, type LocalServicePublicPreviewCreateFailureReasonV1 } from '@happier-dev/protocol/local/services/public/v1';
import axios from '@/api/client/credentialAxios';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { RpcError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { assertLocalServiceCredentialAdmission, assertLocalServiceReadCustody } from '../credentialAdmission';
import { createTemporaryPreviewRoutes, type TemporaryPreviewInput } from './temporaryRoutes';

const PUBLIC_PREVIEW_NOT_FOUND_BODY_SCHEMA = z.strictObject({
    error: z.literal('public_preview_not_found'),
    reasonCode: z.literal('exposure_not_found'),
});

const PUBLIC_PREVIEW_CREATE_RESPONSE_BODY_SCHEMA = z.object({
    exposure: LocalServicePublicExposureV1Schema,
    snapshot: z.optional(z.unknown()),
});

const PUBLIC_PREVIEW_REVOKE_RESPONSE_BODY_SCHEMA = z.object({
    snapshot: LocalServicePublicPreviewSnapshotV1Schema,
});

let cachedDefaultLocalServicePublicPolicy: LocalServicePublicPolicyV1 | null = null;

function readDefaultLocalServicePublicPolicy(): LocalServicePublicPolicyV1 {
    if (cachedDefaultLocalServicePublicPolicy === null) {
        cachedDefaultLocalServicePublicPolicy = LocalServicePublicPolicyV1Schema.parse({});
    }
    return cachedDefaultLocalServicePublicPolicy;
}

/** Positive refusal of the create request, never a later status-read failure. */
export class LocalServicePublicPreviewCreateRefusal extends RpcError {
    constructor(readonly reasonCode: LocalServicePublicPreviewCreateFailureReasonV1, readonly httpStatus: 403 | 503) {
        super(reasonCode, reasonCode);
        this.name = 'LocalServicePublicPreviewCreateRefusal';
    }
}

/** Only the HTTP control boundary interprets HTTP refusals; callers keep the canonical RPC code. */
export function throwPublicPreviewHttpFailure(error: unknown, createRequest = false): never {
    if (axios.isAxiosError<unknown>(error)) {
        const status = error.response?.status;
        if (status === 404) {
            const ended = PUBLIC_PREVIEW_NOT_FOUND_BODY_SCHEMA.safeParse(error.response?.data);
            if (ended.success) throw new RpcError(ended.data.reasonCode, ended.data.reasonCode);
        }
        if (status === 403 || status === 503 || status === 404) {
            const refusal = LocalServicePublicPreviewCreateFailureV1Schema.safeParse(error.response?.data);
            if (refusal.success) {
                const reasonCode = refusal.data.reasonCode;
                // SV-C17: a guest must not learn another Session's or preview's binding.
                if (reasonCode === 'session_not_authorized' || reasonCode === 'preview_binding_mismatch') {
                    throw new RpcError('public_preview_denied', RPC_ERROR_CODES.FORBIDDEN);
                }
                if (createRequest && status !== 404) throw new LocalServicePublicPreviewCreateRefusal(reasonCode, status);
                if (reasonCode === 'audit_sink_unavailable') throw new RpcError(reasonCode, reasonCode);
                throw new RpcError('public_preview_denied', RPC_ERROR_CODES.FORBIDDEN);
            }
        }
        if (status === 401 || status === 403) throw new RpcError('public_preview_denied', RPC_ERROR_CODES.FORBIDDEN);
    }
    // In particular, an arbitrary legacy 404 never establishes feature-disabled policy.
    throw error;
}

export type LocalServicePublicPreviewRoutes = Readonly<{
    getStatus(request: DaemonLocalServicePublicPreviewStatusRequestV1, context?: RpcHandlerContext): Promise<LocalServicePublicPreviewSnapshotV1>;
    createExposure(
        request: DaemonLocalServicePublicPreviewCreateRequestV1,
        context?: RpcHandlerContext,
    ): Promise<DaemonLocalServicePublicPreviewCreateResponseV1>;
    revokeExposure(
        request: DaemonLocalServicePublicPreviewRevokeRequestV1,
        context?: RpcHandlerContext,
    ): Promise<DaemonLocalServicePublicPreviewRevokeResponseV1>;
    copyUrl(
        request: DaemonLocalServicePublicPreviewCopyUrlRequestV1,
        context?: RpcHandlerContext,
    ): Promise<DaemonLocalServicePublicPreviewCopyUrlResponseV1>;
    /** Host-only. Bind it to the admitted operation before passing it to a document holder. */
    publishDocumentListener?: ReturnType<typeof createTemporaryPreviewRoutes>['publishDocumentListener'];
    readNativeRoutes?: ReturnType<typeof createTemporaryPreviewRoutes>['readActiveRoutes'];
}>;

type PublicPreviewHttpTransport = Readonly<{
    post(url: string, body: unknown, options: Readonly<{ headers: Readonly<Record<string, string>> }>): Promise<Readonly<{ data: unknown }>>;
    delete(
        url: string,
        options: Readonly<{
            headers: Readonly<Record<string, string>>;
            data?: unknown;
        }>,
    ): Promise<Readonly<{ data: unknown }>>;
}>;

export type CreateLocalServicePublicPreviewServerRoutesInput = Readonly<{
    token: string;
    /** Account owning the same bound HTTP credential; never derived from caller input. */
    accountId?: string;
    serverBaseUrl?: string;
    http?: PublicPreviewHttpTransport;
    temporary?: TemporaryPreviewInput;
    homeEnabled?: () => boolean;
}>;

function trimTrailingSlash(value: string): string {
    return value.replace(/\/+$/u, '');
}

function endpoint(baseUrl: string, path: string): string {
    return `${trimTrailingSlash(baseUrl)}${path}`;
}

function authHeaders(token: string): Readonly<Record<string, string>> {
    return {
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
        Authorization: `Bearer ${token}`,
    };
}

function findBoundExposure(
    snapshot: LocalServicePublicPreviewSnapshotV1,
    request: DaemonLocalServicePublicPreviewCopyUrlRequestV1,
): LocalServicePublicExposureV1 | null {
    return snapshot.exposures.find((candidate) => (
        candidate.machineId === request.machineId
        && candidate.sessionId === request.sessionId
        && candidate.previewId === request.previewId
        && candidate.exposureId === request.exposureId
        && isDeepStrictEqual(candidate.serviceTarget, request.serviceTarget)
    )) ?? null;
}

function snapshotMatchesStatusRequest(
    snapshot: LocalServicePublicPreviewSnapshotV1,
    request: DaemonLocalServicePublicPreviewStatusRequestV1,
): boolean {
    return snapshot.machineId === request.machineId
        && (!request.sessionId || snapshot.sessionId === request.sessionId)
        && (!request.previewId || snapshot.previewId === request.previewId)
        && (!request.exposureId || snapshot.exposures.every((exposure) => exposure.exposureId === request.exposureId))
        && (!request.serviceTarget || !snapshot.sessionId && snapshot.exposures.every((exposure) =>
            isDeepStrictEqual(exposure.serviceTarget, request.serviceTarget)));
}

function assertExposureBinding(
    exposure: LocalServicePublicExposureV1,
    request: DaemonLocalServicePublicPreviewCreateRequestV1,
): void {
    if (
        exposure.machineId !== request.machineId
        || exposure.sessionId !== request.sessionId
        || exposure.previewId !== request.previewId
        || !isDeepStrictEqual(exposure.serviceTarget, request.serviceTarget)
    ) {
        throw new Error('local_services_public_preview_binding_mismatch');
    }
}

function assertStatusSnapshotBinding(
    snapshot: LocalServicePublicPreviewSnapshotV1,
    request: DaemonLocalServicePublicPreviewStatusRequestV1,
): void {
    if (!snapshotMatchesStatusRequest(snapshot, request)) {
        throw new Error('local_services_public_preview_status_binding_mismatch');
    }
}

function isExposureSafeToCopy(
    snapshot: LocalServicePublicPreviewSnapshotV1,
    exposure: LocalServicePublicExposureV1,
): boolean {
    return snapshot.refreshState === 'idle'
        && exposure.state === 'active'
        && exposure.expiresAt > snapshot.generatedAt;
}

export function createLocalServicePublicPreviewServerRoutes(
    input: CreateLocalServicePublicPreviewServerRoutesInput,
): LocalServicePublicPreviewRoutes {
    const http = input.http ?? axios;
    const headers = authHeaders(input.token);
    const resolveBaseUrl = () => input.serverBaseUrl ?? resolveServerHttpBaseUrl();
    const assertCredentialAdmission = (machineId: string, context?: RpcHandlerContext) =>
        assertLocalServiceCredentialAdmission({ accountId: input.accountId, machineId, context });
    const temporary = input.temporary && createTemporaryPreviewRoutes(input.temporary, input.accountId);
    const homeEnabled = input.homeEnabled ?? (() => true);

    function localSnapshot(request: DaemonLocalServicePublicPreviewStatusRequestV1, context?: RpcHandlerContext): LocalServicePublicPreviewSnapshotV1 {
        const { machineId, sessionId, previewId } = request;
        return { v: 1, machineId, ...(sessionId ? { sessionId } : {}), ...(previewId ? { previewId } : {}),
            generatedAt: (input.temporary?.now ?? Date.now)(), refreshState: 'idle',
            policy: readDefaultLocalServicePublicPolicy(), diagnostics: [], exposures: temporary?.getExposures(request, context) ?? [] };
    }

    async function getHomeStatus(request: DaemonLocalServicePublicPreviewStatusRequestV1, context?: RpcHandlerContext) {
        // Status-only disabled reads have no Home exposure data to fetch.
        if (!homeEnabled()) return undefined;
        const response = await http.post(endpoint(resolveBaseUrl(), '/v1/local-services/public/status'), request, { headers })
            .catch((error: unknown) => throwPublicPreviewHttpFailure(error));
        const snapshot = DaemonLocalServicePublicPreviewStatusResponseV1Schema.parse(response.data).snapshot;
        context?.signal.throwIfAborted();
        assertStatusSnapshotBinding(snapshot, request);
        return snapshot;
    }

    async function getStatus(
        request: DaemonLocalServicePublicPreviewStatusRequestV1,
        context?: RpcHandlerContext,
    ): Promise<LocalServicePublicPreviewSnapshotV1> {
        const requesterOnly = await assertLocalServiceReadCustody({ accountId: input.accountId, machineId: request.machineId, context });
        if (!temporary || request.machineId !== input.temporary?.machineId) {
            const home = requesterOnly ? undefined : await getHomeStatus(request, context);
            if (!home) throw new RpcError('public_preview_disabled', 'public_preview_disabled');
            return home;
        }
        const [home, offers] = await Promise.all([
            requesterOnly || request.exposureId && temporary.has(request.exposureId) ? undefined : getHomeStatus(request, context),
            request.exposureId ? undefined : temporary.getOffers(context?.signal),
        ]);
        const local = localSnapshot(request, context);
        return home ? { ...home, exposures: [...home.exposures, ...local.exposures], ...(offers ? { temporaryOffers: offers } : {}) }
            : { ...local, ...(offers ? { temporaryOffers: offers } : {}) };
    }

    return {
        getStatus,
        ...(temporary ? {
            readNativeRoutes: temporary.readActiveRoutes,
            publishDocumentListener: temporary.publishDocumentListener,
        } : {}),
        async createExposure(request, context) {
            if (request.temporaryProvider) {
                if (!temporary) throw new RpcError('public_preview_disabled', 'public_preview_disabled');
                const exposure = await temporary.create({ ...request, temporaryProvider: request.temporaryProvider }, context);
                return DaemonLocalServicePublicPreviewCreateResponseV1Schema.parse({ protocolVersion: 1, exposure });
            }
            await assertCredentialAdmission(request.machineId, context);
            const response = await http.post(
                endpoint(resolveBaseUrl(), '/v1/local-services/public'),
                request,
                { headers },
            ).catch((error: unknown) => throwPublicPreviewHttpFailure(error, true));
            const payload = PUBLIC_PREVIEW_CREATE_RESPONSE_BODY_SCHEMA.parse(response.data);
            const { exposure } = payload;
            assertExposureBinding(exposure, request);
            // The minted link is the result. Optional snapshot context must not turn a
            // successful create into a failure that encourages minting a second link.
            const parsedSnapshot = LocalServicePublicPreviewSnapshotV1Schema.safeParse(payload.snapshot);
            const snapshot = parsedSnapshot.success && snapshotMatchesStatusRequest(parsedSnapshot.data, request)
                ? parsedSnapshot.data : undefined;
            return DaemonLocalServicePublicPreviewCreateResponseV1Schema.parse({
                protocolVersion: 1,
                exposure,
                ...(snapshot ? { snapshot } : {}),
            });
        },
        async revokeExposure(request, context) {
            if (temporary?.has(request.exposureId)) {
                await assertLocalServiceReadCustody({ accountId: input.accountId, machineId: request.machineId, context });
                const revokedAt = await temporary.revoke(request, context);
                return DaemonLocalServicePublicPreviewRevokeResponseV1Schema.parse({ protocolVersion: 1,
                    exposureId: request.exposureId, revokedAt, snapshot: localSnapshot(request, context) });
            }
            await assertCredentialAdmission(request.machineId, context);
            const response = await http.delete(
                endpoint(resolveBaseUrl(), `/v1/local-services/public/${encodeURIComponent(request.exposureId)}`),
                {
                    headers,
                    data: request,
                },
            ).catch((error: unknown) => throwPublicPreviewHttpFailure(error));
            const { snapshot } = PUBLIC_PREVIEW_REVOKE_RESPONSE_BODY_SCHEMA.parse(response.data);
            assertStatusSnapshotBinding(snapshot, request);
            const exposure = findBoundExposure(snapshot, request);
            if (!exposure || exposure.state !== 'revoked' || typeof exposure.revokedAt !== 'number') {
                throw new Error('local_services_public_preview_revoke_not_confirmed');
            }
            return DaemonLocalServicePublicPreviewRevokeResponseV1Schema.parse({
                protocolVersion: 1,
                exposureId: request.exposureId,
                revokedAt: exposure.revokedAt,
                snapshot,
            });
        },
        async copyUrl(request, context) {
            const snapshot = await getStatus(request, context);
            const exposure = findBoundExposure(snapshot, request);
            if (!exposure || !isExposureSafeToCopy(snapshot, exposure)) {
                throw new Error('local_services_public_preview_exposure_unavailable');
            }
            return DaemonLocalServicePublicPreviewCopyUrlResponseV1Schema.parse({
                protocolVersion: 1,
                machineId: request.machineId,
                sessionId: request.sessionId,
                previewId: request.previewId,
                exposureId: request.exposureId,
                publicUrl: exposure.publicUrl,
                ...(exposure.serviceTarget ? { serviceTarget: exposure.serviceTarget } : {}),
            });
        },
    };
}
