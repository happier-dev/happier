import { AutomationEventActionHttpPathsV1, AutomationEventAdmitHttpRequestV1Schema } from '@happier-dev/protocol/automations/event';
import { AutomationDefinitionListResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { projectAutomationDatabaseFindingSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { PluginEventAutomationSetupResultV1Schema } from '@happier-dev/protocol/automations/event-setup-result';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityMaterializationsReadActionOutputV1Schema } from '@happier-dev/protocol/plugins/availability/actions';
import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { LOCAL_SERVICE_DATABASE_FINDING_REPLACE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { LOCAL_SERVICE_RESTART_MANAGED_ACTION_ID_V1 } from '@happier-dev/protocol/local/services/actionIdsV1';
import { LocalServiceActionResultV1Schema, createLocalServiceActionConfirmationNonceV1 } from '@happier-dev/protocol/local/services/actions/v1';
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
import { afterAll, beforeAll, expect, it } from 'vitest';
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
type Fixture = Awaited<ReturnType<typeof startDatabaseWorkbenchInsightsFixture>>;
type Account = Fixture['owner'];
type Runner = Awaited<ReturnType<Fixture['enrollDaemon']>>;

const image = process.platform === 'linux' ? `happier-f7-app:${randomUUID()}` : undefined;
const findingAdmissions: (number | null)[] = [];
const restoreApp: (() => void)[] = [];
let testDir: string;
let fixture: Fixture;
let pairedAccounts: { guest: Account; guestRunner: Runner; other: Account; otherRunner: Runner };

beforeAll(async () => {
  restoreApp.push(await installAppCaptureRuntimeFixture());
  installBundledPluginUiDeclarationsForTest([await readClaudeSignInDeclaration()]);
  restoreApp.push(installPersonFirstUseAnswerBoundary());
  restoreApp.push(installPersonTransientConfirmationBoundary());
  testDir = run.testDir('dbw-encrypted-live-arm');
  const vendor = await createIsolatedFakeClaudeControlShim({ testDir, invocationId: randomUUID(),
    scenario: 'session-mcp-tool', captureEnvironmentKeys: [], logFullStdin: false });
  const admitPath = AutomationEventActionHttpPathsV1['automation.event.admit'];
  fixture = await startDatabaseWorkbenchInsightsFixture({
    testDir,
    daemonAuthentication: 'existing-terminal',
    serverEnv: {
      HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
      HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
    },
    daemonEnv: {
      HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_CLAUDE_PATH: vendor.executablePath },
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

  if (image) {
    const guest = await fixture.createAccount('guest-capture');
    const guestRunner = await fixture.enrollDaemon(guest, { env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' } });
    const other = await fixture.createAccount('other-capture');
    const otherRunner = await fixture.enrollDaemon(other, { env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' } });
    pairedAccounts = { guest, guestRunner, other, otherRunner };
  }
}, 0);

afterAll(async () => {
  try {
    await fixture?.stop();
  } finally {
    for (const restore of restoreApp.reverse()) restore();
  }
}, 0);

it('delivers the next finding to the first Workflow saved by the encrypted starter of an already running Service', async () => {
  // Extract the pinned fixture dependencies on Linux. The reviewed launcher owns the service process and its loopback listeners.
  const dockerOptions = { env: sanitizeDockerEnv(process.env) };
  let imageBuilt = false;
  try {
    const serviceName = 'capture';
    const target = fixture.targets.selected;
    const pluginId = DATABASE_CAPTURE_RESOURCE_REF_V1.pluginId;
    const project = { serverId: fixture.serverId, machineId: fixture.machine.target.machineId, projectId: target.projectKey };
    const source = { kind: 'worktree' as const, ...project, workspaceId: target.workspace.workspaceId };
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
    async function readService(account: Account, workspaceRoot: string, scope?: LauncherScope, managed = false) {
      const result = await account.execute('localServices.launcher.snapshot', { machineId: project.machineId, workspaceRoot, ...scope },
        { defaultSessionId: scope?.sessionId });
      if (!result.ok) throw new Error(`Worktree launcher read refused (${result.errorCode})`);
      const service = LocalServiceLauncherSnapshotV1Schema.parse(result.result).targets
        .find(row => row.declaration?.selection.kind === 'manifest' && row.declaration.selection.name === serviceName
          && (!managed || row.sourceClass?.kind === 'managed_service'));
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

    async function arm(subject: ReturnType<typeof projectAutomationDatabaseFindingSubjectV1> | undefined,
      account: Account = fixture.owner,
      execution = { machineId: project.machineId, directory: fixture.machine.workspaceDir },
    ) {
      const materialization = await readMaterialization(account, execution.machineId);
      const setup = await account.execute('action.invoke', {
        action: { pluginId: DATABASE_FINDING_EVENT_REF.pluginId, localId: DATABASE_FINDING_SETUP_LOCAL_ID },
        input: { v: 1, ...(subject && { subject }), sourceScope: fixture.machine.target },
      }, { externalActionTarget: { kind: 'machine', machineId: execution.machineId },
        presentUserConfirmation: { actionId: 'action.invoke' } });
      expect(setup.ok, JSON.stringify(setup)).toBe(true);
      if (!setup.ok) throw new Error(`Database source setup refused (${setup.errorCode})`);
      const configuredSource = PluginEventAutomationSetupResultV1Schema.parse(setup.result);
      const eventSource = { kind: 'pluginEvent', eventRef: DATABASE_FINDING_EVENT_REF,
        // The encrypted source configuration is private. The attached trigger uses the authored subject.
        subject,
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
      const armed = await account.executeAsPerson('workflow.trigger.add', {
        target: { kind: 'workflow', ref: workflow.definitionId },
        project: execution,
        trigger: { ...eventSource, enabled: true, filter: null },
      });
      expect(armed.ok, JSON.stringify(armed)).toBe(true);
      if (!armed.ok) throw new Error(`Database trigger refused (${armed.errorCode})`);
      const { set, triggerId, databaseFindingAlertsInactive } = WorkflowActionOutputSchemasV1['workflow.trigger.add'].parse(armed.result);
      {
        const response = await fetchJson<unknown>(`${fixture.server.baseUrl}/v3/automations/query`, {
          method: 'POST', headers: { Authorization: `Bearer ${account.credentials.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ subject }),
        });
        expect(response.status, 'Read the authored Database finding attachment').toBe(200);
        expect(AutomationDefinitionListResponseSchema.parse(response.data).attached, 'Find the authored Database trigger by its binding')
          .toContainEqual(expect.objectContaining({ automationId: set.automationId, triggerId, relation: 'direct', enabled: true }));
      }
      if (!triggerId) throw new Error('Database trigger save omitted its identity');
      return { automationId: set.automationId, triggerId, definitionId: workflow.definitionId, machineId: execution.machineId, databaseFindingAlertsInactive };
    }
    async function readRuns(trigger: Awaited<ReturnType<typeof arm>>, account: Account) {
      const arrival = await account.execute('workflow.run.list', {
        automationId: trigger.automationId, triggerId: trigger.triggerId, origin: 'automation',
      });
      expect(arrival.ok, JSON.stringify(arrival)).toBe(true);
      if (!arrival.ok) throw new Error(`Run listing refused (${arrival.errorCode})`);
      return WorkflowActionOutputSchemasV1['workflow.run.list'].parse(arrival.result).runs;
    }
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
    if (image) {
      await startService(fixture.owner, service);
      await awaitEndpoint(fixture.owner, root);
      const { guest, guestRunner, other, otherRunner } = pairedAccounts;
      const guestId = readAccountIdFromToken(guest.credentials.token);
      const ownerId = readAccountIdFromToken(fixture.owner.credentials.token);
      if (!guestId || !ownerId) throw new Error('Worktree Account identity unavailable');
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
          principal: { kind: 'account', accountId }, level: 'admin', accessClass: 'full' })).toMatchObject({ ok: true });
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
      const otherId = readAccountIdFromToken(other.credentials.token);
      if (!otherId) throw new Error('Second encrypted Account identity unavailable');
      await sharePublisher(other, otherId, 'plan85_other');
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
      const connectedServices = await connectEncryptedClaudeAccount(fixture.server.baseUrl, guest, undefined, 'e2ee');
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
      const guestWatcherDir = join(testDir, 'guest-watcher');
      await mkdir(guestWatcherDir);
      await installDatabaseWorkbenchPluginFixture({ testDir: guestWatcherDir, daemonPort: guestRunner.daemon.state.httpPort,
        controlToken: guestRunner.daemon.state.controlToken });
      const guestExecution = { machineId: guestRunner.target.machineId, directory: guestRunner.workspaceDir };
      const otherWatcherDir = join(testDir, 'other-watcher');
      await mkdir(otherWatcherDir);
      await installDatabaseWorkbenchPluginFixture({ testDir: otherWatcherDir, daemonPort: otherRunner.daemon.state.httpPort,
        controlToken: otherRunner.daemon.state.controlToken });
      const otherAutomation = await arm(guestSubject, other, {
        machineId: otherRunner.target.machineId, directory: otherRunner.workspaceDir,
      });
      expect(await readRuns(otherAutomation, other)).toEqual([]);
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
      async function recordLocalFinding(account: Account, appEndpoint: string, worktreeSource: typeof source,
        traceWaitMs?: number, previousTraces: readonly string[] = []) {
        const baseline = await fetch(new URL('/flush', appEndpoint));
        expect(baseline.ok).toBe(true);
        const collecting = fetch(new URL('/orders?paceCapture=1', appEndpoint));
        void collecting.catch(() => {});
        for (const count of [1, 2, 3]) {
          await waitFor(async () => {
            const result = DatabaseCaptureQueriesListResultV1Schema.parse(await capture(DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1,
              { source: worktreeSource, page: { limit: 20 } }, account));
            return result.ok && result.items.filter(row => row.source === 'wire' && row.executionIdentity
              && (!row.traceId || !previousTraces.includes(row.traceId))).length === count;
          }, { context: `Worktree commits tagged wire observation ${count}` });
          expect((await fetch(new URL('/f7/continue', appEndpoint), { method: 'POST' })).status).toBe(204);
        }
        expect((await collecting).status).toBe(200);
        const flushed = await fetch(new URL('/flush', appEndpoint));
        expect(await flushed.json()).toMatchObject({ failedBatches: 0 });
        return await readLocalFinding(account, worktreeSource, traceWaitMs, previousTraces);
      }
      async function readLocalFinding(account: Account, worktreeSource: typeof source, timeoutMs?: number,
        previousTraces: readonly string[] = []) {
        let localTraceId = '';
        await waitFor(async () => {
          const traces = DatabaseCaptureTracesListResultV1Schema.parse(await capture(DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1,
            { source: worktreeSource, page: { limit: 20 } }, account));
          if (!traces.ok) return false;
          localTraceId = traces.items.find(row => row.endpointRoute === '/orders' && row.traceId && !previousTraces.includes(row.traceId))?.traceId ?? '';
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
        }, { timeoutMs: 90_000, context: `The first Workflow saved by the App starter runs on the next finding` });
        expect(await readRuns(guestAutomation, guest)).toEqual(Array.from({ length: count }, () =>
          expect.objectContaining({ ownerAccountId: guestId, sourceArtifactId: guestAutomation.definitionId,
            machineId: guestRunner.target.machineId })));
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
      await enableGuestProjectCapture(false, true);
      const onTarget = await (async () => {
        const request = { requestId: randomUUID(), action: 'restart_managed' as const, target: offTarget, force: false };
        const invoke = async (input: typeof request & { expectedEffectDigest?: string }) => {
          const result = await guest.executeAsPerson(LOCAL_SERVICE_RESTART_MANAGED_ACTION_ID_V1,
            { ...input, confirmationNonce: createLocalServiceActionConfirmationNonceV1(input) },
            { defaultSessionId: sessionId });
          if (!result.ok) throw new Error(`Worktree Restart refused (${result.errorCode})`);
          return LocalServiceActionResultV1Schema.parse(result.result);
        };
        let restart = await invoke(request);
        if (restart.status === 'denied' && restart.reviewedEffectDigest) {
          restart = await invoke({ ...request, expectedEffectDigest: restart.reviewedEffectDigest });
        }
        expect(restart).toMatchObject({ status: 'succeeded' });
        const target = await readService(guest, guestRoot, guestScope, true);
        if (target.sourceClass?.kind !== 'managed_service') throw new Error('Worktree omitted the restarted service');
        return { ...offTarget, managedServiceId: target.sourceClass.managedServiceId };
      })();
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
      const beforeArming = await recordLocalFinding(guest, personEndpoint, guestSource, 90_000);
      const guestAutomation = await arm(guestSubject, guest, guestExecution);
      expect(guestAutomation.databaseFindingAlertsInactive).toBeUndefined();
      expect(await readRuns(guestAutomation, guest)).toEqual([]);
      const unchanged = await readService(guest, guestRoot, guestScope, true);
      expect(unchanged.sourceClass).toMatchObject({ kind: 'managed_service', managedServiceId: onTarget.managedServiceId });
      // A Full grant does not transfer a launch, and Restart retires the previous launch.
      async function expectRefusedReplacement(person: Account, managedServiceId: string) {
        await person.withPersonActionClient(async () => {
          const { captureLazyActionAccountContext } = await import('../../../../apps/ui/sources/sync/ops/actions/actionAccountContext');
          const { getActiveServerSnapshot } = await import('../../../../apps/ui/sources/sync/domains/server/serverRuntime');
          const { readServiceDatabaseFindingStart } = await import('../../../../apps/ui/sources/sync/api/automations/readServiceDatabaseFindingStart');
          const { executeOriginalAccountMachineAction } = await import('../../../../apps/ui/sources/sync/api/externalActionAccountTransport');
          const account = await captureLazyActionAccountContext(getActiveServerSnapshot().serverId);
          try {
            const serviceDatabaseFinding = await readServiceDatabaseFindingStart(account, [guestTarget]);
            expect(serviceDatabaseFinding?.triggers).toHaveLength(1);
            const machineId = project.machineId;
            if (!machineId) throw new Error('The Service runs on a named computer');
            const result = await executeOriginalAccountMachineAction({
              account, actionId: LOCAL_SERVICE_DATABASE_FINDING_REPLACE_ACTION_ID_V1, requestId: randomUUID(),
              machineId, input: { machineId, managedServiceId }, foreignTargetOnly: true, serviceDatabaseFinding,
            });
            expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
          } finally { account.dispose(); }
        }, { surface: 'coreAction' });
      }
      expect(offTarget.managedServiceId).not.toBe(onTarget.managedServiceId);
      await expectRefusedReplacement(other, onTarget.managedServiceId);
      await expectRefusedReplacement(guest, offTarget.managedServiceId);
      await recordLocalFinding(guest, personEndpoint, guestSource, 90_000, [beforeArming]);
      await expectGuestRuns(1, 'App');
      expect(await readRuns(otherAutomation, other)).toEqual([]);
      await stopGuestService(onTarget);
    } else {
      throw new Error('Plan 85 replay requires the Linux SDK workload');
    }
  } finally {
    if (image && imageBuilt) await execute('docker', ['image', 'rm', image], dockerOptions);
  }
}, 1_500_000);
