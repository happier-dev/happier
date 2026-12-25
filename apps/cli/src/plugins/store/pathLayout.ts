import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { resolvePluginStorageDir } from '@happier-dev/cli-common/agents/runtimeResolution';
import { resolveManagedToolsRoot } from '@happier-dev/cli-common/agents/managedToolsRoot';
import { isCanonicalAbsolutePathInsideRoot, resolveCanonicalAbsolutePathComparisonIdentity, resolveHomeDirFromEnvironment } from '@happier-dev/cli-common/path';
import type { PluginStorePaths } from './paths';

export const PLUGIN_MANIFEST_RELATIVE_PATH = join('.happier-plugin', 'plugin.json');

/** Retained private code source for startup conversion and native grant retirement. */
export function resolveLegacyPluginGenerationRoot(happyHomeDir: string): string {
  return join(happyHomeDir, 'plugins', 'plugins', 'generations');
}

const MAX_CACHED_PATH_LAYOUTS = 32;
const cachedPathLayouts = new Map<string, PluginStorePaths>();

function buildPathLayoutCacheKey(happyHomeDir: string, env: NodeJS.ProcessEnv): string {
  // Include every env input read by resolveManagedToolsRoot / resolveHomeDirFromEnvironment.
  return JSON.stringify([
    process.platform,
    happyHomeDir,
    env.HAPPIER_MANAGED_TOOLS_ROOT ?? null,
    env.HAPPIER_FIRST_PARTY_INSTALL_HOME ?? null,
    env.HAPPIER_STACK_CLI_HOME_DIR ?? null,
    env.HOME ?? null,
    env.USERPROFILE ?? null,
  ]);
}

export function resolvePluginStorePathLayout(happyHomeDir: string, env: NodeJS.ProcessEnv = process.env): PluginStorePaths {
  const cacheKey = buildPathLayoutCacheKey(happyHomeDir, env);
  const cached = cachedPathLayouts.get(cacheKey);
  if (cached) return cached;

  const rootDir = join(happyHomeDir, 'plugins', 'plugins');
  const stateDir = join(rootDir, 'state');
  const toolsRoot = resolveManagedToolsRoot({ ...env, HAPPIER_HOME_DIR: happyHomeDir });
  const externalToolsRoot = !isCanonicalAbsolutePathInsideRoot(happyHomeDir, toolsRoot)
    && !isCanonicalAbsolutePathInsideRoot(resolveHomeDirFromEnvironment(env), toolsRoot);
  // Each private registry owns its generation retirement/GC, even when several
  // daemons share one installation. Code is the only state in this public root.
  const storeId = createHash('sha256').update(resolveCanonicalAbsolutePathComparisonIdentity(happyHomeDir) ?? happyHomeDir).digest('hex');
  const generationsDir = externalToolsRoot
    ? join(toolsRoot, 'plugins', storeId)
    : resolveLegacyPluginGenerationRoot(happyHomeDir);
  const layout: PluginStorePaths = Object.freeze({
    happyHomeDir,
    rootDir,
    stateDir,
    registryCurrentFilePath: join(stateDir, 'plugin-registry-current.v1.json'),
    registryCommitLockFilePath: join(stateDir, 'plugin-registry-commit.v2.lock'),
    stateRevisionsDir: join(rootDir, 'state-revisions'),
    generationsDir,
    npmRegistryProfilesFilePath: join(stateDir, 'npm-registry-profiles.v1.json'),
    installedDir: join(rootDir, 'installed'),
    cacheDir: join(rootDir, 'cache'),
    logsDir: join(rootDir, 'logs'),
    locksDir: join(rootDir, 'locks'),
    storageDir: resolvePluginStorageDir(happyHomeDir),
    secretsDir: join(rootDir, 'secrets'),
    settingsDir: join(rootDir, 'settings'),
  });
  if (cachedPathLayouts.size >= MAX_CACHED_PATH_LAYOUTS) {
    const oldestKey = cachedPathLayouts.keys().next().value;
    if (oldestKey !== undefined) cachedPathLayouts.delete(oldestKey);
  }
  cachedPathLayouts.set(cacheKey, layout);
  return layout;
}

