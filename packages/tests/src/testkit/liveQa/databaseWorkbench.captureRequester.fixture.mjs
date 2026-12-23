import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1, DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1 } from '@happier-dev/protocol/machines/roles/machineRolesV1';

import { resolveOwnServerDeploymentEnvironmentInstanceIdForHost } from '../../../../../apps/cli/src/deployments/targets/ownServer/paths.ts';
import { resolveEnvironmentComposeProjectName } from '../../../../../apps/cli/src/workspaces/projectSetup/projectNativeResolution.ts';
import { waitFor } from '../timing.ts';
import { retireDatabaseWorkbenchEnvironment } from './databaseWorkbench.browserCliHarness.mjs';

const exec = promisify(execFile);
const application = fileURLToPath(new URL('../../../../../apps/cli/src/deployments/testkit/telemetryApp/', import.meta.url));

export async function withRequesterCaptureEnvironments(fixture, run) {
    const { accountId, homeId, installationId, signed } = fixture;
    const machine = { serverId: homeId, machineId: signed.machineId };
    const effect = async (id, input, options = {}) => {
        const response = await fixture.action(id, input, options);
        return response?.liveExecution?.result ?? response?.execution?.result ?? response?.value ?? response?.result ?? response;
    };
    const change = (id, input, options) => effect(id, input, { change: true, ...options });
    const suffix = randomUUID();
    const image = 'happier-dbw-qa-capture:' + suffix;
    const labels = { 'happier.qa.fixture': suffix };
    const password = randomUUID();
    const collectorVariables = Object.fromEntries([
        'OTEL_SERVICE_NAME', 'OTEL_EXPORTER_OTLP_ENDPOINT', 'OTEL_EXPORTER_OTLP_PROTOCOL',
        'OTEL_EXPORTER_OTLP_HEADERS', 'OTEL_RESOURCE_ATTRIBUTES', 'OTEL_METRICS_EXPORTER',
    ].map(key => [key, null]));
    const compose = {
        volumes: { fixture: { labels } },
        services: {
            db: {
                image: 'postgres:17', pull_policy: 'never', labels, volumes: ['fixture:/var/lib/postgresql/data'],
                environment: { POSTGRES_USER: 'fixture', POSTGRES_PASSWORD: password, POSTGRES_DB: 'fixture' },
                healthcheck: { test: ['CMD', 'pg_isready', '-h', '127.0.0.1', '-U', 'fixture', '-d', 'fixture'] },
            },
            web: {
                image, pull_policy: 'never', labels, depends_on: { db: { condition: 'service_healthy' } },
                environment: { ...collectorVariables, DATABASE_URL: 'postgresql://fixture:' + password + '@db:5432/fixture' },
                healthcheck: { test: ['CMD', 'node', '-e', 'fetch("http://127.0.0.1:3000/health").then(r=>process.exit(r.ok?0:1),()=>process.exit(1))'] },
            },
        },
    };
    const capacities = { events: true, metrics: true, exceptions: true, appLlmCost: true };
    const retire = [];
    let failed = false;
    try {
        try {
            await exec('docker', ['build', '--tag', image, application]);
        } catch {
            throw new Error('Requester Capture Docker image could not build');
        }
        retire.push(() => exec('docker', ['image', 'rm', image]));
        const roles = await effect('machines.roles.get', machine);
        if (!roles.policy.active.includes(DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1)) {
            await change('machines.roles.set', {
                ...machine, expectedPolicy: roles.policy, expectedMetadataVersion: roles.metadataVersion,
                policy: { active: [...roles.policy.active, DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1] },
            });
        }
        assert.ok((await effect('machines.roles.get', machine)).policy.active.includes(DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1));

        async function create(letter) {
            const name = 'DBW Capture ' + letter + ' ' + suffix;
            const source = (await change('projects.sources.create', {
                serverId: homeId, requestKey: randomUUID(), name, owner: { kind: 'account', accountId },
            })).source;
            const sourceId = source.id;
            let environmentId;
            const sourceAddress = { serverId: homeId, sourceId };
            const readSource = () => effect('projects.sources.read', sourceAddress, { onMachine: false });
            const updateAudience = async audience => {
                const current = (await readSource()).source;
                return change('projects.sources.update', {
                    ...sourceAddress, expectedRevision: current.revision, patch: { audience },
                }, { onMachine: false });
            };
            const read = async () => (await effect('deployments.environments.get', { serverId: homeId, environmentId })).environment;
            retire.push(async () => {
                const currentSource = (await readSource()).source;
                if (currentSource.audience.length) await updateAudience([]);
                if (environmentId) {
                    const address = { serverId: homeId, environmentId };
                    let environment = await read();
                    if (environment.telemetryMachineId === signed.machineId) {
                        await change('deployments.environments.telemetry.set', {
                            ...address, expectedRevision: environment.revision, collector: null, confirmDelete: true,
                            capabilities: { events: false, metrics: false, exceptions: false, appLlmCost: false },
                        });
                        environment = await read();
                    }
                    if (environment.runtimeTargetLinkId) {
                        await retireDatabaseWorkbenchEnvironment(fixture, { sourceId, environmentId, linkId: environment.runtimeTargetLinkId });
                        return;
                    }
                    await change('deployments.environments.delete', {
                        ...address, expectedRevision: environment.revision, requestKey: randomUUID(), detachKeepRunning: false,
                    });
                }
                const source = (await readSource()).source;
                await change('projects.sources.delete', { ...sourceAddress, expectedRevision: source.revision }, { onMachine: false });
            });
            const created = await change('deployments.environments.create', {
                serverId: homeId, requestKey: randomUUID(), projectSourceId: sourceId, name,
                protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', retainPreviousDeployments: 1,
                controllerMachineId: signed.machineId, buildMachineId: signed.machineId,
                firstTargetLink: { machines: [{ machineId: signed.machineId, installationId }] },
                definition: { from: 'compose', profiles: [], services: ['web', 'db'], document: JSON.stringify(compose) },
            });
            environmentId = created.environmentId;
            assert.ok(environmentId);
            const address = { serverId: homeId, environmentId };
            const before = await read();
            if (before.telemetryMachineId !== signed.machineId) {
                await change('deployments.environments.telemetry.set', {
                    ...address, expectedRevision: before.revision, collector: { machineId: signed.machineId }, capabilities: capacities,
                });
            }
            const runtime = await read();
            const deployed = await change('deployments.deploy', {
                ...address, requestKey: randomUUID(), targetLinkId: runtime.runtimeTargetLinkId,
            }, { wait: true });
            assert.equal(deployed.state ?? deployed.receipt?.state, 'succeeded');
            const project = resolveEnvironmentComposeProjectName({ services: [], environmentInstanceId:
                resolveOwnServerDeploymentEnvironmentInstanceIdForHost(homeId, environmentId) });
            const { stdout } = await exec('docker', ['ps', '--filter', 'label=happier.qa.fixture=' + suffix,
                '--filter', 'label=com.docker.compose.project=' + project, '--filter', 'label=com.docker.compose.service=web',
                '--format', '{{.ID}}']);
            const container = stdout.trim();
            assert.match(container, /^[0-9a-f]{12}$/u);
            const hit = async path => {
                const result = await exec('docker', ['exec', container, 'node', '-e',
                    'fetch(process.argv[1]).then(async r=>{if(!r.ok)process.exitCode=1;else console.log(await r.text())}).catch(()=>process.exitCode=1)',
                    new URL(path, 'http://127.0.0.1:3000').href]);
                return JSON.parse(result.stdout);
            };
            const input = { source: { kind: 'environment', ...address }, page: { limit: 20 } };
            const traces = async () => {
                const result = await effect(DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1, input);
                assert.ok(result.ok);
                return result.items;
            };
            const nextQuery = async () => {
                const existing = new Set((await traces()).map(trace => trace.traceId));
                assert.equal((await hit('/orders?captureLog=1')).ok, true);
                await hit('/flush');
                let selected;
                await waitFor(async () => {
                    const trace = (await traces()).find(row => row.endpointRoute === '/orders' && !existing.has(row.traceId));
                    if (!trace) return false;
                    const result = await effect(DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1, input);
                    assert.ok(result.ok);
                    selected = result.items.find(query => query.traceId === trace.traceId);
                    return Boolean(selected?.id);
                }, { context: 'new exact signed orders query in ' + letter, failFast: true });
                return selected.id;
            };
            return { sourceId, environmentId, container, read, readSource, updateAudience, nextQuery, queryId: await nextQuery() };
        }
        const selected = await create('A');
        const alternate = await create('B');
        assert.notEqual(selected.container, alternate.container);
        assert.deepEqual((await alternate.readSource()).source.audience, []);
        await run({ selected, alternate });
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        let incomplete = 0;
        for (const cleanup of retire.reverse()) {
            try { await cleanup(); } catch { incomplete++; }
        }
        if (incomplete) {
            console.error('Requester Capture cleanup incomplete for %s (%d operations)', suffix, incomplete);
            if (!failed) process.exitCode = 1;
        }
    }
}
