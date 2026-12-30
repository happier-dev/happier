import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import type { AgentSessionRuntimeFactory } from '@happier-dev/plugin-sdk/agents/runtime';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';

import { ANTIGRAVITY_APP_DATA_DIR } from '../install/cliRuntime.js';
import { isAntigravityConversationId } from './subagents/brainRecords.js';

type EphemeralRunIsolation = NonNullable<AgentSessionRuntimeFactory['ephemeralRunIsolation']>;

function purgeConversationSummary(path: string, conversationId: string): void {
  const db = openSqliteDatabaseSync(path);
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").values().map(([name]) => name));
      if (tables.has('conversation_summaries')) {
        db.prepare('DELETE FROM conversation_summaries WHERE conversation_id = ?').run(conversationId);
      }
      if (tables.has('conversations_fts')) {
        db.prepare('DELETE FROM conversations_fts WHERE conversation_id = ?').run(conversationId);
      }
      if (tables.has('conversation_parents')) {
        db.prepare('DELETE FROM conversation_parents WHERE conversation_id = ? OR parent_id = ?').run(conversationId, conversationId);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    db.close();
  }
}

/** Yield to other Runs if a peer is committing to the selected profile's shared index. */
async function discardConversationSummary(store: string, conversationId: string): Promise<void> {
  const path = join(store, 'conversation_summaries.db');
  if (!existsSync(path)) return;
  for (const wait of [150, 300, 600, undefined]) {
    try {
      purgeConversationSummary(path, conversationId);
      return;
    } catch (error) {
      if (wait === undefined || !(error instanceof Error) || !/database is locked|SQLITE_BUSY/iu.test(error.message)) throw error;
      await delay(wait);
    }
  }
}

function assertRemovals(results: readonly PromiseSettledResult<void>[]): void {
  const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
  if (errors.length > 0) throw new AggregateError(errors, 'Could not discard all Antigravity conversation data');
}

/** Removes a conversation's saved history and the native index entries under the same id. */
async function discardAntigravityConversation(profileDir: string, conversationId: string): Promise<void> {
  if (!isAntigravityConversationId(conversationId)) return;
  const store = join(profileDir, ANTIGRAVITY_APP_DATA_DIR);
  const fileRemovals = await Promise.allSettled([
    ...['.db', '.db-wal', '.db-shm', '.db-journal', '.meta']
      .map(suffix => rm(join(store, 'conversations', `${conversationId}${suffix}`), { force: true })),
    rm(join(store, 'brain', conversationId), { recursive: true, force: true }),
    rm(join(store, 'annotations', `${conversationId}.pbtxt`), { force: true }),
  ]);
  const summaryRemoval = await Promise.allSettled([discardConversationSummary(store, conversationId)]);
  assertRemovals([...fileRemovals, ...summaryRemoval]);
}

/**
 * An ephemeral helper Run's conversation is deleted when it ends, so it never appears in agy's
 * conversation list. The Run starts with the profile's global hooks and MCP servers, as every agy
 * session of that account does. The Agent's launch profile supplies the directory, so the
 * discarded store is the profile the Run opens with.
 */
export function createAntigravityEphemeralRunIsolation(
  resolveProfileDir: (request: Parameters<EphemeralRunIsolation['prepare']>[0]) => string,
): EphemeralRunIsolation {
  return {
    async prepare(request) {
      const profileDir = resolveProfileDir(request);
      return {
        status: 'admitted',
        async discard({ providerSessionIds }) {
          assertRemovals(await Promise.allSettled(providerSessionIds.map(id => discardAntigravityConversation(profileDir, id))));
        },
      };
    },
  };
}
