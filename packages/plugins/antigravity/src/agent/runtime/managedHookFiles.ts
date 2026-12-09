import { join } from 'node:path';

import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';

import { resolveAntigravityProfileDir } from './subagents/brainRecords.js';

const hookEvents = ['SessionStart', 'PreToolUse', 'PostToolUse', 'PreInvocation', 'PostInvocation', 'Stop'] as const;

export function createAntigravityManagedHookFiles(geminiDir: string | null): NonNullable<AgentAcpRuntimeDefinition['managedHookFiles']> {
  return {
    locations: ({ cwd, env }) => [
      { kind: 'file', path: join(cwd, '.agents', 'hooks.json'), scope: 'workspace' },
      { kind: 'file', path: join(resolveAntigravityProfileDir(geminiDir, env), 'config', 'hooks.json'), scope: 'user' },
    ],
    readDocument(document) {
      if (typeof document !== 'object' || document === null || Array.isArray(document)) return null;
      return Object.entries(document).flatMap(([name, definition]) => {
        if (typeof definition !== 'object' || definition === null || Array.isArray(definition)) return [];
        const events = hookEvents.filter(event => Array.isArray(definition[event]) && definition[event].length > 0);
        return events.length > 0 ? [{ key: name, name, event: events.join(', '), definition }] : [];
      });
    },
  };
}
