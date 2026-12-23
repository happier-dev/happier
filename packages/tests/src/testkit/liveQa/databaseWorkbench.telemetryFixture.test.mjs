import assert from 'node:assert/strict';
import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';

import { createDatabaseWorkbenchAccountFixture } from './databaseWorkbench.browserCliHarness.mjs';
import { hostedTelemetryProviders, withDatabaseWorkbenchTelemetryFixture } from './databaseWorkbench.telemetryFixture.mjs';

const accountId = 'disposable-account';
const environmentId = 'disposable-environment';
const sourceId = 'disposable-source';
const stop = new Error('stop before the workload');

async function isolateHost(t, { listExit = 0 } = {}) {
    const root = await mkdtemp(join(tmpdir(), 'dbw-telemetry-retirement-'));
    t.after(() => rm(root, { force: true, recursive: true }));
    const bin = join(root, 'bin');
    await mkdir(bin);
    // Docker is the host process boundary: every fixture call succeeds and lists nothing unless listing is refused.
    await writeFile(join(bin, 'docker'), `#!/bin/sh\n[ "$1" = ps ] && exit ${listExit}\nexit 0\n`);
    await chmod(join(bin, 'docker'), 0o755);
    for (const [key, value] of Object.entries({ PATH: bin + delimiter + process.env.PATH, HAPPIER_STACK_STORAGE_DIR: join(root, 'storage') })) {
        const previous = process.env[key];
        process.env[key] = value;
        t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
    }
    t.mock.method(console, 'error', () => {});
    const previousExitCode = process.exitCode;
    t.after(() => { process.exitCode = previousExitCode; });
}

/** Runs the fixture against signed Action results; returns the Account outcome after cleanup and the Saved Secrets it created. */
async function runFixture(t, results, host, { observe = () => {}, hosted } = {}) {
    await isolateHost(t, host);
    let sourceName;
    const created = [];
    // Saved Secret values travel on stdin, as in the signed CLI.
    const cli = async (_label, args, stdin) => {
        observe('cli', args);
        created.push({ name: args[args.indexOf('--name') + 1], value: stdin.trimEnd() });
    };
    const action = async (id, input) => {
        observe(id, input);
        if (id === 'secrets.list') return { secrets: created.map(({ name }, index) => ({ name, secretRef: `secret-${index}`, resourceRevision: 1 })) };
        if (id === 'deployments.bindings.set') return { ok: true };
        if (id === 'projects.sources.create') {
            sourceName = input.name;
            return { source: { id: sourceId, name: input.name, owner: input.owner } };
        }
        if (id === 'projects.sources.read') return { source: { id: sourceId, name: sourceName, revision: 1 }, canManage: true };
        if (id === 'deployments.environments.get') return { environment: { id: environmentId, projectSourceId: sourceId,
            revision: 1, runtimeTargetLinkId: 'disposable-link' } };
        if (!(id in results)) throw new Error(`unexpected ${id}`);
        return results[id]();
    };
    const account = await createDatabaseWorkbenchAccountFixture();
    const signer = join(account.cliHome, 'access.key');
    await writeFile(signer, 'disposable signer', { mode: 0o600 });
    await assert.rejects(withDatabaseWorkbenchTelemetryFixture({ ...account, accountId, action, cli,
        homeId: 'srv_disposable', installationId: 'installation', signed: { machineId: 'machine', serverId: 'srv_disposable' } },
    { label: 'Own', hosted, report: () => {} }, async () => {}), error => error === stop);
    let erasures = 0;
    const finished = await account.finish({ accountId, retireAccount: async () => { erasures += 1; } });
    const kept = await access(signer).then(() => true, () => false);
    return { outcome: { finished, erasures, failures: account.cleanupFailures, signer: kept ? await readFile(signer, 'utf8') : null }, created };
}

test('an unsettled Telemetry Environment removal keeps the Account and its signer', { skip: process.platform !== 'linux' }, async t => {
    const { outcome } = await runFixture(t, {
        'deployments.environments.create': () => ({ environmentId }),
        'machines.roles.get': () => { throw stop; },
        // Accepted but not settled: the Environment still exists.
        'deployments.teardown': () => ({ ok: true, environmentId, revision: 2, kind: 'pending', actionOperationId: 'operation' }),
        'projects.sources.delete': () => ({ sourceId }),
    });
    assert.deepEqual(outcome, { finished: false, erasures: 0, failures: [`retire disposable Environment ${environmentId}`],
        signer: 'disposable signer' });
});

test('a failed Project Source removal names the Source when no Environment was created', { skip: process.platform !== 'linux' }, async t => {
    const { outcome } = await runFixture(t, {
        'deployments.environments.create': () => { throw stop; },
        'projects.sources.delete': () => { throw new Error('Source delete refused'); },
    });
    assert.deepEqual(outcome, { finished: false, erasures: 0, failures: [`retire disposable Project Source ${sourceId}`],
        signer: 'disposable signer' });
});

test('a settled Environment removal still erases the Account when container discovery fails', { skip: process.platform !== 'linux' }, async t => {
    const { outcome } = await runFixture(t, {
        'deployments.environments.create': () => ({ environmentId }),
        'machines.roles.get': () => { throw stop; },
        'deployments.teardown': () => ({ ok: true, environmentId, revision: 2, deploymentId: 'deployment', deploymentRevision: 1,
            state: 'succeeded', environmentRemoved: true }),
        'projects.sources.delete': () => ({ sourceId }),
    }, { listExit: 1 });
    assert.deepEqual(outcome, { finished: true, erasures: 1, failures: [], signer: null });
});

/**
 * Resolves what each workload container receives as it would start: literal environment values, values a null or
 * `${VAR}` entry draws from the deploy-time variables (where bound Saved Secrets live), and mounted Compose secrets.
 */
function assertSecretsOnlyMounted(definition, bindings, values) {
    const bound = new Set(bindings.map(binding => binding.name));
    for (const [service, declaration] of Object.entries(definition.services)) {
        for (const [key, value] of Object.entries(declaration.environment ?? {})) {
            assert.ok(value !== null || !bound.has(key), `${service}.${key} resolves to a Saved Secret`);
            if (value === null) continue;
            assert.ok([...String(value).matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/gu)].every(([, name]) => !bound.has(name)),
                `${service}.${key} interpolates a Saved Secret`);
            assert.ok(values.every(secret => !String(value).includes(secret)), `${service}.${key} holds a secret value`);
        }
        for (const mount of declaration.secrets ?? []) {
            assert.equal(mount.mode, 0o400);
            assert.ok(bound.has(definition.secrets[mount.source].environment));
        }
    }
}

const deployedTeardown = () => ({ ok: true, environmentId, revision: 2, deploymentId: 'deployment', deploymentRevision: 1,
    state: 'succeeded', environmentRemoved: true });

/** Records every launch argument, Action input, the stored Compose document and the runtime bindings. */
function recordLaunches() {
    const launched = [];
    const recorded = { launched };
    return { recorded, observe: (id, input) => {
        if (id === 'cli') launched.push(...input);
        else launched.push(JSON.stringify(input));
        if (id === 'deployments.environments.create') recorded.definition = JSON.parse(input.definition.document);
        if (id === 'deployments.bindings.set') recorded.bindings = input.set;
    } };
}

test('the hosted reader URL reaches the workload only as a mounted Saved Secret', { skip: process.platform !== 'linux' }, async t => {
    const databaseUrl = 'postgresql://reader:synthetic-reader-password@ep-fixture.neon.tech/fixture?sslmode=verify-full';
    const { recorded, observe } = recordLaunches();
    const { created } = await runFixture(t, {
        'deployments.environments.create': () => ({ environmentId }),
        'machines.roles.get': () => { throw stop; },
        'deployments.teardown': deployedTeardown,
        'projects.sources.delete': () => ({ sourceId }),
    }, undefined, { observe, hosted: { ...hostedTelemetryProviders.neon, databaseUrl } });
    assert.deepEqual(created.map(({ value }) => value), [databaseUrl]);
    assert.ok(recorded.launched.every(argument => !argument.includes('synthetic-reader-password')));
    assertSecretsOnlyMounted(recorded.definition, recorded.bindings, [databaseUrl, 'synthetic-reader-password']);
    const web = recorded.definition.services.web;
    assert.equal(web.environment.DATABASE_URL_FILE, `/run/secrets/${web.secrets[0].target}`);
});

test('the own-server PostgreSQL login reaches the deployment only through Saved Secrets', { skip: process.platform !== 'linux' }, async t => {
    const { recorded, observe } = recordLaunches();
    const { created } = await runFixture(t, {
        'deployments.environments.create': () => ({ environmentId }),
        'machines.roles.get': () => { throw stop; },
        'deployments.teardown': deployedTeardown,
        'projects.sources.delete': () => ({ sourceId }),
    }, undefined, { observe });
    // Read through the PostgreSQL testkit owner at use so an older tree fails this assertion instead of the module load.
    const { databaseWorkbenchPostgresComposeBootstrap } = await import('../process/databaseWorkbenchPostgres.ts');
    assert.equal(typeof databaseWorkbenchPostgresComposeBootstrap, 'function', 'the own-server bootstrap comes from the PostgreSQL testkit owner');
    const bootstrap = await databaseWorkbenchPostgresComposeBootstrap();
    const values = created.map(({ value }) => value);
    assert.equal(values.length, 2);
    for (const value of values) {
        assert.ok(value);
        assert.ok(recorded.launched.every(argument => !argument.includes(value)));
    }
    assertSecretsOnlyMounted(recorded.definition, recorded.bindings, values);
    const { db, web } = recorded.definition.services;
    assert.deepEqual(db.entrypoint, bootstrap.entrypoint);
    assert.equal(db.secrets[0].target, bootstrap.passwordSecretTarget);
    assert.equal(web.environment.PGPASSFILE, `/run/secrets/${web.secrets[0].target}`);
});
