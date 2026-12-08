import { isSessionActivityCandidate, type ActivitySurfaceCandidate } from '@/activity/attention/activityAttentionTypes';
import { sessionRuntimeObservations } from '@/sync/domains/session/sessionRuntimeObservation';

import type { ActivitySurfaceSelectionSpec } from './activitySurfaceSelectionTypes';
import {
    areSessionAddressesEqual,
    normalizeSessionAddress,
    type ActivityInstanceAddress,
} from '@/sync/domains/session/sessionAddress';

export type ActivitySelectionPreviousPrimary = Readonly<{
    address?: ActivityInstanceAddress | null;
    activityInstanceKey?: string | null;
    changedAtMs?: number | null;
}>;

function normalizeString(value: string | null | undefined): string | null {
    const normalized = typeof value === 'string' ? value.trim() : '';
    return normalized.length > 0 ? normalized : null;
}

function normalizeNonNegativeNumber(value: number | null | undefined): number | null {
    return typeof value === 'number' && Number.isFinite(value)
        ? Math.max(0, value)
        : null;
}

function candidateMatchesPrevious(
    candidate: ActivitySurfaceCandidate,
    previous: ActivitySelectionPreviousPrimary,
): boolean {
    const previousActivityInstanceKey = normalizeString(previous.activityInstanceKey);
    if (previousActivityInstanceKey) {
        return normalizeString(candidate.activityInstanceKey) === previousActivityInstanceKey;
    }

    if (previous.address && isSessionActivityCandidate(candidate)) {
        const address = candidate.address
            ?? normalizeSessionAddress(candidate.serverId ?? candidate.session.serverId, candidate.sessionId);
        return (address?.serverId ?? null) === previous.address.serverId
            && candidate.sessionId === previous.address.sessionId;
    }

    return false;
}

function isCandidateFresh(
    candidate: ActivitySurfaceCandidate,
    nowMs: number,
    staleAfterMs: number | null,
): boolean {
    if (staleAfterMs === null) {
        return true;
    }
    if (!isSessionActivityCandidate(candidate)) return nowMs - candidate.meaningfulActivityAt < staleAfterMs;
    const observation = candidate.address ? sessionRuntimeObservations.read(candidate.address) : undefined;
    return nowMs - Math.max(candidate.presentationSource?.lifecycle.updatedAt ?? candidate.session.updatedAt, observation?.activeAt ?? 0) < staleAfterMs;
}

export function applyActivitySelectionDwell<T extends ActivitySurfaceCandidate>(params: Readonly<{
    eligibleSessions: readonly T[];
    selectedSessions: readonly T[];
    selection: Pick<ActivitySurfaceSelectionSpec, 'dwellMs' | 'staleAfterMs'>;
    previousPrimary: ActivitySelectionPreviousPrimary;
    nowMs?: number;
}>): readonly T[] {
    if (params.selectedSessions.length === 0 || params.eligibleSessions.length === 0) {
        return params.selectedSessions;
    }

    const dwellMs = normalizeNonNegativeNumber(params.selection.dwellMs);
    const changedAtMs = normalizeNonNegativeNumber(params.previousPrimary.changedAtMs);
    if (dwellMs === null || changedAtMs === null) {
        return params.selectedSessions;
    }

    const nowMs = params.nowMs ?? Date.now();
    if (nowMs - changedAtMs >= dwellMs) {
        return params.selectedSessions;
    }

    const previous = params.eligibleSessions.find((candidate) =>
        candidateMatchesPrevious(candidate, params.previousPrimary),
    );
    if (!previous || !isCandidateFresh(previous, nowMs, normalizeNonNegativeNumber(params.selection.staleAfterMs))) {
        return params.selectedSessions;
    }

    const matchesPrevious = (candidate: ActivitySurfaceCandidate) => candidate === previous
        || (isSessionActivityCandidate(candidate) && isSessionActivityCandidate(previous)
            && areSessionAddressesEqual(candidate.address, previous.address));
    if (matchesPrevious(params.selectedSessions[0]!)) {
        return params.selectedSessions;
    }

    return [
        previous,
        ...params.selectedSessions.filter(candidate => !matchesPrevious(candidate)),
    ].slice(0, params.selectedSessions.length);
}
