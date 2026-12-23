import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { resolvePackageManagerCachePaths } from '../utils/proc/package_manager_cache.mjs';
import { resolveStacksStorageRoot } from '../utils/stack/repo_stack_identity.mjs';

// Admission runs before the Git transfer. Keep the revision publication's
// read-only lookup independent of the installer and its build dependencies.
export const INSTALLS = 'installs';
/** Shared with the base marker name. */
export const INSTALL_MARKER = '.happier-revision-tree.json';

export async function isRevisionInstallComplete(dir, identity) {
  const marker = await readFile(join(dir, INSTALL_MARKER), 'utf8').then(JSON.parse).catch(error => {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  });
  return marker?.installIdentity === identity && Array.isArray(marker.binPaths)
    && existsSync(join(dir, 'node_modules')) && marker.binPaths.every(path => existsSync(join(dir, path)));
}

/** The installation directory of a published identity. */
export function revisionInstallDir(treesRoot, identity) {
  return join(resolve(treesRoot), INSTALLS, identity);
}

export function revisionInstallDiskDemand(treesRoot, env) {
  return {
    cacheBaseDir: resolvePackageManagerCachePaths(undefined, { env }).pnpm_config_store_dir,
    scratchRoot: resolve(treesRoot),
    // Gross allocated bytes of nl3 revision install 4e16d64adeac, 2026-12-20.
    requiredAdditionalBytes: 5_597_872_128,
  };
}

const revisionTreesRoot = storageRoot => join(storageRoot, 'source-revision-trees');
export const basisTreesRoot = env => revisionTreesRoot(resolveStacksStorageRoot(env));

/** Root for revision bases and installations, beside the shared source bundles. */
export const sourceRevisionTreesRoot = stackBaseDir => revisionTreesRoot(dirname(resolve(stackBaseDir)));

// This only sizes the offer. The real tree still selects and pins the
// installation, and a missed pin still requests its write window.
export async function hasPublishedBasisInstall({ identity, scratchRoot }) {
  return typeof identity === 'string' && /^[a-f0-9]{64}$/u.test(identity)
    && await isRevisionInstallComplete(revisionInstallDir(scratchRoot, identity), identity);
}

export function basisInstallDiskDemand(identities, env) {
  const abi = process.versions.modules;
  const keys = identities?.nodeAbi === abi ? identities : identities?.byNodeAbi?.[abi];
  const candidate = keys?.[process.arch];
  const identity = typeof candidate === 'string' ? candidate : undefined;
  return { ...revisionInstallDiskDemand(basisTreesRoot(env), env), identity };
}

export async function estimateBasisInstallDisk(identities, env) {
  const install = basisInstallDiskDemand(identities, env);
  return await hasPublishedBasisInstall(install) ? undefined : install;
}
