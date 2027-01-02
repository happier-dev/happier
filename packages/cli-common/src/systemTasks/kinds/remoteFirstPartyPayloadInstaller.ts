import { isDiskSpaceError } from '../../fs/isDiskSpaceError.js';
import { access, mkdtemp, open, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { constants } from 'node:fs';
import { basename, join, posix } from 'node:path';
import { quoteRemotePathWithHomeExpansion, safeBashSingleQuote } from '../../ssh/shellQuote.js';
import { reportTempDirCleanupFailure } from '../../tempDirs/createHappierTempDir.js';
import { readExecutablePlatform } from '../../process/executablePlatform.js';

import { normalizePublicReleaseRingId, type PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';

import { readAcquisitionFailureCause } from '../../firstPartyRuntime/acquisitionProgress.js';
import { getFirstPartyComponentCatalogEntry, type FirstPartyComponentId } from '../../firstPartyRuntime/componentCatalog.js';
import { assertValidFirstPartyVersionId } from '../../firstPartyRuntime/installLayout.js';
import { warnFirstPartyRetentionAfterInstallFailed } from '../../firstPartyRuntime/retentionWarning.js';
import {
  prepareFirstPartyComponentPayloadFromGitHubRelease,
  type PreparedFirstPartyComponentPayload,
} from '../../firstPartyRuntime/prepareFirstPartyComponentPayloadFromGitHubRelease.js';
import { SystemTaskExecutionError } from '../runSystemTask.js';
import type { GuestCliIdentityV1 } from '@happier-dev/protocol/features';
import {
  allowsManagedGuestCliSourcePayload,
  installManagedGuestCliViaRemoteDownload,
  readManagedGuestCliInstallIdentity,
  resolveManagedGuestCliSource,
  usesManagedGuestCliHomePayload,
  type ManagedGuestCliBuildTarget,
  type ManagedGuestCliLocalBuildPayload,
  type ManagedGuestCliLocalBuildMetadata,
} from '../ssh/managedGuestCliSupplier.js';

import { createScpReadyPayloadArchive, createScpReadyReleasePayloadArchive } from './createScpReadyPayloadArchive.js';
import type { SystemTaskSshConnectionConfig } from './relayRuntimeKinds.js';
import {
  normalizeRemoteFirstPartyHomeDir,
  normalizeRemoteReleaseArch,
  normalizeRemoteReleaseOs,
  pruneRemoteFirstPartyVersions,
  readReusableRemoteFirstPartyVersion,
  readRemoteFirstPartyPromotionMetadata,
  resolveRemoteFirstPartyInstallLayout,
  resolveRemoteInstalledFirstPartyBinaryPath,
  sanitizeRemoteFirstPartyPathSegment,
  type RemoteFirstPartyPromotionMetadata,
} from '../ssh/remoteFirstPartyInstallPath.js';
import {
  buildRemoteSelfDownloadFirstPartyInstallCommand,
  executeRemoteSelfDownloadFirstPartyInstallPlan,
  resolveRemoteSelfDownloadFirstPartyInstallPlan,
  throwIfGuestCliLibatomicMissing,
  type RemoteSelfDownloadFirstPartyInstallPlan,
} from '../ssh/remoteSelfDownloadFirstPartyInstallCommand.js';
import { normalizeScpRemotePath } from '../ssh/scpRemotePath.js';
import { buildRemoteFirstPartyStagingCleanupCommand } from '../ssh/remoteFirstPartyStagingCleanup.js';
import { redactBugReportSensitiveText, trimBugReportTextToMaxBytes } from '@happier-dev/protocol/bugs/reports/redaction';
import { DEFAULT_COMMAND_CAPTURE_MAX_BYTES } from '../../process/commandCaptureBudget.js';

export {
  normalizeRemoteReleaseArch,
  normalizeRemoteReleaseOs,
  resolveRemoteInstalledFirstPartyBinaryPath,
} from '../ssh/remoteFirstPartyInstallPath.js';

export interface RemoteFirstPartyCommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

export interface RemoteFirstPartyInstallDeps {
  homeFetchImpl?: Parameters<typeof readManagedGuestCliInstallIdentity>[0]['homeFetchImpl'];
  resolveRemoteReleaseTarget: (params: Readonly<{
    ssh: SystemTaskSshConnectionConfig;
    knownHostsMode?: 'app' | 'system';
    signal?: AbortSignal;
  }>) => Promise<Readonly<{ os: 'linux' | 'darwin'; arch: 'x64' | 'arm64' }>>;
  runRemoteText: (params: Readonly<{
    ssh: SystemTaskSshConnectionConfig;
    remoteCommand: string;
    timeoutMs?: number | null;
    knownHostsMode?: 'app' | 'system';
    signal?: AbortSignal;
  }>) => Promise<RemoteFirstPartyCommandResult>;
  cleanupRemoteText?: (command: string) => Promise<RemoteFirstPartyCommandResult>;
  copyLocalDirectoryToRemote: (params: Readonly<{
    ssh: SystemTaskSshConnectionConfig;
    localPath: string;
    remotePath: string;
    knownHostsMode?: 'app' | 'system';
    signal?: AbortSignal;
  }>) => Promise<void>;
  preparePayload?: (params: Readonly<{
    componentId: FirstPartyComponentId;
    channel: PublicReleaseRingId;
    os: 'linux' | 'darwin';
    arch: 'x64' | 'arm64';
    versionId?: string;
    userAgent?: string;
    signal?: AbortSignal;
  }>) => Promise<PreparedFirstPartyComponentPayload>;
  resolveSelfDownloadInstallPlan?: (params: Readonly<{
    componentId: FirstPartyComponentId;
    channel: PublicReleaseRingId;
    os: 'linux' | 'darwin';
    arch: 'x64' | 'arm64';
    remoteHomeDir?: string;
    versionId?: string;
    runRemoteText: NonNullable<Parameters<typeof resolveRemoteSelfDownloadFirstPartyInstallPlan>[0]['runRemoteText']>;
  }>) => Promise<RemoteSelfDownloadFirstPartyInstallPlan>;
  now?: () => number;
}

function normalizeBootstrapReleaseChannel(raw: unknown): PublicReleaseRingId {
  return normalizePublicReleaseRingId(raw) || 'stable';
}

function assertRemotePayloadCommandSucceeded(result: RemoteFirstPartyCommandResult, phase: 'staging' | 'promotion'): void {
  if (result.status === 0) return;
  if (isDiskSpaceError(result.stderr)) {
    throw new SystemTaskExecutionError('remote_storage_full', 'The remote machine does not have enough free disk space to install Happier.');
  }
  throw new SystemTaskExecutionError('remote_command_failed',
    `Remote payload ${phase} failed (exit ${result.status}; stdout present ${result.stdout.length > 0}; stderr present ${result.stderr.length > 0}).`
      + (result.stderr ? `\n${trimBugReportTextToMaxBytes(redactBugReportSensitiveText(result.stderr), DEFAULT_COMMAND_CAPTURE_MAX_BYTES)}` : ''));
}

/** Flat payloads remain supported; collections select the guest, never the controller. */
async function resolveLocalCliPayloadDirectory(root: string, target: Readonly<{ os: 'linux' | 'darwin'; arch: 'x64' | 'arm64' }>): Promise<string> {
  try {
    const targetRoot = join(root, `${target.os}-${target.arch}`);
    if ((await stat(targetRoot)).isDirectory()) return targetRoot;
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') {
      throw new SystemTaskExecutionError('invalid_payload', 'The local CLI payload could not be read.');
    }
  }
  return root;
}

async function readLocalCliPayloadVersion(payloadRoot: string): Promise<string | undefined> {
  let text: string;
  try {
    text = await readFile(join(payloadRoot, 'package.json'), 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw new SystemTaskExecutionError('invalid_payload', 'The local CLI payload version could not be read.', { cause: error });
  }
  try {
    const metadata: unknown = JSON.parse(text);
    return metadata && typeof metadata === 'object' && 'version' in metadata && typeof metadata.version === 'string'
      ? metadata.version : undefined;
  } catch {
    return undefined;
  }
}

async function resolveLocalCliPayloadRoot(root: string, target: Readonly<{ os: 'linux' | 'darwin'; arch: 'x64' | 'arm64' }>): Promise<string> {
  const targetId = `${target.os}-${target.arch}`;
  const payloadRoot = await resolveLocalCliPayloadDirectory(root, target);
  const binaryPath = join(payloadRoot, getFirstPartyComponentCatalogEntry('happier-cli').binaryRelativePath);
  let executable: Awaited<ReturnType<typeof readExecutablePlatform>>;
  try {
    if (!(await stat(binaryPath)).isFile()) throw new Error('Not a file');
    await access(binaryPath, constants.R_OK);
    executable = await readExecutablePlatform(binaryPath);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      throw new SystemTaskExecutionError('guest_payload_missing', `The local CLI payload has no executable for ${targetId}.`);
    }
    throw new SystemTaskExecutionError('invalid_payload', 'The local CLI payload must contain a readable CLI executable.');
  }
  // An explicit operator script is interpreted on the guest. Native payloads
  // must match its ABI even when the guest could emulate a foreign executable.
  if (executable === 'script') return payloadRoot;
  if (executable?.os !== target.os || executable.arch !== target.arch) {
    throw new SystemTaskExecutionError('guest_architecture_unsupported', `The local CLI executable does not support ${targetId}. Prepare a matching guest payload and retry setup.`);
  }
  return payloadRoot;
}

/** The existing controller-local installer owns whether a payload collection is configured. */
export function readManagedGuestCliLocalPayloadRoot(): string {
  return String(process.env.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT ?? '').trim();
}

function readFinalizedLocalCliPayloadIdentity(root: string, target: ManagedGuestCliBuildTarget): string {
  let metadata: unknown;
  try { metadata = JSON.parse(process.env.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA ?? ''); }
  catch { throw new SystemTaskExecutionError('guest_cli_identity_unavailable', 'The source runtime has no finalized guest CLI payload identity.'); }
  if (!root || !metadata || typeof metadata !== 'object' || !('root' in metadata) || metadata.root !== root
    || !('identity' in metadata) || typeof metadata.identity !== 'string' || !/^[a-f0-9]{64}$/u.test(metadata.identity)) {
    throw new SystemTaskExecutionError('guest_cli_identity_unavailable', 'The source runtime guest CLI payload and identity do not match.');
  }
  const targetId = `${target.os}-${target.arch}`;
  let identity = metadata.identity;
  if ('targetIdentities' in metadata) {
    const identities = metadata.targetIdentities;
    if (!identities || typeof identities !== 'object' || !(targetId in identities)) {
      throw new SystemTaskExecutionError('guest_payload_missing', 'The source runtime has no guest CLI payload for this image target.');
    }
    const selected = Reflect.get(identities, targetId);
    if (typeof selected !== 'string' || !/^[a-f0-9]{64}$/u.test(selected)) {
      throw new SystemTaskExecutionError('guest_cli_identity_unavailable', 'The source runtime image target has no finalized CLI payload identity.');
    }
    identity = selected;
  }
  return identity;
}

async function readManagedGuestCliLocalBuildPayloadSource(target: ManagedGuestCliBuildTarget) {
  const root = readManagedGuestCliLocalPayloadRoot();
  const identity = readFinalizedLocalCliPayloadIdentity(root, target);
  const payloadRoot = await resolveLocalCliPayloadRoot(root, target);
  const versionId = await readLocalCliPayloadVersion(payloadRoot);
  if (!versionId) throw new SystemTaskExecutionError('guest_cli_version_unavailable', 'The source runtime CLI payload version is unavailable.');
  return { identity, versionId, target, payloadRoot };
}

/** Finalized target metadata only; no payload tree traversal, archive or encoded bytes. */
export async function readManagedGuestCliLocalBuildPayloadMetadata(target: ManagedGuestCliBuildTarget): Promise<ManagedGuestCliLocalBuildMetadata> {
  const { identity, versionId } = await readManagedGuestCliLocalBuildPayloadSource(target);
  return { identity, versionId, target };
}

/** Filesystem adapter for the portable image supplier; the source producer owns identity. */
export async function prepareManagedGuestCliLocalBuildPayload(target: ManagedGuestCliBuildTarget): Promise<ManagedGuestCliLocalBuildPayload> {
  const { identity, versionId, payloadRoot } = await readManagedGuestCliLocalBuildPayloadSource(target);
  const archive = await createScpReadyPayloadArchive(payloadRoot, identity);
  try {
    const bytes = await readFile(join(archive.archiveStageRoot, archive.archiveFileName));
    return { identity, versionId, target, archive: {
      contentsBase64: bytes.toString('base64'),
      sha256: archive.sha256,
    } };
  } finally { await archive.cleanup().catch(reportTempDirCleanupFailure); }
}

export type RemoteFirstPartyPayloadInstallDeps = Readonly<{
  homeFetchImpl?: RemoteFirstPartyInstallDeps['homeFetchImpl'];
  resolveRemoteReleaseTarget: (params: Omit<Parameters<RemoteFirstPartyInstallDeps['resolveRemoteReleaseTarget']>[0], 'ssh' | 'knownHostsMode'>) => ReturnType<RemoteFirstPartyInstallDeps['resolveRemoteReleaseTarget']>;
  runRemoteText: (params: Omit<Parameters<RemoteFirstPartyInstallDeps['runRemoteText']>[0], 'ssh' | 'knownHostsMode'>) => ReturnType<RemoteFirstPartyInstallDeps['runRemoteText']>;
  cleanupRemoteText?: (command: string) => Promise<RemoteFirstPartyCommandResult>;
  copyLocalDirectoryToRemote: (params: Omit<Parameters<RemoteFirstPartyInstallDeps['copyLocalDirectoryToRemote']>[0], 'ssh' | 'knownHostsMode'>) => Promise<void>;
  transferHomeArchive?: (params: Readonly<{ path: string; chunks: AsyncIterable<Uint8Array>; signal?: AbortSignal }>) => Promise<void>;
  preparePayload?: RemoteFirstPartyInstallDeps['preparePayload'];
  resolveSelfDownloadInstallPlan?: RemoteFirstPartyInstallDeps['resolveSelfDownloadInstallPlan'];
  now?: () => number;
}>;

export async function installRemoteFirstPartyComponent(params: Readonly<{
  componentId: FirstPartyComponentId;
  channel?: string;
  ssh: SystemTaskSshConnectionConfig;
  knownHostsMode?: 'app' | 'system';
  installerBinaryPath?: string;
  remoteHomeDir?: string;
  strategy?: 'scp-upload' | 'remote-self-download';
  requireHomePayload?: boolean;
  guestCli?: GuestCliIdentityV1;
  homeUrl?: string;
  signal?: AbortSignal;
  onPhase?(phase: 'prepare' | 'archive' | 'transfer' | 'promote'): void;
}>, deps: RemoteFirstPartyInstallDeps): Promise<Readonly<{ binaryPath: string; versionId: string; source: string | null }>> {

  return await installRemoteFirstPartyComponentPayload(params, {
    ...deps,
    resolveRemoteReleaseTarget: async (request) => deps.resolveRemoteReleaseTarget({ ...request, ssh: params.ssh, knownHostsMode: params.knownHostsMode }),
    runRemoteText: async (request) => deps.runRemoteText({ ...request, ssh: params.ssh, knownHostsMode: params.knownHostsMode }),
    copyLocalDirectoryToRemote: async (request) => deps.copyLocalDirectoryToRemote({ ...request, ssh: params.ssh, knownHostsMode: params.knownHostsMode }),
  });
}

/** One binary payload installer; transports own only command and file IO. */
export async function installRemoteFirstPartyComponentPayload(
  params: Omit<Readonly<{
  componentId: FirstPartyComponentId;
  channel?: string;
  ssh: SystemTaskSshConnectionConfig;
  knownHostsMode?: 'app' | 'system';
  installerBinaryPath?: string;
  remoteHomeDir?: string;
  strategy?: 'scp-upload' | 'remote-self-download';
  requireHomePayload?: boolean;
  guestCli?: GuestCliIdentityV1;
  homeUrl?: string;
  preferGuestHomeArchiveDownload?: boolean;
  signal?: AbortSignal;
  onPhase?(phase: 'prepare' | 'archive' | 'transfer' | 'promote'): void;
  onPromotionBranch?(metadata: RemoteFirstPartyPromotionMetadata): void;
}>, 'ssh' | 'knownHostsMode'>,
  deps: RemoteFirstPartyPayloadInstallDeps,
): Promise<Readonly<{ binaryPath: string; versionId: string; source: string | null }>> {
  const resolvedDeps = {
    preparePayload: async (payloadParams: Parameters<NonNullable<RemoteFirstPartyInstallDeps['preparePayload']>>[0]) => await prepareFirstPartyComponentPayloadFromGitHubRelease(payloadParams),
    resolveSelfDownloadInstallPlan: async (planParams: Parameters<NonNullable<RemoteFirstPartyInstallDeps['resolveSelfDownloadInstallPlan']>>[0]) => await resolveRemoteSelfDownloadFirstPartyInstallPlan(planParams),
    now: () => Date.now(),
    ...deps,
  } satisfies RemoteFirstPartyPayloadInstallDeps;
  const channel = normalizeBootstrapReleaseChannel(params.channel);
  let localCliPayloadRoot = params.componentId === 'happier-cli' && allowsManagedGuestCliSourcePayload()
    && (params.requireHomePayload || channel !== 'alpha')
    ? readManagedGuestCliLocalPayloadRoot()
    : '';
  if (params.requireHomePayload && !params.homeUrl) {
    throw new SystemTaskExecutionError('guest_cli_identity_unavailable', 'Managed installation requires its selected Home URL.');
  }
  const remoteHomeDir = normalizeRemoteFirstPartyHomeDir(params.remoteHomeDir, channel);
  const runInstallText = (remoteCommand: string, timeoutMs?: number | null) => resolvedDeps.runRemoteText({
    remoteCommand, ...(timeoutMs === undefined ? {} : { timeoutMs }), ...(params.signal ? { signal: params.signal } : {}),
  });
  const pruneRemoteVersions = async (): Promise<Readonly<{ retainedVersionCount: number }>> => {
    const layout = resolveRemoteFirstPartyInstallLayout({ componentId: params.componentId, channel, versionId: 'current', remoteHomeDir });
    return await pruneRemoteFirstPartyVersions({
      layout,
      runRemoteText: runInstallText,
    });
  };
  params.signal?.throwIfAborted();
  params.onPhase?.('prepare');
  const cliHomeUrl = params.componentId === 'happier-cli' ? params.homeUrl : undefined;
  const targetPromise = resolvedDeps.resolveRemoteReleaseTarget({
    ...(params.signal ? { signal: params.signal } : {}),
  });
  const guestCliPromise = cliHomeUrl
    ? readManagedGuestCliInstallIdentity({ homeUrl: cliHomeUrl, requireHomePayload: params.requireHomePayload,
      guestCli: params.guestCli, signal: params.signal, homeFetchImpl: resolvedDeps.homeFetchImpl })
    : Promise.resolve(undefined);
  const [targetResult, guestCliResult] = await Promise.allSettled([targetPromise, guestCliPromise]);
  if (targetResult.status === 'rejected') throw targetResult.reason;
  if (guestCliResult.status === 'rejected') throw guestCliResult.reason;
  const target = targetResult.value;
  const guestCli = guestCliResult.value;
  if (cliHomeUrl && guestCli && usesManagedGuestCliHomePayload(guestCli) && (guestCli.payloads || !localCliPayloadRoot)) {
    params.onPhase?.('transfer');
    return await installManagedGuestCliViaRemoteDownload({ homeUrl: cliHomeUrl, channel, ...target,
      guestCli, remoteHomeDir: params.remoteHomeDir, signal: params.signal, homeFetchImpl: resolvedDeps.homeFetchImpl,
      cacheHomeArchive: !!resolvedDeps.transferHomeArchive,
      preferGuestHomeArchiveDownload: params.preferGuestHomeArchiveDownload,
      cleanupRemoteText: resolvedDeps.cleanupRemoteText,
      onPromote: () => params.onPhase?.('promote'),
      onPromotionBranch: params.onPromotionBranch,
      transferArchive: async ({ path, chunks }) => {
        if (resolvedDeps.transferHomeArchive) {
          await resolvedDeps.transferHomeArchive({ path, chunks, signal: params.signal });
          return;
        }
        const localStage = await mkdtemp(join(tmpdir(), 'happier-pinned-archive-'));
        try {
          const file = await open(join(localStage, 'archive'), 'w');
          try { for await (const chunk of chunks) await file.writeFile(chunk); }
          finally { await file.close(); }
          await resolvedDeps.copyLocalDirectoryToRemote({ localPath: localStage, remotePath: posix.dirname(path), signal: params.signal });
          const uploaded = posix.join(posix.dirname(path), basename(localStage), 'archive');
          assertRemotePayloadCommandSucceeded(await resolvedDeps.runRemoteText({
            remoteCommand: `mv -- ${safeBashSingleQuote(uploaded)} ${safeBashSingleQuote(path)}`, signal: params.signal,
          }), 'staging');
        } finally { await rm(localStage, { recursive: true, force: true }).catch(reportTempDirCleanupFailure); }
      },
      runRemoteText: runInstallText,
    });
  }
  let versionId: string | undefined;
  if (cliHomeUrl && guestCli) {
    const localPayloadDirectory = localCliPayloadRoot ? await resolveLocalCliPayloadDirectory(localCliPayloadRoot, target) : undefined;
    const localPayloadVersion = localPayloadDirectory ? await readLocalCliPayloadVersion(localPayloadDirectory) : undefined;
    const source = await resolveManagedGuestCliSource({
      homeUrl: cliHomeUrl, guestCli, channel,
      binaryPath: resolveRemoteInstalledFirstPartyBinaryPath({ componentId: params.componentId, channel, remoteHomeDir }),
      runRemoteText: runInstallText,
      signal: params.signal, localPayloadAvailable: !!localCliPayloadRoot, localPayloadVersion,
    });
    if (source.kind === 'public-release') {
      localCliPayloadRoot = '';
      versionId = source.versionId;
    }
  }
  const rethrowGuestPayloadFailure = (error: unknown): never => {
    if (readAcquisitionFailureCause(error) === 'release_archive_missing') {
      throw new SystemTaskExecutionError('guest_payload_missing', `The selected release has no ${params.componentId} payload for ${target.os}-${target.arch}.`);
    }
    throw error;
  };
  if (params.strategy === 'remote-self-download' && !localCliPayloadRoot) {
    const plan = await resolvedDeps.resolveSelfDownloadInstallPlan({
      componentId: params.componentId,
      channel,
      os: target.os,
      arch: target.arch,
      ...(versionId ? { versionId } : {}),
      runRemoteText: runInstallText,
      ...(params.remoteHomeDir ? { remoteHomeDir } : {}),
    }).catch(rethrowGuestPayloadFailure);
    params.onPhase?.('transfer');
    const installResult = await executeRemoteSelfDownloadFirstPartyInstallPlan({
      componentId: params.componentId, channel, remoteHomeDir, plan,
      keepNewer: !params.requireHomePayload && versionId === undefined,
      runRemoteText: runInstallText,
    });
    if (installResult.status !== 0) {
      assertRemotePayloadCommandSucceeded(installResult, 'promotion');
    }
    return {
      binaryPath: plan.binaryPath,
      versionId: installResult.keptVersion ?? plan.versionId,
      source: installResult.keptVersion ? null : plan.source,
    };
  }

  params.signal?.throwIfAborted();
  let prepared: PreparedFirstPartyComponentPayload;
  let archiveIdentity: string | undefined;
  if (localCliPayloadRoot) {
    const payloadRoot = await resolveLocalCliPayloadRoot(localCliPayloadRoot, target);
    try { archiveIdentity = readFinalizedLocalCliPayloadIdentity(localCliPayloadRoot, target); }
    catch (error) {
      // Operator-provided directories may have no producer-attested identity.
      if (!(error instanceof SystemTaskExecutionError)) throw error;
    }
    prepared = {
      componentId: params.componentId, channel, versionId: `local-${channel}-${resolvedDeps.now()}`,
      payloadRoot, source: `local-payload:${payloadRoot}`, cleanup: async () => undefined,
    };
  } else {
    prepared = await resolvedDeps.preparePayload({
      componentId: params.componentId,
      channel,
      os: target.os,
      arch: target.arch,
      ...(versionId ? { versionId } : {}),
      userAgent: 'happier-bootstrap',
      ...(params.signal ? { signal: params.signal } : {}),
    }).catch(rethrowGuestPayloadFailure);
  }

  try {
    if (params.componentId === 'happier-cli' || params.componentId === 'happier-daemon') {
      assertValidFirstPartyVersionId(prepared.versionId);
    }
    if (!params.requireHomePayload && versionId === undefined) {
      const layout = resolveRemoteFirstPartyInstallLayout({ componentId: params.componentId, channel, versionId: prepared.versionId, remoteHomeDir });
      const candidateVersion = localCliPayloadRoot ? await readLocalCliPayloadVersion(prepared.payloadRoot) : prepared.versionId;
      if (candidateVersion) {
        const keptVersion = await readReusableRemoteFirstPartyVersion({
          layout, candidateVersion,
          // Local builds can have distinct bytes under the same package version.
          reuseSameVersion: params.componentId === 'happier-cli' && !localCliPayloadRoot,
          runRemoteText: remoteCommand => resolvedDeps.runRemoteText({ remoteCommand, signal: params.signal }),
        });
        if (keptVersion) return { binaryPath: layout.binaryPath, versionId: keptVersion, source: null };
      }
    }
    params.signal?.throwIfAborted();
    params.onPhase?.('archive');
    const archive = localCliPayloadRoot
      ? createScpReadyPayloadArchive(prepared.payloadRoot, archiveIdentity)
      : createScpReadyReleasePayloadArchive(prepared.payloadRoot);
    const scpReadyPayload = await archive.catch((error: unknown) => {
      params.signal?.throwIfAborted();
      if (localCliPayloadRoot) throw new SystemTaskExecutionError('invalid_payload', 'The local CLI payload could not be prepared for delivery.', { cause: error });
      throw error;
    });
    const stageParent = `${remoteHomeDir}/bootstrap-staging/${sanitizeRemoteFirstPartyPathSegment(params.componentId)}-${sanitizeRemoteFirstPartyPathSegment(prepared.versionId)}-${resolvedDeps.now()}`;
    const cleanupStagingCommand = buildRemoteFirstPartyStagingCleanupCommand(quoteRemotePathWithHomeExpansion(stageParent));
    try {
      const prePrune = await pruneRemoteVersions();
      const stageParentForScp = normalizeScpRemotePath(stageParent);
      const stageResult = await resolvedDeps.runRemoteText({
                remoteCommand: `mkdir -p ${quoteRemotePathWithHomeExpansion(stageParent)}`,
        ...(params.signal ? { signal: params.signal } : {}),
      });
      assertRemotePayloadCommandSucceeded(stageResult, 'staging');
      params.onPhase?.('transfer');
      await resolvedDeps.copyLocalDirectoryToRemote({
                localPath: scpReadyPayload.archiveStageRoot,
        remotePath: stageParentForScp,
        ...(params.signal ? { signal: params.signal } : {}),
      });

      const remoteArchivePath = `${stageParent}/${basename(scpReadyPayload.archiveStageRoot)}/${scpReadyPayload.archiveFileName}`;
      const installCommand = buildRemoteSelfDownloadFirstPartyInstallCommand({
        componentId: params.componentId,
        channel,
        versionId: prepared.versionId,
        remoteHomeDir,
        os: target.os,
        managedGuest: params.componentId === 'happier-cli' && params.requireHomePayload === true,
        archivePath: remoteArchivePath,
        expectedSha256: scpReadyPayload.sha256,
        tracePromotion: !!params.onPromotionBranch,
      });

      params.onPhase?.('promote');
      const promotionResult = await resolvedDeps.runRemoteText({
        remoteCommand: [
          'set -eu',
          `cleanup() { ${cleanupStagingCommand}; }`,
          'trap cleanup EXIT',
          // Keep the shared installer's extraction trap separate from upload cleanup.
          `(${installCommand})`,
        ].join('; '),
        timeoutMs: null,
        ...(params.signal ? { signal: params.signal } : {}),
      });
      if (params.onPromotionBranch) {
        const metadata = readRemoteFirstPartyPromotionMetadata(promotionResult.stdout);
        if (metadata) params.onPromotionBranch(metadata);
      }
      throwIfGuestCliLibatomicMissing(promotionResult);
      assertRemotePayloadCommandSucceeded(promotionResult, 'promotion');
      // Finalized CLI payloads start from an empty version inventory in the
      // shell path, or prune through the embedded installer on fallback.
      if (!archiveIdentity && prePrune.retainedVersionCount > 1) await pruneRemoteVersions().catch(() => warnFirstPartyRetentionAfterInstallFailed());
    } catch (error) {
      // Promotion's remote trap cannot clean a transfer that never reaches it.
      // Cleanup must survive cancellation and preserve the original failure.
      await (resolvedDeps.cleanupRemoteText
        ? resolvedDeps.cleanupRemoteText(cleanupStagingCommand)
        : resolvedDeps.runRemoteText({ remoteCommand: cleanupStagingCommand })).catch(() => undefined);
      throw error;
    } finally {
      await scpReadyPayload.cleanup().catch(reportTempDirCleanupFailure);
    }

    return {
      binaryPath: resolveRemoteInstalledFirstPartyBinaryPath({ componentId: params.componentId, channel: params.channel, remoteHomeDir }),
      versionId: prepared.versionId,
      source: prepared.source,
    };
  } finally {
    await prepared.cleanup().catch(reportTempDirCleanupFailure);
  }
}
