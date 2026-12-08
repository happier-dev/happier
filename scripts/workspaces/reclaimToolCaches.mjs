#!/usr/bin/env node
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reclaimCommitTypecheckCaches } from './commitTypecheckRetention.mjs';
import { reclaimWorkspacePackageOutputs } from './ensureWorkspacePackagesBuilt.mjs';
import { reclaimQaIdentityPayloads } from '../../apps/stack/scripts/utils/stack/cli_identity_retention.mjs';

/** Host-owner maintenance only. Imports and ordinary validation never sweep host data. */
export async function reclaimToolCachesMain(argv) {
  if (argv.some(arg => arg !== '--apply' && !arg.startsWith('--cache-root=') && !arg.startsWith('--qa-stack-dir='))) {
    throw new Error('usage: reclaimToolCaches.mjs [--apply] [--cache-root=<path>] [--qa-stack-dir=<path>]');
  }
  const option = name => argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  for (const name of ['cache-root', 'qa-stack-dir']) {
    if (option(name) !== undefined && !option(name).trim()) throw new Error(`--${name} requires a path`);
  }
  const apply = argv.includes('--apply');
  const cacheRoot = resolve(option('cache-root') || join(homedir(), '.happier-stack', 'cache'));
  const result = {
    apply,
    typechecks: await reclaimCommitTypecheckCaches({ cacheRoot, apply }),
    packageOutputs: await reclaimWorkspacePackageOutputs({ cacheDir: join(cacheRoot, 'workspace-package-output'), apply }),
  };
  if (option('qa-stack-dir')) result.qaIdentityPayloads = await reclaimQaIdentityPayloads({ stackDir: resolve(option('qa-stack-dir')), apply });
  return result;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    console.log(JSON.stringify(await reclaimToolCachesMain(process.argv.slice(2)), null, 2));
  } catch (error) {
    console.error(`[tool-cache-retention] ${error.message}`);
    process.exitCode = 1;
  }
}
