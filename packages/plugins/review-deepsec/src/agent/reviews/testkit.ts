import type { ExecService, PluginProcessOutput, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A native process boundary fixture with the managed DeepSec install layout. */
export async function installWithBundledClaude(): Promise<Readonly<{ root: string; executablePath: string; claude: string }>> {
  const root = await mkdtemp(join(tmpdir(), 'deepsec-run-'));
  const scope = join(root, `current/workspace/node_modules/.pnpm/sdk/node_modules/@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`);
  await mkdir(scope, { recursive: true });
  await mkdir(join(root, 'current/bin'), { recursive: true });
  const claude = join(scope, process.platform === 'win32' ? 'claude.exe' : 'claude');
  await writeFile(claude, '');
  return { root, executablePath: join(root, 'current/bin/deepsec'), claude };
}

/** Native process stand-in. The live stream can contain bytes beyond captured output. */
export function spawnFromDeepSecRun(
  run: (...args: [...Parameters<ExecService['run']>, emit: (stream: PluginProcessOutput['stream'], data: Uint8Array) => void]) => Promise<PluginProcessResult>,
): ExecService['spawn'] {
  return async (request, options) => {
    let listener: ((chunk: PluginProcessOutput) => void) | undefined;
    let sequence = 0;
    const emit = (stream: PluginProcessOutput['stream'], data: Uint8Array) => listener?.({ sequence: sequence++, stream, data });
    let completed: Promise<PluginProcessResult> | undefined;
    const wait = () => completed ??= run(request, options, emit).then(result => {
      if (!result.stdoutTruncated) emit('stdout', result.stdout);
      if (!result.stderrTruncated) emit('stderr', result.stderr);
      return result;
    });
    return {
      write: async () => {},
      closeStdin: async () => {},
      wait,
      waitForExit: async () => (await wait()).termination,
      onOutput(callback) { listener = callback; return { dispose() { listener = undefined; } }; },
      async dispose() { listener = undefined; },
    };
  };
}
