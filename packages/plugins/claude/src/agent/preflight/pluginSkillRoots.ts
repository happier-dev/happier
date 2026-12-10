import { readFile, realpath, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { AgentPreflightSessionControlsContributionV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { canonicalAbsolutePathsEqual, canonicalizePath, isCanonicalAbsolutePathInsideRoot,
  resolveConfiguredNativeHomePath, resolveConfiguredPath } from '@happier-dev/plugin-sdk/fs';
import { resolveClaudeConfigDirEnvOverlay, resolveClaudeManagedConfigDir } from '../environment.js';
import { resolveClaudeProjectScope } from '../projectScope.js';

type ResolveRoots = NonNullable<AgentPreflightSessionControlsContributionV1['resolveNativePluginSkillRoots']>;
type PluginRoot = Awaited<ReturnType<ResolveRoots>>[number];

function missing(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && Reflect.get(error, 'code') === 'ENOENT');
}
function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid Claude plugin record');
  return value as Record<string, unknown>;
}
async function readObject(path: string): Promise<Record<string, unknown> | null> {
  try {
    if (!(await stat(path)).isFile()) throw new TypeError('Claude plugin configuration is not a regular file');
    return object(JSON.parse(await readFile(path, 'utf8')));
  }
  catch (error) { if (missing(error)) return null; throw error; }
}

async function projectDirectories(directory: string): Promise<readonly string[]> {
  const { workspaceRoot, settingsRoot } = await resolveClaudeProjectScope(directory);
  return canonicalAbsolutePathsEqual(settingsRoot, workspaceRoot) ? [workspaceRoot] : [settingsRoot, workspaceRoot];
}

/** Read-only Found projection of installed_plugins v2 and effective enabledPlugins.
 * Cache contents and timestamps never establish installed or enabled identity.
 */
export const resolveClaudeNativePluginSkillRoots = async (input: Parameters<ResolveRoots>[0], environment = process.env): Promise<readonly PluginRoot[]> => {
  const env = { ...environment, HOME: input.homeDirectory, USERPROFILE: input.homeDirectory,
    ...resolveClaudeConfigDirEnvOverlay(environment) };
  const config = resolveConfiguredNativeHomePath({ environmentKey: 'CLAUDE_CONFIG_DIR', defaultRelativePath: '.claude' }, env);
  input.signal?.throwIfAborted();
  const pluginDirectory = environment.CLAUDE_CODE_PLUGIN_CACHE_DIR?.trim();
  const pluginsPath = pluginDirectory ? resolveConfiguredPath(pluginDirectory, { homeDir: input.homeDirectory,
    ...(input.directory ? { cwd: resolveConfiguredPath(input.directory, { homeDir: input.homeDirectory }) } : {}) }) : join(config, 'plugins');
  const installed = await readObject(join(pluginsPath, 'installed_plugins.json'));
  if (!installed) return [];
  if (installed.version !== 2) throw new TypeError('Unsupported Claude installed plugin registry');
  const plugins = object(installed.plugins);
  const directory = input.directory ? resolveConfiguredPath(input.directory, { homeDir: input.homeDirectory }) : null;
  const [userSettings, managedSettings, directories] = await Promise.all([
    readObject(join(config, 'settings.json')),
    readObject(join(resolveClaudeManagedConfigDir(process.platform, environment), 'managed-settings.json')),
    directory ? projectDirectories(directory) : Promise.resolve<readonly string[]>([]),
  ]);
  async function enablement(projects: readonly string[]): Promise<Record<string, unknown>> {
    const projectSettingPaths: string[] = [];
    for (const name of ['settings.json', 'settings.local.json']) {
      for (const project of projects) projectSettingPaths.push(join(project, '.claude', name));
    }
    const projectSettings = await Promise.all(projectSettingPaths.map(readObject));
    const settings = [userSettings, ...projectSettings, managedSettings];
    return Object.assign({}, ...settings.map(settings => settings?.enabledPlugins === undefined ? {} : object(settings.enabledPlugins)));
  }
  const enabled = await enablement(directories);
  const pluginEntries = Object.entries(plugins);
  for (const [, value] of pluginEntries) {
    if (!Array.isArray(value)) throw new TypeError('Invalid Claude installed plugin records');
  }
  const rootsByPlugin = await Promise.all(pluginEntries.map(async ([id, value]): Promise<PluginRoot[]> => {
    input.signal?.throwIfAborted();
    const pluginRoots: PluginRoot[] = [];
    for (const raw of value as unknown[]) {
      const entry = object(raw);
      let effective = enabled;
      if (entry.scope === 'project' || entry.scope === 'local') {
        if (typeof entry.projectPath !== 'string' || typeof entry.installPath !== 'string') throw new TypeError('Invalid Claude project plugin record');
        const project = await canonicalizePath(resolveConfiguredPath(entry.projectPath, { homeDir: input.homeDirectory }));
        if (!directories.some(path => canonicalAbsolutePathsEqual(path, project))) {
          // A Found download carries only its known path. Revalidate that exact
          // recorded install in its own project rather than granting a cache-wide read.
          if (directory || !input.skillPath) continue;
          const [install, skill] = await Promise.all([
            canonicalizePath(resolveConfiguredPath(entry.installPath, { homeDir: input.homeDirectory })),
            canonicalizePath(input.skillPath),
          ]);
          if (!isCanonicalAbsolutePathInsideRoot(install, skill)) continue;
          effective = await enablement(await projectDirectories(project));
        }
      } else if (entry.scope !== 'user' && entry.scope !== 'managed') continue;
      if (effective[id] !== true) continue;
      if (typeof entry.installPath !== 'string' || !entry.installPath.trim()) throw new TypeError('Invalid Claude plugin install path');
      const installPath = resolveConfiguredPath(entry.installPath, { homeDir: input.homeDirectory });
      const pluginName = id.slice(0, id.indexOf('@') < 0 ? id.length : id.indexOf('@'));
      let confinementRoot: string;
      try { confinementRoot = await realpath(installPath); }
      catch {
        pluginRoots.push({ path: installPath, pluginName, confinementRoot: installPath, layout: 'collection', status: 'failed' }); break;
      }
      try {
        const manifestPath = join(confinementRoot, '.claude-plugin', 'plugin.json');
        const [manifest, hasDefault] = await Promise.all([
          (async (): Promise<Record<string, unknown> | null> => {
            try {
              if (!isCanonicalAbsolutePathInsideRoot(confinementRoot, await realpath(manifestPath))) throw new TypeError('Claude plugin manifest leaves its install');
              return await readObject(manifestPath);
            } catch (error) {
              if (missing(error)) return null;
              throw error;
            }
          })(),
          stat(join(confinementRoot, 'skills')).then(info => info.isDirectory(), (error) => {
            if (missing(error)) return false;
            throw error;
          }),
        ]);
        const declared = manifest?.skills;
        if (declared !== undefined && typeof declared !== 'string' && !Array.isArray(declared)) throw new TypeError('Invalid Claude plugin skill roots');
        const paths: unknown[] = ['skills', ...(typeof declared === 'string' ? [declared] : declared ?? [])];
        // The native single-skill layout applies only without a skills declaration/directory.
        if (declared === undefined && !hasDefault) paths.push('.');
        const uniquePaths = [...new Set(paths)];
        for (const relative of uniquePaths) {
          if (typeof relative !== 'string') throw new TypeError('Invalid Claude plugin skill path');
        }
        const resolvedPaths = await Promise.all((uniquePaths as string[]).map(async (relative): Promise<PluginRoot | null> => {
          const path = resolve(confinementRoot, relative);
          if (!isCanonicalAbsolutePathInsideRoot(confinementRoot, path)) {
            return { path, pluginName, confinementRoot, layout: 'collection', status: 'failed' };
          }
          let content: string;
          try { content = await realpath(path); }
          catch (error) { if (missing(error)) return null; throw error; }
          if (!isCanonicalAbsolutePathInsideRoot(confinementRoot, content)) {
            return { path, pluginName, confinementRoot, layout: 'collection', status: 'failed' };
          }
          let single = false;
          try { single = (await stat(join(content, 'SKILL.md'))).isFile(); }
          catch (error) { if (!missing(error)) throw error; }
          // Without a root SKILL.md the fallback '.' must not scan arbitrary plugin folders.
          if (relative === '.' && declared === undefined && !single) return null;
          return { path, pluginName, confinementRoot, layout: single ? 'skill' : 'collection', status: 'ok' };
        }));
        for (const rootEntry of resolvedPaths) {
          if (rootEntry) pluginRoots.push(rootEntry);
        }
      } catch {
        pluginRoots.push({ path: confinementRoot, pluginName, confinementRoot, layout: 'collection', status: 'failed' });
      }
      // Native registry order chooses the applicable install, never cache age.
      break;
    }
    return pluginRoots;
  }));
  const roots: PluginRoot[] = rootsByPlugin.flat();
  input.signal?.throwIfAborted();
  return roots;
};
