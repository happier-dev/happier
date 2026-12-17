import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { RpcError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import type {
    DaemonLocalServicePublicPreviewCreateRequestV1 as CreateRequest,
    DaemonLocalServicePublicPreviewRevokeRequestV1 as ControlRequest,
    DaemonLocalServicePublicPreviewStatusRequestV1 as StatusRequest,
    LocalServicePublicExposureV1 as Exposure,
    LocalServiceTemporaryOfferV1 as Offer,
    LocalServiceShareTemporaryProviderV1 as Provider,
    LocalServiceTemporaryPreviewStoppedV1,
} from '@happier-dev/protocol/local/services/public/v1';
import { isLocalServicePublicPreviewCreateConfirmed, LOCAL_SERVICE_SHARE_TEMPORARY_PROVIDERS_V1 } from '@happier-dev/protocol/local/services/public/v1';
import { recordFailureCause } from '@/diagnostics/recordFailureCause';

type Origin = Readonly<{ url: string; signal: AbortSignal; close(): Promise<void>; ttlMs?: number }>;
type Stop = Readonly<{ reason: NonNullable<Exposure['stopReason']> }>;
type TemporaryExposure = Exposure & Required<Pick<Exposure, 'temporaryRoute'>>;
// The connector owner (cli-common) also describes Cloudflare Quick Tunnel as public; a share's own route is tailnet only.
type RouteAudience = Offer['audience'] | 'public';
type Handle = Readonly<{ route: Readonly<{ url: string; audience: RouteAudience; testOnly: boolean }>;
    settled: Promise<Stop>; stop(): Promise<Stop> }>;
type Unavailable = Readonly<{ kind: 'unavailable'; reason: string }>;
type TemporaryPreviewRouteObservation = Readonly<{ kind: 'restricted' }>
    | Readonly<{ kind: 'visible'; audience: Offer['audience']; target: ControlRequest }>;

export type TemporaryPreviewInput = Readonly<{
    machineId: string;
    signal: AbortSignal;
    isEnabled(provider: Provider): boolean;
    describe?(provider: Provider): Readonly<{ audience: RouteAudience; testOnly: boolean }> | null;
    inspect(provider: Provider, signal?: AbortSignal): Promise<{ kind: 'available' } | Unavailable>;
    acquire(request: CreateRequest, context?: RpcHandlerContext): Promise<Origin>;
    open(provider: Provider, origin: Origin, signal?: AbortSignal): Promise<{ kind: 'ready'; handle: Handle } | Unavailable>;
    publishStopped?(change: LocalServiceTemporaryPreviewStoppedV1): void;
    now?: () => number;
}>;

type Entry = { actor: string | undefined; exposure: TemporaryExposure; handle: Handle; origin: Origin;
    stop?: Promise<void>; timer?: NodeJS.Timeout };

function matches(exposure: Exposure, request: StatusRequest): boolean {
    return exposure.machineId === request.machineId
        && (request.previewId === undefined || exposure.previewId === request.previewId)
        && (request.exposureId === undefined || exposure.exposureId === request.exposureId)
        && (request.sessionId === undefined || exposure.sessionId === request.sessionId)
        && (request.serviceTarget === undefined || isDeepStrictEqual(exposure.serviceTarget, request.serviceTarget));
}

export function createTemporaryPreviewRoutes(input: TemporaryPreviewInput, custodianAccountId?: string) {
    const entries = new Map<string, Entry>();
    const now = input.now ?? Date.now;
    const actor = (context: RpcHandlerContext | undefined) => context?.machineAdmission?.actorAccountId ?? custodianAccountId;
    const closeOrigin = async (origin: Origin) => {
        await origin.close().catch(error => recordFailureCause(error, 'local_service.temporary_preview.close', undefined));
    };
    function stop(entry: Entry, state: 'revoked' | 'expired' | 'stopped', reason?: Stop['reason']) {
        if (entry.stop) return entry.stop;
        entry.exposure = { ...entry.exposure, state, ...(state === 'revoked' ? { revokedAt: now() } : {}),
            ...(state === 'stopped' ? { stopReason: reason ?? 'connector_exited' } : {}) };
        entry.stop = closeOrigin(entry.origin).then(async () => {
            // Connector exit is already terminal. Owner-requested stops settle the connector as well.
            if (state !== 'stopped') {
                await entry.handle.stop().catch(error => recordFailureCause(error, 'local_service.temporary_preview.stop', undefined));
            }
        });
        if (state === 'stopped' && entry.actor && input.publishStopped) {
            try {
                input.publishStopped({ actorAccountId: entry.actor, previewId: entry.exposure.previewId,
                    exposureId: entry.exposure.exposureId });
            } catch (error) {
                recordFailureCause(error, 'local_service.temporary_preview.publish_stop', undefined);
            }
        }
        return entry.stop;
    }
    function scheduleExpiry(entry: Entry) {
        const remaining = entry.exposure.expiresAt - now();
        if (remaining <= 0) {
            void stop(entry, 'expired').catch(error => recordFailureCause(error, 'local_service.temporary_preview.expire', undefined));
            entries.delete(entry.exposure.exposureId);
            return;
        }
        // Node's timer range is not a share lifetime limit.
        entry.timer = setTimeout(() => scheduleExpiry(entry), Math.min(remaining, 2_147_483_647));
        entry.timer.unref();
    }
    input.signal.addEventListener('abort', () => {
        for (const entry of entries.values()) {
            clearTimeout(entry.timer);
            void stop(entry, 'revoked').catch(error => recordFailureCause(error, 'local_service.temporary_preview.shutdown', undefined));
        }
        entries.clear();
    }, { once: true });

    return {
        async create(request: CreateRequest & { temporaryProvider: Provider }, context?: RpcHandlerContext) {
            const provider = request.temporaryProvider;
            if (!input.isEnabled(provider)) throw new RpcError('public_preview_disabled', 'public_preview_disabled');
            if (!isLocalServicePublicPreviewCreateConfirmed(request)) throw new RpcError('confirmation_required', 'confirmation_required');
            if (request.machineId !== input.machineId) throw new RpcError('public_preview_denied', RPC_ERROR_CODES.FORBIDDEN);
            input.signal.throwIfAborted();
            context?.signal.throwIfAborted();
            const { machineId, previewId, sessionId, serviceTarget } = request;
            const binding = { machineId, previewId, ...(sessionId ? { sessionId } : {}), ...(serviceTarget ? { serviceTarget } : {}) };
            const origin = await input.acquire(request, context);
            try {
                const opened = await input.open(provider, origin, context?.signal);
                if (opened.kind === 'unavailable') throw new RpcError(opened.reason, opened.reason);
                const { url, audience, testOnly } = opened.handle.route;
                if (audience !== 'tailnet') {
                    await opened.handle.stop().catch(error => recordFailureCause(error, 'local_service.temporary_preview.stop', undefined));
                    throw new RpcError('provider_not_temporary', 'provider_not_temporary');
                }
                const issuedAt = now();
                const exposure: TemporaryExposure = { ...binding, exposureId: randomUUID(), mode: 'tailnet', state: 'active', publicUrl: url,
                    issuedAt, expiresAt: Math.min(Number.MAX_SAFE_INTEGER, issuedAt + (origin.ttlMs ?? request.ttlMs)), auditEventIds: [],
                    temporaryRoute: { provider, audience, testOnly } };
                const entry = { actor: actor(context), exposure, handle: opened.handle, origin };
                entries.set(exposure.exposureId, entry);
                scheduleExpiry(entry);
                void opened.handle.settled.then(({ reason }) => stop(entry, 'stopped', reason),
                    error => { recordFailureCause(error, 'local_service.temporary_preview.settle', undefined); return stop(entry, 'stopped'); });
                return exposure;
            } catch (error) { await closeOrigin(origin); throw error; }
        },
        getExposures(request: StatusRequest, context?: RpcHandlerContext) {
            return [...entries.values()].filter(entry => entry.actor === actor(context) && matches(entry.exposure, request)).map(entry => entry.exposure);
        },
        has(exposureId: string) { return entries.has(exposureId); },
        async revoke(request: ControlRequest, context?: RpcHandlerContext) {
            const entry = entries.get(request.exposureId);
            if (!entry || entry.actor !== actor(context) || !matches(entry.exposure, request)
                || entry.exposure.sessionId !== request.sessionId || !isDeepStrictEqual(entry.exposure.serviceTarget, request.serviceTarget)) {
                throw new RpcError('exposure_not_found', 'exposure_not_found');
            }
            if (!entry.stop) await stop(entry, 'revoked');
            if (entry.exposure.revokedAt === undefined) throw new RpcError('exposure_not_found', 'exposure_not_found');
            return entry.exposure.revokedAt;
        },
        async getOffers(signal?: AbortSignal): Promise<Offer[]> {
            return (await Promise.all(LOCAL_SERVICE_SHARE_TEMPORARY_PROVIDERS_V1.filter(input.isEnabled)
                .map(async provider => {
                    const description = input.describe?.(provider);
                    if (description?.audience !== 'tailnet') return null;
                    const { testOnly } = description;
                    const audience = 'tailnet' as const;
                    const result = await input.inspect(provider, signal);
                    return result.kind === 'available' ? { provider, audience, testOnly, availability: 'available' as const }
                        : { provider, audience, testOnly, availability: 'unavailable' as const, reasonCode: result.reason };
                }))).filter(offer => offer !== null);
        },
        readActiveRoutes(actorAccountId: string): readonly TemporaryPreviewRouteObservation[] {
            return [...entries.values()].filter(({ exposure }) => exposure.state === 'active' && exposure.expiresAt > now())
                .map(({ actor: registeredActor, exposure }) => {
                    if (registeredActor !== actorAccountId) return { kind: 'restricted' };
                    const { machineId, previewId, exposureId, sessionId, serviceTarget } = exposure;
                    return { kind: 'visible', audience: exposure.temporaryRoute.audience,
                        target: { machineId, previewId, exposureId, ...(sessionId ? { sessionId } : {}), ...(serviceTarget ? { serviceTarget } : {}) } };
                });
        },
    };
}
