import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { normalizeNpmPackageName } from './normalize';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A plugin can ship an explicit set of package-owned daemon dependencies. */
export function readBundledDaemonDependencies(packageJson: unknown): ReadonlyMap<string, string> {
  if (!isRecord(packageJson)) return new Map();
  const bundled = packageJson.bundleDependencies ?? packageJson.bundledDependencies;
  if (bundled === undefined || bundled === false) return new Map();
  if (!Array.isArray(bundled)) {
    throw new Error('Plugin package.json bundleDependencies must list package names explicitly');
  }
  const declared = isRecord(packageJson.dependencies) ? packageJson.dependencies : {};
  const dependencies = new Map<string, string>();
  for (const value of bundled) {
    if (typeof value !== 'string' || normalizeNpmPackageName(value) !== value) {
      throw new Error('Plugin package.json bundleDependencies must contain canonical npm package names');
    }
    const spec = Object.hasOwn(declared, value) ? declared[value] : undefined;
    if (typeof spec !== 'string' || spec.trim().length === 0) {
      throw new Error(`Plugin bundleDependencies entry '${value}' must be declared in dependencies`);
    }
    dependencies.set(value, spec);
  }
  return dependencies;
}

export async function readBundledDaemonDependenciesFromRoot(root: string): Promise<ReadonlyMap<string, string>> {
  const json = await readFile(join(root, 'package.json'), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  return readBundledDaemonDependencies(json === null ? null : JSON.parse(json));
}
