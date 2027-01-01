import type { resolveMachineAgentExecutionPlacementV1 } from '@happier-dev/protocol/machines/agentIsolationV1';
import { projectSessionRunnerLaunchAdmissionFailure, type SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import type { PreparedRequesterNativeIdentity } from '../agentIsolation/prepareNativeOperation';
import { type AgentIsolationMemberNativeIdentity } from '../agentIsolation/agentIsolationNativeIdentity';
import { projectAgentIsolationLaunchRefusal } from '../agentIsolation/agentIsolationLaunchRefusal';
import type { RequesterWorkAttributionV1 } from '../lifecycle/requesterWorkAttribution';
import type { ManagedSessionDirectoryPayloadPlacement } from '@/session/creation/managedSessionDirectories';
import { canonicalAbsolutePathsEqual, isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';

type PrepareAgentIsolationMemberInput = Readonly<{
    requesterWorkAttributionV1?: RequesterWorkAttributionV1;
    signal?: AbortSignal;
}>;

export type ResolvedAgentIsolationMemberPlacement = Readonly<{
    placement: ReturnType<typeof resolveMachineAgentExecutionPlacementV1>;
    prepare(): Promise<PreparedRequesterNativeIdentity | undefined>;
}>;

/** Undefined is ordinary daemon placement; native refusals reject. */
export type PrepareAgentIsolationMember =
    ((input: PrepareAgentIsolationMemberInput) => Promise<PreparedRequesterNativeIdentity | undefined>)
    & Readonly<{
        /** Session start can schedule reads using the resolved placement before running native preparation. */
        resolvePlacement?(input: PrepareAgentIsolationMemberInput): Promise<ResolvedAgentIsolationMemberPlacement>;
    }>;

export type PreparedDaemonAgentIsolationIdentity = Readonly<{
    requesterNativeIdentity?: PreparedRequesterNativeIdentity;
    memberIdentity?: AgentIsolationMemberNativeIdentity;
    nativeIdentity?: Pick<AgentIsolationMemberNativeIdentity, 'agentUid' | 'agentGid' | 'home'>;
    payloadPlacement?: ManagedSessionDirectoryPayloadPlacement;
}>;

/** Select once before allocating a cwd, then retain this result for native materialization. */
export async function prepareDaemonAgentIsolationIdentity(input: Readonly<{
    hasAgentRuntime: boolean;
    prepareAgentIsolationMember?: PrepareAgentIsolationMember;
    requesterWorkAttributionV1?: RequesterWorkAttributionV1;
    signal?: AbortSignal;
    managedDirectory?: Readonly<{ directory: string; workspaceRoots: readonly string[] }>;
}>): Promise<({ ok: true } & PreparedDaemonAgentIsolationIdentity)
    | { ok: false; result: Extract<SpawnSessionResult, { type: 'error' }> }> {
    try {
        const requesterNativeIdentity = input.hasAgentRuntime ? await input.prepareAgentIsolationMember?.({
            requesterWorkAttributionV1: input.requesterWorkAttributionV1, signal: input.signal,
        }) : undefined;
        const memberIdentity = requesterNativeIdentity?.kind === 'member' ? requesterNativeIdentity.identity : undefined;
        const nativeIdentity = requesterNativeIdentity?.identity;
        let payloadPlacement: ManagedSessionDirectoryPayloadPlacement | undefined;
        if (nativeIdentity && input.managedDirectory) {
            const managedDirectory = input.managedDirectory;
            let root = memberIdentity?.workspaceRoot;
            if (!root) {
                const roots = managedDirectory.workspaceRoots;
                const exact = roots.find(candidate => canonicalAbsolutePathsEqual(candidate, managedDirectory.directory));
                const containing = exact ? [exact] : roots.filter(candidate => isCanonicalAbsolutePathInsideRoot(candidate, managedDirectory.directory));
                root = containing.length === 1 ? containing[0]
                    : containing.length === 0 && roots.length === 1 ? roots[0] : undefined;
            }
            if (!root) return { ok: false, result: projectSessionRunnerLaunchAdmissionFailure({
                kind: 'launch_error', code: 'agent_isolation_unavailable',
                message: 'Choose an accepted Workspace or path for this Session',
                agentIsolationRefusal: { reason: 'workspace_not_ready', phase: 'native_execution_preparation' },
            })! };
            payloadPlacement = { root, agentUid: nativeIdentity.agentUid };
        }
        return { ok: true, ...(requesterNativeIdentity ? { requesterNativeIdentity } : {}), ...(memberIdentity ? { memberIdentity } : {}), ...(nativeIdentity ? { nativeIdentity } : {}),
            ...(payloadPlacement ? { payloadPlacement } : {}) };
    } catch (error) {
        // An ended preparation is its own cause (a shutdown, a cancel), whatever the interrupted read reported.
        input.signal?.throwIfAborted();
        const refusal = projectAgentIsolationLaunchRefusal(error);
        if (!refusal) throw error;
        return { ok: false, result: projectSessionRunnerLaunchAdmissionFailure(refusal)! };
    }
}
