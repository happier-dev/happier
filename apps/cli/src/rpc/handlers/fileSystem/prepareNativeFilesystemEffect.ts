import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { ApiMachineClient } from '@/api/apiMachine';
import { env as hostEnvironment } from 'node:process';
import { randomUUID } from 'node:crypto';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { readHostAgentIsolationLaunchBinary, type HostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import type { AgentLaunchOperationMaterialization } from '@/daemon/agentIsolation/agentLaunchMaterials';
import { authorizeResolvedProjectExecLaunchForHost, spawnAuthorizedHostExecLaunchForHost,
  type HostAuthorizedPluginExecLaunch } from '@/plugins/runtime/invocation/services/exec';
import type { SupervisedPluginProcess } from '@/plugins/runtime/exec/processSupervisor';
import { createFilesystemEffectChannel, initializeFilesystemEffectChannel, type FilesystemEffectChannel } from './filesystemEffectChannel';
import type { FilesystemEffectConfiguration } from './filesystemEffectOperation';
import { recordDirectoryPreflightRefusal } from '@/session/creation/directoryPreflightDiagnostic';
import { buildMemberAgentInstallEnvironment } from '@/capabilities/installJobs/memberInstallEnvironment';
import { readMemberAgentSharedManagedToolsRoot } from '@/capabilities/installJobs/memberResolveEffect';
import { prepareCgroupProcessLaunchScope } from '@/daemon/platform/linux/linuxProcessLaunchScope';
import { closeFilesystemEffectAfterResult } from './accessPolicy/filesystemEffectAdmission';
import type { NativeReviewCountConfiguration } from '@/plugins/runtime/invocation/actions/nativeReviewCount';

const cleanupUnconfirmed = (cause?: unknown) => new PluginError({
  code: 'indeterminate', message: 'Native filesystem cleanup is unconfirmed',
}, { cause });

/** One accepted native operation over the incumbent Exec/frame/process owners.
 * The parent already selected its requester; this adapter never selects a UID,
 * reads Home, opens a listener, or lends daemon credentials to the worker. */
export async function prepareNativeFilesystemEffect(input: Readonly<{
  prepareNativeOperation: ApiMachineClient['prepareNativeOperation'];
  identity: Extract<HostRequesterExecutionIdentity, { kind: 'isolated' }>;
  preparedIdentity?: import('@/daemon/agentIsolation/prepareNativeOperation').PreparedRequesterNativeIdentity;
  operationKey: string;
  signal: AbortSignal;
  ingress?: RpcHandlerContext;
  allowMemberPreparation?: false;
  releaseRequester?: () => Promise<void>;
  releaseAccount?: () => Promise<void>;
}> & (Readonly<{ configuration: FilesystemEffectConfiguration; reviewCount?: never }>
  | Readonly<{ reviewCount: NativeReviewCountConfiguration; configuration?: never }>)): Promise<FilesystemEffectChannel> {
  // Trace-only RPCs have no cancellation operation id. Their admitted requester
  // still needs a private native material directory for this invocation.
  const operationKey = input.operationKey || randomUUID();
  let material: AgentLaunchOperationMaterialization | undefined = Object.freeze({
    materializationKey: operationKey, environment: Object.freeze({}), selectedMaterials: Object.freeze([]),
  });
  let native: Awaited<ReturnType<ApiMachineClient['prepareNativeOperation']>> | undefined;
  let process: SupervisedPluginProcess | undefined;
  let releaseLaunch: HostAuthorizedPluginExecLaunch['release'] | undefined;
  let initialized = false;
  let channel: FilesystemEffectChannel | undefined;
  let cleanup: Promise<void> | undefined;
  const assertOpen = () => { input.signal.throwIfAborted(); if (!material) throw new Error('Filesystem operation is closed'); };
  const dispose = () => cleanup ??= (async () => {
    if (process) {
      try {
        if (initialized) {
          // Channel disposal has sent EOF. Let the member finish its admitted
          // work and cleanup before verifying absence: the daemon's generic
          // terminator cannot signal a different Unix principal. Cancellation
          // still settles through the supervisor's existing uncertainty event.
          let unsubscribe = () => {};
          try {
            await Promise.race([process.handle.wait(), new Promise<never>((_resolve, reject) => {
              unsubscribe = process!.onOutcomeUncertain(reject);
            })]);
          } finally { unsubscribe(); }
        }
        await process.dispose();
      }
      catch (cause) {
        // An unconfirmed cleanup retains its material custody, but must still
        // settle the caller instead of awaiting a success-only settlement.
        throw cleanupUnconfirmed(cause);
      }
      const settlement = await process.waitForSettlement();
      if (settlement.remainder) throw cleanupUnconfirmed();
    }
    // Never release selected material while the physical child is unconfirmed.
    material = undefined;
    const released = await Promise.allSettled([
      Promise.resolve().then(() => releaseLaunch?.()),
      Promise.resolve().then(() => native?.dispose()),
      Promise.resolve().then(input.releaseRequester),
      Promise.resolve().then(input.releaseAccount),
    ]);
    const failure = released.find(result => result.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
  })();
  try {
    assertOpen();
    native = await input.prepareNativeOperation({ requesterIdentity: input.identity,
      ...(input.preparedIdentity ? { preparedIdentity: input.preparedIdentity } : {}),
      readMaterial: () => material,
      ...(input.allowMemberPreparation === false ? { allowMemberPreparation: false as const } : {}),
      ...(input.reviewCount ? { requirePreparedMember: true as const } : {}),
      signal: input.signal, ...(input.ingress ? { ingress: input.ingress } : {}) });
    const memberEnvironment = native.memberIdentity ? buildMemberAgentInstallEnvironment(native.memberIdentity.home) : undefined;
    const sharedManagedToolsRoot = native.memberIdentity ? readMemberAgentSharedManagedToolsRoot(hostEnvironment) : undefined;
    // Existing temp-file owners stay inside this selected operation directory;
    // a shared daemon-created system temp parent may be private to its UID.
    material = Object.freeze({ materializationKey: operationKey, selectedMaterials: Object.freeze([]),
      environment: Object.freeze({ ...memberEnvironment, TMPDIR: native.materialTarget.runtimeHome,
        TEMP: native.materialTarget.runtimeHome, TMP: native.materialTarget.runtimeHome }) });
    assertOpen();
    const installedBinary = readHostAgentIsolationLaunchBinary(native.agentIsolation);
    if (!installedBinary) throw Object.assign(new Error('Installed filesystem executable is unavailable'),
      { code: 'filesystem_identity_custody_unavailable' });
    const launch = await authorizeResolvedProjectExecLaunchForHost({
      launch: { command: installedBinary, args: ['filesystem-effect'],
        cwd: native.workingDirectory,
        env: memberEnvironment ?? (hostEnvironment.PATH === undefined ? {} : { PATH: hostEnvironment.PATH }) },
      agentIsolation: native.agentIsolation, requesterIdentity: input.identity, agentLaunchKind: 'exec',
      signal: input.signal, assertCurrent: assertOpen,
    });
    releaseLaunch = launch.release;
    assertOpen();
    const linuxProcessLaunchScope = globalThis.process.platform === 'linux' ? await prepareCgroupProcessLaunchScope() : null;
    process = spawnAuthorizedHostExecLaunchForHost({ ...launch, maxStdoutBytes: 0, maxStderrBytes: 0,
      waitForGracefulRootExitBeforeTreeStop: true }, { signal: input.signal,
      linuxProcessLaunchScope,
      retainLaunch: release => { releaseLaunch = release; } });
    channel = createFilesystemEffectChannel({ input: process.child.stdin, output: process.child.stdout,
      workerExit: process.handle.waitForExit().then(({ observed }) => observed.kind !== 'failed'),
      privateUploadAdmission: { homeId: native.homeServerIdentityId, accountId: native.requesterIdentity.requester.accountId,
        grantId: operationKey },
      onDirectoryPreflightRefused: diagnostic => recordDirectoryPreflightRefusal(diagnostic, {
        operationKey, ...(input.ingress?.transportRequestId ? { transportRequestId: input.ingress.transportRequestId } : {}),
      }),
      signal: input.signal, dispose });
    if (input.reviewCount) {
      await channel.request({ kind: 'initialize-review-count', ...input.reviewCount });
    } else await initializeFilesystemEffectChannel(channel, { ...input.configuration,
      ...(native.memberIdentity ? { capabilityAgentInstallExecutionScope: 'member' as const,
        ...(sharedManagedToolsRoot ? { capabilityAgentSharedManagedToolsRoot: sharedManagedToolsRoot } : {}),
      } : {}),
    });
    initialized = true;
    return channel;
  } catch (error) {
    // One cleanup settles a refused preparation: an open channel's disposal also closes its pipes.
    // Its failure is reported beside the refusal and never replaces it.
    await closeFilesystemEffectAfterResult(channel?.dispose ?? dispose, input.ingress?.transportRequestId);
    throw error;
  }
}
