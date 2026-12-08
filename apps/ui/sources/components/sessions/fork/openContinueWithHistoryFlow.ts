import type { SessionForkSupportSource } from '@/sync/domains/sessionFork/forkUiSupport';
import { resolveHappierReplayConfig } from '@/sync/domains/session/resume/happierReplayPrompt';
import type { SessionForkReplaySettingsSource } from '@/sync/domains/sessionFork/resolveSessionForkReplayOptions';
import { readMachineTargetForSession } from '@/sync/ops/sessionMachineTarget';
import { resolveServerIdForSessionIdFromLocalCache } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerIdForSessionIdFromLocalCache';

import {
    openSessionForkStrategyFlow,
    type OpenSessionForkStrategyFlowParams,
} from './openSessionForkStrategyFlow';

export type OpenContinueWithHistoryFlowParams = Readonly<{
    sessionId: string;
    forkSupportSource: SessionForkSupportSource | null | undefined;
    settings: SessionForkReplaySettingsSource;
    executionRunsEnabled: boolean;
    agentSwitchingEnabled: boolean;
    navigateToSession: OpenSessionForkStrategyFlowParams['navigateToSession'];
    navigateToNewSession: OpenSessionForkStrategyFlowParams['navigateToNewSession'];
}>;

/**
 * Whether Continue with history may be offered where the reader has not already asked for it (a failed
 * resume). It is the Replay resume setting, which promises not to offer replay-based resume when off.
 */
export function isContinueWithHistoryEnabled(settings: SessionForkReplaySettingsSource): boolean {
    return resolveHappierReplayConfig(settings).enabled;
}

/**
 * The one "Continue with history" action: the Agent's own conversation is gone but the transcript is
 * not, so continue from the latest message through the Replay fork. The transcript notice and the
 * failed-resume prompt both land here, so the label always means the same flow, the same Replay
 * setting and the same machine. The caller's tap (or confirmation) is the reader's choice of Replay,
 * so the strategy modal starts it on open and owns its progress; with Replay off it explains why.
 *
 * Returns the modal id, or `null` when this Session offers no fork route at all.
 */
export function openContinueWithHistoryFlow(params: OpenContinueWithHistoryFlowParams): string | null {
    const source = params.forkSupportSource;
    const serverId = resolveServerIdForSessionIdFromLocalCache(params.sessionId) ?? null;
    return openSessionForkStrategyFlow({
        sessionId: params.sessionId,
        forkSupportSource: source,
        serverId,
        machineId: readMachineTargetForSession(params.sessionId)?.machineId ?? source?.metadata?.machineId ?? null,
        forkPoint: { type: 'latest' },
        settings: params.settings,
        replayEnabled: isContinueWithHistoryEnabled(params.settings),
        executionRunsEnabled: params.executionRunsEnabled,
        agentSwitchingEnabled: params.agentSwitchingEnabled,
        initialRoute: 'replay',
        navigateToSession: (childSessionId, options) => params.navigateToSession(childSessionId, {
            serverId: options?.serverId ?? serverId ?? undefined,
        }),
        navigateToNewSession: params.navigateToNewSession,
    });
}
