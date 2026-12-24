import Fastify from 'fastify';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1, projectAccountNoticeInboxItemV1, readOwnedNoticeArtifactV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { AutomationDefinitionDetailSchema, type AutomationDefinitionDetail } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationStoredWorkflowDefinitionRecipeV2Schema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { DeploymentBackupConfigurationV1Schema, deploymentBackupPolicyV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { createDeploymentBackupActionForHost } from '@/deployments/actions/backups';
import { createBackupFreshnessObserver } from '@/deployments/backups/freshnessObserver';
import { registerAccountHomeHttp, registerPlainArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { createDailyHealthDigestWorkflowV1, createNightlyBackupsWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/backupExamples';
import { ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ProjectReadinessReadResultV1Schema } from '@happier-dev/protocol/projects/readinessV1';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { buildWorkflowActionContext } from './workflowActionContext';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';

function makeAccountJwt(sub: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub, tokenEpoch: 1 })).toString('base64url');
  return `${header}.${payload}.sig`;
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  if (chunks.length === 0) return null;
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function writeJson(response: ServerResponse, status: number, body: unknown): void {
  response.statusCode = status;
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify(body));
}

const workspace = { machineId: 'controller', directory: '/repo', checkoutRootPath: '/repo' };
let activeServer: ReturnType<typeof createServer> | null = null;

afterEach(async () => {
  if (activeServer) {
    const server = activeServer;
    activeServer = null;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe('Daily health digest scheduled child execution', () => {
  it('relays projects.readiness.read through the signed Home root and allows host-owned workflow.run.summaries', async () => {
    const serverId = 'home-secondary';
    const accountId = 'account-owner';
    const machineId = 'controller';
    const installationId = 'installation-1';
    const signing = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(11));
    const credentials = { token: makeAccountJwt(accountId), encryption: null };
    const readinessResult = ProjectReadinessReadResultV1Schema.parse({
      serverId,
      projectId: 'project-1',
      status: 'ready',
      facts: [{
        kind: 'health',
        owner: 'healthChecks',
        environmentId: 'env-1',
        status: 'ready',
        reason: 'healthy',
      }],
    });
    const observedReadinessOrigins: Array<{ path: string; body: Record<string, unknown> }> = [];
    const observedSummariesRequests: Array<{ path: string; body: Record<string, unknown> }> = [];

    const unexpectedRequests: string[] = [];

    activeServer = createServer(async (request, response) => {
      const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
      const body = request.method === 'POST' || request.method === 'PUT'
        ? await readJsonBody(request) as Record<string, unknown> | null
        : null;
      if (path === '/v1/account/encryption' || path === '/v1/account/encryption/currentness') {
        writeJson(response, 200, { mode: 'plain', updatedAt: 1 });
        return;
      }
      if (path === '/v1/features' || path === '/v1/features/authenticated') {
        writeJson(response, 200, {
          features: {
            automations: { enabled: true },
            workflows: { enabled: true },
          },
          capabilities: {},
        });
        return;
      }
      if (path === '/v2/account/settings' || path === '/v1/account/settings') {
        writeJson(response, 200, { content: null, version: 0 });
        return;
      }
      if (path.includes('readiness') || (body && 'workflowActionOrigin' in body)) {
        observedReadinessOrigins.push({ path, body: body ?? {} });
        const requestId = (body?.workflowActionOrigin as { requestId?: string } | undefined)?.requestId
          ?? (body?.requestId as string | undefined)
          ?? (body?.envelope as { requestId?: string } | undefined)?.requestId;
        writeJson(response, 200, ExternalActionResponseEnvelopeV1Schema.parse({
          v: 1,
          actionId: 'projects.readiness.read',
          ...(requestId ? { requestId } : {}),
          execution: { ok: true, result: readinessResult },
        }));
        return;
      }
      if (path.includes('summaries') || body?.operation === 'summaries') {
        observedSummariesRequests.push({ path, body: body ?? {} });
        writeJson(response, 200, { automationSummaries: [], remainingAutomationIds: [] });
        return;
      }
      unexpectedRequests.push(`${request.method} ${path}`);
      writeJson(response, 404, { error: `unexpected_path:${request.method}:${path}` });
    });
    await new Promise<void>((resolve) => activeServer!.listen(0, '127.0.0.1', () => resolve()));
    const baseUrl = `http://127.0.0.1:${(activeServer.address() as AddressInfo).port}`;

    // Match daemonRuntime.ts:344-378: pluginActionExecutionOwner: 'current_process' with no direct projectReadinessRead.
    const executor = createCliActionExecutorFromCredentials({
      credentials,
      serverId,
      serverIdentityId: serverId,
      serverApiUrl: baseUrl,
      machineId,
      machineActionDirectTargetTransport: {
        machineId,
        invoke: async () => {
          throw new Error('Daily health digest should relay readiness through Home, not local RPC');
        },
      },
      externalActionMachineInstallationId: installationId,
      externalActionMachineRequestPrivateKey: signing.secretKey,
      pluginActionExecutionOwner: 'current_process',
    });

    const runResult = await createTestWorkflowCoordinator({
      store: createInMemoryWorkflowCoordinatorStore(),
      executeStep: async () => {
        throw new Error('Daily health digest launches no Agent');
      },
      resolveWorkspace: async () => ({ ok: true, workspace }),
      action: {
        executor,
        // Match createWorkflowActionContextResolver (workflowActionContext.ts:290-292):
        // stamps the Run's workspace placement as externalActionTarget for host workflows.
        buildContext: async (execution) => ({
          ...buildWorkflowActionContext(execution),
          serverId,
          serverIdentityId: serverId,
          runtimeAccountId: accountId,
          bypassApprovals: true,
          externalActionTarget: {
            kind: 'machine' as const,
            machineId: execution.workspace.machineId,
            project: {
              machineId: execution.workspace.machineId,
              directory: execution.workspace.directory,
            },
          },
        }),
        observeRun: async () => {
          throw new Error('Daily health digest has no child Run');
        },
      },
    }).run({
      runId: 'run-daily-digest-1',
      definition: createDailyHealthDigestWorkflowV1(),
      inputs: {
        readinessScope: {
          serverId,
          projectId: 'project-1',
          machineId,
          environments: [{ environmentId: 'env-1', expectedRevision: 3 }],
        },
        backupAutomationIds: [],
      },
      executionTarget: { kind: 'detached_run' },
      authorization: {
        principal: { kind: 'host' },
        admittedPermissionCeiling: 'default',
      },
    });

    expect(runResult.state).toBe('succeeded');
    const output = runResult.finalOutput as Array<{ branchId: string; status: string; reason?: string; results?: unknown }>;
    const byBranch = new Map(output.map((branch) => [branch.branchId, branch]));
    expect(byBranch.get('readinessBranch')?.status, JSON.stringify({ branch: byBranch.get('readinessBranch'), unexpectedRequests })).toBe('completed');
    expect(byBranch.get('readinessBranch')?.results).toEqual({ readiness: readinessResult });
    expect(byBranch.get('schedules')?.status, JSON.stringify(byBranch.get('schedules'))).toBe('completed');
    expect(byBranch.get('runs')?.status, JSON.stringify({ branch: byBranch.get('runs'), unexpectedRequests })).toBe('completed');
    expect(byBranch.get('runs')?.results).toEqual({ startedRuns: { automationSummaries: [], remainingAutomationIds: [] } });
    expect(observedReadinessOrigins).toHaveLength(1);
    expect(observedReadinessOrigins[0]?.body.workflowActionOrigin).toMatchObject({ runId: 'run-daily-digest-1' });
    expect(observedSummariesRequests).toHaveLength(1);
  });

  it('carries an exact saved no-start occurrence into Updates and the read-only digest', async () => {
    const accountId = 'account-owner';
    const serverId = 'freshness-home';
    const machineId = workspace.machineId;
    const credentials = { token: makeAccountJwt(accountId), encryption: null };
    const installation = await readOrCreateInstallationIdentity();
    const environment = createDeploymentEnvironmentHeaderV1({ serverId, controllerMachineId: machineId });
    const targetLink = createDeploymentTargetLinkHeaderV1({ id: environment.runtimeTargetLinkId,
      environmentId: environment.id, machines: [machineId],
      members: [{ machineId, installationId: installation.installationId, state: 'active' }] });
    const original = createDeploymentEnvironmentDetailV1();
    const backup = DeploymentBackupConfigurationV1Schema.parse({ configRevision: 7,
      destinationRef: { pluginId: 'happier.backup.destinations', localId: 's3' }, occurrenceId: 'test-backup-occurrence',
      config: { endpoint: 'https://fixture.invalid', bucket: 'backup', prefix: '' }, credentialBindings: [],
      sources: [{ kind: 'dump', sourceId: 'database', service: 'app', consistency: 'logical' }],
      ownership: { environmentId: environment.id, prefix: environment.id }, retention: { kind: 'keepEverything' } });
    const app = Fastify();
    registerAccountHomeHttp(app, { accountId, serverId });
    const artifactStorage = registerPlainArtifactRoutes(app, accountId);
    artifactStorage.seed(environment.contentArtifactId,
      encodePlainArtifactStoredContent({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: original.content.name }),
      encodePlainArtifactStoredContent({ body: JSON.stringify({ ...original.content, backup }) }));
    const dueAt = Date.now() - 60_000;
    const inlineDefinition = createNightlyBackupsWorkflowV1();
    const recipe = AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({ v: 2, templateVersion: 1,
      workflow: { t: 'plain', v: { workspace: { directory: workspace.directory },
        executionTarget: { kind: 'detached_run' }, visibleTeamId: null, inlineDefinition,
        inputs: { backupEnvironment: { serverId, environmentId: environment.id },
          backupPolicy: deploymentBackupPolicyV1({ ...backup,
            config: { endpoint: 'https://previous.invalid', bucket: 'backup', prefix: '' } }),
          verificationLevel: 'repositoryCheck' } } },
      visibleTeamId: null, triggerEvidence: null });
    const rows = new Map<string, AutomationDefinitionDetail>();
    const rowFor = (index: number, status: 'missed' | 'held' | 'disabled' | 'started' | 'unknown') => {
      const automationId = 'backup-' + status;
      const triggerId = '11111111-1111-4111-8111-' + String(index).padStart(12, '0');
      const row = AutomationDefinitionDetailSchema.parse({ id: automationId, name: 'Nightly backup', description: null,
        enabled: true, targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
        workflowDefinitionId: null, scopeSessionId: null, executionRecipe: recipe,
        assignments: [{ machineId, enabled: true, priority: 0, updatedAt: 1 }],
        triggers: [{ id: triggerId, kind: 'schedule', enabled: status !== 'disabled', revision: 1, createdAt: 1, updatedAt: 1,
          nextRunAt: dueAt, triggerDefinitionEnvelope: null,
          schedule: { kind: 'cron', everyMs: null, scheduleExpr: '0 2 * * *', timezone: 'UTC' } }],
        ...(status === 'unknown' ? {} : { scheduleOccurrences: [{ triggerId, triggerRevision: 1, scheduledFor: dueAt,
          startedAt: status === 'started' ? dueAt + 1 : null, held: status === 'held' }] }),
        ...(status === 'held' ? { scheduleHolds: [{ triggerId, reason: 'open_occurrence' }] } : {}),
      });
      rows.set(automationId, row);
      return { automationId, triggerId };
    };
    const missed = rowFor(1, 'missed');
    const held = rowFor(2, 'held');
    const disabled = rowFor(3, 'disabled');
    const started = rowFor(4, 'started');
    const unknown = rowFor(5, 'unknown');
    async function readAutomation(request: { params: { automationId: string }; headers: { authorization?: string } }) {
      expect(request.headers.authorization === `Bearer ${credentials.token}`).toBe(true);
      const row = rows.get(request.params.automationId);
      if (!row) throw new Error('Unowned Automation fixture read');
      return row;
    }
    app.get('/v1/features', async () => features);
    app.get('/v1/features/authenticated', async () => features);
    const features = { features: { automations: { enabled: true }, workflows: { enabled: true } },
      capabilities: { serverIdentity: { serverIdentityId: serverId } } };
    app.get<{ Params: { automationId: string } }>('/v3/automations/:automationId', readAutomation);
    app.post('/v3/automations/query', async () => ({ automations: [], nextCursor: null }));
    let currentTargetLinks = [targetLink];
    const metadataReads: unknown[] = [];
    app.get(`/v1/deployments/environments/${environment.id}`, async request => {
      metadataReads.push(request.query);
      return { ok: true, environment, targetLinks: currentTargetLinks };
    });
    app.post('/v1/actions/projects.readiness.read', async request => {
      const body = request.body as { workflowActionOrigin?: { requestId?: string }; requestId?: string };
      return { v: 1, actionId: 'projects.readiness.read', requestId: body.workflowActionOrigin?.requestId ?? body.requestId,
        execution: { ok: true, result: { serverId, projectId: 'project-1', status: 'ready',
          facts: [{ kind: 'health', owner: 'healthChecks', environmentId: environment.id, status: 'ready', reason: 'healthy' }] } } };
    });
    app.post('/v3/automations/runs/summaries', async () => ({ automationSummaries: [], remainingAutomationIds: [] }));
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    try {
      const historyTargets: unknown[] = [];
      const deploymentBackupAction = createDeploymentBackupActionForHost({ serverId, machineId,
        async assertCurrent(context) { context.signal?.throwIfAborted(); },
        async readBackupOperations(target) { historyTargets.push(target); return []; },
        async backup() { throw new Error('Freshness reads retained receipts without executing a backup'); },
      });
      const executor = createCliActionExecutorFromCredentials({ credentials, serverId, serverIdentityId: serverId,
        serverApiUrl: baseUrl, machineId, externalActionMachineInstallationId: installation.installationId,
        externalActionMachineRequestPrivateKey: new Uint8Array(Buffer.from(installation.privateKey, 'base64url')),
        pluginActionExecutionOwner: 'current_process', deploymentBackupAction,
        actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) },
      });
      const observe = createBackupFreshnessObserver({ credentials, serverId, serverHttpBaseUrl: baseUrl, machineId }, executor);
      const listNoticeRows = async () => {
        const response = await app.inject({ method: 'GET', url: '/v1/artifacts' });
        expect(response.statusCode).toBe(200);
        return (response.json<Array<{ id: string; headerVersion: number; bodyVersion: number }>>())
          .filter(row => row.id !== environment.contentArtifactId);
      };
      // The persisted Automation snapshots are the boundary. The owner derives the missed fact.
      await observe(held.automationId);
      await observe(disabled.automationId);
      await observe(started.automationId);
      await expect(observe(unknown.automationId)).rejects.toMatchObject({ code: 'source_unavailable' });
      await createBackupFreshnessObserver({ credentials, serverId, serverHttpBaseUrl: baseUrl,
        machineId: 'unassigned-controller' }, executor)(missed.automationId);
      expect(await listNoticeRows()).toEqual([]);
      expect(historyTargets).toEqual([]);
      // The sole controller receives the existing wake while the digest has never run.
      const beforeMissed = metadataReads.length;
      await observe(missed.automationId);
      const missedReadRequests = metadataReads.slice(beforeMissed);
      expect(missedReadRequests.length).toBeGreaterThan(0);
      for (const request of missedReadRequests) expect(request).toEqual({ serverId });
      const published = await listNoticeRows();
      expect(published).toHaveLength(1);
      const artifactId = published[0]!.id;
      const store = createCredentialedAccountArtifactStore(credentials);
      const artifact = await runWithServerHttpBaseUrl(baseUrl,
        () => store.read(artifactId, { includeSharedAudience: false }));
      const notice = artifact && readOwnedNoticeArtifactV1(artifact, accountId);
      expect(notice).toMatchObject({ healthPhase: 'open', source: { kind: 'host', topic: 'service_health',
        subject: { kind: 'backup', environmentId: environment.id, check: 'run' } } });
      if (!artifact || !notice || notice.kind !== ACCOUNT_NOTICE_ARTIFACT_KIND_V1) throw new Error('Missed backup notice was unreadable');
      expect(notice.body).toContain(`Missed scheduled backup: ${missed.automationId}/${missed.triggerId}, due at ${dueAt}.`);
      expect(projectAccountNoticeInboxItemV1({ artifactId, serverId, header: notice,
        createdAt: artifact.createdAt, pageRoute: '/environment' })).toMatchObject({ view: 'updates', read: false });
      await observe(missed.automationId);
      expect(await listNoticeRows()).toEqual(published);
      const digest = await createTestWorkflowCoordinator({
        store: createInMemoryWorkflowCoordinatorStore(),
        executeStep: async () => { throw new Error('Daily health digest launches no Agent'); },
        resolveWorkspace: async () => ({ ok: true, workspace }),
        action: { executor, buildContext: async execution => ({ ...buildWorkflowActionContext(execution),
          serverId, serverIdentityId: serverId, runtimeAccountId: accountId, bypassApprovals: true,
          externalActionTarget: { kind: 'machine', machineId,
            project: { machineId, directory: workspace.directory } } }),
          observeRun: async () => { throw new Error('Daily health digest has no child Run'); } },
      }).run({ runId: 'freshness-digest-1', definition: createDailyHealthDigestWorkflowV1(), inputs: {
        readinessScope: { serverId, projectId: 'project-1', machineId,
          environments: [{ environmentId: environment.id, expectedRevision: environment.revision }] },
        backupAutomationIds: [missed.automationId, held.automationId, disabled.automationId, started.automationId, unknown.automationId],
      }, executionTarget: { kind: 'detached_run' }, authorization: {
        principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
      });
      const output = digest.finalOutput as Array<{ branchId: string; status: string; results?: { automationSchedules: Array<{
        results?: { schedule?: { sets: Array<{ automationId: string; enabled: boolean; missedSchedules?: unknown[] }> } };
      }> } }>;
      const scheduleBranch = output.find(branch => branch.branchId === 'schedules');
      expect(scheduleBranch?.status, JSON.stringify(scheduleBranch)).toBe('completed');
      const sharedFacts = scheduleBranch?.results?.automationSchedules.flatMap(entry => entry.results?.schedule?.sets ?? []);
      expect(sharedFacts).toMatchObject([
        { automationId: missed.automationId, missedSchedules: [{ triggerId: missed.triggerId, dueAt, lastRunAt: null }] },
        { automationId: held.automationId, scheduleHolds: [{ triggerId: held.triggerId }], missedSchedules: [] },
        { automationId: disabled.automationId, triggers: [{ id: disabled.triggerId, enabled: false }], missedSchedules: [] },
        { automationId: started.automationId, missedSchedules: [] },
        { automationId: unknown.automationId },
      ]);
      expect(sharedFacts?.find(set => set.automationId === unknown.automationId)).not.toHaveProperty('missedSchedules');
      expect(await listNoticeRows()).toEqual(published);
      const exactTarget = { serverId, environmentId: environment.id, expectedRevision: environment.revision,
        machineId, installationId: installation.installationId, configRevision: backup.configRevision,
        deploymentId: targetLink.activeDeploymentId, targetLinkId: targetLink.id };
      expect(notice.recoveryChoices, 'missed backup links to the current native backup target').toMatchObject([{
        actionId: DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1, input: exactTarget,
      }]);
      expect(historyTargets).toEqual([exactTarget, exactTarget]);

      currentTargetLinks = [];
      await observe(missed.automationId);
      expect((await listNoticeRows()).map(row => row.id)).toEqual([artifactId]);
      const withoutTarget = await runWithServerHttpBaseUrl(baseUrl,
        () => store.read(artifactId, { includeSharedAudience: false }));
      const retained = withoutTarget && readOwnedNoticeArtifactV1(withoutTarget, accountId);
      expect(retained).toMatchObject({ healthPhase: 'open', body: expect.stringContaining('Missed scheduled backup') });
      expect(retained).not.toHaveProperty('recoveryChoices');
      expect(historyTargets).toEqual([exactTarget, exactTarget]);
    } finally { await app.close(); }
  });
});
