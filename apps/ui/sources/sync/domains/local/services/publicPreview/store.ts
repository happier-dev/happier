import type {
    LocalServicePublicExposureV1,
    LocalServicePublicPolicyV1,
    LocalServicePublicPreviewSnapshotV1} from '@happier-dev/protocol/local/services/public/v1';
import type {
    LocalServicePreviewDiagnosticV1,
} from '@happier-dev/protocol/local/services/preview/diagnostics/v1';

import type { LocalServicePreviewServiceTargetV1 } from '@happier-dev/protocol/local/services/preview/v1';
import { matchesLocalServicePublicPreviewServiceBinding } from './api';

import { readLocalServicePreviewDiagnostics } from '../preview/diagnostics';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { retainDeep } from '@/sync/domains/state/structuralSharing';

export type LocalServiceTemporaryAddressOffer = NonNullable<LocalServicePublicPreviewSnapshotV1['temporaryOffers']>[number];

const NO_TEMPORARY_OFFERS: readonly LocalServiceTemporaryAddressOffer[] = Object.freeze([]);

export type LocalServicePublicPreviewState = Readonly<{
    machineId: string | null;
    sessionId: string | null;
    previewId: string | null;
    generatedAt: number | null;
    refreshState: 'idle' | 'refreshing' | 'error';
    policy: LocalServicePublicPolicyV1 | null;
    temporaryOffers: readonly LocalServiceTemporaryAddressOffer[];
    exposureIds: readonly string[];
    exposuresById: ReadonlyMap<string, LocalServicePublicExposureV1>;
    diagnostics: readonly LocalServicePreviewDiagnosticV1[];
}>;

function areExposuresEquivalent(
    previous: LocalServicePublicExposureV1 | undefined,
    next: LocalServicePublicExposureV1,
): boolean {
    return previous !== undefined && (previous === next || sameStrictJsonValue(previous, next, { omitUndefinedObjectMembers: true }));
}

export function createLocalServicePublicPreviewState(): LocalServicePublicPreviewState {
    return {
        machineId: null,
        sessionId: null,
        previewId: null,
        generatedAt: null,
        refreshState: 'idle',
        policy: null,
        temporaryOffers: NO_TEMPORARY_OFFERS,
        exposureIds: [],
        exposuresById: new Map(),
        diagnostics: [],
    };
}

/**
 * A refresh is in flight; keep the last good rows and the generation they came from.
 *
 * Takes no clock: a refresh starting produces no daemon generation, so `generatedAt` keeps naming the
 * snapshot the visible rows actually came from. `refreshState` carries the transition. (Mirrors the
 * inventory store, where stamping the client clock here fabricated a rescan for consumers and
 * corrupted a watch cursor.)
 */
export function applyLocalServicePublicPreviewRefreshStarted(
    state: LocalServicePublicPreviewState,
): LocalServicePublicPreviewState {
    return {
        ...state,
        refreshState: 'refreshing',
    };
}

/**
 * A refresh failed; keep the last good rows and the generation they came from.
 *
 * Takes no clock: a failed read produces no daemon generation, so `generatedAt` keeps naming the
 * snapshot the visible rows actually came from. `refreshState` carries the transition. (Mirrors the
 * inventory store, where stamping the client clock here fabricated a rescan for consumers and
 * corrupted a watch cursor.)
 */
export function applyLocalServicePublicPreviewRefreshFailed(
    state: LocalServicePublicPreviewState,
): LocalServicePublicPreviewState {
    return {
        ...state,
        refreshState: 'error',
    };
}

function exposureBindingKey(row: LocalServicePublicExposureV1): string {
    return createCanonicalJsonSigningInput(row.serviceTarget ?? [row.sessionId ?? null, row.previewId]);
}

export function applyLocalServicePublicPreviewExposureReceipt(
    state: LocalServicePublicPreviewState,
    exposure: LocalServicePublicExposureV1,
): LocalServicePublicPreviewState {
    const current = state.exposuresById.get(exposure.exposureId);
    if (areExposuresEquivalent(current, exposure)) return state;
    const exposuresById = new Map(state.exposuresById);
    exposuresById.set(exposure.exposureId, exposure);
    reconcileRevokedExposures(state.exposuresById, exposuresById);
    if (!current && !exposuresById.has(exposure.exposureId)) return state;
    return {
        ...state,
        machineId: exposure.machineId,
        exposureIds: [...exposuresById.keys()],
        exposuresById,
    };
}

/** A broad status can omit revoked links. Keep each binding's receipt until a newer link replaces it. */
function reconcileRevokedExposures(
    previous: ReadonlyMap<string, LocalServicePublicExposureV1>,
    next: Map<string, LocalServicePublicExposureV1>,
): void {
    for (const [id, row] of previous) {
        if (row.state === 'revoked' && next.get(id)?.state !== 'revoked') next.set(id, row);
    }
    const revoked = [...next.values()].filter(row => row.state === 'revoked');
    if (revoked.length === 0) return;
    const newestIssuedAt = new Map<string, number>();
    for (const row of next.values()) {
        const binding = exposureBindingKey(row);
        newestIssuedAt.set(binding, Math.max(newestIssuedAt.get(binding) ?? 0, row.issuedAt));
    }
    for (const row of revoked) {
        if ((newestIssuedAt.get(exposureBindingKey(row)) ?? 0) > row.issuedAt) next.delete(row.exposureId);
    }
}

export function applyLocalServicePublicPreviewSnapshot(
    state: LocalServicePublicPreviewState,
    snapshot: LocalServicePublicPreviewSnapshotV1,
    exposuresAtReadStart?: LocalServicePublicPreviewState['exposuresById'],
): LocalServicePublicPreviewState {
    if (state.machineId === snapshot.machineId && state.generatedAt !== null
        && snapshot.generatedAt < state.generatedAt) return state;
    const exposuresById = new Map<string, LocalServicePublicExposureV1>();
    for (const exposure of snapshot.exposures) {
        const previous = state.exposuresById.get(exposure.exposureId);
        exposuresById.set(
            exposure.exposureId,
            areExposuresEquivalent(previous, exposure)
                ? previous as LocalServicePublicExposureV1
                : exposure,
        );
    }
    if (state.machineId === snapshot.machineId) {
        // A read already in flight cannot retire a share first observed while it was outstanding.
        if (exposuresAtReadStart && exposuresAtReadStart !== state.exposuresById) {
            for (const [id, exposure] of state.exposuresById) {
                if (exposure.state === 'active' && !exposuresAtReadStart.has(id) && !exposuresById.has(id)) {
                    exposuresById.set(id, exposure);
                }
            }
        }
        reconcileRevokedExposures(state.exposuresById, exposuresById);
    }
    const exposureIds = [...exposuresById.keys()];
    const sameIds = state.exposureIds.length === exposureIds.length
        && exposureIds.every((id, index) => id === state.exposureIds[index]);
    const sameRows = sameIds && exposureIds.every(id => exposuresById.get(id) === state.exposuresById.get(id));
    const normalizedDiagnostics = readLocalServicePreviewDiagnostics(snapshot.diagnostics);
    const diagnostics = state.diagnostics === normalizedDiagnostics
        || sameStrictJsonValue(state.diagnostics, normalizedDiagnostics, { omitUndefinedObjectMembers: true })
        ? state.diagnostics : normalizedDiagnostics;
    const policy = state.policy === snapshot.policy
        || sameStrictJsonValue(state.policy, snapshot.policy, { omitUndefinedObjectMembers: true })
        ? state.policy : snapshot.policy;
    const temporaryOffers = retainDeep(state.temporaryOffers, snapshot.temporaryOffers ?? NO_TEMPORARY_OFFERS);
    const sessionId = snapshot.sessionId ?? null;
    const previewId = snapshot.previewId ?? null;
    if (state.machineId === snapshot.machineId && state.sessionId === sessionId && state.previewId === previewId
        && state.generatedAt === snapshot.generatedAt && state.refreshState === snapshot.refreshState
        && sameRows && policy === state.policy && temporaryOffers === state.temporaryOffers
        && diagnostics === state.diagnostics) return state;
    return {
        machineId: snapshot.machineId,
        sessionId,
        previewId,
        generatedAt: snapshot.generatedAt,
        refreshState: snapshot.refreshState,
        policy,
        temporaryOffers,
        exposureIds: sameIds ? state.exposureIds : exposureIds,
        exposuresById: sameRows ? state.exposuresById : exposuresById,
        diagnostics,
    };
}

export function selectLocalServicePublicPreviewRows(
    state: LocalServicePublicPreviewState,
): readonly LocalServicePublicExposureV1[] {
    return state.exposureIds
        .map((id) => state.exposuresById.get(id))
        .filter((row): row is LocalServicePublicExposureV1 => Boolean(row));
}

export function selectLocalServicePublicPreviewRowsForBinding(
    state: LocalServicePublicPreviewState,
    binding: { previewId: string } | { serviceTarget: LocalServicePreviewServiceTargetV1 },
): readonly LocalServicePublicExposureV1[] {
    const rows = selectLocalServicePublicPreviewRows(state);
    return 'serviceTarget' in binding
        ? rows.filter((row) => matchesLocalServicePublicPreviewServiceBinding(row.serviceTarget, binding.serviceTarget))
        : rows.filter((row) => row.previewId === binding.previewId);
}

export function selectLocalServicePublicPreviewExposure(
    state: LocalServicePublicPreviewState,
    exposureId: string,
): LocalServicePublicExposureV1 | null {
    return state.exposuresById.get(exposureId) ?? null;
}

export type LocalServicePublicExposureExpiry = Readonly<{
    /** Absolute wall-clock expiry, straight off the wire. */
    expiresAt: number;
    /** Milliseconds left, floored at 0. */
    remainingMs: number;
    /** True once the link can no longer be used, whatever the daemon-reported state still says. */
    expired: boolean;
}>;

/**
 * Client-side expiry derivation for a public exposure (G15).
 *
 * `expiresAt` has always been on the wire and nothing read it, so a link kept reading "Shareable
 * link active" after it died — the daemon's own `public_preview_expired` diagnostic could only
 * arrive on a refresh the pane no longer had. The daemon stays the authority on `state`; this is
 * the honest presentation of a deadline the client can already see, for the window between real
 * expiry and the next snapshot.
 */
export function selectLocalServicePublicExposureExpiry(
    exposure: LocalServicePublicExposureV1,
    nowMs: number,
): LocalServicePublicExposureExpiry {
    const remainingMs = Math.max(0, exposure.expiresAt - nowMs);
    return {
        expiresAt: exposure.expiresAt,
        remainingMs,
        expired: exposure.state === 'expired' || remainingMs === 0,
    };
}

/**
 * Whether an exposure is genuinely usable right now: the daemon calls it active AND its deadline
 * has not passed. Callers that used to test `state === 'active'` alone were the G15 defect.
 */
export function isLocalServicePublicExposureLive(
    exposure: LocalServicePublicExposureV1,
    nowMs: number,
): boolean {
    return exposure.state === 'active'
        && !selectLocalServicePublicExposureExpiry(exposure, nowMs).expired;
}
