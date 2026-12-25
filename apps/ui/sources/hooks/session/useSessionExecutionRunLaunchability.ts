import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';
import * as React from 'react';

import { useResumeCapabilityOptions } from '@/agents/hooks/useResumeCapabilityOptions';
import { canResumeSessionWithOptions } from '@/agents/runtime/resumeCapabilities';
import { useSessionMachineReachability } from '@/components/sessions/model/useSessionMachineReachability';
import { useSessionStartMachineTarget } from '@/components/sessions/model/useSessionStartMachineTarget';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useExecutionRunsBackendsForSession } from '@/hooks/server/useExecutionRunsBackendsForSession';
import { useSessionExecutionRunsSupported } from '@/hooks/server/useSessionExecutionRunsSupported';
import { useSessionExternalSessionRuntime } from '@/components/sessions/model/useSessionExternalSessionRuntime';
import { canLaunchExecutionRunsForSession } from '@/sync/domains/executionRuns/canLaunchExecutionRunsForSession';
import type { ExecutionRunBackendCapabilityMap } from '@/sync/domains/executionRuns/resolveExecutionRunAvailableBackends';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { usePreferredServerIdForSession } from '@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession';
import type { Session } from '@/sync/domains/state/storageTypes';
import { getStorage, useSettingsSelector } from '@/sync/domains/state/storage';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { isSessionAccessRecipient } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

/**
 * Why the launcher is hidden, in the same order the launcher decision checks it. Surfaces say this
 * instead of silently hiding the way to start an agent (agents lab ST "Can't start here").
 */
export type SessionExecutionRunLaunchUnavailableReason =
    | 'notEnabled'
    | 'sharedSession'
    | 'machineOffline'
    | 'sessionInactive'
    | 'externalRunnerInactive';

/** The person's words for why agents can't start from this Session, except an offline Machine, which callers name. */
export const SESSION_EXECUTION_RUN_LAUNCH_UNAVAILABLE_KEYS = {
    notEnabled: 'sessionAgentActivity.roster.unavailable.notEnabled',
    sharedSession: 'sessionAgentActivity.roster.unavailable.sharedSession',
    sessionInactive: 'sessionAgentActivity.roster.unavailable.sessionInactive',
    externalRunnerInactive: 'sessionAgentActivity.roster.unavailable.externalRunnerInactive',
} as const;

export type UseSessionExecutionRunLaunchabilityResult = Readonly<{
    canLaunchExecutionRuns: boolean;
    canShowExecutionRunLauncher: boolean;
    /** The computer sleeps and this App never read its Agents: a Run may start, and the computer checks it. */
    startsUnreadMachine: boolean;
    /** `null` exactly when `canShowExecutionRunLauncher` is true. */
    launchUnavailableReason: SessionExecutionRunLaunchUnavailableReason | null;
    executionRunsBackends: ExecutionRunBackendCapabilityMap;
    executionRunsSupported: boolean;
    sessionServerId: string | null;
}>;

export function useSessionExecutionRunLaunchability(
    sessionId: string,
    session: Session | null | undefined,
    explicitServerId?: string | null,
    options?: Readonly<{ observeRunHistory?: boolean }>,
): UseSessionExecutionRunLaunchabilityResult {
    const normalizedExplicitServerId = typeof explicitServerId === 'string' && explicitServerId.trim().length > 0
        ? explicitServerId.trim()
        : null;
    const preferredServerId = usePreferredServerIdForSession({
        serverId: normalizedExplicitServerId ?? session?.serverId,
        sessionId,
    });
    const sessionTargetServerId = preferredServerId;
    const scopedSession = normalizedExplicitServerId && session?.serverId
        && !areServerProfileIdentifiersEquivalent(session.serverId, sessionTargetServerId)
        ? null
        : session;
    // Only backend enablement affects this inactive Session's resume settings.
    // Active launchers do not need a settings subscription for resume admission.
    const resumeSettings = useSettingsSelector(React.useCallback(
        (settings) => scopedSession?.active === false ? { backendEnabledByTargetKey: settings.backendEnabledByTargetKey } : null,
        [scopedSession?.active],
    ), ['backendEnabledByTargetKey']);
    const executionRunsEnabled = useFeatureEnabled(
        'execution.runs',
        sessionTargetServerId ? { scopeKind: 'spawn', serverId: sessionTargetServerId } : undefined,
    );
    const executionRunsSupported = useSessionExecutionRunsSupported(sessionId, sessionTargetServerId, options);
    const executionRunsBackends = useExecutionRunsBackendsForSession(sessionId, sessionTargetServerId);
    const { machineReachable, machineReachability } = useSessionMachineReachability(sessionId, sessionTargetServerId);
    const { target: machineTarget, startsAsleepMachine } = useSessionStartMachineTarget(sessionId, sessionTargetServerId);
    const ownerMetadata = scopedSession ? readSessionOwnerMetadataView(scopedSession) : null;
    const externalSessionRuntime = useSessionExternalSessionRuntime({
        sessionId,
        metadata: ownerMetadata,
        serverId: sessionTargetServerId,
    });
    // A Session whose Agent identity cannot be read must not borrow the default
    // Agent's resume capabilities; the hook already treats a null id as "no
    // current declaration" and fails the launcher closed.
    const agentId = React.useMemo(
        () => resolveAgentIdFromSessionMetadata(ownerMetadata),
        [ownerMetadata],
    );
    const { resumeCapabilityOptions } = useResumeCapabilityOptions({
        agentId,
        machineId: machineTarget?.machineId ?? resolveSessionMachineId(ownerMetadata),
        serverId: sessionTargetServerId,
        settings: resumeSettings ?? getStorage().getState().settings,
        enabled: scopedSession?.active === false,
    });
    // A Run spends the Session Account's sign-in, which sharing does not lend; the Home refuses the start.
    const sharedWithViewer = isSessionAccessRecipient(scopedSession?.access, scopedSession?.accessLevel);
    const allowWhileInactive = React.useMemo(() => {
        if (scopedSession?.active !== false) return false;
        if (!machineReachable && !startsAsleepMachine) return false;
        return canResumeSessionWithOptions(ownerMetadata, resumeCapabilityOptions);
    }, [machineReachable, ownerMetadata, resumeCapabilityOptions, scopedSession?.active, startsAsleepMachine]);

    const launchUnavailableReason = React.useMemo((): SessionExecutionRunLaunchUnavailableReason | null => {
        if (executionRunsEnabled !== true) {
            return 'notEnabled';
        }
        if (sharedWithViewer) return 'sharedSession';
        if (scopedSession?.active === false && allowWhileInactive !== true) {
            // An inactive Session starts agents by resuming, which needs its Machine. Presence not answered yet is not offline.
            return machineReachability === 'unreachable' ? 'machineOffline' : 'sessionInactive';
        }
        if (externalSessionRuntime.takeoverRequired && externalSessionRuntime.status?.runnerActive !== true) {
            return 'externalRunnerInactive';
        }
        return null;
    }, [
        allowWhileInactive,
        externalSessionRuntime.takeoverRequired,
        externalSessionRuntime.status?.runnerActive,
        executionRunsEnabled,
        machineReachability,
        scopedSession?.active,
        sharedWithViewer,
    ]);
    const canShowExecutionRunLauncher = launchUnavailableReason === null;

    const canLaunchExecutionRuns = React.useMemo(() => canLaunchExecutionRunsForSession({
        session: scopedSession,
        executionRunsSupported,
        executionRunsBackends,
        allowWhileInactive,
        takeoverRequired: externalSessionRuntime.takeoverRequired,
        externalSessionRunnerActive: externalSessionRuntime.status?.runnerActive,
    }), [
        allowWhileInactive,
        externalSessionRuntime.takeoverRequired,
        externalSessionRuntime.status?.runnerActive,
        executionRunsBackends,
        executionRunsSupported,
        scopedSession,
    ]);

    return {
        canLaunchExecutionRuns,
        canShowExecutionRunLauncher,
        startsUnreadMachine: canShowExecutionRunLauncher && startsAsleepMachine && !executionRunsBackends,
        launchUnavailableReason,
        executionRunsBackends,
        executionRunsSupported,
        sessionServerId: sessionTargetServerId,
    };
}
