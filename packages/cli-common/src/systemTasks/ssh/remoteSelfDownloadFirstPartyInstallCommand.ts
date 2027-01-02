import { ReleaseAssetError, resolveReleaseAssetBundle } from '@happier-dev/release-runtime/assets';
import { normalizePublicReleaseRingId, type PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';
import { lookupSha256 } from '@happier-dev/release-runtime/checksums';
import { fetchGitHubReleaseByTag, GitHubReleaseRateLimitError } from '@happier-dev/release-runtime/github';
import { formatGuestCliLibatomicFailure, GUEST_CLI_LIBATOMIC_INSTALL_COMMANDS, GUEST_CLI_LIBATOMIC_MISSING,
  readGuestCliLibatomicInstallCommand } from '@happier-dev/protocol/ssh/commandFailure';
import { SystemTaskExecutionError } from '../runSystemTask.js';

import {
  getFirstPartyComponentCatalogEntry,
  resolveFirstPartyComponentPublicReleaseVariant,
  type FirstPartyComponentId,
} from '../../firstPartyRuntime/componentCatalog.js';
import { describeReleaseCheckFailure, readAcquisitionFailureCause } from '../../firstPartyRuntime/acquisitionProgress.js';
import { resolveFirstPartyReleaseArtifactSource } from '../../firstPartyRuntime/releaseArtifactSource.js';
import { warnFirstPartyRetentionAfterInstallFailed } from '../../firstPartyRuntime/retentionWarning.js';
import { quoteRemotePathWithHomeExpansion, safeBashSingleQuote } from '../../ssh/shellQuote.js';
import { REMOTE_SHA256_FILE_FUNCTION } from '../../ssh/shellSha256.js';
import { buildLinuxGuestCliLibrarySetupCommand } from './remoteBootstrapCommandBuilder.js';
import { buildRemoteFirstPartyStagingCleanupCommand } from './remoteFirstPartyStagingCleanup.js';
import {
  buildRemoteFirstPartyPromotionCommand,
  buildRemoteManagedGuestCliStagingCommand,
  pruneRemoteFirstPartyVersions,
  readReusableRemoteFirstPartyVersion,
  readRemoteFirstPartyPromotionMetadata,
  resolveRemoteFirstPartyInstallLayout,
  resolveRemoteInstalledFirstPartyBinaryPath,
  type RemoteFirstPartyPromotionMetadata,
} from './remoteFirstPartyInstallPath.js';

type RemoteInstallAsset = Readonly<{
  name: string;
  url: string;
}>;

export type RemoteSelfDownloadFirstPartyInstallPlan = Readonly<{
  binaryPath: string;
  command: string;
  source: string;
  versionId: string;
}>;

/** Execute every self-download carrier through the same pre/post retention operation. */
export async function executeRemoteSelfDownloadFirstPartyInstallPlan(params: Readonly<{
  componentId: FirstPartyComponentId;
  channel?: string;
  remoteHomeDir?: string;
  plan: RemoteSelfDownloadFirstPartyInstallPlan;
  keepNewer?: boolean;
  runRemoteText: (command: string, timeoutMs?: number | null) => Promise<Readonly<{ status: number; stdout: string; stderr: string }>>;
  onPromotionBranch?(metadata: RemoteFirstPartyPromotionMetadata): void;
  /** Caller already verified in the staging command that versionsDir is absent and not a symlink. */
  versionsDirKnownAbsent?: boolean;
}>): Promise<Readonly<{ status: number; stdout: string; stderr: string; keptVersion?: string }>> {
  const layout = resolveRemoteFirstPartyInstallLayout({ ...params, versionId: params.plan.versionId });
  if (params.keepNewer && !params.versionsDirKnownAbsent) {
    const keptVersion = await readReusableRemoteFirstPartyVersion({
      layout, candidateVersion: params.plan.versionId, reuseSameVersion: params.componentId === 'happier-cli',
      runRemoteText: params.runRemoteText,
    });
    if (keptVersion) return { status: 0, stdout: '', stderr: '', keptVersion };
  }
  const prune = () => pruneRemoteFirstPartyVersions({ layout, runRemoteText: params.runRemoteText });
  const preRetainedVersionCount = params.versionsDirKnownAbsent ? 0 : (await prune()).retainedVersionCount;
  const result = await params.runRemoteText(params.plan.command, null);
  throwIfGuestCliLibatomicMissing(result);
  if (params.onPromotionBranch) {
    const metadata = readRemoteFirstPartyPromotionMetadata(result.stdout);
    if (metadata) params.onPromotionBranch(metadata);
  }
  // Installing 1 version onto <= 1 retained version leaves at most current + previous, both always retained.
  if (result.status === 0 && preRetainedVersionCount > 1) await prune().catch(() => warnFirstPartyRetentionAfterInstallFailed());
  return result;
}

/** Rebuild the refusal from the installer's fixed messages. Never pass guest stderr through. */
export function throwIfGuestCliLibatomicMissing(result: Readonly<{ status: number; stderr: string }>): void {
  if (result.status !== 1) return;
  for (const line of result.stderr.split(/\r?\n/u)) {
    const command = readGuestCliLibatomicInstallCommand(line);
    if (command || line === formatGuestCliLibatomicFailure()) {
      throw new SystemTaskExecutionError(GUEST_CLI_LIBATOMIC_MISSING, formatGuestCliLibatomicFailure(command));
    }
  }
}

type FetchImpl = NonNullable<Parameters<typeof fetchGitHubReleaseByTag>[0]['fetchImpl']>;
type VerifyMinisignImpl = typeof import('@happier-dev/release-runtime/minisign').verifyMinisign;

const REMOTE_DOWNLOAD_FUNCTION = 'if command -v curl >/dev/null 2>&1; then download() { curl -fsSL "$1" -o "$2"; }; elif command -v wget >/dev/null 2>&1; then download() { wget -qO "$2" "$1"; }; else echo "missing required command: curl or wget" >&2; exit 127; fi';

function normalizeChannel(value: unknown): PublicReleaseRingId {
  return normalizePublicReleaseRingId(value) || 'stable';
}

async function readRemoteReleaseTextAsset(params: Readonly<{
  url: string;
  runRemoteText: (command: string) => Promise<Readonly<{ status: number; stdout: string; stderr: string }>>;
}>): Promise<string> {
  // The guest already downloads the archive. Read its signed integrity files
  // through that same transport: GitHub download redirects do not support CORS.
  const url = safeBashSingleQuote(params.url);
  const result = await params.runRemoteText(`${REMOTE_DOWNLOAD_FUNCTION}; download ${url} -`);
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || '[native-ssh-bootstrap] failed to download release asset');
  }
  return result.stdout;
}

export function buildRemoteSelfDownloadFirstPartyInstallCommand(params: Readonly<{
  componentId: FirstPartyComponentId;
  channel?: string;
  versionId: string;
  archiveCacheDir?: string;
  expectedSha256: string;
  /** The target selected by the acquisition or probed by the install transport. */
  os?: 'linux' | 'darwin' | 'win32';
  remoteHomeDir?: string;
  managedGuest?: boolean;
  tracePromotion?: boolean;
}> & (
  Readonly<{ archive: RemoteInstallAsset; archivePath?: never }>
  | Readonly<{ archivePath: string; archive?: never }>
)): string {
  const channel = normalizeChannel(params.channel);
  const layout = resolveRemoteFirstPartyInstallLayout({
    componentId: params.componentId,
    channel,
    versionId: params.versionId,
    remoteHomeDir: params.remoteHomeDir,
  });
  const managedGuestStaged = params.managedGuest === true && params.componentId === 'happier-cli';
  const expectedSha256 = String(params.expectedSha256 ?? '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/u.test(expectedSha256)) {
    throw new Error('[native-ssh-bootstrap] expectedSha256 must be a SHA-256 hex digest.');
  }

  return [
    'set -eu',
    'require_cmd() { command -v "$1" >/dev/null 2>&1 || { echo "missing required command: $1" >&2; exit 127; }; }',
    'require_cmd tar',
    ...(params.archivePath === undefined ? [REMOTE_DOWNLOAD_FUNCTION] : []),
    REMOTE_SHA256_FILE_FUNCTION,
    ...(managedGuestStaged ? [buildRemoteManagedGuestCliStagingCommand(layout)] : [
      `mkdir -p ${quoteRemotePathWithHomeExpansion(layout.remoteHomeDir)} || exit $?`,
      `stage="$(mktemp -d ${quoteRemotePathWithHomeExpansion(`${layout.remoteHomeDir}/bootstrap-self-download.XXXXXX`)})" || exit $?`,
      `cleanup() { ${buildRemoteFirstPartyStagingCleanupCommand('"$stage"')}; }`,
      'trap cleanup EXIT',
    ]),
    ...(params.archivePath !== undefined ? [`archive_path=${quoteRemotePathWithHomeExpansion(params.archivePath)}`] : [
      'archive_path="$stage/archive"',
      `download ${safeBashSingleQuote(params.archive.url)} "$archive_path" || exit $?`,
    ]),
    `expected_sha=${safeBashSingleQuote(expectedSha256)}`,
    'actual_sha="$(sha256_file "$archive_path")" || exit $?',
    'if [ "$expected_sha" != "$actual_sha" ]; then printf "%s\\n" '
      + `${safeBashSingleQuote(describeReleaseCheckFailure({ cause: 'release_checksum_mismatch', details: 'checksum verification failed' }) ?? '')} >&2; exit 1; fi`,
    ...(params.archiveCacheDir ? [
      `cache_dir=${quoteRemotePathWithHomeExpansion(params.archiveCacheDir)}`,
      'mkdir -p -m 700 "$cache_dir" || exit $?',
      'test ! -L "$cache_dir" && test ! -d "$cache_dir/current" || exit 1',
      'ln "$archive_path" "$stage/verified-archive"',
      'mv -f -- "$stage/verified-archive" "$cache_dir/current"',
    ] : []),
    'extract_root="$stage/extract"',
    'mkdir -p "$extract_root" || exit $?',
    // On a full disk tar complains once per file, more than one SSH command may print. The first lines name the cause.
    `tar_errors="$(tar -xf "$archive_path" -C "$extract_root" 2>&1)" || { tar_status=$?; printf '%s\\n' "$tar_errors" | sed -n '1,20p' >&2; exit "$tar_status"; }`,
    'payload_root="$(find "$extract_root" -mindepth 1 -maxdepth 1 -type d | head -n 1)" || exit $?',
    'if [ -z "$payload_root" ]; then echo "release payload root not found" >&2; exit 1; fi',
    ...(params.componentId === 'happier-cli' && params.os === 'linux'
      ? [
          `if [ "$(id -u)" -eq 0 ]; then ${buildLinuxGuestCliLibrarySetupCommand()}; `
          + 'elif LC_ALL=C ldd "$payload_root"/happier 2>/dev/null | grep -Fq "libatomic.so.1 => not found"; then '
          + Object.entries(GUEST_CLI_LIBATOMIC_INSTALL_COMMANDS).map(([manager, command], index) =>
            `${index === 0 ? 'if' : 'elif'} command -v ${manager} >/dev/null 2>&1; then printf '%s\\n' ${safeBashSingleQuote(formatGuestCliLibatomicFailure(command))} >&2; `).join('')
          + `else printf '%s\\n' ${safeBashSingleQuote(formatGuestCliLibatomicFailure())} >&2; fi; exit 1; fi`,
        ]
      : []),
    buildRemoteFirstPartyPromotionCommand({
      layout,
      payloadRootExpression: '"$payload_root"',
      managedGuestStaged: managedGuestStaged && (params.os === 'linux' || params.os === 'darwin'),
      tracePromotion: params.tracePromotion,
      ...(params.componentId === 'happier-cli' || params.componentId === 'happier-daemon'
        ? { cliInstall: { componentId: params.componentId, channel, versionId: params.versionId, managedGuest: params.managedGuest } }
        : {}),
    }),
  ].join('; ');
}

export async function resolveRemoteSelfDownloadFirstPartyInstallPlan(
  params: Parameters<typeof resolveCheckedInstallPlan>[0],
): Promise<RemoteSelfDownloadFirstPartyInstallPlan> {
  return await resolveCheckedInstallPlan(params).catch((error: unknown) => {
    const message = describeReleaseCheckFailure({
      cause: readAcquisitionFailureCause(error), details: error instanceof Error ? error.message : String(error),
    });
    throw message ? new Error(message, { cause: error }) : error;
  });
}

async function resolveCheckedInstallPlan(params: Readonly<{
  componentId: FirstPartyComponentId;
  channel?: string;
  /** An admitted exact version uses its immutable component release tag. */
  versionId?: string;
  os: 'linux' | 'darwin';
  arch: 'x64' | 'arm64';
  githubRepo?: string;
  githubToken?: string;
  userAgent?: string;
  minisignPublicKey?: string;
  remoteHomeDir?: string;
  managedGuest?: boolean;
  fetchImpl?: FetchImpl;
  verifyMinisign?: VerifyMinisignImpl;
} & (
  | { readReleaseTextAsset: (url: string) => Promise<string>; runRemoteText?: (command: string) => Promise<Readonly<{ status: number; stdout: string; stderr: string }>> }
  | { readReleaseTextAsset?: undefined; runRemoteText: (command: string) => Promise<Readonly<{ status: number; stdout: string; stderr: string }>> }
)>): Promise<RemoteSelfDownloadFirstPartyInstallPlan> {
  const channel = normalizeChannel(params.channel);
  const component = getFirstPartyComponentCatalogEntry(params.componentId);
  const variant = resolveFirstPartyComponentPublicReleaseVariant({
    componentId: params.componentId,
    channel,
  });
  const source = resolveFirstPartyReleaseArtifactSource(params);
  const release = await fetchGitHubReleaseByTag({
    ...source,
    tag: params.versionId ? `${component.rollingReleasePrefix}-v${params.versionId}` : variant.releaseTag,
    transientNotFoundAttempts: 1,
    fetchImpl: params.fetchImpl ?? globalThis.fetch,
  }).catch((error: unknown) => {
    // Translate the release owner's closed refusal once into the task contract,
    // which all managed/SSH hosts already preserve without exposing raw output.
    if (error instanceof GitHubReleaseRateLimitError) throw new SystemTaskExecutionError(error.code, error.message);
    throw error;
  });
  const bundle = resolveReleaseAssetBundle({
    assets: (release as { assets?: unknown }).assets,
    product: component.releaseProductName,
    os: params.os,
    arch: params.arch,
    preferZipOnWindows: false,
  });
  if (params.versionId && bundle.version !== params.versionId) {
    throw new SystemTaskExecutionError('guest_payload_missing', 'The selected guest CLI release does not contain the exact requested version.');
  }
  const readTextAsset = params.readReleaseTextAsset ?? ((url: string) => readRemoteReleaseTextAsset({
    url, runRemoteText: params.runRemoteText!, // The input union requires exactly this boundary when no reader is supplied.
  }));
  const [checksumsText, checksumsSig] = params.readReleaseTextAsset
    ? await Promise.all([readTextAsset(bundle.checksums.url), readTextAsset(bundle.checksumsSig.url)])
    : [await readTextAsset(bundle.checksums.url), await readTextAsset(bundle.checksumsSig.url)];
  const { DEFAULT_MINISIGN_PUBLIC_KEY, verifyMinisign } = await import('@happier-dev/release-runtime/minisign');
  const verify = params.verifyMinisign ?? verifyMinisign;
  const minisignPublicKey = String(params.minisignPublicKey ?? '').trim() || DEFAULT_MINISIGN_PUBLIC_KEY;
  if (!verify({
    message: checksumsText,
    pubkeyFile: minisignPublicKey,
    sigFile: checksumsSig,
  })) {
    throw new ReleaseAssetError('release_signature_invalid', '[native-ssh-bootstrap] release checksums signature verification failed');
  }
  const expectedSha256 = lookupSha256({
    checksumsText,
    filename: bundle.archive.name,
  });
  const command = buildRemoteSelfDownloadFirstPartyInstallCommand({
    componentId: params.componentId,
    channel,
    versionId: bundle.version,
    archive: bundle.archive,
    expectedSha256,
    os: params.os,
    managedGuest: params.managedGuest,
    ...(params.remoteHomeDir ? { remoteHomeDir: params.remoteHomeDir } : {}),
  });

  return {
    binaryPath: resolveRemoteInstalledFirstPartyBinaryPath({
      componentId: params.componentId,
      channel,
      ...(params.remoteHomeDir ? { remoteHomeDir: params.remoteHomeDir } : {}),
    }),
    command,
    source: bundle.archive.url,
    versionId: bundle.version,
  };
}
