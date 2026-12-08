import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { createCliSourceLoader } from '../../../../packages/cli-common/cliSourceLoader.mjs';
import { buildSourceRuntimeBundle } from './build_source_runtime.mjs';

const repoDir = resolve(import.meta.dirname, '../../../..');

// Opt in on a native worker with the repository's installed artifact toolchain.
test('Workbench Connect and Run open an encoded SQLite path from both real CLI artifact layouts', {
  skip: process.env.HAPPIER_TEST_DATABASE_WORKBENCH_ARTIFACTS !== '1',
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-db-workbench-artifacts-'));
  const loader = await createCliSourceLoader('database-workbench-artifacts');
  try {
    const { createPluginTestkit, createTestResourceInvocationContext } = await loader.import('@happier-dev/plugin-sdk/testing', import.meta.url);
    const { databaseActionLocalIdV1 } = await loader.import('@happier-dev/plugin-sdk/actions', import.meta.url);
    const { DATABASE_TARGETS_CONNECT_ACTION_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1 } =
      await loader.import('@happier-dev/database-protocol', import.meta.url);
    const selectedFile = join(root, 'selected #%.sqlite');
    const sqlite = new DatabaseSync(selectedFile);
    try {
      sqlite.exec("CREATE TABLE sentinel (value TEXT); INSERT INTO sentinel VALUES ('artifact-worker')");
    } finally { sqlite.close(); }

    async function check(pluginDir) {
      const manifest = JSON.parse(await readFile(join(pluginDir, '.happier-plugin/plugin.json'), 'utf8'));
      const module = await import(pathToFileURL(join(pluginDir, manifest.entrypoints.daemon)).href);
      const saved = new Map();
      const unavailable = async () => { throw new Error('Fixture boundary is unused'); };
      const scopeStorage = {
        async get(key) { return saved.get(key) ?? null; },
        async set(key, value) { saved.set(key, value); },
        async delete(key) { saved.delete(key); },
        async list() { return { items: [...saved.keys()].map(key => ({ key })) }; },
        consistency() { return { kind: 'authoritativeSerializable' }; },
        async transaction(operation) { return await operation(scopeStorage); },
      };
      const kit = await createPluginTestkit({ manifest, module, services: {
        storage: { daemon: { ...scopeStorage, database: unavailable }, ephemeral: scopeStorage, daemonSession: scopeStorage },
        secrets: { async readSavedSecret() { return pathToFileURL(selectedFile).href; } },
        resources: createTestResourceInvocationContext().resources,
      } });
      try {
        const workspace = { serverId: 'server', workspaceId: 'workspace', machineId: 'machine', rootPath: root };
        const scope = { kind: 'worktree', accountId: 'account', installationId: 'installation', projectKey: 'project', workspace };
        const invocation = { requesterAccount: { accountId: scope.accountId }, chosenMachine: { machineId: workspace.machineId, installationId: scope.installationId },
          agentCaller: false, authority: 'present_user' };
        const selected = await kit.invokeAction(databaseActionLocalIdV1(DATABASE_TARGETS_CONNECT_ACTION_ID_V1),
          { scope, savedSecretRef: 'selected', label: 'Selected' }, invocation);
        assert.equal(selected.engine, 'sqlite');
        const result = await kit.invokeAction(databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1),
          { operation: 'statement.run', target: selected.target, mode: 'read', statement: { sql: 'SELECT value FROM sentinel', parameters: [] } }, invocation);
        assert.equal(result.ok, true, JSON.stringify(result));
        const [cell] = result.results[0].rows[0].cells;
        assert.equal(cell?.type, 'text');
        assert.equal(cell?.value, 'artifact-worker');
      } finally { await kit.dispose(); }
    }

    const daemon = join(root, 'daemon');
    // Stack's native guest branch calls buildCliBinaryArtifactPayload from
    // the same build. Let it choose this worker's target using its default.
    const built = await buildSourceRuntimeBundle({ repoDir, outputDir: daemon, component: 'daemon',
      env: { ...process.env, HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT: '' } });
    await check(join(daemon, 'packages/plugins/database-workbench'));
    console.info('Workbench retained daemon SQLite sentinel passed');

    assert.ok(built.guestPayload?.root, 'Stack did not build a native guest payload');
    await check(join(built.guestPayload.root, 'node_modules/@happier-dev/plugins-database-workbench'));
    console.info('Workbench native guest SQLite sentinel passed');
  } finally {
    await loader.unregister();
    await rm(root, { recursive: true, force: true });
  }
});
