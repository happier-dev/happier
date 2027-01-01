import { resolve } from 'node:path';

import { commandExists, execOrThrow, resolvePnpmCommand, type RunCommand } from './commands.js';

export async function exportUiWebDist({
  repoRoot,
  outputDir,
  env = process.env,
  runCommand = execOrThrow,
  commandProbe = commandExists,
}: {
  repoRoot: string;
  outputDir: string;
  env?: NodeJS.ProcessEnv;
  runCommand?: RunCommand;
  commandProbe?: (cmd: string) => boolean;
}): Promise<void> {
  const exportEnv = {
    ...env,
    CI: env.CI ?? '1',
    HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY: resolve(repoRoot, 'apps/ui/.expo/hstack/plugin-ui-inputs/inventory.js'),
  };
  await runCommand(process.execPath, ['apps/ui/scripts/ensureWorkspacePackagesBuilt.mjs'], {
    cwd: repoRoot,
    env: exportEnv,
  });

  const pnpm = resolvePnpmCommand({ commandProbe });
  await runCommand(
    pnpm.cmd,
    [...pnpm.args, '--dir', 'apps/ui', 'exec', 'expo', 'export', '--platform', 'web', '--output-dir', outputDir],
    { cwd: repoRoot, env: exportEnv },
  );
}
