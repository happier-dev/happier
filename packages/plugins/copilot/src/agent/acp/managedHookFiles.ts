import { basename, join } from 'node:path';
import { isRecord } from '@happier-dev/plugin-sdk';
import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';
import { resolveConfiguredNativeHomePath } from '@happier-dev/plugin-sdk/fs';

import { COPILOT_NATIVE_HOME } from '../auth/services/copilotAuth.js';

export const COPILOT_ACP_MANAGED_HOOK_FILES: NonNullable<AgentAcpRuntimeDefinition['managedHookFiles']> = {
  workspaceRoot: 'git_worktree',
  booleanState: { key: 'disableAllHooks', enabledValue: false },
  locations: ({ cwd, env }) => {
    const home = resolveConfiguredNativeHomePath(COPILOT_NATIVE_HOME, env);
    return [
      { kind: 'file', path: join(cwd, '.github', 'copilot', 'settings.local.json'), scope: 'workspace', stateScope: 'all_hooks' },
      { kind: 'file', path: join(cwd, '.github', 'copilot', 'settings.json'), scope: 'workspace', stateScope: 'all_hooks' },
      { kind: 'file', path: join(home, 'settings.json'), scope: 'user', stateScope: 'all_hooks' },
      { kind: 'directory', path: join(cwd, '.github', 'hooks'), scope: 'workspace' },
      // GitHub documents per-file editing for repository hooks and the user directory as a native source.
      // https://github.com/github/docs/blob/08c20a4f4a5023044da53e042196030af1b8b62e/content/copilot/reference/hooks-reference.md#hooks-locations
      { kind: 'directory', path: join(home, 'hooks'), scope: 'user', readOnly: true },
    ];
  },
  readDocument(document, path) {
    if (typeof document !== 'object' || document === null || Array.isArray(document)
      || document.version !== 1 || !isRecord(document.hooks)) return null;
    const events = Object.entries(document.hooks)
      .filter(([, hooks]) => Array.isArray(hooks) && hooks.length > 0)
      .map(([event]) => event);
    if (events.length === 0) return [];
    return [{ key: 'hook-file', name: `${basename(path)} (hook file)`, event: events.join(', '), definition: document }];
  },
};
