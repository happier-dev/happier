import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AgentCliInstallPlatform, AgentCliManagedInstallSpec } from '@happier-dev/agents';
import { fetchGitHubLatestRelease, fetchGitHubReleaseByTag, readGitHubReleaseAssets } from '@happier-dev/release-runtime';
import { GitHubReleaseRateLimitError } from '@happier-dev/release-runtime/github';

import { AgentCliDownloadError, normalizeExpectedSha256 } from '../downloadGitHubReleaseAsset.js';
import { readRuntimeGitHubReleaseTag } from '../releaseChannel.js';

type ManagedGitHubReleaseAsset = Readonly<{ name: string; url: string; digest: `sha256:${string}`; releaseTag: string | null }>;

const RELEASE_RECORD_NAME = '.happier-release.json';

function serializeRelease(asset: ManagedGitHubReleaseAsset): string {
  return JSON.stringify({ releaseTag: asset.releaseTag, name: asset.name, digest: asset.digest }) + '\n';
}

export async function recordManagedGitHubRelease(installDir: string, asset: ManagedGitHubReleaseAsset): Promise<void> {
  await writeFile(join(installDir, RELEASE_RECORD_NAME), serializeRelease(asset), { flag: 'wx' });
}

export async function hasManagedGitHubRelease(installDir: string, asset: ManagedGitHubReleaseAsset): Promise<boolean> {
  const receipt = await readFile(join(installDir, RELEASE_RECORD_NAME), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  return receipt === serializeRelease(asset);
}

export async function resolveManagedBinaryAsset(params: Readonly<{
  managedInstall: Extract<AgentCliManagedInstallSpec, { kind: 'github_release_binary' }>;
  platform: AgentCliInstallPlatform;
  arch: string;
  deps: Readonly<{
    fetchGitHubLatestRelease?: typeof fetchGitHubLatestRelease;
    fetchGitHubReleaseByTag?: typeof fetchGitHubReleaseByTag;
  }>;
  signal?: AbortSignal;
  env: NodeJS.ProcessEnv;
}>): Promise<ManagedGitHubReleaseAsset | null> {
  let release: unknown;
  try {
    const releaseRequest = {
      githubRepo: params.managedInstall.githubRepo,
      userAgent: 'happier-cli',
      githubToken: params.env.GITHUB_TOKEN,
      signal: params.signal,
    };
    release = params.managedInstall.releaseTag === undefined
      ? await (params.deps.fetchGitHubLatestRelease ?? fetchGitHubLatestRelease)(releaseRequest)
      : await (params.deps.fetchGitHubReleaseByTag ?? fetchGitHubReleaseByTag)({
        ...releaseRequest,
        tag: params.managedInstall.releaseTag,
        assetsOnly: true,
      });
  } catch (error) {
    params.signal?.throwIfAborted();
    throw new AgentCliDownloadError(error instanceof GitHubReleaseRateLimitError ? 'rate-limited' : 'download-failed',
      error instanceof Error ? error.message : String(error), { cause: error });
  }

  const assets = readGitHubReleaseAssets(release);
  const declaredAssetName = params.managedInstall.assetNameByPlatform
    ? params.managedInstall.assetNameByPlatform[params.platform][resolveManagedAssetArch(params.arch)]
    : null;
  const selected = (declaredAssetName
    ? [declaredAssetName]
    : preferredGitHubReleaseAssetNames(params.managedInstall.binaryName, params.platform, params.arch))
    .map((name) => assets.find((asset) => asset.name === name))
    .find(Boolean);
  if (!selected) return null;
  const releaseTag = params.managedInstall.releaseTag ?? readRuntimeGitHubReleaseTag(release);
  const digest = normalizeExpectedSha256(selected.digest, true);
  return { name: selected.name, url: selected.browser_download_url, digest: `sha256:${digest}`, releaseTag };
}

function resolveManagedAssetArch(arch: string): 'arm64' | 'x64' {
  if (arch === 'arm64' || arch === 'x64') return arch;
  throw new Error(`Unsupported managed GitHub release architecture: ${arch}`);
}

function preferredGitHubReleaseAssetNames(binaryName: string, platform: AgentCliInstallPlatform, arch: string): string[] {
  if (platform === 'darwin' && arch === 'arm64') {
    return [
      `${binaryName}-darwin-arm64`,
      `${binaryName}-darwin-arm64.tar.gz`,
      `${binaryName}-darwin-arm64.tar.xz`,
      `${binaryName}-darwin-arm64.zip`,
      `${binaryName}-aarch64-apple-darwin.tar.gz`,
      `${binaryName}-aarch64-apple-darwin.tar.xz`,
      `${binaryName}-aarch64-apple-darwin.zip`,
    ];
  }
  if (platform === 'darwin' && arch === 'x64') {
    return [
      `${binaryName}-darwin-x64`,
      `${binaryName}-darwin-x64.tar.gz`,
      `${binaryName}-darwin-x64.tar.xz`,
      `${binaryName}-darwin-x64.zip`,
      `${binaryName}-x86_64-apple-darwin.tar.gz`,
      `${binaryName}-x86_64-apple-darwin.tar.xz`,
      `${binaryName}-x86_64-apple-darwin.zip`,
    ];
  }
  if (platform === 'linux' && arch === 'arm64') {
    return [
      `${binaryName}-linux-arm64`,
      `${binaryName}-linux-arm64.tar.gz`,
      `${binaryName}-linux-arm64.tar.xz`,
      `${binaryName}-linux-arm64.zip`,
      `${binaryName}-aarch64-unknown-linux-musl.tar.gz`,
      `${binaryName}-aarch64-unknown-linux-musl.tar.xz`,
      `${binaryName}-aarch64-unknown-linux-gnu.tar.gz`,
      `${binaryName}-aarch64-unknown-linux-gnu.tar.xz`,
    ];
  }
  if (platform === 'linux' && arch === 'x64') {
    return [
      `${binaryName}-linux-x64`,
      `${binaryName}-linux-x64.tar.gz`,
      `${binaryName}-linux-x64.tar.xz`,
      `${binaryName}-linux-x64.zip`,
      `${binaryName}-x86_64-unknown-linux-musl.tar.gz`,
      `${binaryName}-x86_64-unknown-linux-musl.tar.xz`,
      `${binaryName}-x86_64-unknown-linux-gnu.tar.gz`,
      `${binaryName}-x86_64-unknown-linux-gnu.tar.xz`,
    ];
  }
  if (platform === 'win32' && arch === 'arm64') {
    return [
      `${binaryName}-windows-arm64.exe`,
      `${binaryName}-windows-arm64.zip`,
      `${binaryName}-aarch64-pc-windows-msvc.exe.zip`,
    ];
  }
  if (platform === 'win32' && arch === 'x64') {
    return [
      `${binaryName}-windows-x64.exe`,
      `${binaryName}-windows-x64.zip`,
      `${binaryName}-x86_64-pc-windows-msvc.exe.zip`,
    ];
  }
  throw new Error(`Unsupported managed GitHub release platform: ${platform}/${arch}`);
}
