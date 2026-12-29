
import {
  createRelayHostEngine,
  ensureLocalRelayServerInstallCommand,
  type RelayHostEngine,
  type RelayHostEngineDeps,
  type RelayRuntimeStatusSnapshot,
  type RelayRuntimeTaskParams,
  type PersonalHomeSystemTaskOperations,
  type RelayRuntimeTaskChannel,
} from '@happier-dev/cli-common/systemTasks';
import {
  type RelayRuntimeHealthResult,
  type PersonalHomeRelocationDestinationOwner,
  type PersonalHomeOperations,
} from '@happier-dev/cli-common/firstPartyRuntime';
import {
  checkLocalRelayRuntimeReachability,
  createLocalPersonalHomeHost,
  probeLocalRelayRuntimeHealth,
} from '@happier-dev/cli-common/relayHost';
import { normalizePublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';
import { configuration } from '@/configuration';

type LiveRelayRuntimeServiceStatus = RelayRuntimeStatusSnapshot['service'];

function requireLocalRelayRuntimeParams(params: RelayRuntimeTaskParams): RelayRuntimeTaskParams {
  if (params.target.kind !== 'local') {
    throw new Error('Live relay runtime tasks only support local targets');
  }
  return { ...params, target: { kind: 'local' as const } };
}

// Local-only engine wiring: live relay runtime tasks never target remote hosts,
// so the remote dependency seams fail closed instead of opening a second remote
// installation path. All platform/process behavior stays in the canonical
// engine.
export function createLocalRelayHostEngine(extraDeps: Partial<Pick<RelayHostEngineDeps, 'resolveLocalInstallVersion'>> = {}): RelayHostEngine {
  return createRelayHostEngine({
    localInstallPolicy: { organizationPolicy: configuration.organizationPolicy },
    installRemoteComponent: async () => {
      throw new Error('Remote component installation is not available for live relay runtime tasks.');
    },
    resolveRemoteReleaseTarget: async () => {
      throw new Error('Remote relay targets are not available for live relay runtime tasks.');
    },
    runRemoteText: async () => {
      throw new Error('Remote relay execution is not available for live relay runtime tasks.');
    },
    copyLocalDirectoryToRemote: async () => {
      throw new Error('Remote relay copy is not available for live relay runtime tasks.');
    },
    ...(extraDeps.resolveLocalInstallVersion ? { resolveLocalInstallVersion: extraDeps.resolveLocalInstallVersion } : {}),
  });
}

/**
 * Local Personal Home host adapter. This capability owns only the local-only
 * relay engine; the shared cli-common composition owns every Personal Home
 * dependency and policy so the CLI and hsetup hosts cannot drift.
 */
function createLiveLocalPersonalHomeHost(params: Readonly<{
  channel?: RelayRuntimeTaskChannel;
  mode?: 'user' | 'system';
}>) {
  return createLocalPersonalHomeHost({
    engine: createLocalRelayHostEngine(),
    channel: params.channel ?? 'stable',
    mode: params.mode ?? 'user',
  });
}

export async function createLivePersonalHomeSystemTaskOperations(params: Readonly<{
  channel?: RelayRuntimeTaskChannel;
  mode?: 'user' | 'system';
}> = {}): Promise<PersonalHomeSystemTaskOperations> {
  return await createLiveLocalPersonalHomeHost(params).createSystemTaskOperations();
}

export async function createLivePersonalHomeOperations(params: Readonly<{
  channel?: RelayRuntimeTaskChannel;
  mode?: 'user' | 'system';
}> = {}): Promise<PersonalHomeOperations> {
  return await createLiveLocalPersonalHomeHost(params).createOperations();
}

export async function createLivePersonalHomeRelocationDestinationOwner(params: Readonly<{
  channel: RelayRuntimeTaskChannel;
  mode: 'user' | 'system';
}>): Promise<PersonalHomeRelocationDestinationOwner> {
  return await createLiveLocalPersonalHomeHost(params).createRelocationDestinationOwner();
}

export async function readRelayRuntimeStatus(params: RelayRuntimeTaskParams): Promise<RelayRuntimeStatusSnapshot> {
  return await createLocalRelayHostEngine().readStatus(requireLocalRelayRuntimeParams(params));
}

export async function readLiveRelayRuntimeInstalledVersion(params: RelayRuntimeTaskParams): Promise<string | null> {
  return (await readRelayRuntimeStatus(params)).version;
}

export async function readLiveRelayRuntimeServiceStatus(params: RelayRuntimeTaskParams): Promise<LiveRelayRuntimeServiceStatus> {
  return (await readRelayRuntimeStatus(params)).service;
}

export async function readLiveRelayRuntimeHealth(params: RelayRuntimeTaskParams): Promise<RelayRuntimeHealthResult> {
  const status = await readRelayRuntimeStatus(params);
  return await probeLocalRelayRuntimeHealth({ baseUrl: status.baseUrl });
}

export async function checkLiveRelayRuntimeHealth(params: Readonly<{ baseUrl: string }>): Promise<boolean> {
  return await checkLocalRelayRuntimeReachability(params);
}

export async function startRelayRuntime(params: RelayRuntimeTaskParams): Promise<void> {
  await createLocalRelayHostEngine().control({ ...requireLocalRelayRuntimeParams(params), action: 'start' });
}

export async function restartRelayRuntime(params: RelayRuntimeTaskParams): Promise<void> {
  await createLocalRelayHostEngine().control({ ...requireLocalRelayRuntimeParams(params), action: 'restart' });
}

export async function stopRelayRuntime(params: RelayRuntimeTaskParams): Promise<void> {
  await createLocalRelayHostEngine().control({ ...requireLocalRelayRuntimeParams(params), action: 'stop' });
}

export async function uninstallRelayRuntime(params: RelayRuntimeTaskParams): Promise<void> {
  await createLocalRelayHostEngine().control({ ...requireLocalRelayRuntimeParams(params), action: 'uninstall' });
}

export type PreparedRelayServer = Readonly<{ binaryPath: string; versionId: string }>;

export async function installOrUpdateRelayRuntime(
  params: RelayRuntimeTaskParams,
  preparedServer?: PreparedRelayServer,
): Promise<Readonly<{ relayUrl: string; mode: 'user' | 'system' }>> {
  const localParams = requireLocalRelayRuntimeParams(params);
  const releaseRing = normalizePublicReleaseRingId(localParams.channel) || 'stable';
  const binaryOverride = preparedServer?.binaryPath ?? localParams.selfHostRelayBinaryOverride;
  const engine = createLocalRelayHostEngine({
    resolveLocalInstallVersion: async () => selected.versionId,
  });
  // Going back runs the version that is already on this computer.
  const selected = binaryOverride || localParams.goBackToPreviousVersion
    ? { command: binaryOverride ?? '', versionId: preparedServer?.versionId ?? null }
    : await ensureLocalRelayServerInstallCommand({
      processEnv: process.env,
      envVarNames: ['HAPPIER_SELF_HOST_SERVER_BINARY'],
      releaseRing,
      mode: localParams.mode === 'system' ? 'system' : 'user',
      installedVersion: localParams.purpose ? undefined : (await engine.readStatus(localParams)).version,
    });

  return await engine.installOrUpdate({ ...localParams, selfHostRelayBinaryOverride: selected.command });
}

export const readLiveRelayRuntimeStatus = readRelayRuntimeStatus;
export const startLiveRelayRuntime = startRelayRuntime;
export const restartLiveRelayRuntime = restartRelayRuntime;
export const stopLiveRelayRuntime = stopRelayRuntime;
export const uninstallLiveRelayRuntime = uninstallRelayRuntime;
export const installOrUpdateLiveRelayRuntime = installOrUpdateRelayRuntime;
