import type { SessionStopIntent } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { TranscriptToolCalls } from '@happier-dev/protocol/sessions/metadata/transcriptToolCalls';
import type { SessionReadStateAction } from '@/sync/domains/session/readState/sessionReadState';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { SessionStopRecovery } from '@/sync/ops/sessionStopContract';
import type { SessionArchiveOperation } from '@/sync/domains/session/listing/sessionArchiveState';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { SessionArchiveActionResultV1, SessionDeleteResult, SessionStopOutcome } from '@happier-dev/protocol/sessions/control/contract';
import type { SESSION_ACTION_CLEAR_STATUS_ID, SESSION_ACTION_TOOL_CALLS_MENU_ID } from './sessionActionIds';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

export type SessionActionSurface =
    | 'rowMenu'
    /** A Bot's row in the Bots roster: only what you do with a bot from there. */
    | 'botsRoster'
    | 'nativeContextMenu'
    | 'sessionHeader'
    | 'sessionInfo'
    | 'selectionActionBar';

export type SessionActionId =
    | 'ui.session.follow'
    | 'ui.session.mark-read'
    | 'ui.session.mark-unread'
    | 'ui.session.rename'
    | 'ui.session.make-bot'
    | 'ui.session.make-regular'
    | typeof SESSION_ACTION_CLEAR_STATUS_ID
    | typeof SESSION_ACTION_TOOL_CALLS_MENU_ID
    | 'ui.session.resume'
    | 'ui.session.stop'
    | 'ui.session.archive'
    | 'ui.session.unarchive'
    | 'ui.session.delete'
    | 'ui.session.pin'
    | 'ui.session.unpin'
    | 'ui.session.rail.pin'
    | 'ui.session.rail.unpin'
    | 'ui.session.work.open'
    | 'ui.session.talk'
    | 'ui.session.tags.edit'
    | 'ui.session.move-to-folder'
    | 'ui.session.appearance-color'
    | 'ui.session.set-attention-standing'
    | 'ui.session.clear-attention-standing'
    | 'ui.session.put-under'
    | 'ui.session.coordinator.make'
    | 'ui.session.coordinator.answers'
    | 'ui.session.coordinator.edit'
    | 'ui.session.coordinator.stop'
    | 'ui.session.coordinator.board';

/**
 * Whether this session can be kept in — or released from — Needs attention, and which way the
 * single toggle currently points. `none` covers every reason the instruction is unreachable
 * (no attention band configured, archived, view-only access), so a surface never has to
 * re-derive that rule to decide whether to draw the action.
 */
export type SessionAttentionStandingAction =
    | { kind: 'set-standing'; visible: true; targetStanding: true }
    | { kind: 'clear-standing'; visible: true; targetStanding: false }
    | { kind: 'none'; visible: false };

/**
 * Reminder writes are Account-private organization intent, not Session-record edits. Scheduling
 * requires a qualified readable active Session; an already stored reminder can still be cleared
 * after archival through the server's synchronized-Session organization path.
 */
export type SessionReminderActionAvailability = Readonly<{
    canSchedule: boolean;
    canClear: boolean;
}>;

export type SessionActionSession = Session | SessionListRenderableSession;

export type SessionActionTarget = Readonly<{
    session: SessionActionSession;
    sessionId: string;
    serverId: string | null;
    isActive: boolean;
    isArchived: boolean;
    isConnected: boolean;
    hasRecoverableTerminalHost: boolean;
    isPinned: boolean;
    isRailPinned: boolean;
    isOwnedByCurrentUser: boolean;
    canUnarchive: boolean;
    canStop: boolean;
    canStopAfterPresenceExpiry: boolean;
    canArchive: boolean;
    canRename: boolean;
    /** Owner-private field edits require a readable same-Home owner projection. */
    canWriteOwnerMetadata: boolean;
    canClearStatus?: boolean;
    answersWorkerQuestions: boolean;
    /** The Session's own choice. Absent follows the default. */
    toolCallsOverride?: TranscriptToolCalls | null;
    canResume: boolean;
    canDelete: boolean;
    canStopAndDelete: boolean;
    followEnabled?: boolean;
    readStateAction: SessionReadStateAction;
    attentionStandingAction: SessionAttentionStandingAction;
    reminderAction: SessionReminderActionAvailability;
}>;

export type SessionActionOperationResult = Readonly<Pick<ActionExecuteFailure, 'failureCause' | 'effectAttempted' | 'requestId'> & {
    success: boolean;
    stopped?: boolean;
    message?: string;
    code?: string;
    details?: unknown;
    recovery?: SessionStopRecovery;
    stopOutcome?: SessionStopOutcome;
    holdFailure?: string;
    filesNotRemoved?: SessionDeleteResult['filesNotRemoved'];
    reports?: SessionArchiveActionResultV1['reports'];
    reportsError?: SessionArchiveActionResultV1['reportsError'];
}>;

export type SessionActionExecutionInput = Readonly<{
    alsoArchiveReports?: boolean;
    title?: string;
    readState?: 'read' | 'unread';
    tags?: readonly string[];
    folderId?: string | null;
    toolCalls?: TranscriptToolCalls | null;
}>;

export type SessionActionExecutionOperations = Readonly<{
    openFollowEditor?: (params: Readonly<{ address: SessionAddress; archived: boolean }>) => void;
    stopArchiveFlow?: (params: {
        address: SessionAddress;
        hideInactiveSessions: boolean;
        isPinned: boolean;
        archiveAfterStop: 'always' | 'never';
        stopSession: (stopIntent?: SessionStopIntent) => Promise<SessionActionOperationResult>;
        archiveSession: (operation?: SessionArchiveOperation) => Promise<SessionActionOperationResult>;
        stopErrorMessage: string;
        archiveErrorMessage: string;
    }) => Promise<void | false>;
    stopSession?: (sessionId: string, opts?: Readonly<{ serverId?: string | null; signal?: AbortSignal; expectedAccountId?: string; stopIntent?: SessionStopIntent }>) => Promise<SessionActionOperationResult>;
    archiveSession?: (sessionId: string, opts?: Readonly<{ serverId?: string | null; alsoArchiveReports?: boolean; archiveOperation?: SessionArchiveOperation }>) => Promise<SessionActionOperationResult>;
    unarchiveSession?: (sessionId: string, opts?: Readonly<{ serverId?: string | null }>) => Promise<SessionActionOperationResult>;
    setSessionAnswersWorkerQuestions?: (sessionId: string, enabled: boolean, opts?: Readonly<{ serverId?: string | null }>) => Promise<Readonly<{ ok: boolean; error?: string }>>;
    renameSession?: (sessionId: string, title: string, opts?: Readonly<{ serverId?: string | null }>) => Promise<SessionActionOperationResult>;
    openPutUnderPicker?: (params: Readonly<{ sessionId: string; serverId: string | null }>) => void;
    resumeSession?: (sessionId: string) => boolean | void | Promise<boolean | void>;
    deleteSession?: (sessionId: string, opts?: Readonly<{
        serverId?: string | null;
        confirmed?: true;
        signal?: AbortSignal;
        expectedAccountId?: string;
    }>) => Promise<SessionActionOperationResult>;
    setPinned?: (
        sessionId: string,
        pinned: boolean,
        opts?: Readonly<{ serverId?: string | null }>,
    ) => void | SessionActionOperationResult | Promise<void | SessionActionOperationResult>;
    setTags?: (
        sessionId: string,
        tags: readonly string[],
        opts?: Readonly<{ serverId?: string | null }>,
    ) => void | SessionActionOperationResult | Promise<void | SessionActionOperationResult>;
    moveToFolder?: (
        target: SessionActionTarget,
        input?: Readonly<{ folderId?: string | null }>,
    ) => void | SessionActionOperationResult | Promise<void | SessionActionOperationResult>;
    setAttentionStanding?: (
        sessionId: string,
        standing: boolean,
        opts?: Readonly<{ serverId?: string | null }>,
    ) => void | SessionActionOperationResult | Promise<void | SessionActionOperationResult>;
    setManualReadState?: (
        sessionId: string,
        readState: 'read' | 'unread',
        opts?: Readonly<{ serverId?: string | null }>,
    ) => Promise<SessionActionOperationResult>;
}>;

export type SessionActionExecutionContext = Readonly<{
    hideInactiveSessions?: boolean;
    confirmed?: true;
    operations?: SessionActionExecutionOperations;
}>;
