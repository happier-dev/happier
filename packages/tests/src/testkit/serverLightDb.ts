import { DatabaseSync } from 'node:sqlite';

/** Reads the database file of a test Home beside its running server. */
export function queryServerLightDb(dbPath: string, sql: string): Array<Record<string, unknown>> {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare(sql).all().map(row => ({ ...row }));
  } finally {
    db.close();
  }
}
