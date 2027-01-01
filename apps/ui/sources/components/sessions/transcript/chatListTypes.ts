import type { SessionViewEmbeddedPresentation } from '@/components/sessions/shell/embedded/embeddedSessionPresentation';
import type { useWaitingTranscriptPlan } from '@/components/sessions/pendingNavigation/useTranscriptPendingNavigationLanding';
import type { OpenApprovalArtifactForSession } from '@/sync/domains/artifacts/approvalArtifacts';
import type { Message } from "@happier-dev/session-core/messages";
import type { PersistedSessionMessagePinV1 } from "@happier-dev/session-core/pins";
import type { SessionViewportAnchorSnapshot } from '@/sync/sync';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { Metadata } from '@happier-dev/session-core/state';
import type { TranscriptInteraction } from '@/utils/sessions/deriveTranscriptInteraction';
import type { PendingMessageEditHandler } from '@/components/sessions/pending/PendingMessagesTranscriptBlock';
import type { TranscriptNavigationEntry } from '@/components/sessions/transcript/navigation/transcriptNavigationTypes';
import type { TranscriptJumpResult } from '@/components/sessions/transcript/viewport/jump/transcriptJumpTargetTypes';
import type { TranscriptRowShellItem } from '@/components/sessions/transcript/measurement/transcriptRowShellSignature';
import type { TranscriptMarkerInputs } from '@/components/sessions/transcript/markers/transcriptMarkers';
import type { TranscriptPlanSteps } from '@/components/sessions/transcript/planSteps/transcriptPlanSteps';
import type { TranscriptSessionCommonProps } from '@/components/sessions/transcript/transcriptSessionCommon';
import type { TranscriptRollbackAction } from '@/sync/domains/sessionRollback/rollbackUiSupport';
import type {
    TranscriptEventEmphasisByMessageId,
    TranscriptHostWakeCountByMessageId,
} from '@/components/sessions/transcript/events/transcriptEventEmphasis';
import type { ExternalSessionOperationActionRef } from '@/components/sessions/external/progress/ExternalImportProgressCard';
import type { ExternalSessionOperationSharedPresentationV1 } from '@happier-dev/protocol/sessions/external/operationV1';
import type { ForkAwareMessageMetadata } from './forkContext/buildForkAwareMessageDescriptors';

export type ChatTranscriptListItem = TranscriptRowShellItem;

/**
 * Which session each rendered row came from, for a transcript that concatenates a fork's
 * read-only ancestor context with its own rows. `null` for an ordinary transcript, where every
 * row belongs to the session being viewed.
 *
 * This is what makes a per-session fact — above all `seq`, which counts from each session's own
 * origin — answerable for a row in a mixed list.
 */
export type TranscriptForkMessageMetadataById = Readonly<Record<string, Pick<
    ForkAwareMessageMetadata,
    'originSessionId' | 'isReadOnlyContext' | 'visualContext'
>>>;

export type ChatListBottomNotice = {
    title: string;
    body: string;
};

export type TranscriptViewportChangeState = Readonly<{
    isPinned: boolean;
    /**
     * Distance metadata for observed viewports. Omitted (or non-finite) means
     * "position unknown": the emit carries pin/detach intent only, and the sync
     * boundary preserves the previously stored offset metadata instead of
     * treating the emit as a measured position.
     */
    offsetY?: number;
    shouldPersistViewport?: boolean;
    shouldRestoreViewport: boolean;
    anchor?: SessionViewportAnchorSnapshot | null;
}>;

export type PendingJumpSeqViewportPromotion = Readonly<{
    emitViewportChange: ((state: TranscriptViewportChangeState) => void) | undefined;
    seq: number;
    sessionId: string;
}>;

export type PromotedJumpSeqViewportProtection = Readonly<{
    promotedAtMs: number;
    seq: number;
    sessionId: string;
}>;

export type ChatListProps = Readonly<{
    session: Session;
    /** Exact Session-surface lifecycle identity supplied by a qualified route/host. */
    sessionSurfaceKey: string;
    approvalRequests?: readonly OpenApprovalArtifactForSession[];
    jumpToSeq?: number | null;
    jumpToSeqAtOrBefore?: boolean;
    jumpToMessageId?: string | null;
    followBottomIntentKey?: string | number | null;
    transcriptViewport?: SessionViewEmbeddedPresentation['transcriptViewport'];
    onJumpLanded?: (result: Extract<TranscriptJumpResult, { status: 'scrolled' | 'window-rendered' }>) => void;
    onFirstPaintRevealed?: () => void;
    onViewportChange?: (state: TranscriptViewportChangeState) => void;
    onEditPendingMessage?: PendingMessageEditHandler;
    isWarmKeepAliveInstance?: boolean;
    routeHydrationPending?: boolean;
}>;

export type ChatListInternalProps = Readonly<{
    metadata: Metadata | null;
    sessionId: string;
    /** Exact server supplied by the mounted Session host. */
    sessionServerId?: string | null;
    sessionSurfaceKey: string;
    sessionActive: boolean;
    sessionThinking: boolean;
    sessionWorking: boolean;
    groupingMode: string;
    forkedTranscriptEnabled: boolean;
    items: ChatTranscriptListItem[];
    /** Placed between rows after turn decomposition: the "New" divider and settled turns' duration lines. */
    transcriptMarkers: TranscriptMarkerInputs;
    /** The Session's started plan steps (`by_plan_step` grouping and the pinned step title); null without a plan. */
    planSteps?: TranscriptPlanSteps | null;
    maxTurnEntriesPerListItem: number;
    transcriptNavigationEntries: readonly TranscriptNavigationEntry[];
    onRailHistoryDemandChange: (active: boolean) => void;
    messagePins: readonly PersistedSessionMessagePinV1[];
    onToggleMessagePin: (pin: PersistedSessionMessagePinV1) => void;
    messagesById: Readonly<Record<string, Message>>;
    messageIdsOldestFirst: readonly string[];
    eventEmphasisByMessageId: TranscriptEventEmphasisByMessageId;
    hostWakeCountByMessageId: TranscriptHostWakeCountByMessageId;
    forkMessageMetadataById: TranscriptForkMessageMetadataById | null;
    committedMessagesCount: number;
    latestCommittedActivityKey: string | null;
    waitingPlan?: ReturnType<typeof useWaitingTranscriptPlan>;
    waitingPlanMessageId?: string | null;
    activeThinkingMessageId: string | null;
    rollbackActionsByMessageId: Readonly<Record<string, TranscriptRollbackAction>>;
    isLoaded: boolean;
    approvalRequests?: readonly OpenApprovalArtifactForSession[];
    interaction: TranscriptInteraction;
    jumpToSeq?: number | null;
    jumpToSeqAtOrBefore?: boolean;
    jumpToMessageId?: string | null;
    followBottomIntentKey?: string | number | null;
    transcriptViewport?: SessionViewEmbeddedPresentation['transcriptViewport'];
    onJumpLanded?: (result: Extract<TranscriptJumpResult, { status: 'scrolled' | 'window-rendered' }>) => void;
    onFirstPaintRevealed?: () => void;
    onViewportChange?: (state: TranscriptViewportChangeState) => void;
    onEditPendingMessage?: PendingMessageEditHandler;
    onDismissExternalSessionOperation: (actionRef: ExternalSessionOperationActionRef) => void;
    /** Renderer-local activity dismissal; it never mutates the plugin Resource. */
    onDismissPluginTranscriptActivity: (identityKey: string) => void;
    /** Canonical Session Action open path for an admitted Activity capability reference. */
    onOpenPluginTranscriptActivityAction: (
        action: Readonly<{ pluginId: string; localId: string }>,
    ) => void;
    onExternalSessionOperationActionResult: (
        presentation: ExternalSessionOperationSharedPresentationV1,
    ) => void;
    externalSessionOperationOwnerTarget: Readonly<{
        machineId: string;
        machineOnline: boolean;
        machineStatusKnown: boolean;
        serverId: string | null;
    }> | null;
    /**
     * Supplied only while the EXACT owner's operation status read has FAILED, so the
     * read-only fallback card can offer that owner one manual re-read. `null` for every
     * other reader and every other hydration status. The promise settles to `true` only
     * when the re-read succeeded and will replace the control; a settled attempt without
     * a replacement releases the row host's armed focus transition.
     */
    onCheckAgainExternalSessionOperation: (() => Promise<boolean>) | null;
    isWarmKeepAliveInstance?: boolean;
    routeHydrationPending?: boolean;
} & TranscriptSessionCommonProps>;
