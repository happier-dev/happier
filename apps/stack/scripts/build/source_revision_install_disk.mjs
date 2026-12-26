import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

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

const revisionTreesRoot = storageRoot => join(storageRoot, 'source-revision-trees');

/** Root for revision bases and installations, beside the shared source bundles. */
export const sourceRevisionTreesRoot = stackBaseDir => revisionTreesRoot(dirname(resolve(stackBaseDir)));
