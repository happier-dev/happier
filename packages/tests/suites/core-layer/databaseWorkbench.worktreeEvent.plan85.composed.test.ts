import { AutomationEventActionHttpPathsV1, AutomationEventAdmitHttpRequestV1Schema } from '@happier-dev/protocol/automations/event';
import { AutomationDefinitionListResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { projectAutomationDatabaseFindingSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { PluginEventAutomationSetupResultV1Schema } from '@happier-dev/protocol/automations/event-setup-result';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityMaterializationsReadActionOutputV1Schema } from '@happier-dev/protocol/plugins/availability/actions';
import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { LocalServiceActionResultV1Schema } from '@happier-dev/protocol/local/services/actions/v1';
import { MachineResourcesPolicyGetResultV1Schema, MachineResourcesPolicyMutationResultV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { addFriend, setUsername } from '../../src/testkit/socialFriends';
import { WorkflowActionOutputSchemasV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { DATABASE_FINDING_EVENT_REF, DATABASE_FINDING_SETUP_LOCAL_ID } from '../../../plugins/database-workbench/src/insights/events';
import { fetchJson } from '../../src/testkit/http';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';
import {
  DATABASE_ACCESS_SET_ACTION_ID_V1, DATABASE_CAPTURE_CLEAR_ACTION_ID_V1, DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1,
  DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1,
  DATABASE_CAPTURE_RESOURCE_REF_V1,
  DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1, DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1,
  DatabaseCaptureConfigureResultV1Schema, DatabaseCaptureQueriesListResultV1Schema,
  DatabaseCaptureTracesListResultV1Schema, DatabaseCaptureTraceGetResultV1Schema,
  databaseActionLocalIdV1,
} from '@happier-dev/database-protocol';
import { DatabaseWorktreeTargetV1Schema } from '@happier-dev/plugin-sdk/database';
import { ACTION_OPERATION_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';
import { sanitizeDockerEnv } from '../../scripts/extended-db-docker.plan.mjs';
import { LocalServiceLauncherSnapshotV1Schema,
  DaemonLocalServiceLauncherStartResponseV1Schema, type DaemonLocalServiceLauncherSnapshotRequestV1 } from '@happier-dev/protocol/local/services/launcher/v1';
import { installAppCaptureRuntimeFixture, installDatabaseCapturePluginFixture, installDatabaseWorkbenchPluginFixture, startDatabaseWorkbenchInsightsFixture } from '../../src/testkit/databaseWorkbench';
import { installBundledPluginUiDeclarationsForTest } from '../../../../apps/ui/sources/dev/testkit/mocks/bundledPluginUiAssets';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { repoRootDir } from '../../src/testkit/paths';
import { connectEncryptedClaudeAccount, readClaudeSignInDeclaration } from '../../src/testkit/encryptedClaudeAccount';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { bindSessionMcpAgent, settleReviewedSessionMcpAction } from '../../src/testkit/sessionMcpAgent';
import { createRunDirs } from '../../src/testkit/runDir';
import { readDaemonState } from '../../src/testkit/daemon/daemon';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });
const execute = promisify(execFile);
const guestAccountMode = process.env.HAPPIER_TEST_GUEST_FINDING_MODE === 'e2ee' ? 'e2ee' : 'plain';
const plainAccount = guestAccountMode === 'plain' ? { encryptionMode: 'plain' as const } : {};

it('runs each Worktree finding under the Account that started its Service', async () => {
  onTestFinished(await installAppCaptureRuntimeFixture());
  installBundledPluginUiDeclarationsForTest([await readClaudeSignInDeclaration()]);
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const testDir = run.testDir('dbw-worktree-event-plan85');
  const vendor = await createIsolatedFakeClaudeControlShim({ testDir, invocationId: randomUUID(),
    scenario: 'session-mcp-tool', captureEnvironmentKeys: [], logFullStdin: false });
  const admitPath = AutomationEventActionHttpPathsV1['automation.event.admit'];
  const findingAdmissions: (number | null)[] = [];
  const fixture = await startDatabaseWorkbenchInsightsFixture({
    testDir,
    accountEncryptionMode: plainAccount.encryptionMode,
    daemonAuthentication: 'existing-terminal',
    serverEnv: {
      HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: guestAccountMode,
      HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
    },
    daemonEnv: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_CLAUDE_PATH: vendor.executablePath },
    guestReachableHome: { host: '127.0.0.1' },
    captureRequestBody: request => request.path === admitPath,
    beforeForwardResponse(request) {
      if (request.path !== admitPath || !request.body?.complete || request.body.truncated) return;
      const admission = AutomationEventAdmitHttpRequestV1Schema.parse(JSON.parse(request.body.text));
      const ref = 'input' in admission ? admission.input.eventRef : admission.hostEvidence.eventRef;
      if (ref.pluginId === DATABASE_FINDING_EVENT_REF.pluginId && ref.localId === DATABASE_FINDING_EVENT_REF.localId) {
        findingAdmissions.push(request.statusCode);
      }
    },
  });
  // Extract the pinned fixture dependencies on Linux. The reviewed launcher owns the service process and its loopback listeners.
  const image = process.platform === 'linux' ? `happier-f7-app:${randomUUID()}` : undefined;
  const dockerOptions = { env: sanitizeDockerEnv(process.env) };
  let imageBuilt = false;
  try {
    const serviceName = 'capture';
    const target = fixture.targets.selected;
    const pluginId = DATABASE_CAPTURE_RESOURCE_REF_V1.pluginId;
    // Use the F7 fixture reserve for this disposable Machine, keeping Capture quota enforcement active.
    const policy = await fixture.owner.execute('machines.resources.policy.get', fixture.machine.target);
    if (!policy.ok) throw new Error(`Worktree Event Machine resource policy read refused (${policy.errorCode})`);
    const resources = MachineResourcesPolicyGetResultV1Schema.parse(policy.result);
    if (resources.status !== 'ready') throw new Error(`Worktree Event Machine resource policy unavailable (${resources.status})`);
    const reserve = await fixture.owner.executeReviewed('machines.resources.policy.set', {
      ...fixture.machine.target, expectedRevision: resources.revision,
      patch: { alerts: { disk: { threshold: { freeFraction: 0.01 } } } },
    }, { presentUserConfirmation: { actionId: 'machines.resources.policy.set' } });
    if (!reserve.ok) throw new Error(`Worktree Event Machine disk reserve refused (${reserve.errorCode})`);
    expect(MachineResourcesPolicyMutationResultV1Schema.parse(reserve.result)).toMatchObject({ status: 'applied' });
    await installDatabaseCapturePluginFixture({ testDir, daemonPort: fixture.machine.daemon.state.httpPort,
      controlToken: fixture.machine.daemon.state.controlToken });
    const project = { serverId: fixture.serverId, machineId: fixture.machine.target.machineId, projectId: target.projectKey };
    const source = { kind: 'worktree' as const, ...project, workspaceId: target.workspace.workspaceId };
    type Account = typeof fixture.owner;
    type CaptureAction = typeof DATABASE_CAPTURE_CLEAR_ACTION_ID_V1 | typeof DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1
      | typeof DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1 | typeof DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1
      | typeof DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1;
    const machinePlacement = { externalActionTarget: { kind: 'machine' as const, machineId: project.machineId } };
    async function capture(actionId: CaptureAction, input: unknown, person?: Account) {
      const action = { pluginId, localId: databaseActionLocalIdV1(actionId) };
      // The guest's own App sends their saved choice along. A press reports a refusal by throwing.
      if (person && actionId === DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1) {
        return await person.pressInPluginPage('insights', input, { action, machineId: project.machineId });
      }
      const result = person
        ? await person.executeAsPerson('action.invoke', { action, input }, machinePlacement, { action, machineId: project.machineId })
        : await fixture.owner.executeReviewed('action.invoke', { action, input },
          { ...machinePlacement, presentUserConfirmation: { actionId: 'action.invoke' } });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      if (!result.ok) throw new Error(`Worktree Capture Action refused (${result.errorCode})`);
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
      const workload = join(repoRootDir(), 'apps/cli/src/deployments/testkit/telemetryApp');
      await execute('docker', ['build', '--tag', image, workload], dockerOptions);
      imageBuilt = true;
      const appDir = join(root, 'capture-app');
      await mkdir(appDir);
      const { stdout } = await execute('docker', ['create', image], dockerOptions);
      const containerId = stdout.trim();
      try {
        await execute('docker', ['cp', `${containerId}:/app/.`, appDir], dockerOptions);
      } finally {
        await execute('docker', ['rm', containerId], dockerOptions);
      }
      command = `${JSON.stringify(process.execPath)} --expose-gc capture-app/app.cjs`;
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
    async function declareWorkload(workspaceRoot: string) {
      await mkdir(join(workspaceRoot, '.happier'), { recursive: true });
      await writeFile(join(workspaceRoot, '.env'), `DATABASE_URL=${fixture.postgres.selectedDatabaseUrl}\n`);
      await writeFile(join(workspaceRoot, '.happier/project.json'), JSON.stringify({ version: 1,
        environmentVariables: [{ name: 'DATABASE_URL', kind: 'config' }],
        services: { [serviceName]: { source: { kind: 'command', command }, runtime: { portSlot: 0 } } },
        worktreePorts: { enabled: true, slots: 1 } }));
    }
    await declareWorkload(root);
    type LauncherScope = Pick<DaemonLocalServiceLauncherSnapshotRequestV1, 'sessionId' | 'workspaceRef'>;
    async function readService(account: Account, workspaceRoot: string, scope?: LauncherScope) {
      const result = await account.execute('localServices.launcher.snapshot', { machineId: project.machineId, workspaceRoot, ...scope },
        { defaultSessionId: scope?.sessionId });
      if (!result.ok) throw new Error(`Worktree launcher read refused (${result.errorCode})`);
      const service = LocalServiceLauncherSnapshotV1Schema.parse(result.result).targets
        .find(row => row.declaration?.selection.kind === 'manifest' && row.declaration.selection.name === serviceName);
      if (!service) throw new Error('Worktree launcher omitted Capture app');
      return service;
    }
    async function startService(account: Account, service: Awaited<ReturnType<typeof readService>>, sessionId?: string) {
      const input = { machineId: project.machineId, targetId: service.id, workspace: service.workspace,
        declaration: service.declaration, ...(sessionId && { sessionId }) };
      // Only the guest's App can open their saved Capture choice and send it with the Start.
      const result = account === fixture.owner
        ? await account.executeReviewed('localServices.launcher.start', input,
          { defaultSessionId: sessionId, presentUserConfirmation: { actionId: 'localServices.launcher.start' } })
        : await account.executeAsPerson('localServices.launcher.start', input, { defaultSessionId: sessionId });
      if (!result.ok) throw new Error(`Worktree Start refused (${result.errorCode})`);
      const launch = DaemonLocalServiceLauncherStartResponseV1Schema.parse(result.result);
      expect(launch.status).toBe('succeeded');
      if (!launch.currentTarget) throw new Error('Worktree launcher omitted the app lifetime');
      return launch.currentTarget;
    }
    const service = await readService(fixture.owner, root);
    const databaseTarget = DatabaseWorktreeTargetV1Schema.parse({ ...target,
      source: { kind: 'service', serviceId: service.id, variable: 'DATABASE_URL' },
    });
    expect(await fixture.executeDatabase(DATABASE_ACCESS_SET_ACTION_ID_V1, { target: databaseTarget, agentAccess: 'read' }))
      .toMatchObject({ ok: true, result: { ok: true, agentAccess: 'read' } });
    async function readMaterialization(account: Account, machineId: string) {
      let materialization: { machineId: string; materializationId: string; pluginId: string } | undefined;
      await waitFor(async () => {
        const response = await fetchJson<unknown>(`${fixture.server.baseUrl}${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']}`, {
          method: 'POST', headers: { Authorization: `Bearer ${account.credentials.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ pluginIds: [DATABASE_FINDING_EVENT_REF.pluginId] }),
        });
        expect(response.status).toBe(200);
        const snapshot = PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse(response.data).snapshots
          .find(row => row.machineId === machineId);
        const installed = snapshot?.materializations.find(row => row.pluginId === DATABASE_FINDING_EVENT_REF.pluginId
          && row.enabled && row.trustState === 'trusted');
        if (!installed) return false;
        materialization = { machineId: installed.machineId, materializationId: installed.materializationId,
          pluginId: installed.pluginId };
        return true;
      }, { context: 'The installed database Event source is published by its actual daemon' });
      if (!materialization) throw new Error('Database source materialization was not published');
      return materialization;
    }

    async function arm(subject: ReturnType<typeof projectAutomationDatabaseFindingSubjectV1>,
      account: Account = fixture.owner,
      execution = { machineId: project.machineId, directory: fixture.machine.workspaceDir },
    ) {
      const materialization = await readMaterialization(account, execution.machineId);
      const setup = await account.execute('action.invoke', {
        action: { pluginId: DATABASE_FINDING_EVENT_REF.pluginId, localId: DATABASE_FINDING_SETUP_LOCAL_ID },
        input: { v: 1, subject, sourceScope: fixture.machine.target },
      }, { externalActionTarget: { kind: 'machine', machineId: execution.machineId },
        presentUserConfirmation: { actionId: 'action.invoke' } });
      expect(setup.ok, JSON.stringify(setup)).toBe(true);
      if (!setup.ok) throw new Error(`Database source setup refused (${setup.errorCode})`);
      const configuredSource = PluginEventAutomationSetupResultV1Schema.parse(setup.result);
      const eventSource = { kind: 'pluginEvent', eventRef: DATABASE_FINDING_EVENT_REF,
        // The encrypted source configuration is private. The attached trigger uses the authored subject.
        ...(guestAccountMode === 'e2ee' ? { subject } : {}),
        sourceInstanceId: configuredSource.sourceInstanceId, sourceContractVersion: configuredSource.sourceContractVersion,
        sourceConfig: configuredSource.sourceConfig, displayLabel: configuredSource.displayLabel,
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: materialization },
        maximumObservationAgeMs: null };
      const saved = await account.execute('workflow.definition.create', {
        definitionId: randomUUID(), metadata: { title: 'Review database finding' },
        definition: { version: 1, blocks: [
          { kind: 'action', id: 'read-starters', actionId: 'workflow.starters.list', input: {} },
        ] },
      });
      if (!saved.ok) throw new Error(`Database Workflow save refused (${saved.errorCode})`);
      const workflow = WorkflowActionOutputSchemasV1['workflow.definition.create'].parse(saved.result);
      const armed = await account.executeReviewed('workflow.trigger.add', {
        target: { kind: 'workflow', ref: workflow.definitionId },
        project: execution,
        trigger: { ...eventSource, enabled: true, filter: null },
      });
      expect(armed.ok, JSON.stringify(armed)).toBe(true);
      if (!armed.ok) throw new Error(`Database trigger refused (${armed.errorCode})`);
      const { set, triggerId } = WorkflowActionOutputSchemasV1['workflow.trigger.add'].parse(armed.result);
      if (guestAccountMode === 'e2ee') {
        const response = await fetchJson<unknown>(`${fixture.server.baseUrl}/v3/automations/query`, {
          method: 'POST', headers: { Authorization: `Bearer ${account.credentials.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ subject }),
        });
        expect(response.status, 'Read the authored Database finding attachment').toBe(200);
        expect(AutomationDefinitionListResponseSchema.parse(response.data).attached, 'Find the authored Database trigger by its binding')
          .toContainEqual(expect.objectContaining({ automationId: set.automationId, triggerId, relation: 'direct', enabled: true }));
      }
      if (!triggerId) throw new Error('Database trigger save omitted its identity');
      return { automationId: set.automationId, triggerId, definitionId: workflow.definitionId, machineId: execution.machineId };
    }
    const ownerAutomation = await arm(projectAutomationDatabaseFindingSubjectV1(fixture.serverId, databaseTarget));

    async function readRuns(trigger = ownerAutomation, account: Account = fixture.owner) {
      const arrival = await account.execute('workflow.run.list', {
        automationId: trigger.automationId, triggerId: trigger.triggerId, origin: 'automation',
      });
      expect(arrival.ok, JSON.stringify(arrival)).toBe(true);
      if (!arrival.ok) throw new Error(`Run listing refused (${arrival.errorCode})`);
      return WorkflowActionOutputSchemasV1['workflow.run.list'].parse(arrival.result).runs;
    }
    expect(await readRuns()).toEqual([]);
    await startService(fixture.owner, service);
    // Use the actual service's app endpoint, with no access to Capture's private ingest port.
    async function awaitEndpoint(account: Account, workspaceRoot: string, scope?: LauncherScope) {
      let endpoint = '';
      await waitFor(async () => {
        const candidate = (await readService(account, workspaceRoot, scope)).endpointUrl;
        if (!candidate || !(await fetch(image ? new URL('/checkout', candidate) : candidate)).ok) return false;
        endpoint = candidate;
        return true;
      }, { context: 'Reviewed Worktree launch serves the Capture test workload' });
      return endpoint;
    }
    const endpoint = await awaitEndpoint(fixture.owner, root);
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
    await observed.text();
    await waitFor(async () => (await wireRows()).length > beforeObserving.length,
      { context: 'F7 M4 observing commit' });
    const observing = { requests: 1, retainedWireQueries: (await wireRows()).length - beforeObserving.length };
    expect(observing.retainedWireQueries).toBe(1);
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
      void requesting.catch(() => {});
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
      expect(exported.ok).toBe(true);
      const sdkExport = await exported.json();
      expect(sdkExport).toMatchObject({ failedBatches: 0 });
      expect(sdkExport.exportedRecords).toBe(baselineExport.exportedRecords + 4);
      let traceId = '';
      await waitFor(async () => {
        const requests = DatabaseCaptureTracesListResultV1Schema.parse(await capture(DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1,
          { source, page: { limit: 20 } }));
        if (!requests.ok) return false;
        traceId = requests.items.find(row => row.endpointRoute === '/orders' && row.serviceName === serviceName)?.traceId ?? '';
        return traceId.length > 0;
      }, { context: 'F7 SDK request visible through Traces Action' });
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
      console.info('Plan 85 exact Worktree Capture control', { traceId, wireQueries: queries.items.length });
      await waitFor(async () => {
        const runs = await readRuns();
        expect(runs.length).toBeLessThanOrEqual(1);
        return runs.length === 1 && runs[0]?.state === 'succeeded';
      }, { timeoutMs: 90_000, intervalMs: 100, failFast: true,
        context: 'The captured exact Worktree database finding completes a real Workflow Run' }).catch(error => {
        throw new Error(`Worktree finding made ${findingAdmissions.length} real Home Event admission attempts`,
          { cause: error });
      });
      expect(findingAdmissions).toEqual([200]);
      expect(await readRuns()).toHaveLength(1);

      // The guest and owner Services run concurrently on the same daemon under two real Accounts.
      const guest = await fixture.createAccount('guest-capture', plainAccount);
      const guestRunner = await fixture.enrollDaemon(guest, { env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' } });
      const other = await fixture.createAccount('other-capture', plainAccount);
      const otherRunner = await fixture.enrollDaemon(other, { env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' } });
      const guestId = readAccountIdFromToken(guest.credentials.token);
      const ownerId = readAccountIdFromToken(fixture.owner.credentials.token);
      const otherId = readAccountIdFromToken(other.credentials.token);
      if (!guestId || !ownerId || !otherId) throw new Error('Worktree Account identity unavailable');
      const publisherOwnerId = ownerId;
      await setUsername(fixture.server.baseUrl, fixture.owner.credentials.token, 'plan85_owner');
      async function sharePublisher(account: Account, accountId: string, username: string) {
        await setUsername(fixture.server.baseUrl, account.credentials.token, username);
        await addFriend(fixture.server.baseUrl, fixture.owner.credentials.token, accountId);
        await addFriend(fixture.server.baseUrl, account.credentials.token, publisherOwnerId);
        // Attaching the Project is an independent person Action that needs the guest's sign-in.
        await grantPublisher(account, accountId);
      }
      async function grantPublisher(account: Account, accountId: string) {
        expect(await fixture.owner.executeAsPerson('machines.access.grant.set', { ...fixture.machine.target,
          principal: { kind: 'account', accountId }, level: 'admin', accessClass: 'full' })).toMatchObject({ ok: true, result: { kind: 'saved' } });
        const grant = await account.execute('machines.access.grants.list', fixture.machine.target);
        if (!grant.ok) throw new Error(`Machine access read refused (${grant.errorCode})`);
        if (MachineAccessGrantsListResponseV1Schema.parse(grant.result).access?.accessState === 'key_pending') {
          expect(await fixture.owner.executeAsPerson('machines.access.prepareKeys', fixture.machine.target))
            .toMatchObject({ ok: true, result: { kind: 'prepared' } });
        }
        expect(await account.execute('machines.access.grants.list', { ...fixture.machine.target, includeAccessClass: true }))
          .toMatchObject({ ok: true, result: { access: { accessState: 'ready', effectiveAccessClass: 'full',
          } } });
      }
      await sharePublisher(guest, guestId, 'plan85_guest');
      const guestRoot = join(root, 'guest-worktree');
      await declareWorkload(guestRoot);
      await cp(join(root, 'capture-app'), join(guestRoot, 'capture-app'), { recursive: true });
      const guestProgram = join(guestRoot, 'capture-app', 'app.cjs');
      const program = await readFile(guestProgram, 'utf8');
      await writeFile(guestProgram, program.replace(
        "    if (request.url === '/health')",
        "    if (request.url === '/f7/exit' && request.method === 'POST') { response.setHeader('Connection', 'close'); response.end('exiting', () => { void stop(); }); return; }\n    if (request.url === '/health')",
      ));
      const guestCli = await guest.actionsFromAccountCli();
      const guestOpened = await guestCli.executeReviewed('projects.open', { ...fixture.machine.target,
        source: { kind: 'folder', path: guestRoot }, materialization: { kind: 'attach' },
      }, { externalActionTarget: { kind: 'machine', machineId: fixture.machine.target.machineId },
        presentUserConfirmation: { actionId: 'projects.open' } });
      if (!guestOpened.ok) {
        const cause = guestOpened.failureCause;
        const reason = cause && 'nativeErrorReason' in cause ? cause.nativeErrorReason : undefined;
        throw new Error(`Guest Project Open refused (${guestOpened.errorCode}: ${reason ?? 'no native reason'})`);
      }
      const guestWorkspace = OpenProjectResultV1Schema.parse(guestOpened.result);
      if (guestWorkspace.kind !== 'opened' || !guestWorkspace.facts?.projectKey) throw new Error('Guest Project Open omitted the Worktree identity');
      const guestProject = { ...project, projectId: guestWorkspace.facts.projectKey };
      const guestSource = { kind: 'worktree' as const, ...guestProject, workspaceId: guestWorkspace.workspace.workspaceId };
      const connectedServices = await connectEncryptedClaudeAccount(fixture.server.baseUrl, guest, undefined, guestAccountMode);
      const sessionId = await guest.withPersonActionClient(async execute => {
        const result = await joinSessionStart({ executeAsPerson: execute }, fixture.machine.target.serverId,
          await execute('session.spawn_new', {
            executionTarget: fixture.machine.target,
            directory: { kind: 'path', path: guestRoot },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            permissionMode: 'default', approvalProfileId: null, connectedServices, terminal: { mode: 'plain' },
          }));
        if (!result.ok) throw new Error(`The guest App Session start was refused (${result.errorCode})`);
        const session = SessionSpawnNewActionResultV1Schema.parse(result.result);
        if (session.type !== 'success') throw new Error(`The guest App Session start ended with ${session.type}`);
        return session.sessionId;
      });
      const guestScope = { sessionId, workspaceRef: { id: guestWorkspace.workspace.workspaceId, serverId: fixture.serverId } };
      const guestService = await readService(guest, guestRoot, guestScope);
      const guestTarget = DatabaseWorktreeTargetV1Schema.parse({ ...databaseTarget, accountId: guestId,
        projectKey: guestProject.projectId, workspace: guestWorkspace.workspace,
        source: { kind: 'service', serviceId: guestService.id, variable: 'DATABASE_URL' } });
      const guestSubject = projectAutomationDatabaseFindingSubjectV1(fixture.serverId, guestTarget);
      const ownerDecoy = await arm(guestSubject);
      const guestWatcherDir = join(testDir, 'guest-watcher');
      const otherWatcherDir = join(testDir, 'other-watcher');
      await Promise.all([mkdir(guestWatcherDir), mkdir(otherWatcherDir)]);
      await installDatabaseWorkbenchPluginFixture({ testDir: guestWatcherDir, daemonPort: guestRunner.daemon.state.httpPort,
        controlToken: guestRunner.daemon.state.controlToken });
      await installDatabaseWorkbenchPluginFixture({ testDir: otherWatcherDir, daemonPort: otherRunner.daemon.state.httpPort,
        controlToken: otherRunner.daemon.state.controlToken });
      const guestAutomation = await arm(guestSubject, guest, {
        machineId: guestRunner.target.machineId, directory: guestRunner.workspaceDir,
      });
      const otherDecoy = await arm(guestSubject, other, {
        machineId: otherRunner.target.machineId, directory: otherRunner.workspaceDir,
      });
      expect(await readRuns(guestAutomation, guest)).toEqual([]);
      async function enableGuestProjectCapture(custodianEnabled: boolean, requesterEnabled: boolean) {
        expect(await capture(DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, { project: guestProject, enabled: custodianEnabled }))
          .toMatchObject({ ok: true, enabled: custodianEnabled });
        expect(await capture(DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, { project: guestProject, enabled: requesterEnabled }, guest))
          .toMatchObject({ ok: true, enabled: requesterEnabled });
      }
      async function readDatabasePort(appEndpoint: string) {
        const response = await fetch(new URL('/f7/database-provenance', appEndpoint));
        expect(response.ok).toBe(true);
        return (await response.json() as { port: number }).port;
      }
      const originalPort = Number(new URL(fixture.postgres.selectedDatabaseUrl).port);
      async function recordLocalFinding(account: Account, appEndpoint: string, worktreeSource: typeof source, traceWaitMs?: number) {
        const baseline = await fetch(new URL('/flush', appEndpoint));
        expect(baseline.ok).toBe(true);
        const collecting = fetch(new URL('/orders?paceCapture=1', appEndpoint));
        void collecting.catch(() => {});
        for (const count of [1, 2, 3]) {
          await waitFor(async () => {
            const result = DatabaseCaptureQueriesListResultV1Schema.parse(await capture(DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1,
              { source: worktreeSource, page: { limit: 20 } }, account));
            return result.ok && result.items.filter(row => row.source === 'wire' && row.executionIdentity).length === count;
          }, { context: `Worktree commits tagged wire observation ${count}` });
          expect((await fetch(new URL('/f7/continue', appEndpoint), { method: 'POST' })).status).toBe(204);
        }
        expect((await collecting).status).toBe(200);
        const flushed = await fetch(new URL('/flush', appEndpoint));
        expect(await flushed.json()).toMatchObject({ failedBatches: 0 });
        return await readLocalFinding(account, worktreeSource, traceWaitMs);
      }
      async function readLocalFinding(account: Account, worktreeSource: typeof source, timeoutMs?: number) {
        let localTraceId = '';
        await waitFor(async () => {
          const traces = DatabaseCaptureTracesListResultV1Schema.parse(await capture(DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1,
            { source: worktreeSource, page: { limit: 20 } }, account));
          if (!traces.ok) return false;
          localTraceId = traces.items.find(row => row.endpointRoute === '/orders')?.traceId ?? '';
          return localTraceId.length > 0;
        }, { timeoutMs, context: 'Workbench lists the locally retained Worktree request' });
        expect(await capture(DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1,
          { source: worktreeSource, traceId: localTraceId, page: { limit: 20 } }, account)).toMatchObject({
          ok: true, findings: [{ kind: 'suspected_n_plus_one' }],
        });
        return localTraceId;
      }
      async function expectGuestRuns(count: number, starter: string) {
        await waitFor(async () => {
          const runs = await readRuns(guestAutomation, guest);
          expect(runs.length).toBeLessThanOrEqual(count);
          return runs.length === count && runs.every(run => run.state === 'succeeded');
        }, { timeoutMs: 90_000, context: `The ${starter} starter’s saved Workflow runs after Start returns` });
        expect(await readRuns(guestAutomation, guest)).toEqual(Array.from({ length: count }, () =>
          expect.objectContaining({ ownerAccountId: guestId, sourceArtifactId: guestAutomation.definitionId,
            machineId: guestRunner.target.machineId })));
        expect(await readRuns(ownerDecoy)).toEqual([]);
        expect(await readRuns(otherDecoy, other)).toEqual([]);
      }
      await enableGuestProjectCapture(true, false);
      const offTarget = await startService(guest, guestService, sessionId);
      const offEndpoint = await awaitEndpoint(guest, guestRoot, guestScope);
      expect(await readDatabasePort(offEndpoint)).toBe(originalPort);
      expect((await fetch(new URL('/orders', offEndpoint))).ok).toBe(true);
      async function stopGuestService(target: Awaited<ReturnType<typeof startService>>) {
        const stopped = await guest.executeAsPerson('localServices.actions.stopManaged', {
          requestId: randomUUID(), action: 'stop_managed', target, force: false,
        }, { defaultSessionId: sessionId });
        expect(stopped, stopped.ok ? undefined : `Guest Stop refused (${stopped.errorCode})`).toMatchObject({ ok: true, result: { status: 'succeeded' } });
      }
      await stopGuestService(offTarget);
      await enableGuestProjectCapture(false, true);
      const standaloneScope = { workspaceRef: guestScope.workspaceRef };
      const standaloneService = await readService(guest, guestRoot, standaloneScope);
      const onTarget = await startService(guest, standaloneService);
      const personEndpoint = await awaitEndpoint(guest, guestRoot, guestScope);
      expect(await readDatabasePort(personEndpoint)).not.toBe(originalPort);
      if (!fixture.requestProxy) throw new Error('Worktree Event requires Home transport observation');
      const daemonPid = fixture.machine.daemon.state.pid;
      fixture.requestProxy.dropConnections();
      let lostControl = false;
      await waitFor(async () => {
        const state = await readDaemonState(fixture.machine.homeDir);
        if (state?.pid !== daemonPid) return false;
        if (state.machineControlReady === false) lostControl = true;
        return lostControl && state.machineControlReady === true;
      }, { context: 'The borrowed computer reconnects to Home with the Service running' });
      await recordLocalFinding(guest, personEndpoint, guestSource, 90_000);
      await expectGuestRuns(1, 'App');
      await stopGuestService(onTarget);
      expect(await fetch(new URL('/health', personEndpoint)).catch(() => null)).toBeNull();
      expect(await readRuns(guestAutomation, guest)).toHaveLength(1);
      expect(await capture(DATABASE_CAPTURE_CLEAR_ACTION_ID_V1, { source: guestSource }, guest)).toEqual({ ok: true });
      const guestAgent = await bindSessionMcpAgent({ sessionId, executeAsPerson: guest.executeAsPerson,
        logPath: vendor.logPath, alreadyWarmed: true });
      const readyService = await readService(guest, guestRoot, guestScope);
      const proposed = await guestAgent.execute('localServices.launcher.start', {
        machineId: project.machineId, targetId: readyService.id, workspace: readyService.workspace,
        declaration: readyService.declaration, sessionId,
      }, message => guest.withPersonActionClient(async (_execute, compose) => {
        const sent = await compose(sessionId, message);
        expect(sent, JSON.stringify(sent)).toMatchObject({ type: 'success' });
      }));
      const started = await settleReviewedSessionMcpAction(proposed, { serverId: fixture.serverId,
        token: guest.credentials.token, serverHttpBaseUrl: fixture.actionServerApiUrl,
        // Read the approval beside the App that decides it, and the result as the guest once that App has closed.
        execute: (actionId, input) => actionId === ACTION_OPERATION_GET_ACTION_ID_V1
          ? guest.executeAsPerson(actionId, input) : guest.execute(actionId, input),
        decide: artifactId =>
          guest.executeAsPerson('approval.request.decide', { artifactId, decision: 'approve' }) });
      expect(started, `Guest Agent Start: ${proposed.ok ? 'proposed' : proposed.errorCode}, then ${started.ok ? 'ran' : started.errorCode}`)
        .toMatchObject({ ok: true, result: { status: 'succeeded' } });
      const guestEndpoint = await awaitEndpoint(guest, guestRoot, guestScope);
      expect(guestEndpoint).not.toBe(endpoint);
      expect(await readDatabasePort(guestEndpoint)).not.toBe(originalPort);
      expect((await fetch(new URL('/measurement', endpoint))).ok).toBe(true);

      const guestTrace = await recordLocalFinding(guest, guestEndpoint, guestSource);
      await expectGuestRuns(2, 'Session');
      expect(await capture(DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1,
        { source: guestSource, traceId: guestTrace, page: { limit: 20 } }, fixture.owner))
        .toMatchObject({ ok: false, code: 'capture_read_expired' });
      expect(await capture(DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1,
        { source, traceId, page: { limit: 20 } }, guest))
        .toMatchObject({ ok: false, code: 'capture_read_expired' });
      expect(await readRuns(ownerDecoy)).toEqual([]);
      expect(await readRuns(guestAutomation, guest)).toHaveLength(2);
      expect(await fixture.owner.executeAsPerson('machines.access.grant.remove', { ...fixture.machine.target,
        principal: { kind: 'account', accountId: guestId } })).toMatchObject({ ok: true, result: { kind: 'removed' } });
      await waitFor(async () => (await fetch(new URL('/health', guestEndpoint)).catch(() => null)) === null, {
        context: 'Machine access loss stops the guest Session Service',
      });
      expect(await readRuns(guestAutomation, guest)).toHaveLength(2);
      const withdrawnStart = await guest.executeAsPerson('localServices.launcher.start', {
        machineId: project.machineId,
        targetId: standaloneService.id,
        workspace: standaloneService.workspace,
        declaration: standaloneService.declaration,
      });
      expect(withdrawnStart).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
      await grantPublisher(guest, guestId);
      expect(await capture(DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1,
        { source: guestSource, traceId: guestTrace, page: { limit: 20 } }, guest)).toMatchObject({
        ok: true, findings: [{ kind: 'suspected_n_plus_one' }],
      });
      await startService(guest, await readService(guest, guestRoot, standaloneScope));
      const exitEndpoint = await awaitEndpoint(guest, guestRoot, standaloneScope);
      const exitResponse = await fetch(new URL('/f7/exit', exitEndpoint), { method: 'POST' });
      expect(exitResponse.ok).toBe(true);
      expect(await exitResponse.text()).toBe('exiting');
      await waitFor(async () => (await fetch(new URL('/health', exitEndpoint)).catch(() => null)) === null, {
        context: 'The application that started the guest Capture exits',
      });

      expect(await capture(DATABASE_CAPTURE_CLEAR_ACTION_ID_V1, { source }, fixture.owner)).toEqual({ ok: true });
      expect(await capture(DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1,
        { source, databaseTarget, traceId, page: { limit: 20 } })).toMatchObject({ ok: false, code: 'capture_read_expired' });
      expect(await readRuns()).toHaveLength(1);
      expect(await readRuns(ownerDecoy)).toEqual([]);
      expect(await readRuns(otherDecoy, other)).toEqual([]);
      expect(await readRuns(guestAutomation, guest)).toHaveLength(2);
    } else {
      throw new Error('Plan 85 replay requires the Linux SDK workload');
    }
  } finally {
    try { await fixture.stop(); }
    finally { if (image && imageBuilt) await execute('docker', ['image', 'rm', image], dockerOptions); }
  }
}, 2_400_000);
