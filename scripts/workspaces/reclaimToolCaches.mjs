#!/usr/bin/env node
import { tmpdir } from 'node:os';
import { lstat, readdir, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reclaimCommitTypecheckCaches } from './commitTypecheckRetention.mjs';
import { reclaimWorkspacePackageOutputs } from './ensureWorkspacePackagesBuilt.mjs';
import { reclaimQaIdentityPayloads } from '../../apps/stack/scripts/utils/stack/cli_identity_retention.mjs';
import { observeHistoricalTempProcessReferences, isHistoricalTempPathReferenced, reapHistoricalTempRoots } from '../../apps/stack/scripts/utils/dev_targets/historical_temp_roots.mjs';
import { getCanonicalHomeDirFromEnv } from '../../apps/stack/scripts/utils/paths/canonical_home.mjs';
import { resolveCliHomeDir } from '../../apps/stack/scripts/utils/stack/dirs.mjs';
import { resolveStacksStorageRoot } from '../../apps/stack/scripts/utils/stack/repo_stack_identity.mjs';

// Owner-approved compile cache policy: retain files written or used within 48h.
const COMPILE_CACHE_RETENTION_MS = 48 * 60 * 60 * 1000;
const entries = path => readdir(path, { withFileTypes: true }).catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return [];
});

async function reclaimCompileCaches({ cacheRoot, stacksRoot, cliHome, tempRoot, apply }) {
  const uid = process.getuid?.();
  const result = { candidateFiles: 0, removedFiles: 0, removedBytes: 0, observationUnavailable: null };
  if (uid === undefined) return result;
  const roots = [];
  if (cliHome) roots.push(join(cliHome, 'cache', 'node-compile-cache'));
  if (tempRoot) roots.push(join(tempRoot, `tsx-${uid}`));
  for (const entry of stacksRoot ? await entries(stacksRoot) : []) {
    if (!entry.isDirectory()) continue;
    roots.push(join(stacksRoot, entry.name, 'cli', 'cache', 'node-compile-cache'));
    // Each CLI identity home keeps its own default compile cache.
    for (const identity of await entries(join(stacksRoot, entry.name, 'cli-identities'))) {
      if (identity.isDirectory()) roots.push(join(stacksRoot, entry.name, 'cli-identities', identity.name, 'cache', 'node-compile-cache'));
    }
  }
  for (const entry of await entries(cacheRoot)) {
    if (entry.isDirectory() && /^qa-node-compile-cache-\d+$/u.test(entry.name)) roots.push(join(cacheRoot, entry.name));
  }
  const cutoff = Date.now() - COMPILE_CACHE_RETENTION_MS;
  const expired = info => info.uid === uid && Math.max(info.atimeMs, info.mtimeMs) < cutoff;
  const candidates = [];
  const visit = async path => {
    const info = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
    if (!info || info.uid !== uid) return;
    if (info.isDirectory()) {
      for (const entry of await entries(path)) await visit(join(path, entry.name));
    } else if (info.isFile() && expired(info)) candidates.push({ path, info });
  };
  for (const root of new Set(roots)) await visit(root);
  if (!candidates.length) return result;
  // Share the historical reaper's complete process observation. A missing
  // observation retains files; imports and ordinary validation never sweep.
  let references;
  try { references = await observeHistoricalTempProcessReferences('/proc', uid); }
  catch (error) { result.observationUnavailable = error.message; return result; }
  for (const { path, info } of candidates) {
    try {
      const current = await lstat(path);
      if (!current.isFile() || current.dev !== info.dev || current.ino !== info.ino || !expired(current)
        || isHistoricalTempPathReferenced(path, references)) continue;
      result.candidateFiles++;
      if (!apply) continue;
      await unlink(path);
      result.removedFiles++;
      result.removedBytes += current.blocks * 512;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return result;
}

/** Host-owner maintenance only. Imports and ordinary validation never sweep host data. */
export async function reclaimToolCachesMain(argv) {
  const options = ['cache-root', 'qa-stack-dir', 'stacks-root', 'cli-home', 'temp-root'];
  if (argv.some(arg => arg !== '--apply' && !options.some(name => arg.startsWith(`--${name}=`)))) {
    throw new Error('usage: reclaimToolCaches.mjs [--apply] [--cache-root=<path>] [--qa-stack-dir=<path>] [--stacks-root=<path>] [--cli-home=<path>] [--temp-root=<path>]');
  }
  const option = name => argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  for (const name of ['cache-root', 'qa-stack-dir', 'stacks-root', 'cli-home', 'temp-root']) {
    if (option(name) !== undefined && !option(name).trim()) throw new Error(`--${name} requires a path`);
  }
  const apply = argv.includes('--apply');
  const cacheRoot = resolve(option('cache-root') || join(getCanonicalHomeDirFromEnv(), 'cache'));
  const result = {
    apply,
    typechecks: await reclaimCommitTypecheckCaches({ cacheRoot, apply }),
    packageOutputs: await reclaimWorkspacePackageOutputs({ cacheDir: join(cacheRoot, 'workspace-package-output'), apply }),
  };
  // An explicit cache root scopes maintenance to that root. Other host roots
  // are included only when requested, preserving isolated/operator sweeps.
  const scope = (name, fallback) => option(name) ? resolve(option(name)) : option('cache-root') ? undefined : resolve(fallback);
  const tempRoot = scope('temp-root', tmpdir());
  const stacksRoot = scope('stacks-root', resolveStacksStorageRoot());
  result.compileCaches = await reclaimCompileCaches({ cacheRoot, apply, tempRoot, stacksRoot,
    cliHome: scope('cli-home', resolveCliHomeDir()) });
  if (process.platform === 'linux' && tempRoot) {
    const candidateNames = (await entries(tempRoot)).filter(entry => entry.isDirectory()
      && (entry.name === 'happier-commit-tree' || entry.name.startsWith('happier-typescript-package-build-'))).map(entry => entry.name);
    result.historicalTemp = await reapHistoricalTempRoots(tempRoot, '/proc', { dryRun: !apply, candidateNames });
  }
  if (option('qa-stack-dir')) result.qaIdentityPayloads = await reclaimQaIdentityPayloads({ stackDir: resolve(option('qa-stack-dir')), apply });
  else if (stacksRoot) {
    // Host maintenance covers every QA bed's identity tool payloads.
    result.qaIdentityPayloads = { candidates: [], removed: [], unavailable: [] };
    for (const entry of await entries(stacksRoot)) {
      if (!entry.isDirectory() || !entry.name.startsWith('agent-qa-')) continue;
      try {
        const sweep = await reclaimQaIdentityPayloads({ stackDir: join(stacksRoot, entry.name), apply });
        result.qaIdentityPayloads.candidates.push(...sweep.candidates);
        result.qaIdentityPayloads.removed.push(...sweep.removed);
      } catch (error) {
        // One unreadable bed retains its payloads and is reported, not fatal to the others.
        result.qaIdentityPayloads.unavailable.push({ stack: entry.name, reason: error.code ?? error.message });
      }
    }
  }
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
