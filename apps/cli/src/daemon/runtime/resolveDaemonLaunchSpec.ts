import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, join, relative, sep } from 'node:path';

import { IROH_RELAY_POLICY_ENV_KEY, IROH_RELAY_URLS_ENV_KEY } from '@happier-dev/iroh-native/node';
import { parseOptionalBooleanEnv } from '@happier-dev/protocol/env/parseBooleanEnv';
import { assertSourceRuntimeDependenciesCurrent, resolveSourceRevisionCliRuntimeFlags, withSourceRuntimeCommandPath } from '@happier-dev/cli-common/sourceRuntimeEntries';

import { resolveCliHappyHomeDir } from '@/configuration/resolveCliHappyHomeDir';
import { projectPath } from '@/projectPath';
import { resolvePackagedRuntimeEntrypoint } from '@/packagedRuntime/resolvePackagedRuntimeEntrypoint';
import { ensureJavaScriptRuntimeExecutable } from '@/packagedRuntime/js/ensureJavaScriptRuntimeExecutable';
import { isEmbeddedBunBundlePath } from '@/packagedRuntime/js/isEmbeddedBunBundlePath';
import {
  buildCurrentProcessSourceInvocation,
  buildHappyCliSubprocessLaunchSpec,
  resolveCliSourceRuntimeFlags,
  resolveCliTsxTsconfigPath,
} from '@/utils/spawnHappyCLI';

export type DaemonLaunchSpec = Readonly<{
  filePath: string;
  args: string[];
  env?: Record<string, string>;
}>;

function normalizeExecutableBase(pathLike: string): string {
  const normalized = String(pathLike ?? '').trim().replaceAll('\\', '/');
  return normalized.split('/').at(-1)?.toLowerCase() ?? '';
}

function isRuntimeExecutablePath(pathLike: string): boolean {
  const base = normalizeExecutableBase(pathLike);
  return (
    base === 'node'
    || base === 'node.exe'
    || base === 'bun'
    || base === 'bun.exe'
    || base === 'happier-js-runtime'
    || base === 'happier-js-runtime.cmd'
  );
}

function isPackagedEntrypointPath(pathLike: string): boolean {
  const normalized = String(pathLike ?? '').trim().replaceAll('\\', '/').toLowerCase();
  return normalized.endsWith('/package-dist/index.mjs') || normalized.endsWith('/dist/index.mjs');
}

function hasDaemonStackContext(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(
    env.HAPPIER_STACK_REPO_DIR ||
    env.HAPPIER_STACK_CLI_ROOT_DIR ||
    env.HAPPIER_STACK_STACK
  );
}

function shouldPreferDaemonTsxSourceEntrypoint(env: NodeJS.ProcessEnv = process.env): boolean {
  if (
    typeof env.HAPPIER_CLI_SUBPROCESS_ENTRYPOINT === 'string'
    && env.HAPPIER_CLI_SUBPROCESS_ENTRYPOINT.trim().length > 0
  ) {
    return false;
  }
  const explicitPreference = parseOptionalBooleanEnv(env.HAPPIER_CLI_SUBPROCESS_PREFER_TSX);
  if (explicitPreference !== null) return explicitPreference;
  return env.HAPPIER_VARIANT === 'dev' || hasDaemonStackContext(env);
}

function resolveBundledCurrentProcessLaunchSpec(
  cliArgs: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): DaemonLaunchSpec | null {
  const currentExecPath = String(process.execPath ?? '').trim();
  if (!currentExecPath) return null;

  const bundledScriptPath = String(process.argv[1] ?? '').trim();
  if (!isRuntimeExecutablePath(currentExecPath)) {
    return {
      filePath: currentExecPath,
      args: [...cliArgs],
    };
  }

  // When we are already running through a managed JS runtime wrapper with a concrete packaged
  // entrypoint, keep using the same executable + entrypoint pair. This prevents detached daemon
  // relaunch from drifting to a runtime resolved from a different home/profile.
  if (isPackagedEntrypointPath(bundledScriptPath) && !shouldPreferDaemonTsxSourceEntrypoint(env)) {
    const currentExecBase = normalizeExecutableBase(currentExecPath);
    if (currentExecBase !== 'bun' && currentExecBase !== 'bun.exe') {
      return {
        filePath: currentExecPath,
        args: [bundledScriptPath, ...cliArgs],
      };
    }
  }

  if (!isEmbeddedBunBundlePath(bundledScriptPath)) {
    return null;
  }
  const currentExecBase = normalizeExecutableBase(currentExecPath);
  if (currentExecBase !== 'bun' && currentExecBase !== 'bun.exe') {
    return null;
  }
  if (process.platform === 'win32') {
    // Bun virtual bundle paths like `B:/~BUN/root/happier.exe` are process-local and can fail
    // when reused from detached children. On Windows, prefer resolving a packaged entrypoint
    // under a stable JS runtime in the fallback path below.
    return null;
  }

  return {
    filePath: currentExecPath,
    args: [bundledScriptPath, ...cliArgs],
  };
}

function shouldAllowDaemonTsxFallback(env: NodeJS.ProcessEnv = process.env): boolean {
  const explicit = parseOptionalBooleanEnv(env.HAPPIER_CLI_SUBPROCESS_ALLOW_TSX_FALLBACK);
  if (explicit !== null) return explicit;
  return env.HAPPIER_VARIANT === 'dev' || hasDaemonStackContext(env);
}

function resolveSourceEntrypoint(): string {
  return join(projectPath(), 'src', 'index.ts');
}

function resolveDaemonTsxSourceLaunchSpec(
  runtimeExecutable: string,
  cliArgs: readonly string[],
): DaemonLaunchSpec | null {
  const sourceEntrypoint = resolveSourceEntrypoint();
  if (!existsSync(sourceEntrypoint)) return null;

  return {
    filePath: runtimeExecutable,
    args: ['--no-warnings', '--no-deprecation', ...resolveCliSourceRuntimeFlags(), sourceEntrypoint, ...cliArgs],
    env: {
      TSX_TSCONFIG_PATH: resolveCliTsxTsconfigPath(),
    },
  };
}

function shouldPreferWindowsPackagedBinaryForEmbeddedBunLaunch(): boolean {
  if (process.platform !== 'win32') return false;
  const execBase = normalizeExecutableBase(process.execPath);
  if (execBase !== 'bun' && execBase !== 'bun.exe') return false;
  return isEmbeddedBunBundlePath(String(process.argv[1] ?? '').trim());
}

function resolveWindowsSiblingPackagedBinary(packagedEntrypoint: string): string | null {
  if (process.platform !== 'win32') return null;
  const normalizedEntrypoint = String(packagedEntrypoint ?? '').trim();
  if (!normalizedEntrypoint || isEmbeddedBunBundlePath(normalizedEntrypoint)) {
    return null;
  }
  const entrypointForwardSlashes = normalizedEntrypoint.replaceAll('\\', '/');
  const packageDistSuffix = '/package-dist/index.mjs';
  if (!entrypointForwardSlashes.toLowerCase().endsWith(packageDistSuffix)) {
    return null;
  }
  const runtimeRoot = entrypointForwardSlashes.slice(0, -packageDistSuffix.length);
  if (!runtimeRoot) {
    return null;
  }
  const siblingBinaryForwardSlashes = `${runtimeRoot}/happier.exe`;
  const siblingBinaryNativeSeparators = normalizedEntrypoint.includes('\\')
    ? siblingBinaryForwardSlashes.replaceAll('/', '\\')
    : siblingBinaryForwardSlashes;
  if (
    isEmbeddedBunBundlePath(siblingBinaryNativeSeparators)
    || (
      !existsSync(siblingBinaryNativeSeparators)
      && !existsSync(siblingBinaryForwardSlashes)
    )
  ) {
    return null;
  }
  return siblingBinaryNativeSeparators;
}

async function resolveSelectedStackSourceLaunch(
  cliArgs: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<DaemonLaunchSpec | null> {
  const statePath = String(env.HAPPIER_STACK_RUNTIME_STATE_PATH ?? '').trim();
  if (!statePath || !hasDaemonStackContext(env)
    || cliArgs[0] !== 'daemon' || cliArgs[1] !== 'start-sync'
    || parseOptionalBooleanEnv(env.HAPPIER_CLI_SUBPROCESS_RUNTIME_BACKED) === true
    || String(env.HAPPIER_CLI_SUBPROCESS_DAEMON_DIST_CLOSURE_FINGERPRINT ?? '').trim()) return null;

  // Stack owns both initial startup and restart selection. A promoted managed
  // payload serves isolation effects and must not choose this daemon's code.
  const state: unknown = JSON.parse(readFileSync(statePath, 'utf8'));
  if (!state || typeof state !== 'object' || !('sourceRuntimeLaunch' in state)
    || state.sourceRuntimeLaunch == null) return null;
  const launch = state.sourceRuntimeLaunch;
  if (!launch || typeof launch !== 'object'
    || !('entrypoint' in launch) || typeof launch.entrypoint !== 'string'
    || !('cliDir' in launch) || typeof launch.cliDir !== 'string'
    || !isAbsolute(launch.entrypoint) || !isAbsolute(launch.cliDir)
    || !existsSync(launch.entrypoint) || !existsSync(launch.cliDir)) {
    throw new Error('The selected Stack source daemon launch is unavailable; keep the incumbent and rebuild its source bundle.');
  }
  const selectedRelativePath = relative(realpathSync(launch.cliDir), realpathSync(launch.entrypoint));
  if (!selectedRelativePath || selectedRelativePath === '..'
    || selectedRelativePath.startsWith(`..${sep}`) || isAbsolute(selectedRelativePath)) {
    throw new Error('The selected Stack source daemon launch is unavailable outside its CLI root.');
  }
  await assertSourceRuntimeDependenciesCurrent({ entrypoint: launch.entrypoint, env });
  const runtimeExecutable = await ensureJavaScriptRuntimeExecutable({
    isBunRuntime: false, processEnv: env, currentExecPath: process.execPath,
  });
  if (!runtimeExecutable) throw new Error('Daemon launch requires a JavaScript runtime, but none could be resolved');
  const publishedEnv: Record<string, string> = {};
  if ('env' in launch && launch.env !== null && typeof launch.env === 'object') {
    for (const [name, value] of Object.entries(launch.env)) {
      if ((name === 'HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT'
        || name === 'HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA'
        // Without it the successor would add to its predecessor's list, and the Stack would find none for it.
        || name === 'HAPPIER_SOURCE_RUNTIME_LOADED_FILES'
        || name === 'HAPPIER_SOURCE_RUNTIME_PLUGIN_MANIFEST_ROOT'
        || name === IROH_RELAY_POLICY_ENV_KEY || name === IROH_RELAY_URLS_ENV_KEY)
        && typeof value === 'string') publishedEnv[name] = value;
    }
  }
  // All daemons of a Stack share this record; each one's `happier` command lives in its own home.
  for (const [name, value] of Object.entries(withSourceRuntimeCommandPath({ env, cliHomeDir: resolveCliHappyHomeDir(env) }))) {
    if (/^(PATH|PATHEXT)$/i.test(name) && value !== undefined) publishedEnv[name] = value;
  }
  return {
    filePath: runtimeExecutable,
    args: ['--no-warnings', '--no-deprecation', ...resolveSourceRevisionCliRuntimeFlags(launch.entrypoint), launch.entrypoint, ...cliArgs],
    // Stack publishes the guest CLI payload, the list of loaded files and validated relay settings.
    // Root/entry fields still derive
    // from the validated selection so no incumbent support root survives.
    env: {
      ...publishedEnv,
      HAPPIER_STACK_CLI_ROOT_DIR: launch.cliDir,
      HAPPIER_CLI_ROOT_DIR: launch.cliDir,
      HAPPIER_CLI_SUBPROCESS_ENTRYPOINT: launch.entrypoint,
      HAPPIER_CLI_SUBPROCESS_PREFER_TSX: '0',
      HAPPIER_CLI_SUBPROCESS_ALLOW_TSX_FALLBACK: '0',
    },
  };
}

export async function resolveDaemonLaunchSpec(
  cliArgs: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<DaemonLaunchSpec> {
  const selectedSourceLaunch = await resolveSelectedStackSourceLaunch(cliArgs, env);
  if (selectedSourceLaunch) return selectedSourceLaunch;
  // The Stack-admitted closure decides which code a stack daemon runs. It must win over reusing
  // this process's own entrypoint: a daemon started from a last-green pinned runner would
  // otherwise relaunch that same stale runner on every self-restart, while its environment
  // (and therefore /ping) already claims the successor fingerprint.
  const admittedDaemonDistFingerprint = String(
    env.HAPPIER_CLI_SUBPROCESS_DAEMON_DIST_CLOSURE_FINGERPRINT ?? '',
  ).trim();
  if (
    hasDaemonStackContext(env)
    && cliArgs[0] === 'daemon'
    && cliArgs[1] === 'start-sync'
    && admittedDaemonDistFingerprint
    && parseOptionalBooleanEnv(env.HAPPIER_CLI_SUBPROCESS_PREFER_TSX) !== true
  ) {
    // This branch consumes the admitted JS closure even when its parent is a
    // native launcher, so it needs the same managed-runtime bootstrap as the
    // ordinary packaged fallback below before synchronous launch resolution.
    const runtimeExecutable = await ensureJavaScriptRuntimeExecutable({
      isBunRuntime: false,
      processEnv: env,
      currentExecPath: process.execPath,
    });
    if (!runtimeExecutable) {
      throw new Error('Daemon launch requires a JavaScript runtime, but none could be resolved');
    }
    const launchSpec = buildHappyCliSubprocessLaunchSpec([...cliArgs], {
      allowAdmittedDaemonStartupClosure: true,
      environment: env,
    });
    return {
      filePath: launchSpec.filePath,
      args: launchSpec.args,
      ...(launchSpec.env ? { env: launchSpec.env } : {}),
    };
  }

  const bundledCurrentProcessLaunchSpec = resolveBundledCurrentProcessLaunchSpec(cliArgs, env);
  if (bundledCurrentProcessLaunchSpec) {
    return bundledCurrentProcessLaunchSpec;
  }

  const packagedEntrypoint = resolvePackagedRuntimeEntrypoint('index.mjs');
  if (shouldPreferWindowsPackagedBinaryForEmbeddedBunLaunch()) {
    const siblingPackagedBinary = resolveWindowsSiblingPackagedBinary(packagedEntrypoint);
    if (siblingPackagedBinary) {
      return {
        filePath: siblingPackagedBinary,
        args: [...cliArgs],
      };
    }
  }

  const runtimeExecutable = await ensureJavaScriptRuntimeExecutable({
    isBunRuntime: false,
    processEnv: env,
    currentExecPath: process.execPath,
  });
  if (!runtimeExecutable) {
    throw new Error('Daemon launch requires a JavaScript runtime, but none could be resolved');
  }

  const currentProcessSourceInvocation = buildCurrentProcessSourceInvocation([...cliArgs], env);
  if (currentProcessSourceInvocation) {
    return {
      filePath: runtimeExecutable,
      args: currentProcessSourceInvocation.argv,
      env: currentProcessSourceInvocation.env,
    };
  }

  if (shouldPreferDaemonTsxSourceEntrypoint(env)) {
    const sourceLaunchSpec = resolveDaemonTsxSourceLaunchSpec(runtimeExecutable, cliArgs);
    if (sourceLaunchSpec) return sourceLaunchSpec;
  }

  const packagedEntrypointIsWindowsEmbeddedBundle =
    process.platform === 'win32' && isEmbeddedBunBundlePath(packagedEntrypoint);
  if (existsSync(packagedEntrypoint) && !packagedEntrypointIsWindowsEmbeddedBundle) {
    return {
      filePath: runtimeExecutable,
      args: ['--no-warnings', '--no-deprecation', packagedEntrypoint, ...cliArgs],
    };
  }

  if (shouldAllowDaemonTsxFallback(env)) {
    const sourceLaunchSpec = resolveDaemonTsxSourceLaunchSpec(runtimeExecutable, cliArgs);
    if (sourceLaunchSpec) return sourceLaunchSpec;
  }

  throw new Error(`Daemon packaged entrypoint is missing: ${packagedEntrypoint}`);
}
