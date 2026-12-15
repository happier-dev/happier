import type { PetAnimationStateV1 } from '@happier-dev/protocol';

import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { Session } from '@/sync/domains/state/storageTypes';

export type PetCompanionActivitySession = Session | SessionListRenderableSession;

export type PetCompanionActivityStatus =
    Extract<PetAnimationStateV1, 'waiting' | 'failed' | 'review' | 'running' | 'idle'>;

export type PetCompanionActivityReason = PetCompanionActivityStatus;

export type PetCompanionSessionSignals = Readonly<{
    hasFailure: boolean;
    hasPendingPermissionRequests?: boolean;
    hasPendingUserActionRequests?: boolean;
    hasUnreadMessages: boolean;
    latestThinkingActivityAtMs: number | null;
    latestMeaningfulActivityAtMs: number | null;
    lastMessageSubtitle?: string | null;
    pendingMessageCount: number;
}>;

export type PetCompanionTrayItem = Readonly<{
    id: string;
    dismissKey: string;
    sessionId: string;
    status: Exclude<PetCompanionActivityStatus, 'idle'>;
    priority: number;
    title: string;
    subtitle: string | null;
    activityAtMs: number | null;
    expiresAtMs: number | null;
    actions: Readonly<{
        open: boolean;
        dismiss: boolean;
        quickReply: boolean;
    }>;
    /** Where the displayed task comes from. Managed tasks remain authoritative. */
    origin?: 'managed' | 'external';
    machineId?: string | null;
    sourceId?: string | null;
    sourceName?: string | null;
    nativeSessionId?: string | null;
    runId?: string | null;
    /** Validated #RRGGBB source color for external capsules. */
    sourceColor?: string | null;
    /** Completed/finished result that has not been read yet (green dot). */
    unread?: boolean;
    /** Waiting for approval/action (amber marker). */
    waiting?: boolean;
}>;

export type PetCompanionActivityModel = Readonly<{
    state: PetCompanionActivityStatus;
    reason: PetCompanionActivityReason;
    sessionId: string | null;
    trayItems: readonly PetCompanionTrayItem[];
}>;

export type BuildPetCompanionActivityModelInput = Readonly<{
    sessions: readonly PetCompanionActivitySession[];
    selectedSessionId?: string | null;
    signalsBySessionId?: Readonly<Record<string, PetCompanionSessionSignals | undefined>>;
    dismissedTrayItemKeys?: ReadonlySet<string> | readonly string[];
    nowMs?: number;
}>;
