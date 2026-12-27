import { chmod, mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { resolveWindowsCommandInvocation } from '@happier-dev/cli-common/process';

import { resolveCliRuntimeAssetPath } from '@/runtime/assets/resolveCliRuntimeAssetPath';
import { ensureJavaScriptRuntimeExecutable } from '@/runtime/js/ensureJavaScriptRuntimeExecutable';
import { buildMissingJavaScriptRuntimeMessage } from '@/runtime/js/buildMissingJavaScriptRuntimeMessage';
import { isBun } from '@/utils/runtime';
import { logger } from '@/ui/logger';
import { delay, delayUnrefAbortable } from '@/utils/time';
import { stripNestedSessionDetectionEnv } from '@/utils/processEnv/stripNestedSessionDetectionEnv';
import type { OwnedTerminalProcessIdentity } from './ownedTerminalProcess';

export const TERMINAL_ENV_PASSTHROUGH_KEYS = ['TERM', 'COLORTERM', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION'] as const;
export const TERMINAL_LAUNCH_SPEC_RUNNER = 'terminal_launch_spec_runner.cjs';

export function isTerminalLaunchSpecRunnerArgv(argv: readonly string[]): boolean {
  return argv[1] !== undefined && basename(argv[1]) === TERMINAL_LAUNCH_SPEC_RUNNER;
}

export type TerminalSpawn = Readonly<{
  spawnArgv: readonly string[];
  spawnEnv: Readonly<Record<string, string>>;
  launchSpecPath?: string;
  cleanupUnreadArtifacts?: () => Promise<void>;
  /** One-shot native OS spawn proof for terminal-server launches without an IPC parent. */
  awaitNativeSpawnResult?: (deadline: number, pollIntervalMs?: number, signal?: AbortSignal) => Promise<'spawned' | 'failed' | 'unknown'>;
  awaitNativeSpawnReceipt?: (deadline: number, pollIntervalMs?: number, signal?: AbortSignal) => Promise<TerminalNativeSpawnReceipt>;
}>;

type TerminalNativeSpawnReceipt =
  | Readonly<{ status: 'spawned'; nativeClientProcess?: OwnedTerminalProcessIdentity }>
  | Readonly<{ status: 'failed' | 'unknown' }>;

export type PreparedTerminalSpawn = TerminalSpawn & Readonly<{
  launchSpecPath: string;
  cleanupUnreadArtifacts: () => Promise<void>;
}>;

export type TerminalLaunchSpec = Readonly<{
  command: string;
  args: readonly string[];
  windowsVerbatimArguments?: boolean;
  inheritStderr?: boolean;
  cwd: string;
  env: Readonly<Record<string, string>>;
  envPassthroughKeys?: readonly string[];
  cleanupPaths?: readonly string[];
  diagnostics?: Readonly<{ sessionId: string; logsDir: string; sessionExitDir: string; spawnResultPath?: string }>;
}>;

function nativeSpawnResultPath(launchSpecPath: string): string {
  return join(dirname(launchSpecPath), 'native-startup.json');
}

export async function removeNativeSpawnResult(launchSpecPath: string): Promise<void> {
  const receiptPath = nativeSpawnResultPath(launchSpecPath);
  await Promise.all([receiptPath, `${receiptPath}.tmp`].map(async path => {
    try { await unlink(path); } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error;
    }
  }));
}

export function createNativeSpawnReceiptReader(launchSpecPath: string): NonNullable<TerminalSpawn['awaitNativeSpawnReceipt']> {
  return async (deadline, pollIntervalMs = 100, signal) => {
    for (;;) {
      if (signal?.aborted) return { status: 'unknown' };
      let result: unknown;
      try { result = JSON.parse(await readFile(nativeSpawnResultPath(launchSpecPath), 'utf8')); } catch { return { status: 'unknown' }; }
      if (!result || typeof result !== 'object' || !('status' in result)) return { status: 'unknown' };
      if (result.status === 'failed') return { status: 'failed' };
      if (result.status === 'spawned') {
        const client = 'nativeClientProcess' in result ? result.nativeClientProcess : undefined;
        if (client && typeof client === 'object' && 'pid' in client && 'processInstanceFingerprint' in client
          && typeof client.pid === 'number' && Number.isSafeInteger(client.pid) && client.pid > 1
          && typeof client.processInstanceFingerprint === 'string' && client.processInstanceFingerprint.length > 0) {
          return { status: 'spawned', nativeClientProcess: { pid: client.pid, processInstanceFingerprint: client.processInstanceFingerprint } };
        }
        return { status: 'spawned' };
      }
      if (result.status !== 'pending' || Date.now() >= deadline) return { status: 'unknown' };
      const waitMs = Math.min(pollIntervalMs, Math.max(0, deadline - Date.now()));
      if (signal) await delayUnrefAbortable(waitMs, signal);
      else await delay(waitMs);
    }
  };
}

export async function writeTerminalLaunchSpec(spec: TerminalLaunchSpec, options?: Readonly<{ reportNativeSpawn: true }>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'happier-terminal-launch-'));
  const path = join(dir, 'launch.json');
  try {
    if (options && !spec.diagnostics) throw new Error('Terminal startup reporting requires launch diagnostics');
    const diagnostics = options && spec.diagnostics
      ? { ...spec.diagnostics, spawnResultPath: nativeSpawnResultPath(path) }
      : spec.diagnostics;
    if (options) await writeFile(nativeSpawnResultPath(path), JSON.stringify({ status: 'pending' }), { mode: 0o600 });
    await writeFile(path, JSON.stringify({ ...spec, ...(diagnostics ? { diagnostics } : {}) }), { mode: 0o600 });
    if (process.platform !== 'win32') await chmod(path, 0o600);
    return path;
  } catch (error) {
    try {
      await createUnreadTerminalArtifactsCleanup({ launchSpecPath: path,
        ...(options ? { cleanup: () => removeNativeSpawnResult(path) } : {}),
      })();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Terminal launch preparation failed with incomplete cleanup', { cause: error });
    }
    throw error;
  }
}

export function createUnreadTerminalArtifactsCleanup(params: Readonly<{
  launchSpecPath: string;
  cleanup?: () => Promise<void>;
}>): () => Promise<void> {
  let cleanup: Promise<void> | null = null;
  return () => {
    if (cleanup) return cleanup;
    const attempt = (async () => {
      const failures: unknown[] = [];
      const remove = async (operation: () => Promise<void>): Promise<void> => {
        try {
          await operation();
        } catch (error) {
          if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return;
          failures.push(error);
        }
      };
      await remove(() => unlink(params.launchSpecPath));
      // A readiness receipt may share this private directory. Retire owned companions
      // before removing their directory, without skipping later cleanup after a failure.
      if (params.cleanup) {
        try { await params.cleanup(); } catch (error) { failures.push(error); }
      }
      const dir = dirname(params.launchSpecPath);
      if (basename(dir).startsWith('happier-terminal-launch-')) await remove(() => rmdir(dir));
      if (failures.length > 0) {
        logger.infoFile('[terminal] Launch artifact cleanup incomplete (terminal_launch_cleanup_incomplete)');
        throw new AggregateError(failures, 'Terminal launch artifact cleanup incomplete');
      }
    })();
    cleanup = attempt;
    void attempt.catch(() => { if (cleanup === attempt) cleanup = null; });
    return attempt;
  };
}

/** Shell-only hosts carry the child environment in the private one-shot file. */
export async function prepareOwnedTerminalSpawn(params: Readonly<{
  command: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  launchSpecEnvironment?: Readonly<{ passthroughKeys: readonly string[] }>;
  diagnostics?: TerminalLaunchSpec['diagnostics'];
  reportNativeSpawn?: boolean;
}>): Promise<PreparedTerminalSpawn> {
  const runtime = await ensureJavaScriptRuntimeExecutable({ isBunRuntime: isBun(), processEnv: params.env });
  if (!runtime) throw new ReferenceError(buildMissingJavaScriptRuntimeMessage('Owned terminal launcher'));
  const env = Object.fromEntries(Object.entries(stripNestedSessionDetectionEnv(params.env))
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  const invocation = resolveWindowsCommandInvocation({ command: params.command, args: [...params.args], env, resolveCommandOnPath: false });
  const launchSpecPath = await writeTerminalLaunchSpec({
    command: invocation.command,
    args: invocation.args,
    ...(invocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    cwd: params.cwd,
    env: params.launchSpecEnvironment ? env : {},
    inheritStderr: true,
    envPassthroughKeys: params.launchSpecEnvironment?.passthroughKeys ?? Object.keys(env),
    ...(params.diagnostics ? { diagnostics: params.diagnostics } : {}),
  }, params.reportNativeSpawn ? { reportNativeSpawn: true } : undefined);
  const awaitNativeSpawnReceipt = params.reportNativeSpawn ? createNativeSpawnReceiptReader(launchSpecPath) : undefined;
  return {
    spawnArgv: [runtime, resolveCliRuntimeAssetPath('scripts', TERMINAL_LAUNCH_SPEC_RUNNER), launchSpecPath],
    spawnEnv: env,
    launchSpecPath,
    cleanupUnreadArtifacts: createUnreadTerminalArtifactsCleanup({ launchSpecPath,
      ...(params.reportNativeSpawn ? { cleanup: () => removeNativeSpawnResult(launchSpecPath) } : {}),
    }),
    ...(awaitNativeSpawnReceipt ? {
      awaitNativeSpawnReceipt,
      awaitNativeSpawnResult: async (deadline: number, pollIntervalMs?: number, signal?: AbortSignal) => (
        await awaitNativeSpawnReceipt(deadline, pollIntervalMs, signal)
      ).status,
    } : {}),
  };
}
