import { getReleaseRingCatalogEntry, normalizePublicReleaseRingId, PUBLIC_RELEASE_RING_IDS, type PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import { MACHINE_PROVISIONER_NATIVE_STDERR_MAX_LENGTH_V1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { quoteRemotePathWithHomeExpansion, safeBashSingleQuote } from '../../ssh/shellQuote.js';
import { resolveRetainedVersionIds } from '../../firstPartyRuntime/retentionPolicy.js';
import { FIRST_PARTY_VERSION_USE_SHELL_FUNCTIONS } from '../../firstPartyRuntime/versionUse.js';
import { warnFirstPartyRetentionObservationUnavailable } from '../../firstPartyRuntime/retentionWarning.js';
import { compareVersions } from '../../update/compareVersions.js';
import {
  CURRENT_VERSION_MARKER_FILE,
  DEFAULT_MANAGED_RELEASE_CHANNEL_FILE,
  DESKTOP_RESOURCE_OWNERSHIP_SUFFIX,
  EMBEDDED_PUBLIC_RELEASE_RING_MARKER_FILE,
  FIRST_PARTY_ACTIVATION_LOCK_TARGET,
  FIRST_PARTY_INSTALL_HOME_ENV_KEY,
  FIRST_PARTY_MUTATION_LOCK_SUFFIX,
  MANAGED_GUEST_CLI_EXACT_VERSION_PATTERN,
  PREVIOUS_VERSION_MARKER_FILE,
  assertValidFirstPartyVersionId,
  serializeDefaultManagedReleaseChannel,
  shouldPersistDefaultManagedReleaseChannel,
} from '../../firstPartyRuntime/installLayoutContract.js';
import { SystemTaskExecutionError } from '../runSystemTask.js';
import { buildRemoteFirstPartyStagingCleanupCommand } from './remoteFirstPartyStagingCleanup.js';

import {
  getFirstPartyComponentCatalogEntry,
  resolveFirstPartyComponentPublicReleaseVariant,
  type FirstPartyComponentId,
} from '../../firstPartyRuntime/componentCatalog.js';

function normalizeBootstrapReleaseChannel(raw: unknown): PublicReleaseRingId {
  return normalizePublicReleaseRingId(raw) || 'stable';
}

const RETENTION_OBSERVATION_UNAVAILABLE = 'happier_retention_observation_unavailable';

export function normalizeRemoteFirstPartyHomeDir(raw: unknown, channel: PublicReleaseRingId = 'stable'): string {
  const trimmed = String(raw ?? '').trim();
  const normalized = trimmed || `$HOME/${getReleaseRingCatalogEntry(channel).defaultHomeDirName ?? '.happier'}`;
  if (normalized === '~') {
    return '$HOME';
  }
  if (normalized.startsWith('~/')) {
    return normalizeRemoteFirstPartyHomeDir(`$HOME${normalized.slice(1)}`);
  }
  if (normalized.startsWith('$HOME')) {
    const rest = normalized.slice('$HOME'.length);
    if (rest && !rest.startsWith('/')) {
      throw new Error(`Unsupported remote home dir: ${normalized}`);
    }
    const segments = rest
      ? rest.slice(1).split('/').filter(Boolean)
      : [];
    for (const segment of segments) {
      if (segment === '.' || segment === '..' || !/^[A-Za-z0-9._-]+$/u.test(segment)) {
        throw new Error(`Unsupported remote home dir: ${normalized}`);
      }
    }
    return normalized;
  }
  if (normalized.startsWith('/')) {
    const segments = normalized.slice(1).split('/').filter(Boolean);
    for (const segment of segments) {
      if (segment === '.' || segment === '..' || !/^[A-Za-z0-9._-]+$/u.test(segment)) {
        throw new Error(`Unsupported remote home dir: ${normalized}`);
      }
    }
    return normalized;
  }
  throw new Error(`Unsupported remote home dir: ${normalized}`);
}

export function sanitizeRemoteFirstPartyPathSegment(value: string): string {
  const sanitized = String(value ?? '').trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-+/g, '-');
  if (sanitized === '.' || sanitized === '..') throw new Error('Invalid remote first-party path segment.');
  return sanitized || 'payload';
}

export type RemoteFirstPartyInstallLayout = Readonly<{
  remoteHomeDir: string;
  installRoot: string;
  versionsDir: string;
  versionDir: string;
  currentPath: string;
  previousPath: string;
  binaryPath: string;
}>;

export type RemoteFirstPartyPromotionMetadata = Readonly<{ promotionBranch: 'shell' | 'embedded' }>;

const PROMOTION_BRANCH_PREFIX = 'happier_promotion_branch=';

export function readRemoteFirstPartyPromotionMetadata(stdout: string): RemoteFirstPartyPromotionMetadata | undefined {
  for (const line of stdout.split(/\r?\n/u)) {
    if (line === `${PROMOTION_BRANCH_PREFIX}shell`) return { promotionBranch: 'shell' };
    if (line === `${PROMOTION_BRANCH_PREFIX}embedded`) return { promotionBranch: 'embedded' };
  }
}

export function resolveRemoteFirstPartyInstallLayout(params: Readonly<{
  componentId: FirstPartyComponentId;
  channel?: string;
  versionId: string;
  remoteHomeDir?: string;
}>): RemoteFirstPartyInstallLayout {
  const channel = normalizeBootstrapReleaseChannel(params.channel);
  const component = getFirstPartyComponentCatalogEntry(params.componentId);
  const variant = resolveFirstPartyComponentPublicReleaseVariant({
    componentId: params.componentId,
    channel,
  });
  const remoteHomeDir = normalizeRemoteFirstPartyHomeDir(params.remoteHomeDir, channel);
  const installRoot = `${remoteHomeDir}/${variant.installRootName}`;
  const versionsDir = `${installRoot}/versions`;
  const currentPath = `${installRoot}/current`;
  return {
    remoteHomeDir,
    installRoot,
    versionsDir,
    versionDir: `${versionsDir}/${sanitizeRemoteFirstPartyPathSegment(params.versionId)}`,
    currentPath,
    previousPath: `${installRoot}/previous`,
    binaryPath: `${currentPath}/${component.binaryRelativePath}`,
  };
}

export function buildRemoteFirstPartyPromotionCommand(params: Readonly<{
  layout: RemoteFirstPartyInstallLayout;
  payloadRootExpression: string;
  /** CLI payloads carry the installer used when fresh shell promotion is inapplicable. */
  cliInstall?: Readonly<{ componentId: 'happier-cli' | 'happier-daemon'; channel: PublicReleaseRingId; versionId: string; managedGuest?: boolean }>;
  /** The caller created "$stage" with buildRemoteManagedGuestCliStagingCommand. */
  managedGuestStaged?: boolean;
  tracePromotion?: boolean;
}>): string {
  const payloadRootExpression = String(params.payloadRootExpression ?? '').trim();
  if (!payloadRootExpression) {
    throw new Error('Remote first-party payload root is required.');
  }
  const layout = params.layout;
  if (params.cliInstall) {
    assertValidFirstPartyVersionId(params.cliInstall.versionId);
    const binary = `${payloadRootExpression}${layout.binaryPath.slice(layout.currentPath.length)}`;
    const managedGuest = params.cliInstall.managedGuest === true;
    const fallback = [
      ...(params.tracePromotion ? [`printf '%s\\n' ${PROMOTION_BRANCH_PREFIX}embedded || :`] : []),
      `${FIRST_PARTY_INSTALL_HOME_ENV_KEY}=${quoteRemotePathWithHomeExpansion(layout.remoteHomeDir)} ${managedGuest ? 'HAPPIER_CLI_SKIP_INSTALL_PAYLOAD_MIGRATION=1 ' : ''}${binary} self __install-payload --component ${params.cliInstall.componentId} --payload-root ${payloadRootExpression} --version ${params.cliInstall.versionId} --channel ${params.cliInstall.channel}${managedGuest ? ' --managed-guest' : ''} || exit $?`,
    ].join('; ');
    const freshPromotion = managedGuest && params.managedGuestStaged && params.cliInstall.componentId === 'happier-cli'
      && layout.versionDir === `${layout.versionsDir}/${params.cliInstall.versionId}`
      ? buildFreshManagedGuestCliPromotionCommand({ layout, payloadRootExpression, channel: params.cliInstall.channel,
        versionId: params.cliInstall.versionId, tracePromotion: params.tracePromotion })
      : null;
    return [
      'set -eu',
      `test -f ${binary} || exit $?`,
      ...(freshPromotion ? [
        `test ! -L ${binary} && test ! -L ${payloadRootExpression}/${EMBEDDED_PUBLIC_RELEASE_RING_MARKER_FILE} || exit 1`,
      ] : []),
      `chmod +x ${binary} || exit $?`,
      freshPromotion ? `${freshPromotion} || { result=$?; test "$result" -eq 2 || exit "$result"; ${fallback}; }` : fallback,
    ].join('; ');
  }
  const versionsDir = quoteRemotePathWithHomeExpansion(layout.versionsDir);
  const versionDir = quoteRemotePathWithHomeExpansion(layout.versionDir);
  const currentPath = quoteRemotePathWithHomeExpansion(layout.currentPath);
  const previousPath = quoteRemotePathWithHomeExpansion(layout.previousPath);
  const versionBinaryPath = quoteRemotePathWithHomeExpansion(`${layout.versionDir}${layout.binaryPath.slice(layout.currentPath.length)}`);
  return [
    'set -eu',
    buildRemoteFirstPartyProtectedVersionFunction(layout),
    // Validate before touching a version or either activation pointer.
    `test -f ${payloadRootExpression}${layout.binaryPath.slice(layout.currentPath.length)} || exit $?`,
    `if is_protected_version ${versionDir}; then test -x ${versionBinaryPath} || exit $?; else mkdir -p ${versionsDir} || exit $?`,
    `test ! -L ${versionsDir} || exit $?`,
    `rm -rf ${versionDir} || exit $?`,
    // Both remote strategies stage under the install home; consume that extracted
    // tree without allocating a second full payload on the guest filesystem.
    `mv ${payloadRootExpression} ${versionDir} || exit $?`,
    `chmod +x ${versionBinaryPath} || exit $?`,
    'fi',
    `if [ ! ${versionDir} -ef ${currentPath} ]; then if [ -L ${currentPath} ]; then prev="$(readlink ${currentPath} || true)"; if [ -n "$prev" ]; then ln -sfn "$prev" ${previousPath} || exit $?; fi; fi`,
    `ln -sfn ${versionDir} ${currentPath} || exit $?`,
    'fi',
  ].join('; ');
}

/** Private extraction on the filesystem of the version we will publish. */
export function buildRemoteManagedGuestCliStagingCommand(layout: RemoteFirstPartyInstallLayout): string {
  const stageTemplate = quoteRemotePathWithHomeExpansion(`${layout.installRoot}/bootstrap-extract.XXXXXXXX`);
  return [
    buildRemoteManagedGuestCliInstallRootCommand(layout),
    `stage="$(mktemp -d ${stageTemplate})" || exit $?`,
    `cleanup() { ${buildRemoteFirstPartyStagingCleanupCommand('"$stage"')}; }`,
    'trap cleanup EXIT',
    'chmod 700 "$stage" || exit $?',
  ].join('; ');
}

export function buildRemoteManagedGuestCliInstallRootCommand(layout: RemoteFirstPartyInstallLayout): string {
  const installRoot = quoteRemotePathWithHomeExpansion(layout.installRoot);
  return `mkdir -p ${quoteRemotePathWithHomeExpansion(layout.remoteHomeDir)} && test ! -L ${installRoot} && mkdir -p -m 711 ${installRoot} || exit 1`;
}

function buildFreshManagedGuestCliPromotionCommand(params: Readonly<{
  layout: RemoteFirstPartyInstallLayout;
  payloadRootExpression: string;
  channel: PublicReleaseRingId;
  versionId: string;
  tracePromotion?: boolean;
}>): string {
  const { layout, payloadRootExpression: payload, channel, versionId } = params;
  const componentId = 'happier-cli';
  const variant = resolveFirstPartyComponentPublicReleaseVariant({ componentId, channel });
  const defaultVariant = resolveFirstPartyComponentPublicReleaseVariant({ componentId, channel: 'stable' });
  const persistDefault = shouldPersistDefaultManagedReleaseChannel(componentId, channel);
  const shimDir = `${layout.remoteHomeDir}/bin`;
  const shimPaths = [...new Set([...(persistDefault ? defaultVariant.installShims : []), ...variant.installShims])]
    .map(name => `${shimDir}/${name}`);
  const defaultMarker = `${layout.remoteHomeDir}/${DEFAULT_MANAGED_RELEASE_CHANNEL_FILE}`;
  const currentMarker = `${layout.installRoot}/${CURRENT_VERSION_MARKER_FILE}`;
  const rootLock = quoteRemotePathWithHomeExpansion(`${layout.installRoot}${FIRST_PARTY_MUTATION_LOCK_SUFFIX}`);
  const activationLock = quoteRemotePathWithHomeExpansion(`${layout.remoteHomeDir}/${FIRST_PARTY_ACTIVATION_LOCK_TARGET}.lock`);
  const shimTarget = safeBashSingleQuote(`../${variant.installRootName}/current/${getFirstPartyComponentCatalogEntry(componentId).binaryRelativePath}`);
  const quote = quoteRemotePathWithHomeExpansion;
  // The finalized native payload serializes the CLI manifest as compact JSON. Other shapes
  // defer to the embedded CLI, including payloads from before this manifest was shipped.
  const manifestVersion = safeBashSingleQuote(`1s#^\\{"name":"@happier-dev/cli","version":"${MANAGED_GUEST_CLI_EXACT_VERSION_PATTERN}"[,}].*#ok#p`);
  const manifest = `${payload}/package.json`;
  const binary = `${payload}${layout.binaryPath.slice(layout.currentPath.length)}`;
  const absentPaths = [layout.versionsDir, layout.currentPath, layout.previousPath, currentMarker,
    `${layout.installRoot}/${PREVIOUS_VERSION_MARKER_FILE}`, `${layout.installRoot}${DESKTOP_RESOURCE_OWNERSHIP_SUFFIX}`,
    ...shimPaths, ...(persistDefault ? [defaultMarker] : [])];

  return `(${[
    // Exit 2 permits the existing installer to take over. After mutation begins all failures are terminal.
    `test -f ${manifest} && test ! -L ${manifest} && test "$(LC_ALL=C sed -nE ${manifestVersion} ${manifest})" = ok || exit 2`,
    `test -x ${binary} || exit 1`,
    // proper-lockfile uses these same mkdir locks, acquired in the same order.
    `mkdir ${rootLock} 2>/dev/null || exit 2`,
    `unlock() { rmdir "$@" 2>/dev/null || printf '%s\\n' 'Warning: Happier installation lock cleanup failed.' >&2; }`,
    `trap ${safeBashSingleQuote(`unlock ${rootLock}`)} EXIT`,
    `mkdir ${activationLock} 2>/dev/null || exit 2`,
    `trap ${safeBashSingleQuote(`unlock ${activationLock} ${rootLock}`)} EXIT`,
    'absent() { test ! -e "$1" && test ! -L "$1"; }',
    `test ! -L ${quote(shimDir)} || exit 2`,
    ...absentPaths.map(path => `absent ${quote(path)} || exit 2`),
    // Executable mode does not prove that the native loader can resolve its libraries.
    // Qualify before publishing; the SEA version fast path does not start the CLI graph.
    `${binary} --version > /dev/null || exit $?`,
    ...(params.tracePromotion ? [`printf '%s\\n' ${PROMOTION_BRANCH_PREFIX}shell || :`] : []),
    // Sealed source archives can have 0555 directories and 0444 files. Apply the same
    // published modes as the runtime installer, batching only entries that need a change.
    `find ${payload} \\( -type d ! -perm 0755 -exec chmod u=rwx,go=rx,a-s,a-t {} + \\) -o \\( -type f \\( -perm -100 -o -perm -010 -o -perm -001 \\) ! -perm 0755 -exec chmod 755 {} + \\) -o \\( -type f ! -perm -100 ! -perm -010 ! -perm -001 ! -perm 0644 -exec chmod 644 {} + \\) || exit 1`,
    `printf '%s\\n' ${safeBashSingleQuote(channel)} > ${payload}/${EMBEDDED_PUBLIC_RELEASE_RING_MARKER_FILE} && chmod 644 ${payload}/${EMBEDDED_PUBLIC_RELEASE_RING_MARKER_FILE} || exit 1`,
    `printf '%s\\n' ${safeBashSingleQuote(versionId)} > "$stage/${CURRENT_VERSION_MARKER_FILE}" || exit 1`,
    ...(persistDefault ? [`printf '%s' ${safeBashSingleQuote(serializeDefaultManagedReleaseChannel(channel))} > "$stage/${DEFAULT_MANAGED_RELEASE_CHANNEL_FILE}" || exit 1`] : []),
    `chmod u=rwx,go=x,a-s,a-t ${quote(layout.installRoot)} && mkdir ${quote(layout.versionsDir)} && mkdir -p ${quote(shimDir)} || exit 1`,
    `mv ${payload} ${quote(layout.versionDir)} || exit 1`,
    `ln -sfn ${safeBashSingleQuote(`versions/${versionId}`)} ${quote(layout.currentPath)} || exit 1`,
    ...shimPaths.map(path => `ln -s ${shimTarget} ${quote(path)} || exit 1`),
    ...(persistDefault ? [`mv "$stage/${DEFAULT_MANAGED_RELEASE_CHANNEL_FILE}" ${quote(defaultMarker)} || exit 1`] : []),
    `mv "$stage/${CURRENT_VERSION_MARKER_FILE}" ${quote(currentMarker)} || exit 1`,
  ].join('; ')})`;
}

function buildRemoteFirstPartyProtectedVersionFunction(layout: RemoteFirstPartyInstallLayout): string {
  const current = quoteRemotePathWithHomeExpansion(layout.currentPath);
  const previous = quoteRemotePathWithHomeExpansion(layout.previousPath);
  return `is_protected_version() { current_target="$(readlink ${current} || true)"; previous_target="$(readlink ${previous} || true)"; [ "$1" -ef ${current} ] || [ "$1" -ef ${previous} ] || [ "\${1##*/}" = "\${current_target##*/}" ] || [ "\${1##*/}" = "\${previous_target##*/}" ]; }`;
}

export function buildRemoteFirstPartyVersionInventoryCommand(layout: RemoteFirstPartyInstallLayout): string {
  const versions = quoteRemotePathWithHomeExpansion(layout.versionsDir);
  return [
    'set -eu',
    `test ! -L ${versions} || { printf '%s\\n' 'The versions directory is a symbolic link.' >&2; exit 1; }`,
    `current_target="$(readlink ${quoteRemotePathWithHomeExpansion(layout.currentPath)} || true)"`,
    `previous_target="$(readlink ${quoteRemotePathWithHomeExpansion(layout.previousPath)} || true)"`,
    'printf "current=%s\\nprevious=%s\\n" "${current_target##*/}" "${previous_target##*/}"',
    `for version_path in ${versions}/*; do if [ -d "$version_path" ] && [ ! -L "$version_path" ]; then printf 'version=%s\\n' "\${version_path##*/}"; fi; done`,
  ].join('; ');
}

function evaluateRemoteFirstPartyRetention(params: Readonly<{
  layout: RemoteFirstPartyInstallLayout;
  inventory: string;
}>): Readonly<{ command: string | null; retainedVersionCount: number }> {
  let currentVersionId: string | null = null;
  let previousVersionId: string | null = null;
  const versionIds: string[] = [];
  for (const line of params.inventory.split('\n').filter(Boolean)) {
    const match = /^(current|previous|version)=([A-Za-z0-9._-]*)$/u.exec(line);
    if (!match || match[2] === '.' || match[2] === '..') throw new Error('Invalid remote version inventory.');
    const id = match[2] || null;
    if (match[1] === 'current') currentVersionId = id;
    if (match[1] === 'previous') previousVersionId = id;
    if (match[1] === 'version' && id) versionIds.push(id);
  }
  const { prune } = resolveRetainedVersionIds({
    orderedVersionIdsNewestFirst: versionIds.sort((left, right) => compareVersions(right, left)),
    currentVersionId,
    previousVersionId,
  });
  const retainedVersionCount = Math.max(0, versionIds.length - prune.length);
  if (prune.length === 0) return { command: null, retainedVersionCount };
  return {
    retainedVersionCount,
    command: [
      'set -eu',
      `test ! -L ${quoteRemotePathWithHomeExpansion(params.layout.versionsDir)}`,
      buildRemoteFirstPartyProtectedVersionFunction(params.layout),
      FIRST_PARTY_VERSION_USE_SHELL_FUNCTIONS,
      `if observe_version_use ${quoteRemotePathWithHomeExpansion(params.layout.versionsDir)}; then`,
      ...prune.map((id) => {
        // Keep the candidate out of this shell's argv as a complete path, so
        // native PID observation does not mistake the reaper for a payload user.
        const path = `${quoteRemotePathWithHomeExpansion(params.layout.versionsDir)}/${quoteRemotePathWithHomeExpansion(id)}`;
        return `retention_path=${path}; if [ -d "$retention_path" ] && [ ! -L "$retention_path" ] && ! is_protected_version "$retention_path" && is_version_unused "$retention_path"; then rm -rf "$retention_path"; fi`;
      }),
      'else',
      `printf '%s\\n' '${RETENTION_OBSERVATION_UNAVAILABLE}'`,
      'fi',
    ].join('\n'),
  };
}

/** The controller evaluates the local retention owner; the remote shell only applies its prune set. */
export function buildRemoteFirstPartyRetentionCommand(params: Readonly<{
  layout: RemoteFirstPartyInstallLayout;
  inventory: string;
}>): string | null {
  return evaluateRemoteFirstPartyRetention(params).command;
}

function assertRemoteVersionCommandSucceeded(
  phase: 'inventory' | 'retention',
  result: Readonly<{ status: number; stderr: string }>,
): void {
  if (result.status === 0) return;
  const code = 'remote_version_command_failed';
  const output = redactBugReportSensitiveText(result.stderr.trim());
  const stderr = output.slice(-MACHINE_PROVISIONER_NATIVE_STDERR_MAX_LENGTH_V1);
  throw new SystemTaskExecutionError(code, `Remote version ${phase} failed (exit ${result.status}).`, {
    details: { kind: 'managedNative', nativeCause: {
      localCause: 'native_command_failed', command: 'run', exitCode: result.status,
      failureCause: { phase: `remote_install.version_${phase}`, errorClass: 'Error', errorCode: code, httpStatus: null },
      ...(stderr ? { stderr } : {}),
      ...(stderr.length < output.length ? { stderrTruncated: true as const } : {}),
    } },
  });
}

export async function pruneRemoteFirstPartyVersions(params: Readonly<{
  layout: RemoteFirstPartyInstallLayout;
  runRemoteText: (command: string, timeoutMs?: number | null) => Promise<Readonly<{ status: number; stdout: string; stderr: string }>>;
  onWarning?: (message: string) => void;
}>): Promise<Readonly<{ retainedVersionCount: number }>> {
  const inventory = await params.runRemoteText(buildRemoteFirstPartyVersionInventoryCommand(params.layout));
  assertRemoteVersionCommandSucceeded('inventory', inventory);
  const evaluation = evaluateRemoteFirstPartyRetention({ layout: params.layout, inventory: inventory.stdout });
  if (!evaluation.command) return { retainedVersionCount: evaluation.retainedVersionCount };
  const result = await params.runRemoteText(evaluation.command, null);
  assertRemoteVersionCommandSucceeded('retention', result);
  if (result.stdout.split('\n').includes(RETENTION_OBSERVATION_UNAVAILABLE)) {
    warnFirstPartyRetentionObservationUnavailable(params.onWarning);
  }
  return { retainedVersionCount: evaluation.retainedVersionCount };
}

/** The selected install path already identifies the component and release ring. */
export async function readReusableRemoteFirstPartyVersion(params: Readonly<{
  layout: RemoteFirstPartyInstallLayout;
  candidateVersion: string;
  reuseSameVersion?: boolean;
  runRemoteText: (command: string) => Promise<Readonly<{ status: number; stdout: string }>>;
}>): Promise<string | undefined> {
  const exactVersion = new RegExp(`^${MANAGED_GUEST_CLI_EXACT_VERSION_PATTERN}$`);
  if (!exactVersion.test(params.candidateVersion)) return undefined;
  const binary = quoteRemotePathWithHomeExpansion(params.layout.binaryPath);
  // A Home-supplied CLI uses the archive digest as its install version ID.
  const result = await params.runRemoteText(`if [ -x ${binary} ]; then ${binary} --version; fi`);
  const installedVersion = result.stdout.trim();
  if (result.status !== 0 || !exactVersion.test(installedVersion)) return undefined;
  if (params.reuseSameVersion && installedVersion === params.candidateVersion) return installedVersion;
  return compareVersions(installedVersion, params.candidateVersion) > 0 ? installedVersion : undefined;
}

export function resolveRemoteInstalledFirstPartyBinaryPath(params: Readonly<{
  componentId: FirstPartyComponentId;
  channel?: string;
  remoteHomeDir?: string;
}>): string {
  return resolveRemoteFirstPartyInstallLayout({
    componentId: params.componentId,
    channel: params.channel,
    versionId: 'current',
    remoteHomeDir: params.remoteHomeDir,
  }).binaryPath;
}

const REMOTE_CLI_INSTALL_BINARY_SUFFIXES = PUBLIC_RELEASE_RING_IDS.map((channel) => {
  const component = getFirstPartyComponentCatalogEntry('happier-cli');
  const variant = resolveFirstPartyComponentPublicReleaseVariant({ componentId: 'happier-cli', channel });
  return `/${variant.installRootName}/current/${component.binaryRelativePath}`;
});

/** Derive the managed first-party install home when a remote binary lives outside $HOME/.happier. */
export function resolveRemoteFirstPartyInstallHomeFromBinaryPath(binaryPath: string): string | undefined {
  const trimmed = String(binaryPath ?? '').trim();
  if (!trimmed) return undefined;
  for (const suffix of REMOTE_CLI_INSTALL_BINARY_SUFFIXES) {
    if (!trimmed.endsWith(suffix)) continue;
    const installHome = trimmed.slice(0, -suffix.length);
    if (!installHome || installHome === '$HOME/.happier' || installHome === '~/.happier') return undefined;
    return installHome;
  }
  return undefined;
}

export function normalizeRemoteReleaseOs(value: unknown): 'linux' | 'darwin' {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (normalized.includes('darwin')) return 'darwin';
  if (normalized.includes('linux')) return 'linux';
  throw new SystemTaskExecutionError('guest_architecture_unsupported', `Unsupported remote bootstrap platform: ${normalized || 'unknown'}`);
}

export const REMOTE_RELEASE_ARCHITECTURES = [
  { arch: 'x64', aliases: ['x86_64', 'amd64', 'x64'] },
  { arch: 'arm64', aliases: ['aarch64', 'arm64'] },
] as const;

export function normalizeRemoteReleaseArch(value: unknown): 'x64' | 'arm64' {
  const normalized = String(value ?? '').trim().toLowerCase();
  for (const target of REMOTE_RELEASE_ARCHITECTURES) {
    if (target.aliases.some(alias => alias === normalized)) return target.arch;
  }
  throw new SystemTaskExecutionError('guest_architecture_unsupported', 'Unsupported remote bootstrap architecture.');
}
