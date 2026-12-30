import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { packPluginForPublication } from '../../../../../scripts/pipeline/npm/pack-plugin-for-publication.mjs';
import { runManagedChildCommand } from '../../../../../scripts/testing/process/managedChildLifecycle.mjs';

const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url));
const pluginRoot = join(repoRoot, 'packages', 'plugins', 'database-duckdb');

async function openPackedDatabase(installedRoot, daemonEntrypoint, databasePath) {
    const native = createRequire(join(installedRoot, 'package.json'))('@duckdb/node-api');
    const instance = await native.DuckDBInstance.create(databasePath);
    try {
        const seed = await instance.connect();
        try {
            await seed.run('CREATE TABLE sample AS SELECT 42::INTEGER AS value');
        } finally {
            seed.closeSync();
        }
    } finally {
        instance.closeSync();
    }

    const { activate } = await import(pathToFileURL(join(installedRoot, daemonEntrypoint)).href);
    let engine;
    await activate({ databaseEngines: { register(id, implementation) {
        assert.equal(id, 'duckdb');
        engine = implementation;
    } } });
    assert.ok(engine, 'The installed daemon entry must register the DuckDB engine');
    const connection = await engine.open({
        connectionString: pathToFileURL(databasePath).href.replace(/^file:/, 'duckdb:'),
        access: 'read',
    });
    try {
        const query = sql => engine.execute(connection, {
            operation: 'statement.run', mode: 'read', demand: { rows: 1 },
            target: { kind: 'connection', ownerAccountId: 'owner', connectionId: 'sample' },
            statement: { sql, parameters: [] },
        });
        const read = await query('SELECT value FROM sample');
        assert.equal(read.ok, true, JSON.stringify(read));
        assert.deepEqual(read.results[0].rows[0].cells, [{ type: 'integer', value: '42' }]);

        const invalid = await query('SELECT absent_column FROM sample');
        assert.equal(invalid.ok, false, JSON.stringify(invalid));
        assert.equal(invalid.code, 'database_engine_error');
        assert.equal(invalid.cause?.code, 'duckdb_query_failed');
    } finally {
        await engine.close(connection);
    }
}

async function installAndQuery(root) {
    const happyHomeDir = process.env.HAPPIER_HOME_DIR;
    await mkdir(happyHomeDir);
    const { version } = JSON.parse(await readFile(join(pluginRoot, 'package.json'), 'utf8'));
    const packed = await packPluginForPublication({
        repoRoot, pluginRoot, version, tarball: join(root, 'duckdb.tgz'), happyHomeDir,
    });
    assert.equal(packed.pluginId, 'happier.database.duckdb');

    const { createPluginRegistryStateStore } = await import('../store/registry/currentState.ts');
    const store = createPluginRegistryStateStore({ happyHomeDir });
    const installedRoot = (await store.read()).plugins[packed.pluginId]?.install.installedPath;
    assert.ok(installedRoot, 'Expected the adopted plugin generation');
    const duckDbModules = join(installedRoot, 'node_modules', '@duckdb');
    const bindings = (await readdir(duckDbModules)).filter(name => name.startsWith('node-bindings-'));
    assert.equal(bindings.length, 1, JSON.stringify(bindings));
    const platform = process.platform + '-' + process.arch;
    const expected = process.platform === 'linux' ? [platform, platform + '-musl'] : [platform];
    assert.ok(expected.some(target => bindings[0] === 'node-bindings-' + target), JSON.stringify(bindings));
    assert.ok((await stat(join(duckDbModules, bindings[0], 'duckdb.node'))).isFile());
    await openPackedDatabase(installedRoot, packed.manifest.entrypoints.daemon, join(root, 'sample.duckdb'));
    return bindings[0];
}

if (process.argv[2]) {
    const binding = await installAndQuery(process.argv[2]);
    console.log(`DuckDB packed npm install on ${process.platform} ${process.arch}: ${binding}, read 42, invalid SQL returned duckdb_query_failed`);
} else {
    // Windows releases the loaded addon and its DLL when this child exits.
    const root = await mkdtemp(join(tmpdir(), 'happier-duckdb-smoke-'));
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => rm(root, { recursive: true, force: true }));
    const result = await runManagedChildCommand({
        command: process.execPath,
        args: [...process.execArgv, fileURLToPath(import.meta.url), root],
        spawnOptions: { env: { ...process.env, HAPPIER_HOME_DIR: join(root, 'home') }, stdio: 'inherit' },
    });
    if (!result.ok) throw result.error;
    assert.equal(result.code, 0, `DuckDB install smoke exited with ${result.signal ?? result.code}`);
}
