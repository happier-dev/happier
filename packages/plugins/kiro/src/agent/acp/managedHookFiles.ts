import { join } from 'node:path';

import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';
import { resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';

export const kiroManagedHookFiles: NonNullable<AgentAcpRuntimeDefinition['managedHookFiles']> = {
  locations: ({ cwd, env }) => [
    { kind: 'directory', path: join(cwd, '.kiro', 'hooks'), scope: 'workspace' },
    { kind: 'directory', path: join(resolveHomeDirFromEnvironment(env), '.kiro', 'hooks'), scope: 'user' },
  ],
  readDocument(document) {
    if (typeof document !== 'object' || document === null || Array.isArray(document)
      || document.version !== 'v1' || !Array.isArray(document.hooks)) return null;
    return document.hooks.flatMap((hook, index) => {
      if (typeof hook !== 'object' || hook === null || Array.isArray(hook)
        || typeof hook.name !== 'string' || typeof hook.trigger !== 'string') return [];
      return [{ key: index.toString(), name: hook.name, event: hook.trigger, definition: hook }];
    });
  },
};
