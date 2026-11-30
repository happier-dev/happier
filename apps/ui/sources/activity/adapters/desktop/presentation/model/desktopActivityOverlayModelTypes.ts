import type { BotActivity } from '@/components/sessions/bots/botActivity';
import type { ActivitySurfaceItemViewModel } from '@/activity/presentation/buildActivitySurfaceViewModel';
import type { DesktopActivityOverlayRequestSubject, DesktopActivityOverlaySessionIdentity } from '../snapshot/desktopActivityOverlaySnapshotTypes';
import type { NotchBotFaces, PinnedDesktopOverlayConversation } from '../notchBotTypes';
import type { SessionBotFaceFacts } from '@/components/sessions/bots/face/sessionBotFaceFacts';
import type { LocalActivityPresentationFacts } from '@happier-dev/protocol/activity/live/remoteUpdates';
import type { getSessionPermissionChoiceKind } from '@/sync/ops/sessionPermissionChoices';
/** `quiet`: a bare text choice beside the decision (Always allow); never the view's primary. */
export type DesktopActivityOverlayActionTone = 'primary' | 'secondary' | 'danger' | 'quiet';

export type DesktopActivityOverlayActionDescriptor = Readonly<{
    id: string;
    label: string;
    actionIdentifier: string;
    accessibilityLabel?: string | null;
    data?: Readonly<Record<string, unknown>>;
    tone?: DesktopActivityOverlayActionTone;
    iconName?: string | null;
    inputKind?: 'inline_text';
    /** A permission choice's kind (`getSessionPermissionChoiceKind`): what its answer says once it settles. */
    choiceKind?: ReturnType<typeof getSessionPermissionChoiceKind>;
}>;

export type DesktopActivityOverlayCardKind =
    | 'idle_state'
    | 'permission_request'
    | 'user_question'
    | 'quota_summary'
    | 'session_overview'
    | 'completion_state'
    | 'multi_session_list';

/** One Session row: identity, two lines of text, and the state tone its colour means. */
export type DesktopActivityOverlaySessionRowModel = Readonly<{
    sessionId: string;
    serverId: string | null;
    title: string;
    subtitle: string | null;
    statusText: string | null;
    previewText: string | null;
}> & DesktopActivityOverlaySessionIdentity & Pick<LocalActivityPresentationFacts, 'askHeadline' | 'askSinceMs' | 'executionRun'>;

/**
 * A Workflow Run, Review or Triage item in the opened list. It reads just above the Session row named by
 * `beforeRowKey` (`serverId:sessionId`), or after every row when null, so items and Sessions read as one list.
 */
export type DesktopActivityOverlayItemRowModel = ActivitySurfaceItemViewModel & Readonly<{
    beforeRowKey: string | null;
}>;

type DesktopActivityOverlayCardBase = Readonly<{
    id: string;
    kind: DesktopActivityOverlayCardKind;
    title: string;
    body?: string | null;
    eyebrow?: string | null;
    badgeText?: string | null;
    statusText?: string | null;
    actions?: readonly DesktopActivityOverlayActionDescriptor[];
}>;

export type DesktopActivityOverlayExpandedCard =
    | (DesktopActivityOverlayCardBase & Readonly<{
        kind: 'idle_state';
    }>)
    | (DesktopActivityOverlayCardBase & Readonly<{
        kind: 'permission_request';
        /** The addressed Session's existing identity projection for the request header. */
        session?: DesktopActivityOverlaySessionRowModel;
        requestId: string;
        turnId?: string;
        sessionId: string;
        serverId: string | null;
        summary: string | null;
        toolLabel: string;
        questionText: string | null;
        count: number;
        openActionIdentifier: string;
        allowActionIdentifier?: string;
        denyActionIdentifier?: string;
        risk?: 'low' | 'high';
        subject?: DesktopActivityOverlayRequestSubject | null;
    }> & Pick<LocalActivityPresentationFacts, 'askHeadline' | 'askSinceMs'>)
    | (DesktopActivityOverlayCardBase & Readonly<{
        kind: 'user_question';
        /** The addressed Session's existing identity projection for the request header. */
        session?: DesktopActivityOverlaySessionRowModel;
        requestId: string;
        sessionId: string;
        serverId: string | null;
        summary: string | null;
        toolLabel: string;
        questionText: string | null;
        count: number;
        openActionIdentifier: string;
        allowActionIdentifier?: string;
        denyActionIdentifier?: string;
    }> & Pick<LocalActivityPresentationFacts, 'askSinceMs'>)
    | (DesktopActivityOverlayCardBase & Readonly<{
        kind: 'quota_summary';
        summary: string | null;
    }>)
    | (DesktopActivityOverlayCardBase & Readonly<{
        kind: 'completion_state';
        sessionId: string;
        serverId: string | null;
        summary: string | null;
        openActionIdentifier: string;
        variant: 'turn_complete' | 'subagent_done' | 'pending_tool';
        autoDismissMs: number;
        sticky: boolean;
    }>)
    | (DesktopActivityOverlayCardBase & Readonly<{
        kind: 'session_overview';
        sessionId: string;
        serverId: string | null;
        subtitle: string | null;
        previewText: string | null;
        attentionState: string;
        active: boolean;
        updatedAt: number;
    }> & DesktopActivityOverlaySessionIdentity & Pick<LocalActivityPresentationFacts, 'askHeadline' | 'askSinceMs'>)
    | (DesktopActivityOverlayCardBase & Readonly<{
        kind: 'multi_session_list';
        rows: readonly DesktopActivityOverlaySessionRowModel[];
    }>);

/**
 * A Session that needs you and has no face on the island (lab `ntshape` R): a side dock's rest stacks it
 * by its Bot face or its Agent mark. No identity yet (outside the selected slots) draws the Session glyph.
 */
export type DesktopActivityOverlayAttentionMark = Readonly<{
    sessionId: string;
    serverId: string;
    agentId: string | null;
    machineId: string | null;
    botFace: SessionBotFaceFacts | null;
}>;

export type DesktopActivityOverlayModel = Readonly<{
    visible: boolean;
    generatedAt: number;
    faces: NotchBotFaces;
    /** Every Session that needs you and has no face, in the shared activity's order. */
    attention?: readonly DesktopActivityOverlayAttentionMark[];
    conversation: PinnedDesktopOverlayConversation | null;
    collapsed: Readonly<{
        title: string;
        statusText: string | null;
        defaultTarget: string;
        sessionCount: number | null;
        primaryCardKind?: DesktopActivityOverlayCardKind | null;
        accentText?: string | null;
        activity: BotActivity;
        /** When the first ask that needs you began: the island's measure at rest. */
        waitSinceMs?: number | null;
    }>;
    expanded: Readonly<{
        items?: readonly DesktopActivityOverlayItemRowModel[];
        title: string;
        rows: readonly DesktopActivityOverlaySessionRowModel[];
        cards?: readonly DesktopActivityOverlayExpandedCard[];
    }>;
}>;
