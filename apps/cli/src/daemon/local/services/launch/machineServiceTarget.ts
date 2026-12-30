import { recordFailureCause } from '@/diagnostics/recordFailureCause';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionApprovalScopeV1 } from '@happier-dev/protocol/actions/actionSettings';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import type { MachineServiceControlResultV1 } from '@happier-dev/protocol';
import type { MachineServiceExecResultV1 } from '@happier-dev/protocol';
import type { EnvironmentProjectManagedServiceHandle, WorkspaceProjectManagedServiceHandle, MachineManagedServiceHandle, createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { matchesTerminalRequesterCustody } from '@/terminal/pty/custody';
import type { RequesterWorkAttributionV1 } from '@/daemon/lifecycle/requesterWorkAttribution';
import { tryAcquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { isServerProfileHomeIdentity, resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { machineNativeEffectAdmission } from './machineNativeEffectAdmission';
import { readColdNativeComposeTargetsForHost } from './nativeComposeDiscovery';
import { selectVisibleMachineProjectServices, type MachineServiceDisclosureRequest } from './machineServiceDisclosure';

/** Select from the mounted owner, never from retained Inbox evidence or native labels. */
export type MachineServiceTargetHandle = EnvironmentProjectManagedServiceHandle | MachineManagedServiceHandle;

/** Log-only native discovery never supplies a mounted service or execution custody. */
export type MachineServiceLogTargetHandle = WorkspaceProjectManagedServiceHandle | MachineManagedServiceHandle | Pick<EnvironmentProjectManagedServiceHandle,
  'kind' | 'environmentId' | 'deploymentId' | 'actionScope' | 'instanceId' | 'readLogs' | 'watchLogs' | 'isCurrent' | 'retirementSignal'>;

type MachineServiceTargetInput = Readonly<{
  request: Readonly<{ serverId: string; machineId: string; serviceId: string; expectedGeneration?: string }>;
  machineId: string;
  serverId: string;
  signal?: AbortSignal;
  approvalScope?: ActionApprovalScopeV1;
  requester?: RequesterWorkAttributionV1;
  assertCurrent(): Promise<void>;
}>;

export function withMachineServiceTarget<T>(input: MachineServiceTargetInput,
  consume: (handle: MachineServiceTargetHandle) => Promise<T>): Promise<T | ActionExecuteFailure> {
  return withSelectedMachineServiceTarget(input, consume);
}

type MachineServiceLogTargetInput = MachineServiceTargetInput & Readonly<{ deploymentId?: string }>;

export async function withMachineServiceLogTarget<T>(input: MachineServiceLogTargetInput & MachineServiceDisclosureRequest,
  consume: (handle: MachineServiceLogTargetHandle) => Promise<T>): Promise<T | ActionExecuteFailure> {
  try {
    return await withSelectedMachineServiceTarget(input, consume, undefined,
      owner => withColdNativeLogTarget(input, consume, owner), async handle => {
        const refused = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode });
        if (handle.workspace.machineId !== input.machineId) return refused('machine_target_mismatch');
        if (!await isServerProfileHomeIdentity(input.serverId, handle.workspace.serverId)) return refused('server_target_mismatch');
        if (handle.interactive && (!input.requester || !await isServerProfileHomeIdentity(input.serverId, input.requester.serverId)
          || !matchesTerminalRequesterCustody({
          serverId: handle.requester.serverId, requesterAccountId: handle.requester.accountId,
          machineId: handle.requester.machineId, installationId: handle.requester.installationId,
        }, { ...input.requester, serverId: handle.requester.serverId }))) return refused('terminal_forbidden');
        const visible = await selectVisibleMachineProjectServices({ serverId: input.serverId, machineId: input.machineId }, [handle], input);
        if (!visible.length) return refused('service_unavailable');
        if (input.approvalScope && (input.approvalScope.kind !== 'machine' || input.approvalScope.machineId !== input.machineId)) return refused('approval_stale');
        if (input.request.expectedGeneration !== undefined && input.request.expectedGeneration !== handle.instanceId) return refused('service_generation_changed');
        return await consume(handle);
      });
  } catch (error) {
    // Preserve the native owner's typed refusal across Action/Resource dispatch;
    // generic thrown errors otherwise become action_failed at that boundary.
    if (isPluginError(error) && error.code === 'secret_redaction_unavailable')
      return { ok: false, errorCode: error.code, error: error.message,
        ...(error.data.details === undefined ? {} : { details: error.data.details }),
        ...(error.data.failureCause ? { failureCause: error.data.failureCause } : {}),
      };
    throw error;
  }
}

async function withColdNativeLogTarget<T>(input: MachineServiceLogTargetInput,
  consume: (handle: MachineServiceLogTargetHandle) => Promise<T>,
  owner?: Pick<ReturnType<typeof createManagedServicesOwner>, 'readEnvironmentServiceLogRedactionLease'>): Promise<T | ActionExecuteFailure> {
  const refused = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode });
  const [environmentInstanceId, composeService, ...extra] = input.request.serviceId.split('/');
  if (!environmentInstanceId || !composeService || extra.length) return refused('service_unavailable');
  const { readOwnServerDeploymentEnvironmentIdForHost, resolveOwnServerDeploymentIdentityForHost } = await import('@/deployments/targets/ownServer/paths');
  const homeServerId = await resolveServerProfileHomeIdentityId(input.serverId);
  const environmentId = homeServerId ? readOwnServerDeploymentEnvironmentIdForHost(homeServerId, environmentInstanceId) : null;
  if (!homeServerId || !environmentId) return refused('service_unavailable');
  if (input.approvalScope && (input.approvalScope.kind !== 'environment'
    || input.approvalScope.environmentId !== environmentId)) return refused('approval_stale');
  const [{ configuration }, { createOwnServerNativeRuntime }, nativeLogs, exec, logOwner, nativeEngine, { openNativeDockerStream }] = await Promise.all([
    import('@/configuration'), import('@/deployments/targets/ownServer/nativeRuntime'), import('./nativeComposeLogs'),
    import('@/plugins/runtime/invocation/services/exec'), import('@/plugins/runtime/invocation/services/managedServiceNativeLogs'),
    import('./nativeComposeEngine'), import('./nativeDockerStream'),
  ]);
  const identity = await resolveOwnServerDeploymentIdentityForHost({ happierHomeDir: configuration.happyHomeDir,
    serverId: input.serverId, environmentId });
  const signal = input.signal ?? new AbortController().signal;
  const lifetime = new AbortController();
  const isCurrent = () => !lifetime.signal.aborted;
  const runtime = createOwnServerNativeRuntime({ cwd: configuration.happyHomeDir, signal, nativeIoSignal: lifetime.signal, isCurrent });
  let launch: Awaited<ReturnType<typeof exec.authorizePluginExecLaunchForHost>> | undefined;
  let watchOwnsLifetime = false;
  const close = async () => {
    lifetime.abort();
    try { await runtime.settleNative(); }
    finally {
      try { await launch?.release(); }
      finally { await exec.readPluginExecProcessCustodyForHost(runtime.exec).requestStop(); }
    }
  };
  try {
    const tool = await runtime.exec.systemTools.resolve({ toolId: 'docker', purpose: 'deployment-native-compose',
      cwd: configuration.happyHomeDir, signal });
    launch = await exec.authorizePluginExecLaunchForHost(runtime.exec, {
      executable: tool.executable, args: [], cwd: configuration.happyHomeDir,
    }, { agentIsolation: null, signal });
    const tuple = launch;
    const env = Object.fromEntries(Object.entries(tuple.env ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined));
    const run = (args: readonly string[], readSignal?: AbortSignal) => runtime.nativeIo.run({
      command: tuple.command, args: [...tuple.args, ...args], cwd: tuple.cwd!, env,
      signal: readSignal ?? signal,
    });
    const targets = await readColdNativeComposeTargetsForHost({ ...identity, candidateForDeploymentId: input.deploymentId,
      composeServices: [composeService], run });
    const target = targets?.[0];
    if (!target) return refused('service_unavailable');
    const instanceId = JSON.stringify([...target.containerIds].sort());
    if (input.request.expectedGeneration !== undefined && input.request.expectedGeneration !== instanceId)
      return refused('service_generation_changed');
    const redactionLease = owner?.readEnvironmentServiceLogRedactionLease(homeServerId, {
      kind: 'deployment', machineId: input.machineId, environmentId, environmentInstanceId, composeService,
      serviceId: input.request.serviceId,
    }, target);
    const activationMasking = redactionLease ? undefined : await machineNativeEffectAdmission.readComposeLogMasking({
      projectName: target.project, sourcePath: target.sourcePath, composeService, containerIds: target.containerIds,
    }, async () => {
      try {
        return (await nativeEngine.readNativeComposeEngine({ io: runtime.nativeIo, command: tuple.command,
          prefix: tuple.args, cwd: tuple.cwd!, env, signal })).id;
      } catch (error) {
        if (signal.aborted || !(error instanceof nativeEngine.NativeComposePrerequisiteError)) throw error;
        recordFailureCause(error, 'service.logs.masking_engine');
        return undefined;
      }
    });
    signal.throwIfAborted();
    const source = { containerIds: target.containerIds, environment: true,
      redactionLease: redactionLease ?? activationMasking?.lease, redactionComplete: activationMasking?.complete, run,
      open: (readSignal?: AbortSignal) => openNativeDockerStream(tuple, tuple.args, ['system', 'dial-stdio'], readSignal ?? signal) };
    const logs = logOwner.createManagedServiceNativeLogs({ signal: lifetime.signal, isCurrent,
      maxBytes: logOwner.MANAGED_SERVICE_NATIVE_LOG_PAGE_BYTES, redactedValues: () => [],
      invoke: async request => request.kind === 'read' ? nativeLogs.readNativeComposeLogsForHost(source, request)
        : nativeLogs.watchNativeComposeLogsForHost(source, request),
    });
    return await consume({ kind: 'environment', environmentId: target.environmentId, deploymentId: target.deploymentId,
      actionScope: { kind: 'environment', environmentId: target.environmentId }, instanceId,
      isCurrent, retirementSignal: lifetime.signal,
      readLogs: options => logs.read({ ...options, signal: options?.signal ?? signal }),
      watchLogs: async options => {
        const watch = await logs.watch(options);
        watchOwnsLifetime = true;
        return { async dispose() { try { await watch.dispose(); } finally { await close(); } } };
      },
    });
  } finally {
    if (!watchOwnsLifetime) await close();
  }
}

/** Native settlement survives generation retirement without publishing stale state. */
export function withMachineServiceControlTarget(input: MachineServiceTargetInput,
  consume: (handle: MachineServiceTargetHandle) => Promise<MachineServiceControlResultV1 | ActionExecuteFailure>): Promise<MachineServiceControlResultV1 | ActionExecuteFailure> {
  return withSelectedMachineServiceTarget(input, consume, result =>
    'kind' in result && result.kind === 'observed' ? { kind: 'accepted', operation: result.operation } : result);
}

/** Return the admitted finite command's actual settlement, including redacted output. */
export function withMachineServiceCommandTarget(input: MachineServiceTargetInput,
  consume: (handle: MachineServiceTargetHandle) => Promise<MachineServiceExecResultV1 | ActionExecuteFailure>): Promise<MachineServiceExecResultV1 | ActionExecuteFailure> {
  return withSelectedMachineServiceTarget(input, consume, 'admitted');
}

async function withSelectedMachineServiceTarget<T>(input: MachineServiceTargetInput,
  consume: (handle: MachineServiceTargetHandle) => Promise<T>,
  retainSettlement?: 'admitted' | ((result: T) => T | ActionExecuteFailure),
  missing?: (owner?: Pick<ReturnType<typeof createManagedServicesOwner>, 'readEnvironmentServiceLogRedactionLease'>) => Promise<T | ActionExecuteFailure>,
  workspace?: (handle: WorkspaceProjectManagedServiceHandle) => Promise<T | ActionExecuteFailure>): Promise<T | ActionExecuteFailure> {
  const refused = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode });
  if (input.machineId !== input.request.machineId) return refused('machine_target_mismatch');
  if (!await isServerProfileHomeIdentity(input.serverId, input.request.serverId)) return refused('server_target_mismatch');
  input.signal?.throwIfAborted();
  await input.assertCurrent();
  const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
  if (!lease) return missing ? missing() : refused('service_admission_unavailable');
  try {
    const owner = lease.registry.projectManagedServices;
    const custody = await owner.resolveMachineServiceTarget({ serverId: input.serverId, machineId: input.machineId,
      serviceId: input.request.serviceId, logs: Boolean(workspace) });
    if (!custody) return missing ? await missing(owner) : refused('service_unavailable');
    const { handle } = custody;
    if (handle.kind === 'workspace') return await workspace!(handle);
    if (input.approvalScope) {
      const scope = input.approvalScope;
      const matches = handle.kind === 'adopted'
        ? scope.kind === 'machine' && scope.machineId === handle.actionScope.machineId
        : scope.kind === 'environment' && scope.environmentId === handle.actionScope.environmentId;
      if (!matches) return refused('approval_stale');
    }
    if (input.request.expectedGeneration !== undefined && input.request.expectedGeneration !== handle.instanceId)
      return refused('service_generation_changed');
    const result = await consume(handle);
    // Only finite commands select this policy. Their native owner already
    // settled the admitted invocation; access withdrawal governs the next
    // invocation, not disclosure of this completed redacted result.
    if (retainSettlement === 'admitted') return result;
    try {
      input.signal?.throwIfAborted();
      // Caller authority was admitted before consume. Retain only physical
      // generation custody here; the next invocation admits its own caller.
      if (!handle.isCurrent() || handle.retirementSignal.aborted || !custody.isMounted())
        return retainSettlement ? retainSettlement(result) : refused('service_unavailable');
    } catch (error) {
      if (!retainSettlement) throw error;
      recordFailureCause(error, 'service.settlement.currentness');
      return retainSettlement(result);
    }
    return result;
  } finally {
    await lease.release();
  }
}

