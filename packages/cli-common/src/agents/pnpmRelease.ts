type GitHubReleaseAsset = Readonly<{
  name: string;
  browser_download_url: string;
  digest?: string | null;
}>;

type GitHubReleasePayload = Readonly<{
  tag_name?: unknown;
  assets?: unknown;
}>;

export type PnpmReleaseAsset = Readonly<{
  name: string;
  url: string;
  digest: string;
  tag: string | null;
  version: string | null;
}>;

export const PNPM_GITHUB_REPO = 'pnpm/pnpm';

// Immutable upstream v12.28.0 release-asset SHA-256 digests. Keep this aligned
// with packageManager; bootstrap must not spend a shared GitHub API quota.
export const MANAGED_PNPM_VERSION = '12.28.0';
const PINNED_PNPM_ASSET_DIGESTS = {
  'pnpm-darwin-arm64.tar.gz': '225ea13d30ad851f9a73ef71afb5b99e23516d6ec53ba53f1766d370ef0f3e1c',
  'pnpm-darwin-x64.tar.gz': '6b483fd36d63a64fcf59f33baa51ef780def1b195cc78f34d459328e49984a55',
  'pnpm-linux-arm64-musl.tar.gz': '9b48aadd3f24540599665ad1c5a9656fee7b4efc61e81ff72d5407ea6565e613',
  'pnpm-linux-arm64.tar.gz': 'ba1f5acb84b931e38fc5271251f8e0664081e2fa2ca4de36dd64063e155d4491',
  'pnpm-linux-x64-musl.tar.gz': 'bff945d051b1e7ef84fc075344777cbbad1c0566f9174b8eceb59dd2a63b4630',
  'pnpm-linux-x64.tar.gz': '1ff4db79e0b3d029189e7c1ae8e23e7de1ea0136f180e7e87fcbb283af1e0ee4',
  'pnpm-win32-arm64.zip': '635ff5fd5c73fc8a37b351a2f125045821d648556dfbe6c3823148254e2c905f',
  'pnpm-win32-x64.zip': '5082ff8539cf12b5a47e860c70e474659c9947c0ef73a57dcc8f4dd1ea85c61a',
} as const;

export function resolvePinnedPnpmReleaseAsset(): PnpmReleaseAsset {
  return resolvePnpmReleaseAsset({
    tag_name: `v${MANAGED_PNPM_VERSION}`,
    assets: Object.entries(PINNED_PNPM_ASSET_DIGESTS).map(([name, digest]) => ({
      name,
      digest: `sha256:${digest}`,
      browser_download_url: `https://github.com/${PNPM_GITHUB_REPO}/releases/download/v${MANAGED_PNPM_VERSION}/${name}`,
    })),
  });
}

function normalizeTag(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
}

export function parsePnpmVersionFromTag(tag: string | null | undefined): string | null {
  const value = typeof tag === 'string' ? tag.trim() : '';
  if (!value) return null;
  const match = /^v?(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?)$/.exec(value);
  return match?.[1] ?? null;
}

function normalizeAssets(raw: unknown): GitHubReleaseAsset[] {
  if (!Array.isArray(raw)) return [];
  const assets: GitHubReleaseAsset[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const name = typeof (entry as { name?: unknown }).name === 'string' ? (entry as { name: string }).name.trim() : '';
    const url = typeof (entry as { browser_download_url?: unknown }).browser_download_url === 'string'
      ? (entry as { browser_download_url: string }).browser_download_url.trim()
      : '';
    const digest = typeof (entry as { digest?: unknown }).digest === 'string'
      ? (entry as { digest: string }).digest.trim()
      : null;
    if (!name || !url) continue;
    assets.push({ name, browser_download_url: url, digest });
  }
  return assets;
}

function detectLinuxLibcFamily(): 'gnu' | 'musl' {
  if (process.platform !== 'linux') return 'gnu';
  try {
    const report = (process as NodeJS.Process & { report?: { getReport?: () => unknown } }).report?.getReport?.();
    const header = report && typeof report === 'object' && 'header' in report
      ? (report as { header?: { glibcVersionRuntime?: unknown } }).header
      : undefined;
    const glibcVersionRuntime = header?.glibcVersionRuntime;
    if (typeof glibcVersionRuntime === 'string' && glibcVersionRuntime.trim().length > 0) {
      return 'gnu';
    }
  } catch {
  }
  return 'musl';
}

function getPreferredAssetNames(): string[] {
  if (process.platform === 'darwin' && process.arch === 'arm64') return ['pnpm-darwin-arm64.tar.gz', 'pnpm-macos-arm64'];
  if (process.platform === 'darwin' && process.arch === 'x64') return ['pnpm-darwin-x64.tar.gz', 'pnpm-macos-x64'];
  if (process.platform === 'linux' && process.arch === 'arm64') {
    return detectLinuxLibcFamily() === 'musl'
      ? ['pnpm-linux-arm64-musl.tar.gz', 'pnpm-linuxstatic-arm64', 'pnpm-linux-arm64.tar.gz']
      : ['pnpm-linux-arm64.tar.gz', 'pnpm-linuxstatic-arm64', 'pnpm-linux-arm64-musl.tar.gz'];
  }
  if (process.platform === 'linux' && process.arch === 'x64') {
    return detectLinuxLibcFamily() === 'musl'
      ? ['pnpm-linux-x64-musl.tar.gz', 'pnpm-linuxstatic-x64', 'pnpm-linux-x64.tar.gz']
      : ['pnpm-linux-x64.tar.gz', 'pnpm-linuxstatic-x64', 'pnpm-linux-x64-musl.tar.gz'];
  }
  if (process.platform === 'win32' && process.arch === 'arm64') return ['pnpm-win32-arm64.zip', 'pnpm-win-arm64.exe'];
  if (process.platform === 'win32' && process.arch === 'x64') return ['pnpm-win32-x64.zip', 'pnpm-win-x64.exe'];
  throw new Error(`Unsupported pnpm platform: ${process.platform}/${process.arch}`);
}

export function resolvePnpmReleaseAsset(release: unknown): PnpmReleaseAsset {
  const parsed = (release && typeof release === 'object' ? release : {}) as GitHubReleasePayload;
  const tag = normalizeTag(parsed.tag_name);
  const version = parsePnpmVersionFromTag(tag);
  const preferredNames = getPreferredAssetNames();
  const assets = normalizeAssets(parsed.assets);
  const selected = preferredNames
    .map((name) => assets.find((asset) => asset.name === name) ?? null)
    .find((asset): asset is GitHubReleaseAsset => asset !== null);
  if (!selected) {
    throw new Error(`No pnpm release asset found for ${process.platform}/${process.arch}`);
  }
  if (!selected.digest) {
    throw new Error(`pnpm release asset ${selected.name} is missing a required digest`);
  }
  return {
    name: selected.name,
    url: selected.browser_download_url,
    digest: selected.digest,
    tag,
    version,
  };
}
