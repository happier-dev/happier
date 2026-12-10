import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { createDailyHealthDigestWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/backupExamples';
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
});
