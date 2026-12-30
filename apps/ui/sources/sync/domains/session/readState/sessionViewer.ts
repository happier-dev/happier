import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { SessionViewerProjectionV1Schema, RemainingNativeRequestCountsV1Schema, type SessionViewerProjectionV1 } from '@happier-dev/protocol/sessions/personal/viewer';
import { isSessionPersonallyTrackedForViewerV1 } from '@happier-dev/protocol/sessions/personal/tracking';
import { isPendingRequestAnswerableV1, type SessionPersonalAttentionReasonV1 } from '@happier-dev/protocol/sessions/personal/attention';
import {
    isSessionAccessOwner,
    type NormalizedSessionAccessProjection,
} from '@/sync/engine/sessions/normalizeSessionAccessProjection';

type SessionViewerTrackingInput = Readonly<{
    viewer?: unknown;
    owner?: string;
    accessLevel?: 'view' | 'edit' | 'admin';
    access?: NormalizedSessionAccessProjection | null;
}>;

type ViewerRequestCountInput = Omit<SessionViewerTrackingInput, 'viewer'> & Readonly<{
    viewer?: SessionViewerProjectionV1;
}>;

/** Home owns request settlement. Its aggregate becomes actionable through the same grant policy as Home attention. */
export function readSessionViewerRemainingNativeRequestCount(
    session: ViewerRequestCountInput | null | undefined,
    kind: 'permission' | 'userAction' | 'sharedActionConfirmation' | 'all',
): number | undefined {
    const viewer = session?.viewer;
    const counts = viewer?.remainingNativeRequestCountsV1;
    if (!session || !viewer || !counts) return undefined;
    const owner = isSessionAccessOwner(session.access, session.accessLevel);
    if (!(session.access?.capabilities.readTranscript ?? owner)) return 0;
    const responsible = viewer.relevance.reasons.includes('responsible_for_me');
    const capabilities = {
        canSubmitAgentInput: (session.access?.capabilities.submitAgentInput ?? owner) || responsible,
        canApprovePermissions: (session.access?.capabilities.approveRuntimePermissions ?? owner) || responsible,
    };
    const approved = isPendingRequestAnswerableV1({ kind: 'permission' }, capabilities);
    if (kind === 'permission') return approved ? counts.permission : 0;
    if (kind === 'sharedActionConfirmation') return approved ? counts.sharedActionConfirmation : 0;
    const userAction = isPendingRequestAnswerableV1({ kind: 'user_action' }, capabilities) ? counts.userAction : 0;
    return kind === 'userAction' ? userAction : userAction + (approved ? counts.permission + counts.sharedActionConfirmation : 0);
}

type NormalizedSessionViewerCompatibility =
    | Readonly<{ kind: 'current'; viewer: SessionViewerProjectionV1 }>
    | Readonly<{ kind: 'legacy_owner' }>
    | Readonly<{ kind: 'untracked' }>;

const UNTRACKED_VIEWER = Object.freeze({ kind: 'untracked' } as const);
const admittedViewerBySnapshot = new WeakMap<object, NormalizedSessionViewerCompatibility>();

/**
 * Single UI compatibility decision for current viewer facts and released
 * pre-viewer rows. A malformed current projection is evidence of neither a
 * viewer nor an owner, so it fails closed instead of entering the legacy path.
 */
export function normalizeSessionViewerCompatibility(
    session: SessionViewerTrackingInput,
): NormalizedSessionViewerCompatibility {
    const snapshot = session.viewer;
    if (snapshot === undefined) return projectAdmittedSessionViewerCompatibility(undefined, session);
    if (snapshot === null || typeof snapshot !== 'object') return UNTRACKED_VIEWER;

    // List pages, cache projections and notification readers share immutable viewer
    // facts. Parse each snapshot once. Access and legacy tracking are resolved per row.
    const admitted = admittedViewerBySnapshot.get(snapshot);
    if (admitted) return admitted;
    const parsed = createStoredReadSchema(SessionViewerProjectionV1Schema).safeParse(snapshot);
    const projected = parsed.success
        ? projectAdmittedSessionViewerCompatibility(parsed.data, session)
        : UNTRACKED_VIEWER;
    admittedViewerBySnapshot.set(snapshot, projected);
    return projected;
}

/** Applies released viewer compatibility after the caller has admitted the current viewer. */
export function projectAdmittedSessionViewerCompatibility(
    viewer: SessionViewerProjectionV1 | undefined,
    session: Omit<SessionViewerTrackingInput, 'viewer'>,
): NormalizedSessionViewerCompatibility {
    if (viewer !== undefined) return { kind: 'current', viewer };
    // A sourced access projection is current-generation evidence. If its
    // required viewer companion is absent, do not reinterpret even an owner
    // access role through the released fallback.
    if (session.access?.sources !== undefined) return { kind: 'untracked' };
    return session.owner === undefined
        && isSessionAccessOwner(session.access, session.accessLevel)
        ? { kind: 'legacy_owner' }
        : { kind: 'untracked' };
}

/**
 * Tracking is owner-or-active-Follow, decided by the one Protocol predicate the
 * Home itself uses. A retained read cursor is the cursor fact and never
 * authority: seeding one for an explicit mark used to enroll a non-Follower in
 * another Account's unread state, personal Activity and local notifications
 * while the Home's own attention projection said otherwise.
 *
 * The 0.2.11 list/detail wire has no viewer projection and identifies shared
 * recipients through `share`, normalized here as owner/accessLevel. Preserve
 * owner tracking for those Homes without enrolling their shared recipients.
 * Remove this fallback when pre-viewer Homes are no longer supported.
 */
export function isSessionPersonallyTrackedForViewer(session: SessionViewerTrackingInput): boolean {
    const normalized = normalizeSessionViewerCompatibility(session);
    if (normalized.kind === 'legacy_owner') return true;
    if (normalized.kind !== 'current') return false;
    return isSessionPersonallyTrackedForViewerV1({
        isSessionOwner: isSessionAccessOwner(session.access, session.accessLevel),
        followFacts: normalized.viewer.follow,
    });
}

/**
 * The one derivation of "this Session carries new content this viewer has not
 * seen", shared by the Session row, Activity, Inbox and the badge counts. New
 * Discussion content and a mention of the viewer are unread facts exactly like
 * transcript unread — Lane 09B coalesces transcript and Discussion reasons onto
 * one Session, so no consumer may re-compose that set locally.
 *
 * `ready_after_read`, `reminder_due` and `manual` are deliberately excluded:
 * they are attention without new content and carry their own presentation.
 */
const UNREAD_CONTENT_ATTENTION_REASONS_V1: ReadonlySet<SessionPersonalAttentionReasonV1> = new Set([
    'unread',
    'unread_discussion',
    'mentioned',
]);

export function isUnreadContentAttentionReason(reason: SessionPersonalAttentionReasonV1): boolean {
    return UNREAD_CONTENT_ATTENTION_REASONS_V1.has(reason);
}

export function hasUnreadActivityForSessionViewer(viewer: Pick<SessionViewerProjectionV1, 'readState' | 'attention'>): boolean {
    return viewer.readState.state === 'tracking'
        && viewer.attention.reasons.some(isUnreadContentAttentionReason);
}

export function resolveSessionViewerProjectionUpdate(
    value: unknown,
    previous: SessionViewerProjectionV1 | undefined,
    eventCounts?: unknown,
    agentStateUpdate?: Readonly<{
        agentState?: Readonly<{ version: number }> | null;
        pendingPermissionRequestCount?: number;
        pendingUserActionRequestCount?: number;
    }>,
): SessionViewerProjectionV1 | undefined {
    const parsed = value === undefined ? undefined : SessionViewerProjectionV1Schema.safeParse(value);
    const viewer = parsed?.success ? parsed.data : previous;
    if (!viewer) return undefined;
    const event = eventCounts === undefined ? undefined : RemainingNativeRequestCountsV1Schema.safeParse(eventCounts);
    const incoming = event?.success ? event.data : parsed?.success ? parsed.data.remainingNativeRequestCountsV1 : undefined;
    const stored = previous?.remainingNativeRequestCountsV1;
    const revision = agentStateUpdate?.agentState?.version;
    const permission = agentStateUpdate?.pendingPermissionRequestCount;
    const userAction = agentStateUpdate?.pendingUserActionRequestCount;
    // A Home that supports kept answers can omit the field from a request update with no kept candidates.
    // Older Homes have no previous projection and continue using the released attention path.
    if (!incoming && eventCounts === undefined && stored && typeof revision === 'number' && revision > stored.agentStateVersion
        && typeof permission === 'number' && typeof userAction === 'number') {
        return reconcileSessionViewerRequestCounts(previous, viewer, {
            permission, userAction, sharedActionConfirmation: stored.sharedActionConfirmation,
            agentStateVersion: revision, pendingVersion: stored.pendingVersion,
        });
    }
    return reconcileSessionViewerRequestCounts(previous, viewer, incoming);
}

/** Counts are stamped by the two Home mutations that can change them. */
export function reconcileSessionViewerRequestCounts(
    previous: SessionViewerProjectionV1 | undefined,
    viewer: SessionViewerProjectionV1 | undefined,
    incoming = viewer?.remainingNativeRequestCountsV1,
): SessionViewerProjectionV1 | undefined {
    if (!viewer || !incoming) return viewer;
    const stored = previous?.remainingNativeRequestCountsV1;
    const counts = !stored || (
        incoming.pendingVersion >= stored.pendingVersion && incoming.agentStateVersion >= stored.agentStateVersion
    ) ? incoming : stored;
    return counts === viewer.remainingNativeRequestCountsV1 ? viewer : { ...viewer, remainingNativeRequestCountsV1: counts };
}
