import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { StartedServer } from './process/serverLight';
import { waitFor } from './timing';

/** Drain accepted writes from the disposable SQLite Home before asserting on its counted snapshot. */
export async function waitForFixtureUsageCount(server: Pick<StartedServer, 'dataDir'>): Promise<void> {
  const db = new DatabaseSync(join(server.dataDir, 'happier-server-light.sqlite'), { readOnly: true });
  try {
    const pending = db.prepare('SELECT 1 FROM UsageCountedConversation WHERE written > counted LIMIT 1');
    await waitFor(() => pending.get() === undefined, { context: 'fixture Home usage counter' });
  } finally {
    db.close();
  }
}
