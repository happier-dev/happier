import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

import { sanitizeDockerEnv } from '../../../scripts/extended-db-docker.plan.mjs';
import { prepareDatabaseWorkbenchPostgresService, startDatabaseWorkbenchPostgres } from './databaseWorkbenchPostgres.ts';

const exec = promisify(execFile);
const docker = args => exec('docker', args, { env: sanitizeDockerEnv(process.env) });

async function assertCredentialFreeBootstrap(container, address) {
    const password = decodeURIComponent(new URL(address).password);
    assert(password, 'Fixture requires a synthetic password');
    const configured = await docker(['inspect', '--format', '{{json .Config.Env}}', container]);
    const configuredEnv = JSON.parse(configured.stdout);
    assert(Array.isArray(configuredEnv), 'Expected the test container environment');
    assert(!configuredEnv.includes(`POSTGRES_PASSWORD=${password}`), 'Docker config must not contain the bootstrap password assignment');
    const environment = await docker(['exec', '--user', 'postgres', container, 'cat', '/proc/1/environ']);
    assert(!environment.stdout.split('\0').some(entry => entry.startsWith('POSTGRES_PASSWORD=')),
        'The running PostgreSQL process must not inherit its startup password');
    const argv = await docker(['exec', '--user', 'postgres', container, 'cat', '/proc/1/cmdline']);
    const config = await docker(['inspect', '--format', '{{json .Config}}', container]);
    const logs = await docker(['logs', container]);
    for (const [channel, output] of [
        ['argv', argv.stdout], ['process environment', environment.stdout], ['Docker config', config.stdout],
        ['stdout', logs.stdout], ['stderr', logs.stderr],
    ]) {
        assert(!output.includes(password), `The fixture password must not appear in ${channel}`);
    }
}

test('direct Docker PostgreSQL does not retain its startup password after native initialization', async () => {
    const fixture = await startDatabaseWorkbenchPostgres();
    try {
        assert.equal(await fixture.sql('dbw_selected', 'SELECT target FROM sentinel'), 'dbw_selected');
        await assertCredentialFreeBootstrap(fixture.containerId, fixture.selectedDatabaseUrl);
    } finally {
        await fixture.stop();
    }
});

test('Compose PostgreSQL bootstraps the same protected way and retains the preload and seed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dbw-postgres-bootstrap-'));
    try {
        const fixture = await prepareDatabaseWorkbenchPostgresService(root);
        try {
            await docker(['compose', '--file', join(root, 'compose.yaml'), 'up', '--detach']);
            await fixture.ready();
            assert.equal(await fixture.sql('SELECT target FROM sentinel'), fixture.database);
            assert.equal(await fixture.sql('SHOW shared_preload_libraries'), 'pg_stat_statements');
            await assertCredentialFreeBootstrap(fixture.containerName, fixture.databaseUrl);
        } finally {
            await fixture.cleanup();
        }
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
