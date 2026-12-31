import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';
import type { TranscriptToolCalls } from '@happier-dev/protocol/sessions/metadata/transcriptToolCalls';

import { useCurrentProjectedAgentCapabilities } from '@/agents/hooks/useCurrentProjectedAgentCapabilities';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { usePreferredServerIdForSession } from '@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession';
import { useSessionDebugInformationEnabled } from '@/sync/runtime/useSessionDebugInformationEnabled';
import type { Message } from "@happier-dev/session-core/messages";
import { resolveMessageRouteIdForDisplay } from "@happier-dev/session-core/messages";
import type { FollowDeliveryProjectionV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowDeliveryProjectionV1';
import { indexFollowDeliveryByLocalId, indexFollowWorkerCardsByInputLocalId } from './events/followWorkerCardDelivery';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useSessionTranscriptSource } from './source/SessionTranscriptSourceContext';
import type { Settings } from '@/sync/domains/settings/settings';
import type { SessionForkSupportSource } from '@/sync/domains/sessionFork/forkUiSupport';
import { useSessionReachableMachineTarget } from '@/components/sessions/model/useSessionMachineReachability';
import { useSessionForksByRecap } from '@/components/sessions/fork/useSessionForksByRecap';
import type { CurrentProjectedAgentCapabilities } from '@/agents/backendCatalog/currentAgentCapabilities';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { TranscriptInteraction } from '@/utils/sessions/deriveTranscriptInteraction';
import { toolCallHasOpenApproval } from '@/components/tools/shell/views/toolApprovalPromptMatching';
import type { OpenApprovalArtifactForSession } from '@/sync/domains/artifacts/approvalArtifacts';
import type { ToolViewDisplaySettings } from '@/components/tools/shell/views/toolViewDisplaySettings';
import type { ReducerState } from "@happier-dev/session-core/reducer";
import {
    useSetting,
} from '@/sync/domains/state/storage';
import { useTranscriptDensity, useTranscriptSetting } from '@/components/sessions/transcript/density/useTranscriptDensity';
import type { TranscriptDensity } from '@/sync/domains/settings/transcriptDensity';

export type TranscriptSessionCommonSettings = Pick<Settings,
    | 'sessionReplayEnabled'
    | 'sessionReplayMaxSeedChars'
    | 'sessionReplayStrategy'
    | 'sessionReplaySummaryRunnerV1'
    | 'sessionThinkingDisplayMode'
    | 'sessionThinkingInlineChrome'
    | 'sessionThinkingInlinePresentation'
    | 'toolViewTimelineChromeMode'
    | 'transcriptMessageTimestampDisplayMode'
    | 'transcriptMessageSelectionEnabled'
    | 'transcriptMessageCopyActionEnabled'
    | 'transcriptMessageForkActionEnabled'
    | 'transcriptMessageRollbackActionEnabled'
    | 'transcriptMessagePinActionEnabled'
    | 'transcriptMessageSavePromptActionEnabled'
    | 'transcriptMessageMakeRepeatableActionEnabled'
    | 'transcriptMessagePluginActionsEnabled'
    | 'transcriptMessageSendToSessionEnabled'
    | 'transcriptStreamingMarkdownRenderingEnabled'
    | 'transcriptStreamingPartialOutputEnabled'
    | 'transcriptStreamingSettleDelayMs'
    | 'transcriptStreamingSmoothingEnabled'
    | 'transcriptHideSuggestedRepliesAfterReply'
    | 'transcriptToolCallsCollapsedPreviewCount'
    | 'transcriptToolCallsGroupShowBackground'
>;

export type TranscriptMessageDisplayCommon = Pick<TranscriptSessionCommonSettings,
    | 'sessionThinkingDisplayMode'
    | 'sessionThinkingInlineChrome'
    | 'sessionThinkingInlinePresentation'
    | 'transcriptMessageTimestampDisplayMode'
    | 'transcriptMessageSelectionEnabled'
    | 'transcriptMessageCopyActionEnabled'
    | 'transcriptMessageForkActionEnabled'
    | 'transcriptMessageRollbackActionEnabled'
    | 'transcriptMessagePinActionEnabled'
    | 'transcriptMessageSavePromptActionEnabled'
    | 'transcriptMessageMakeRepeatableActionEnabled'
    | 'transcriptMessagePluginActionsEnabled'
    | 'transcriptMessageSendToSessionEnabled'
    | 'transcriptStreamingMarkdownRenderingEnabled'
    | 'transcriptStreamingPartialOutputEnabled'
    | 'transcriptStreamingSettleDelayMs'
    | 'transcriptStreamingSmoothingEnabled'
    | 'transcriptHideSuggestedRepliesAfterReply'
> & Readonly<{
    /** This device's transcript density (`density/useTranscriptDensity.ts`); absent reads as Full. */
    transcriptDensity?: TranscriptDensity;
    workspacePath: string | null;
    /**
     * Carried as a prop so the transcript list resolves it once for every row it hoists common
     * props to. Rows that fall back to the standalone `MessageView` wrapper resolve this hook set
     * themselves, as they already do for every other setting here.
     */
    debugInformationEnabled: boolean;
    accountActorViewerScope?: ServerAccountScope | null;
    hasOtherNamedCollaborator?: boolean;
    ownerAccountId?: string;
}>;

export type TranscriptForkCommon = Pick<TranscriptSessionCommonSettings,
    | 'sessionReplayEnabled'
    | 'sessionReplayMaxSeedChars'
    | 'sessionReplayStrategy'
    | 'sessionReplaySummaryRunnerV1'
> & Readonly<{
    executionRunsEnabled: boolean;
    /**
     * `sessions.agentSwitching` for THIS Session's server, resolved once for the
     * whole transcript rather than per row. Source-context continuation is
     * reachable from a message's fork launcher, so the row needs the same
     * decision the in-Session picker uses.
     */
    agentSwitchingEnabled: boolean;
    sessionForkSupportSource: SessionForkSupportSource | null;
    byRecap?: boolean;
    firstUserSequence?: number;
    /** Exact current declaration used by all transcript fork affordances. */
    currentAgentCapabilities?: CurrentProjectedAgentCapabilities | null;
}>;

export function deriveTranscriptForkCommonForInteraction(
    forkCommon: TranscriptForkCommon,
    interaction: TranscriptInteraction | null | undefined,
): TranscriptForkCommon {
    if (interaction?.canFork === true || forkCommon.sessionForkSupportSource == null) return forkCommon;
    return { ...forkCommon, sessionForkSupportSource: null };
}

export type TranscriptToolChromeCommon = Pick<TranscriptSessionCommonSettings,
    | 'toolViewTimelineChromeMode'
    | 'transcriptToolCallsCollapsedPreviewCount'
    | 'transcriptToolCallsGroupShowBackground'
> & Readonly<{
    /** Exact Home identity carried once by the mounted transcript host. */
    serverId?: string | null;
    /** Resolved once at the transcript root, including the private Session override. */
    showToolCalls?: boolean;
    toolCalls?: TranscriptToolCalls;
    /**
     * Tool display settings given as values instead of read from the store. Only surfaces that show
     * sample rows outside a session (settings previews) set it; the transcript host never does.
     */
    toolDisplaySettings?: ToolViewDisplaySettings;
}>;

/**
 * Session-wide facts every row shares. It deliberately holds no message map: a tool row's route is a
 * function of its own (live) message plus the reducer's id index, so publishing the transcript's tool
 * map here re-rendered every mounted row on every tool start, progress and result.
 */
export type TranscriptToolRouteCommon = Readonly<{
    followDeliveryByLocalId?: ReadonlyMap<string, FollowDeliveryProjectionV1 | null>;
    followWorkerCardsByInputLocalId?: ReadonlyMap<string, string>;
    reducerState: ReducerState | null;
}>;

/** A grouped tool row already resolved its route before the memoized row boundary. */
export type TranscriptMessageRouteCommon = TranscriptToolRouteCommon | Readonly<{
    messageRouteId: string;
    followDeliveryByLocalId?: never;
    followWorkerCardsByInputLocalId?: never;
}>;

export type TranscriptSessionCommon = Readonly<{
    fork: TranscriptForkCommon;
    messageDisplay: TranscriptMessageDisplayCommon;
    toolChrome: TranscriptToolChromeCommon;
    toolRoute: TranscriptToolRouteCommon;
}>;

export type TranscriptSessionCommonProps = Readonly<{
    forkCommon: TranscriptForkCommon;
    messageDisplayCommon: TranscriptMessageDisplayCommon;
    toolChromeCommon: TranscriptToolChromeCommon;
    toolRouteCommon: TranscriptToolRouteCommon;
}>;

/** The displayed route of a tool row, from the row's own message and the shared reducer index. */
export function resolveTranscriptToolRouteMessageId(
    message: Message,
    toolRoute: Pick<TranscriptToolRouteCommon, 'reducerState'>,
): string {
    return resolveMessageRouteIdForDisplay({
        message,
        messagesById: { [message.id]: message },
        reducerState: toolRoute.reducerState,
    });
}

export function usePendingTranscriptToolApproval(params: Readonly<{
    requests?: readonly OpenApprovalArtifactForSession[];
    sessionId: string;
    toolCalls?: TranscriptToolCalls;
    reducerState: ReducerState | null;
    forkMessages?: Readonly<Record<string, { originSessionId: string }>> | null;
}>): ((message: Message) => boolean) | undefined {
    const { requests, sessionId, toolCalls, reducerState, forkMessages } = params;
    return React.useMemo(() => {
        if (toolCalls !== 'hidden' || !requests?.some(({ approval }) => approval.status === 'open')) return undefined;
        return (message: Message) => message.kind === 'tool-call' && toolCallHasOpenApproval({
            requests,
            sessionId: forkMessages?.[message.id]?.originSessionId ?? sessionId,
            messageId: resolveTranscriptToolRouteMessageId(message, { reducerState }),
            tool: message.tool,
        });
    }, [requests, sessionId, toolCalls, reducerState, forkMessages]);
}

export function hasTranscriptSessionCommonProps(
    props: Partial<TranscriptSessionCommonProps>,
): props is TranscriptSessionCommonProps {
    return props.forkCommon != null
        && props.messageDisplayCommon != null
        && props.toolChromeCommon != null
        && props.toolRouteCommon != null;
}

export function useTranscriptSessionCommon(): TranscriptSessionCommon {
    const source = useSessionTranscriptSource();
    const sessionId = source.sessionId;
    const sessionServerId = source.serverId;
    // The exact Home identity the mounted transcript host resolved for this
    // Session. It is carried once per host (not re-resolved per row or per
    // callback) so every in-Session jump/link targets the same Home the
    // transcript is rendering. Absent only when the host itself has no Home
    // binding (legacy local state); no active-Home fallback is applied here.
    const exactSessionServerId = sessionServerId ?? null;
    // One exact-Home authorship owner, shared with the pending/discarded queue.
    const authorship = source.useAuthorship();
    const accountActorViewerScope = authorship.viewerScope;
    const sessionForkSupportSource = source.useForkSupportSource();
    const firstUserSequence = source.useInitialUserMessage?.(sessionForkSupportSource != null)?.seq;
    const workspacePath = source.useWorkspacePath();
    const sourceMessagesById = source.useMessagesById({ textUpdates: false });
    const deliveryMessagesById = React.useMemo(() => {
        const deliveries: Record<string, Message> = {};
        for (const [id, message] of Object.entries(sourceMessagesById)) {
            if (message.localId && message.followDeliveryProjection
                || message.kind === 'agent-event' && message.event.type === 'worker-update' && message.event.followInputLocalId) {
                deliveries[id] = message;
            }
        }
        return deliveries;
    }, [sourceMessagesById]);
    // Delivery evidence changes far less often than transcript rows. Keep the
    // shared row props stable when unrelated messages stream in.
    const followDeliveryMessagesById = useShallow((messages: Readonly<Record<string, Message>>) => messages)(deliveryMessagesById);
    const followDeliveryByLocalId = React.useMemo(
        () => indexFollowDeliveryByLocalId(followDeliveryMessagesById), [followDeliveryMessagesById]);
    const followWorkerCardsByInputLocalId = React.useMemo(
        () => indexFollowWorkerCardsByInputLocalId(followDeliveryMessagesById), [followDeliveryMessagesById]);
    const reducerState = source.useReducerState({ textUpdates: false });
    // The server the fork launchers spawn the child on, resolved through the one
    // owner they already use, so the decision below is scoped to that exact
    // server rather than to whatever the sidebar happens to have selected.
    const forkSpawnServerId = usePreferredServerIdForSession({
        serverId: sessionServerId ?? sessionForkSupportSource?.serverId,
        sessionId,
    }, source.kind === 'app');
    const executionRunsEnabled = useFeatureEnabled('execution.runs', forkSpawnServerId
        ? { scopeKind: 'spawn', serverId: forkSpawnServerId }
        : undefined);
    const forkOwnerMetadata = React.useMemo(
        () => sessionForkSupportSource ? readSessionOwnerMetadataView(sessionForkSupportSource) : null,
        [sessionForkSupportSource],
    );
    const reachableForkTarget = useSessionReachableMachineTarget(
        source.kind === 'app' && sessionForkSupportSource ? sessionId : '',
        forkSpawnServerId,
    );
    const forkMachineId = reachableForkTarget?.machineId ?? forkOwnerMetadata?.machineId ?? null;
    const byRecap = useSessionForksByRecap(sessionForkSupportSource, forkSpawnServerId, forkMachineId);
    const forkAgentId = resolveAgentIdFromSessionMetadata(forkOwnerMetadata);
    const currentAgentCapabilities = useCurrentProjectedAgentCapabilities({
        agentId: forkAgentId,
        machineId: forkMachineId,
        serverId: forkSpawnServerId,
        enabled: forkAgentId !== null,
    });
    const agentSwitchingEnabled = useFeatureEnabled('sessions.agentSwitching', {
        scopeKind: 'spawn',
        serverId: forkSpawnServerId,
    });
    const debugInformationEnabled = useSessionDebugInformationEnabled();

    const sessionReplayEnabled = useSetting('sessionReplayEnabled');
    const sessionReplayMaxSeedChars = useSetting('sessionReplayMaxSeedChars');
    const sessionReplayStrategy = useSetting('sessionReplayStrategy');
    const sessionReplaySummaryRunnerV1 = useSetting('sessionReplaySummaryRunnerV1');
    const sessionThinkingDisplayMode = useTranscriptSetting('sessionThinkingDisplayMode');
    const sessionThinkingInlineChrome = useSetting('sessionThinkingInlineChrome');
    const sessionThinkingInlinePresentation = useTranscriptSetting('sessionThinkingInlinePresentation');
    const toolViewTimelineChromeMode = useSetting('toolViewTimelineChromeMode');
    const transcriptMessageTimestampDisplayMode = useSetting('transcriptMessageTimestampDisplayMode');
    const transcriptMessageSelectionEnabled = useSetting('transcriptMessageSelectionEnabled');
    const transcriptMessageCopyActionEnabled = useSetting('transcriptMessageCopyActionEnabled');
    const transcriptMessageForkActionEnabled = useSetting('transcriptMessageForkActionEnabled');
    const transcriptMessageRollbackActionEnabled = useSetting('transcriptMessageRollbackActionEnabled');
    const transcriptMessagePinActionEnabled = useSetting('transcriptMessagePinActionEnabled');
    const transcriptMessageSavePromptActionEnabled = useSetting('transcriptMessageSavePromptActionEnabled');
    const transcriptMessageMakeRepeatableActionEnabled = useSetting('transcriptMessageMakeRepeatableActionEnabled');
    const transcriptMessagePluginActionsEnabled = useSetting('transcriptMessagePluginActionsEnabled');
    const transcriptMessageSendToSessionEnabled = useSetting('transcriptMessageSendToSessionEnabled');
    const transcriptStreamingMarkdownRenderingEnabled = useSetting('transcriptStreamingMarkdownRenderingEnabled');
    const transcriptStreamingPartialOutputEnabled = useSetting('transcriptStreamingPartialOutputEnabled');
    const transcriptStreamingSettleDelayMs = TRANSCRIPT_STREAMING_SETTLE_DELAY_MS;
    const transcriptStreamingSmoothingEnabled = useSetting('transcriptStreamingSmoothingEnabled');
    const transcriptHideSuggestedRepliesAfterReply = useSetting('transcriptHideSuggestedRepliesAfterReply');
    const transcriptToolCallsCollapsedPreviewCount = useTranscriptSetting('transcriptToolCallsCollapsedPreviewCount');
    const transcriptDensity = useTranscriptDensity();
    const transcriptToolCallsGroupShowBackground = useSetting('transcriptToolCallsGroupShowBackground');

    const fork = React.useMemo<TranscriptForkCommon>(() => ({
        agentSwitchingEnabled,
        byRecap,
        executionRunsEnabled,
        currentAgentCapabilities,
        sessionForkSupportSource,
        firstUserSequence,
        sessionReplayEnabled,
        sessionReplayMaxSeedChars,
        sessionReplayStrategy,
        sessionReplaySummaryRunnerV1,
    }), [
        agentSwitchingEnabled,
        byRecap,
        executionRunsEnabled,
        currentAgentCapabilities,
        sessionForkSupportSource,
        firstUserSequence,
        sessionReplayEnabled,
        sessionReplayMaxSeedChars,
        sessionReplayStrategy,
        sessionReplaySummaryRunnerV1,
    ]);

    const messageDisplay = React.useMemo<TranscriptMessageDisplayCommon>(() => ({
        accountActorViewerScope,
        hasOtherNamedCollaborator: authorship.hasOtherNamedCollaborator,
        ownerAccountId: authorship.ownerAccountId,
        debugInformationEnabled,
        sessionThinkingDisplayMode,
        sessionThinkingInlineChrome,
        sessionThinkingInlinePresentation,
        transcriptMessageTimestampDisplayMode,
        transcriptMessageSelectionEnabled,
        transcriptMessageCopyActionEnabled,
        transcriptMessageForkActionEnabled,
        transcriptMessageRollbackActionEnabled,
        transcriptMessagePinActionEnabled,
        transcriptMessageSavePromptActionEnabled,
        transcriptMessageMakeRepeatableActionEnabled,
        transcriptMessagePluginActionsEnabled,
        transcriptMessageSendToSessionEnabled,
        transcriptStreamingMarkdownRenderingEnabled,
        transcriptStreamingPartialOutputEnabled,
        transcriptStreamingSettleDelayMs,
        transcriptStreamingSmoothingEnabled,
        transcriptHideSuggestedRepliesAfterReply,
        transcriptDensity,
        workspacePath,
    }), [
        accountActorViewerScope,
        authorship.hasOtherNamedCollaborator,
        authorship.ownerAccountId,
        sessionThinkingDisplayMode,
        sessionThinkingInlineChrome,
        sessionThinkingInlinePresentation,
        transcriptMessageTimestampDisplayMode,
        transcriptMessageSelectionEnabled,
        transcriptMessageCopyActionEnabled,
        transcriptMessageForkActionEnabled,
        transcriptMessageRollbackActionEnabled,
        transcriptMessagePinActionEnabled,
        transcriptMessageSavePromptActionEnabled,
        transcriptMessageMakeRepeatableActionEnabled,
        transcriptMessagePluginActionsEnabled,
        transcriptMessageSendToSessionEnabled,
        transcriptStreamingMarkdownRenderingEnabled,
        transcriptStreamingPartialOutputEnabled,
        transcriptStreamingSettleDelayMs,
        transcriptStreamingSmoothingEnabled,
        transcriptHideSuggestedRepliesAfterReply,
        transcriptDensity,
        debugInformationEnabled,
        workspacePath,
    ]);

    const toolChrome = React.useMemo<TranscriptToolChromeCommon>(() => ({
        serverId: exactSessionServerId,
        toolViewTimelineChromeMode,
        transcriptToolCallsCollapsedPreviewCount,
        transcriptToolCallsGroupShowBackground,
    }), [
        exactSessionServerId,
        toolViewTimelineChromeMode,
        transcriptToolCallsCollapsedPreviewCount,
        transcriptToolCallsGroupShowBackground,
    ]);

    const toolRoute = React.useMemo<TranscriptToolRouteCommon>(() => ({
        followDeliveryByLocalId,
        followWorkerCardsByInputLocalId,
        reducerState,
    }), [followDeliveryByLocalId, followWorkerCardsByInputLocalId, reducerState]);

    return React.useMemo<TranscriptSessionCommon>(() => ({
        fork,
        messageDisplay,
        toolChrome,
        toolRoute,
    }), [fork, messageDisplay, toolChrome, toolRoute]);
}

export const TRANSCRIPT_STREAMING_SETTLE_DELAY_MS = 250;
