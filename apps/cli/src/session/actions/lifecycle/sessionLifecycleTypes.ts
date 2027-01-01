import type {
    SpawnSessionOptions,
    SpawnSessionResult,
} from '@/session/shared/spawnSessionContract';
import type { runReplaySummaryForDialog } from '@/session/replay/summary/runReplaySummaryForDialog';
import type { BackendExecutionSurfaces } from '@/agent/runtime/registry/engineRegistry';
import type { StopSessionResult } from '@/daemon/sessions/stopSessionContract';
import type { StopSessionOptions } from '@/daemon/sessions/stopSession';
import type { awaitTrackedRunnerAgentSessionOpen } from '@/daemon/agentRuntime/runnerAgentSessionOpenAttestation';
import type { RpcHandlerContext } from '@/api/rpc/types';

export type SessionLifecycleActionHandler<Result = unknown> = (
    rawParams: unknown,
    context?: Readonly<{ signal?: AbortSignal }> & Pick<SpawnSessionOptions, 'creationAuthorization' | 'callerInputConstraints' | 'multiProviderPoolLaunchAdmission' | 'agentAccountSettings'>
        & Pick<RpcHandlerContext, 'machineAdmission' | 'verifyMachineAdmissionCurrent' | 'requesterSessionBootstrap' | 'requesterSessionRuntimeContext' | 'admittedStopSessionId' | 'beforeSessionRunnerLaunch' | 'localActionContext'
            | 'callerInputAuthorization' | 'originalActionEnvelope' | 'callerAuthority' | 'sessionActionOrigin'>,
) => Promise<Result>;

export type SessionLifecycleMachineHandlers = Readonly<{
    spawnSession: (options: SpawnSessionOptions, admissionSignal?: AbortSignal) => Promise<SpawnSessionResult>;
    stopSession: (sessionId: string, options?: StopSessionOptions) => Promise<StopSessionResult | boolean>;
}>;

export type SessionLifecycleMachineDeps = Readonly<{
    currentMachineId?: string;
    runReplaySummaryForDialog?: typeof runReplaySummaryForDialog;
    resolveExecutionSurfaces?: (
        backendId?: string | null,
    ) => Promise<BackendExecutionSurfaces>;
    awaitAgentSessionOpen?: (input: Readonly<{
        sessionId: string;
        timeoutMs?: number | null;
        signal?: AbortSignal;
    }>) => ReturnType<typeof awaitTrackedRunnerAgentSessionOpen>;
}>;
