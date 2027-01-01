import { existsSync } from 'node:fs';
import { realpath, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

import { importConnectedServiceSessionFiles } from '@/daemon/connectedServices/stateSharing/importConnectedServiceSessionFiles';
import { logger } from '@/ui/logger';
import { openSqliteDatabaseSync } from '@/utils/sqlite/sqliteSync';
import { AGY_APP_DATA_DIR } from './agyAcpLaunch';

/** Conversation store written by the retired `agy_acp_server` (0.2.21 and earlier). */
const LEGACY_APP_DATA_DIR = 'antigravity-acp';

export type AgyConversationLocation = 'native' | 'legacy' | 'missing';

function isSafeConversationId(id: string): boolean {
  return Boolean(id) && !/[\\/]/.test(id) && id !== '.' && id !== '..';
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

function conversationDatabase(profileDir: string, appDataDir: string, id: string): string {
  return join(profileDir, appDataDir, 'conversations', `${id}.db`);
}

/** The CLI store database of a conversation in a `--gemini-dir` profile; null for an unsafe id. */
export function agyConversationDatabasePath(profileDir: string, conversationId: string): string | null {
  const id = conversationId.trim();
  return isSafeConversationId(id) ? conversationDatabase(profileDir, AGY_APP_DATA_DIR, id) : null;
}

/**
 * Profiles whose retired-server store may hold the conversation: the profile itself and, when its CLI
 * conversations are shared with another profile (a connected account linked to the machine login),
 * that profile. Released connected homes linked the retired store too; materialization detaches those
 * links, so the shared profile is found through the CLI store link instead.
 */
async function listLegacyProfiles(profileDir: string): Promise<string[]> {
  try {
    const shared = dirname(dirname(await realpath(join(profileDir, AGY_APP_DATA_DIR, 'conversations'))));
    return resolve(shared) === resolve(await realpath(profileDir)) ? [profileDir] : [profileDir, shared];
  } catch {
    return [profileDir];
  }
}

/** Where a conversation can be loaded from in a `--gemini-dir` profile; a legacy one must be imported first. */
export async function locateAgyConversation(profileDir: string, conversationId: string): Promise<Readonly<{
  location: AgyConversationLocation;
  path: string | null;
  legacyProfileDir?: string;
}>> {
  const id = conversationId.trim();
  const native = agyConversationDatabasePath(profileDir, id);
  if (!native) return { location: 'missing', path: null };
  if (await isFile(native)) return { location: 'native', path: native };
  for (const legacyProfileDir of await listLegacyProfiles(profileDir)) {
    const legacy = conversationDatabase(legacyProfileDir, LEGACY_APP_DATA_DIR, id);
    if (await isFile(legacy)) return { location: 'legacy', path: legacy, legacyProfileDir };
  }
  return { location: 'missing', path: null };
}

/**
 * Copy a conversation the retired server created into the CLI store so `agy acp` can list and load it
 * under the same id. Sources stay in place; a conversation the CLI already has is never overwritten.
 */
export async function importLegacyAgyConversation(profileDir: string, conversationId: string): Promise<boolean> {
  const id = conversationId.trim();
  const conversation = await locateAgyConversation(profileDir, id);
  if (conversation.location !== 'legacy' || !conversation.legacyProfileDir) return false;
  const legacy = join(conversation.legacyProfileDir, LEGACY_APP_DATA_DIR);
  const native = join(profileDir, AGY_APP_DATA_DIR);
  // Without its `.db` the CLI copy is an interrupted import, never a conversation the CLI continued:
  // discard it so the retry copies one consistent set instead of keeping stale files at their names.
  await Promise.all([
    ...[`${id}.db-wal`, `${id}.db-shm`, `${id}.meta`].map((name) => rm(join(native, 'conversations', name), { force: true })),
    rm(join(native, 'brain', id), { recursive: true, force: true }),
  ]);
  const conversations = { sourceRoot: join(legacy, 'conversations'), destinationRoot: join(native, 'conversations'), includeDirectory: () => false };
  // The CLI store counts a conversation as present once its `.db` exists, so the database is copied
  // last (each file lands atomically): an interrupted import leaves no `.db` and is retried next time.
  const sidecars = new Set([`${id}.db-wal`, `${id}.db-shm`, `${id}.meta`]);
  await importConnectedServiceSessionFiles({ roots: [
    { ...conversations, includeFile: (relativePath) => sidecars.has(relativePath) },
    { sourceRoot: join(legacy, 'brain', id), destinationRoot: join(native, 'brain', id) },
  ] });
  await importConnectedServiceSessionFiles({ roots: [
    { ...conversations, includeFile: (relativePath) => relativePath === `${id}.db` },
  ] });
  return true;
}

const SUMMARY_DB_FILE = 'conversation_summaries.db';
const SUMMARY_PURGE_BUSY_TIMEOUT_MS = 150;
const SUMMARY_PURGE_RETRY_DELAYS_MS = [150, 300, 600] as const;

function isSqliteBusyError(error: unknown): boolean {
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
  if (code === 'SQLITE_BUSY' || code === 'ERR_SQLITE_ERROR') {
    const message = error instanceof Error ? error.message : String(error ?? '');
    if (/database is locked|SQLITE_BUSY/i.test(message)) return true;
    return code === 'SQLITE_BUSY';
  }
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /database is locked|SQLITE_BUSY/i.test(message);
}

function delayAsync(ms: number): Promise<void> {
  return new Promise((resolveDelay) => {
    const timer = setTimeout(resolveDelay, ms);
    timer.unref?.();
  });
}

function purgeAgyConversationSummaryOnce(summariesDbPath: string, conversationId: string): void {
  let database: ReturnType<typeof openSqliteDatabaseSync> | null = null;
  try {
    database = openSqliteDatabaseSync(summariesDbPath);
    database.exec(`PRAGMA busy_timeout = ${SUMMARY_PURGE_BUSY_TIMEOUT_MS};`);
    const existingTables = new Set(
      database
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('conversation_summaries', 'conversations_fts', 'conversation_parents')`)
        .all()
        .map((row) => (row && typeof row === 'object' ? (row as { name?: unknown }).name : undefined))
        .filter((name): name is string => typeof name === 'string'),
    );
    if (existingTables.size === 0) return;

    database.exec('BEGIN IMMEDIATE;');
    try {
      if (existingTables.has('conversation_summaries')) {
        database.prepare('DELETE FROM conversation_summaries WHERE conversation_id = ?').run(conversationId);
      }
      if (existingTables.has('conversations_fts')) {
        database.prepare('DELETE FROM conversations_fts WHERE conversation_id = ?').run(conversationId);
      }
      if (existingTables.has('conversation_parents')) {
        database.prepare('DELETE FROM conversation_parents WHERE conversation_id = ? OR parent_id = ?').run(conversationId, conversationId);
      }
      database.exec('COMMIT;');
    } catch (txError) {
      try {
        database.exec('ROLLBACK;');
      } catch {
        // ignore rollback failures after a failed transaction
      }
      throw txError;
    }
  } finally {
    try {
      database?.close();
    } catch {
      // ignore close errors during best-effort cleanup
    }
  }
}

/**
 * Best-effort removal of a discarded conversation from agy's shared summary/FTS index so ephemeral
 * helper prompts never linger in `conversation_summaries.db`. Uses a short sync busy timeout with
 * bounded async retries to avoid blocking the parent CLI event loop under write contention.
 */
async function purgeAgyConversationSummary(storeDir: string, conversationId: string): Promise<void> {
  const summariesDbPath = join(storeDir, SUMMARY_DB_FILE);
  if (!existsSync(summariesDbPath)) return;
  for (let attempt = 0; attempt <= SUMMARY_PURGE_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      purgeAgyConversationSummaryOnce(summariesDbPath, conversationId);
      return;
    } catch (error) {
      const retryDelayMs = SUMMARY_PURGE_RETRY_DELAYS_MS[attempt];
      if (retryDelayMs !== undefined && isSqliteBusyError(error)) {
        await delayAsync(retryDelayMs);
        continue;
      }
      logger.warnFile('[agy] Could not purge discarded conversation summary', error);
      return;
    }
  }
}

/** Remove a conversation's saved history: its CLI store database, artifacts, title and summary rows. */
export async function discardAgyConversation(profileDir: string, conversationId: string): Promise<void> {
  const id = conversationId.trim();
  if (!isSafeConversationId(id)) return;
  const store = join(profileDir, AGY_APP_DATA_DIR);
  const removals = await Promise.allSettled([
    ...['.db', '.db-wal', '.db-shm', '.db-journal', '.meta'].map((suffix) => rm(join(store, 'conversations', `${id}${suffix}`), { force: true })),
    rm(join(store, 'brain', id), { recursive: true, force: true }),
    rm(join(store, 'annotations', `${id}.pbtxt`), { force: true }),
  ]);
  await purgeAgyConversationSummary(store, id);
  const failures = removals.flatMap((result) => result.status === 'rejected' ? [result.reason] : []);
  if (failures.length > 0) throw new AggregateError(failures, 'Could not remove Antigravity conversation files');
}
