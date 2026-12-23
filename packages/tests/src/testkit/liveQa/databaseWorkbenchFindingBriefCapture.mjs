import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
    DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1,
    DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1,
    DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1,
    DatabaseCaptureConfigureResultV1Schema,
    DatabaseCaptureTraceGetResultV1Schema,
    DatabaseCaptureTracesListResultV1Schema,
} from '@happier-dev/database-protocol';
import { DatabaseWorktreeTargetV1Schema } from '@happier-dev/plugin-sdk/database';
import { ActionPolicyOutputSchemas } from '@happier-dev/protocol/actions/actionPolicyActionFamily';
import { LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1 } from '@happier-dev/protocol/local/services/actionIdsV1';
import { createLocalServiceActionConfirmationNonceV1, LocalServiceActionResultV1Schema } from '@happier-dev/protocol/local/services/actions/v1';
import {
    DaemonLocalServiceLauncherStartResponseV1Schema,
    LocalServiceLauncherSnapshotV1Schema,
} from '@happier-dev/protocol/local/services/launcher/v1';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '@happier-dev/protocol/plugins/data/daemonDatabaseLimitsV1';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';

import { sanitizeDockerEnv } from '../../../scripts/extended-db-docker.plan.mjs';
import { repoRootDir } from '../paths.ts';
import { startDatabaseWorkbenchPostgres, writeDatabaseWorkbenchPostgresServiceBinding } from '../process/databaseWorkbenchPostgres.ts';
import { waitFor } from '../timing.ts';
import { withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';

const execute = promisify(execFile);
const serviceName = 'capture-probe';

function unwrap(value) {
    return value?.liveExecution?.result ?? value?.execution?.result ?? value?.value ?? value?.result ?? value;
}

async function exercise(resources, { root, cleanup, run, orderCount }) {
    const { accountId, homeId, installationId, signed } = resources;
    const { machineId } = signed;
    const app = join(root, 'capture');
    const image = 'happier-dbw-finding-brief:' + randomUUID();
    const docker = args => execute('docker', args, { env: sanitizeDockerEnv(process.env) });
    const invoke = async (id, input, options) => unwrap(await resources.action(id, input, options));
    const reviewed = async (id, input, onMachine = true) => unwrap(await resources.reviewed(id,
        resources.action(id, input, { onMachine, change: true }), args => {
            for (const [field, expected] of Object.entries(input)) assert.deepEqual(args?.[field], expected);
            return true;
        },
    ));
    await mkdir(app, { recursive: true });
    await execute('git', ['init', '--initial-branch=main', root]);
    await docker(['build', '--tag', image, join(repoRootDir(), 'apps/cli/src/deployments/testkit/telemetryApp')]);
    try {
        const { stdout } = await docker(['create', image]);
        const exportContainer = stdout.trim();
        assert.match(exportContainer, /^[0-9a-f]{64}$/u);
        try {
            await docker(['cp', `${exportContainer}:/app/.`, app]);
        } finally {
            await cleanup('workload export container', () => docker(['rm', '-v', exportContainer]));
        }
        if (orderCount) {
            const source = await readFile(join(app, 'app.cjs'), 'utf8');
            const orders = 'for (const id of checkout ? [] : [1, 2, 3])';
            assert(source.includes(orders), 'The orders route must name the orders it reads');
            await writeFile(join(app, 'app.cjs'), source.replace(orders,
                `for (const id of checkout ? [] : Array.from({ length: ${orderCount} }, (_, index) => index + 1))`));
        }
        await writeFile(join(root, '.happier/project.json'), JSON.stringify({
            version: 1, environmentVariables: ['DATABASE_URL', 'PGUSER', 'PGPASSFILE'].map(name => ({ name, kind: 'config' })),
            services: { [serviceName]: { source: {
                kind: 'command', command: `${JSON.stringify(process.execPath)} ${JSON.stringify(join(app, 'app.cjs'))}`,
            }, runtime: { portSlot: 0 } } }, worktreePorts: { enabled: true, slots: 1 },
        }));
        const opened = OpenProjectResultV1Schema.parse(await reviewed('projects.open', {
            serverId: homeId, machineId, source: { kind: 'folder', path: root }, materialization: { kind: 'attach' },
        }));
        assert.equal(opened.kind, 'opened');
        const project = { serverId: homeId, machineId, projectId: opened.facts.projectKey };
        const source = { kind: 'worktree', ...project, workspaceId: opened.workspace.workspaceId };
        const getService = async () => {
            const value = await invoke('localServices.launcher.snapshot', { machineId, workspaceRoot: root });
            return LocalServiceLauncherSnapshotV1Schema.parse(value?.snapshot ?? value).targets.find(
                row => row.declaration?.selection?.name === serviceName,
            );
        };
        const service = await getService();
        assert(service?.declaration, 'The fixture workload must publish its service declaration');
        const databaseTarget = DatabaseWorktreeTargetV1Schema.parse({
            kind: 'worktree', accountId, installationId, projectKey: opened.facts.projectKey, workspace: opened.workspace,
            source: { kind: 'service', serviceId: service.id, variable: 'DATABASE_URL' },
        });
        const capturePolicy = { actionId: DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, audience: 'cli', mode: 'allowed' };
        const applied = ActionPolicyOutputSchemas['actions.policy.set'].parse(await reviewed('actions.policy.set', capturePolicy, false));
        assert.equal(applied.actionId, capturePolicy.actionId);
        assert.equal(applied.audience, capturePolicy.audience);
        assert.equal(applied.mode, capturePolicy.mode);
        const updateCapture = async (enabled) => {
            const result = await reviewed(DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, { project, enabled });
            const capture = DatabaseCaptureConfigureResultV1Schema.parse(result);
            assert.equal(capture.ok, true);
            assert.equal(capture.enabled, enabled);
        };
        let started;
        await updateCapture(true);
        try {
            const launch = DaemonLocalServiceLauncherStartResponseV1Schema.parse(await reviewed(LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1, {
                machineId, targetId: service.id, workspace: service.workspace, declaration: service.declaration,
            }));
            assert.equal(launch.status, 'succeeded');
            started = launch.currentTarget;
            assert(started);
            let endpoint;
            await waitFor(async () => {
                const address = (await getService())?.endpointUrl;
                if (!address || !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(address).hostname)) return false;
                endpoint = address;
                return (await fetch(new URL('/health', endpoint)).catch(() => undefined))?.ok === true;
            }, { context: 'finding brief Capture workload readiness' });
            const traces = async () => {
                const result = DatabaseCaptureTracesListResultV1Schema.parse(
                    await invoke(DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1, { source, page: { limit: 20 } }),
                );
                assert.equal(result.ok, true);
                return result.items.filter(item => item.endpointRoute === '/orders');
            };
            const requestOrders = async () => {
                const baseline = new Set((await traces()).map(row => row.traceId));
                const response = await fetch(new URL('/orders?captureLog=1', endpoint), { redirect: 'error' });
                assert(response.ok && (await response.json()).ok);
                assert((await fetch(new URL('/flush', endpoint), { redirect: 'error' })).ok);
                let current;
                await waitFor(async () => {
                    const added = (await traces()).filter(row => !baseline.has(row.traceId));
                    assert(added.length <= 1, 'Expected one new Trace for one Orders request');
                    current = added[0]?.traceId;
                    return Boolean(current);
                }, { context: 'one marked Orders trace arrives from the owned Worktree', failFast: true });
                return current;
            };
            const captureFinding = async () => {
                const traceId = await requestOrders();
                const selection = {
                    source, databaseTarget, traceId,
                    page: { limit: PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows },
                };
                const trace = DatabaseCaptureTraceGetResultV1Schema.parse(await invoke(
                    DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1, selection,
                ));
                assert.equal(trace.ok, true);
                assert.equal(trace.traceId, traceId);
                const finding = trace.findings?.find(row => row.kind === 'suspected_n_plus_one');
                assert(finding, 'Orders Capture did not yield an N+1 Finding');
                return { finding, captureSelection: { ...selection, findingId: finding.evidenceIdentity } };
            };
            await run(resources, { root, databaseTarget, captureFinding, invoke, reviewed });
        } finally {
            await cleanup('Capture preference', () => updateCapture(false));
            if (started) await cleanup('managed workload', async () => {
                const request = { requestId: randomUUID(), action: 'stop_managed', target: started, force: false };
                const stopped = LocalServiceActionResultV1Schema.parse(await reviewed('localServices.actions.stopManaged', {
                    ...request, confirmationNonce: createLocalServiceActionConfirmationNonceV1(request),
                }));
                assert.equal(stopped.status, 'succeeded');
            });
        }
    } finally {
        await cleanup('workload fixture image', () => docker(['image', 'rm', image]));
    }
}

/** `orderCount` makes each recorded request read that many orders, for a list that scrolls. */
export async function withFindingBriefCapture(config, run, { orderCount } = {}) {
    const root = await mkdtemp(join(tmpdir(), 'dbw-finding-brief-'));
    const cleanupFailures = [];
    async function cleanup(resource, action) {
        try {
            await action();
        } catch {
            cleanupFailures.push(resource);
        }
    }
    try {
        const pg = await startDatabaseWorkbenchPostgres({ image: 'postgres:17' });
        try {
            const login = 'dbw_brief_' + randomUUID().replaceAll('-', '');
            const password = randomUUID();
            await pg.sql('dbw_selected', `CREATE ROLE ${login} LOGIN PASSWORD '${password}';`);
            const selected = new URL(pg.selectedDatabaseUrl);
            selected.username = login;
            selected.password = password;
            await withDatabaseWorkbenchAccount(config, resources => exercise(resources, { root, cleanup, run, orderCount }), {
                async prepareDaemonEnv() {
                    const { clientEnv } = await writeDatabaseWorkbenchPostgresServiceBinding(root, selected.href);
                    return { ...clientEnv, PGPASSWORD: undefined };
                },
            });
        } finally {
            await cleanup('PostgreSQL container', pg.stop);
        }
    } finally {
        await cleanup('private Worktree and database passfile', () => rm(root, { recursive: true, force: true }));
        if (cleanupFailures.length > 0) {
            console.error(JSON.stringify({ step: 'finding-brief-cleanup-incomplete', resources: cleanupFailures }));
            process.exitCode = 1;
        }
    }
}
