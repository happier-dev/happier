import { readGitHubReleaseAssets } from '@happier-dev/release-runtime';

type GitHubReleasePayload = Readonly<{
  tag_name?: unknown;
}>;

export type CodexAcpReleaseAsset = Readonly<{
  name: string;
  url: string;
  digest: unknown;
  tag: string | null;
  version: string | null;
}>;

export const CODEX_ACP_GITHUB_REPO = 'zed-industries/codex-acp';

function normalizeTag(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
}

export function parseCodexAcpVersionFromTag(tag: string | null | undefined): string | null {
  const value = typeof tag === 'string' ? tag.trim() : '';
  if (!value) return null;
  const match = /^v?(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?)$/.exec(value);
  return match?.[1] ?? null;
}

function getTargetTriple(): string {
  const platform = process.platform;
  const arch = process.arch;

  if (platform === 'darwin' && arch === 'arm64') return 'aarch64-apple-darwin';
  if (platform === 'darwin' && arch === 'x64') return 'x86_64-apple-darwin';
  if (platform === 'win32' && arch === 'arm64') return 'aarch64-pc-windows-msvc';
  if (platform === 'win32' && arch === 'x64') return 'x86_64-pc-windows-msvc';

  const libc = detectLinuxLibcFamily();
  if (platform === 'linux' && arch === 'arm64') return libc === 'musl' ? 'aarch64-unknown-linux-musl' : 'aarch64-unknown-linux-gnu';
  if (platform === 'linux' && arch === 'x64') return libc === 'musl' ? 'x86_64-unknown-linux-musl' : 'x86_64-unknown-linux-gnu';

  throw new Error(`Unsupported codex-acp platform: ${platform}/${arch}`);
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

export function resolveCodexAcpReleaseAsset(release: unknown): CodexAcpReleaseAsset {
  const parsed = (release && typeof release === 'object' ? release : {}) as GitHubReleasePayload;
  const tag = normalizeTag(parsed.tag_name);
  const version = parseCodexAcpVersionFromTag(tag);
  const targetTriple = getTargetTriple();
  const extension = process.platform === 'win32' ? '.zip' : '.tar.gz';
  const preferredName = version
    ? `codex-acp-${version}-${targetTriple}${extension}`
    : null;

  const assets = readGitHubReleaseAssets(release);
  const selected = (preferredName ? assets.find((asset) => asset.name === preferredName) : undefined)
    ?? assets.find((asset) => asset.name.includes(targetTriple) && asset.name.endsWith(extension));

  if (!selected) {
    throw new Error(`No codex-acp release asset found for ${targetTriple}`);
  }

  return {
    name: selected.name,
    url: selected.browser_download_url,
    digest: selected.digest ?? null,
    tag,
    version,
  };
}
