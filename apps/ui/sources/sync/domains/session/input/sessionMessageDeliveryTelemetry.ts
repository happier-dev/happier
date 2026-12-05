import type { Session } from '@/sync/domains/state/storageTypes';
import { isSessionRuntimeRunning, projectUiSessionRuntimeAwareness } from '@/sync/domains/session/attention/runtimePresentation';
import {
    syncReliabilityTelemetry,
    type SyncReliabilityTelemetry,
} from '@/sync/runtime/syncReliabilityTelemetry';

import {
    DEFAULT_BUSY_STEER_SEND_POLICY,
    getPendingQueueSubmitSupportState,
    type BusySteerSendPolicy,
    type MessageSendMode,
} from '../control/submitMode';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';

export function recordSessionMessageDeliveryDecision(params: Readonly<{
    sessionId: string;
    session: Session | null;
    selectedMode: MessageSendMode;
    decisionReason?: string | null;
    configuredMode: MessageSendMode;
    busySteerSendPolicy?: BusySteerSendPolicy;
    explicitMode?: MessageSendMode;
    forceImmediate?: boolean;
    callerSurface?: string | null;
    localId?: string | null;
    nowMs?: number;
    startedAtMs: number;
    supportRefreshAttempted?: boolean;
    supportRefreshSucceeded?: boolean;
    telemetry?: SyncReliabilityTelemetry;
}>): void {
    const telemetry = params.telemetry ?? syncReliabilityTelemetry;
    const session = params.session;
    const runtimeStatus = projectUiSessionRuntimeAwareness({
        id: session?.id,
        serverId: session?.serverId,
        active: session?.active,
        activeAt: session?.activeAt,
        presence: session?.presence,
        thinking: session?.thinking,
        thinkingAt: session?.thinkingAt,
        optimisticThinkingAt: session?.optimisticThinkingAt ?? null,
        hasPendingUserMessages: (session?.pendingCount ?? 0) > 0,
        latestTurnStatus: session?.latestTurnStatus ?? null,
        latestTurnStatusObservedAt: session?.latestTurnStatusObservedAt ?? null,
        meaningfulActivityAt: session?.meaningfulActivityAt ?? null,
        lastRuntimeIssue: session?.lastRuntimeIssue ?? null,
        nowMs: params.nowMs ?? Date.now(),
    });
    const capabilities = session?.agentState?.capabilities;
    const requestedMode = params.explicitMode ?? params.configuredMode;
    const ownerMetadata = session ? readSessionOwnerMetadataView(session) : null;
    const cliVersion = typeof ownerMetadata?.version === 'string'
        ? ownerMetadata.version.trim()
        : '';

    telemetry.record('ui.sessionMessage.delivery.decision', {
        sessionId: params.sessionId,
        callerSurface: params.callerSurface?.trim() || 'unknown',
        requestedLocalId: typeof params.localId === 'string' && params.localId.trim().length > 0
            ? params.localId
            : null,
        startedAtMs: params.startedAtMs,
        mode: params.selectedMode,
        decisionReason: params.decisionReason?.trim() || 'unknown',
        configuredMode: params.configuredMode,
        explicitMode: params.explicitMode ?? 'none',
        busySteerSendPolicy: params.busySteerSendPolicy ?? DEFAULT_BUSY_STEER_SEND_POLICY,
        forceImmediate: params.forceImmediate === true,
        pendingRequested: requestedMode === 'server_pending',
        pendingSupportState: getPendingQueueSubmitSupportState(session),
        supportRefreshAttempted: params.supportRefreshAttempted === true,
        supportRefreshSucceeded: params.supportRefreshSucceeded === true,
        pendingVersionPresent: typeof session?.pendingVersion === 'number',
        cliVersion: cliVersion || 'unknown',
        active: session?.active === true,
        presence: String(session?.presence ?? 'unknown'),
        busy: runtimeStatus.working === true,
        agentReady: session ? isSessionRuntimeRunning(session) : false,
        controlledByUser: session?.agentState?.controlledByUser === true,
        inFlightSteerSupported: (capabilities?.inFlightSteerSupported ?? capabilities?.inFlightSteer) === true,
        inFlightSteerAvailable: (capabilities?.inFlightSteerAvailable ?? capabilities?.inFlightSteer) === true,
    });
}
