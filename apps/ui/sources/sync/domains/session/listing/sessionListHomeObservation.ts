import { areServerProfileIdentifiersEquivalent } from '../../server/serverProfiles';
import { readSessionListRowsForServerId, type SessionListRowStateByServerId } from './sessionListRowStateLookup';
import type { SessionListQueryHomeState } from './sessionListQueryController';
import { canSessionListOrdinaryPageAnswerQuery } from './sessionListQuerySelection';
import type { SessionListFailure } from './sessionListFailure';
import { matchSessionBotFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import type { SessionBotFilterV1, SessionListQueryV1 } from '@happier-dev/protocol/sessions/listing/query';

/**
 * Authoritative lifecycle phase of one Home's Session list. Query-backed Homes publish it from
 * `SessionListQueryHomeState`; ordinary Homes publish it from the incumbent concurrent list
 * runtime. Both use this one vocabulary so no surface invents a second freshness policy.
 */
export type SessionListHomeObservationPhase = SessionListQueryHomeState['phase'];

/**
 * The one raw currentness fact Lane 07 exposes for a Home.
 *
 * It is deliberately narrow: a phase the list owner actually established, plus the time of the
 * last successful list observation for that exact `serverId`. Everything a surface shows about
 * currentness is projected from this by `buildSessionContextFacts` — never from `Session.updatedAt`,
 * transcript or runtime activity, presence, or a per-surface clock.
 */
export type SessionListHomeObservation = Readonly<{
    phase: SessionListHomeObservationPhase;
    /** `null` until this Home has produced one successful list observation. */
    lastSuccessAt: number | null;
    /** Present only for an admitted failed attempt; absence never proves a transport failure. */
    failure?: SessionListFailure;
}>;

export type SessionListHomeObservationByServerId = Readonly<
    Record<string, SessionListHomeObservation | null | undefined>
>;

export function resolveOrdinarySessionListCoverage(input: Readonly<{
    serverId: string | null;
    hasFetchedSnapshot: boolean;
    phase: SessionListHomeObservationPhase | null | undefined;
    fetchInFlight: boolean;
    fetchMoreInFlight: boolean;
    hasNext: boolean;
    attentionHasNext: boolean;
    metadataUpgradeRequiredCount?: number;
}>): 'complete' | 'incomplete' {
    return input.serverId
        && input.hasFetchedSnapshot
        && input.phase === 'ready'
        && !input.fetchInFlight
        && !input.fetchMoreInFlight
        && !input.hasNext
        && !input.attentionHasNext
        && (input.metadataUpgradeRequiredCount ?? 0) === 0
        ? 'complete'
        : 'incomplete';
}

export function isExactSessionListQueryApplied(
    state: Pick<SessionListQueryHomeState, 'appliedSourceKind' | 'appliedQueryKey'> | null | undefined,
    queryKey: string,
): boolean {
    return state?.appliedSourceKind === 'query' && state.appliedQueryKey === queryKey;
}

export type SessionListObservationCacheByServerId = Readonly<Record<string, Readonly<{
    listObservation?: SessionListHomeObservation | null;
}> | null | undefined>>;

/** Coverage belongs to the exact applied corpus; GET is complete only for predicates it can answer. */
export function isSessionListQueryHomeCoverageComplete(input: Readonly<{
    state: SessionListQueryHomeState | undefined;
    requestedQueryKey: string;
    query?: SessionListQueryV1;
    /** Passive surfaces may read an exhausted, previously applied query during refresh or offline. */
    acceptRetained?: boolean;
    /** The page an attention query answers first already carries what waits; its cursors only lead to the rest. */
    acceptFirstPage?: boolean;
    bot?: SessionBotFilterV1;
    rowsBySessionId?: Readonly<Record<string, Readonly<{ metadata?: unknown }> | undefined>>;
}>): boolean {
    const state = input.state;
    return Boolean(
        state
        && state.appliedQueryKey === input.requestedQueryKey
        && (state.phase === 'ready' || input.acceptRetained === true)
        && (input.acceptFirstPage === true || (!state.hasNext && !state.attentionHasNext))
        && (state.metadataUpgradeRequiredCount ?? 0) === 0
        && state.membershipUnavailableReason === undefined
        && !state.selectionUnavailable
        && (state.appliedSourceKind === 'query'
            || (state.appliedSourceKind === 'ordinary' && input.query !== undefined
                && canSessionListOrdinaryPageAnswerQuery(input.query)))
        && (input.bot === undefined || state.addresses.every((address) => (
            matchSessionBotFilterV1(input.rowsBySessionId?.[address.sessionId]?.metadata, input.bot) !== 'unavailable'
        )))
    );
}

/**
 * The query controller admits this projection at lifecycle publication, including the ordinary
 * success fallback. Reading it never rebuilds currentness because the corpus changed.
 */
export function readSessionListHomeObservationFromQueryState(
    state: Pick<SessionListQueryHomeState, 'homeObservation'> | null | undefined,
): SessionListHomeObservation | null {
    return state?.homeObservation ?? null;
}

/**
 * The single exact-Home observation projection consumed by Session rows and secondary surfaces.
 *
 * Ordinary list lifecycles publish through the incumbent cache for both active and retained Homes,
 * while mounted query controllers may provide a stricter corpus for the same Home. Merge those
 * owners here instead of teaching each surface which runtime happens to own a Home. An applied
 * query lifecycle wins, including a failed refresh: ordinary readiness still owns ordinary
 * membership, but it cannot make a failed strict query look current.
 */
export function buildSessionListHomeObservations(input: Readonly<{
    concurrentSessionListCacheByServerId?: SessionListObservationCacheByServerId | null;
    queryStatesByServerId?: Readonly<Record<string, Pick<SessionListQueryHomeState, 'phase' | 'homeObservation' | 'appliedSourceKind'> | null | undefined>> | null;
}>): SessionListHomeObservationByServerId {
    const observations: Record<string, SessionListHomeObservation> = {};
    for (const serverId in input.concurrentSessionListCacheByServerId ?? {}) {
        if (!Object.prototype.hasOwnProperty.call(input.concurrentSessionListCacheByServerId, serverId)) continue;
        const observation = input.concurrentSessionListCacheByServerId?.[serverId]?.listObservation;
        if (observation) observations[serverId] = observation;
    }
    for (const serverId in input.queryStatesByServerId ?? {}) {
        if (!Object.prototype.hasOwnProperty.call(input.queryStatesByServerId, serverId)) continue;
        const queryState = input.queryStatesByServerId?.[serverId];
        if (!queryState
            || (queryState.appliedSourceKind !== 'query' && queryState.phase !== 'error')) continue;
        const observation = readSessionListHomeObservationFromQueryState(queryState);
        if (observation) {
            observations[serverId] = observation;
        }
    }
    return observations;
}

export function areSessionListHomeObservationsEqual(
    left: SessionListHomeObservation | null | undefined,
    right: SessionListHomeObservation | null | undefined,
): boolean {
    if (left === right) return true;
    if (!left || !right) return false;
    return left.phase === right.phase && left.lastSuccessAt === right.lastSuccessAt
        && left.failure?.reason === right.failure?.reason && left.failure?.code === right.failure?.code;
}

/** The exact Home's observation, found through the Home's profile aliases (a cache key may be an alias). */
export function readSessionListHomeObservationForServerId(
    cache: SessionListObservationCacheByServerId | null | undefined, serverId: string,
): SessionListHomeObservation | null {
    if (!cache) return null;
    const key = Object.keys(cache).find(candidate => areServerProfileIdentifiersEquivalent(candidate, serverId));
    return key ? cache[key]?.listObservation ?? null : null;
}

/**
 * Whether a Home's Sessions are still opening for a picker that offers rows (the owner of "can a picker
 * offer rows yet?"): only until the Home has listed some. A Home's observation settles when its last
 * page is read, which nobody pages for a picker, so rows already listed are offered while later pages
 * remain, instead of the picker opening forever.
 */
export function isSessionListHomeOpening(
    state: Readonly<{
        sessionListRowsByServerId: SessionListRowStateByServerId | null | undefined;
        concurrentSessionListCacheByServerId: SessionListObservationCacheByServerId | null | undefined;
    }>,
    serverId: string,
): boolean {
    const phase = readSessionListHomeObservationForServerId(state.concurrentSessionListCacheByServerId, serverId)?.phase;
    if (phase && phase !== 'loading' && phase !== 'refreshing') return false;
    return Object.keys(readSessionListRowsForServerId(state.sessionListRowsByServerId, serverId) ?? {}).length === 0;
}
