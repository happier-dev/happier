import { createTerminalHostLaunchSpec, type TerminalHostLaunchSpec } from '@/integrations/terminalHost/launchSpec';

/** Herdr injects HERDR_ENV after its pane env overlay; launch the provider in the
 * existing terminal runner so Happier, not Herdr's provider hooks, owns resume. */
export async function createHerdrLaunchSpec(input: Readonly<{
  workingDirectory: string;
  spawnArgv: readonly string[];
  spawnEnv: Readonly<Record<string, string>>;
  unsetEnvKeys?: readonly string[];
}>): Promise<TerminalHostLaunchSpec> {
  return await createTerminalHostLaunchSpec({
    hostLabel: 'Herdr',
    workingDirectory: input.workingDirectory,
    spawnArgv: input.spawnArgv,
    spawnEnv: input.spawnEnv,
    unsetEnvKeys: [...(input.unsetEnvKeys ?? []), 'HERDR_ENV'],
    // Herdr adds these after applying the caller-provided pane environment.
    // Preserve them for the managed Happier runner; startup consumes the
    // pane identity, then removes HERDR_ENV before launching provider tools
    // so their native hooks cannot claim the pane or replace resume_argv.
    hostEnvPassthroughKeys: [
      'HERDR_ENV',
      'HERDR_SOCKET_PATH',
      'HERDR_BIN_PATH',
      'HERDR_WORKSPACE_ID',
      'HERDR_TAB_ID',
      'HERDR_PANE_ID',
    ],
  });
}
