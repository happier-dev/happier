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
import { LOCAL_SERVICE_SHARE_TEMPORARY_PROVIDERS_V1 } from '@happier-dev/protocol/local/services/public/v1';
import { recordFailureCause } from '@/diagnostics/recordFailureCause';

type Origin = Readonly<{ url: string; signal: AbortSignal; close(reason?: string): Promise<void>; ttlMs?: number }>;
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
    readDocumentMaxTtlMs?(): number | undefined;
    inspect(provider: Provider, signal?: AbortSignal): Promise<{ kind: 'available' } | Unavailable>;
    acquire(request: CreateRequest, context?: RpcHandlerContext): Promise<Origin>;
    open(provider: Provider, origin: Origin, signal?: AbortSignal): Promise<{ kind: 'ready'; handle: Handle } | Unavailable>;
    publishStopped?(change: LocalServiceTemporaryPreviewStoppedV1): void;
    now?: () => number;
}>;

type PublishDocumentInput = Readonly<{ requesterAccountId: string; port: number; signal: AbortSignal }>;
type PublishedDocument = Readonly<{ url: string; expiresAt: number; signal: AbortSignal; close(): Promise<void> }>;

type Entry = {
    id: string;
    actor: string | undefined;
    expiresAt: number;
    handle: Handle;
    origin: Origin;
    preview?: TemporaryExposure;
    stop?: Promise<void>;
    timer?: NodeJS.Timeout;
};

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
    const closeOrigin = async (origin: Origin, reason?: string) => {
        await origin.close(reason).catch(error => recordFailureCause(error, 'local_service.temporary_preview.close', undefined));
    };
    const closeConnector = async (handle: Handle) => {
        await handle.stop().catch(error => recordFailureCause(error, 'local_service.temporary_preview.stop', undefined));
    };
    function stop(entry: Entry, state: 'revoked' | 'expired' | 'stopped', reason?: Stop['reason']) {
        if (entry.stop) return entry.stop;
        const stopReason = reason ?? 'connector_exited';
        const preview = entry.preview;
        if (preview) {
            entry.preview = { ...preview, state, ...(state === 'revoked' ? { revokedAt: now() } : {}),
                ...(state === 'stopped' ? { stopReason } : {}) };
        } else {
            clearTimeout(entry.timer);
            entries.delete(entry.id);
        }
        // Closing the origin can call back into stop via the holder. Assign the promise first.
        entry.stop = Promise.resolve().then(async () => {
            await closeOrigin(entry.origin, state === 'stopped' ? stopReason : state);
            // Connector exit is already terminal. Owner-requested stops settle the connector as well.
            if (state !== 'stopped') await closeConnector(entry.handle);
        });
        if (preview && (state === 'stopped' || (state === 'revoked' && !input.signal.aborted)) && entry.actor && input.publishStopped) {
            try {
                input.publishStopped({ actorAccountId: entry.actor, previewId: preview.previewId, exposureId: preview.exposureId });
            } catch (error) {
                recordFailureCause(error, 'local_service.temporary_preview.publish_stop', undefined);
            }
        }
        return entry.stop;
    }
    function scheduleExpiry(entry: Entry) {
        const remaining = entry.expiresAt - now();
        if (remaining <= 0) {
            void stop(entry, 'expired').catch(error => recordFailureCause(error, 'local_service.temporary_preview.expire', undefined));
            entries.delete(entry.id);
            return;
        }
        // Node's timer range is not a share lifetime limit.
        entry.timer = setTimeout(() => scheduleExpiry(entry), Math.min(remaining, 2_147_483_647));
        entry.timer.unref();
    }
    async function openRoute<Preview extends TemporaryExposure | undefined>(params: Readonly<{
        provider: Provider;
        actor: string | undefined;
        origin: Origin;
        ttlMs: number;
        signal?: AbortSignal;
        bindPreview(route: Readonly<{ id: string; url: string; issuedAt: number; expiresAt: number; testOnly: boolean }>): Preview;
    }>): Promise<{ entry: Entry; preview: Preview }> {
        const { provider, origin, signal } = params;
        try {
            const opened = await input.open(provider, origin, signal);
            if (opened.kind === 'unavailable') throw new RpcError(opened.reason, opened.reason);
            const { handle } = opened;
            const { url, audience, testOnly } = handle.route;
            if (audience !== 'tailnet' || input.signal.aborted || signal?.aborted || origin.signal.aborted) {
                await closeConnector(handle);
                input.signal.throwIfAborted();
                signal?.throwIfAborted();
                origin.signal.throwIfAborted();
                throw new RpcError('provider_not_temporary', 'provider_not_temporary');
            }
            const issuedAt = now();
            const id = randomUUID();
            const expiresAt = Math.min(Number.MAX_SAFE_INTEGER, issuedAt + params.ttlMs);
            const preview = params.bindPreview({ id, url, issuedAt, expiresAt, testOnly });
            const entry: Entry = { id, actor: params.actor, expiresAt, handle, origin, preview };
            entries.set(id, entry);
            scheduleExpiry(entry);
            void handle.settled.then(({ reason }) => stop(entry, 'stopped', reason),
                error => { recordFailureCause(error, 'local_service.temporary_preview.settle', undefined); return stop(entry, 'stopped'); });
            return { entry, preview };
        } catch (error) {
            await closeOrigin(origin);
            throw error;
        }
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
            if (request.machineId !== input.machineId) throw new RpcError('public_preview_denied', RPC_ERROR_CODES.FORBIDDEN);
            input.signal.throwIfAborted();
            context?.signal.throwIfAborted();
            const { machineId, previewId, sessionId, serviceTarget } = request;
            const binding = { machineId, previewId, ...(sessionId ? { sessionId } : {}), ...(serviceTarget ? { serviceTarget } : {}) };
            const origin = await input.acquire(request, context);
            const { preview } = await openRoute({
                provider, origin, actor: actor(context), signal: context?.signal, ttlMs: origin.ttlMs ?? request.ttlMs,
                bindPreview: ({ id, url, issuedAt, expiresAt, testOnly }) => ({
                    ...binding, exposureId: id, mode: 'tailnet', state: 'active', publicUrl: url, issuedAt, expiresAt,
                    temporaryRoute: { provider, audience: 'tailnet', testOnly },
                }),
            });
            return preview;
        },
        // Only host code holding an admitted operation and its loopback listener may publish here.
        async publishDocumentListener(request: PublishDocumentInput): Promise<PublishedDocument> {
            const provider = 'tailscaleServe';
            const ttlMs = input.readDocumentMaxTtlMs?.();
            if (!input.isEnabled(provider) || ttlMs === undefined) throw new RpcError('public_preview_disabled', 'public_preview_disabled');
            const signal = AbortSignal.any([input.signal, request.signal]);
            signal.throwIfAborted();
            const lifetime = new AbortController();
            const origin: Origin = {
                url: `http://127.0.0.1:${request.port}`,
                signal: lifetime.signal,
                async close(reason) { lifetime.abort(reason); },
            };
            const { entry } = await openRoute({
                provider, actor: request.requesterAccountId, origin, signal, ttlMs, bindPreview: () => undefined,
            });
            const close = () => stop(entry, 'revoked');
            if (signal.aborted) {
                await close();
                signal.throwIfAborted();
            }
            signal.addEventListener('abort', () => { void close(); }, { once: true, signal: lifetime.signal });
            return { url: entry.handle.route.url, expiresAt: entry.expiresAt, signal: lifetime.signal, close };
        },
        getExposures(request: StatusRequest, context?: RpcHandlerContext) {
            const actorAccountId = actor(context);
            return [...entries.values()].flatMap(({ actor, preview }) =>
                preview && actor === actorAccountId && matches(preview, request) ? [preview] : []);
        },
        has(exposureId: string) { return entries.get(exposureId)?.preview !== undefined; },
        async revoke(request: ControlRequest, context?: RpcHandlerContext) {
            const entry = entries.get(request.exposureId);
            const preview = entry?.preview;
            if (!entry || !preview || entry.actor !== actor(context) || !matches(preview, request)
                || preview.sessionId !== request.sessionId || !isDeepStrictEqual(preview.serviceTarget, request.serviceTarget)) {
                throw new RpcError('exposure_not_found', 'exposure_not_found');
            }
            if (!entry.stop) await stop(entry, 'revoked');
            const revokedAt = entry.preview?.revokedAt;
            if (revokedAt === undefined) throw new RpcError('exposure_not_found', 'exposure_not_found');
            return revokedAt;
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
            const at = now();
            const routes: TemporaryPreviewRouteObservation[] = [];
            for (const entry of entries.values()) {
                if (entry.stop || entry.expiresAt <= at) continue;
                const { preview } = entry;
                if (!preview) {
                    if (actorAccountId === custodianAccountId) routes.push({ kind: 'restricted' });
                    continue;
                }
                if (entry.actor !== actorAccountId) {
                    routes.push({ kind: 'restricted' });
                    continue;
                }
                const { machineId, previewId, exposureId, sessionId, serviceTarget } = preview;
                routes.push({ kind: 'visible', audience: preview.temporaryRoute.audience,
                    target: { machineId, previewId, exposureId, ...(sessionId ? { sessionId } : {}), ...(serviceTarget ? { serviceTarget } : {}) } });
            }
            return routes;
        },
    };
}
