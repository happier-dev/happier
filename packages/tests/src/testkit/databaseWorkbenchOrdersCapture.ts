import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import {
  DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1,
  DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1, DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1,
  DatabaseCaptureQueriesListResultV1Schema,
  DatabaseCaptureTracesListResultV1Schema, DatabaseCaptureTraceGetResultV1Schema, type DatabaseActionIdV1,
} from '@happier-dev/database-protocol';
import { DatabaseWorktreeTargetV1Schema, type DatabaseWorktreeTargetV1 } from '@happier-dev/plugin-sdk/database';
import { DaemonLocalServiceLauncherStartResponseV1Schema, LocalServiceLauncherSnapshotV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { ProjectManifestV1Schema } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';
import { LocalServiceActionResultV1Schema } from '@happier-dev/protocol/local/services/actions/v1';

import { sanitizeDockerEnv } from '../../scripts/extended-db-docker.plan.mjs';
import { repoRootDir } from './paths';
import { waitFor } from './timing';

const docker = promisify(execFile);
const serviceName = 'capture';
const appDirectory = 'ship-capture';
const appEntrypoint = 'app.cjs';

export async function declareDatabaseWorkbenchOrdersService(root: string) {
  const manifest = join(root, '.happier/project.json');
  const existing = ProjectManifestV1Schema.parse(JSON.parse(await readFile(manifest, 'utf8')));
  const declared = ProjectManifestV1Schema.parse({
    ...existing, worktreePorts: { enabled: true, slots: 1 },
    services: { ...existing.services, [serviceName]: { source: {
      kind: 'command', command: `${JSON.stringify(process.execPath)} ${JSON.stringify(join(appDirectory, appEntrypoint))}`,
    }, runtime: { portSlot: 0 } } },
  });
  await writeFile(manifest, JSON.stringify(declared));
}

export const ORDERS_BATCH_SQL = 'SELECT id FROM unnest($1::integer[]) AS orders(id) ORDER BY id';
export const ORDERS_BATCH_REPAIR = [
  { from: 'for (const id of checkout ? [] : [1, 2, 3])', to: 'for (const id of checkout ? [] : [[1, 2, 3]])' },
  { from: "'db.query.text': 'SELECT $1::integer AS id'", to: `'db.query.text': '${ORDERS_BATCH_SQL}'` },
  { from: "await database.query(`SELECT $1::integer AS id /*traceparent='${traceparent}',happier.db.execution_id='${executionId}'*/`, [id]);",
    to: `const { rows } = await database.query(\`${ORDERS_BATCH_SQL} /*traceparent='\${traceparent}',happier.db.execution_id='\${executionId}'*/\`, [id]);
                            if (rows.map(row => row.id).join(',') !== id.join(',')) throw new Error('Batched orders changed');` },
] as const;

type Trace = Extract<ReturnType<typeof DatabaseCaptureTraceGetResultV1Schema.parse>, { ok: true }>;
type CaptureFinding = NonNullable<Trace['findings']>[number];
type QueryCounts = Readonly<{ before: number; after: number; beforeTraceIds: readonly string[]; afterTraceId: string }>;
type LauncherAction = 'localServices.launcher.snapshot' | 'localServices.launcher.start' | 'localServices.actions.stopManaged';

export async function withDatabaseWorkbenchOrdersCapture<T>({
  root, scope, launcher, invoke, enableCapture, grantRead,
}: Readonly<{
  root: string;
  scope: Omit<DatabaseWorktreeTargetV1, 'source'>;
  launcher: (action: LauncherAction, input: object, options: { change: boolean }) => Promise<unknown>;
  invoke: (action: DatabaseActionIdV1, input: unknown) => Promise<unknown>;
  enableCapture: (service: Readonly<{
    serviceName: string;
    restartCommand: string;
    initial: number;
    processMarker: () => Promise<number | null>;
    restart: () => Promise<void>;
  }>) => Promise<void>;
  grantRead: (target: DatabaseWorktreeTargetV1) => Promise<void>;
}>, exercise: (capture: Readonly<{
  appFile: string;
  serviceName: string;
  target: DatabaseWorktreeTargetV1;
  findings: readonly CaptureFinding[];
  measureRepair: () => Promise<QueryCounts>;
}>) => Promise<T>): Promise<T> {
  const app = join(root, appDirectory);
  const appFile = join(app, appEntrypoint);
  const image = `happier-dbw-ship:${randomUUID()}`;
  const dockerOptions = { env: sanitizeDockerEnv(process.env) };
  assert(scope.workspace.kind !== 'managed');
  const { machineId, workspaceId, serverId } = scope.workspace;
  const project = { serverId, machineId, projectId: scope.projectKey };
  const source = { kind: 'worktree' as const, ...project, workspaceId };
  const page = { limit: 20 };

  const snapshot = async () => {
    const value = await launcher('localServices.launcher.snapshot', { machineId, workspaceRoot: root }, { change: false });
    return LocalServiceLauncherSnapshotV1Schema.parse(value && typeof value === 'object' && 'snapshot' in value ? value.snapshot : value);
  };

  let failed = false;
  const cleanupFailures: unknown[] = [];
  async function cleanup(operation: () => Promise<unknown>) {
    try {
      await operation();
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  await mkdir(app);
  await docker('docker', ['build', '--tag', image, join(repoRootDir(), 'apps/cli/src/deployments/testkit/telemetryApp')], dockerOptions);
  try {
    const { stdout } = await docker('docker', ['create', image], dockerOptions);
    const container = stdout.trim();
    try {
      await docker('docker', ['cp', `${container}:/app/.`, app], dockerOptions);
    } finally {
      await cleanup(() => docker('docker', ['rm', container], dockerOptions));
    }
    const service = (await snapshot()).targets.find(row => row.declaration?.selection.kind === 'manifest'
      && row.declaration.selection.name === serviceName);
    if (!service?.declaration) throw new Error('Ship Capture service is missing its launcher declaration');
    const target = DatabaseWorktreeTargetV1Schema.parse({ ...scope,
      source: { kind: 'service', serviceId: service.id, variable: 'DATABASE_URL' } });

    const managed = async () => (await snapshot()).targets.find(row => row.sourceClass?.kind === 'managed_service'
      && row.declaration?.selection.kind === 'manifest' && row.declaration.selection.name === serviceName);
    async function stop() {
      const current = await managed();
      if (current?.sourceClass?.kind !== 'managed_service') return;
      const target = { kind: 'managed_service', machineId, workspaceId, cwd: root,
        managedServiceId: current.sourceClass.managedServiceId, declaration: current.declaration };
      const request = { requestId: randomUUID(), action: 'stop_managed' as const, target, force: false };
      const result = await launcher('localServices.actions.stopManaged', request, { change: true });
      const stopped = LocalServiceActionResultV1Schema.parse(result);
      assert.equal(stopped.status, 'succeeded', stopped.reasonCode);
    }
    const readyEndpoint = async () => {
      let endpoint = '';
      await waitFor(async () => {
        endpoint = (await managed())?.endpointUrl ?? '';
        return Boolean(endpoint) && (await fetch(new URL('/health', endpoint)).catch(() => undefined))?.ok === true;
      }, { context: 'Ship Capture workload readiness' });
      return endpoint;
    };
    const start = async () => {
      const result = await launcher('localServices.launcher.start', {
        machineId, targetId: service.id, workspace: service.workspace, declaration: service.declaration,
      }, { change: true });
      const launch = DaemonLocalServiceLauncherStartResponseV1Schema.parse(result);
      if (launch.status !== 'succeeded' || !launch.currentTarget) throw new Error('Ship Capture start omitted its managed service');
      return readyEndpoint();
    };
    const request = async (endpoint: string, pathname: string) => {
      const response = await fetch(new URL(pathname, endpoint));
      assert.equal(response.status, 200);
      return response.json();
    };
    const traces = async () => {
      const result = DatabaseCaptureTracesListResultV1Schema.parse(await invoke(
        DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1, { source, page }));
      if (!result.ok) throw new Error(`Ship Capture traces refused (${result.code})`);
      // The fixture owns the only Orders producer in this Worktree partition.
      return result.items.filter((trace): trace is typeof trace & { traceId: string } =>
        typeof trace.traceId === 'string' && trace.endpointRoute === '/orders');
    };
    const trace = async (traceId: string) => {
      const result = DatabaseCaptureTraceGetResultV1Schema.parse(await invoke(
        DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1, { source, databaseTarget: target, traceId, page }));
      if (!result.ok) throw new Error(`Ship Capture trace refused (${result.code})`);
      return result;
    };

    try {
      const unrecorded = await start();
      await request(unrecorded, '/checkout');
      const processMarker = async () => (await managed())?.startedAtMs ?? null;
      const initial = await processMarker();
      assert(initial !== null, 'The running Orders service must expose its start time');
      await enableCapture({ serviceName, restartCommand: appEntrypoint, initial, processMarker,
        restart: async () => { await stop(); await start(); },
      });
      let endpoint = await readyEndpoint();
      await grantRead(target);
      assert.deepEqual(await request(endpoint, '/orders'), { ok: true });
      const firstRead = await request(endpoint, '/measurement');
      assert.equal(firstRead.requests, 1);
      assert.equal(firstRead.queries, 3);
      await request(endpoint, '/orders');
      await request(endpoint, '/flush');

      await waitFor(async () => (await traces()).length === 2, { context: 'Both orders requests reach Capture' });
      const beforeTraces = await traces();
      for (const recorded of beforeTraces) {
        const queries = DatabaseCaptureQueriesListResultV1Schema.parse(await invoke(
          DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1, { source, databaseTarget: target, traceId: recorded.traceId, page }));
        if (!queries.ok) throw new Error(`Ship Capture queries refused (${queries.code})`);
        assert.equal(queries.items.length, 3);
        assert(queries.items.every(row => row.source === 'wire'));
      }

      // The mounted Queries group chooses an example request from these two traces.
      const findings = await Promise.all(beforeTraces.map(async ({ traceId }) => {
        const requestTrace = await trace(traceId);
        assert.equal(requestTrace.repeatedQueries.length, 1);
        assert.equal(requestTrace.repeatedQueries[0]?.kind, 'suspected_n_plus_one');
        assert.equal(requestTrace.repeatedQueries[0]?.repetitionCount, 3);
        const finding = requestTrace.findings?.find(row => row.kind === 'suspected_n_plus_one');
        if (!finding) throw new Error('The orders trace omitted the N+1 finding');
        return finding;
      }));
      async function measureRepair() {
        await stop();
        endpoint = await start();
        assert.deepEqual(await request(endpoint, '/orders'), { ok: true });
        const repairedRead = await request(endpoint, '/measurement');
        assert.equal(repairedRead.requests, 1);
        assert.equal(repairedRead.queries, 1);
        await request(endpoint, '/flush');
        const baseline = new Set(beforeTraces.map(row => row.traceId));
        const latest = async () => (await traces()).find(row => !baseline.has(row.traceId));
        await waitFor(async () => Boolean(await latest()), { context: 'Repaired orders request reaches Capture' });
        const repaired = await latest();
        assert(repaired);
        const repairedTrace = await trace(repaired.traceId);
        assert.deepEqual(repairedTrace.repeatedQueries, []);
        const queries = DatabaseCaptureQueriesListResultV1Schema.parse(await invoke(
          DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1, { source, databaseTarget: target, traceId: repaired.traceId, page }));
        assert(queries.ok);
        assert.equal(queries.items.length, 1);
        assert.equal(queries.items[0]?.source, 'wire');
        return { before: firstRead.queries, after: repairedRead.queries,
          beforeTraceIds: beforeTraces.map(row => row.traceId), afterTraceId: repaired.traceId };
      }
      return await exercise({ appFile, serviceName, target, findings, measureRepair });
    } finally {
      await cleanup(stop);
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await cleanup(() => docker('docker', ['image', 'rm', image], dockerOptions));
    if (cleanupFailures.length > 0) {
      const cleanupError = new AggregateError(cleanupFailures, 'Orders Capture fixture retirement failed');
      if (!failed) throw cleanupError;
      console.error(cleanupError);
    }
  }
}
