import { resolveCliRuntimeAssetPath } from '@/runtime/assets/resolveCliRuntimeAssetPath';
import { requireJavaScriptRuntimeExecutable } from '@/runtime/js/requireJavaScriptRuntimeExecutable';
import { isBun } from '@/utils/runtime';
import {
  createUnreadTerminalArtifactsCleanup,
  TERMINAL_ENV_PASSTHROUGH_KEYS,
  TERMINAL_LAUNCH_SPEC_RUNNER,
  writeTerminalLaunchSpec,
} from '@/terminal/runtime/terminalLaunchSpec';
import { TerminalHostCreationError } from './errors';

export type TerminalHostLaunchSpec = Readonly<{
  argv: readonly string[];
  specPath: string;
  discard: () => Promise<void>;
}>;

/**
 * A host that runs one argv in its own environment gets the managed command through a private
 * handoff file: the launch env never crosses the host API, and the host's own pane identity
 * variables (`hostEnvPassthroughKeys`) reach the command unchanged.
 */
export async function createTerminalHostLaunchSpec(input: Readonly<{
  hostLabel: string;
  workingDirectory: string;
  spawnArgv: readonly string[];
  spawnEnv: Readonly<Record<string, string>>;
  unsetEnvKeys?: readonly string[];
  hostEnvPassthroughKeys: readonly string[];
}>): Promise<TerminalHostLaunchSpec> {
  const [command, ...args] = input.spawnArgv;
  if (!command) throw new Error(`${input.hostLabel} terminal launch requires a command`);
  const runtimeExecutable = await requireJavaScriptRuntimeExecutable({
    isBunRuntime: isBun(),
    targetLabel: `${input.hostLabel} terminal launch`,
  });
  const excluded = new Set([...(input.unsetEnvKeys ?? []), ...input.hostEnvPassthroughKeys]);
  const env = Object.fromEntries(Object.entries(input.spawnEnv).filter(([key]) => !excluded.has(key)));
  let specPath: string;
  try {
    specPath = await writeTerminalLaunchSpec({
      command,
      args,
      cwd: input.workingDirectory,
      env,
      envPassthroughKeys: [...TERMINAL_ENV_PASSTHROUGH_KEYS, ...input.hostEnvPassthroughKeys],
    });
  } catch (error) {
    if (!(error instanceof AggregateError)) throw error;
    throw new TerminalHostCreationError(error.errors, {
      launchDisposition: 'not_started', cleanupIncomplete: true,
    }, `${input.hostLabel} launch handoff creation and cleanup failed`);
  }
  return {
    argv: [runtimeExecutable, resolveCliRuntimeAssetPath('scripts', TERMINAL_LAUNCH_SPEC_RUNNER), specPath],
    specPath,
    discard: createUnreadTerminalArtifactsCleanup({ launchSpecPath: specPath }),
  };
}
