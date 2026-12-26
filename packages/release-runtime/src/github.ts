import { setTimeout as delay } from 'node:timers/promises';
import { requestJson, requestText } from './http.js';
import { createGitHubReleaseClient } from './githubClient.js';
export { GitHubReleaseRateLimitError, readGitHubReleaseFailure, readGitHubReleaseHttpStatus, resolveGitHubReleaseToken, type GitHubReleaseFailure } from './githubClient.js';

type GitHubReleaseAsset = Readonly<{
  name: string;
  browser_download_url: string;
  digest: unknown;
}>;

export function readGitHubReleaseAssets(release: unknown): GitHubReleaseAsset[] {
  const assets = release && typeof release === 'object' && 'assets' in release ? release.assets : null;
  if (!Array.isArray(assets)) return [];
  const normalized: GitHubReleaseAsset[] = [];
  for (const asset of assets as readonly unknown[]) {
    if (!asset || typeof asset !== 'object') continue;
    const name = 'name' in asset && typeof asset.name === 'string' ? asset.name.trim() : '';
    const url = 'browser_download_url' in asset && typeof asset.browser_download_url === 'string'
      ? asset.browser_download_url.trim()
      : '';
    if (!name || !url) continue;
    const digest = 'digest' in asset ? asset.digest : null;
    normalized.push({ name, browser_download_url: url, digest });
  }
  return normalized;
}

const client = createGitHubReleaseClient({ requestJson, requestText, delay: (ms, signal) => delay(ms, undefined, { signal }) });
// One name per export: the CLI's declaration bundler can't read a destructured one.
export const fetchGitHubReleaseByTag = client.fetchGitHubReleaseByTag;
export const fetchGitHubLatestRelease = client.fetchGitHubLatestRelease;
export const fetchGitHubReleases = client.fetchGitHubReleases;
export const fetchFirstGitHubReleaseByTags = client.fetchFirstGitHubReleaseByTags;
