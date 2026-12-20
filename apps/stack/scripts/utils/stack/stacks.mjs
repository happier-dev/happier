import { mkdir, readdir, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { getStacksStorageRoot } from '../paths/paths.mjs';
import { resolveStackEnvPath } from '../paths/paths.mjs';
import { releaseStackServicePortReservations } from './runtime_ports.mjs';

export async function listAllStackNames() {
  const names = new Set(['main']);
  const roots = [
    getStacksStorageRoot(),
  ];

  for (const root of roots) {
    let entries = [];
    try {
      // eslint-disable-next-line no-await-in-loop
      entries = await readdir(root, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const name = ent.name;
      if (!name || name.startsWith('.')) continue;
      const envPath = join(root, name, 'env');
      if (existsSync(envPath)) {
        names.add(name);
      }
    }
  }

  return Array.from(names).sort();
}

export function stackExistsSync(stackName, env = process.env) {
  const name = String(stackName ?? '').trim() || 'main';
  if (name === 'main') return true;
  return existsSync(resolveStackEnvPath(name, env).envPath);
}

export function resolveArchivedStackDir(stacksRoot, date, stackName) {
  return join(stacksRoot, '.archived', date, stackName);
}

export async function archiveStackDirectory(baseDir, archiveDir) {
  await mkdir(dirname(archiveDir), { recursive: true });
  await rename(baseDir, archiveDir);

  const stackName = basename(baseDir);
  try {
    await releaseStackServicePortReservations({ stackStorageDir: dirname(baseDir), stackName });
  } catch (error) {
    console.warn(`[stack] archived ${stackName}, but could not release its host port reservations: ${error.code ?? error.message}`);
  }
}
