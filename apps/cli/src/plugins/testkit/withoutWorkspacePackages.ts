import { findPackageJSON, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

function resolveInstalled(specifier: string, parentURL: string): string | null {
  const [scope, name, ...rest] = specifier.split('/');
  let manifestPath: string | undefined;
  try { manifestPath = findPackageJSON(`${scope}/${name}`, parentURL); } catch { return null; }
  if (!manifestPath || !existsSync(manifestPath)) return null;
  const { exports = {} } = JSON.parse(readFileSync(manifestPath, 'utf8')) as { exports?: Record<string, string | { default?: string }> };
  const target = exports[['.', ...rest].join('/')];
  const file = typeof target === 'string' ? target : target?.default;
  return file ? pathToFileURL(join(dirname(manifestPath), file)).href : null;
}

/**
 * Tests load workspace packages from source through a resolver that answers for every folder (74169780dd1). A plugin
 * author's folder has no such resolver: inside `roots` a Happier package is only what is installed there.
 */
export async function withoutWorkspacePackages<T>(roots: readonly string[], run: () => T | Promise<T>): Promise<T> {
  const rootUrls = await Promise.all(roots.map(async root => `${pathToFileURL(await realpath(root)).href}/`));
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      const parentURL = context.parentURL;
      if (!specifier.startsWith('@happier-dev/') || !parentURL || !rootUrls.some(url => parentURL.startsWith(url))) {
        return nextResolve(specifier, context);
      }
      const url = resolveInstalled(specifier, parentURL);
      if (!url) throw Object.assign(new Error(`Cannot find module '${specifier}'`), { code: 'MODULE_NOT_FOUND' });
      return { url, shortCircuit: true };
    },
  });
  try { return await run(); } finally { hook.deregister(); }
}
