import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export type HerdrCoreEndpointRuntime = Readonly<{
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  uid: number | null;
  homeDir: string;
  /** Base for a relative `HC_SOCKET`, so the recorded endpoint does not depend on a later directory. */
  cwd: string;
  exists: (path: string) => boolean;
  isDirectory: (path: string) => boolean;
}>;

function defaultRuntime(): HerdrCoreEndpointRuntime {
  return {
    env: process.env,
    platform: process.platform,
    uid: typeof process.getuid === 'function' ? process.getuid() : null,
    homeDir: homedir(),
    cwd: process.cwd(),
    exists: existsSync,
    isDirectory(path) {
      try {
        return statSync(path).isDirectory();
      } catch {
        return false;
      }
    },
  };
}

function nonEmpty(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * The client endpoint of the running herdr-core, by its published endpoint rules
 * (herdr-core 0.1.22, `platform/unix.rs::endpoints`). With no explicit socket, select
 * the directory first: `$XDG_RUNTIME_DIR/herdr-core/` when configured, otherwise
 * `/run/user/<uid>/herdr-core/` when the per-user runtime directory exists, otherwise
 * the session's state directory. Look for `<session>.sock` only in that directory.
 *
 * Inside an hc terminal `HC_TERMINAL_SOCKET` already names that terminal's own core.
 * A `socket` override in herdr-core's config.toml is not read here: export `HC_SOCKET`
 * for the Happier daemon instead. This host supports Unix sockets.
 *
 * Returns null when no core socket exists. This never starts a core.
 */
export function resolveHerdrCoreSocketPath(
  overrides: Partial<HerdrCoreEndpointRuntime> = {},
): string | null {
  const runtime = { ...defaultRuntime(), ...overrides };
  if (runtime.platform === 'win32') return null;
  const explicit = nonEmpty(runtime.env.HC_SOCKET) ?? nonEmpty(runtime.env.HC_TERMINAL_SOCKET);
  if (explicit) {
    const socketPath = resolve(runtime.cwd, explicit);
    return runtime.exists(socketPath) ? socketPath : null;
  }

  const session = nonEmpty(runtime.env.HC_SESSION) ?? 'default';
  const userRuntimeDir = runtime.uid === null ? null : join('/run/user', String(runtime.uid));
  const runtimeDir = runtime.env.XDG_RUNTIME_DIR
    || (userRuntimeDir && runtime.isDirectory(userRuntimeDir) ? userRuntimeDir : null);
  const stateHome = runtime.env.XDG_STATE_HOME || join(runtime.homeDir, '.local', 'state');
  const directory = runtimeDir ? join(runtimeDir, 'herdr-core') : join(stateHome, 'herdr-core', session);
  const socketPath = resolve(runtime.cwd, join(directory, `${session}.sock`));
  return runtime.exists(socketPath) ? socketPath : null;
}
