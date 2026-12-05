import { existsSync } from 'node:fs';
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
}>;

function defaultRuntime(): HerdrCoreEndpointRuntime {
  return {
    env: process.env,
    platform: process.platform,
    uid: typeof process.getuid === 'function' ? process.getuid() : null,
    homeDir: homedir(),
    cwd: process.cwd(),
    exists: existsSync,
  };
}

function nonEmpty(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * The client endpoint of the running herdr-core, by its published endpoint rules
 * (herdr-core docs/security.md "State and endpoints", 0.1.22): `HC_SOCKET`, then
 * `$XDG_RUNTIME_DIR/herdr-core/`, then `/run/user/<uid>/herdr-core/`, then the session's
 * state directory; the socket is `<session>.sock` and `HC_SESSION` names the session.
 *
 * Inside an hc terminal `HC_TERMINAL_SOCKET` already names that terminal's own core.
 * A `socket` override in herdr-core's config.toml is not read here: export `HC_SOCKET`
 * for the Happier daemon instead. Windows pipe names are not published, so no endpoint
 * is resolved there.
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
  const socketName = `${session}.sock`;
  const runtimeDir = nonEmpty(runtime.env.XDG_RUNTIME_DIR);
  const stateHome = nonEmpty(runtime.env.XDG_STATE_HOME) ?? join(runtime.homeDir, '.local', 'state');
  const candidates = [
    ...(runtimeDir ? [join(runtimeDir, 'herdr-core', socketName)] : []),
    ...(runtime.uid !== null ? [join('/run/user', String(runtime.uid), 'herdr-core', socketName)] : []),
    join(stateHome, 'herdr-core', session, socketName),
  ];
  return candidates.find((candidate) => runtime.exists(candidate)) ?? null;
}
