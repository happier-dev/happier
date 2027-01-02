import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { GuestCliIdentityV1AnswerSchema, type GuestCliIdentityV1, type GuestCliPayloadV1 } from '@happier-dev/protocol/features';
import type { ManagedGuestCliBuildInputV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetPreparationBuildInputV1';
import { ManagedGuestCliBuildTargetV1Schema, projectMachineProvisionerGuestCommandFailure, type ManagedGuestCliBuildTargetV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { homeGuestCliVersionIdV1 } from '@happier-dev/protocol/machines/managed/homeGuestCliV1';
import { normalizePublicReleaseRingId, type PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';
import { GitHubReleaseRateLimitError } from '@happier-dev/release-runtime/github';
import { assertManagedGuestCliVersion, ManagedGuestCliReleaseError, resolveManagedGuestCliRelease } from '../../firstPartyRuntime/resolveManagedGuestCliRelease.js';
import { doesVersionMatchReleaseRing } from '../../update/releaseRingVersion.js';
import { resolveDescriptorApplicationOrigin } from '../../homeEnrollment/homeCarrierPolicy.js';
import { SystemTaskExecutionError } from '../runSystemTask.js';
import { projectGuestSharedLibraryFailure } from '../flows/remoteHomeEnrollmentFailure.js';
import { buildRemoteFirstPartyStagingCleanupCommand } from './remoteFirstPartyStagingCleanup.js';
import { quoteRemotePathWithHomeExpansion, safeBashSingleQuote } from '../../ssh/shellQuote.js';
import { REMOTE_SHA256_FILE_FUNCTION } from '../../ssh/shellSha256.js';
import { REMOTE_RELEASE_ARCHITECTURES, buildRemoteManagedGuestCliInstallRootCommand, resolveRemoteFirstPartyInstallLayout, resolveRemoteInstalledFirstPartyBinaryPath,
  type RemoteFirstPartyPromotionMetadata } from './remoteFirstPartyInstallPath.js';
import { buildRemoteSelfDownloadFirstPartyInstallCommand, executeRemoteSelfDownloadFirstPartyInstallPlan, resolveRemoteSelfDownloadFirstPartyInstallPlan,
  type RemoteSelfDownloadFirstPartyInstallPlan } from './remoteSelfDownloadFirstPartyInstallCommand.js';

type RemoteText = (command: string, timeoutMs?: number | null) => Promise<Readonly<{ status: number; stdout: string; stderr: string }>>;
type ManagedGuestCliHomeTransport = Readonly<{
  signal?: AbortSignal;
  /** Scoped transport for the selected Home only. */
  homeFetchImpl?: (input: string | URL, init?: RequestInit) => Promise<Response>;
  /** Default HTTP transport, including public releases. */
  fetchImpl?: Parameters<typeof resolveManagedGuestCliRelease>[0]['fetchImpl'];
}>;
declare const __HAPPIER_CONTROLLER_BUILD_ORIGIN__: 'official' | undefined;

export function allowsManagedGuestCliSourcePayload(): boolean {
  return typeof __HAPPIER_CONTROLLER_BUILD_ORIGIN__ === 'undefined' || __HAPPIER_CONTROLLER_BUILD_ORIGIN__ !== 'official';
}

export function usesManagedGuestCliHomePayload(
  identity: Pick<GuestCliIdentityV1, 'source'> | undefined,
  personRunsInstaller?: true,
): boolean {
  return identity?.source === 'home-payload' && (personRunsInstaller === true || allowsManagedGuestCliSourcePayload());
}

export type ManagedGuestCliHomePlacement = Readonly<{
  guestCli?: GuestCliIdentityV1;
} & ({ requireHomePayload: boolean; homeUrl: string } | { requireHomePayload?: false; homeUrl?: undefined })>;

export function resolveManagedGuestCliHomePlacement(input: Readonly<{
  homeUrl?: string;
  channel?: string;
  managedEnrollment?: boolean;
  guestCli?: GuestCliIdentityV1;
}>): ManagedGuestCliHomePlacement {
  if (!input.homeUrl) return {};
  if (input.managedEnrollment || input.channel !== 'alpha') {
    return { requireHomePayload: true, homeUrl: input.homeUrl, ...(input.guestCli ? { guestCli: input.guestCli } : {}) };
  }
  // Standalone alpha can use its own rolling release if the Home has no readable identity.
  return allowsManagedGuestCliSourcePayload() ? {} : { requireHomePayload: false, homeUrl: input.homeUrl };
}

export async function readManagedGuestCliInstallIdentity(input: ManagedGuestCliHomeTransport & Readonly<{
  homeUrl: string;
  requireHomePayload?: boolean;
  guestCli?: GuestCliIdentityV1;
}>): Promise<GuestCliIdentityV1 | undefined> {
  if (input.requireHomePayload !== false) return input.guestCli ?? await readManagedGuestCliIdentity(input);
  try {
    return await readManagedGuestCliIdentity(input);
  } catch {
    input.signal?.throwIfAborted();
    // Optional discovery leaves older alpha setup on the existing signed release path.
    return undefined;
  }
}

const REMOTE_STAGE_CREATION_REFUSED = 73; // EX_CANTCREAT
export type ManagedGuestCliSourceRequest = ManagedGuestCliHomeTransport & Readonly<{
  homeUrl: string;
  /** Source captured by this install's admission, when supplied. */
  guestCli?: GuestCliIdentityV1;
  channel?: string;
  binaryPath: string;
  runRemoteText: RemoteText;
  localPayloadAvailable?: boolean;
  localPayloadVersion?: string;
}>;

export async function readManagedGuestCliIdentity(input: ManagedGuestCliHomeTransport & Readonly<{ homeUrl: string }>): Promise<GuestCliIdentityV1> {
  return (await readManagedGuestCliHome(input)).identity;
}

async function readManagedGuestCliHome(input: ManagedGuestCliHomeTransport & Readonly<{ homeUrl: string }>) {
  input.signal?.throwIfAborted();
  const response = await (input.homeFetchImpl ?? input.fetchImpl ?? globalThis.fetch)(`${input.homeUrl.replace(/\/+$/u, '')}/v1/features`, {
    method: 'GET', credentials: 'omit', redirect: 'error', signal: input.signal,
  });
  if (!response.ok) throw new SystemTaskExecutionError('guest_cli_identity_unavailable', `The Home guest CLI identity could not be read (HTTP ${response.status}).`);
  const body: unknown = await response.json();
  const capabilities = body && typeof body === 'object' && 'capabilities' in body ? body.capabilities : undefined;
  const parsed = GuestCliIdentityV1AnswerSchema.safeParse(capabilities && typeof capabilities === 'object' && 'guestCli' in capabilities ? capabilities.guestCli : undefined);
  if (!parsed.success) throw new SystemTaskExecutionError('guest_cli_identity_unavailable', 'This Home does not advertise a valid guest CLI source, release line and channel.');
  return { identity: parsed.data,
    descriptor: body && typeof body === 'object' && 'homeConnectionDescriptor' in body ? body.homeConnectionDescriptor : undefined };
}

/** Select only from this enrollment's frozen Home export; never refresh the pin beside a download. */
export function selectManagedGuestCliPayload(input: Readonly<{
  guestCli: GuestCliIdentityV1; homeUrl: string; target: ManagedGuestCliBuildTargetV1;
}>): GuestCliPayloadV1 {
  const payload = input.guestCli.source === 'home-payload' ? input.guestCli.payloads?.find(candidate =>
    candidate.target.os === input.target.os && candidate.target.arch === input.target.arch) : undefined;
  if (!payload) throw new SystemTaskExecutionError('guest_payload_missing', 'This Home does not offer Happier for this kind of computer.');
  const home = new URL(input.homeUrl);
  const url = new URL(payload.url, home);
  if (url.origin !== home.origin) {
    throw new SystemTaskExecutionError('guest_payload_missing', 'The admitted CLI archive does not belong to this Home.');
  }
  // The Home exporter advertises its application route without the deployment mount.
  if (payload.url.startsWith('/')) url.pathname = `${home.pathname.replace(/\/+$/u, '')}${url.pathname}`;
  return { ...payload, url: url.href };
}

/** One source and version decision for controller, Account-native and SSH installs. */
export async function resolveManagedGuestCliSource(input: ManagedGuestCliSourceRequest): Promise<
  Readonly<{ kind: 'home-payload' }> | Readonly<{ kind: 'public-release'; versionId: string }>
> {
  const identity = input.guestCli ?? await readManagedGuestCliIdentity(input);
  return await resolveManagedGuestCliInstallSource(input, identity, usesManagedGuestCliHomePayload(identity));
}

async function resolveManagedGuestCliInstallSource(input: ManagedGuestCliSourceRequest, identity: GuestCliIdentityV1, useHomePayload: boolean) {
  if (useHomePayload && !input.localPayloadAvailable) {
    throw new SystemTaskExecutionError('guest_payload_missing', 'This Home requires its guest CLI payload. Choose a connected controller that has the payload, then retry.');
  }
  if (useHomePayload && (identity.channel === 'alpha' || normalizePublicReleaseRingId(input.channel) === 'alpha')) {
    assertAlphaLocalPayloadVersion(identity, input.localPayloadVersion);
  }
  // An unreadable existing executable is not evidence that no CLI is installed.
  const binary = quoteRemotePathWithHomeExpansion(input.binaryPath);
  const installed = await input.runRemoteText(`if [ -e ${binary} ]; then ${binary} --version; elif [ -L ${binary} ]; then exit 1; else printf '%s\\n' managed_guest_cli_absent; fi`);
  input.signal?.throwIfAborted();
  if (installed.status !== 0 || !installed.stdout.trim()) {
    throw new SystemTaskExecutionError('guest_cli_version_unavailable', 'The installed guest CLI version could not be read; installation was not changed.');
  }
  const installedVersion = installed.stdout.trim() === 'managed_guest_cli_absent' ? undefined : installed.stdout.trim();
  return await selectManagedGuestCliSource(identity, useHomePayload, input, installedVersion);
}

function assertAlphaLocalPayloadVersion(identity: GuestCliIdentityV1, candidateVersion: string | undefined): void {
  if (identity.channel !== 'alpha' || (candidateVersion && !doesVersionMatchReleaseRing(candidateVersion, 'alpha'))) {
    throw new SystemTaskExecutionError('managed_guest_cli_release_line_mismatch', 'The controller CLI payload does not belong to this alpha Home release.');
  }
  try {
    assertManagedGuestCliVersion({ line: identity.line, candidateVersion: candidateVersion ?? '' });
  } catch (error) {
    if (error instanceof ManagedGuestCliReleaseError) {
      throw new SystemTaskExecutionError(error.code, error.message, { cause: error });
    }
    throw error;
  }
}

async function selectManagedGuestCliSource(identity: GuestCliIdentityV1, useHomePayload: boolean,
  input: Pick<ManagedGuestCliSourceRequest, 'channel' | 'localPayloadVersion' | 'signal' | 'fetchImpl'>
    & Readonly<{ preferredChannel?: PublicReleaseRingId }>,
  installedVersion?: string,
): Promise<Readonly<{ kind: 'home-payload' }> | Readonly<{ kind: 'public-release'; versionId: string }>> {
  const official = !allowsManagedGuestCliSourcePayload();
  try {
    if (useHomePayload) {
      if (installedVersion) assertManagedGuestCliVersion({ candidateVersion: input.localPayloadVersion ?? '', installedVersion });
      return { kind: 'home-payload' };
    }
    const profile = normalizePublicReleaseRingId(input.channel) || identity.channel;
    const release = await resolveManagedGuestCliRelease({
      line: identity.line, channel: identity.channel, installedVersion, signal: input.signal, fetchImpl: input.fetchImpl,
      officialInstall: official ? { profile, preferredChannel: input.preferredChannel ?? profile } : undefined,
    });
    return { kind: 'public-release', versionId: release.versionId };
  } catch (error) {
    if (official && error instanceof ManagedGuestCliReleaseError
      && error.code === 'managed_guest_cli_release_unavailable') {
      throw new SystemTaskExecutionError('managed_guest_cli_signed_release_missing',
        `No signed Happier release for this Home's version (${identity.line}) is published yet. Update the Home or the App to a released version.`,
        { cause: error });
    }
    if (error instanceof ManagedGuestCliReleaseError || error instanceof GitHubReleaseRateLimitError) {
      throw new SystemTaskExecutionError(error.code, error.message, { cause: error });
    }
    throw error;
  }
}

export type ManagedGuestCliBuildTarget = Readonly<ManagedGuestCliBuildTargetV1>;

/** Produced from the source runtime's finalized payload identity and canonical archive. */
export type ManagedGuestCliLocalBuildPayload = Readonly<{
  identity: string;
  versionId: string;
  target: ManagedGuestCliBuildTarget;
  archive: Readonly<{ contentsBase64: string; sha256: string }>;
}>;

export type ManagedGuestCliBuildInput = ManagedGuestCliBuildInputV1;

export type ManagedGuestCliLocalBuildMetadata = Pick<ManagedGuestCliLocalBuildPayload, 'identity' | 'versionId' | 'target'>;

type ManagedGuestCliBuildSourceRequest<Local extends ManagedGuestCliLocalBuildMetadata> = ManagedGuestCliHomeTransport & Readonly<{
  homeUrl: string;
  /** The Home itself already knows what it offers and does not ask over its own address. */
  guestCli?: GuestCliIdentityV1;
  /** Controller release preference. The prepared image still uses the Home’s profile. */
  preferredChannel?: PublicReleaseRingId;
  target?: Readonly<{ os: string; arch: string }>;
  guestDownload?: Readonly<{ homeId: string }>;
  readLocalPayload?: (target: ManagedGuestCliBuildTarget) => Promise<Local>;
}>;

async function resolveManagedGuestCliBuildSelection<Local extends ManagedGuestCliLocalBuildMetadata>(input: ManagedGuestCliBuildSourceRequest<Local>) {
  const parsedTarget = ManagedGuestCliBuildTargetV1Schema.safeParse({ os: input.target?.os, arch: input.target?.arch });
  if (!parsedTarget.success) {
    throw new SystemTaskExecutionError('guest_architecture_unsupported', 'Preparation requires an explicit supported image OS and architecture.');
  }
  const target = parsedTarget.data;
  const { identity, descriptor } = input.guestCli ? { identity: input.guestCli, descriptor: undefined } : await readManagedGuestCliHome(input);
  const { channel } = identity;
  const source = await selectManagedGuestCliSource(identity, usesManagedGuestCliHomePayload(identity), input);
  if (source.kind === 'public-release') {
    return { ...source, channel, target, identity: `public-release:${source.versionId}` };
  }
  if (input.guestDownload) {
    const parsed = HomeConnectionDescriptorV1Schema.safeParse(descriptor);
    const guestHomeUrl = parsed.success && parsed.data.homeServerIdentityId === input.guestDownload.homeId
      ? resolveDescriptorApplicationOrigin(parsed.data, 'remote') : null;
    if (!guestHomeUrl) {
      throw new SystemTaskExecutionError('guest_payload_missing', 'This Home has no advertised HTTPS endpoint for downloading the image CLI.');
    }
    const payload = selectManagedGuestCliPayload({ guestCli: identity, homeUrl: guestHomeUrl, target });
    return { kind: 'guest-download' as const, payload, channel, target,
      identity: `home-payload:${payload.sha256}`, versionId: homeGuestCliVersionIdV1(payload) };
  }
  // Match enrollment: the Home's pinned export takes precedence over controller material.
  if (identity.payloads) {
    const payload = selectManagedGuestCliPayload({ guestCli: identity, homeUrl: input.homeUrl, target });
    return { kind: 'home-archive' as const, payload, channel, target,
      identity: `home-payload:${payload.sha256}`, versionId: homeGuestCliVersionIdV1(payload) };
  }
  const local = await input.readLocalPayload?.(target);
  if (!local || local.target.os !== target.os || local.target.arch !== target.arch) {
    throw new SystemTaskExecutionError('guest_payload_missing', 'The Home CLI payload for this image target is unavailable.');
  }
  if (channel === 'alpha') assertAlphaLocalPayloadVersion(identity, local.versionId);
  return { kind: 'home-payload' as const, local, channel, target,
    identity: `home-payload:${local.identity}`, versionId: local.versionId };
}

/** Current acquisition identity, without preparing or encoding installation files. */
export async function resolveManagedGuestCliBuildIdentity(input: Omit<ManagedGuestCliBuildSourceRequest<ManagedGuestCliLocalBuildMetadata>, 'readLocalPayload'> & Readonly<{
  readLocalPayloadMetadata?: (target: ManagedGuestCliBuildTarget) => Promise<ManagedGuestCliLocalBuildMetadata>;
}>): Promise<ManagedGuestCliLocalBuildMetadata> {
  const selection = await resolveManagedGuestCliBuildSelection({ ...input, readLocalPayload: input.readLocalPayloadMetadata });
  return { identity: selection.identity, versionId: selection.versionId, target: selection.target };
}

/** Fresh, uncredentialed image input. No guest process, enrollment or Account material is read. */
export async function prepareManagedGuestCliBuildInput(input: Omit<ManagedGuestCliBuildSourceRequest<ManagedGuestCliLocalBuildPayload>, 'readLocalPayload'> & Readonly<{
  prepareLocalPayload?: (target: ManagedGuestCliBuildTarget) => Promise<ManagedGuestCliLocalBuildPayload>;
  remoteHomeDir?: string;
}>): Promise<ManagedGuestCliBuildInput> {
  const selection = await resolveManagedGuestCliBuildSelection({ ...input, readLocalPayload: input.prepareLocalPayload });
  const { channel, target } = selection;
  if (selection.kind === 'public-release') {
    const fetchImpl = input.fetchImpl ?? globalThis.fetch;
    const plan = await resolveRemoteSelfDownloadFirstPartyInstallPlan({ componentId: 'happier-cli', channel,
      versionId: selection.versionId, os: target.os, arch: target.arch, remoteHomeDir: input.remoteHomeDir, fetchImpl, managedGuest: true,
      readReleaseTextAsset: async url => {
        const response = await fetchImpl(url, { credentials: 'omit', signal: input.signal });
        if (!response.ok) throw new SystemTaskExecutionError('managed_guest_cli_release_unavailable', `The signed CLI integrity asset could not be read (HTTP ${response.status}).`);
        return await response.text();
      },
    });
    return { identity: selection.identity, versionId: plan.versionId, binaryPath: plan.binaryPath,
      installScript: plan.command, files: [] };
  }
  if (selection.kind === 'guest-download' || selection.kind === 'home-archive') {
    const archivePath = selection.kind === 'home-archive' ? 'happier-cli-payload.tar.gz' : undefined;
    const plan = buildManagedGuestCliPayloadInstallPlan({ guestCliPayload: selection.payload, channel,
      remoteHomeDir: input.remoteHomeDir, archivePath });
    const files = archivePath ? [{ path: archivePath, contentsBase64: Buffer.from(await (
      await readManagedGuestCliPayloadResponse(selection.payload, input)
    ).arrayBuffer()).toString('base64') }] : [];
    return { identity: selection.identity, versionId: plan.versionId, binaryPath: plan.binaryPath,
      installScript: plan.command, files };
  }
  const { local } = selection;
  const versionId = `local-${local.identity}`;
  const layout = resolveRemoteFirstPartyInstallLayout({ componentId: 'happier-cli', channel, versionId, remoteHomeDir: input.remoteHomeDir });
  const archivePath = 'happier-cli-payload.tar.gz';
  const installScript = buildRemoteSelfDownloadFirstPartyInstallCommand({
    componentId: 'happier-cli', channel, versionId, remoteHomeDir: input.remoteHomeDir,
    archivePath, expectedSha256: local.archive.sha256, managedGuest: true, os: target.os,
  });
  return { identity: selection.identity, versionId: selection.versionId, binaryPath: layout.binaryPath,
    installScript, files: [{ path: archivePath, contentsBase64: local.archive.contentsBase64 }] };
}

/** Consumers with this installer can use the Home's pinned export without a controller. */
export const MANAGED_GUEST_CLI_REMOTE_PAYLOAD_CAPABILITIES = { remotePayloadAvailable: true } as const;

/** One pinned-archive plan for managed installs and copied personal setup commands. */
function buildManagedGuestCliPayloadInstallPlan(input: Readonly<{
  guestCliPayload: GuestCliPayloadV1;
  channel: string;
  remoteHomeDir?: string;
  managedGuest?: boolean;
  archivePath?: string;
  archiveCacheDir?: string;
  tracePromotion?: boolean;
}>): RemoteSelfDownloadFirstPartyInstallPlan {
  const payload = input.guestCliPayload;
  const versionId = homeGuestCliVersionIdV1(payload);
  return {
    binaryPath: resolveRemoteInstalledFirstPartyBinaryPath({ componentId: 'happier-cli', channel: input.channel, remoteHomeDir: input.remoteHomeDir }),
    versionId, source: 'home-payload', command: buildRemoteSelfDownloadFirstPartyInstallCommand({
      componentId: 'happier-cli', channel: input.channel, versionId, remoteHomeDir: input.remoteHomeDir,
      managedGuest: input.managedGuest ?? true,
      os: payload.target.os,
      expectedSha256: payload.sha256,
      tracePromotion: input.tracePromotion,
      ...(input.archivePath ? { archivePath: input.archivePath } : {
        archive: { name: `happier-${payload.target.os}-${payload.target.arch}.tar.gz`, url: payload.url },
      }),
      ...(input.archiveCacheDir ? { archiveCacheDir: input.archiveCacheDir } : {}),
    }),
  };
}

/** Prepare the pinned installer before the caller supplies its shell-quoted CLI arguments. */
export function prepareManagedGuestCliPayloadInstallAndRunCommand(input: Readonly<{
  homeUrl: string;
  guestCli: GuestCliIdentityV1;
  os: 'linux' | 'darwin';
}>): ((runCommand: string, environment?: string) => string) | null {
  const payloads = input.guestCli.payloads?.filter(payload => payload.target.os === input.os) ?? [];
  if (!payloads.length) return null;
  const branches = payloads.map(payload => {
    const selected = selectManagedGuestCliPayload({ guestCli: input.guestCli, homeUrl: input.homeUrl, target: payload.target });
    const plan = buildManagedGuestCliPayloadInstallPlan({ guestCliPayload: selected, channel: input.guestCli.channel, managedGuest: false });
    const layout = resolveRemoteFirstPartyInstallLayout({ componentId: 'happier-cli', channel: input.guestCli.channel, versionId: plan.versionId });
    const binary = quoteRemotePathWithHomeExpansion(plan.binaryPath);
    // Promotion selects a version only once it is complete, so the selected one needs no second download.
    const installed = `[ ${quoteRemotePathWithHomeExpansion(layout.versionDir)} -ef ${quoteRemotePathWithHomeExpansion(layout.currentPath)} ] && [ -x ${binary} ]`;
    const architecture = REMOTE_RELEASE_ARCHITECTURES.find(target => target.arch === payload.target.arch)!;
    const pattern = architecture.aliases.map(alias => `*${input.os}*/${alias}`).join('|');
    // The download itself is silent and large, so the person who pasted this is told first.
    // The install subshell settles its staging cleanup before invoking personal setup.
    return { binary, install: `${pattern}) { { ${installed}; } || { printf '%s\\n' 'Installing Happier. The download can take a few minutes.' >&2; (${plan.command}); }; } && exec` };
  });
  return (runCommand, environment) => `(case "$(uname -s | tr '[:upper:]' '[:lower:]')/$(uname -m | tr '[:upper:]' '[:lower:]')" in ${branches.map(branch => `${branch.install} ${environment ? `env ${environment} ` : ''}${branch.binary} ${runCommand} ;;`).join(' ')} *) printf '%s\\n' guest_payload_missing >&2; exit 1 ;; esac)`;
}

/** Transfer the admitted Home archive, then verify it inside the guest before promotion. */
export async function installManagedGuestCliViaRemoteDownload(input: ManagedGuestCliHomeTransport & Readonly<{
  homeUrl: string;
  channel: string;
  os: 'linux' | 'darwin';
  arch: 'x64' | 'arm64';
  remoteHomeDir?: string;
  runRemoteText: RemoteText;
  cleanupRemoteText?: RemoteText;
  onPromote?(): void;
  onPromotionBranch?(metadata: RemoteFirstPartyPromotionMetadata): void;
  cacheHomeArchive?: boolean;
  preferGuestHomeArchiveDownload?: boolean;
  /** Existing file/exec transport; no Home HTTP client is required on the guest. */
  transferArchive?: (input: Readonly<{ path: string; chunks: AsyncIterable<Uint8Array> }>) => Promise<void>;
  /** The admitted source-Home snapshot; this supplier selects its probed target once. */
  guestCli?: GuestCliIdentityV1;
}>): Promise<Readonly<{ binaryPath: string; versionId: string; source: string }>> {
  const binaryPath = resolveRemoteInstalledFirstPartyBinaryPath({ componentId: 'happier-cli', channel: input.channel, remoteHomeDir: input.remoteHomeDir });
  input.signal?.throwIfAborted();
  const guestCli = input.guestCli ?? await readManagedGuestCliIdentity(input);
  const guestCliPayload = usesManagedGuestCliHomePayload(guestCli)
    ? selectManagedGuestCliPayload({ guestCli, homeUrl: input.homeUrl, target: { os: input.os, arch: input.arch } }) : undefined;
  let cleanupUpload: string | undefined;
  try {
    let plan: RemoteSelfDownloadFirstPartyInstallPlan;
    let versionsDirKnownAbsent = false;
    if (guestCliPayload) {
      if (!input.transferArchive) throw new SystemTaskExecutionError('guest_payload_missing', 'The admitted install transport cannot deliver this Home archive.');
      const layout = resolveRemoteFirstPartyInstallLayout({ componentId: 'happier-cli', channel: input.channel,
        versionId: homeGuestCliVersionIdV1(guestCliPayload), remoteHomeDir: input.remoteHomeDir });
      // Retain one compressed archive per install root. The advertised digest
      // is the lookup key. A private hard link pins the checked bytes for this
      // attempt even if another admitted version replaces the slot.
      const archiveCacheDir = input.cacheHomeArchive ? `${layout.installRoot}/bootstrap-archive-cache` : undefined;
      const uploadRoot = archiveCacheDir ? layout.installRoot : layout.remoteHomeDir;
      const url = new URL(guestCliPayload.url);
      const downloadInGuest = input.preferGuestHomeArchiveDownload && url.protocol === 'https:'
        && !url.username && !url.password && !url.search && !url.hash;
      // Own the stage name before sending the command so an aborted transport
      // can retire it even when the guest never returns its absolute path.
      const directStage = downloadInGuest
        ? quoteRemotePathWithHomeExpansion(`${uploadRoot}/bootstrap-upload.${globalThis.crypto.randomUUID()}`) : undefined;
      if (directStage) {
        cleanupUpload = `if [ -e ${directStage} ]; then ${buildRemoteFirstPartyStagingCleanupCommand(directStage)}; fi`;
      }
      const stageTemplate = quoteRemotePathWithHomeExpansion(`${uploadRoot}/bootstrap-upload.XXXXXXXX`);
      const quotedVersionsDir = quoteRemotePathWithHomeExpansion(layout.versionsDir);
      const staged = await input.runRemoteText([
        'set -eu',
        archiveCacheDir ? buildRemoteManagedGuestCliInstallRootCommand(layout) : `mkdir -p ${quoteRemotePathWithHomeExpansion(uploadRoot)}`,
        directStage ? `umask 077; stage=${directStage}; mkdir "$stage" || exit ${REMOTE_STAGE_CREATION_REFUSED}` : `stage="$(mktemp -d ${stageTemplate})"`,
        'printf "%s\\n" "$stage"',
        `if [ ! -e ${quotedVersionsDir} ] && [ ! -L ${quotedVersionsDir} ]; then printf '%s\\n' versions_absent; fi`,
        ...(archiveCacheDir ? [
          REMOTE_SHA256_FILE_FUNCTION,
          `cache=${quoteRemotePathWithHomeExpansion(`${archiveCacheDir}/current`)}`,
          `if [ -f "$cache" ] && [ ! -L "$cache" ] && ln "$cache" "$stage/archive"; then if [ "$(sha256_file "$stage/archive")" = '${guestCliPayload.sha256}' ]; then printf '%s\\n' cached; exit 0; else rm -f -- "$stage/archive"; fi; fi`,
        ] : []),
        // The shell opens the archive so cleanup can unlink it even if curl
        // keeps running after the provider drops its response.
        ...(directStage ? [
          `curl -q --silent --fail --globoff --location --max-redirs 0 --proto '=https' -- ${safeBashSingleQuote(url.href)} > "$stage/archive" 2>/dev/null`,
        ] : []),
      ].join('; '), archiveCacheDir || directStage ? null : undefined);
      const [stage, ...stageFlags] = staged.stdout.trim().split('\n');
      const cacheStatus = stageFlags.includes('cached') ? 'cached' : undefined;
      versionsDirKnownAbsent = stageFlags.includes('versions_absent');
      if (!stage || (!directStage && staged.status !== 0)) {
        // A refused exclusive mkdir can have found someone else's directory.
        if (staged.status === REMOTE_STAGE_CREATION_REFUSED) cleanupUpload = undefined;
        input.signal?.throwIfAborted();
        throw new SystemTaskExecutionError('remote_command_failed', 'Guest CLI archive staging failed.');
      }
      cleanupUpload = buildRemoteFirstPartyStagingCleanupCommand(safeBashSingleQuote(stage));
      const archivePath = `${stage}/archive`;
      input.signal?.throwIfAborted();
      if (cacheStatus !== 'cached' && (!directStage || staged.status !== 0)) {
        // Curl 5/6/7/35 are proxy DNS, DNS, connection and TLS handshake failures.
        // Shell 127 means curl is missing. The controller authenticates HTTPS itself.
        if (directStage && ![5, 6, 7, 35, 127].includes(staged.status)) {
          throw new SystemTaskExecutionError('guest_payload_missing', `The guest could not download the admitted Home CLI archive (exit ${staged.status}).`);
        }
        const response = await readManagedGuestCliPayloadResponse(guestCliPayload, input);
        await input.transferArchive({ path: archivePath, chunks: readArchiveChunks(response) });
      }
      input.signal?.throwIfAborted();
      plan = buildManagedGuestCliPayloadInstallPlan({ guestCliPayload,
        channel: input.channel, remoteHomeDir: input.remoteHomeDir, archivePath,
        tracePromotion: !!input.onPromotionBranch,
        ...(cacheStatus === 'cached' ? {} : { archiveCacheDir }) });
      // The install subshell owns extraction staging. Once it succeeds, retire
      // the upload in the same guest invocation without changing its exit status.
      plan = { ...plan, command: [
        `(${plan.command})`,
        'promotion_status=$?',
        `if [ "$promotion_status" -eq 0 ]; then ${cleanupUpload}; fi`,
        'exit "$promotion_status"',
      ].join('\n') };
    } else {
      const source = await resolveManagedGuestCliInstallSource({ ...input, binaryPath }, guestCli, false);
      if (source.kind !== 'public-release') throw new SystemTaskExecutionError('guest_payload_missing', 'The Home guest CLI payload is unavailable to this transport.');
      plan = await resolveRemoteSelfDownloadFirstPartyInstallPlan({ componentId: 'happier-cli', channel: normalizePublicReleaseRingId(input.channel) ?? 'stable',
        versionId: source.versionId, os: input.os, arch: input.arch, remoteHomeDir: input.remoteHomeDir,
        runRemoteText: input.runRemoteText, ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}) });
    }
    input.signal?.throwIfAborted();
    input.onPromote?.();
    const result = await executeRemoteSelfDownloadFirstPartyInstallPlan({ componentId: 'happier-cli', channel: input.channel, remoteHomeDir: input.remoteHomeDir,
      plan, runRemoteText: input.runRemoteText, onPromotionBranch: input.onPromotionBranch,
      ...(versionsDirKnownAbsent ? { versionsDirKnownAbsent: true } : {}) });
    if (result.status !== 0) {
      const nativeCause = projectMachineProvisionerGuestCommandFailure({
        command: 'run', exitCode: result.status, stderr: projectGuestSharedLibraryFailure(result.stderr),
      });
      throw new SystemTaskExecutionError('remote_command_failed', `Guest CLI promotion failed (exit ${result.status}).`, {
        details: { kind: 'managedNative', nativeCause },
      });
    }
    cleanupUpload = undefined;
    return { binaryPath: plan.binaryPath, versionId: plan.versionId, source: plan.source };
  } finally {
    if (cleanupUpload) await (input.cleanupRemoteText ?? input.runRemoteText)(cleanupUpload).catch(() => undefined);
  }
}

async function readManagedGuestCliPayloadResponse(payload: GuestCliPayloadV1, input: ManagedGuestCliHomeTransport): Promise<Response> {
  const response = await (input.homeFetchImpl ?? input.fetchImpl ?? globalThis.fetch)(payload.url, {
    credentials: 'omit', redirect: 'error', signal: input.signal,
  });
  if (!response.ok) throw new SystemTaskExecutionError('guest_payload_missing', `The admitted Home CLI archive could not be read (HTTP ${response.status}).`);
  return response;
}

async function* readArchiveChunks(response: Response): AsyncGenerator<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) {
    yield new Uint8Array(await response.arrayBuffer());
    return;
  }
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) return;
      yield next.value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
