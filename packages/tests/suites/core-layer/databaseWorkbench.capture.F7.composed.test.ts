// @happier-test-preparation host-native
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once, type EventEmitter } from 'node:events';
import { access, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createConnection } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import {
  DATABASE_ACCESS_SET_ACTION_ID_V1, DATABASE_CAPTURE_CLEAR_ACTION_ID_V1, DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1,
  DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1,
  DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1, DATABASE_CAPTURE_LOGS_LIST_ACTION_ID_V1,
  DATABASE_CAPTURE_STATUS_ACTION_ID_V1, DATABASE_CAPTURE_RESOURCE_REF_V1,
  DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1, DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1, DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1,
  DatabaseCaptureConfigureResultV1Schema, DatabaseCaptureQueriesListResultV1Schema,
  DatabaseCaptureEndpointsListResultV1Schema, DatabaseCaptureLogsListResultV1Schema, DatabaseCaptureQueryGetResultV1Schema,
  DatabaseCaptureStatusResultV1Schema, DatabaseCaptureTracesListResultV1Schema, DatabaseCaptureTraceGetResultV1Schema,
  databaseActionLocalIdV1,
} from '@happier-dev/database-protocol';
import { resolvePluginStorePathLayout } from '../../../../apps/cli/src/plugins/store/pathLayout';
import { DatabaseFindingBriefBuildResultV1Schema, DatabaseWorktreeTargetV1Schema } from '@happier-dev/plugin-sdk/database';
import { sanitizeDockerEnv } from '../../scripts/extended-db-docker.plan.mjs';
import { LocalServiceLauncherSnapshotV1Schema,
  DaemonLocalServiceLauncherStartResponseV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { LocalServiceActionResultV1Schema } from '@happier-dev/protocol/local/services/actions/v1';
import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { SCM_WORKTREE_REMOVE_AUTHORIZATION_TOKEN, ScmWorktreeRemoveResponseSchema } from '@happier-dev/protocol/scm/worktrees';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import { SESSION_INPUT_HANDOFF_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SessionTranscriptGetResultSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import { isRecord } from '@happier-dev/protocol/common/records';
import { SessionInputHandoffResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputHandoffV1';
import { MachineResourcesPolicyGetResultV1Schema, MachineResourcesPolicyMutationResultV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { listPendingQueueV2DeliveryStatusesFromServer } from '../../../../apps/cli/src/api/session/pendingQueueV2Transport';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { buildDatabaseFindingBriefV1 } from '../../../plugins/database-workbench/src/insights/brief';
import { installDatabaseCapturePluginFixture, startDatabaseWorkbenchAgent, startDatabaseWorkbenchInsightsFixture } from '../../src/testkit/databaseWorkbench';
import { createIsolatedFakeClaudeControlShim, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS } from '../../src/testkit/fakeClaude';
import { createTempDirHandle } from '../../src/testkit/fs/tempDir';
import { repoRootDir } from '../../src/testkit/paths';
import { releaseFakeClaudeRuntimeContinuityTurn, waitForFakeClaudeRuntimeContinuityEffect } from '../../src/testkit/providers/fakeClaudeContinuity';
import { createRunDirs } from '../../src/testkit/runDir';
import { settleReviewedSessionMcpAction } from '../../src/testkit/sessionMcpAgent';
import { waitFor } from '../../src/testkit/timing';
import { createEphemeralTlsServerFixture } from '../../src/testkit/tls/ephemeralTlsServerFixture.mjs';

const run = createRunDirs({ runLabel: 'core' });
const execute = promisify(execFile);

async function createCaptureCheckouts() {
  const owned = await createTempDirHandle({ prefix: 'dbw-f7-worktrees-' });
  try {
    const repository = join(owned.path, 'repository');
    const selected = join(owned.path, 'selected');
    await execute('git', ['init', '--quiet', repository]);
    await execute('git', ['-C', repository, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
      'commit', '--quiet', '--allow-empty', '-m', 'Initial Capture Project']);
    await writeFile(join(repository, '.git', 'info', 'exclude'), '/.env\n/.env.local\n/.happier/\n');
    await execute('git', ['-C', repository, 'worktree', 'add', '--quiet', '--detach', selected]);
    return { ...owned, repository: await realpath(repository), selected: await realpath(selected) };
  } catch (error) {
    await owned.cleanup();
    throw error;
  }
}

// The actual fixture loads pg from its disposable workload image.
type NativeQuery = object;
type NativeClient = {
  connection: EventEmitter;
  connect(): Promise<void>;
  query(sql: string): Promise<{ rows: Record<string, unknown>[] }>;
  query(query: NativeQuery): NativeQuery;
  cancel(client: NativeClient, query: NativeQuery): void;
  end(): Promise<void>;
};
type NativePostgres = {
  Client: new (configuration: { connectionString: string }) => NativeClient;
  Query: new (config: { text: string }, callback: (error: (Error & { code?: string }) | null) => void) => NativeQuery;
};

it('P5-F7-known-good-capture records a Happier-started service query and turns recording off', async () => {
  const testDir = run.testDir('dbw-capture-f7');
  // Extract the pinned fixture dependencies on Linux. The reviewed launcher owns the service process and its loopback listeners.
  const image = process.platform === 'linux' ? `happier-f7-app:${randomUUID()}` : undefined;
  const checkouts = image ? await createCaptureCheckouts() : undefined;
  let tls: Awaited<ReturnType<typeof createEphemeralTlsServerFixture>> | undefined;
  const dockerOptions = { env: sanitizeDockerEnv(process.env) };
  let imageBuilt = false;
  let agent: Awaited<ReturnType<typeof startDatabaseWorkbenchAgent>> | undefined;
  let startedFixture: Awaited<ReturnType<typeof startDatabaseWorkbenchInsightsFixture>> | undefined;
  const releaseFile = join(testDir, 'release-active-turn');
  try {
    tls = image ? await createEphemeralTlsServerFixture() : undefined;
    const claude = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'capture-brief-recipient'), captureEnvironmentKeys: [],
      logFullStdin: false, scenario: 'daemon-runtime-continuity', runtimeContinuityReleaseFile: releaseFile });
    const fixture = startedFixture = await startDatabaseWorkbenchInsightsFixture({ testDir, postgresTls: tls,
      workspaceDir: checkouts?.selected, daemonEnv: { NODE_ENV: process.env.NODE_ENV, HAPPIER_CLAUDE_PATH: claude.executablePath } });
    const serviceName = 'capture';
    const target = fixture.targets.selected;
    const pluginId = DATABASE_CAPTURE_RESOURCE_REF_V1.pluginId;
    // This disposable Machine retains a small trace fixture. Preserve the Machine
    // quota path, with the same test reserve used by the F16 collector journey.
    const policy = await fixture.owner.execute('machines.resources.policy.get', fixture.machine.target);
    if (!policy.ok) throw new Error(`F7 Machine resource policy read refused (${policy.errorCode})`);
    const resources = MachineResourcesPolicyGetResultV1Schema.parse(policy.result);
    if (resources.status !== 'ready') throw new Error(`F7 Machine resource policy unavailable (${resources.status})`);
    const reserve = await fixture.owner.executeReviewed('machines.resources.policy.set', {
      ...fixture.machine.target, expectedRevision: resources.revision,
      patch: { alerts: { disk: { threshold: { freeFraction: 0.01 } } } },
    }, { presentUserConfirmation: { actionId: 'machines.resources.policy.set' } });
    if (!reserve.ok) throw new Error(`F7 Machine disk reserve refused (${reserve.errorCode})`);
    expect(MachineResourcesPolicyMutationResultV1Schema.parse(reserve.result)).toMatchObject({ status: 'applied' });
    await installDatabaseCapturePluginFixture({ testDir, daemonPort: fixture.machine.daemon.state.httpPort,
      controlToken: fixture.machine.daemon.state.controlToken });
    const project = { serverId: fixture.serverId, machineId: fixture.machine.target.machineId, projectId: target.projectKey };
    const source = { kind: 'worktree' as const, ...project, workspaceId: target.workspace.workspaceId };
    const telemetryServiceName = `${source.projectId}/${source.workspaceId}:${serviceName}`;
    async function capture(actionId: typeof DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1 | typeof DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1 | typeof DATABASE_CAPTURE_STATUS_ACTION_ID_V1
      | typeof DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1 | typeof DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1
      | typeof DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1 | typeof DATABASE_CAPTURE_LOGS_LIST_ACTION_ID_V1
      | typeof DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1, input: unknown) {
      const result = await fixture.owner.executeReviewed('action.invoke', { action: { pluginId, localId: databaseActionLocalIdV1(actionId) }, input },
        { externalActionTarget: { kind: 'machine', machineId: project.machineId }, presentUserConfirmation: { actionId: 'action.invoke' } });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      if (!result.ok) throw new Error(`F7 capture Action refused (${result.errorCode})`);
      return result.result;
    }
    const configured = await capture(DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, { project, enabled: true });
    const parsedConfigure = DatabaseCaptureConfigureResultV1Schema.safeParse(configured);
    if (!parsedConfigure.success) {
      const fields = configured && typeof configured === 'object' ? Object.keys(configured) : [typeof configured];
      throw new Error(`F7 Configure returned an unexpected result shape (${fields.join(', ')})`);
    }
    expect(parsedConfigure.data).toMatchObject({ ok: true, enabled: true });
    const root = fixture.machine.workspaceDir;
    await mkdir(join(root, '.happier'), { recursive: true });
    let command: string;
    let clientVersion: string;
    if (image) {
      if (!checkouts) throw new Error('F7 did not allocate its disposable Checkouts');
      const workload = join(repoRootDir(), 'apps/cli/src/deployments/testkit/telemetryApp');
      await execute('docker', ['build', '--tag', image, workload], dockerOptions);
      imageBuilt = true;
      const appDir = join(checkouts.path, 'capture-app');
      await mkdir(appDir);
      const { stdout } = await execute('docker', ['create', image], dockerOptions);
      const containerId = stdout.trim();
      try {
        await execute('docker', ['cp', `${containerId}:/app/.`, appDir], dockerOptions);
      } finally {
        await execute('docker', ['rm', containerId], dockerOptions);
      }
      command = `${JSON.stringify(process.execPath)} --expose-gc ${JSON.stringify(join(appDir, 'app.cjs'))}`;
      const client = createRequire(join(appDir, 'app.cjs'))('pg/package.json') as { version: string };
      clientVersion = client.version;
    } else {
      // Retain the existing wire-only G1 fixture outside the Linux composed test lane.
      const require = createRequire(new URL('../../../plugins/database-workbench/package.json', import.meta.url));
      const pg = require.resolve('pg');
      clientVersion = (require('pg/package.json') as { version: string }).version;
      await writeFile(join(root, 'capture-app.cjs'), `const {Client}=require(${JSON.stringify(pg)}); const http=require('node:http');
      http.createServer(async(req,res)=>{ const client=new Client({connectionString:process.env.DATABASE_URL});
        try { await client.connect(); await client.query("SELECT id FROM sentinel WHERE id=1"); res.end('ok'); }
        catch { res.statusCode=500; res.end('query failed'); } finally { await client.end(); }
      }).listen(Number(process.env.PORT),'127.0.0.1');`);
      command = `${JSON.stringify(process.execPath)} capture-app.cjs`;
    }
    await writeFile(join(root, '.env'), `DATABASE_URL=${fixture.postgres.selectedDatabaseUrl}\n`);
    const serviceConfig = JSON.stringify({ version: 1,
      environmentVariables: [{ name: 'DATABASE_URL', kind: 'config' }],
      services: { [serviceName]: { source: { kind: 'command', command }, runtime: { portSlot: 0 } } },
      worktreePorts: { enabled: true, slots: 1 } });
    await writeFile(join(root, '.happier/project.json'), serviceConfig);
    const snapshot = await fixture.owner.execute('localServices.launcher.snapshot', { machineId: project.machineId, workspaceRoot: root });
    expect(snapshot.ok, JSON.stringify(snapshot)).toBe(true);
    if (!snapshot.ok) throw new Error(`F7 launcher read refused (${snapshot.errorCode})`);
    const service = LocalServiceLauncherSnapshotV1Schema.parse(snapshot.result).targets
      .find(row => row.declaration?.selection.kind === 'manifest' && row.declaration.selection.name === serviceName);
    expect(service, 'Capture app must be discovered by the production launcher').toBeDefined();
    if (!service) throw new Error('F7 launcher omitted capture app');
    const databaseTarget = DatabaseWorktreeTargetV1Schema.parse({ ...target,
      source: { kind: 'service', serviceId: service.id, variable: 'DATABASE_URL' },
    });
    expect(await fixture.executeDatabase(DATABASE_ACCESS_SET_ACTION_ID_V1, { target: databaseTarget, agentAccess: 'read' }))
      .toMatchObject({ ok: true, result: { ok: true, agentAccess: 'read' } });
    const started = await fixture.owner.executeReviewed('localServices.launcher.start', { machineId: project.machineId,
      targetId: service.id, workspace: service.workspace, declaration: service.declaration },
      { presentUserConfirmation: { actionId: 'localServices.launcher.start' } });
    expect(started.ok, JSON.stringify(started)).toBe(true);
    if (!started.ok) throw new Error(`F7 start refused (${started.errorCode})`);
    const launch = DaemonLocalServiceLauncherStartResponseV1Schema.parse(started.result);
    expect(launch).toMatchObject({ status: 'succeeded' });
    if (!launch.currentTarget) throw new Error('F7 launcher omitted the app lifetime');
    // The launcher endpoint is the app entry, never the collector's private ingest API.
    let endpoint = '';
    await waitFor(async () => {
      const current = await fixture.owner.execute('localServices.launcher.snapshot', { machineId: project.machineId, workspaceRoot: root });
      if (!current.ok) return false;
      const candidate = LocalServiceLauncherSnapshotV1Schema.parse(current.result).targets
        .find(row => row.id === service.id)?.endpointUrl;
      if (!candidate) return false;
      const request = image ? new URL('/checkout', candidate) : candidate;
      if (!(await fetch(request)).ok) return false;
      endpoint = candidate;
      return true;
    }, { context: 'F7 launched app query' });
    await waitFor(async () => {
      const queries = DatabaseCaptureQueriesListResultV1Schema.parse(await capture(DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1,
        { source, databaseTarget, page: { limit: 20 } }));
      return queries.ok && queries.items.some(row => row.source === 'wire' &&
        (image ? row.statementKind === 'select' : row.shape?.includes('sentinel')));
    }, { context: 'F7 query visible through public Action' });
    console.info('P5-F7-known-good-capture passed', fixture.runtime);
    const workloadUrl = image ? new URL('/checkout', endpoint) : new URL(endpoint);
    const wireRows = async () => {
      const result = DatabaseCaptureQueriesListResultV1Schema.parse(await capture(DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1,
        { source, databaseTarget, page: { limit: 20 } }));
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('F7 wire count unavailable');
      return result.items.filter(row => row.source === 'wire').map(row => row.id).sort();
    };
    const beforeObserving = await wireRows();
    const observed = await fetch(workloadUrl);
    expect(observed.ok).toBe(true);
    const observedBody = await observed.text();
    await waitFor(async () => (await wireRows()).length > beforeObserving.length,
      { context: 'F7 M4 observing commit' });
    const observing = { requests: 1, retainedWireQueries: (await wireRows()).length - beforeObserving.length };
    expect(observing.retainedWireQueries).toBe(1);
    let extendedObserving: { requests: number; executions: number; retainedWireQueries: number } | undefined;
    if (image) {
      const measurement = async () => {
        const response = await fetch(new URL('/measurement', endpoint));
        expect(response.ok).toBe(true);
        return await response.json() as { requests: number; queries: number };
      };
      const before = await measurement();
      const baseline = await fetch(new URL('/flush', endpoint));
      expect(baseline.ok).toBe(true);
      const baselineExport = await baseline.json();
      await waitFor(async () => {
        const traces = DatabaseCaptureTracesListResultV1Schema.parse(await capture(DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1,
          { source, page: { limit: 20 } }));
        return traces.ok && traces.items.some(row => row.endpointRoute === '/checkout');
      }, { context: 'F7 baseline SDK request committed before the paired control' });
      const requesting = fetch(new URL('/orders?paceCapture=1', endpoint));
      for (const expected of [1, 2, 3]) {
        await waitFor(async () => {
          const queries = DatabaseCaptureQueriesListResultV1Schema.parse(await capture(DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1,
            { source, databaseTarget, page: { limit: 20 } }));
          return queries.ok && queries.items.filter(row => row.source === 'wire' && row.executionIdentity).length === expected;
        }, { context: `F7 tagged wire query ${expected} committed before the next execution` });
        expect((await fetch(new URL('/f7/continue', endpoint), { method: 'POST' })).status).toBe(204);
      }
      const orders = await requesting;
      expect(orders.status).toBe(200);
      expect(await orders.json()).toEqual({ ok: true });
      expect(await measurement()).toMatchObject({ requests: before.requests + 1, queries: before.queries + 3 });
      const exported = await fetch(new URL('/flush', endpoint));
      if (!exported.ok) {
        const status = await fetch(new URL('/export-status', endpoint));
        const counters = status.ok ? await status.json() : null;
        throw new Error(`F7 workload export refused (${exported.status}, exporter counts ${JSON.stringify(counters)})`);
      }
      const sdkExport = await exported.json();
      expect(sdkExport).toMatchObject({ failedBatches: 0 });
      expect(sdkExport.exportedRecords).toBe(baselineExport.exportedRecords + 4);
      const diagnostic = async () => {
        const status = DatabaseCaptureStatusResultV1Schema.parse(await capture(DATABASE_CAPTURE_STATUS_ACTION_ID_V1, { source }));
        const traces = DatabaseCaptureTracesListResultV1Schema.parse(await capture(DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1,
          { source, page: { limit: 20 } }));
        const queries = DatabaseCaptureQueriesListResultV1Schema.parse(await capture(DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1,
          { source, databaseTarget, page: { limit: 20 } }));
        return { status: status.ok ? { enabled: status.enabled, coverage: status.coverage } : { code: status.code },
          traces: traces.ok ? traces.items.map(row => ({ route: row.endpointRoute, serviceName: row.serviceName })) : { code: traces.code },
          queries: queries.ok ? queries.items.map(row => ({ source: row.source, paired: !!row.executionIdentity })) : { code: queries.code } };
      };
      let traceId = '';
      await waitFor(async () => {
        const requests = DatabaseCaptureTracesListResultV1Schema.parse(await capture(DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1,
          { source, page: { limit: 20 } }));
        if (!requests.ok) return false;
        const request = requests.items.find(row => row.endpointRoute === '/orders');
        if (!request) return false;
        expect(request.serviceName).toBe(telemetryServiceName);
        traceId = request.traceId ?? '';
        return traceId.length > 0;
      }, { context: 'F7 SDK request visible through Traces Action' }).catch(async error => {
        const initial = await diagnostic();
        await fetch(new URL('/checkout', endpoint));
        await fetch(new URL('/flush', endpoint));
        throw new Error(`F7 captured ingestion diagnostic ${JSON.stringify({ initial, afterNewRequest: await diagnostic() })}`, { cause: error });
      });
      const waterfall = DatabaseCaptureTraceGetResultV1Schema.parse(await capture(DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1,
        { source, databaseTarget, traceId, page: { limit: 20 } }));
      expect(waterfall).toMatchObject({ ok: true, traceId, repeatedQueries: [{
        kind: 'suspected_n_plus_one', repetitionCount: 3,
      }] });
      if (!waterfall.ok) throw new Error('F7 selected request waterfall was refused');
      const queries = DatabaseCaptureQueriesListResultV1Schema.parse(await capture(DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1,
        { source, databaseTarget, traceId, page: { limit: 20 } }));
      if (!queries.ok) throw new Error('F7 selected query read was refused');
      expect(queries.items).toHaveLength(3);
      expect(queries.items.every(row => row.source === 'wire')).toBe(true);
      expect(waterfall.repeatedQueries[0]?.observationIds).toEqual(expect.arrayContaining(queries.items.map(row => row.id)));
      expect(waterfall.repeatedQueries[0]?.observationIds).toHaveLength(3);
      const queryId = queries.items[0]!.id;
      const captureSession = await startDatabaseWorkbenchAgent(fixture, testDir);
      agent = captureSession;
      const finding = waterfall.findings?.find(row => row.kind === 'suspected_n_plus_one');
      if (!finding) throw new Error('F7 selected database Capture omitted its N+1 finding');
      expect(finding.verification.readBefore).toMatchObject({ input: { source, databaseTarget, traceId } });
      const { title: findingTitle, evidenceIdentity } = finding;
      const readBefore = finding.verification.readBefore;
      if (readBefore.action !== DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1) throw new Error('Expected the selected trace operand');
      const captureSelection = { ...readBefore.input, source, databaseTarget, findingId: evidenceIdentity };
      const built = await captureSession.execute(DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1, { captureSelection });
      if (!built.ok) throw new Error(`F7 Worktree Capture Brief Build refused (${built.errorCode})`);
      const result = DatabaseFindingBriefBuildResultV1Schema.parse(built.result);
      if (!result.ok) throw new Error(`F7 Worktree Capture finding unavailable (${result.code})`);
      const brief = result.brief;
      expect(brief).toEqual(buildDatabaseFindingBriefV1(finding));
      const expired = await captureSession.execute(DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1, {
        captureSelection: { ...captureSelection, findingId: 'expired-finding' },
      });
      expect(expired).toMatchObject({ ok: true, result: {
        ok: false, code: 'capture_read_expired', reason: 'finding_expired',
      } });
      expect(await captureSession.execute(DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1, {
        captureSelection: { ...captureSelection, traceId: randomUUID() },
      })).toMatchObject({ ok: true, result: { ok: false, code: 'capture_read_expired', reason: 'trace_expired' } });
      {
        const page = { limit: 20 };
        const selected = { source, databaseTarget };
        const reads = [
          { action: DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1, input: { ...selected, traceId, page },
            result: { ok: true, items: expect.arrayContaining([expect.objectContaining({ id: queryId })]) } },
          { action: DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1, input: { ...selected, id: queryId },
            result: { ok: true, detail: expect.any(Object) } },
          { action: DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1, input: { ...selected, traceId, page },
            result: { ok: true, traceId, repeatedQueries: [{ kind: 'suspected_n_plus_one', repetitionCount: 3 }] } },
        ] as const;
        for (const { action, input, result } of reads) {
          expect(await agent.execute(action, input), action).toMatchObject({ ok: true, result });
        }
        expect(await fixture.executeDatabase(DATABASE_ACCESS_SET_ACTION_ID_V1, { target: databaseTarget, agentAccess: 'none' }))
          .toMatchObject({ ok: true, result: { ok: true, agentAccess: 'none' } });
        for (const { action, input } of reads) {
          expect(await agent.execute(action, input), action).toMatchObject({ ok: false, errorCode: 'database_agent_access_none' });
        }
        expect(await agent.execute(DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1, { captureSelection }))
          .toMatchObject({ ok: false, errorCode: 'database_agent_access_none' });
        expect(await agent.execute(DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1, { source, page }))
          .toMatchObject({ ok: true, result: { ok: true, source, items: expect.arrayContaining([
            expect.objectContaining({ traceId, endpointRoute: '/orders', serviceName: telemetryServiceName }),
          ]) } });
        expect(await agent.execute(DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1, { source, page }))
          .toMatchObject({ ok: true, result: { ok: true, source, items: expect.arrayContaining([
            expect.objectContaining({ serviceName: telemetryServiceName, method: 'GET', route: '/orders', requestCount: 1, errorCount: 0 }),
          ]) } });
        expect(await agent.execute(DATABASE_CAPTURE_LOGS_LIST_ACTION_ID_V1, { source, serviceName: telemetryServiceName, page }))
          .toMatchObject({ ok: true, result: { ok: true, source, items: expect.arrayContaining([
            expect.objectContaining({ traceId, source: 'otlp', bodyPrefix: 'Orders query completed', serviceName: telemetryServiceName }),
          ]) } });
        expect(await fixture.executeDatabase(DATABASE_ACCESS_SET_ACTION_ID_V1, { target: databaseTarget, agentAccess: 'read' }))
          .toMatchObject({ ok: true, result: { ok: true, agentAccess: 'read' } });
      }
      const endpoints = DatabaseCaptureEndpointsListResultV1Schema.parse(await capture(DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1,
        { source, page: { limit: 20 } }));
      expect(endpoints).toMatchObject({ ok: true, items: expect.arrayContaining([
        expect.objectContaining({ serviceName: telemetryServiceName, method: 'GET', route: '/orders', requestCount: 1, errorCount: 0 }),
      ]) });
      const logs = DatabaseCaptureLogsListResultV1Schema.parse(await capture(DATABASE_CAPTURE_LOGS_LIST_ACTION_ID_V1,
        { source, serviceName: telemetryServiceName, page: { limit: 20 } }));
      if (!logs.ok) throw new Error(`F7 selected logs read refused (${logs.code})`);
      const ordersLog = logs.items.find(row => row.traceId === traceId);
      expect(ordersLog).toMatchObject({ source: 'otlp', bodyPrefix: 'Orders query completed', serviceName: telemetryServiceName });
      const traceAction = { pluginId, localId: databaseActionLocalIdV1(DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1) };
      const traceInvocation = { action: traceAction, input: { source, traceId, page: { limit: 20 } } };
      const tracePlacement = { externalActionTarget: { kind: 'machine' as const, machineId: project.machineId } };
      const delegatedTrace = await fixture.owner.executeReviewed('action.invoke', traceInvocation, {
        ...tracePlacement, presentUserConfirmation: { actionId: 'action.invoke' },
      });
      expect(delegatedTrace).toMatchObject({ ok: false, errorCode: 'database_target_required' });
      const personTrace = await fixture.owner.executeAsPerson('action.invoke', traceInvocation, tracePlacement,
        { action: traceAction, machineId: project.machineId });
      expect(personTrace.ok).toBe(true);
      if (!personTrace.ok) throw new Error(`F7 Person trace read refused (${personTrace.errorCode})`);
      const appWaterfall = DatabaseCaptureTraceGetResultV1Schema.parse(personTrace.result);
      expect(appWaterfall).toMatchObject({ ok: true, traceId,
        logCorrelations: expect.arrayContaining([expect.objectContaining({ logId: ordersLog?.id, traceId })]),
      });
      const hold = 'DAEMON_RUNTIME_CONTINUITY_HOLD_F7';
      const launch = await fixture.createSessionFromArgv(fixture.machine, [
        '--machine-id', fixture.machine.target.machineId, '--agent', 'claude',
        '--permission-mode', 'read-only', '--approval-profile', 'null', '--prompt', hold,
      ], 'f7-capture-brief-recipient');
      const created = isRecord(launch.data) && launch.data.created === true ? launch.data.session : null;
      if (!launch.ok || launch.kind !== 'session_create' || !isRecord(created) || typeof created.id !== 'string' || !created.id) {
        throw new Error('F7 enrolled CLI did not create its brief recipient');
      }
      const sessionId = created.id;
      expect(launch.data).toMatchObject({ initialInput: { status: 'accepted' } });
      async function deliveredBriefs() {
        const transcript = await fixture.owner.execute('session.transcript.get', {
          sessionId, roles: ['user'], includeStructuredPayload: true,
        });
        if (!transcript.ok) throw new Error(`F7 transcript refused (${transcript.errorCode})`);
        const result = SessionTranscriptGetResultSchema.parse(transcript.result);
        if (!result.ok || 'projection' in result) throw new Error('F7 Session transcript unavailable');
        return result.items.filter(item =>
          item.text?.includes(findingTitle) && JSON.stringify(item).includes(evidenceIdentity));
      }
      try {
        await waitForFakeClaudeRuntimeContinuityEffect({ logPath: claude.logPath, promptMarker: hold });
        const handoff = await fixture.owner.executeAsPerson(SESSION_INPUT_HANDOFF_ACTION_ID_V1, {
          v: 1, sessionChoice: { kind: 'existing', session: sessionId }, delivery: 'send',
          input: { text: brief.text, forgeEvidence: brief.evidence }, idempotencyKey: randomUUID(),
        });
        if (!handoff.ok) throw new Error(`F7 finding handoff refused (${handoff.errorCode})`);
        const sent = SessionInputHandoffResultV1Schema.parse(handoff.result);
        if (sent.kind !== 'sendResult' || !('status' in sent.result) || sent.result.status !== 'accepted') {
          const code = sent.kind === 'sendResult' && 'status' in sent.result && sent.result.status === 'rejected'
            ? sent.result.code : sent.kind;
          throw new Error(`F7 exact finding was not accepted into Pending (${code})`);
        }
        const { localId } = sent.result;
        expect(sent.session.sessionId).toBe(sessionId);
        const statuses = await runWithServerHttpBaseUrl(fixture.server.baseUrl, () =>
          listPendingQueueV2DeliveryStatusesFromServer({ token: fixture.owner.credentials.token, sessionId }));
        expect(statuses.find(row => row.localId === localId))
          .toMatchObject({ requestedAction: { kind: 'enqueue' }, deliveryStatus: { status: 'queued' } });
        expect(await deliveredBriefs()).toHaveLength(0);
      } finally {
        await releaseFakeClaudeRuntimeContinuityTurn(releaseFile);
      }
      await waitFor(async () => (await deliveredBriefs()).length === 1, { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS,
        context: 'F7 selected Capture finding reaches the busy Session once after its turn ends' });
      console.info('F7 selected Capture brief queued during the held turn and reached the same Session once');
      expect(JSON.stringify({ queries, waterfall })).not.toContain('must-be-masked');
      extendedObserving = { requests: 1, executions: 3, retainedWireQueries: queries.items.filter(row => row.source === 'wire').length };
    }

    const beforeLoss = DatabaseCaptureStatusResultV1Schema.parse(await capture(DATABASE_CAPTURE_STATUS_ACTION_ID_V1, { source }));
    if (!beforeLoss.ok) throw new Error(`F7 selected status read refused (${beforeLoss.code})`);
    const { storageDir } = resolvePluginStorePathLayout(fixture.machine.homeDir);
    const storePath = join(storageDir, pluginId, 'databases', 'capture.sqlite');
    await access(storePath);
    const captureStore = new DatabaseSync(storePath);
    // The daemon's recorder writes this WAL database in its own transactions (BEGIN IMMEDIATE). A foreign connection
    // has no busy handler by default, so a DDL statement that lands between two recorder batches fails at once with
    // "database is locked". Wait for the recorder's write lock like any second writer would.
    captureStore.exec(`PRAGMA busy_timeout = ${FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS}`);
    let storeFaultCleanupFailure: unknown;
    try {
      // Fail the real recorder write at SQLite while the launched workload keeps using PostgreSQL.
      captureStore.exec(`CREATE TRIGGER f7_reject_wire BEFORE INSERT ON captureSummaries
        WHEN NEW.source = 'wire' BEGIN SELECT RAISE(FAIL, 'F7 capture storage fault'); END`);
      const forwardedDuringLoss = await fetch(workloadUrl);
      expect(forwardedDuringLoss.status).toBe(200);
      expect(await forwardedDuringLoss.text()).toBe(observedBody);
      await waitFor(async () => {
        const status = DatabaseCaptureStatusResultV1Schema.parse(await capture(DATABASE_CAPTURE_STATUS_ACTION_ID_V1, { source }));
        return status.ok && status.enabled === true && status.coverage.lostObservations > beforeLoss.coverage.lostObservations
          && status.coverage.reason !== null && status.coverage.reason !== 'next_batch_overflow';
      }, { context: 'F7 selected Capture reports the failed Store write while still forwarding' });
    } finally {
      // A failed cleanup is reported beside the step's own failure and never replaces it.
      try { captureStore.exec('DROP TRIGGER IF EXISTS f7_reject_wire'); }
      catch (error) {
        storeFaultCleanupFailure = error;
        console.error('F7 could not remove the injected Store fault', error);
      }
      captureStore.close();
    }
    if (storeFaultCleanupFailure !== undefined) throw storeFaultCleanupFailure;
    const beforeRecovery = await wireRows();
    const recovered = await fetch(workloadUrl);
    expect(recovered.status).toBe(200);
    expect(await recovered.text()).toBe(observedBody);
    await waitFor(async () => (await wireRows()).length > beforeRecovery.length,
      { context: 'F7 selected Capture records again before the Off control' });
    const session = agent ??= await startDatabaseWorkbenchAgent(fixture, testDir);
    const executeSession = async (actionId: Parameters<typeof session.execute>[0], input: unknown) => {
      const result = await session.execute(actionId, input);
      return settleReviewedSessionMcpAction(result, { serverId: fixture.serverId, token: fixture.owner.credentials.token,
        serverHttpBaseUrl: fixture.actionServerApiUrl, execute: fixture.owner.execute,
        decide: artifactId => fixture.owner.executeAsPerson('approval.request.decide', { artifactId, decision: 'approve' }) });
    };
    expect(await executeSession(DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, { project, enabled: false }))
      .toMatchObject({ ok: true, result: { ok: true, enabled: false } });
    expect(await session.execute(DATABASE_CAPTURE_STATUS_ACTION_ID_V1, { source }))
      .toMatchObject({ ok: true, result: { ok: true, source, enabled: false } });
    const running = await fixture.owner.execute('localServices.launcher.snapshot', { machineId: project.machineId, workspaceRoot: root });
    if (!running.ok) throw new Error(`F7 running app read refused (${running.errorCode})`);
    const runningEndpoint = LocalServiceLauncherSnapshotV1Schema.parse(running.result).targets
      .find(row => row.id === service.id)?.endpointUrl;
    if (!runningEndpoint) throw new Error('F7 running app lost its endpoint');
    // Turning capture off must preserve forwarding for the admitted service.
    const beforeRelaying = await wireRows();
    const forwarded = await fetch(new URL(workloadUrl.pathname, runningEndpoint));
    expect(forwarded.ok).toBe(true);
    expect(await forwarded.text()).toBe(observedBody);
    const afterRelaying = await wireRows();
    expect(afterRelaying).toEqual(beforeRelaying);
    const relaying = { requests: 1, retainedWireQueries: afterRelaying.length - beforeRelaying.length };
    let extendedRelaying: typeof extendedObserving;
    if (image) {
      const readWork = async () => {
        const response = await fetch(new URL('/measurement', runningEndpoint));
        expect(response.ok).toBe(true);
        return await response.json() as { requests: number; queries: number };
      };
      const before = await readWork();
      const orders = await fetch(new URL('/orders', runningEndpoint));
      expect(orders.status).toBe(200);
      expect(await orders.json()).toEqual({ ok: true });
      const after = await readWork();
      expect(after).toMatchObject({ requests: before.requests + 1, queries: before.queries + 3 });
      const retained = await wireRows();
      expect(retained).toEqual(beforeRelaying);
      extendedRelaying = { requests: after.requests - before.requests, executions: after.queries - before.queries,
        retainedWireQueries: retained.length - beforeRelaying.length };
    }
    console.info('P5 M4 loaded wire counts', {
      workload: image ? 'checkout simple SELECT and orders parameterized SELECT' : 'sentinel simple SELECT',
      clientVersion,
      nodeVersion: process.version,
      simple: { observing, relaying },
      extended: { observing: extendedObserving, relaying: extendedRelaying },
    });
    expect(await executeSession(DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1,
      { project: { ...project, machineId: randomUUID() }, enabled: true }))
      .toMatchObject({ ok: false, errorCode: 'capture_source_unavailable' });
    const beforeClear = await wireRows();
    expect(beforeClear.length).toBeGreaterThan(0);
    expect(await executeSession(DATABASE_CAPTURE_CLEAR_ACTION_ID_V1,
      { source: { ...source, machineId: randomUUID() } }))
      .toMatchObject({ ok: false, errorCode: 'capture_source_unavailable' });
    expect(await wireRows()).toEqual(beforeClear);
    expect(await executeSession(DATABASE_CAPTURE_CLEAR_ACTION_ID_V1, { source }))
      .toMatchObject({ ok: true, result: { ok: true } });
    expect(await wireRows()).toHaveLength(0);
    const stopped = await fixture.owner.executeReviewed('localServices.actions.stopManaged', {
      requestId: 'f7-stop-app', action: 'stop_managed', target: launch.currentTarget, force: false,
    }, { presentUserConfirmation: { actionId: 'localServices.actions.stopManaged' } });
    if (!stopped.ok) throw new Error(`F7 Stop refused (${stopped.errorCode})`);
    expect(LocalServiceActionResultV1Schema.parse(stopped.result).status).toBe('succeeded');
    expect(await executeSession(DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, { project, enabled: true }))
      .toMatchObject({ ok: true, result: { ok: true, enabled: true } });
    console.info('F7 selected Session Configure and Clear passed with unrelated-scope refusals');
    const restarted = await fixture.owner.executeReviewed('localServices.launcher.start', { machineId: project.machineId,
      targetId: service.id, workspace: service.workspace, declaration: service.declaration },
      { presentUserConfirmation: { actionId: 'localServices.launcher.start' } });
    if (!restarted.ok) throw new Error(`F7 Restart refused (${restarted.errorCode})`);
    const replay = DaemonLocalServiceLauncherStartResponseV1Schema.parse(restarted.result);
    expect(replay.status).toBe('succeeded');
    if (image && tls && checkouts) {
      const provenance = async () => {
        const snapshot = await fixture.owner.execute('localServices.launcher.snapshot', { machineId: project.machineId, workspaceRoot: root });
        if (!snapshot.ok) throw new Error(`F7 service snapshot refused (${snapshot.errorCode})`);
        const url = LocalServiceLauncherSnapshotV1Schema.parse(snapshot.result).targets.find(row => row.id === service.id)?.endpointUrl;
        if (!url) throw new Error('F7 wire replay is waiting for its service endpoint');
        const response = await fetch(new URL('/f7/database-provenance', url));
        if (!response.ok) throw new Error('F7 wire replay is waiting for its native database');
        return await response.json() as { port: number; fixtureUrlDigest: string; ssl: boolean };
      };
      let relayPort = 0;
      const original = new URL(fixture.postgres.selectedDatabaseUrl);
      await waitFor(async () => {
        const live = await provenance();
        relayPort = live.port;
        return relayPort > 0 && relayPort !== Number(original.port) && live.ssl === false;
      }, { context: 'F7 restarted workload reaches PostgreSQL through its assigned recorder' });
      const relayUrl = new URL(original);
      relayUrl.port = String(relayPort);
      relayUrl.searchParams.set('application_name', 'dbw_f7_native_wire');
      const pg = createRequire(join(checkouts.path, 'capture-app', 'app.cjs'))('pg') as NativePostgres;
      const connection = { connectionString: relayUrl.href };
      const client = new pg.Client(connection);
      let failedTransactionId: string | null | undefined;
      const waitForCapturedQuery = async (matches: (shape: string) => boolean, context: string) => {
        let selected: Extract<ReturnType<typeof DatabaseCaptureQueriesListResultV1Schema.parse>, { ok: true }>['items'][number] | undefined;
        await waitFor(async () => {
          const result = DatabaseCaptureQueriesListResultV1Schema.parse(await capture(DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1,
            { source, databaseTarget, page: { limit: 20 } }));
          if (!result.ok) throw new Error(`F7 capture query read refused (${result.code})`);
          selected = result.items.find(row => typeof row.shape === 'string' && matches(row.shape));
          return selected !== undefined;
        }, { context });
        if (!selected) throw new Error('F7 observation disappeared after readback');
        return selected;
      };
      await waitForCapturedQuery(shape => shape.startsWith('select ssl from pg_stat_ssl'), 'F7 restarted service provenance is recorded');
      await client.connect();
      try {
        await client.query('BEGIN');
        await waitForCapturedQuery(shape => shape === 'begin', 'F7 transaction Begin is recorded');
        await client.query('INSERT INTO sentinel VALUES (57, \'rolled back\')');
        await waitForCapturedQuery(shape => shape.startsWith('insert into sentinel'), 'F7 transaction write is recorded');
        await expect(client.query('SELECT 1 / 0 AS dbw_f7_transaction_failure')).rejects.toMatchObject({ code: '22012' });
        const errorQuery = await waitForCapturedQuery(shape => shape.includes('dbw_f7_transaction_failure'),
          'F7 transaction failure is retained through the public Action');
        expect(errorQuery).toMatchObject({ outcome: 'error', transactionId: expect.any(String) });
        failedTransactionId = errorQuery.transactionId;
        expect(DatabaseCaptureQueryGetResultV1Schema.parse(await capture(DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1,
          { source, databaseTarget, id: errorQuery.id }))).toMatchObject({
          ok: true, detail: { error: { code: '22012', message: '[redacted]' }, transactionId: errorQuery.transactionId },
        });
        await client.query('ROLLBACK');
        await waitForCapturedQuery(shape => shape === 'rollback', 'F7 transaction Rollback is recorded');
        expect(await fixture.postgres.sql('dbw_selected', 'SELECT count(*) FROM sentinel WHERE id = 57')).toBe('0');
        // The pg client sends its ordinary PostgreSQL CancelRequest to the same relay port.
        const canceller = new pg.Client(connection);
        let query: NativeQuery | undefined;
        const cancelled = new Promise<string | undefined>(resolve => {
          query = new pg.Query({ text: 'SELECT pg_sleep(600) AS dbw_f7_cancelled' }, error => resolve(error?.code));
          client.query(query);
        });
        const activity = `datname = 'dbw_selected' AND application_name = 'dbw_f7_native_wire' AND state = 'active' AND query LIKE '%dbw_f7_cancelled%'`;
        try {
          await waitFor(async () => await fixture.postgres.sql('dbw_neighbor', `SELECT count(*) FROM pg_stat_activity WHERE ${activity}`) === '1',
            { context: 'F7 statement is active before its native cancel' });
          if (!query) throw new Error('F7 cancel query was not submitted');
          // pg opens only the CancelRequest connection here. PostgreSQL closes it after receiving the packet.
          const cancelSocketEnded = once(canceller.connection, 'end');
          canceller.cancel(client, query);
          await cancelSocketEnded;
          await waitFor(async () => await fixture.postgres.sql('dbw_neighbor', `SELECT count(*) FROM pg_stat_activity WHERE ${activity}`) === '0',
            { context: 'F7 CancelRequest reached the original backend' });
          expect(await cancelled).toBe('57014');
          const cancelledQuery = await waitForCapturedQuery(shape => shape.includes('dbw_f7_cancelled'),
            'F7 native cancellation is retained through the public Action');
          expect(DatabaseCaptureQueryGetResultV1Schema.parse(await capture(DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1,
            { source, databaseTarget, id: cancelledQuery.id }))).toMatchObject({
            ok: true, detail: { error: { code: '57014', message: '[redacted]' } },
          });
          expect((await client.query('SELECT 1 AS value')).rows).toEqual([{ value: 1 }]);
        } finally {
          await fixture.postgres.sql('dbw_neighbor', `SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE ${activity}`);
          await cancelled;
        }
      } finally { await client.end(); }
      console.info('P5 F7 reviewed native transaction error, rollback and CancelRequest passed');

      async function stopService(target: typeof replay.currentTarget) {
        if (!target) throw new Error('F7 Start omitted its managed target');
        const stopped = await fixture.owner.executeReviewed('localServices.actions.stopManaged', {
          requestId: randomUUID(), action: 'stop_managed', target, force: false,
        }, { presentUserConfirmation: { actionId: 'localServices.actions.stopManaged' } });
        expect(stopped).toMatchObject({ ok: true, result: { status: 'succeeded' } });
      }
      await stopService(replay.currentTarget);
      await waitFor(() => new Promise<boolean>((resolve, reject) => {
        const socket = createConnection({ host: '127.0.0.1', port: relayPort });
        socket.once('connect', () => { socket.destroy(); resolve(false); });
        socket.once('error', (error: NodeJS.ErrnoException) => {
          if (error.code === 'ECONNREFUSED') resolve(true);
          else reject(error);
        });
      }), { context: 'F7 reviewed Stop releases the stopped service’s relay listener' });

      const localEnvironmentPath = join(root, '.env.local');
      const localEnvironment = await readFile(localEnvironmentPath, 'utf8');
      const startWithOriginalUrl = async (url: URL, expectedSsl: boolean, captureCause: string, context: string) => {
        await writeFile(localEnvironmentPath, localEnvironment.replace(/^DATABASE_URL=.*$/m, () => `DATABASE_URL=${url.href}`), { mode: 0o600 });
        const started = await fixture.owner.executeReviewed('localServices.launcher.start', {
          machineId: project.machineId, targetId: service.id, workspace: service.workspace, declaration: service.declaration,
        }, { presentUserConfirmation: { actionId: 'localServices.launcher.start' } });
        if (!started.ok) throw new Error(`F7 pass-through Start refused (${started.errorCode})`);
        const launch = DaemonLocalServiceLauncherStartResponseV1Schema.parse(started.result);
        expect(launch.status).toBe('succeeded');
        const expectedDigest = createHash('sha256').update(url.href).digest('hex');
        await waitFor(async () => {
          const live = await provenance();
          return live.port === Number(url.port) && live.fixtureUrlDigest === expectedDigest && live.ssl === expectedSsl;
        }, { context });
        const snapshot = await fixture.owner.execute('localServices.launcher.snapshot', { machineId: project.machineId, workspaceRoot: root });
        if (!snapshot.ok) throw new Error(`F7 pass-through service snapshot refused (${snapshot.errorCode})`);
        expect(LocalServiceLauncherSnapshotV1Schema.parse(snapshot.result).targets.find(row => row.id === service.id))
          .toMatchObject({ diagnostics: expect.arrayContaining([
            expect.objectContaining({ code: captureCause, severity: 'warning' }),
          ]) });
        return launch.currentTarget;
      };

      const tlsUrl = new URL(original);
      tlsUrl.searchParams.set('sslmode', 'verify-ca');
      tlsUrl.searchParams.set('sslrootcert', tls.caCertificatePath);
      await stopService(await startWithOriginalUrl(tlsUrl, true, 'tls_required', 'F7 TLS-required URL reaches PostgreSQL unchanged'));

      const hostOverrideUrl = new URL(original);
      hostOverrideUrl.searchParams.set('hostaddr', '127.0.0.1');
      await stopService(await startWithOriginalUrl(hostOverrideUrl, false, 'host_override', 'F7 unsafe host override reaches PostgreSQL unchanged'));
      const sqlite = new DatabaseSync(storePath, { readOnly: true });
      try {
        expect(sqlite.prepare('SELECT outcome FROM captureSummaries WHERE id = ? AND kind = ?')
          .get(failedTransactionId ?? '', 'transaction')).toMatchObject({ outcome: 'rollback' });
      } finally { sqlite.close(); }
      console.info('P5 F7 wire matrix passed: rollback, native cancel, managed Stop, TLS and host override');

      const member = await fixture.createAccount('capture-member');
      const ownerId = readAccountIdFromToken(fixture.owner.credentials.token);
      const memberId = readAccountIdFromToken(member.credentials.token);
      if (!ownerId || !memberId || memberId === ownerId) throw new Error('F7 Machine Use needs a distinct Account');
      const created = await fixture.owner.executeAsPerson('teams.create', {
        v: 1, name: 'F7 Machine users', initialOwnerAccountId: ownerId, requestKey: randomUUID(),
      });
      if (!created.ok) throw new Error(`F7 Machine Use Team creation refused (${created.errorCode})`);
      const team = TeamSummaryV1Schema.parse(created.result);
      expect(await fixture.owner.executeAsPerson('teams.members.add', {
        v: 1, teamId: team.id, accountId: memberId, role: 'member', historyAccess: 'all_existing',
      })).toMatchObject({ ok: true });
      const statusAction = { pluginId, localId: databaseActionLocalIdV1(DATABASE_CAPTURE_STATUS_ACTION_ID_V1) };
      const memberTarget = { kind: 'machine' as const, machineId: project.machineId };
      const invokeStatus = (requester: typeof member, selectedSource: typeof source, presented = true) => requester.executeAsPerson('action.invoke',
        { action: statusAction, input: { source: selectedSource } }, { externalActionTarget: memberTarget },
        presented ? { action: statusAction, machineId: project.machineId } : undefined);
      // A caller without Use cannot acquire the rendered Machine control.
      const beforeGrant = await invokeStatus(member, source, false);
      expect(beforeGrant.ok).toBe(false);
      expect(await fixture.owner.executeAsPerson('machines.access.grant.set', {
        ...fixture.machine.target, principal: { kind: 'account', accountId: memberId }, level: 'view',
      })).toMatchObject({ ok: true, result: { kind: 'saved' } });
      const memberAccess = () => member.execute('machines.access.grants.list', fixture.machine.target);
      const initialAccess = await memberAccess();
      if (initialAccess.ok && MachineAccessGrantsListResponseV1Schema.parse(initialAccess.result).access?.accessState === 'key_pending') {
        await fixture.owner.executeAsPerson('machines.access.prepareKeys', fixture.machine.target);
      }
      expect(await memberAccess()).toMatchObject({ ok: true, result: { access: { role: 'use', accessState: 'ready' } } });
      const outsider = await fixture.createAccount('capture-outsider');
      expect((await invokeStatus(outsider, source, false)).ok).toBe(false);
      console.info('P5 F7 signed person Machine Use ready and foreign Account refused');
      const admitted = await invokeStatus(member, source);
      expect.soft(admitted, admitted.ok ? undefined : `F7 member Capture Status refused (${admitted.errorCode})`)
        .toMatchObject({ ok: true, result: { ok: true, source } });
      const wrongSource = await invokeStatus(member, { ...source, machineId: randomUUID() });
      expect.soft(wrongSource).toMatchObject({ ok: false, errorCode: 'capture_source_unavailable' });
      if (admitted.ok && !wrongSource.ok && wrongSource.errorCode === 'capture_source_unavailable') {
        console.info('P5 F7 distinct Account Machine Use approval and wrong-source refusal passed');
      }

      const neighbor = checkouts.repository;
      await mkdir(join(neighbor, '.happier'), { recursive: true });
      await writeFile(join(neighbor, '.happier/project.json'), serviceConfig);
      await writeFile(join(neighbor, '.env'), `DATABASE_URL=${fixture.postgres.neighborDatabaseUrl}\n`, { mode: 0o600 });
      const neighborOpen = await fixture.owner.executeReviewed('projects.open', {
        ...fixture.machine.target, source: { kind: 'folder', path: neighbor }, materialization: { kind: 'attach' },
      }, { presentUserConfirmation: { actionId: 'projects.open' } });
      if (!neighborOpen.ok) throw new Error(`F7 neighbor Project Open refused (${neighborOpen.errorCode})`);
      const opened = OpenProjectResultV1Schema.parse(neighborOpen.result);
      if (opened.kind !== 'opened' || !opened.facts?.projectKey) throw new Error('F7 neighbor did not open');
      expect(opened.workspace.workspaceId).not.toBe(source.workspaceId);
      const neighborProject = { ...project, projectId: opened.facts.projectKey };
      expect(DatabaseCaptureConfigureResultV1Schema.parse(await capture(DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1,
        { project: neighborProject, enabled: true }))).toMatchObject({ ok: true, enabled: true });
      const readNeighborService = async () => {
        const snapshot = await fixture.owner.execute('localServices.launcher.snapshot', { machineId: project.machineId, workspaceRoot: neighbor });
        if (!snapshot.ok) throw new Error(`F7 neighbor snapshot refused (${snapshot.errorCode})`);
        return LocalServiceLauncherSnapshotV1Schema.parse(snapshot.result).targets
          .find(row => row.declaration?.selection.kind === 'manifest' && row.declaration.selection.name === serviceName);
      };
      const neighborService = await readNeighborService();
      if (!neighborService) throw new Error('F7 launcher omitted the neighbor Service');
      const neighborStart = await fixture.owner.executeReviewed('localServices.launcher.start', {
        machineId: project.machineId, targetId: neighborService.id, workspace: neighborService.workspace, declaration: neighborService.declaration,
      }, { presentUserConfirmation: { actionId: 'localServices.launcher.start' } });
      if (!neighborStart.ok) throw new Error(`F7 neighbor Start refused (${neighborStart.errorCode})`);
      const managedNeighbor = DaemonLocalServiceLauncherStartResponseV1Schema.parse(neighborStart.result);
      expect(managedNeighbor.status).toBe('succeeded');
      let neighborEndpoint: URL | undefined;
      await waitFor(async () => {
        const endpointUrl = (await readNeighborService())?.endpointUrl;
        if (!endpointUrl) return false;
        neighborEndpoint = new URL('/checkout', endpointUrl);
        return (await fetch(neighborEndpoint)).ok;
      }, { context: 'F7 neighbor Service reaches native PostgreSQL' });
      if (!neighborEndpoint) throw new Error('F7 neighbor omitted its live endpoint');

      const removalStore = new DatabaseSync(storePath, { readOnly: true });
      try {
        const observationIds = (physicalRoot: string) => removalStore.prepare(`SELECT summaries.id
          FROM captureWorktrees AS roots JOIN captureSummaries AS summaries USING (worktree)
          WHERE roots.physicalRoot = ? AND summaries.source = 'wire' ORDER BY summaries.id`).all(physicalRoot).map(row => row.id);
        await waitFor(() => observationIds(neighbor).length > 0, { context: 'F7 neighbor retained a wire query before removal' });
        const retainedNeighbor = observationIds(neighbor);
        expect(observationIds(root)).toContain(failedTransactionId);
        const removed = await fixture.owner.executeReviewed('scm.worktree.remove', {
          cwd: root, worktreePath: root, confirmed: true, authorizationToken: SCM_WORKTREE_REMOVE_AUTHORIZATION_TOKEN,
        }, { presentUserConfirmation: { actionId: 'scm.worktree.remove' }, externalActionTarget: {
          kind: 'machine', machineId: project.machineId, project: { machineId: project.machineId, directory: root },
        } });
        if (!removed.ok) throw new Error(`F7 Worktree removal Action refused (${removed.errorCode})`);
        const removal = ScmWorktreeRemoveResponseSchema.parse(removed.result);
        if (!removal.success) throw new Error(`F7 Worktree removal refused (${removal.errorCode ?? 'no error code'})`);
        await expect(access(root)).rejects.toMatchObject({ code: 'ENOENT' });
        await waitFor(() => !removalStore.prepare('SELECT 1 FROM captureWorktrees WHERE physicalRoot = ?').get(root),
          { context: 'F7 scoped removal releases the selected root’s capture retention' });
        expect(removalStore.prepare('SELECT 1 FROM captureSummaries WHERE id = ?').get(failedTransactionId ?? '')).toBeUndefined();
        expect(observationIds(neighbor)).toEqual(retainedNeighbor);
        expect((await fetch(neighborEndpoint)).ok).toBe(true);
        await waitFor(() => observationIds(neighbor).length > retainedNeighbor.length,
          { context: 'F7 neighbor still records after scoped removal' });
      } finally { removalStore.close(); }
      await stopService(managedNeighbor.currentTarget);
      console.info('P5 F7 reviewed scoped Worktree removal and live neighbor passed');
    }
  } finally {
    try { try { await agent?.stop(); } finally { try { await startedFixture?.stop(); } finally { await tls?.cleanup(); } } }
    finally {
      try { await checkouts?.cleanup(); }
      finally { if (image && imageBuilt) await execute('docker', ['image', 'rm', image], dockerOptions); }
    }
  }
});
