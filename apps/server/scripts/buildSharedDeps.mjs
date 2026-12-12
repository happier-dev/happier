import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ensureWorkspacePackagesBuiltForComponent as ensureWorkspacePackagesBuiltForComponentDefault } from '../../stack/scripts/utils/proc/pm.mjs';
import { preparePublicRendererAssets } from './preparePublicRendererAssets.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const serverDir = resolve(__dirname, '..');

export async function prepareServerWorkspacePrerequisites({
  env = process.env,
  quiet = process.argv.includes('--quiet') || process.argv.includes('-s'),
  failFast = false,
  ensureWorkspacePackagesBuiltForComponent = ensureWorkspacePackagesBuiltForComponentDefault,
} = {}) {
  return await ensureWorkspacePackagesBuiltForComponent(serverDir, { env, quiet, ...(failFast ? { failFast } : {}) });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await prepareServerWorkspacePrerequisites({ failFast: process.argv.includes('--first-required-failure') });
  await preparePublicRendererAssets();
}
