import { execFileWithDeadline } from '@happier-dev/cli-common/process';
import { buildCgroupProcessLaunchSpec, prepareCgroupProcessLaunchScope } from '@/daemon/platform/linux/linuxProcessLaunchScope';
import { encodeAgentLaunchFrame } from './agentLaunchFrame';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { deriveAgentIsolationMemberIdentity, type AgentIsolationMemberRequester, type AgentIsolationDaemonObservation } from './provisioning';
import type { RpcHandlerContext } from '@/api/rpc/types';
import type { RequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { prepareRequesterOperationMaterial } from '@/daemon/connectedServices/purposeBindings/requesterOperationMaterial';
import { resolveInstalledMachineEffectCli } from '@/machines/adminAccess/runElevatedEffect';
import { assertHostRequesterExecutionAdmissionForHost, isHostAgentIsolationPolicyUnread, projectMemberNativeOperationSnapshot, refuseIsolationNotReady, resolveHostRequesterAgentPlacementForHost,
  type HostAgentIsolationLaunchContext, type HostAgentIsolationLaunchSnapshot, type HostRequesterExecutionIdentity } from './agentIsolationLaunchPolicy';
import { readSettledMachineIsolationPolicy } from './sessionPreparation';
import { readAgentIsolationNativeIdentity, type AgentIsolationMemberNativeIdentity } from './agentIsolationNativeIdentity';
import { createAgentIsolationOperationContext } from './agentIsolationSessionContext';
import { projectAgentIsolationOperationMaterial, type AgentLaunchMaterialization,
  type AgentLaunchOperationMaterialization } from './agentLaunchMaterials';

export type PreparedRequesterNativeIdentity = Readonly<{
  requesterIdentity: AgentIsolationMemberRequester;
  snapshot: HostAgentIsolationLaunchSnapshot | undefined;
} & (
  { kind: 'member'; identity: AgentIsolationMemberNativeIdentity; daemonObservation?: AgentIsolationDaemonObservation | null }
  | { kind: 'sharedAgent'; identity: Pick<AgentIsolationMemberNativeIdentity, 'agentUid' | 'agentGid' | 'home'> }
)>;

/** Read-only presentation of the native owner's deterministic directories.
 * Only an absent binding is startable; corrupt or foreign identities still fail. */
export async function readAgentIsolationMemberDirectories(machine: HostAgentIsolationLaunchContext,
  input: Parameters<NonNullable<HostAgentIsolationLaunchContext['readMember']>>[0]
): Promise<Readonly<{ home: string; workspaceRoot: string; preparation?: 'member_not_prepared' }>> {
  if (!machine.readMember) throw new Error('Member identity reader is unavailable');
  try {
    return (await machine.readMember(input)).identity;
  } catch (error) {
    input.signal?.throwIfAborted();
    if (!(error instanceof PluginError) || error.code !== 'member_not_prepared' || !machine.prepareMember) throw error;
    const identity = deriveAgentIsolationMemberIdentity(input.requesterIdentity);
    return { home: identity.home, workspaceRoot: identity.workspaceRoot, preparation: 'member_not_prepared' };
  }
}

type ReadMember = NonNullable<HostAgentIsolationLaunchContext['readMember']>;

/** Install and handoff admission use native preparation even with a retained binding. */
export async function prepareAgentIsolationMemberForIntent(machine: HostAgentIsolationLaunchContext,
  input: Parameters<ReadMember>[0]
): ReturnType<ReadMember> {
  if (!machine.readMember) throw new Error('Member identity reader is unavailable');
  return machine.prepareMember?.(input) ?? machine.readMember(input);
}

async function readOrPrepareAgentIsolationMember(machine: HostAgentIsolationLaunchContext,
  input: Parameters<ReadMember>[0]
): ReturnType<ReadMember> {
  if (!machine.readMember) throw new Error('Member identity reader is unavailable');
  return machine.readMember(input).catch(error => {
    input.signal?.throwIfAborted();
    if (!machine.prepareMember) throw error;
    return machine.prepareMember(input);
  });
}

export type PrepareRequesterNativeOperationInput = Readonly<{
  requesterIdentity: HostRequesterExecutionIdentity;
  /** Exact native fact already prepared by Session admission. */
  preparedIdentity?: PreparedRequesterNativeIdentity;
  requesterAccount?: RequesterAccountActionContext;
  retainedRequesterCustody?: ReturnType<NonNullable<RequesterAccountActionContext['retainCustody']>>;
  readMaterial(identity: Pick<AgentIsolationMemberNativeIdentity, 'agentUid' | 'agentGid' | 'home'>): AgentLaunchOperationMaterialization | undefined;
  /** Credential keys owned by the captured Agent's admitted Provider adapter. */
  providerEnvironmentKeys?: readonly string[];
  ingress?: RpcHandlerContext;
  signal: AbortSignal;
  /** A status read consumes an existing native binding without provisioning. */
  allowMemberPreparation?: false;
  /** Guest review Count runs only as an already prepared member. */
  requirePreparedMember?: true;
}>;

function memberOperationRequiresManage() {
  return new PluginError({ code: 'machine_manage_required', message: 'This Action needs Manage on this Machine.', retryable: false });
}

/** Finite native effects consume admitted requester custody. Shared-user
 * readiness belongs to setup/own-status; operations consume the admitted native
 * binding and actual launch failures use the existing repair owner. */
export async function prepareRequesterNativeOperation(input: PrepareRequesterNativeOperationInput, host: Readonly<{
  machine?: HostAgentIsolationLaunchContext;
  homeServerIdentityId?: string | null;
  /** Public application address from the same authenticated Machine Home. */
  homeApplicationUrl?: string;
  machineId: string;
  installationId: string | null | undefined;
  reloadController?: Parameters<typeof prepareRequesterOperationMaterial>[0]['reloadController'];
}>) {
  const unavailable = () => Object.assign(new PluginError({ code: 'agent_isolation_unavailable',
    message: 'Requester native execution is unavailable', retryable: false,
    details: { reason: 'requester_authority_unavailable', phase: 'native_execution_preparation' },
  }), { rpcErrorCode: 'agent_isolation_unavailable' });
  input.signal.throwIfAborted();
  const selected = input.requesterIdentity;
  const { homeServerIdentityId } = host;
  const mayPrepareMember = !input.requirePreparedMember && input.allowMemberPreparation !== false;
  const machine = input.preparedIdentity && host.machine
    ? { ...host.machine, ...(!mayPrepareMember ? { prepareMember: undefined } : {}),
      read: () => input.preparedIdentity!.snapshot }
    : !mayPrepareMember && host.machine
      ? { ...host.machine, prepareMember: undefined } : host.machine;
  if (selected.kind !== 'isolated'
    || !machine || !homeServerIdentityId || selected.requester.machineId !== host.machineId
    || selected.requester.installationId !== host.installationId) throw unavailable();
  const requesterIdentity = { ...selected, homeServerIdentityId };
  let snapshot = input.preparedIdentity
    ? input.preparedIdentity.snapshot
    : await readSettledMachineIsolationPolicy({
        read: () => machine.read(),
        isUnread: isHostAgentIsolationPolicyUnread,
        awaitReadable: machine.awaitReadable,
        signal: input.signal,
      });
  if (!input.preparedIdentity && snapshot && isHostAgentIsolationPolicyUnread(snapshot)) {
    refuseIsolationNotReady(snapshot.status, 'agent_isolation_unavailable', 'exec');
  }
  let placement = input.preparedIdentity?.kind ?? resolveHostRequesterAgentPlacementForHost({ identity: selected, snapshot });
  if (input.requirePreparedMember && placement !== 'member') throw memberOperationRequiresManage();
  // Checking sets nobody up, so it also runs when this operation may not prepare a member.
  // A member's own binding is checked below, independently of the shared user.
  if (!input.preparedIdentity && machine.qualifyNativeReadiness && placement === 'sharedAgent') {
    await machine.qualifyNativeReadiness({ requesterIdentity: selected, signal: input.signal });
    snapshot = machine.read();
    placement = resolveHostRequesterAgentPlacementForHost({ identity: selected, snapshot });
  }
  if (placement === 'daemon') throw unavailable();
  const operation = { machine, requesterIdentity, signal: input.signal,
    managedHappierBinaryPath: machine.managedHappierBinaryPath ?? resolveInstalledMachineEffectCli(),
    providerEnvironmentKeys: input.providerEnvironmentKeys,
  };
  let memberIdentity: AgentIsolationMemberNativeIdentity | undefined;
  let workingDirectory: string;
  let target: AgentLaunchMaterialization | undefined;
  let agentIsolation: HostAgentIsolationLaunchContext;
  if (placement === 'member') {
    if (!input.preparedIdentity && !machine.readMember) {
      throw input.requirePreparedMember ? memberOperationRequiresManage() : unavailable();
    }
    const memberInput = { requesterIdentity, rpcContext: input.ingress, signal: input.signal };
    const native = input.preparedIdentity?.kind === 'member' ? input.preparedIdentity
      : await readOrPrepareAgentIsolationMember(machine, memberInput).catch(error => {
        if (input.requirePreparedMember && error instanceof PluginError && error.code === 'member_not_prepared') {
          throw memberOperationRequiresManage();
        }
        throw error;
      });
    // This operation consumes a committed member binding. Global shared-user
    // readiness is independent and is not republished by native operations.
    const memberSnapshot = projectMemberNativeOperationSnapshot(snapshot);
    if (!input.preparedIdentity) assertHostRequesterExecutionAdmissionForHost({ identity: selected, snapshot: memberSnapshot, agentLaunchKind: 'exec' });
    memberIdentity = native.identity;
    workingDirectory = native.identity.workspaceRoot;
    agentIsolation = createAgentIsolationOperationContext({ ...operation,
      readMaterial: () => input.readMaterial(native.identity),
      machine: { ...machine, read: () => memberSnapshot }, memberIdentity,
      rpcContext: input.ingress, daemonObservation: native.daemonObservation });
  } else {
    if (!input.preparedIdentity) assertHostRequesterExecutionAdmissionForHost({ identity: selected, snapshot, agentLaunchKind: 'exec' });
    const nativeIdentity = input.preparedIdentity?.kind === 'sharedAgent' ? input.preparedIdentity.identity
      : await readAgentIsolationNativeIdentity(input.signal);
    const material = input.readMaterial(nativeIdentity);
    if (!material) throw unavailable();
    target = projectAgentIsolationOperationMaterial(nativeIdentity, material);
    workingDirectory = nativeIdentity.home;
    agentIsolation = createAgentIsolationOperationContext({ ...operation, nativeIdentity,
      readMaterial: () => input.readMaterial(nativeIdentity), readTarget: () => target });
  }
  const launch = agentIsolation.read()?.launch;
  if (!launch) throw unavailable();
  const runtimeHome = launch.runtimeHome;
  let material: Awaited<ReturnType<typeof prepareRequesterOperationMaterial>> | undefined;
  try {
    if (input.requesterAccount) {
      if (!host.reloadController) throw unavailable();
      material = await prepareRequesterOperationMaterial({
        requesterAccount: input.requesterAccount, requesterIdentity,
        ...(input.retainedRequesterCustody ? { retainedCustody: input.retainedRequesterCustody } : {}),
        reloadController: host.reloadController, signal: input.signal });
    }
    input.signal.throwIfAborted();
    return { requesterIdentity: selected, homeServerIdentityId, memberIdentity, workingDirectory, agentIsolation,
      ...(host.homeApplicationUrl ? { homeApplicationUrl: host.homeApplicationUrl } : {}),
      materialTarget: { runtimeHome: launch.runtimeHome, ...(memberIdentity ? { memberIdentity } : {}) },
      ...(material ? { material, connectedAccounts: material.connectedAccounts,
        prepareConnectedAccountOperationSelection: material.prepareConnectedAccountOperationSelection } : {}),
      async dispose() {
        target = undefined;
        // The caller's native process custody has settled before this lease releases.
        // Its cancellation may already be aborted; cleanup is still awaited.
        try {
          const scope = process.platform === 'linux' ? await prepareCgroupProcessLaunchScope() : null;
          const launchSpec = { filePath: 'sudo', args: ['-n', '-u', memberIdentity?.username ?? 'happier-agent', '--',
            launch.managedHappierBinaryPath, 'agent-launch'], env: {} };
          const scoped = scope ? buildCgroupProcessLaunchSpec({ launchSpec, scope }) : launchSpec;
          await execFileWithDeadline(scoped.filePath, scoped.args, { env: scoped.env, inputBytes: encodeAgentLaunchFrame({
              v: 1, action: 'retire_operation', runtimeHome,
              ...(memberIdentity ? { nativeIdentity: { username: memberIdentity.username, agentUid: memberIdentity.agentUid,
                agentGid: memberIdentity.agentGid, home: memberIdentity.home } } : {}),
            }) });
        } catch (cause) {
          // The material owner reports a second cleanup failure separately.
          await material?.dispose().catch(() => undefined);
          throw new PluginError({ code: 'requester_material_cleanup_failed', message: 'Requester material cleanup failed',
            retryable: false, details: { phase: 'requester_material_cleanup' } }, { cause });
        }
        await material?.dispose();
      } };
  } catch (error) {
    try { await material?.dispose(); }
    catch { /* Material owner retains its typed cleanup failure. */ }
    throw error;
  }
}
