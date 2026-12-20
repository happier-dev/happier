import { basename, join } from 'node:path';

import { isRecord } from '@happier-dev/plugin-sdk';
import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';
import { resolveConfiguredNativeHomePath } from '@happier-dev/plugin-sdk/fs';

import { CODEBUDDY_NATIVE_HOME } from '../externalSessions/source.js';

// CodeBuddy Code settings and hooks reference, checked 2026-12-14.
// https://www.codebuddy.cn/docs/cli/settings
// https://www.codebuddy.ai/docs/cli/hooks
export const CODEBUDDY_ACP_MANAGED_HOOK_FILES: NonNullable<AgentAcpRuntimeDefinition['managedHookFiles']> = {
  booleanState: { key: 'disableAllHooks', enabledValue: false, cascading: true },
  locations: ({ cwd, env }) => [
    { kind: 'file', path: join(cwd, '.codebuddy', 'settings.local.json'), scope: 'workspace' },
    { kind: 'file', path: join(cwd, '.codebuddy', 'settings.json'), scope: 'workspace' },
    { kind: 'file', path: join(resolveConfiguredNativeHomePath(CODEBUDDY_NATIVE_HOME, env), 'settings.json'), scope: 'user' },
  ],
  readDocument(document, path) {
    if (typeof document !== 'object' || document === null || Array.isArray(document)) return null;
    const events = Object.entries(isRecord(document.hooks) ? document.hooks : {})
      .filter(([, groups]) => Array.isArray(groups) && groups.length > 0)
      .map(([event]) => event);
    return events.length === 0 && document.disableAllHooks === undefined ? [] : [{
      key: 'hook-file', name: `${basename(path)} (hook file)`, event: events.join(', '), definition: document,
    }];
  },
};
