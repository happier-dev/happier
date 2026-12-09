import { compareSemVer } from '@happier-dev/protocol/updates/semverComparison';
import { AsyncTtlCache } from '@happier-dev/protocol/common/asyncTtlCache';
import {
  fetchGitHubLatestRelease as requestLatestRelease,
  fetchGitHubReleases as requestReleases,
  fetchGitHubReleaseByTag as requestReleaseByTag,
} from '@happier-dev/release-runtime/github';

import { configuration } from '@/configuration';

type LookupOptions = Readonly<{ cacheTtlMs?: number; bypassCache?: boolean }>;
type LookupState = Readonly<{
  releases: AsyncTtlCache<unknown>;
}>;

// One owner per daemon. Transport-scoped state also keeps independently supplied HTTP
// boundaries isolated. Repository/tag, not capability or install-source, identifies a read.
const states = new WeakMap<object, LookupState>();
const nativeTransport = {};

async function lookup(
  params: Parameters<typeof requestReleaseByTag>[0] & LookupOptions,
  latest: boolean,
): Promise<unknown> {
  params.signal?.throwIfAborted();
  const transport = params.fetchImpl ?? globalThis.fetch ?? nativeTransport;
  let state = states.get(transport);
  if (!state) {
    state = { releases: new AsyncTtlCache({ successTtlMs: 0, errorTtlMs: 0 }) };
    states.set(transport, state);
  }
  const ttlMs = params.cacheTtlMs ?? configuration.installablesRuntimeAutoUpdateCheckIntervalMs;
  const origin = params.assetsOnly ? 'assets' : new URL(params.apiBaseUrl ?? 'https://api.github.com').origin;
  const key = JSON.stringify([origin, params.apiBaseUrl?.replace(/\/$/, '') ?? null,
    params.githubRepo.trim().toLowerCase(), latest ? null : params.tag]);
  const cached = state.releases.get(key);
  if (!params.bypassCache && cached?.kind === 'success' && state.releases.isFresh(cached)
    && Date.now() < cached.updatedAt + ttlMs) return cached.value;

  const owner = state;
  return owner.releases.runDedupe(key, async ({ signal, isCurrent }) => {
    const fetchImpl = params.fetchImpl ?? globalThis.fetch;
    const request = { ...params, fetchImpl, signal };
    const release = await (latest ? requestLatestRelease(request) : requestReleaseByTag(request));
    if (isCurrent()) owner.releases.setSuccess(key, release, { ttlMs });
    return release;
  }, { signal: params.signal });
}

/** Demand-only release facts; freshness follows the existing installables interval. */
export function fetchGitHubLatestRelease(
  params: Parameters<typeof requestLatestRelease>[0] & LookupOptions,
): Promise<unknown> {
  return lookup({ ...params, tag: '' }, true);
}

type StableReleaseFamily = Readonly<{
  tagPrefix: string;
  maxPages?: number;
  // Cua Driver marks its vendor stable tags as GitHub prereleases.
  allowStableFormPrereleases?: boolean;
  withdrawnVersions?: ReadonlySet<string>;
}>;

/** An explicit install or update reads the currently published stable release. */
export async function fetchGitHubLatestReleaseForInstall(
  params: Parameters<typeof requestLatestRelease>[0] & { family?: StableReleaseFamily },
): Promise<unknown> {
  const { family } = params;
  if (!family) return await fetchGitHubLatestRelease({ ...params, bypassCache: true });
  const releases = await requestReleases({
    ...params,
    maxPages: family.maxPages,
    fetchImpl: params.fetchImpl ?? globalThis.fetch,
  });
  let latest: { version: string; release: object } | undefined;
  for (const release of releases) {
    if (!release || typeof release !== 'object' || !('tag_name' in release)
      || typeof release.tag_name !== 'string' || !release.tag_name.startsWith(family.tagPrefix)
      || !('draft' in release) || release.draft !== false
      || !('prerelease' in release) || typeof release.prerelease !== 'boolean'
      || (release.prerelease && !family.allowStableFormPrereleases)) continue;
    const version = release.tag_name.slice(family.tagPrefix.length);
    if (!/^\d+\.\d+\.\d+$/.test(version) || family.withdrawnVersions?.has(version)) continue;
    if (!latest || compareSemVer(version, latest.version) === 1) latest = { version, release };
  }
  if (!latest) throw new Error('GitHub did not return a stable release for this tool');
  return latest.release;
}

/** Tag selection remains caller-owned; REST quota and in-flight reads are shared. */
export function fetchGitHubReleaseByTag(
  params: Parameters<typeof requestReleaseByTag>[0] & LookupOptions,
): Promise<unknown> {
  return lookup(params, false);
}
