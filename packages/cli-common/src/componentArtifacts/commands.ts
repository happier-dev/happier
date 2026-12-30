import { execFileSync, spawn, type StdioOptions } from 'node:child_process';
import { join } from 'node:path';
import { rm, stat } from 'node:fs/promises';
import { accessSync, constants as fsConstants, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { commandExistsOnPath } from '../process/index.js';
import { resolveWindowsCommandInvocation } from '../process/index.js';
import { expandHomeDirPath } from '../path/expandHomeDirPath.js';

export type RunCommand = (
  cmd: string,
  args: string[],
  options?: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    stdio?: StdioOptions;
    input?: string;
    timeoutMs?: number;
  },
) => Promise<void> | void;

// Standalone tools must not execute project-local Bun preload configuration.
export const DEFAULT_BUN_COMPILE_OPTIONS = Object.freeze({ autoloadBunfig: false });

const DEFAULT_BUN_COMPILE_ATTEMPTS = 3;
const MAX_BUN_COMPILE_ATTEMPTS = 5;

export async function execOrThrow(
  cmd: string,
  args: string[],
  { cwd = process.cwd(), env = process.env, stdio = 'inherit', input, timeoutMs, teeStderr = false }: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    stdio?: StdioOptions;
    input?: string;
    timeoutMs?: number;
    teeStderr?: boolean;
  } = {},
): Promise<void> {
  const invocation = resolveWindowsCommandInvocation({
    command: cmd,
    args,
    env,
  });
  await new Promise<void>((resolvePromise, rejectPromise) => {
    let childStdio = Array.isArray(stdio) ? [...stdio] : [stdio, stdio, stdio];
    if (input != null) childStdio[0] = 'pipe';
    const streamStderr = teeStderr && (childStdio[2] === 'inherit' || childStdio[2] === 2);
    if (streamStderr) childStdio[2] = 'pipe';
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(invocation.command, invocation.args, {
        cwd,
        env,
        stdio: input != null || streamStderr ? childStdio : stdio,
        ...(invocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      });
    } catch (error) {
      const wrapped = new Error(`[component-artifacts] failed to run ${cmd}: ${error instanceof Error ? error.message : String(error)}`);
      const errorCode = error && typeof error === 'object' && 'code' in error
        ? String(error.code ?? '')
        : '';
      if (errorCode) Object.assign(wrapped, { code: errorCode });
      Object.assign(wrapped, { cause: error });
      rejectPromise(wrapped);
      return;
    }

    let stderr = '';
    let settled = false;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const finish = (operation: () => void) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      operation();
    };
    child.stderr?.on('data', (chunk) => {
      if (streamStderr) process.stderr.write(chunk);
      stderr += String(chunk);
    });
    child.stdout?.resume();
    child.on('error', (error) => {
      finish(() => {
        const wrapped = new Error(`[component-artifacts] failed to run ${cmd}: ${String(error.message || error)}`);
        const errorCode = error && typeof error === 'object' && 'code' in error
          ? String(error.code ?? '')
          : '';
        if (errorCode) Object.assign(wrapped, { code: errorCode });
        Object.assign(wrapped, { cause: error });
        rejectPromise(wrapped);
      });
    });
    child.on('close', (code) => {
      finish(() => {
        if (code === 0) {
          resolvePromise();
          return;
        }
        const diagnostic = stderr.trim();
        rejectPromise(new Error(
          `[component-artifacts] ${cmd} exited with status ${code ?? 'null'}${diagnostic ? `: ${diagnostic}` : ''}`,
        ));
      });
    });
    if (input != null) {
      child.stdin?.end(input);
    }
    if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timeout = setTimeout(() => {
        finish(() => {
          child.kill();
          const error = new Error(`[component-artifacts] ${cmd} timed out after ${timeoutMs}ms`);
          Object.assign(error, { code: 'ETIMEDOUT' });
          rejectPromise(error);
        });
      }, timeoutMs);
    }
  });
}

export function commandExists(cmd: string): boolean {
  return commandExistsOnPath(cmd);
}

function resolveBunExecutableBasename(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'bun.exe' : 'bun';
}

function isRunnableExecutablePath(pathLike: string | null | undefined, platform: NodeJS.Platform = process.platform): boolean {
  const candidate = String(pathLike ?? '').trim();
  if (!candidate) return false;
  try {
    accessSync(candidate, platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function readBunCompilerVersion(command: string, processEnv: NodeJS.ProcessEnv): string {
  const invocation = resolveWindowsCommandInvocation({ command, args: ['--version'], env: processEnv });
  return execFileSync(invocation.command, invocation.args, {
    encoding: 'utf8', env: processEnv,
    ...(invocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  }).trim();
}

function* resolveUserBunCandidates(processEnv: NodeJS.ProcessEnv, platform: NodeJS.Platform): Generator<string> {
  const executableName = resolveBunExecutableBasename(platform);
  const candidateDirs = [
    String(processEnv.HOME ?? '').trim() ? join(String(processEnv.HOME).trim(), '.bun', 'bin') : '',
    String(processEnv.USERPROFILE ?? '').trim() ? join(String(processEnv.USERPROFILE).trim(), '.bun', 'bin') : '',
    String(processEnv.BUN_INSTALL ?? '').trim() ? join(String(processEnv.BUN_INSTALL).trim(), 'bin') : '',
  ].filter(Boolean);

  for (const dir of new Set(candidateDirs)) {
    const candidate = join(dir, executableName);
    if (isRunnableExecutablePath(candidate, platform)) yield candidate;
  }
}

export function resolveBunCommand({
  processEnv = process.env,
  commandProbe = commandExists,
  platform = process.platform,
}: {
  processEnv?: NodeJS.ProcessEnv;
  commandProbe?: (cmd: string) => boolean;
  platform?: NodeJS.Platform;
} = {}): string | null {
  const explicit = expandHomeDirPath(String(processEnv.HAPPIER_BUN_PATH ?? '').trim(), processEnv);
  if (isRunnableExecutablePath(explicit, platform)) {
    return explicit;
  }

  if (commandProbe('bun')) {
    return 'bun';
  }

  return resolveUserBunCandidates(processEnv, platform).next().value ?? null;
}

/** Build-only selection: every standalone compiler must match the checkout pin. */
export function resolveBunCompilerCommand({
  repoRoot = fileURLToPath(new URL('../../../../', import.meta.url)),
  bunCommand,
  processEnv = process.env,
  commandProbe = commandExists,
  platform = process.platform,
}: {
  repoRoot?: string;
  bunCommand?: string;
  processEnv?: NodeJS.ProcessEnv;
  commandProbe?: (cmd: string) => boolean;
  platform?: NodeJS.Platform;
} = {}): string {
  const explicitCommand = String(bunCommand ?? '').trim();
  const explicitPath = expandHomeDirPath(String(processEnv.HAPPIER_BUN_PATH ?? '').trim(), processEnv);
  const command = explicitCommand && explicitCommand !== 'bun'
    ? explicitCommand
    : explicitPath || explicitCommand || resolveBunCommand({ processEnv, commandProbe, platform });
  if (!command) throw new Error('[component-artifacts] bun is required to compile binary artifacts');
  const pinPath = join(repoRoot, 'apps', 'stack', 'scripts', 'provision', '.bun-version');
  const expectedVersion = readFileSync(pinPath, 'utf8').trim();
  if (!/^\d+\.\d+\.\d+$/.test(expectedVersion)) {
    throw new Error(`[component-artifacts] invalid Bun build pin: ${pinPath}`);
  }
  const actualVersion = readBunCompilerVersion(command, processEnv);
  if (actualVersion === expectedVersion) return command;

  // Environment overrides and exact compiler paths (including a running build
  // runner's process.execPath) must be admitted themselves, never substituted.
  if (!explicitPath && (!explicitCommand || explicitCommand === 'bun')) {
    for (const candidate of resolveUserBunCandidates(processEnv, platform)) {
      if (candidate !== command && readBunCompilerVersion(candidate, processEnv) === expectedVersion) return candidate;
    }
  }
  throw new Error(`[component-artifacts] this checkout requires Bun ${expectedVersion}; selected ${command} reports ${actualVersion}. Install the pinned runtime or set HAPPIER_BUN_PATH to it, then rebuild.`);
}

export function resolvePnpmCommand({
  commandProbe = commandExists,
}: {
  commandProbe?: (cmd: string) => boolean;
} = {}): { cmd: string; args: string[] } {
  if (commandProbe('pnpm')) return { cmd: 'pnpm', args: [] };
  throw new Error('[component-artifacts] building binary artifacts requires pnpm on PATH');
}

export async function ensureFileExists(path: string): Promise<void> {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) {
    throw new Error(`[component-artifacts] expected file to exist: ${path}`);
  }
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error ?? '');
}

function isTransientBunExecutableExtractionFailure(error: unknown): boolean {
  const message = getErrorMessage(error);
  return message.includes('Failed to extract executable')
    && message.includes('download may be incomplete');
}

function extractBunRuntimeCacheEntry(error: unknown): string | null {
  const match = getErrorMessage(error).match(/Failed to extract executable for '([^']+)'/);
  return match?.[1] ?? null;
}

function resolveBunCompileMaxAttempts(rawValue: string | undefined, override: number | undefined): number {
  const value = override ?? Number.parseInt(String(rawValue ?? ''), 10);
  if (!Number.isFinite(value)) return DEFAULT_BUN_COMPILE_ATTEMPTS;
  return Math.min(MAX_BUN_COMPILE_ATTEMPTS, Math.max(1, Math.trunc(value)));
}

async function clearTransientBunCompileArtifacts(error: unknown, outfile: string): Promise<void> {
  await rm(outfile, { force: true }).catch(() => undefined);

  const cacheEntry = extractBunRuntimeCacheEntry(error);
  if (!cacheEntry) return;

  const candidateCacheDirs = [
    String(process.env.BUN_INSTALL ?? '').trim() ? join(String(process.env.BUN_INSTALL).trim(), 'install', 'cache') : '',
    String(process.env.HOME ?? '').trim() ? join(String(process.env.HOME).trim(), '.bun', 'install', 'cache') : '',
    String(process.env.USERPROFILE ?? '').trim() ? join(String(process.env.USERPROFILE).trim(), '.bun', 'install', 'cache') : '',
  ].filter(Boolean);

  await Promise.all([...new Set(candidateCacheDirs)].map((cacheDir) => (
    rm(join(cacheDir, cacheEntry), { recursive: true, force: true }).catch(() => undefined)
  )));
}

export async function compileBunBinary({
  entrypoint,
  repoRoot,
  bunTarget,
  outfile,
  cwd = process.cwd(),
  externals = [],
  bunCommand,
  runCommand = execOrThrow,
  maxAttempts,
  buildRunnerEntrypoint,
  autoloadDotenv,
  autoloadBunfig = DEFAULT_BUN_COMPILE_OPTIONS.autoloadBunfig,
  autoloadPackageJson,
  defines = {},
}: {
  entrypoint: string;
  repoRoot?: string;
  bunTarget: string;
  outfile: string;
  cwd?: string;
  externals?: string[];
  bunCommand?: string;
  runCommand?: RunCommand;
  maxAttempts?: number;
  buildRunnerEntrypoint?: string;
  autoloadDotenv?: boolean;
  autoloadBunfig?: boolean;
  autoloadPackageJson?: boolean;
  defines?: Readonly<Record<string, string>>;
}): Promise<void> {
  const resolvedBunCommand = resolveBunCompilerCommand({ repoRoot, bunCommand });
  const args = buildRunnerEntrypoint
    ? [
        // The runner imports workspace sources; their packages need not be built.
        '--conditions=happier-source',
        buildRunnerEntrypoint,
        `--target=${bunTarget}`,
        `--entrypoint=${entrypoint}`,
        `--outfile=${outfile}`,
      ]
    : ['build', '--compile', '--no-cache', `--target=${bunTarget}`, entrypoint, '--outfile', outfile];
  for (const [name, value] of Object.entries(defines)) args.push(`--define=${name}=${value}`);
  const appendCompileAutoloadOption = (name: 'dotenv' | 'bunfig' | 'package-json', enabled: boolean | undefined): void => {
    if (enabled === undefined) return;
    if (buildRunnerEntrypoint && name !== 'bunfig') {
      throw new Error(`[component-artifacts] compile autoload options are unsupported by the custom Bun build runner: ${name}`);
    }
    args.push(enabled ? `--compile-autoload-${name}` : `--no-compile-autoload-${name}`);
  };
  appendCompileAutoloadOption('dotenv', autoloadDotenv);
  appendCompileAutoloadOption('bunfig', autoloadBunfig);
  appendCompileAutoloadOption('package-json', autoloadPackageJson);
  for (const external of externals) {
    const value = String(external ?? '').trim();
    if (!value) continue;
    if (buildRunnerEntrypoint) {
      args.push(`--external=${value}`);
    } else {
      args.push('--external', value);
    }
  }
  const attempts = resolveBunCompileMaxAttempts(process.env.HAPPIER_BUN_COMPILE_ATTEMPTS, maxAttempts);
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      if (runCommand === execOrThrow) await execOrThrow(resolvedBunCommand, args, { cwd, teeStderr: true });
      else await runCommand(resolvedBunCommand, args, { cwd });
      break;
    } catch (error) {
      if (attempt >= attempts || !isTransientBunExecutableExtractionFailure(error)) {
        throw error;
      }
      await clearTransientBunCompileArtifacts(error, outfile);
    }
  }
  const startedAt = Date.now();
  const timeoutMs = 5_000;
  while (Date.now() - startedAt < timeoutMs) {
    const info = await stat(outfile).catch(() => null);
    if (info?.isFile()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`[component-artifacts] bun build succeeded but compiled output is missing: ${outfile}`);
}
