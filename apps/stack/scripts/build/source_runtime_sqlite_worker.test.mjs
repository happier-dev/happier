import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

import { PLUGIN_WORKER_LAYOUTS, runFromSplitCliLayout } from './source_runtime_plugin_worker.testkit.mjs';

for (const layout of PLUGIN_WORKER_LAYOUTS) {
  test(`opens SQLite from the ${layout} split layout`, () => runFromSplitCliLayout({
    layout, plugin: 'database-workbench', source: 'src/connection.ts', exportName: 'openDatabaseConnection',
  }, async ({ openDatabaseConnection }, root) => {
    const file = join(root, 'selected #%.sqlite');
    const db = process.versions.bun
      ? new (await import('bun:sqlite')).Database(file)
      : new (await import('node:sqlite')).DatabaseSync(file);
    db.exec('CREATE TABLE sentinel (value TEXT); INSERT INTO sentinel VALUES (\'split-worker\');');
    db.close();
    const connectionString = `sqlite:${pathToFileURL(file).href.slice('file:'.length)}`;
    const connection = await openDatabaseConnection({ connectionString, access: 'read',
      databaseEngines: { list: () => [], mayUseComputerFiles: async () => true } });
    try {
      const result = await connection.execute({
        operation: 'statement.run', mode: 'read',
        target: {
          kind: 'worktree', accountId: 'account', installationId: 'installation', projectKey: 'project',
          workspace: { serverId: 'server', workspaceId: 'workspace', machineId: 'machine', rootPath: root },
          source: { kind: 'sqlite_file', path: 'selected #%.sqlite' },
        },
        statement: { sql: 'SELECT value FROM sentinel', parameters: [] },
      });
      assert.equal(result.ok, true);
      assert.match(JSON.stringify(result), /split-worker/);
    } finally {
      await connection.close();
    }
  }));
}
