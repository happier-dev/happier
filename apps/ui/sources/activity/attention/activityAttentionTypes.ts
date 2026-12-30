import type { SessionMachineReachability } from '@/sync/domains/machines/reachability/resolveSessionMachineReachability';
import type { ActivitySurfaceItemKind } from '@happier-dev/protocol/account/settings/accountSettings';
import type { WorkflowRunReadStateSetRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import type { z } from 'zod';
import type {
    SessionAwarenessProjectionV1} from '@happier-dev/protocol/sessions/awareness/projectionV1';
import type {
    SessionPersonalAttentionProjectionV1,
} from '@happier-dev/protocol/sessions/personal/attention';
import type { SessionPresentationRecord, SessionListPresentationSource } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import type { SessionAttentionOptions } from '@/sync/domains/session/attention/sessionAttention';
import type { SessionAwarenessPresentationStateV1, SessionStatusLabelKeyV1 } from '@happier-dev/protocol/sessions/awareness/presentationV1';
import type { WorkStatusPresentation } from '@/components/work/status/resolveWorkStatusTone';
import type { UiSessionAwarenessProjection } from '@/sync/domains/session/awareness/sessionAwareness';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { SessionContextPresentation } from '@/sync/domains/session/presentation/sessionContextPresentation';
import type { FollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import type { SessionFollowPersonRulePendingState } from '@/components/sessions/follow/sessionFollowSourcePresentation';
import type { InboxItemFocus } from '@/components/inbox/inboxItemFocus';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { FollowSourceRefV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import type { ResolveFollowDeliveryV1Params } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import type { LocalActivityItemForm, LocalActivityItemTemplate } from '@happier-dev/protocol/activity/live/remoteUpdates';

export type SessionActivityAttention = Pick<LocalActivityItemForm, 'executionRun'> & Readonly<{
    kind?: 'session';
    session: SessionPresentationRecord;
    presentationSource?: SessionListPresentationSource;
    requestMachineReachability?: SessionMachineReachability;
    meaningfulActivityAt?: number;
    awareness: SessionAwarenessProjectionV1 & Pick<UiSessionAwarenessProjection, 'othersMessageWaiting'>;
    sessionId: string;
    address?: SessionAddress | null;
    context?: SessionContextPresentation | null;
    serverId?: string | null;
    serverUrl?: string | null;
    serverName?: string | null;
    route?: string;
    target?: string;
    activityName?: string | null;
    activityInstanceKey?: string | null;
    serverFacts?: Readonly<{
        isKnown: boolean;
        isSaved: boolean;
        isActiveLocal: boolean;
    }>;
    directActionCapability?: Readonly<{
        canExecute: boolean;
        reason: 'allowed' | 'missing_target' | 'server_not_saved' | 'server_not_active' | 'disabled';
    }>;
    surfaceTiming?: ActivitySurfaceTimingBySurface;
    title: string;
    subtitle: string;
    attentionState: SessionAwarenessPresentationStateV1;
    statusLabelKey?: SessionStatusLabelKeyV1;
    workStatus: WorkStatusPresentation;
    /** Canonical viewer-facing reasons; downstream surfaces classify, never re-derive them. */
    personalAttention: SessionPersonalAttentionProjectionV1;
    /** Private rule matches admitted by the existing source evaluator, never viewer mutations. */
    followRulePolicies?: readonly FollowPolicyV1[];
    /** Known receiver-side rule work; presentation never turns it into personal attention. */
    followRuleEvaluationState?: SessionFollowPersonRulePendingState;
    hasAttention: boolean;
    priority: number;
    lastTurnCompletedAt: number | null;
    reasons: Readonly<{
        hasUnread: boolean;
        hasPendingPermissionRequests: boolean;
        hasPendingUserActionRequests: boolean;
        hasBlockedPendingDelivery: boolean;
        hasQueuedUserInput: boolean;
        isThinking: boolean;
    }>;
}>;

/** What kind of work an item is, for the glyph each surface draws in the identity slot. */
export type ActivityItemGlyph = Exclude<ActivitySurfaceItemKind, 'session'>;

export type ActivityAttentionItem = Readonly<{
    kind: 'item';
    glyph: ActivityItemGlyph;
    scope: ServerAccountScope;
    subject: Extract<FollowSourceRefV1, { kind: 'workflow_run' | 'execution_run' }>
        | Readonly<{ kind: 'account_notice'; artifactId: string; pluginId?: string; itemId: string }>;
    sourceKey: string;
    occurrenceKey: string;
    activityInstanceKey: string;
    meaningfulActivityAt: number;
    active: boolean;
    hasAttention: boolean;
    priority: number;
    workStatus: WorkStatusPresentation;
    attentionState: SessionAwarenessPresentationStateV1;
    title: string;
    subtitle: string | null;
    openTarget: InboxItemFocus;
    openRoute: string;
    follow?: ResolveFollowDeliveryV1Params;
    template: LocalActivityItemTemplate;
    sinceMs?: number;
    /** The plain-language ask while the item waits on you (a held Workflow step's label); content, so preview-gated. */
    askHeadline?: string;
    progress?: Readonly<{ completed: number; total: number }>;
    workflowFailureSeenInput?: Readonly<z.input<typeof WorkflowRunReadStateSetRequestV1Schema>>;
}> & LocalActivityItemForm;

export type ActivitySurfaceCandidate = SessionActivityAttention | ActivityAttentionItem;

export function isSessionActivityCandidate(candidate: ActivitySurfaceCandidate): candidate is SessionActivityAttention {
    return candidate.kind !== 'item';
}

export type ActivitySurfaceTimingFacts = Readonly<{
    staleAfterMs: number;
    dwellMs: number;
}>;

export type ActivitySurfaceTimingBySurface = Readonly<{
    desktopOverlay: ActivitySurfaceTimingFacts;
    liveActivity: ActivitySurfaceTimingFacts;
    homeWidget: ActivitySurfaceTimingFacts;
}>;

export type ActivityOverviewCounts = Readonly<{
    unread: number;
    permissionRequired: number;
    actionRequired: number;
    thinking: number;
    totalAttention: number;
}>;

export type ActivityOverviewSnapshot = Readonly<{
    counts: ActivityOverviewCounts;
    candidates: readonly SessionActivityAttention[];
    items?: readonly ActivityAttentionItem[];
    fingerprint?: string;
}>;

export type BuildActivityOverviewSnapshotParams = Readonly<{
    sessions: readonly SessionPresentationRecord[];
    sessionOptions?: SessionAttentionOptions;
    nowMs?: number;
}>;
