import { fetchGitHubReleases } from '@happier-dev/release-runtime/github';
import { PUBLIC_RELEASE_RING_IDS, type PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';

import { doesVersionMatchReleaseRing } from '../update/releaseRingVersion.js';
import { compareVersions } from '../update/compareVersions.js';
import { getFirstPartyComponentCatalogEntry } from './componentCatalog.js';
import { MANAGED_GUEST_CLI_EXACT_VERSION_PATTERN } from './installLayoutContract.js';
import { resolveFirstPartyReleaseArtifactSource, type FirstPartyReleaseArtifactSource } from './releaseArtifactSource.js';

export type ManagedGuestCliReleaseErrorCode =
  | 'managed_guest_cli_release_invalid'
  | 'managed_guest_cli_release_line_mismatch'
  | 'managed_guest_cli_release_downgrade'
  | 'managed_guest_cli_release_unavailable';

export class ManagedGuestCliReleaseError extends Error {
  constructor(readonly code: ManagedGuestCliReleaseErrorCode, message: string) {
    super(message);
    this.name = 'ManagedGuestCliReleaseError';
  }
}

const EXACT_VERSION = new RegExp(`^${MANAGED_GUEST_CLI_EXACT_VERSION_PATTERN}$`);

function readExactVersionLine(version: string): string | null {
  return EXACT_VERSION.exec(version)?.[1] ?? null;
}

function assertReleaseLine(line: string): void {
  if (!/^\d+\.\d+$/.test(line)) {
    throw new ManagedGuestCliReleaseError('managed_guest_cli_release_invalid', 'The Home CLI release line must be an explicit major.minor version.');
  }
}

function assertNoDowngrade(candidateVersion: string, installedVersion: string | undefined): void {
  if (installedVersion === undefined) return;
  if (!readExactVersionLine(installedVersion)) {
    throw new ManagedGuestCliReleaseError('managed_guest_cli_release_invalid', 'An exact CLI version is required to select an update without downgrading.');
  }
  if (compareVersions(candidateVersion, installedVersion) < 0) {
    throw new ManagedGuestCliReleaseError('managed_guest_cli_release_downgrade', `CLI ${candidateVersion} would downgrade installed CLI ${installedVersion}.`);
  }
}

/** Home-owned payloads omit line; public releases must match the Home's explicit line. */
export function assertManagedGuestCliVersion(params: Readonly<{
  line?: string;
  candidateVersion: string;
  installedVersion?: string;
}>): void {
  if (params.line !== undefined) assertReleaseLine(params.line);
  const candidateLine = readExactVersionLine(params.candidateVersion);
  if (!candidateLine) {
    throw new ManagedGuestCliReleaseError('managed_guest_cli_release_invalid', 'An exact CLI version is required to select an update without downgrading.');
  }
  if (params.line !== undefined && candidateLine !== params.line) {
    throw new ManagedGuestCliReleaseError('managed_guest_cli_release_line_mismatch', `CLI ${params.candidateVersion} does not belong to the Home release line ${params.line}.`);
  }
  assertNoDowngrade(params.candidateVersion, params.installedVersion);
}

/** Selects an exact version on the Home's line. The install profile belongs to the caller. */
export async function resolveManagedGuestCliRelease(params: Readonly<{
  line: string;
  installedVersion?: string;
  channel: PublicReleaseRingId;
  officialInstall?: Readonly<{ profile: PublicReleaseRingId; preferredChannel: PublicReleaseRingId }>;
  artifactSource?: FirstPartyReleaseArtifactSource;
  githubRepo?: string;
  githubToken?: string;
  userAgent?: string;
  fetchImpl?: Parameters<typeof fetchGitHubReleases>[0]['fetchImpl'];
  signal?: AbortSignal;
}>): Promise<Readonly<{ versionId: string }>> {
  assertReleaseLine(params.line);
  const source = resolveFirstPartyReleaseArtifactSource(params);
  const releases = await fetchGitHubReleases({ ...source, fetchImpl: params.fetchImpl, signal: params.signal });
  const prefix = `${getFirstPartyComponentCatalogEntry('happier-cli').rollingReleasePrefix}-v`;
  const { officialInstall } = params;
  let channels: readonly PublicReleaseRingId[] = [params.channel];
  if (officialInstall) {
    channels = officialInstall.profile === 'alpha' ? ['alpha']
      : [...new Set([params.channel, officialInstall.preferredChannel, 'stable' as const, ...PUBLIC_RELEASE_RING_IDS])]
        .filter(channel => channel !== 'alpha');
  }
  let versionId: string | undefined;
  // Another controller may have installed from a later channel: only without anything as new is a downgrade refused.
  const keptVersion = officialInstall && params.installedVersion && readExactVersionLine(params.installedVersion)
    ? params.installedVersion : undefined;
  let bestPriority = channels.length * 2;
  for (const release of releases) {
    if (typeof release !== 'object' || release === null || !('tag_name' in release)
      || typeof release.tag_name !== 'string' || 'draft' in release && release.draft === true
      || !release.tag_name.startsWith(prefix)) continue;
    const candidate = release.tag_name.slice(prefix.length);
    if (readExactVersionLine(candidate) !== params.line) continue;
    const channelIndex = channels.findIndex(channel => doesVersionMatchReleaseRing(candidate, channel));
    if (channelIndex < 0) continue;
    const priority = keptVersion && compareVersions(candidate, keptVersion) < 0 ? channelIndex + channels.length : channelIndex;
    if (priority > bestPriority) continue;
    if (priority < bestPriority || versionId === undefined || compareVersions(candidate, versionId) > 0) {
      versionId = candidate;
      bestPriority = priority;
    }
  }
  if (versionId === undefined) {
    throw new ManagedGuestCliReleaseError('managed_guest_cli_release_unavailable', `No public CLI release is available for the Home release line ${params.line} and channel ${params.channel}.`);
  }
  assertNoDowngrade(versionId, params.installedVersion);
  return { versionId };
}
