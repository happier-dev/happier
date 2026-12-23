import { basename, isAbsolute, join, relative, sep } from 'node:path';

import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';
import { resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';

function memberWorkspaceDirectories(workspace: string, launchCwd: string): string[] {
  const suffix = relative(workspace, launchCwd);
  const parts = suffix.split(sep);
  if (!suffix || isAbsolute(suffix) || parts[0] === '..') return [workspace];

  const directories = [workspace];
  let directory = workspace;
  for (const part of parts) {
    directory = join(directory, part);
    directories.push(directory);
  }
  return directories.reverse();
}

function memberHookFiles(directory: string, scope: 'workspace' | 'user') {
  const root = join(directory, '.factory');
  const entry = { kind: 'file' as const, scope };
  return [
    { ...entry, path: join(root, 'settings.local.json') },
    { ...entry, path: join(root, 'hooks.json'), legacyPath: join(root, 'hooks', 'hooks.json') },
    { ...entry, path: join(root, 'settings.json') },
  ];
}

// Factory harness hooks reference, checked 2026-12-14.
// https://docs.factory.com/harness/hooks
export const DROID_ACP_MANAGED_HOOK_FILES: NonNullable<AgentAcpRuntimeDefinition['managedHookFiles']> = {
  workspaceRoot: 'git_worktree_or_cwd',
  restartRequired: false,
  booleanState: { key: 'hooksDisabled', enabledValue: false, cascading: true },
  locations: ({ cwd, launchCwd = cwd, env }) => {
    const home = resolveHomeDirFromEnvironment(env);
    return [
      ...memberWorkspaceDirectories(cwd, launchCwd)
        .filter(directory => relative(home, directory) !== '')
        .flatMap(directory => memberHookFiles(directory, 'workspace')),
      ...memberHookFiles(home, 'user'),
    ];
  },
  readDocument(document, path) {
    if (typeof document !== 'object' || document === null || Array.isArray(document)) return null;
    const definition = basename(path) === 'hooks.json' ? document : document.hooks;
    if (typeof definition !== 'object' || definition === null || Array.isArray(definition)) return [];
    const events = Object.entries(definition)
      .filter(([, groups]) => Array.isArray(groups) && groups.length > 0)
      .map(([event]) => event);
    return events.length === 0 && definition.hooksDisabled === undefined ? [] : [{
      key: 'hook-file', name: `${basename(path)} (hook file)`, event: events.join(', '), definition,
    }];
  },
};
