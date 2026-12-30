import type { PendingRequestOccurrence, SessionPendingRequest } from '@happier-dev/session-core/pending';
import { comparePendingOccurrences, type PendingOccurrenceKind, type PendingOccurrenceOrder } from '../presentation/rankPendingOccurrences';
import { areSessionAddressesEqual, sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { createSessionListPresentationSource, type SessionListPresentationSource, type SessionPresentationRecord } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { readSessionPersonalAttentionExpirationsForViewer, resolveSessionPersonalAttentionForViewer } from '@/sync/domains/session/readState/sessionViewerAttention';
import { deriveTranscriptInteractionFromSession, isTranscriptPendingRequestAnswerable as isPendingNavigationRequestAnswerable } from '@/utils/sessions/deriveTranscriptInteraction';
import { isSessionContentReadable, readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import type { ActivityAttentionSource } from './activityAttentionSourceTypes';
import { collectSourceSessions, readActivityRequestMachineReachability, readHydratedSourceSession } from './buildActivityOverviewFromSource';

/** What the session waits on, from the same viewer attention that admits it (a permission wins over input). */
export type PendingNavigationWaitsFor = 'permission' | 'input';
export type PendingNavigationCandidate = Readonly<{
    address: SessionAddress;
    session: SessionPresentationRecord;
    waitsFor: PendingNavigationWaitsFor;
    hasPendingInput: boolean;
    presentationSource?: SessionListPresentationSource;
}>;

export type PendingNavigationTarget = Readonly<{
    address: SessionAddress;
    requestId: string;
    requestKind: SessionPendingRequest['kind'];
    requestClass: PendingOccurrenceKind;
    requestSource?: string;
    createdAt: number | null;
    occurrence?: PendingRequestOccurrence;
}>;

export { isPendingNavigationRequestAnswerable };

/** Viewer admission and access stay with their existing owners, never the broad Inbox count. */
export function buildPendingNavigationFromSource(params: Readonly<{
    source: ActivityAttentionSource;
    nowMs: number;
    excluding?: SessionAddress | null;
}>): readonly PendingNavigationCandidate[] {
    return buildPendingNavigationOverviewFromSource(params).candidates;
}

export type PendingNavigationEntry = Readonly<{ candidate: PendingNavigationCandidate; nextAttentionBoundaryMs: number | null }>;

/** Each pending candidate among an exact address subset (all of them when omitted), by address key. */
export function classifyPendingNavigationCandidates(source: ActivityAttentionSource, nowMs: number,
    addresses?: readonly SessionAddress[]): ReadonlyMap<string, PendingNavigationEntry> {
    const entries = new Map<string, PendingNavigationEntry>();
    for (const entry of collectSourceSessions(source, false, true, addresses)) {
        const { address, session, presentationSource } = entry;
        if (!isSessionContentReadable(readSessionContentAvailability(session))) continue;
        // Explicit messages avoid borrowing an active Home's same-ID transcript. This
        // summary-only projection must never hydrate or scan messages just to count.
        const machineReachability = readActivityRequestMachineReachability(source, entry, true);
        const attention = resolveSessionPersonalAttentionForViewer(session, nowMs, [], undefined, undefined, presentationSource,
            undefined, machineReachability);
        if (attention.presentation === 'status_only'
            || (!attention.reasons.includes('permission_required') && !attention.reasons.includes('user_action_required'))) continue;
        const active = presentationSource?.lifecycle.active ?? session.active;
        const interaction = session.active === active ? session : { ...session, active };
        const transcript = deriveTranscriptInteractionFromSession(interaction, machineReachability);
        // A summary has no request identity. Detail admission checks the exact request before navigating.
        const waitsForMachine = transcript.machineOffline && transcript.permissionDisabledReason !== 'inactive';
        const inactiveAction = active !== true
            && source.sessionListRowsByServerId[address.serverId]?.[address.sessionId]?.hasPendingPermissionRequests === true;
        const permission = attention.reasons.includes('permission_required') && ((waitsForMachine && transcript.canApprovePermissions)
            || isPendingNavigationRequestAnswerable(interaction, { kind: 'permission', ...(inactiveAction ? { source: 'happier_action' } : {}) }));
        const input = attention.reasons.includes('user_action_required') && (waitsForMachine || transcript.processLost ? transcript.canSendMessages
            : isPendingNavigationRequestAnswerable(interaction, { kind: 'user_action' }));
        if (!permission && !input) continue;
        let nextAttentionBoundaryMs: number | null = null;
        for (const expiresAtMs of readSessionPersonalAttentionExpirationsForViewer(session, nowMs, [], presentationSource)) {
            if (expiresAtMs > nowMs && (nextAttentionBoundaryMs === null || expiresAtMs < nextAttentionBoundaryMs)) {
                nextAttentionBoundaryMs = expiresAtMs;
            }
        }
        const held = input && presentationSource && !presentationSource.baseSession ? readHydratedSourceSession(source, address) : null;
        const requestSource = held && presentationSource ? createSessionListPresentationSource(presentationSource.row, {
            serverId: address.serverId, baseSession: held,
        }) : presentationSource;
        entries.set(sessionAddressKey(address), {
            candidate: { address, session, waitsFor: permission ? 'permission' : 'input', hasPendingInput: input, presentationSource: requestSource },
            nextAttentionBoundaryMs,
        });
    }
    return entries;
}

export function buildPendingNavigationOverviewFromSource(params: Readonly<{
    source: ActivityAttentionSource;
    nowMs: number;
    excluding?: SessionAddress | null;
}>): Readonly<{ candidates: readonly PendingNavigationCandidate[]; nextAttentionBoundaryMs: number | null }> {
    let nextAttentionBoundaryMs: number | null = null;
    const candidates: PendingNavigationCandidate[] = [];
    for (const entry of classifyPendingNavigationCandidates(params.source, params.nowMs).values()) {
        if (areSessionAddressesEqual(entry.candidate.address, params.excluding)) continue;
        candidates.push(entry.candidate);
        if (entry.nextAttentionBoundaryMs !== null
            && (nextAttentionBoundaryMs === null || entry.nextAttentionBoundaryMs < nextAttentionBoundaryMs)) {
            nextAttentionBoundaryMs = entry.nextAttentionBoundaryMs;
        }
    }
    return { candidates, nextAttentionBoundaryMs };
}

export function selectPendingNavigationTarget<T extends PendingNavigationTarget>(
    targets: readonly T[], order?: PendingOccurrenceOrder,
): T | null {
    let first: T | null = null;
    for (const target of targets) {
        if (!first || comparePendingOccurrences(
            { ...target.address, kind: target.requestClass, requestId: target.requestId, createdAt: target.createdAt },
            { ...first.address, kind: first.requestClass, requestId: first.requestId, createdAt: first.createdAt }, order,
        ) < 0) first = target;
    }
    return first;
}
