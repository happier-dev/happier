import { stat } from 'node:fs/promises';
import {
  openCodeServerHealthPath,
  readOpenCodeManagedServerDialect,
  readOpenCodeCliVersionDialect,
  type OpenCodeServerDialect,
} from './dialect.js';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import {
  OPEN_CODE_STABLE_SYSTEM_TOOL_ID,
  OPEN_CODE_V2_SYSTEM_TOOL_ID,
  type OpenCodeSystemToolId,
} from '../../systemTool.js';

/**
 * The one thing any OpenCode surface needs from the host's exec service to
 * declare or talk to an owned server: where the OpenCode system tool actually
 * resolved. Narrower than `ExecService` on purpose — a readiness decision needs
 * no process handle and no launcher — and structurally satisfied by it, so the
 * Session runtime context and an External Sessions invocation both fit.
 */
export type OpenCodeSystemToolResolver = Readonly<{
  resolve(request: Readonly<{
    toolId: string;
    purpose: string;
    cwd?: string;
    signal?: AbortSignal;
  }>): Promise<Readonly<{ executablePath: string; executable?: import('@happier-dev/plugin-sdk/managed-services').ManagedExecutableRef }>>;
}>;

/**
 * The subset of the plugin logger this resolver reports its decision on. It is
 * optional because not every host surface that declares a managed OpenCode
 * server carries a logger; see `resolveOpenCodeManagedServerDialect`.
 */
export type OpenCodeManagedServerDialectLogger = Readonly<{
  info(message: string, detail?: Readonly<Record<string, unknown>>): void;
  warn(message: string, detail?: Readonly<Record<string, unknown>>): void;
}>;

export class OpenCodeDialectUnknownError extends Error {
  readonly failureCause = {
    code: 'agent_startup_transport_failed',
    phase: 'client_start',
    failureReason: 'unknown',
    providerErrorMessage: 'Couldn’t verify the OpenCode version on this computer.',
  } as const;

  constructor() {
    super('OpenCode native generation is unavailable: the declared version command did not identify a supported native generation');
  }
}

type OpenCodeDialectProbeCacheEntry = Readonly<{ binary: string; generation: OpenCodeServerDialect }>;
const openCodeDialectProbeByExecutablePath = new Map<string, OpenCodeDialectProbeCacheEntry>();

async function statLocalOpenCodeBinary(executablePath: string | undefined): Promise<string | null> {
  if (!executablePath) return null;
  return await stat(executablePath)
    .then((file) => `${file.size}:${file.mtimeMs}:${file.ino}`)
    .catch(() => null);
}

/**
 * Resolves the owned server's generation and readiness route. Auto and Stable
 * inspect `opencode --version`. A confirmed generation is also required for
 * handoff and cold catalog reads when the V2 tool resolves to plain `opencode`.
 * The `opencode2` preview name identifies V2 directly.
 *
 * This is the single owner of that question for every surface that spawns
 * `opencode serve`: the Session runtime and the External Sessions browse
 * surface. Both the readiness route the managed-service specification declares
 * and the request routes used against the running server derive from this one
 * resolution, so either V2 generation cannot be paired with V1 requests.
 *
 * A resolution failure is not fatal here — the supervise call is about to fail
 * on the same missing executable, with the resolver's own message — so this
 * keeps the proven legacy route and says so when a logger is available. The
 * host's isolation refusal ends this start before it can request supervision.
 */
export async function resolveOpenCodeManagedServerDialect(params: Readonly<{
  exec: Readonly<{ systemTools: OpenCodeSystemToolResolver; run?: ExecService['run'] }>;
  cwd?: string;
  signal?: AbortSignal;
  logger?: OpenCodeManagedServerDialectLogger;
  /** Scoped preflight hosts retain executable custody and supply only the declared version result. */
  readVersion?: () => Promise<Readonly<{ ok: boolean; stdout: string }>>;
  /** Cold catalog reads must not mistake an unknown executable generation for V1. */
  requireKnownGeneration?: boolean;
  systemToolId: OpenCodeSystemToolId;
}>): Promise<Readonly<{ dialect: OpenCodeServerDialect; healthPath: string }>> {
  const mustPropagate = (error: unknown) => params.requireKnownGeneration
    || (isPluginError(error) && error.code === 'agent_isolation_unavailable');
  try {
    const resolved = await params.exec.systemTools.resolve({
      toolId: params.systemToolId,
      purpose: 'Choose the OpenCode managed server readiness route',
      ...(params.cwd ? { cwd: params.cwd } : {}),
      ...(params.signal ? { signal: params.signal } : {}),
    });
    let dialect = params.systemToolId === OPEN_CODE_V2_SYSTEM_TOOL_ID && !params.requireKnownGeneration
      ? 'v2'
      : params.systemToolId === OPEN_CODE_STABLE_SYSTEM_TOOL_ID
        ? 'v1'
        : readOpenCodeManagedServerDialect(resolved.executablePath);
    let knownGeneration = dialect === 'v2';
    if (dialect === 'v1' && (params.readVersion || (resolved.executable && params.exec.run))) {
      try {
        const binaryKey = params.readVersion ? null : await statLocalOpenCodeBinary(resolved.executablePath);
        const cached = binaryKey !== null ? openCodeDialectProbeByExecutablePath.get(resolved.executablePath) : undefined;
        let generation: OpenCodeServerDialect | null;
        if (cached && cached.binary === binaryKey) {
          generation = cached.generation;
        } else {
          const version = params.readVersion
            ? await params.readVersion()
            : await params.exec.run!({
                executable: resolved.executable!,
                args: ['--version'],
                cwd: { root: 'workspace', relativePath: '' },
              }, params.signal ? { signal: params.signal } : undefined).then((result) => ({
                ok: result.termination.observed.kind === 'exit' && result.termination.observed.exitCode === 0,
                stdout: new TextDecoder().decode(result.stdout),
              }));
          generation = version.ok ? readOpenCodeCliVersionDialect(version.stdout) : null;
          if (generation !== null && binaryKey !== null) {
            openCodeDialectProbeByExecutablePath.set(resolved.executablePath, { binary: binaryKey, generation });
          }
        }
        if (generation === 'v2') {
          dialect = 'v2';
          knownGeneration = true;
        } else if (generation === 'v1') {
          knownGeneration = true;
        } else {
          params.logger?.warn(params.requireKnownGeneration
            ? '[OpenCodeServer] version probe was inconclusive; native generation is unavailable'
            : '[OpenCodeServer] version probe was inconclusive; keeping the legacy readiness route', {
            executablePath: resolved.executablePath,
          });
        }
      } catch (error) {
        if (mustPropagate(error)) throw error;
        // An unknown executable keeps the established V1 route; the managed
        // service reports its own startup failure if the command is unusable.
        params.logger?.warn('[OpenCodeServer] version probe failed; keeping the legacy readiness route', {
          executablePath: resolved.executablePath,
          error,
        });
      }
    }
    if (params.requireKnownGeneration && !knownGeneration) {
      throw new OpenCodeDialectUnknownError();
    }
    const healthPath = openCodeServerHealthPath(dialect, resolved.executablePath);
    params.logger?.info('[OpenCodeServer] resolved managed server readiness route', {
      dialect,
      healthPath,
      executablePath: resolved.executablePath,
    });
    return { dialect, healthPath };
  } catch (error) {
    if (mustPropagate(error)) throw error;
    params.logger?.warn(
      '[OpenCodeServer] could not resolve the OpenCode executable; keeping the legacy readiness route',
      { dialect: 'v1', healthPath: openCodeServerHealthPath('v1'), error },
    );
    return { dialect: 'v1', healthPath: openCodeServerHealthPath('v1') };
  }
}
