import path from 'node:path';

import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { getPathRemainderWithinBase } from '@/session/handoff/paths/sessionHandoffPathNormalization';

import { workspacePathApi, type WorkspaceSpawnRequest } from './workspaceSource';

/** Workspace command overlays, never host credentials or native launch configuration. */
const TARGET_GIT_COMMAND_ENV = /^(?:GIT_(?:AUTHOR|COMMITTER)_(?:NAME|EMAIL|DATE)|GIT_(?:INDEX_FILE|TERMINAL_PROMPT|OPTIONAL_LOCKS|NO_REPLACE_OBJECTS|NO_LAZY_FETCH|LITERAL_PATHSPECS|CONFIG_NOSYSTEM|CONFIG_GLOBAL|CONFIG_SYSTEM|CONFIG_COUNT|CONFIG_(?:KEY|VALUE)_\d+))$/u;
const TARGET_DISPLAY_ENV = /^(?:LANG|LANGUAGE|LC_[A-Z]+|TERM|NO_COLOR|COLUMNS)$/u;

export function isWorkspaceDisplayEnvKey(key: string): boolean {
  return TARGET_DISPLAY_ENV.test(key);
}

// These explicit overlays must reach Git even if the controller has the same value.
const GIT_PROCESS_CUSTODY_ENV: Readonly<Record<string, string>> = {
  GIT_CONFIG_GLOBAL: '',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_PARAMETERS: '',
  GIT_TERMINAL_PROMPT: '0',
  GIT_ASKPASS: '',
  SSH_ASKPASS: '',
  NO_PROXY: '*',
  no_proxy: '*',
};

export function holderWorkspaceRelativePath(rootPath: string, target: string): string {
  const api = workspacePathApi(rootPath);
  const root = api.resolve(rootPath);
  const resolved = api.resolve(root, target);
  // POSIX filenames may have literal backslashes. Windows remainders use the holder's separators.
  const inside = api === path.win32 ? getPathRemainderWithinBase(resolved, root) : path.posix.relative(root, resolved);
  if (inside === null || inside === '..' || inside.startsWith('../') || path.posix.isAbsolute(inside)) {
    throw new PluginError({ code: 'workspace_root_unsafe', message: 'Path is outside the Session workspace', retryable: false });
  }
  return inside;
}

export function mapHolderWorkspacePath(fromRoot: string, toRoot: string, absolutePath: string): string {
  return workspacePathApi(toRoot).join(toRoot, holderWorkspaceRelativePath(fromRoot, absolutePath));
}

/** The holder command boundary shared by workspace processes and workspace terminals. */
export function resolveHolderWorkspaceCommand(
  rootPath: string,
  request: WorkspaceSpawnRequest,
  guestRootPath = rootPath,
): Readonly<{ argv: readonly string[]; cwd?: string; env?: Readonly<Record<string, string>> }> {
  const cwd = request.cwd === undefined ? '' : holderWorkspaceRelativePath(rootPath, request.cwd);
  // This Machine's environment is not the target's: only allowlisted entries the caller changed cross.
  const env = request.env ? Object.fromEntries(Object.entries(request.env)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
    .filter(([key, value]) => key === 'GIT_ALLOW_PROTOCOL' || Object.hasOwn(GIT_PROCESS_CUSTODY_ENV, key)
      && value === GIT_PROCESS_CUSTODY_ENV[key]
      || value !== process.env[key] && (TARGET_GIT_COMMAND_ENV.test(key) || isWorkspaceDisplayEnvKey(key)))) : undefined;
  // Git's non-editing commit hooks receive the no-op editor in the target too.
  if (env && request.env?.GIT_EDITOR === ':') env.GIT_EDITOR = ':';
  if (env?.GIT_INDEX_FILE !== undefined) {
    const indexPath = workspacePathApi(rootPath).resolve(rootPath, cwd, env.GIT_INDEX_FILE);
    env.GIT_INDEX_FILE = mapHolderWorkspacePath(rootPath, guestRootPath, indexPath);
  }
  return { argv: [request.command, ...request.args], ...(cwd ? { cwd } : {}),
    ...(env && Object.keys(env).length ? { env } : {}) };
}
