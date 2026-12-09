import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import type { AgentLaunchEnvironment, AgentSessionRuntimeFactory } from '@happier-dev/plugin-sdk/agents/runtime';

import { ANTIGRAVITY_APP_DATA_DIR } from '../install/cliRuntime.js';
import { isAntigravityConversationId, resolveAntigravityProfileDir } from './subagents/brainRecords.js';

/** Removes a conversation's saved history: its store database, artifacts and title. */
async function discardAntigravityConversation(profileDir: string, conversationId: string): Promise<void> {
  if (!isAntigravityConversationId(conversationId)) return;
  const store = join(profileDir, ANTIGRAVITY_APP_DATA_DIR);
  await Promise.all([
    ...['.db', '.db-wal', '.db-shm', '.db-journal', '.meta']
      .map(suffix => rm(join(store, 'conversations', `${conversationId}${suffix}`), { force: true })),
    rm(join(store, 'brain', conversationId), { recursive: true, force: true }),
    rm(join(store, 'annotations', `${conversationId}.pbtxt`), { force: true }),
  ]);
}

/**
 * An ephemeral helper Run's conversation is deleted when it ends, so it never appears in agy's
 * conversation list. The Run starts with the profile's global hooks and MCP servers, as every agy
 * session of that account does. `resolveGeminiDir` is the Agent's one launch decision, so the
 * discarded store is the profile the Run opens with.
 */
export function createAntigravityEphemeralRunIsolation(
  resolveGeminiDir: (launchEnvironment: AgentLaunchEnvironment) => string | null,
): NonNullable<AgentSessionRuntimeFactory['ephemeralRunIsolation']> {
  return {
    async prepare(request) {
      const profileDir = resolveAntigravityProfileDir(resolveGeminiDir(request.launchEnvironment));
      return {
        status: 'admitted',
        async discard({ providerSessionIds }) {
          for (const id of providerSessionIds) await discardAntigravityConversation(profileDir, id);
        },
      };
    },
  };
}
