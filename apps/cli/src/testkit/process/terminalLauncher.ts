import { ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { bundleCliSourceSidecars, readWorkspacePackages } from '@happier-dev/cli-common/sourceRuntimeEntries';
import { build } from 'esbuild';
import { vi } from 'vitest';
import type { TerminalSpawnProcess } from '@/terminal/host/borrowedTerminalProcess';

/** External launcher IPC/process boundary; launch-spec and lifecycle owners stay real. */
export function createTerminalLauncherFixture(params: Readonly<{
  autoReady?: boolean;
  onSignal?: (signal: 'SIGINT' | 'SIGKILL', child: ChildProcess) => void;
}> = {}) {
  const child = new ChildProcess();
  let spec: unknown;
  Object.defineProperty(child, 'send', { value: (message: unknown, callback: (error: Error | null) => void) => {
    try {
      if (message && typeof message === 'object' && 'signal' in message
        && (message.signal === 'SIGINT' || message.signal === 'SIGKILL')) {
        params.onSignal?.(message.signal, child);
      }
      callback(null);
    } catch (error) { callback(error instanceof Error ? error : new Error('Fixture signal failed')); }
    return true;
  } });
  Object.defineProperty(child, 'disconnect', { value: () => child.emit('exit', 1, null) });
  const spawnProcess = vi.fn<TerminalSpawnProcess>((_command, args) => {
    if (!Array.isArray(args) || typeof args[1] !== 'string') throw new Error('Expected launcher handoff');
    spec = JSON.parse(readFileSync(args[1], 'utf8')) as unknown;
    if (params.autoReady !== false) queueMicrotask(() => child.emit('message', { type: 'terminal-native-spawned' }));
    return child;
  });
  return { child, spawnProcess, readSpec: () => spec };
}

const TERMINAL_LAUNCHER_FILE = 'terminal_launch_spec_runner.cjs';

/**
 * Builds the real launcher from current source, the way shipped builds do. It runs as its
 * own Node process, and a source checkout may have no built workspace packages for it.
 */
export async function bundleTerminalLauncher(directory: string): Promise<string> {
  const repoDir = resolve(import.meta.dirname, '../../../../..');
  const outputDir = join(directory, 'scripts');
  await bundleCliSourceSidecars({ repoDir, outputDir, build,
    workspacePackages: await readWorkspacePackages(repoDir),
    requireFromProject: createRequire(join(repoDir, 'apps/cli/package.json')) });
  return join(outputDir, TERMINAL_LAUNCHER_FILE);
}

export async function createBundledTerminalLauncher() {
  // The bundle keeps npm packages external and finds them in the CLI installation.
  const cacheDirectory = resolve(import.meta.dirname, '../../../node_modules/.cache');
  await mkdir(cacheDirectory, { recursive: true });
  const directory = await mkdtemp(join(cacheDirectory, 'happier-terminal-launcher-'));
  const dispose = () => rm(directory, { recursive: true, force: true });
  try { return { path: await bundleTerminalLauncher(directory), dispose }; }
  catch (error) { await dispose(); throw error; }
}
