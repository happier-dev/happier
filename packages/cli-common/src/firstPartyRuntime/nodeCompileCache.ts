import { accessSync, chmodSync, constants as fsConstants, lstatSync, mkdirSync } from 'node:fs';
import { constants, enableCompileCache } from 'node:module';
import { isAbsolute, join } from 'node:path';

/** Canonical V8 compile-cache directory under an active Happier Home. */
export function resolveHappyHomeCompileCacheDir(happyHomeDir: string): string {
  // Per user, never the OS temp default: a shared /tmp/node-compile-cache created by another user
  // makes Node's cache fail for everyone else.
  return join(happyHomeDir, 'cache', 'node-compile-cache');
}

function reportUnavailable(reason: string): void {
  // The packaged Node launcher disables Node warnings. Keep this startup diagnostic visible.
  console.error(`HAPPIER_COMPILE_CACHE_UNAVAILABLE: ${reason}`);
}

function resolvePrivateQaCompileCache(env: NodeJS.ProcessEnv, quiet: boolean): string | undefined {
  const directory = env.HAPPIER_STACK_QA_CLI_COMPILE_CACHE_DIR?.trim();
  const uid = process.getuid?.();
  if (!directory || uid === undefined) return undefined;
  try {
    if (!isAbsolute(directory)) throw new Error('expected an absolute path');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const entry = lstatSync(directory);
    if (!entry.isDirectory() || entry.uid !== uid || (entry.mode & 0o777) !== 0o700) {
      throw new Error('expected an owned directory with mode 0700');
    }
    return directory;
  } catch (error) {
    if (!quiet) reportUnavailable(`Stack QA directory ${directory}: ${String(error)}`);
    return undefined;
  }
}

function prepareIdentityCompileCacheDirectory(directory: string): string {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const entry = lstatSync(directory);
  const uid = process.getuid?.();
  if (!entry.isDirectory() || (uid !== undefined && entry.uid !== uid)) {
    throw new Error(`Expected an owned compile cache directory at ${directory}`);
  }
  // Earlier releases let Node create this directory with the process umask.
  if (uid !== undefined && (entry.mode & 0o077) !== 0) chmodSync(directory, 0o700);
  // Windows uses the Home directory's inherited access controls; X_OK is POSIX-only.
  const accessMode = uid !== undefined
    ? (fsConstants.R_OK | fsConstants.W_OK | fsConstants.X_OK)
    : (fsConstants.R_OK | fsConstants.W_OK);
  accessSync(directory, accessMode);
  return directory;
}

/**
 * Enable Node's V8 compile cache before loading the CLI or a SEA-launched Happier script.
 * Respects `NODE_DISABLE_COMPILE_CACHE=1`, `NODE_COMPILE_CACHE`, and Stack QA overrides,
 * defaulting to `<happyHomeDir>/cache/node-compile-cache` with owner-only POSIX permissions.
 */
export function enableNodeCompileCacheForHappyHome(options: Readonly<{
  resolveDefaultDirectory: () => string;
  env?: NodeJS.ProcessEnv;
  quiet?: boolean;
}>): void {
  const env = options.env ?? process.env;
  if (typeof process.versions?.bun === 'string' || env.NODE_DISABLE_COMPILE_CACHE === '1') return;
  if (typeof enableCompileCache !== 'function') return;
  const quiet = options.quiet === true;
  try {
    const directory = env.NODE_COMPILE_CACHE?.trim()
      || resolvePrivateQaCompileCache(env, quiet)
      || prepareIdentityCompileCacheDirectory(options.resolveDefaultDirectory());
    const result = enableCompileCache(directory);
    if (result.status === constants.compileCacheStatus.FAILED && !quiet) {
      reportUnavailable(`${result.directory ?? directory}: ${result.message ?? 'unknown failure'}`);
    }
  } catch (error) {
    if (!quiet) reportUnavailable(String(error));
  }
}
