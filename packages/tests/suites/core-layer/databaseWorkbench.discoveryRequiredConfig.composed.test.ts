import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import { DATABASE_TARGETS_LIST_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { DatabaseTargetsListResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { startDatabaseWorkbenchInsightsFixture } from '../../src/testkit/databaseWorkbench';
import { createRunDirs } from '../../src/testkit/runDir';

const run = createRunDirs({ runLabel: 'dbw-discovery-required-config' });

it('shows dotenv discovery evidence even when a required launch binding is absent', async () => {
  const fixture = await startDatabaseWorkbenchInsightsFixture({ testDir: run.testDir('required-config') });
  try {
    const dotenv = join(fixture.machine.workspaceDir, '.env.local');
    const database = (await readFile(dotenv, 'utf8')).split('\n')
      .find(line => line.startsWith('DATABASE_URL='));
    if (!database) throw new Error('Expected the discovery fixture database binding');
    const list = async (include?: 'dotenvDiscovery') => {
      const result = await fixture.executeDatabaseAsPerson(DATABASE_TARGETS_LIST_ACTION_ID_V1, { scope: fixture.scope, ...(include ? { include } : {}) });
      if (!result.ok) throw new Error(`Signed dotenv discovery refused (${result.errorCode})`);
      return DatabaseTargetsListResultV1Schema.parse(result.result);
    };
    await rm(dotenv);
    expect(await list()).toEqual({ targets: [], completeness: { complete: true } });
    expect(await list('dotenvDiscovery')).toEqual({ targets: [], completeness: { complete: true },
      dotenvDiscovery: { kind: 'checked', missingFiles: ['.env', '.env.development', '.env.local', '.env.development.local'] } });

    await writeFile(dotenv, '# No declared launch bindings are set\n', { mode: 0o600 });
    expect(await list('dotenvDiscovery')).toEqual({ targets: [], completeness: { complete: true }, dotenvFilesRead: ['.env.local'],
      dotenvDiscovery: { kind: 'checked', missingFiles: ['.env', '.env.development', '.env.development.local'] } });

    await writeFile(dotenv, `${database}\n`);
    expect(await list()).toMatchObject({
      completeness: { complete: true },
      dotenvFilesRead: ['.env.local'],
      targets: [expect.objectContaining({ target: fixture.targets.selected })],
    });
  } finally {
    await fixture.stop();
  }
});
