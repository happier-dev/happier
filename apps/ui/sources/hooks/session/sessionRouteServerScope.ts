import { SessionQuestionHandoverMessageV1Schema } from '@happier-dev/protocol/sessions/permissions/questionV1';

import { listSessionAddressesForSessionIdFromLocalState, type SessionAddressLookupQueryState, type SessionAddressLookupState } from '@/sync/domains/session/resolveSessionAddressFromLocalState';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { areServerProfileIdentifiersEquivalent, listServerProfiles, resolveServerProfileScopeId, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

type SessionRouteServerScopeParams = Readonly<Record<string, unknown>>;

type SessionRouteHrefQueryValue = string | readonly string[] | number | boolean | null | undefined;

type BuildScopedSessionRouteHrefParams = Readonly<{
    sessionId: string;
    serverId?: string | null;
    /** Exact committed server message; the message-detail route owns its resolution. */
    messageId?: string;
    suffix?: string;
    query?: Readonly<Record<string, SessionRouteHrefQueryValue>>;
}>;

export type SessionRouteServerScope = Readonly<{
    serverId: string | null;
    candidateAddresses: readonly SessionAddress[];
    hydrationOptions?: Readonly<{ serverId: string }>;
    withParams: <T extends Record<string, unknown>>(params: T) => T & { serverId?: string };
    buildHref: (sessionId: string, options?: Readonly<{
        suffix?: string;
        query?: Readonly<Record<string, SessionRouteHrefQueryValue>>;
    }>) => `/session/${string}`;
}>;

function normalizeRouteParam(value: unknown): string | null {
    if (typeof value === 'string') {
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : null;
    }
    if (Array.isArray(value)) {
        return normalizeRouteParam(value[0]);
    }
    return null;
}

const CUTOFF_JUMP_SEQ_PREFIX = 'at-or-before:';

export function formatSessionCutoffJumpSeq(seq: number): string {
    return CUTOFF_JUMP_SEQ_PREFIX + seq;
}

export function readSessionRouteJumpSeq(value: unknown): Readonly<{ seq: number; atOrBefore: boolean }> | null {
    const raw = normalizeRouteParam(value);
    if (raw === null) return null;
    const atOrBefore = raw.startsWith(CUTOFF_JUMP_SEQ_PREFIX);
    const seqText = atOrBefore ? raw.slice(CUTOFF_JUMP_SEQ_PREFIX.length) : raw;
    if (seqText.length === 0) return null;
    const seq = Number(seqText);
    return Number.isFinite(seq) && seq >= 0 ? { seq: Math.trunc(seq), atOrBefore } : null;
}

export function readSessionRouteServerId(params: SessionRouteServerScopeParams | null | undefined): string | null {
    if (!params) return null;
    const serverId = normalizeRouteParam(params.serverId);
    return serverId ? resolveServerProfileScopeIdForIdentifier(serverId) : null;
}

export function mergeSessionRouteServerScopeParams<T extends Record<string, unknown>>(
    params: T,
    serverId?: string | null,
): T & { serverId?: string } {
    const normalizedServerId = normalizeRouteParam(serverId);
    if (!normalizedServerId) {
        return params as T & { serverId?: string };
    }
    return {
        ...params,
        serverId: normalizedServerId,
    };
}

export function buildScopedSessionRouteHref(params: BuildScopedSessionRouteHrefParams): `/session/${string}` {
    const normalizedSessionId = String(params.sessionId ?? '').trim();
    const normalizedSuffix = params.messageId
        ? `/message/${encodeURIComponent(`server:${params.messageId}`)}`
        : typeof params.suffix === 'string' ? params.suffix : '';
    const pathname: `/session/${string}` = `/session/${encodeURIComponent(normalizedSessionId)}${normalizedSuffix}`;
    const searchParams = new URLSearchParams();
    const normalizedServerId = normalizeRouteParam(params.serverId);
    if (normalizedServerId) {
        searchParams.set('serverId', normalizedServerId);
    }

    for (const [key, rawValue] of Object.entries(params.query ?? {})) {
        if (key === 'serverId') continue;
        if (rawValue === null || rawValue === undefined) continue;
        if (Array.isArray(rawValue)) {
            for (const value of rawValue) searchParams.append(key, value);
            continue;
        }
        const value = String(rawValue);
        if (value.length === 0) continue;
        searchParams.set(key, value);
    }

    const query = searchParams.toString();
    return query.length > 0 ? `${pathname}?${query}` : pathname;
}

/** The saved Homes as a Session route's Home decision reads them. */
export function listSessionRouteHomeServerIds(): string[] {
    return listServerProfiles().map(resolveServerProfileScopeId);
}

export function createSessionRouteServerScope(
    params: SessionRouteServerScopeParams | null | undefined,
    state?: SessionAddressLookupState | null,
    options?: Readonly<{
        queryStates?: readonly SessionAddressLookupQueryState[];
        homeServerIds?: readonly string[];
    }>,
): SessionRouteServerScope {
    const explicitServerId = readSessionRouteServerId(params);
    const sessionId = normalizeRouteParam(params?.id) ?? '';
    const candidateAddresses = explicitServerId ? [] : listSessionAddressesForSessionIdFromLocalState(
        state, sessionId, options,
    );
    // A fresh route has no Session membership yet. Its sole saved Home is
    // unambiguous; multiple saved Homes never let focus choose the target.
    const homeServerIds = [...new Set(options?.homeServerIds?.map(normalizeRouteParam).filter((id): id is string => id !== null))];
    const serverId = explicitServerId ?? (candidateAddresses.length === 1
        ? candidateAddresses[0].serverId
        : sessionId && candidateAddresses.length === 0 && homeServerIds.length === 1 ? homeServerIds[0] : null);

    return {
        serverId,
        candidateAddresses,
        hydrationOptions: serverId ? { serverId } : undefined,
        withParams: <T extends Record<string, unknown>>(nextParams: T) =>
            mergeSessionRouteServerScopeParams(nextParams, serverId),
        buildHref: (sessionId: string, options?: Readonly<{
            suffix?: string;
            query?: Readonly<Record<string, SessionRouteHrefQueryValue>>;
        }>) => buildScopedSessionRouteHref({
            sessionId,
            serverId,
            suffix: options?.suffix,
            query: options?.query,
        }),
    };
}

export type SessionQuestionHandoverRoute = SessionAddress & Readonly<{
    requestId: string;
    turnId?: string;
    requestCreatedAt: number;
    handoverLocalId: string;
}>;

export function buildSessionQuestionHandoverHref(target: SessionQuestionHandoverRoute): string {
    const { sessionId, serverId, requestId, turnId, requestCreatedAt, handoverLocalId } = target;
    return buildScopedSessionRouteHref({ sessionId, serverId, query: { requestId, turnId, requestCreatedAt, handoverLocalId } });
}

/** A Session route's exact question and the private message's claim. Session access is decided at the Home. */
export function readSessionQuestionHandoverRoute(params: SessionRouteServerScopeParams): SessionQuestionHandoverRoute | null {
    const serverId = readSessionRouteServerId(params);
    const sessionId = normalizeRouteParam(params.id);
    const requestId = normalizeRouteParam(params.requestId);
    const turnId = normalizeRouteParam(params.turnId) ?? undefined;
    const createdAt = normalizeRouteParam(params.requestCreatedAt);
    const message = SessionQuestionHandoverMessageV1Schema.safeParse({ localId: normalizeRouteParam(params.handoverLocalId) });
    if (!serverId || !sessionId || !requestId || createdAt === null || !message.success) return null;
    const requestCreatedAt = Number(createdAt);
    if (!Number.isSafeInteger(requestCreatedAt) || requestCreatedAt < 0) return null;
    return { serverId, sessionId, requestId, turnId, requestCreatedAt, handoverLocalId: message.data.localId };
}

export function readSessionQuestionHandoverClaim(
    route: SessionQuestionHandoverRoute | null,
    address: Readonly<{ serverId?: string | null; sessionId?: string | null }>,
    request: Readonly<{ id: string; turnId?: string; createdAt: number | null }> | undefined,
): Readonly<{ createdAt: number; handoverLocalId: string }> | undefined {
    // Shared readers can identify the pending question by its transcript ID and turn.
    // The asking computer checks the claimed timestamp even when the shared form does not have it.
    return route && route.sessionId === address.sessionId && areServerProfileIdentifiersEquivalent(route.serverId, address.serverId)
        && request?.id === route.requestId && request.turnId === route.turnId
        && (request.createdAt === null || request.createdAt === route.requestCreatedAt)
        ? { createdAt: route.requestCreatedAt, handoverLocalId: route.handoverLocalId } : undefined;
}
