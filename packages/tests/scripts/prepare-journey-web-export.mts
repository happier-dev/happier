import { basename, dirname, resolve } from 'node:path';

import { exitWithCommandResult, runCommand } from '../../../apps/stack/scripts/utils/proc/proc.mjs';
import { ensureUiWebExportBuilt, resolveUiWebExportRootDir } from '../src/testkit/process/uiWebExport';
import { resolveCoreSourceModeDefaults } from '../src/testkit/process/providerSourcePreparation.mjs';

const [archive, testDir] = process.argv.slice(2);
if (archive === '--root') {
  console.log(resolveUiWebExportRootDir({}));
} else {
  if (!archive || !testDir) throw new Error('Expected the archive path and export logs directory');
  Object.assign(process.env, resolveCoreSourceModeDefaults(process.env));
  const dist = await ensureUiWebExportBuilt({ testDir, env: process.env });
  const entry = dirname(dist);
  const namespace = basename(entry);
  exitWithCommandResult(await runCommand('tar', [
    '--create', '--file', resolve(archive), '--directory', dirname(entry),
    `${namespace}/dist`, `${namespace}/cache-key.json`, `${namespace}/export-manifest.json`,
  ], { stdio: 'inherit' }));
}
