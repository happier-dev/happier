import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import type { AgentCliInstallPlatform } from '@happier-dev/agents';
import { resolveAgentSetupHostPlatform } from '@happier-dev/protocol/agents/setup';
import type { fetchGitHubLatestRelease as FetchGitHubLatestRelease } from '@happier-dev/release-runtime/github';

type ReleaseRuntimeGithubModule = typeof import('@happier-dev/release-runtime/github');
let releaseRuntimeGithubPromise: Promise<ReleaseRuntimeGithubModule> | undefined;
function loadReleaseRuntimeGithub(): Promise<ReleaseRuntimeGithubModule> {
  return (releaseRuntimeGithubPromise ??= import('@happier-dev/release-runtime/github').catch((error) => {
    releaseRuntimeGithubPromise = undefined;
    throw error;
  }));
}

import type { AgentCliResolutionSource, AgentCliRuntimeDescriptor } from './resolution.js';
import { AGENT_RUNTIME_NPM_STABLE_TAG, readRuntimeGitHubReleaseTag } from './releaseChannel.js';

/**
 * Who owns an installed agent CLI, derived from the executable the detect owner resolved and the
 * agent's manifest facts (`cli.install.managed`, `npmPackageName`, `nativeUpdate`). Only `managed`
 * and `native` (with a declared vendor updater) can be updated by Happier; the package-manager
 * sources are surfaced with a copyable command instead (contract K6).
 */
export type AgentCliInstallSource = 'managed' | 'native' | 'npm' | 'pnpm' | 'bun' | 'brew' | 'other';

export type AgentCliUpdateFacts = Readonly<{
  installSource: AgentCliInstallSource;
  /** Happier can run the update itself (managed reinstall, or the declared vendor updater). */
  updateSupported: boolean;
  /** The command a person can run to update this install, when one is known. */
  updateCommand: string | null;
  /** Arguments for the vendor updater, run against the resolved executable. */
  nativeUpdateArgs: ReadonlyArray<string> | null;
  /** Proven npm package identity, retained for the owner's latest-version lookup. */
  npmPackageName?: string;
}>;

export type AgentCliLatestVersionSource =
  | Readonly<{ kind: 'npm'; packageName: string }>
  | Readonly<{ kind: 'vendor_endpoint' } & NonNullable<AgentCliRuntimeDescriptor['stableVersionEndpoint']>>
  | Readonly<{ kind: 'github_release'; githubRepo: string; releaseTag?: string }>;

const OTHER: AgentCliUpdateFacts = {
  installSource: 'other',
  updateSupported: false,
  updateCommand: null,
  nativeUpdateArgs: null,
};

function toComparablePath(path: string, platform: AgentCliInstallPlatform): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
  return platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function isSameOrWithin(candidate: string, root: string): boolean {
  return candidate === root || candidate.startsWith(`${root}/`);
}

function quoteCommandPath(path: string, platform: AgentCliInstallPlatform): string {
  if (!/[\s'"&;|()$`]/.test(path)) return path;
  if (platform === 'win32') return `& "${path.replaceAll('"', '`"')}"`;
  return `'${path.replaceAll("'", `'\\''`)}'`;
}

function resolveUserHomeDir(env: NodeJS.ProcessEnv, platform: AgentCliInstallPlatform): string {
  const fromEnv = platform === 'win32'
    ? (env.USERPROFILE ?? env.HOME ?? '')
    : (env.HOME ?? env.USERPROFILE ?? '');
  return fromEnv.trim() || homedir();
}

function realPathOrOriginal(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function packageManagerFacts(
  installSource: Extract<AgentCliInstallSource, 'npm' | 'pnpm' | 'bun' | 'brew'>,
  updateCommand: string,
  npmPackageName?: string,
): AgentCliUpdateFacts {
  // Happier does not spawn package managers from product runtime paths; the owner's command is
  // surfaced for the person to run.
  return { installSource, updateSupported: false, updateCommand, nativeUpdateArgs: null,
    ...(npmPackageName ? { npmPackageName } : {}) };
}

/** The default npm package candidate: the managed package, else the vendor's. */
export function resolveAgentCliNpmPackageName(runtimeSpec: AgentCliRuntimeDescriptor): string | null {
  if (runtimeSpec.managedInstall?.kind === 'managed_package') return runtimeSpec.managedInstall.packageName;
  return runtimeSpec.npmPackageName ?? null;
}

/**
 * Where "latest" comes from: a proven external package, otherwise the declared managed source,
 * vendor npm package, vendor release endpoint or vendor GitHub releases.
 */
export function resolveAgentCliLatestVersionSource(
  runtimeSpec: AgentCliRuntimeDescriptor,
  install?: Pick<AgentCliUpdateFacts, 'installSource' | 'npmPackageName'>,
): AgentCliLatestVersionSource | null {
  if (install?.installSource !== 'managed' && install?.npmPackageName) {
    return { kind: 'npm', packageName: install.npmPackageName };
  }
  if (runtimeSpec.managedInstall?.kind === 'github_release_binary') {
    return {
      kind: 'github_release',
      githubRepo: runtimeSpec.managedInstall.githubRepo,
      ...(runtimeSpec.managedInstall.releaseTag !== undefined ? { releaseTag: runtimeSpec.managedInstall.releaseTag } : {}),
    };
  }
  const packageName = resolveAgentCliNpmPackageName(runtimeSpec);
  if (packageName) return { kind: 'npm', packageName };
  if (runtimeSpec.stableVersionEndpoint) return { kind: 'vendor_endpoint', ...runtimeSpec.stableVersionEndpoint };
  return runtimeSpec.githubReleaseRepo ? { kind: 'github_release', githubRepo: runtimeSpec.githubReleaseRepo } : null;
}

/**
 * Attributes an installed agent CLI to the owner that can update it, from the exact executable
 * the detect owner resolved (and its real path) plus manifest facts. Anything unproven stays
 * `other` with no command, so Happier never runs or suggests an updater that does not own the
 * install.
 */
export function classifyAgentCliInstall(params: Readonly<{
  runtimeSpec: AgentCliRuntimeDescriptor;
  command: string;
  source: AgentCliResolutionSource;
  readOnly?: true;
  platform: AgentCliInstallPlatform;
  env?: NodeJS.ProcessEnv;
}>): AgentCliUpdateFacts {
  const { runtimeSpec, platform } = params;
  if (params.source === 'managed') {
    return {
      installSource: 'managed',
      updateSupported: params.readOnly !== true && runtimeSpec.managedInstall !== null,
      updateCommand: null,
      nativeUpdateArgs: null,
    };
  }
  if (params.source === 'override') return OTHER;

  const env = params.env ?? process.env;
  const realPath = realPathOrOriginal(params.command);
  const paths = [params.command, realPath].map((path) => toComparablePath(path, platform));

  const nativeUpdate = runtimeSpec.nativeUpdate ?? null;
  if (nativeUpdate) {
    const home = resolveUserHomeDir(env, platform);
    // Both sides of the ownership check must use the same home spelling when a link is resolved.
    const homes = new Set([home, realPathOrOriginal(home)].map(path => toComparablePath(path, platform)));
    const roots = [...homes].flatMap(root => nativeUpdate.installPaths.map(relative => toComparablePath(`${root}/${relative}`, platform)));
    if (paths.some((path) => roots.some((root) => isSameOrWithin(path, root)))) {
      const args = 'args' in nativeUpdate ? nativeUpdate.args : null;
      const hasRecipe = runtimeSpec.managedInstall === null && runtimeSpec.manualInstallKind === 'vendor_recipe'
        && Boolean(runtimeSpec.manualInstallRecipes?.[platform]?.length);
      return {
        installSource: 'native',
        updateSupported: args !== null || hasRecipe,
        updateCommand: args ? [quoteCommandPath(params.command, platform), ...args].join(' ') : null,
        nativeUpdateArgs: args,
      };
    }
  }

  const packages = [...new Set([resolveAgentCliNpmPackageName(runtimeSpec), runtimeSpec.npmPackageName])]
    .flatMap((packageName) => packageName ? [{
      packageName,
      insidePackage: paths.some((path) => `${path}/`.includes(`/node_modules/${toComparablePath(packageName, platform)}/`)),
      // POSIX npm links into the package; Windows shims sit beside node_modules.
      windowsShimProof: existsSync(join(dirname(params.command), 'node_modules', ...packageName.split('/'), 'package.json')),
    }] : []);
  // Prove the package before using a generic manager-directory hint. A legacy
  // package's real path must win over the manifest's current managed package.
  const installedPackage = packages.find((entry) => entry.insidePackage)
    ?? packages.find((entry) => entry.windowsShimProof) ?? packages[0];
  if (installedPackage) {
    const { packageName, insidePackage, windowsShimProof } = installedPackage;
    const allowBuild = runtimeSpec.managedInstall?.kind === 'managed_package'
      && runtimeSpec.managedInstall.packageName === packageName && runtimeSpec.managedInstall.allowBuild === true;
    if (insidePackage && paths.some((path) => path.includes('/.bun/install/global/'))) {
      return packageManagerFacts('bun', `bun add -g ${allowBuild ? '--trust ' : ''}${packageName}@latest`, packageName);
    }
    const pnpmHome = typeof env.PNPM_HOME === 'string' && env.PNPM_HOME.trim()
      ? toComparablePath(env.PNPM_HOME.trim(), platform)
      : null;
    if (
      (insidePackage && paths.some((path) => path.includes('/pnpm/global/')))
      || (pnpmHome !== null && toComparablePath(dirname(params.command), platform) === pnpmHome)
    ) {
      return packageManagerFacts('pnpm', `pnpm add -g ${allowBuild ? `--allow-build=${packageName} ` : ''}${packageName}@latest`, packageName);
    }
    if (insidePackage || windowsShimProof) {
      return packageManagerFacts('npm', `npm install -g ${packageName}@latest`, packageName);
    }
  }

  const keg = /\/(Cellar|Caskroom)\/([^/]+)\//i.exec(toComparablePath(realPath, platform));
  if (keg) {
    const name = keg[2]!;
    return packageManagerFacts('brew', keg[1]!.toLowerCase() === 'caskroom' ? `brew upgrade --cask ${name}` : `brew upgrade ${name}`);
  }

  return OTHER;
}

function extractVersion(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(value);
  return match?.[0] ?? null;
}

function buildNpmPackageUrl(packageName: string): string {
  return `https://registry.npmjs.org/${packageName.replace('/', '%2F')}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export type AgentCliLatestVersionFacts = Readonly<{
  /** The newest version this install's owner would install now; `null` = unknown. */
  latestVersion: string | null;
}>;

/**
 * The newest version the install owner would install. Managed vendor runtimes
 * follow the GitHub latest release or npm stable dist-tag. Native vendors may
 * declare their release endpoint. Transport failures reject so
 * callers can decide what to cache.
 */
export async function fetchAgentCliLatestVersion(params: Readonly<{
  runtimeSpec: AgentCliRuntimeDescriptor;
  installSource: AgentCliInstallSource;
  npmPackageName?: string;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  deps?: Readonly<{
    fetchImpl?: typeof fetch;
    fetchGitHubLatestRelease?: typeof FetchGitHubLatestRelease;
  }>;
}>): Promise<AgentCliLatestVersionFacts> {
  params.signal?.throwIfAborted();
  const source = resolveAgentCliLatestVersionSource(params.runtimeSpec, params);
  if (!source) return { latestVersion: null };
  const env = params.env ?? process.env;

  if (source.kind === 'github_release') {
    // The managed installer follows this declaration, not GitHub's latest.
    // Inventory refreshes need no network observation to rediscover that pin.
    if (params.installSource === 'managed' && source.releaseTag !== undefined) {
      return { latestVersion: extractVersion(source.releaseTag) };
    }
    const managedInstall = params.runtimeSpec.managedInstall;
    if (params.installSource === 'managed' && managedInstall?.kind === 'github_release_binary') {
      const platform = resolveAgentSetupHostPlatform(process.platform);
      if (!platform || (process.arch !== 'x64' && process.arch !== 'arm64')) return { latestVersion: null };
      const { resolveManagedBinaryAsset } = await import('./install/managedGitHubRelease.js');
      const asset = await resolveManagedBinaryAsset({
        managedInstall, platform, arch: process.arch, env, signal: params.signal, deps: params.deps ?? {},
      });
      return { latestVersion: extractVersion(asset?.releaseTag) };
    }
    const releaseRequest = {
      githubRepo: source.githubRepo,
      userAgent: 'happier-cli',
      githubToken: env.GITHUB_TOKEN,
      signal: params.signal,
    };
    const fetchRelease = params.deps?.fetchGitHubLatestRelease
      ?? (await loadReleaseRuntimeGithub()).fetchGitHubLatestRelease;
    const release = await fetchRelease(releaseRequest);
    const tag = readRuntimeGitHubReleaseTag(release);
    return { latestVersion: extractVersion(tag) };
  }

  const fetchImpl = params.deps?.fetchImpl ?? globalThis.fetch;
  if (source.kind === 'vendor_endpoint') {
    const response = await fetchImpl(source.url, { headers: { 'user-agent': 'happier-cli' }, signal: params.signal });
    if (!response.ok) throw new Error(`[vendor] failed to resolve latest ${params.runtimeSpec.id} (${response.status})`);
    const body = await response.text();
    const candidate = source.versionPattern ? new RegExp(source.versionPattern, 'u').exec(body)?.[1] : body.trim();
    const version = extractVersion(candidate);
    return { latestVersion: version === candidate ? version : null };
  }

  const response = await fetchImpl(`${buildNpmPackageUrl(source.packageName)}/${AGENT_RUNTIME_NPM_STABLE_TAG}`, {
    headers: { accept: 'application/json', 'user-agent': 'happier-cli' }, signal: params.signal,
  });
  if (!response.ok) throw new Error(`[npm] failed to resolve latest ${source.packageName} (${response.status})`);
  const payload: unknown = await response.json();
  return { latestVersion: extractVersion(isRecord(payload) ? payload.version : null) };
}
