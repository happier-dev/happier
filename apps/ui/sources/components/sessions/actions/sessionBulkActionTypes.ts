import type { SessionStopIntent } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import type { FeatureDecision } from '@happier-dev/protocol/features/decision';
import type { InboxReadPositionV1 } from '@happier-dev/protocol/actions/appShellActionFamily';
import type { SessionActionOperationResult } from './sessionActionTypes';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { SessionArchiveOperation } from '@/sync/domains/session/listing/sessionArchiveState';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';

import type { SessionFolderWorkspaceRefV1 } from '@/sync/domains/session/folders';

export const DEFAULT_SESSION_BULK_ACTION_CONCURRENCY = 4;

export const SESSION_BULK_ACTION_IDS = {
    stop: 'ui.session.stop',
    archive: 'ui.session.archive',
    unarchive: 'ui.session.unarchive',
    markRead: 'ui.session.mark-read',
    markUnread: 'ui.session.mark-unread',
    pin: 'ui.session.pin',
    unpin: 'ui.session.unpin',
    tagsAdd: 'ui.session.tags.add',
    tagsRemove: 'ui.session.tags.remove',
    tagsSet: 'ui.session.tags.set',
    moveToFolder: 'ui.session.move-to-folder',
    setAttentionStanding: 'ui.session.set-attention-standing',
    clearAttentionStanding: 'ui.session.clear-attention-standing',
} as const;

export type SessionBulkActionId = typeof SESSION_BULK_ACTION_IDS[keyof typeof SESSION_BULK_ACTION_IDS];

export type SessionBulkTagActionId =
    | typeof SESSION_BULK_ACTION_IDS.tagsAdd
    | typeof SESSION_BULK_ACTION_IDS.tagsRemove
    | typeof SESSION_BULK_ACTION_IDS.tagsSet;

export type SessionBulkActionRequest =
    | Readonly<{ id: typeof SESSION_BULK_ACTION_IDS.stop }>
    | Readonly<{ id: typeof SESSION_BULK_ACTION_IDS.archive }>
    | Readonly<{ id: typeof SESSION_BULK_ACTION_IDS.unarchive }>
    | Readonly<{ id: typeof SESSION_BULK_ACTION_IDS.markRead }>
    | Readonly<{ id: typeof SESSION_BULK_ACTION_IDS.markUnread }>
    | Readonly<{ id: typeof SESSION_BULK_ACTION_IDS.pin }>
    | Readonly<{ id: typeof SESSION_BULK_ACTION_IDS.unpin }>
    | Readonly<{ id: typeof SESSION_BULK_ACTION_IDS.setAttentionStanding }>
    | Readonly<{ id: typeof SESSION_BULK_ACTION_IDS.clearAttentionStanding }>
    | Readonly<{ id: SessionBulkTagActionId; tags: readonly string[] }>
    | Readonly<{
        id: typeof SESSION_BULK_ACTION_IDS.moveToFolder;
        folderId: string | null;
        destinationServerId: string;
    }>;

export type SessionBulkReadState = 'read' | 'unread';

export type SessionBulkActionTarget = Readonly<{
    key: string;
    sessionId: string;
    title?: string;
    serverId?: string | null;
    active?: boolean;
    hasRecoverableTerminalHost?: boolean;
    archived?: boolean;
    pinned?: boolean;
    canUnarchive?: boolean;
    canStop?: boolean;
    canStopAfterPresenceExpiry?: boolean;
    canArchive?: boolean;
    canMoveToFolder?: boolean;
    workspace?: SessionFolderWorkspaceRefV1 | null;
    tags?: readonly string[];
    readState?: SessionBulkReadState;
    shownPosition?: InboxReadPositionV1;
    /**
     * The direction the per-session action would take this row, left undefined when standing is
     * unreachable for it (no attention band, archived, view-only). A mixed selection therefore
     * skips those rows instead of writing a standing their own row menu refuses to offer.
     */
    standing?: boolean;
}>;

export type SessionBulkMutationResult = Readonly<{
    success: boolean;
    message?: string;
    code?: string;
}>;

export type SessionBulkOperation<T = SessionBulkMutationResult> = (
    target: SessionBulkActionTarget,
) => Promise<T>;

export type SessionBulkReadStateOperation = (
    target: SessionBulkActionTarget,
    readState: SessionBulkReadState,
) => Promise<SessionBulkMutationResult>;

/**
 * One Session's settled outcome inside a per-Home batch call. A refused Session carries the server's
 * per-entity code; the other Sessions of the same call keep their own outcomes.
 */
export type SessionBulkGroupOutcome =
    | Readonly<{ sessionId: string; ok: true }>
    | Readonly<{ sessionId: string; ok: false; code?: string; reason?: string }>;

/** One call for every eligible target of one Home: `targets` hold unique Session ids. */
type SessionBulkGroupOperation<Payload> = (
    params: Readonly<{ serverId: string | null; targets: readonly SessionBulkActionTarget[] } & Payload>,
) => Promise<readonly SessionBulkGroupOutcome[]>;

export type SessionBulkFolderAssignmentOperation = SessionBulkGroupOperation<{ folderId: string | null }>;

export type SessionBulkPinOperation = SessionBulkGroupOperation<{ pinned: boolean }>;

export type SessionBulkAttentionStandingOperation = SessionBulkGroupOperation<{ standing: boolean }>;

/** `add` and `remove` are deltas the server applies, so tags edited elsewhere survive them. */
export type SessionBulkTagChange = Readonly<{ mode: 'set' | 'add' | 'remove'; tags: readonly string[] }>;

export type SessionBulkTagAssignmentOperation = SessionBulkGroupOperation<{ change: SessionBulkTagChange }>;

export type SessionBulkStopAndArchiveOperation = (
    params: Readonly<{
        target: SessionBulkActionTarget;
        address: SessionAddress;
        hideInactiveSessions: boolean;
        isPinned: boolean;
        archiveAfterStop: 'always';
        stopSession: (stopIntent?: SessionStopIntent) => Promise<SessionActionOperationResult>;
        archiveSession: (operation?: SessionArchiveOperation) => Promise<SessionBulkMutationResult>;
        stopErrorMessage: string;
        archiveErrorMessage: string;
    }>,
) => Promise<void | false>;

export type SessionBulkActionCancelSignal = Readonly<{
    isCancelled: () => boolean;
}>;

export type SessionBulkActionProgressSnapshot = Readonly<{
    total: number;
    queued: number;
    running: number;
    succeeded: number;
    failed: number;
    pending: number;
    unconfirmed: number;
    skipped: number;
    cancelled: number;
    completed: number;
    status: 'idle' | 'running' | 'complete' | 'cancelled';
}>;

export type SessionBulkActionProgressListener = (snapshot: SessionBulkActionProgressSnapshot) => void;

export type SessionBulkActionExecutionContext = Readonly<{
    concurrencyLimit?: number;
    cancelSignal?: SessionBulkActionCancelSignal;
    onProgress?: SessionBulkActionProgressListener;

    setSessionPins?: SessionBulkPinOperation;
    setSessionAttentionStandings?: SessionBulkAttentionStandingOperation;
    setSessionTagAssignments?: SessionBulkTagAssignmentOperation;

    hideInactiveSessions?: boolean;
    stopSession?: (target: SessionBulkActionTarget, stopIntent?: SessionStopIntent) => Promise<SessionActionOperationResult>;
    archiveSession?: (target: SessionBulkActionTarget, operation?: SessionArchiveOperation) => Promise<SessionBulkMutationResult>;
    unarchiveSession?: SessionBulkOperation;
    markSessionsRead?: SessionBulkGroupOperation<object>;
    setManualReadState?: SessionBulkReadStateOperation;
    stopSessionAndMaybeArchive?: SessionBulkStopAndArchiveOperation;

    foldersFeatureDecision?: Pick<FeatureDecision, 'state'> | null;
    /** Keeps its singular key (the selection bar picks it); it is one batch call per Home. */
    setSessionFolderAssignment?: SessionBulkFolderAssignmentOperation;

    stopErrorMessage?: string;
    archiveErrorMessage?: string;
}>;

export type SessionBulkActionResultStatus = 'succeeded' | 'failed' | 'skipped' | 'cancelled' | 'pending' | 'unconfirmed';

export type SessionBulkActionTargetResult = Readonly<{
    target: SessionBulkActionTarget;
    status: SessionBulkActionResultStatus;
    reasonCode?: string;
    reason?: string;
    failureCause?: ActionFailureCauseV1;
}>;

export type SessionBulkActionExecutionResult = Readonly<{
    actionId: SessionBulkActionId;
    targetCount: number;
    results: readonly SessionBulkActionTargetResult[];
    succeeded: readonly SessionBulkActionTargetResult[];
    failed: readonly SessionBulkActionTargetResult[];
    pending: readonly SessionBulkActionTargetResult[];
    unconfirmed: readonly SessionBulkActionTargetResult[];
    skipped: readonly SessionBulkActionTargetResult[];
    cancelled: readonly SessionBulkActionTargetResult[];
    progress: SessionBulkActionProgressSnapshot;
}>;

export type SessionBulkServerGroup = Readonly<{
    serverId: string | null;
    targets: readonly SessionBulkActionTarget[];
}>;
