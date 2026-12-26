import { join, resolve } from 'node:path';
import { userInfo } from 'node:os';
import { chmod, mkdir, readdir, lstat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { expandHome, getCanonicalHomeDirFromEnv } from '../paths/canonical_home.mjs';

export function resolvePackageManagerCachePaths(cacheBaseDir, { env = process.env } = {}) {
  // Stack-isolated HOME and inherited stack/cache hints must not split the host's store.
  const home = userInfo().homedir;
  const hostHome = getCanonicalHomeDirFromEnv({ ...env, HOME: home, USERPROFILE: home });
  const store = { pnpm_config_store_dir: join(hostHome, 'pnpm-store') };
  if (!cacheBaseDir) return store;
  const base = resolve(expandHome(cacheBaseDir, env));
  return {
    XDG_CACHE_HOME: join(base, 'xdg'),
    ...store,
    // pnpm's index of all packages takes 0.5 GB and is made to be shared, like the store.
    pnpm_config_cache_dir: join(hostHome, 'pnpm-cache'),
    npm_config_cache: join(base, 'npm'),
    npm_config_prefix: join(base, 'pnpm-toolchain'),
  };
}

export function applyPackageManagerCachePaths(env, cacheBaseDir) {
  const paths = resolvePackageManagerCachePaths(cacheBaseDir, { env });
  for (const [key, path] of Object.entries(paths)) if (!String(env[key] ?? '').trim()) env[key] = path;
  // Inherited per-stack store settings must not override this host's authority.
  env.pnpm_config_store_dir = paths.pnpm_config_store_dir;
  delete env.PNPM_CONFIG_STORE_DIR;
}

/** pnpm 12.14.0 fs/file_mode.rs requires matching read/execute bits before
 * linking a store inode. Keep child writes at 0644/0755 regardless of the
 * caller's mask, without changing the long-lived controller's global umask. */
export function resolvePnpmStoreInvocation(invocation, { pnpmArgs = invocation.args, platform = process.platform } = {}) {
  if (platform === 'win32' || pnpmArgs[0] !== 'install') return invocation;
  return {
    ...invocation,
    command: '/bin/sh',
    args: ['-c', 'umask 022; exec "$@"', 'hstack-pnpm', invocation.command, ...invocation.args],
  };
}

export async function ensurePackageManagerStore(env) {
  const storeDir = env.pnpm_config_store_dir;
  await mkdir(storeDir, { recursive: true });
  if (process.platform !== 'win32') await chmod(storeDir, 0o755);
}

/** Explicit operator repair only: never scan a multi-GiB store on install.
 * Does not follow symlinks or remove content. chmod also repairs already-linked
 * installations; their bytes and executable class remain unchanged. */
export async function normalizePackageManagerStorePermissions({ storeDir, apply = false }) {
  const result = { storeDir: resolve(storeDir), apply, scanned: 0, changed: 0 };
  if (process.platform === 'win32') return result;
  const visit = async path => {
    const info = await lstat(path);
    if (!info.isDirectory() && !info.isFile()) return;
    result.scanned += 1;
    const mode = info.isDirectory() || (info.mode & 0o111) !== 0 ? 0o755 : 0o644;
    if ((info.mode & 0o777) !== mode) {
      result.changed += 1;
      if (apply) await chmod(path, mode);
    }
    if (info.isDirectory()) for (const entry of await readdir(path)) await visit(join(path, entry));
  };
  await visit(result.storeDir);
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const storeArg = process.argv.slice(2).find(arg => arg.startsWith('--store-dir='));
  const storeDir = storeArg?.slice('--store-dir='.length) || resolvePackageManagerCachePaths().pnpm_config_store_dir;
  console.log(JSON.stringify(await normalizePackageManagerStorePermissions({ storeDir, apply: process.argv.includes('--apply') })));
}
