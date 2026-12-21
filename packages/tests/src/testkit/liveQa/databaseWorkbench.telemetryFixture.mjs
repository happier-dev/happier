import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1 } from '@happier-dev/protocol/machines/roles/machineRolesV1';

const execute = promisify(execFile);
const imageDirectory = fileURLToPath(new URL('../../../../../apps/cli/src/deployments/testkit/telemetryApp/', import.meta.url));
const enabled = { events: true, metrics: true, exceptions: true, appLlmCost: false };
const disabled = { events: false, metrics: false, exceptions: false, appLlmCost: false };

export const hostedKeyFlowEndpoint = '/postgresql/key-flow';
export const hostedTelemetryProviders = {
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
    return address.protocol === 'postgresql:' && provider.acceptsReader(address);
}

async function docker(args) {
    try { return (await execute('docker', args)).stdout.trim(); }
    catch { throw new Error(`Docker fixture ${args[0]} failed`); }
}

/** Use the signed deployment and collector owners from the disposable Account. */
export async function withDatabaseWorkbenchTelemetryFixture(fixture, { label, hosted, report, sourceOwner }, run) {
    const { accountId, action, cli, homeId, installationId, signed } = fixture;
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
    const retire = async (label, effect) => {
        try { await effect(); report('telemetry fixture cleanup', { label, ok: true }); }
        catch (error) {
            report('telemetry fixture cleanup', { label, ok: false, kind: error.name });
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
            environment: Object.fromEntries(['DATABASE_URL', 'OTEL_EXPORTER_OTLP_ENDPOINT', 'OTEL_EXPORTER_OTLP_PROTOCOL',
                'OTEL_EXPORTER_OTLP_HEADERS', 'OTEL_SERVICE_NAME', 'OTEL_RESOURCE_ATTRIBUTES', 'OTEL_METRICS_EXPORTER'].map(key => [key, null])),
            healthcheck: { test: ['CMD', 'node', '-e', 'fetch("http://127.0.0.1:3000/health").then(r=>process.exit(r.ok?0:1),()=>process.exit(1))'] },
        };
        const services = { web };
        const document = { services };
        const publicFiles = [];
        if (hosted) {
            web.command = ['node', '/app/qa.cjs'];
            web.volumes = [{ type: 'bind', source: './telemetry-qa.cjs', target: '/app/qa.cjs', read_only: true }];
            publicFiles.push({ path: 'telemetry-qa.cjs', content: await readFile(hosted.app, 'utf8') });
        } else {
            const password = randomUUID();
            web.environment.DATABASE_URL = `postgresql://fixture:${password}@db:5432/fixture`;
            web.depends_on = { db: { condition: 'service_healthy' } };
            services.db = {
                image: 'postgres:17', pull_policy: 'never', labels: [fixtureLabel],
                volumes: ['fixture:/var/lib/postgresql/data'],
                environment: { POSTGRES_USER: 'fixture', POSTGRES_PASSWORD: password, POSTGRES_DB: 'fixture' },
                healthcheck: { test: ['CMD', 'pg_isready', '-h', '127.0.0.1', '-U', 'fixture', '-d', 'fixture'] },
            };
            document.volumes = { fixture: { labels: [fixtureLabel] } };
        }
        const created = await action('deployments.environments.create', {
            serverId: homeId, projectSourceId: sourceId, name, requestKey: randomUUID(), protection: 'nonProduction', purpose: 'standard',
            deployerMode: 'managers', retainPreviousDeployments: 1, controllerMachineId: machine.machineId, buildMachineId: machine.machineId,
            firstTargetLink: { machines: [{ machineId: machine.machineId, installationId }] },
            definition: { from: 'compose', profiles: [], services: Object.keys(services), document: JSON.stringify(document), publicFiles },
        }, machineWrite);
        environmentId = created.environmentId;
        assert.ok(environmentId);

        if (hosted) {
            const secretName = `DBW ${label} reader ${key}`;
            await cli('create reader Saved Secret', ['actions', 'invoke', 'secrets.create', '--name', secretName,
                '--server-id', signed.serverId, '--yes'], hosted.databaseUrl + '\n');
            const { secrets } = await action('secrets.list', {}, { onMachine: false });
            const secret = secrets.find(item => item.name === secretName);
            assert.ok(secret?.secretRef);
            await action('deployments.bindings.set', {
                ...address(environmentId), expectedRevision: (await read()).revision, remove: [], set: [{
                    purpose: 'variable', name: 'DATABASE_URL', phase: 'runtime',
                    source: { kind: 'secret', ref: secret.secretRef, resourceRevision: secret.resourceRevision ?? secret.updatedAt },
                }],
            }, machineWrite);
        }

        const roles = await action('machines.roles.get', machine);
        if (!roles.policy.active.includes(DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1)) await action('machines.roles.set', {
            ...machine, expectedPolicy: roles.policy, expectedMetadataVersion: roles.metadataVersion,
            policy: { active: [...roles.policy.active, DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1] },
        }, machineWrite);
        await setCollector({ machineId: machine.machineId }, enabled);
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
        const qualification = await fetch(new URL(hosted ? hostedKeyFlowEndpoint : '/orders?captureLog=1', workload));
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
        await run({ sourceId, environmentId, workload, initialTraceId });
    } finally {
        if (assigned) await retire('collector', () => setCollector(null, disabled));
        if (environmentId) await retire('Environment and workload', async () => {
            const current = await read();
            if (current.runtimeTargetLinkId) {
                await action('deployments.teardown', {
                    ...address(environmentId), requestKey: randomUUID(), reason: 'manual', removeEnvironment: true,
                }, deploymentWrite);
            } else {
                await action('deployments.environments.delete', {
                    ...address(environmentId), expectedRevision: current.revision, requestKey: randomUUID(), detachKeepRunning: false,
                }, machineWrite);
            }
            assert.equal(await containers(), '');
        });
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
            await action('projects.sources.delete', { serverId: homeId, sourceId, expectedRevision: current.source.revision }, accountWrite);
        });
        if (built) await retire('image', () => docker(['image', 'rm', image]));
    }
}
