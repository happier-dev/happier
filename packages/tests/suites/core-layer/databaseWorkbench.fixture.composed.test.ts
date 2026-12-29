import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import { DATABASE_PLUGIN_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1, databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { DatabaseTargetsListResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { MachineInstallationIdentityV1Schema } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';

import { startDatabaseWorkbenchFixture } from '../../src/testkit/databaseWorkbench';
import { fetchJson } from '../../src/testkit/http';
import { createRunDirs } from '../../src/testkit/runDir';

const run = createRunDirs({ runLabel: 'core' });

it('recognizes bundled engine addresses on a fresh Home and its first Machine', async () => {
  const fixture = await startDatabaseWorkbenchFixture({ testDir: run.testDir('database-workbench-fresh-account') });
  try {
    const account = await fixture.createAccount('fresh-owner');
    expect(await account.execute('machines.list', { serverId: fixture.serverId }))
      .toMatchObject({ ok: true, result: { items: [] } });
    expect(await fixture.postgres.sql('happier', 'SELECT count(*) FROM "ProjectSource"')).toBe('0');
    expect(await fixture.postgres.sql('happier', 'SELECT count(*) FROM "Machine"')).toBe('0');
    const authenticated = await fetchJson<unknown>(`${fixture.server.baseUrl}/v1/features/authenticated`, {
      headers: { Authorization: `Bearer ${account.credentials.token}` },
    });
    expect(authenticated.status).toBe(200);
    expect(authenticated.data).toMatchObject({ homeConnectionDescriptor: {
      homeServerIdentityId: fixture.serverId,
      endpoints: expect.arrayContaining([expect.objectContaining({ kind: 'https', url: fixture.server.baseUrl })]),
    } });

    await fixture.claimHomeOwner(account);
    const machine = await fixture.enrollDaemon(account);
    const worktree = machine.workspaceDir;
    await mkdir(join(worktree, '.happier'), { recursive: true });
    const addresses = {
      CLICKHOUSE_URL: 'clickhouse://example.test/analytics',
      BIGQUERY_URL: 'bigquery://fixture@example-project',
    };
    await writeFile(join(worktree, '.happier', 'project.json'), JSON.stringify({
      version: 1,
      environmentVariables: Object.keys(addresses).map(name => ({ name, kind: 'config' })),
    }));
    await writeFile(join(worktree, '.env.local'),
      Object.entries(addresses).map(([name, value]) => `${name}=${value}\n`).join(''), { mode: 0o600 });

    const cli = await account.actionsFromEnrolledCli(machine);
    const externalActionTarget = { kind: 'machine' as const, machineId: machine.target.machineId };
    const opened = await cli.executeReviewed('projects.open', {
      ...machine.target,
      source: { kind: 'folder', path: worktree },
      materialization: { kind: 'attach' },
    }, { externalActionTarget, presentUserConfirmation: { actionId: 'projects.open' } });
    if (!opened.ok) throw new Error(`Project Open refused (${opened.errorCode})`);
    const project = OpenProjectResultV1Schema.parse(opened.result);
    if (project.kind !== 'opened' || !project.facts?.projectKey) throw new Error('Project Open did not supply a workspace');
    const accountId = readAccountIdFromToken(account.credentials.token);
    if (!accountId) throw new Error('Expected the fresh Account identity');
    const { installationId } = MachineInstallationIdentityV1Schema.parse(
      JSON.parse(await readFile(join(machine.homeDir, 'installation-identity.json'), 'utf8')),
    );

    const action = { pluginId: DATABASE_PLUGIN_ID_V1, localId: databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1) };
    const result = await account.executeAsPerson('action.invoke', {
      action,
      input: { scope: { kind: 'worktree', accountId, installationId, projectKey: project.facts.projectKey, workspace: project.workspace } },
    }, { externalActionTarget }, { action, machineId: machine.target.machineId });
    if (!result.ok) throw new Error(`Workbench discovery refused (${result.errorCode})`);
    const discovered = DatabaseTargetsListResultV1Schema.parse(result.result);
    expect(discovered.targets).toEqual(expect.arrayContaining([
      expect.objectContaining({ engine: 'clickhouse', target: expect.objectContaining({
        source: { kind: 'env_file', path: '.env.local', variable: 'CLICKHOUSE_URL' },
      }) }),
      expect.objectContaining({ engine: 'bigquery', target: expect.objectContaining({
        source: { kind: 'env_file', path: '.env.local', variable: 'BIGQUERY_URL' },
      }) }),
    ]));
  } finally {
    await fixture.stop();
  }
}, 1_200_000);
