import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1 } from '@happier-dev/protocol/machines/roles/machineRolesV1';

import { databaseWorkbenchPostgresComposeBootstrap } from '../process/databaseWorkbenchPostgres.ts';
import { serializePostgresPassfileEntry } from '../process/postgresPassfile.mjs';

const execute = promisify(execFile);
const imageDirectory = fileURLToPath(new URL('../../../../../apps/cli/src/deployments/testkit/telemetryApp/', import.meta.url));
const enabled = { events: true, metrics: true, exceptions: true, appLlmCost: false };
const disabled = { events: false, metrics: false, exceptions: false, appLlmCost: false };

export function hostedTelemetryPath(provider, action) {
    return `/${provider?.engine ?? 'postgresql'}/${action}`;
}

export const hostedKeyFlowEndpoint = hostedTelemetryPath(undefined, 'key-flow');
const railwayTelemetryApp = new URL('./fixtures/dbwHostedTelemetry/railway.cjs', import.meta.url);
const acceptsRailwayReader = address => /^[a-z0-9-]+\.proxy\.rlwy\.net$/u.test(address.hostname);

export const hostedTelemetryProviders = {
    'railway-postgresql': {
        engine: 'postgresql', label: 'Railway PostgreSQL', marker: 'dbw-qf-railway-1218-captured',
        browserException: 'RailwayPostgresArrivalUnavailable', app: railwayTelemetryApp, acceptsReader: acceptsRailwayReader,
    },
    'railway-mysql': {
        engine: 'mysql', label: 'Railway MySQL', marker: 'dbw-railway-1218-mysql',
        browserException: 'RailwayMySQLArrivalUnavailable', app: railwayTelemetryApp, acceptsReader: acceptsRailwayReader,
    },
    neon: {
        label: 'Neon', marker: 'neon-omitted-1214', browserException: 'NeonArrivalUnavailable1218',
        app: new URL('./fixtures/dbwHostedTelemetry/neon.cjs', import.meta.url),
        acceptsReader: address => address.hostname.endsWith('.neon.tech') && address.searchParams.get('sslmode') === 'verify-full',
    },
    supabase: {
        label: 'Supabase', marker: 'supabase-omitted-1214', browserException: 'SupabaseArrivalUnavailable1218',
        app: new URL('./fixtures/dbwHostedTelemetry/supabase.cjs', import.meta.url),
        acceptsReader: address => /^[a-z0-9-]+\.pooler\.supabase\.com$/u.test(address.hostname),
    },
};

export function acceptsHostedTelemetryReader(provider, databaseUrl) {
    if (!URL.canParse(databaseUrl)) return false;
    const address = new URL(databaseUrl);
    return address.protocol === `${provider.engine ?? 'postgresql'}:` && provider.acceptsReader(address);
}

async function docker(args) {
    try { return (await execute('docker', args)).stdout.trim(); }
    catch { throw new Error(`Docker fixture ${args[0]} failed`); }
}

/** Use the signed deployment and collector owners from the disposable Account. */
export async function withDatabaseWorkbenchTelemetryFixture(fixture, { label, hosted, report, sourceOwner, appLlmCost = false }, run) {
    const { accountId, action, cli, homeId, installationId, signed, recordSignedRetirementFailure } = fixture;
    const machine = { serverId: homeId, machineId: signed.machineId };
    const key = randomUUID();
    const image = `happier-dbw-telemetry:${key}`;
    const name = `DBW ${label} Telemetry ${key}`;
    const fixtureLabel = `happier.qa.fixture=${key}`;
    const accountWrite = { onMachine: false, change: true };
    const machineWrite = { change: true };
    const deploymentWrite = { change: true, wait: true };
    const address = environmentId => ({ serverId: homeId, environmentId });
    const containers = (...filters) => docker(['ps', '-aq', '--filter', `label=${fixtureLabel}`, ...filters]);
    const volumes = () => docker(['volume', 'ls', '-q', '--filter', `label=${fixtureLabel}`]);
    // signedResource names what the Account still owns when its signed removal did not settle.
    const retire = async (label, effect, signedResource) => {
        try { await effect(); report('telemetry fixture cleanup', { label, ok: true }); }
        catch (error) {
            report('telemetry fixture cleanup', { label, ok: false, kind: error.name });
            if (signedResource) recordSignedRetirementFailure?.(signedResource);
            process.exitCode = 1;
        }
    };

    let built = false;
    let sourceId;
    let environmentId;
    let assigned = false;
    const read = async () => {
        const { environment } = await action('deployments.environments.get', address(environmentId));
        assert.equal(environment.id, environmentId);
        assert.equal(environment.projectSourceId, sourceId);
        return environment;
    };
    const setCollector = async (collector, capabilities) => action('deployments.environments.telemetry.set', {
        ...address(environmentId), expectedRevision: (await read()).revision, collector, capabilities,
        ...(collector === null ? { confirmDelete: true } : {}),
    }, machineWrite);

    try {
        await docker(['build', '--tag', image, imageDirectory]);
        built = true;
        const owner = sourceOwner ?? { kind: 'account', accountId };
        const { source } = await action('projects.sources.create', { serverId: homeId, name, requestKey: key, owner }, accountWrite);
        assert.equal(source.name, name);
        assert.deepEqual(source.owner, owner);
        sourceId = source.id;

        const web = {
            image, labels: [fixtureLabel], pull_policy: 'never',
            environment: Object.fromEntries(['OTEL_EXPORTER_OTLP_ENDPOINT', 'OTEL_EXPORTER_OTLP_PROTOCOL',
                'OTEL_EXPORTER_OTLP_HEADERS', 'OTEL_SERVICE_NAME', 'OTEL_RESOURCE_ATTRIBUTES', 'OTEL_METRICS_EXPORTER'].map(key => [key, null])),
            healthcheck: { test: ['CMD', 'node', '-e', 'fetch("http://127.0.0.1:3000/health").then(r=>process.exit(r.ok?0:1),()=>process.exit(1))'] },
        };
        const services = { web };
        const document = { services };
        const publicFiles = [];
        // Credentials are Saved Secrets bound to runtime variables and mounted as Compose secret files:
        // never in the stored definition, launch arguments or a container environment.
        let runtimeSecrets;
        if (hosted) {
            web.command = ['node', '/app/qa.cjs'];
            web.volumes = [{ type: 'bind', source: './telemetry-qa.cjs', target: '/app/qa.cjs', read_only: true }];
            web.environment.DATABASE_URL_FILE = '/run/secrets/dbw-database-url';
            web.secrets = [{ source: 'databaseUrl', target: 'dbw-database-url', mode: 0o400 }];
            document.secrets = { databaseUrl: { environment: 'DATABASE_URL' } };
            publicFiles.push({ path: 'telemetry-qa.cjs', content: await readFile(hosted.app, 'utf8') });
            runtimeSecrets = { DATABASE_URL: hosted.databaseUrl };
        } else {
            const password = randomUUID();
            const bootstrap = await databaseWorkbenchPostgresComposeBootstrap();
            const login = { host: 'db', port: '5432', database: 'fixture', user: 'fixture' };
            web.environment.DATABASE_URL = `postgresql://${login.user}@${login.host}:${login.port}/${login.database}`;
            web.environment.PGPASSFILE = '/run/secrets/dbw-postgres-pgpass';
            web.secrets = [{ source: 'pgpass', target: 'dbw-postgres-pgpass', mode: 0o400 }];
            web.depends_on = { db: { condition: 'service_healthy' } };
            services.db = {
                image: 'postgres:17', pull_policy: 'never', labels: [fixtureLabel], entrypoint: bootstrap.entrypoint,
                volumes: ['fixture:/var/lib/postgresql/data',
                    { type: 'bind', source: `./${bootstrap.script.path}`, target: bootstrap.script.target, read_only: true }],
                environment: { POSTGRES_USER: login.user, POSTGRES_DB: login.database },
                secrets: [{ source: 'password', target: bootstrap.passwordSecretTarget, mode: 0o400 }],
                healthcheck: { test: ['CMD', 'pg_isready', '-h', '127.0.0.1', '-U', login.user, '-d', login.database] },
            };
            document.volumes = { fixture: { labels: [fixtureLabel] } };
            document.secrets = { password: { environment: 'DBW_POSTGRES_PASSWORD' }, pgpass: { environment: 'DBW_POSTGRES_PGPASS' } };
            publicFiles.push({ path: bootstrap.script.path, content: bootstrap.script.content });
            runtimeSecrets = { DBW_POSTGRES_PASSWORD: password,
                DBW_POSTGRES_PGPASS: serializePostgresPassfileEntry({ ...login, password }).trimEnd() };
        }
        const created = await action('deployments.environments.create', {
            serverId: homeId, projectSourceId: sourceId, name, requestKey: randomUUID(), protection: 'nonProduction', purpose: 'standard',
            deployerMode: 'managers', retainPreviousDeployments: 1, controllerMachineId: machine.machineId, buildMachineId: machine.machineId,
            firstTargetLink: { machines: [{ machineId: machine.machineId, installationId }] },
            definition: { from: 'compose', profiles: [], services: Object.keys(services), document: JSON.stringify(document), publicFiles },
        }, machineWrite);
        environmentId = created.environmentId;
        assert.ok(environmentId);

        const secretNames = Object.keys(runtimeSecrets).map(variable => [variable, `DBW ${label} ${variable} ${key}`]);
        for (const [variable, secretName] of secretNames) {
            // The value travels on stdin, never in launch arguments.
            await cli(`create ${variable} Saved Secret`, ['actions', 'invoke', 'secrets.create', '--name', secretName,
                '--server-id', signed.serverId, '--yes'], runtimeSecrets[variable] + '\n');
        }
        const { secrets } = await action('secrets.list', {}, { onMachine: false });
        await action('deployments.bindings.set', {
            ...address(environmentId), expectedRevision: (await read()).revision, remove: [],
            set: secretNames.map(([variable, secretName]) => {
                const secret = secrets.find(item => item.name === secretName);
                assert.ok(secret?.secretRef);
                return { purpose: 'variable', name: variable, phase: 'runtime',
                    source: { kind: 'secret', ref: secret.secretRef, resourceRevision: secret.resourceRevision ?? secret.updatedAt } };
            }),
        }, machineWrite);

        const roles = await action('machines.roles.get', machine);
        if (!roles.policy.active.includes(DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1)) await action('machines.roles.set', {
            ...machine, expectedPolicy: roles.policy, expectedMetadataVersion: roles.metadataVersion,
            policy: { active: [...roles.policy.active, DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1] },
        }, machineWrite);
        await setCollector({ machineId: machine.machineId }, { ...enabled, appLlmCost });
        assigned = true;
        const { runtimeTargetLinkId: targetLinkId } = await read();
        assert.ok(targetLinkId);
        const deployed = await action('deployments.deploy', {
            ...address(environmentId), targetLinkId, requestKey: randomUUID(),
        }, deploymentWrite);
        assert.equal(deployed.state ?? deployed.receipt?.state, 'succeeded');

        const container = hosted ? await containers() : await containers('--filter', 'label=com.docker.compose.service=web');
        assert.match(container, /^[0-9a-f]{12}$/u);
        const addresses = JSON.parse(await docker(['inspect', '--format', '{{json .NetworkSettings.Networks}}', container]));
        const ips = [...new Set(Object.values(addresses).map(network => network.IPAddress).filter(isIPv4))];
        assert.equal(ips.length, 1);
        const workload = `http://${ips[0]}:3000`;
        const qualification = await fetch(new URL(hosted ? hostedTelemetryPath(hosted, 'key-flow') : '/orders?captureLog=1', workload));
        assert.equal(qualification.status, 200);
        let initialTraceId;
        if (hosted) {
            const result = await qualification.json();
            assert.deepEqual(result.rows, [{ marker: hosted.marker }]);
            assert.equal(result.telemetry?.accepted, true);
            initialTraceId = result.telemetry.traceId;
        } else {
            await qualification.arrayBuffer();
            assert.equal((await fetch(new URL('/flush', workload))).status, 200);
        }
        report('workload and collector qualified', { label, sourceId, environmentId });
        await run({ sourceId, environmentId, workload, initialTraceId, container });
    } finally {
        if (assigned) await retire('collector', () => setCollector(null, disabled));
        if (environmentId) await retire('Environment', async () => {
            const current = await read();
            if (current.runtimeTargetLinkId) {
                const removed = await action('deployments.teardown', {
                    ...address(environmentId), requestKey: randomUUID(), reason: 'manual', removeEnvironment: true,
                }, deploymentWrite);
                assert.equal(removed.environmentRemoved, true);
            } else {
                const deleted = await action('deployments.environments.delete', {
                    ...address(environmentId), expectedRevision: current.revision, requestKey: randomUUID(), detachKeepRunning: false,
                }, machineWrite);
                assert.equal(deleted.environmentId, environmentId);
                assert.equal(deleted.detached, false);
            }
        }, `Environment ${environmentId}`);
        if (environmentId) await retire('workload containers', async () => assert.equal(await containers(), ''));
        if (!hosted && environmentId) await retire('disposable PostgreSQL volume', async () => {
            assert.equal(await containers(), '');
            const retained = (await volumes()).split('\n').filter(Boolean);
            assert.ok(retained.length <= 1);
            if (retained.length) await docker(['volume', 'rm', retained[0]]);
            assert.equal(await volumes(), '');
        });
        if (sourceId) await retire('Project Source', async () => {
            const current = await action('projects.sources.read', { serverId: homeId, sourceId }, { onMachine: false });
            assert.equal(current.source.id, sourceId);
            assert.equal(current.source.name, name);
            assert.equal(current.canManage, true);
            const deleted = await action('projects.sources.delete', { serverId: homeId, sourceId, expectedRevision: current.source.revision }, accountWrite);
            assert.equal(deleted.sourceId, sourceId);
        }, `Project Source ${sourceId}`);
        if (built) await retire('image', () => docker(['image', 'rm', image]));
    }
}
