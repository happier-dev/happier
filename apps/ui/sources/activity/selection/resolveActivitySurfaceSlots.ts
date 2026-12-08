import { isSessionActivityCandidate, type ActivitySurfaceCandidate } from '@/activity/attention/activityAttentionTypes';
import { resolveInboxItemAttentionV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import type { LocalActivityPresentationFacts } from '@happier-dev/protocol/activity/live/remoteUpdates';

import type {
    ActivitySurfaceSelectionSpec,
    ActivitySurfaceSlots,
    ResolveActivitySurfaceSlotsParams,
} from './activitySurfaceSelectionTypes';
import { applyActivitySelectionDwell } from './applyActivitySelectionDwell';
import { areSessionAddressesEqual } from '@/sync/domains/session/sessionAddress';
import { resolveSessionListRenderableMeaningfulActivityAt } from '@/sync/domains/session/listing/sessionListRenderableSorting';

function isActivityCandidateActive(candidate: ActivitySurfaceCandidate): boolean {
    return isSessionActivityCandidate(candidate)
        ? (candidate.presentationSource?.lifecycle.active ?? candidate.session.active) === true
        : candidate.active;
}

function isUrgentCandidate(candidate: ActivitySurfaceCandidate, selection: Pick<
    ActivitySurfaceSelectionSpec,
    'includeUrgent' | 'includeReady' | 'activeOnly'
>): boolean {
    if (selection.activeOnly && !isActivityCandidateActive(candidate)) {
        return false;
    }
    if (!candidate.hasAttention) return candidate.kind === 'item' && selection.includeReady;

    const type = candidate.workStatus.attentionType;
    if (type === null) return false;
    // Availability is presentation, not request admission. A locked request still owns a
    // privacy-safe card; the view-model owner suppresses its private content separately.
    return resolveInboxItemAttentionV1(type).interrupt || candidate.attentionState === 'failed'
        ? selection.includeUrgent : selection.includeReady;
}

function isRunningCandidate(candidate: ActivitySurfaceCandidate, selection: Pick<
    ActivitySurfaceSelectionSpec,
    'includeUrgent' | 'includeReady' | 'includeThinking' | 'includeQuietActive' | 'activeOnly'
>): boolean {
    if (isUrgentCandidate(candidate, selection)) {
        return true;
    }

    if (selection.activeOnly && !isActivityCandidateActive(candidate)) {
        return false;
    }

    if (selection.includeThinking && (candidate.attentionState === 'thinking' || candidate.attentionState === 'background_active')) {
        return true;
    }

    return (
        selection.includeQuietActive &&
        candidate.attentionState === 'waiting' &&
        isActivityCandidateActive(candidate)
    );
}

function resolveEligibleCandidates(
    params: ResolveActivitySurfaceSlotsParams,
): readonly ActivitySurfaceCandidate[] {
    if (!params.selection.enabled) {
        return [];
    }

    const { candidates, items } = params.overview;
    const activityAt = (candidate: ActivitySurfaceCandidate) => isSessionActivityCandidate(candidate)
        ? candidate.meaningfulActivityAt ?? resolveSessionListRenderableMeaningfulActivityAt(candidate.session)
        : candidate.meaningfulActivityAt;
    const ordered = items?.length ? [...candidates, ...items].sort((left, right) =>
        right.priority - left.priority || activityAt(right) - activityAt(left)) : candidates;
    switch (params.selection.mode) {
        case 'focused':
            return ordered.filter((candidate) =>
                isRunningCandidate(candidate, params.selection),
            );
        case 'attention':
            return ordered.filter((candidate) =>
                isUrgentCandidate(candidate, params.selection),
            );
        case 'running':
            return ordered.filter((candidate) =>
                isRunningCandidate(candidate, params.selection),
            );
        case 'summary':
            return ordered.filter((candidate) => candidate.hasAttention || candidate.kind === 'item');
        default:
            return ordered.filter((candidate) =>
                isRunningCandidate(candidate, params.selection),
            );
    }
}

function resolveSelectedSessions(
    eligibleSessions: readonly ActivitySurfaceCandidate[],
    params: ResolveActivitySurfaceSlotsParams,
): Readonly<{
    selectedSessions: readonly ActivitySurfaceCandidate[];
    selectionReason: ActivitySurfaceSlots['selectionReason'];
}> {
    if (params.applyCap === false) {
        return {
            selectedSessions: eligibleSessions,
            selectionReason: 'all_eligible',
        };
    }

    if (params.selection.selectionReason === 'pinned_primary') {
        const preferredPrimary = params.preferredPrimaryAddress
            ? eligibleSessions.find((candidate) => isSessionActivityCandidate(candidate) && areSessionAddressesEqual(
                candidate.address,
                params.preferredPrimaryAddress,
            )) ?? null
            : null;
        if (preferredPrimary) {
            return {
                selectedSessions: [preferredPrimary],
                selectionReason: 'pinned_primary',
            };
        }
        return {
            selectedSessions: eligibleSessions.slice(0, 1),
            selectionReason: 'pinned_primary',
        };
    }

    if (params.selection.selectionReason === 'dynamic_primary') {
        return {
            selectedSessions: eligibleSessions.slice(0, 1),
            selectionReason: 'dynamic_primary',
        };
    }

    if (params.selection.selectionReason === 'session_specific') {
        return {
            selectedSessions: eligibleSessions.slice(0, params.selection.maxSelected ?? eligibleSessions.length),
            selectionReason: 'session_specific',
        };
    }

    return {
        selectedSessions: eligibleSessions,
        selectionReason: 'all_eligible',
    };
}

export function resolveActivitySurfaceSlots(params: ResolveActivitySurfaceSlotsParams): ActivitySurfaceSlots {
    const eligibleSessions = resolveEligibleCandidates(params);
    const selected = resolveSelectedSessions(eligibleSessions, params);
    const selectedCandidates = applyActivitySelectionDwell({
        eligibleSessions,
        selectedSessions: selected.selectedSessions,
        selection: params.selection,
        previousPrimary: {
            address: params.previousPrimaryAddress,
            activityInstanceKey: params.previousPrimaryActivityInstanceKey,
            changedAtMs: params.previousPrimaryChangedAtMs,
        },
        nowMs: params.nowMs,
    });

    const selectedSessions = selectedCandidates.filter(isSessionActivityCandidate);
    return {
        selection: params.selection,
        overview: params.overview,
        eligibleCandidates: eligibleSessions,
        eligibleSessions: eligibleSessions.filter(isSessionActivityCandidate),
        selectedSessions,
        selectedCandidates,
        primarySession: selectedSessions[0] ?? null,
        overflowCount: Math.max(0, eligibleSessions.length - selectedCandidates.length),
        selectionReason: selected.selectionReason,
        sourceFingerprint: params.overview.fingerprint ?? null,
    };
}

/** Shelf order and visibility follow the candidates already admitted to this surface. */
export function buildOtherActivityItemForms(
    slots: ActivitySurfaceSlots,
    primary: ActivitySurfaceCandidate | undefined,
): LocalActivityPresentationFacts['otherItems'] {
    if (!primary || slots.eligibleCandidates.length < 2) return undefined;
    const forms: NonNullable<LocalActivityPresentationFacts['otherItems']>[number][] = [];
    for (const candidate of slots.eligibleCandidates) {
        if (candidate === primary) continue;
        forms.push(isSessionActivityCandidate(candidate)
            ? { kind: 'session', glyph: 'session', form: candidate.workStatus.bucket === 'needs_you' ? 'needs_you' : 'status' }
            : { kind: candidate.subject.kind, glyph: candidate.glyph, form: candidate.template });
    }
    return forms.length ? forms : undefined;
}
