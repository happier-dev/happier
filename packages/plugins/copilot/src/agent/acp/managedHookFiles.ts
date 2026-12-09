import { basename, join } from 'node:path';
import { isRecord } from '@happier-dev/plugin-sdk';
import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';

export const COPILOT_ACP_MANAGED_HOOK_FILES: NonNullable<AgentAcpRuntimeDefinition['managedHookFiles']> = {
  workspaceRoot: 'git_worktree',
  booleanState: { key: 'disableAllHooks', enabledValue: false },
  locations: ({ cwd }) => [{ kind: 'directory', path: join(cwd, '.github', 'hooks'), scope: 'workspace' }],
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
