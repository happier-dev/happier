import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';
import { openSqliteDatabaseSync } from '@/utils/sqlite/sqliteSync';
import { discardAgyConversation } from './agyConversationStore';

function createSummaryDb(dbPath: string): void {
  const db = openSqliteDatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT,
        preview TEXT
      );
      CREATE VIRTUAL TABLE conversations_fts USING fts5(
        conversation_id UNINDEXED,
        title,
        workspace,
        project,
        user_body,
        agent_body
      );
      CREATE TABLE conversation_parents (
        conversation_id TEXT PRIMARY KEY,
        parent_id TEXT
      );
    `);
    db.prepare('INSERT INTO conversation_summaries (conversation_id, title, preview) VALUES (?, ?, ?)').run(
      'target-conv',
      'Target',
      'EPHEMERAL_SECRET_TOKEN',
    );
    db.prepare('INSERT INTO conversation_summaries (conversation_id, title, preview) VALUES (?, ?, ?)').run(
      'keep-conv',
      'Keep',
      'KEEP_ME_TOKEN',
    );
    db.prepare('INSERT INTO conversations_fts (conversation_id, title, workspace, project, user_body, agent_body) VALUES (?, ?, ?, ?, ?, ?)').run(
      'target-conv',
      'Target',
      '/tmp',
      'demo',
      'EPHEMERAL_SECRET_TOKEN',
      'response',
    );
    db.prepare('INSERT INTO conversations_fts (conversation_id, title, workspace, project, user_body, agent_body) VALUES (?, ?, ?, ?, ?, ?)').run(
      'keep-conv',
      'Keep',
      '/tmp',
      'demo',
      'KEEP_ME_TOKEN',
      'response',
    );
    db.prepare('INSERT INTO conversation_parents (conversation_id, parent_id) VALUES (?, ?)').run('target-conv', 'parent-a');
    db.prepare('INSERT INTO conversation_parents (conversation_id, parent_id) VALUES (?, ?)').run('child-of-target', 'target-conv');
    db.prepare('INSERT INTO conversation_parents (conversation_id, parent_id) VALUES (?, ?)').run('keep-conv', 'parent-b');
  } finally {
    db.close();
  }
}

async function seedConversationFiles(store: string, id: string): Promise<void> {
  await mkdir(join(store, 'conversations'), { recursive: true });
  await mkdir(join(store, 'brain', id), { recursive: true });
  await mkdir(join(store, 'annotations'), { recursive: true });
  await writeFile(join(store, 'conversations', `${id}.db`), 'db');
  await writeFile(join(store, 'conversations', `${id}.db-wal`), 'wal');
  await writeFile(join(store, 'brain', id, 'implementation_plan.md'), 'plan');
  await writeFile(join(store, 'annotations', `${id}.pbtxt`), 'title');
}

describe('discardAgyConversation', () => {
  it('deletes conversation files and purges target rows from all summary tables while leaving bystanders intact', async () => {
    await withTempDir('agy-discard-db-', async (profileDir) => {
      const store = join(profileDir, 'antigravity-cli');
      await seedConversationFiles(store, 'target-conv');
      await seedConversationFiles(store, 'keep-conv');
      const dbPath = join(store, 'conversation_summaries.db');
      createSummaryDb(dbPath);

      await discardAgyConversation(profileDir, 'target-conv');

      expect(existsSync(join(store, 'conversations', 'target-conv.db'))).toBe(false);
      expect(existsSync(join(store, 'conversations', 'target-conv.db-wal'))).toBe(false);
      expect(existsSync(join(store, 'brain', 'target-conv'))).toBe(false);
      expect(existsSync(join(store, 'annotations', 'target-conv.pbtxt'))).toBe(false);
      expect(existsSync(join(store, 'conversations', 'keep-conv.db'))).toBe(true);

      const db = openSqliteDatabaseSync(dbPath, { readOnly: true });
      try {
        expect(db.prepare('SELECT conversation_id FROM conversation_summaries').all()).toEqual([{ conversation_id: 'keep-conv' }]);
        expect(db.prepare("SELECT conversation_id FROM conversations_fts WHERE conversations_fts MATCH 'EPHEMERAL_SECRET_TOKEN'").all()).toEqual([]);
        expect(db.prepare("SELECT conversation_id FROM conversations_fts WHERE conversations_fts MATCH 'KEEP_ME_TOKEN'").all()).toEqual([{ conversation_id: 'keep-conv' }]);
        expect(db.prepare('SELECT conversation_id FROM conversation_parents').all()).toEqual([{ conversation_id: 'keep-conv' }]);
      } finally {
        db.close();
      }
    });
  });

  it('purges the summary even when a conversation file cannot be removed', async () => {
    await withTempDir('agy-discard-failed-file-', async (profileDir) => {
      const store = join(profileDir, 'antigravity-cli');
      await seedConversationFiles(store, 'target-conv');
      await mkdir(join(store, 'conversations', 'target-conv.meta'));
      const dbPath = join(store, 'conversation_summaries.db');
      createSummaryDb(dbPath);

      await expect(discardAgyConversation(profileDir, 'target-conv')).rejects.toThrow();

      const db = openSqliteDatabaseSync(dbPath, { readOnly: true });
      try {
        expect(db.prepare('SELECT conversation_id FROM conversation_summaries').all()).toEqual([{ conversation_id: 'keep-conv' }]);
      } finally {
        db.close();
      }
    });
  });

  it('does not create conversation_summaries.db when absent', async () => {
    await withTempDir('agy-discard-missing-db-', async (profileDir) => {
      const store = join(profileDir, 'antigravity-cli');
      await seedConversationFiles(store, 'target-conv');

      await discardAgyConversation(profileDir, 'target-conv');

      expect(existsSync(join(store, 'conversations', 'target-conv.db'))).toBe(false);
      expect(existsSync(join(store, 'conversation_summaries.db'))).toBe(false);
    });
  });

  it('tolerates a corrupt summary database while still deleting conversation files', async () => {
    await withTempDir('agy-discard-corrupt-db-', async (profileDir) => {
      const store = join(profileDir, 'antigravity-cli');
      await seedConversationFiles(store, 'target-conv');
      const dbPath = join(store, 'conversation_summaries.db');
      await writeFile(dbPath, 'not a sqlite database');

      await expect(discardAgyConversation(profileDir, 'target-conv')).resolves.toBeUndefined();
      expect(existsSync(join(store, 'conversations', 'target-conv.db'))).toBe(false);
      expect(await readFile(dbPath, 'utf8')).toBe('not a sqlite database');
    });
  });

  it('handles partial and empty summary schemas without failing', async () => {
    await withTempDir('agy-discard-partial-db-', async (profileDir) => {
      const store = join(profileDir, 'antigravity-cli');
      await seedConversationFiles(store, 'target-conv');
      const dbPath = join(store, 'conversation_summaries.db');

      // Only conversation_summaries table exists (no conversations_fts or conversation_parents).
      const partial = openSqliteDatabaseSync(dbPath);
      try {
        partial.exec('CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT);');
        partial.prepare('INSERT INTO conversation_summaries (conversation_id, title) VALUES (?, ?)').run('target-conv', 'T');
        partial.prepare('INSERT INTO conversation_summaries (conversation_id, title) VALUES (?, ?)').run('keep-conv', 'K');
      } finally {
        partial.close();
      }

      await discardAgyConversation(profileDir, 'target-conv');
      const verify = openSqliteDatabaseSync(dbPath, { readOnly: true });
      try {
        expect(verify.prepare('SELECT conversation_id FROM conversation_summaries').all()).toEqual([{ conversation_id: 'keep-conv' }]);
      } finally {
        verify.close();
      }

      // Empty database with zero matching tables.
      const emptyDb = openSqliteDatabaseSync(dbPath);
      try {
        emptyDb.exec('DROP TABLE conversation_summaries;');
      } finally {
        emptyDb.close();
      }
      await expect(discardAgyConversation(profileDir, 'keep-conv')).resolves.toBeUndefined();
    });
  });

  it('retries asynchronously when conversation_summaries.db is temporarily locked by another writer', async () => {
    await withTempDir('agy-discard-busy-db-', async (profileDir) => {
      const store = join(profileDir, 'antigravity-cli');
      await seedConversationFiles(store, 'target-conv');
      const dbPath = join(store, 'conversation_summaries.db');
      createSummaryDb(dbPath);

      const locker = openSqliteDatabaseSync(dbPath);
      locker.exec('BEGIN EXCLUSIVE;');
      const releaseTimer = setTimeout(() => {
        try {
          locker.exec('COMMIT;');
        } finally {
          locker.close();
        }
      }, 220);

      try {
        await discardAgyConversation(profileDir, 'target-conv');
      } finally {
        clearTimeout(releaseTimer);
        try {
          locker.close();
        } catch {
          // already closed by timer
        }
      }

      const verify = openSqliteDatabaseSync(dbPath, { readOnly: true });
      try {
        expect(verify.prepare('SELECT conversation_id FROM conversation_summaries').all()).toEqual([{ conversation_id: 'keep-conv' }]);
        expect(verify.prepare("SELECT conversation_id FROM conversations_fts WHERE conversations_fts MATCH 'EPHEMERAL_SECRET_TOKEN'").all()).toEqual([]);
      } finally {
        verify.close();
      }
    });
  });
});
