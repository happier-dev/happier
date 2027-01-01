import type { RunnerAdmittedFacts } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import type { readAgentIsolationNativeIdentity } from '@/daemon/agentIsolation/agentIsolationNativeIdentity';
import { requireAgentIsolationMaterialNativeIdentity } from '@/daemon/agentIsolation/agentLaunchMaterials';
import { isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';
import type { AgentRuntimeRunnerBootstrapLaunchV1 } from '@/agent/runtime/session/process/agentRuntimeRunnerProtocol';
import type { AgentLaunchMaterialization } from '@/daemon/agentIsolation/agentLaunchMaterials';
import { refuseMcpExecutionSource, type McpExecutionSource } from './mcpExecutionSource';

/** Resolve the source before binding the runner's protected native placement. */
export async function prepareSessionMcpNativeLaunch(input: Readonly<{
  launch: Pick<AgentRuntimeRunnerBootstrapLaunchV1, 'agentIsolationMemberIdentity' | 'agentIsolationRuntimeHome'> | undefined;
  isolationEnabled: boolean;
  readExecutionHome(): string | null | undefined;
  readExecutionSource(): Promise<McpExecutionSource>;
  readScopedRequester?(signal?: AbortSignal): Promise<Extract<RunnerAdmittedFacts, { kind: 'session_native_mcp_requester' }> | null>;
  signal?: AbortSignal;
}>) {
  const { launch, isolationEnabled, signal } = input;
  if (!launch?.agentIsolationMemberIdentity && !launch?.agentIsolationRuntimeHome && !isolationEnabled) {
    return { source: { kind: 'local_user' as const }, material: null };
  }
  // Withheld Sessions have an admitted requester for placement, but no
  // credential or Account transport with which to resolve user MCP servers.
  const source: McpExecutionSource = input.readScopedRequester
    ? await readScopedNativeMcpSource(input.readScopedRequester, signal)
    : await input.readExecutionSource();
  const material = await resolveSessionMcpNativeLaunchMaterial({
    launch, isolationEnabled, source, homeServerIdentityId: input.readExecutionHome(), signal,
  });
  return { source, material };
}

async function readScopedNativeMcpSource(
  readRequester: NonNullable<Parameters<typeof prepareSessionMcpNativeLaunch>[0]['readScopedRequester']>,
  signal?: AbortSignal,
): Promise<McpExecutionSource> {
  const admitted = await readRequester(signal);
  signal?.throwIfAborted();
  if (!admitted) return refuseMcpExecutionSource('requester_authority_unavailable');
  return { kind: 'requester', identity: { kind: 'isolated', separationRequired: true, requester: admitted.requester },
    hostHomeServerIdentityId: admitted.homeServerIdentityId };
}

/** Consume the protected launch placement and the Session owner's captured
 * requester authority; metadata alone cannot describe the executing native UID. */
export async function resolveSessionMcpNativeLaunchMaterial({ launch, source, homeServerIdentityId, isolationEnabled, signal }: Readonly<{
  launch: Pick<AgentRuntimeRunnerBootstrapLaunchV1, 'agentIsolationMemberIdentity' | 'agentIsolationRuntimeHome'> | undefined;
  source: McpExecutionSource;
  homeServerIdentityId: string | null | undefined;
  isolationEnabled: boolean;
  signal?: AbortSignal;
}>): Promise<Readonly<{
  identity: Awaited<ReturnType<typeof readAgentIsolationNativeIdentity>>;
  target?: Pick<AgentLaunchMaterialization, 'runtimeHome' | 'memberIdentity'>;
}> | null> {
  const identity = launch?.agentIsolationMemberIdentity;
  const runtimeHome = launch?.agentIsolationRuntimeHome;
  if (identity) {
    // The private carrier retains a native observation, not Session
    // authority. Bind it to the same captured birth and canonical Home
    // used by this Session before granting the payload socket access.
    if (source.kind !== 'requester' || source.identity.kind !== 'isolated'
      || !source.hostHomeServerIdentityId
      || source.hostHomeServerIdentityId !== homeServerIdentityId) {
      return refuseMcpExecutionSource('requester_authority_unavailable');
    }
    const nativeIdentity = requireAgentIsolationMaterialNativeIdentity(identity, {
      ...source.identity, homeServerIdentityId: source.hostHomeServerIdentityId,
    });
    if (!runtimeHome || !isCanonicalAbsolutePathInsideRoot(nativeIdentity.home, runtimeHome)) {
      return refuseMcpExecutionSource('requester_authority_unavailable');
    }
    // The native launch tuple is closed on the runner wire. Keep requester
    // provenance only in the separately typed member placement carrier.
    return { identity: { home: nativeIdentity.home, agentUid: nativeIdentity.agentUid, agentGid: nativeIdentity.agentGid },
      target: { runtimeHome, memberIdentity: nativeIdentity } };
  }
  if (runtimeHome || isolationEnabled) {
    if (source.kind !== 'requester' || source.identity.kind !== 'isolated'
      || (!runtimeHome && source.identity.separationRequired) || !source.hostHomeServerIdentityId
      || source.hostHomeServerIdentityId !== homeServerIdentityId) {
      return refuseMcpExecutionSource('requester_authority_unavailable');
    }
    // The daemon already selected shared versus member placement in this
    // protected carrier. Requester separation is not another native policy.
    const native = await import('@/daemon/agentIsolation/agentIsolationNativeIdentity');
    const nativeIdentity = await native.readAgentIsolationNativeIdentity(signal);
    if (runtimeHome && !isCanonicalAbsolutePathInsideRoot(nativeIdentity.home, runtimeHome)) {
      return refuseMcpExecutionSource('requester_authority_unavailable');
    }
    return { identity: nativeIdentity, ...(runtimeHome ? { target: { runtimeHome } } : {}) };
  }
  return null;
}
