import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect } from 'vitest';
import { z } from 'zod';

import {
  DATABASE_ACCESS_SET_ACTION_ID_V1, DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1,
  DATABASE_CAPTURE_RESOURCE_REF_V1, DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1, DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1,
  DATABASE_STATS_READ_ACTION_ID_V1, DatabaseCaptureConfigureResultV1Schema, DatabaseCaptureQueriesListResultV1Schema,
  DatabaseCaptureTracesListResultV1Schema, DatabaseCaptureTraceGetResultV1Schema, databaseActionLocalIdV1, type DatabaseActionIdV1,
} from '@happier-dev/database-protocol';
import { DatabaseOperationResultV1Schema, DatabaseWorktreeTargetV1Schema } from '@happier-dev/plugin-sdk/database';
import { SESSION_INPUT_HANDOFF_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DaemonLocalServiceLauncherStartResponseV1Schema, LocalServiceLauncherSnapshotV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { LocalServiceActionResultV1Schema } from '@happier-dev/protocol/local/services/actions/v1';
import { SessionInputHandoffResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputHandoffV1';

import { buildDatabaseFindingBriefV1 } from '../../../plugins/database-workbench/src/insights/brief';
import { sanitizeDockerEnv } from '../../scripts/extended-db-docker.plan.mjs';
import { installDatabaseCapturePluginFixture, type startDatabaseWorkbenchInsightsFixture } from './databaseWorkbench';
import { repoRootDir } from './paths';
import { FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS } from './fakeClaude';
import { readDecryptedSessionMetadataV2 } from './sessionHandoffMetadata';
import { startSessionMcpAgent } from './sessionMcpAgent';
import { waitFor } from './timing';

const docker = promisify(execFile);
const PendingWrite = z.object({
  tool: z.literal('Write'),
  arguments: z.object({ file_path: z.string() }),
  turnId: z.string().optional(),
  nativeChoices: z.object({ requirementId: z.string() }).optional(),
});
const AgentState = z.object({ requests: z.record(z.string(), z.unknown()).optional() });

export async function exerciseShipCapture<T>(
  fixture: Awaited<ReturnType<typeof startDatabaseWorkbenchInsightsFixture>>,
  testDir: string,
  withSession: (agent: Awaited<ReturnType<typeof startSessionMcpAgent>>) => Promise<T>,
) {
  const { machine, owner } = fixture;
  const root = machine.workspaceDir;
  const app = join(root, 'ship-capture');
  const appFile = join(app, 'app.cjs');
  const serviceName = 'capture';
  const image = `happier-dbw-ship:${randomUUID()}`;
  const dockerOptions = { env: sanitizeDockerEnv(process.env) };
  const manifest = join(root, '.happier/project.json');
  const existing = JSON.parse(await readFile(manifest, 'utf8'));
  const project = { serverId: fixture.serverId, machineId: machine.target.machineId, projectId: fixture.scope.projectKey };
  const source = { kind: 'worktree' as const, ...project, workspaceId: fixture.scope.workspace.workspaceId };
  const page = { limit: 20 };

  const snapshot = async () => {
    const read = await owner.execute('localServices.launcher.snapshot', {
      machineId: project.machineId, workspaceRoot: root,
    });
    if (!read.ok) throw new Error(`Ship launcher read refused (${read.errorCode})`);
    return LocalServiceLauncherSnapshotV1Schema.parse(read.result);
  };
  const invoke = async (actionId: DatabaseActionIdV1, input: unknown) => {
    const action = { pluginId: DATABASE_CAPTURE_RESOURCE_REF_V1.pluginId, localId: databaseActionLocalIdV1(actionId) };
    const placement = { externalActionTarget: { kind: 'machine' as const, machineId: project.machineId } };
    const result = actionId === DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1
      ? await owner.executeReviewed('action.invoke', { action, input }, { ...placement, presentUserConfirmation: { actionId: 'action.invoke' } })
      : await owner.executeAsPerson('action.invoke', { action, input }, placement, { action, machineId: project.machineId });
    if (!result.ok) throw new Error(`Ship Capture ${actionId} refused (${result.errorCode})`);
    return result.result;
  };

  await mkdir(app);
  await docker('docker', ['build', '--tag', image, join(repoRootDir(), 'apps/cli/src/deployments/testkit/telemetryApp')], dockerOptions);
  try {
    const { stdout } = await docker('docker', ['create', image], dockerOptions);
    const container = stdout.trim();
    try {
      await docker('docker', ['cp', `${container}:/app/.`, app], dockerOptions);
    } finally {
      await docker('docker', ['rm', container], dockerOptions);
    }
    await writeFile(manifest, JSON.stringify({
      ...existing, worktreePorts: { enabled: true, slots: 1 },
      services: { ...existing.services, [serviceName]: { source: {
        kind: 'command', command: `${JSON.stringify(process.execPath)} ${JSON.stringify(appFile)}`,
      }, runtime: { portSlot: 0 } } },
    }));
    await installDatabaseCapturePluginFixture({ testDir, daemonPort: machine.daemon.state.httpPort,
      controlToken: machine.daemon.state.controlToken });
    const service = (await snapshot()).targets.find(row => row.declaration?.selection.kind === 'manifest'
      && row.declaration.selection.name === serviceName);
    if (!service?.declaration) throw new Error('Ship Capture service is missing its launcher declaration');
    const target = DatabaseWorktreeTargetV1Schema.parse({ ...fixture.scope,
      source: { kind: 'service', serviceId: service.id, variable: 'DATABASE_URL' } });
    expect(await fixture.executeDatabase(DATABASE_ACCESS_SET_ACTION_ID_V1, { target, agentAccess: 'read' }))
      .toMatchObject({ ok: true, result: { ok: true, agentAccess: 'read' } });

    let managed: ReturnType<typeof DaemonLocalServiceLauncherStartResponseV1Schema.parse>['currentTarget'];
    async function stop() {
      if (!managed) return;
      const result = await owner.executeReviewed('localServices.actions.stopManaged', {
        requestId: randomUUID(), action: 'stop_managed', target: managed, force: false,
      }, { presentUserConfirmation: { actionId: 'localServices.actions.stopManaged' } });
      if (!result.ok) throw new Error(`Ship Capture stop refused (${result.errorCode})`);
      expect(LocalServiceActionResultV1Schema.parse(result.result)).toMatchObject({ status: 'succeeded' });
      managed = undefined;
    }
    const start = async () => {
      const result = await owner.executeReviewed('localServices.launcher.start', {
        machineId: project.machineId, targetId: service.id, workspace: service.workspace, declaration: service.declaration,
      }, { presentUserConfirmation: { actionId: 'localServices.launcher.start' } });
      if (!result.ok) throw new Error(`Ship Capture start refused (${result.errorCode})`);
      const launch = DaemonLocalServiceLauncherStartResponseV1Schema.parse(result.result);
      if (launch.status !== 'succeeded' || !launch.currentTarget) throw new Error('Ship Capture start omitted its managed service');
      managed = launch.currentTarget;
      let endpoint = '';
      await waitFor(async () => {
        endpoint = (await snapshot()).targets.find(row => row.id === service.id)?.endpointUrl ?? '';
        return Boolean(endpoint) && (await fetch(new URL('/health', endpoint)).catch(() => undefined))?.ok === true;
      }, { context: 'Ship Capture workload readiness' });
      return endpoint;
    };
    const request = async (endpoint: string, pathname: string) => {
      const response = await fetch(new URL(pathname, endpoint));
      expect(response.status).toBe(200);
      return response.json();
    };
    const traces = async () => {
      const result = DatabaseCaptureTracesListResultV1Schema.parse(await invoke(
        DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1, { source, page }));
      if (!result.ok) throw new Error(`Ship Capture traces refused (${result.code})`);
      return result.items.filter(trace => trace.endpointRoute === '/orders' && trace.serviceName === serviceName);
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
      const configured = await invoke(DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, { project, enabled: true });
      expect(DatabaseCaptureConfigureResultV1Schema.parse(configured)).toMatchObject({ ok: true, enabled: true });
      await stop();
      let endpoint = await start();
      await request(endpoint, '/orders');
      await request(endpoint, '/orders');
      await request(endpoint, '/flush');

      await waitFor(async () => (await traces()).length === 2, { context: 'Both orders requests reach Capture' });
      const beforeTraces = await traces();
      for (const recorded of beforeTraces) {
        const queries = DatabaseCaptureQueriesListResultV1Schema.parse(await invoke(
          DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1, { source, databaseTarget: target, traceId: recorded.traceId, page }));
        if (!queries.ok) throw new Error(`Ship Capture queries refused (${queries.code})`);
        expect(queries.items).toHaveLength(3);
        expect(queries.items.every(row => row.source === 'wire')).toBe(true);
      }

      const traceId = beforeTraces[0]!.traceId;
      expect((await trace(traceId)).repeatedQueries).toMatchObject([{ kind: 'suspected_n_plus_one', repetitionCount: 3 }]);
      const requestTrace = DatabaseCaptureTraceGetResultV1Schema.parse(await invoke(
        DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1, { source, traceId, page }));
      if (!requestTrace.ok) throw new Error(`Ship request trace refused (${requestTrace.code})`);
      const finding = requestTrace.findings?.find(row => row.kind === 'suspected_n_plus_one');
      if (!finding) throw new Error('The selected trace omitted the N+1 finding');
      const brief = buildDatabaseFindingBriefV1(finding);
      const agent = await startSessionMcpAgent({ testDir, directory: root, daemonState: machine.daemon.state,
        executeAsPerson: owner.executeAsPerson, repair: { prompt: finding.title, path: appFile, replacements: [
          { from: 'for (const id of checkout ? [] : [1, 2, 3])', to: 'for (const ids of checkout ? [] : [[1, 2, 3]])' },
          { from: 'SELECT $1::integer AS id', to: 'SELECT unnest($1::integer[]) AS id' },
          { from: '`, [id]);', to: '`, [ids]);' },
        ] } });
      try {
        const handoff = await owner.execute(SESSION_INPUT_HANDOFF_ACTION_ID_V1, {
          v: 1, sessionChoice: { kind: 'existing', session: agent.sessionId }, delivery: 'send',
          input: { text: brief.text, forgeEvidence: brief.evidence }, idempotencyKey: randomUUID(),
        });
        if (!handoff.ok) throw new Error(`Ship investigation handoff refused (${handoff.errorCode})`);
        expect(SessionInputHandoffResultV1Schema.parse(handoff.result)).toMatchObject({
          kind: 'sendResult', session: { sessionId: agent.sessionId }, result: { status: 'accepted' },
        });
        const readPendingWrite = async () => {
          const snapshot = await readDecryptedSessionMetadataV2({
            baseUrl: fixture.server.baseUrl, token: owner.auth.token, sessionId: agent.sessionId,
            includeAgentState: true, machineKeys: [owner.auth.accountMachineKey],
          });
          const state = AgentState.safeParse(snapshot.agentState);
          if (!state.success) return undefined;
          for (const [requestId, value] of Object.entries(state.data.requests ?? {})) {
            const request = PendingWrite.safeParse(value);
            if (request.success && request.data.arguments.file_path === appFile) return { requestId, ...request.data };
          }
        };
        let pending: Awaited<ReturnType<typeof readPendingWrite>>;
        await waitFor(async () => Boolean(pending = await readPendingWrite()), {
          timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'The Session asks to write the captured workload',
        });
        if (!pending) throw new Error('The Session omitted the workload repair permission');
        const approved = await owner.executeReviewed('session.permission.respond', {
          sessionId: agent.sessionId, requestId: pending.requestId, turnId: pending.turnId,
          ...(pending.nativeChoices
            ? { nativeChoice: { requirementId: pending.nativeChoices.requirementId, choiceId: 'allow' } }
            : { decision: 'allow' }),
        }, { presentUserConfirmation: { actionId: 'session.permission.respond' } });
        expect(approved).toMatchObject({ ok: true, result: { ok: true } });
        await waitFor(async () => (await readFile(appFile, 'utf8')).includes('database.query(`SELECT unnest('),
          { context: 'The Session applies the one-query repair' });

        await stop();
        endpoint = await start();
        await request(endpoint, '/orders');
        expect(await request(endpoint, '/measurement')).toMatchObject({ requests: 1, queries: 1 });
        await request(endpoint, '/flush');
        const baseline = new Set(beforeTraces.map(row => row.traceId));
        await waitFor(async () => (await traces()).some(row => !baseline.has(row.traceId)),
          { context: 'Ship repaired request reaches Capture' });
        const repaired = (await traces()).find(row => !baseline.has(row.traceId));
        if (!repaired) throw new Error('Ship Capture omitted the repaired request');
        expect((await trace(repaired.traceId)).repeatedQueries).toEqual([]);

        const stats = await agent.execute(DATABASE_STATS_READ_ACTION_ID_V1, { operation: 'stats.read', target,
          request: { kind: 'stats.read', group: 'tables', selection: { relation: { schema: 'public', name: 'sentinel' } } } });
        if (!stats.ok) throw new Error(`Ship repaired Worktree Stats refused (${stats.errorCode})`);
        expect(DatabaseOperationResultV1Schema.parse(stats.result)).toMatchObject({
          ok: true, observation: { status: 'available', scope: { database: 'dbw_started' } },
        });
        return await withSession(agent);
      } finally {
        await agent.stop();
      }
    } finally {
      await stop();
    }
  } finally {
    await docker('docker', ['image', 'rm', image], dockerOptions);
  }
}
