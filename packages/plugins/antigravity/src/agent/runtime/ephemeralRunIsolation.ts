import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

import type { AgentLaunchEnvironment, AgentSessionRuntimeFactory } from '@happier-dev/plugin-sdk/agents/runtime';

import { ANTIGRAVITY_APP_DATA_DIR } from '../install/cliRuntime.js';
import { isAntigravityConversationId, resolveAntigravityProfileDir } from './subagents/brainRecords.js';

/**
 * agy runs the profile's global hooks (session start, prompt submit, stop) and starts its global
 * MCP servers for every session, and `agy acp` has no switch to leave them out. A helper cannot
 * deny them before they run, so an ephemeral Run may only start when neither file configures anything.
 */
const USER_AUTOMATION_FILES = [
  { name: 'hooks.json', collectionKey: 'hooks' },
  { name: 'mcp_config.json', collectionKey: 'mcpServers' },
] as const;

async function configuresAutomation(path: string, collectionKey: string): Promise<boolean> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return false;
    throw error;
  }
  // agy writes a 0-byte mcp_config.json before any server exists.
  if (text.trim().length === 0) return false;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return true;
    const collection = collectionKey in parsed ? (parsed as Record<string, unknown>)[collectionKey] : parsed;
    return !collection || typeof collection !== 'object' || Object.keys(collection).length > 0;
  } catch {
    // agy also accepts comments and trailing commas; a file Happier cannot read counts as configured.
    return true;
  }
}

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
 * `resolveGeminiDir` is the Agent's one launch decision, so the checked profile is the one the Run
 * opens with.
 */
export function createAntigravityEphemeralRunIsolation(
  resolveGeminiDir: (launchEnvironment: AgentLaunchEnvironment) => string | null,
): NonNullable<AgentSessionRuntimeFactory['ephemeralRunIsolation']> {
  return {
    async prepare(request) {
      const profileDir = resolveAntigravityProfileDir(resolveGeminiDir(request.launchEnvironment));
      for (const file of USER_AUTOMATION_FILES) {
        const path = join(profileDir, 'config', file.name);
        if (await configuresAutomation(path, file.collectionKey)) {
          return { status: 'refused', diagnostic: {
            code: 'antigravity_user_automation_configured',
            severity: 'error',
            message: `Antigravity cannot run this helper task while global hooks or MCP servers are configured (${path}). `
              + 'Choose another Agent for it.',
          } };
        }
      }
      return {
        status: 'admitted',
        async discard({ providerSessionIds }) {
          for (const id of providerSessionIds) await discardAntigravityConversation(profileDir, id);
        },
      };
    },
  };
}
