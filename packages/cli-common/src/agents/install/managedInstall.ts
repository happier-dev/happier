import { existsSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';

import type { AgentCliInstallPlatform, AgentCliManagedInstallSpec } from '@happier-dev/agents';
import type { fetchGitHubLatestRelease, fetchGitHubReleaseByTag } from '@happier-dev/release-runtime';

import { execFileWithDeadline, resolveExecutableSearchPath, resolveWindowsCommandInvocation } from '../../process/index.js';

import { createManagedToolScratchDir } from '../createManagedToolScratchDir.js';
import { removeHappierTempDirAsync } from '../../tempDirs/createHappierTempDir.js';
import { downloadGitHubReleaseAsset } from '../downloadGitHubReleaseAsset.js';
import { extractGitHubReleaseAsset } from '../extractGitHubReleaseAsset.js';
import {
  ensureManagedJavaScriptRuntimeCommand,
  readExplicitJavaScriptRuntimeCommand,
  resolveJavaScriptRuntimePathEntries,
} from '../managedJavaScriptRuntime.js';
import { buildManagedPnpmEnvironment, ensureManagedPnpmCommand, readRawPnpmOverride } from '../managedPnpm.js';
import { promoteManagedCurrentInstall } from '../promoteManagedCurrentInstall.js';
import { resolveManagedPackageBin } from '../managedPackageBin.js';
import { AGENT_RUNTIME_NPM_STABLE_TAG } from '../releaseChannel.js';
import { hasManagedGitHubRelease, recordManagedGitHubRelease, resolveManagedBinaryAsset } from './managedGitHubRelease.js';
import { safeBashSingleQuote } from '../../ssh/shellQuote.js';
import type { AgentInstallProgressCallback } from '../installProgress.js';
import {
  resolveAgentCliManagedCommandRelativePathForRuntime,
  resolveAgentCliManagedInstallRootForRuntime,
  type AgentCliRuntimeDescriptor,
  type AgentCliTargetPlatform,
} from '../resolution.js';

export type ManagedInstallDeps = Readonly<{
  fetchGitHubLatestRelease?: typeof fetchGitHubLatestRelease;
  fetchGitHubReleaseByTag?: typeof fetchGitHubReleaseByTag;
  downloadGitHubReleaseAsset?: typeof downloadGitHubReleaseAsset;
  extractGitHubReleaseAsset?: typeof extractGitHubReleaseAsset;
  ensureManagedPnpmCommand?: typeof ensureManagedPnpmCommand;
  ensureManagedJavaScriptRuntimeCommand?: typeof ensureManagedJavaScriptRuntimeCommand;
  execFileWithDeadline?: typeof execFileWithDeadline;
}>;

export type AppendCommandLogFn = (
  logPath: string,
  cmd: string,
  args: readonly string[],
  stdout: string,
  stderr: string,
  status: number | null,
  signal: NodeJS.Signals | null,
) => void;

export type AppendLogLineFn = (logPath: string, line: string) => void;

function resolveManagedAgentCommandPathInInstallDir(
  runtimeSpec: AgentCliRuntimeDescriptor,
  installDir: string,
  platform: AgentCliInstallPlatform,
): string {
  return join(installDir, resolveAgentCliManagedCommandRelativePathForRuntime(runtimeSpec, platform));
}

async function prepareManagedAgentInstallRoot(
  runtimeSpec: AgentCliRuntimeDescriptor,
  env: NodeJS.ProcessEnv,
  target?: AgentCliTargetPlatform,
): Promise<string> {
  const installRoot = resolveAgentCliManagedInstallRootForRuntime(runtimeSpec, { processEnv: env, ...(target ? { target } : {}) });
  await mkdir(installRoot, { recursive: true });
  // Secure scratch creation makes recursive ancestors private. Only this
  // runtime-code namespace is public; .tmp and install logs remain private.
  if (process.platform !== 'win32') await chmod(dirname(installRoot), 0o755);
  return installRoot;
}

function buildManagedPackageInstallEnvironment(env: NodeJS.ProcessEnv, workspaceDir: string): NodeJS.ProcessEnv {
  const childEnv = buildManagedPnpmEnvironment(env);
  delete childEnv.INIT_CWD;
  delete childEnv.npm_command;
  delete childEnv.npm_config_global_prefix;
  delete childEnv.npm_config_local_prefix;
  delete childEnv.npm_config_prefix;
  delete childEnv.npm_config_user_agent;
  delete childEnv.npm_execpath;
  delete childEnv.npm_lifecycle_event;
  delete childEnv.npm_lifecycle_script;
  delete childEnv.npm_node_execpath;
  for (const key of Object.keys(childEnv)) {
    if (key.startsWith('npm_package_') || key.startsWith('YARN_')) {
      delete childEnv[key];
    }
  }
  childEnv.PWD = workspaceDir;
  return childEnv;
}

async function writeManagedPackageLauncher(params: Readonly<{
  outputPath: string;
  workspaceDir: string;
  binaryName: string;
  runtimePathEntries?: ReadonlyArray<string>;
}>): Promise<void> {
  await mkdir(dirname(params.outputPath), { recursive: true });
  const runtimePathEntries = (params.runtimePathEntries ?? []).map((value) => value.trim()).filter(Boolean);
  const pathPrefix =
    runtimePathEntries.length > 0
      ? `${runtimePathEntries.join(process.platform === 'win32' ? ';' : ':')}${process.platform === 'win32' ? ';' : ':'}`
      : '';
  if (process.platform === 'win32') {
    await writeFile(
      params.outputPath,
      `@echo off\r\nset "PATH=${pathPrefix}%PATH%"\r\n"${join(params.workspaceDir, 'node_modules', '.bin', `${params.binaryName}.cmd`)}" %*\r\nexit /b %ERRORLEVEL%\r\n`,
      'utf8',
    );
    return;
  }

  await writeFile(
    params.outputPath,
    `#!/bin/sh\nPATH=${safeBashSingleQuote(pathPrefix)}"$PATH"\nexport PATH\nexec ${safeBashSingleQuote(join(params.workspaceDir, 'node_modules', '.bin', params.binaryName))} "$@"\n`,
    'utf8',
  );
  await chmod(params.outputPath, 0o755);
}

export async function installManagedPackageAgentCli(params: Readonly<{
  runtimeSpec: AgentCliRuntimeDescriptor;
  managedInstall: Extract<AgentCliManagedInstallSpec, { kind: 'managed_package' }>;
  platform: AgentCliInstallPlatform;
  env: NodeJS.ProcessEnv;
  logPath: string;
  deps: ManagedInstallDeps;
  signal?: AbortSignal;
  appendCommandLog: AppendCommandLogFn;
  onProgress?: AgentInstallProgressCallback;
  appendLogLine: AppendLogLineFn;
  canReplaceExistingCurrent?: () => boolean;
}>): ReturnType<typeof promoteManagedCurrentInstall> {
  params.signal?.throwIfAborted();
  const pnpmCommand = await (params.deps.ensureManagedPnpmCommand ?? ensureManagedPnpmCommand)(params.env, {}, { signal: params.signal, onProgress: params.onProgress });
  if (!pnpmCommand) {
    const rawPnpmOverride = readRawPnpmOverride(params.env);
    if (rawPnpmOverride) {
      throw new Error(
        `Managed pnpm is unavailable because HAPPIER_PNPM_BIN is set but does not point to a supported pnpm entrypoint. Fix HAPPIER_PNPM_BIN or unset it, then retry the install.`,
      );
    }
    throw new Error('Managed pnpm is unavailable');
  }
  const jsRuntimeCommand =
    await (params.deps.ensureManagedJavaScriptRuntimeCommand ?? ensureManagedJavaScriptRuntimeCommand)(params.env, {}, { signal: params.signal, onProgress: params.onProgress });
  if (!jsRuntimeCommand) {
    const rawRuntimeOverride = readExplicitJavaScriptRuntimeCommand(params.env);
    if (rawRuntimeOverride) {
      throw new Error(
        'Managed JavaScript runtime is unavailable because HAPPIER_JS_RUNTIME_PATH, HAPPIER_MANAGED_NODE_BIN, or HAPPIER_NODE_PATH is set but does not point to a supported JavaScript runtime entrypoint. Fix the override or unset it, then retry the install.',
      );
    }
    throw new Error('Managed JavaScript runtime is unavailable');
  }

  params.signal?.throwIfAborted();
  const installRoot = await prepareManagedAgentInstallRoot(params.runtimeSpec, params.env);
  const scratchDir = await createManagedToolScratchDir({
    installDir: installRoot,
    prefix: params.runtimeSpec.id,
  });
  try {
    const candidateDir = join(scratchDir, 'candidate');
    const workspaceDir = join(candidateDir, 'workspace');
    const launcherPath = resolveManagedAgentCommandPathInInstallDir(params.runtimeSpec, candidateDir, params.platform);
    const launcherWorkspaceDir = join(installRoot, 'current', 'workspace');
    const runtimePathEntries = resolveJavaScriptRuntimePathEntries({
      processEnv: params.env,
      runtimeCommand: jsRuntimeCommand,
    });

    await mkdir(workspaceDir, { recursive: true });
    const packageSetup = params.managedInstall.packageBinarySetup;
    const definition = packageSetup?.kind === 'npm_package_bin' ? packageSetup.managedAcpDefinition : undefined;
    await writeFile(
      join(workspaceDir, 'package.json'),
      // happier-provider- is a persisted artifact name inside existing managed installs; kept in R.16.
      JSON.stringify({ name: `happier-provider-${params.runtimeSpec.id}`, private: true, version: '0.0.0',
        ...(definition && packageSetup?.kind === 'npm_package_bin' ? { happierManagedAcp: {
          definitionId: definition.definitionId, title: definition.title, kind: 'npm', version: packageSetup.version,
        } } : {}) }, null, 2),
      'utf8',
    );
    if (packageSetup?.dependencyPins) {
      await writeFile(join(workspaceDir, 'pnpm-workspace.yaml'), JSON.stringify({ overrides: packageSetup.dependencyPins }), 'utf8');
    }

    const childEnv = buildManagedPackageInstallEnvironment(params.env, workspaceDir);
    if (runtimePathEntries.length > 0) {
      const searchPath = resolveExecutableSearchPath(childEnv);
      // A copied Windows environment spells it `Path`; beside `PATH` the child would get only one of them.
      if (process.platform === 'win32') {
        for (const key of Object.keys(childEnv)) if (key.toUpperCase() === 'PATH') delete childEnv[key];
      }
      childEnv.PATH = [...runtimePathEntries, searchPath].filter((value) => value.length > 0).join(delimiter);
    }
    const { packageName, allowBuild } = params.managedInstall;
    // Built-in Agents declare a bare npm identity. Typed package recipes can
    // opt into the same channel or carry an exact version (including custom ACP).
    const stablePackageName = packageSetup?.version === AGENT_RUNTIME_NPM_STABLE_TAG
      ? packageSetup.packageName
      : !packageSetup && /^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/i.test(packageName) ? packageName : null;
    const addArgs = [
      '--dir', workspaceDir, 'add', stablePackageName ? `${stablePackageName}@${AGENT_RUNTIME_NPM_STABLE_TAG}` : packageName,
      // Save pnpm's resolved version in the promoted workspace. Exempt only
      // the vendor package from the release-age hold, keeping it for dependencies.
      ...(stablePackageName ? ['--save-exact', `--config.minimum-release-age-exclude=${stablePackageName}`] : []),
      ...(allowBuild === true
        ? [`--allow-build=${packageName}`, '--ignore-scripts=false']
        : ['--ignore-scripts']),
    ];
    params.onProgress?.({ t: 'log', line: `Installing ${packageName}` });
    params.signal?.throwIfAborted();
    const invocation = resolveWindowsCommandInvocation({ command: pnpmCommand, args: addArgs, env: childEnv });
    try {
      const result = await (params.deps.execFileWithDeadline ?? execFileWithDeadline)(invocation.command, invocation.args, {
        cwd: workspaceDir,
        encoding: 'utf8',
        env: childEnv,
        windowsHide: true,
        windowsVerbatimArguments: invocation.windowsVerbatimArguments,
        signal: params.signal,
      });
      params.appendCommandLog(params.logPath, pnpmCommand, addArgs, String(result.stdout), String(result.stderr), 0, null);
    } catch (error) {
      const failure = error as { stdout?: unknown; stderr?: unknown; code?: unknown; signal?: NodeJS.Signals };
      params.appendCommandLog(params.logPath, pnpmCommand, addArgs,
        String(failure.stdout ?? ''), String(failure.stderr ?? ''),
        typeof failure.code === 'number' ? failure.code : null, failure.signal ?? null);
      throw error;
    }
    params.signal?.throwIfAborted();

    const packageBinarySetup = params.managedInstall.packageBinarySetup;
    const selectedPackageBin = packageBinarySetup?.kind === 'npm_package_bin'
      ? resolveManagedPackageBin({ workspaceDir, ...packageBinarySetup }) : params.managedInstall.binaryName;
    if (!selectedPackageBin) throw new Error('Installed npm package does not provide an unambiguous executable for the selected release');
    await writeManagedPackageLauncher({
      outputPath: launcherPath,
      workspaceDir: launcherWorkspaceDir,
      binaryName: selectedPackageBin,
      runtimePathEntries,
    });

    params.signal?.throwIfAborted();
    return await promoteManagedCurrentInstall({
      installRoot,
      signal: params.signal,
      candidatePath: candidateDir,
      preserveExistingCurrent: definition !== undefined && !params.canReplaceExistingCurrent,
      canReplaceExistingCurrent: params.canReplaceExistingCurrent,
      reportWarning: (message) => params.appendLogLine(params.logPath, `# ${message}`),
    });
  } finally {
    await removeHappierTempDirAsync(scratchDir);
  }
}

export async function installManagedBinaryAgentCli(params: Readonly<{
  runtimeSpec: AgentCliRuntimeDescriptor;
  managedInstall: Extract<AgentCliManagedInstallSpec, { kind: 'github_release_binary' }>;
  platform: AgentCliInstallPlatform;
  /** Another platform's CPU architecture (a Session target): staged in its own root, never this Machine's CLI. */
  target?: AgentCliTargetPlatform;
  existingTarget?: Readonly<{ command: string; installDir: string }>;
  env: NodeJS.ProcessEnv;
  logPath: string;
  deps: ManagedInstallDeps;
  signal?: AbortSignal;
  appendLogLine: AppendLogLineFn;
  onProgress?: AgentInstallProgressCallback;
}>): Promise<boolean> {
  params.signal?.throwIfAborted();
  const platform = params.target?.platform ?? params.platform;
  const installRoot = await prepareManagedAgentInstallRoot(params.runtimeSpec, params.env, params.target);
  const asset = await resolveManagedBinaryAsset({
    managedInstall: params.managedInstall,
    platform,
    arch: params.target?.arch ?? process.arch,
    deps: params.deps,
    env: params.env,
    signal: params.signal,
  });
  if (!asset) {
    throw new Error(`No ${params.managedInstall.binaryName} release asset found for ${platform}/${params.target?.arch ?? process.arch}`);
  }
  if (params.existingTarget
    && existsSync(params.existingTarget.command)
    && await hasManagedGitHubRelease(params.existingTarget.installDir, asset)) return true;

  const scratchDir = await createManagedToolScratchDir({
    installDir: installRoot,
    prefix: params.runtimeSpec.id,
  });
  try {
    const archivePath = join(scratchDir, asset.name);
    const extractDir = join(scratchDir, 'extract');
    const candidateDir = join(scratchDir, 'candidate');
    const candidateBinPath = resolveManagedAgentCommandPathInInstallDir(params.runtimeSpec, candidateDir, platform);
    const archiveEntries = params.managedInstall.archiveEntriesByPlatform?.[platform];

    await (params.deps.downloadGitHubReleaseAsset ?? downloadGitHubReleaseAsset)({
      url: asset.url,
      destinationPath: archivePath,
      digest: asset.digest,
      requireDigest: true,
      userAgent: 'happier-cli',
      signal: params.signal,
      onProgress: params.onProgress,
    });

    await mkdir(dirname(candidateBinPath), { recursive: true });
    await (params.deps.extractGitHubReleaseAsset ?? extractGitHubReleaseAsset)({
      archivePath,
      signal: params.signal,
      archiveName: asset.name,
      extractDir,
      outputPath: candidateBinPath,
      outputDir: candidateDir,
      archiveEntries,
      archiveExtractionLimits: params.managedInstall.archiveExtractionLimits,
    });

    for (const entry of archiveEntries ?? []) {
      const installedPath = join(candidateDir, ...entry.destinationPath.split('/'));
      const installedStat = await stat(installedPath).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (!installedStat?.isFile()) {
        throw new Error(`[github-release] required archive member was not staged: ${entry.archivePath}`);
      }
    }

    await recordManagedGitHubRelease(candidateDir, asset);
    params.appendLogLine(params.logPath, `# asset: ${asset.name}`);
    if (asset.releaseTag) params.appendLogLine(params.logPath, `# selected release: ${asset.releaseTag}`);
    params.signal?.throwIfAborted();
    await promoteManagedCurrentInstall({
      installRoot,
      signal: params.signal,
      candidatePath: candidateDir,
      reportWarning: (message) => params.appendLogLine(params.logPath, `# ${message}`),
      // Promotion is a filesystem operation of this Machine (versioned `active` links need a POSIX host).
      activateVersionedRelease: process.platform !== 'win32',
    });
    return false;
  } finally {
    await removeHappierTempDirAsync(scratchDir);
  }
}
