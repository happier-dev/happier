import { createServer } from 'node:http';
import { expect, it, vi } from 'vitest';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { setActionApprovalOverride, normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { createMcpServerActionExecuteV1 } from '@happier-dev/protocol/mcp/servers/serverActionsV1';
import { commitMcpServerCatalogMutationV1, loadMcpServerCatalogV1 } from '@happier-dev/protocol/mcp/servers/serverCatalogV1';
import { McpServerCatalogRowReadResponseV1Schema, type McpServerCatalogV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { projectActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { captureStdout } from '@/testkit/logger/captureOutput';
import * as persistence from '@/persistence';
import { handleSessionCliCommand } from '../index';
import { formatSessionCommandError } from '../sessionCommandErrorPresentation';
import { cmdSessionActionsExecute } from './execute';

it.each([true, false])('preserves refused Action diagnostics when supplied: %s', async (withCause) => {
  const failureCause = { phase: 'execution_authorization', errorClass: 'Error',
    errorCode: 'custodian_only', httpStatus: 409, nativeErrorReason: 'machine_admission_refused' } as const;
  const requestId = '5a562b47-3f68-497b-bd73-3a8799f71125';
  const ownerMessage = 'Wait for the selected machine to reconnect before resuming the request.';
  const details = { accepted: true, spawnNonce: 'recorded-spawn' };
  const failure = projectActionExecuteFailure({ ok: false, errorCode: 'target_unavailable',
    error: withCause ? ownerMessage : 'target_unavailable',
    ...(withCause ? { failureCause, requestId, effectAttempted: false, details } : {}) });
  // Only Home HTTP is replaced; parsing, credential transport and CLI presentation stay real.
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += String(chunk);
    const input = JSON.parse(body) as { requestId: string };
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ v: 1, actionId: 'session.status.get', requestId: input.requestId, execution: failure }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected fixture Home');
  const url = `http://127.0.0.1:${address.port}`;
  const previousExitCode = process.exitCode;
  try {
    await withConfiguredDaemonTestHome({ prefix: 'actions-execute-cause-', env: {
      HAPPIER_SERVER_URL: url, HAPPIER_WEBAPP_URL: url,
    } }, async () => {
      const deps = { readCredentialsFn: async () => ({
        token: 'hap_v1_11111111-1111-4111-8111-111111111111_' + 'A'.repeat(43),
        encryption: null, credentialProvenance: 'api_token' as const,
      }) };
      const argv = ['actions', 'execute', 'cmwt2olu5025agbmcwgbp5g3a', 'session.status.get', '--action-request-id', requestId];
      const stdout = captureStdout();
      const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
      const stderrText = () => stderr.mock.calls.flat().join('\n');
      const signIn = vi.spyOn(persistence, 'readStoredCredentials').mockImplementation(deps.readCredentialsFn);
      const exit = vi.spyOn(process, 'exit').mockImplementation(code => {
        expect(code).toBe(1);
        throw new Error('CLI exited');
      });
      const dispatch = (...flags: string[]) => {
        const args = ['session', ...argv, ...flags];
        return handleSessionCliCommand({ args, rawArgv: args, terminalRuntime: null });
      };
      try {
        await dispatch('--json');
        const envelope = JSON.parse(stdout.text());
        expect(envelope).toMatchObject({ ok: false, kind: 'session_actions_execute', error: {
          code: 'target_unavailable', message: withCause ? ownerMessage : 'target_unavailable', requestId,
          ...(withCause ? { failureCause, effectAttempted: false, details, actionRequestId: requestId } : {}),
        } });
        expect(stderrText()).toBe('');
        if (!withCause) expect(envelope.error).not.toHaveProperty('failureCause');
        await expect(dispatch()).rejects.toThrow('CLI exited');
        if (withCause) {
          for (const diagnostic of [ownerMessage, failureCause.phase, failureCause.errorCode, 'HTTP 409',
            failureCause.nativeErrorReason, 'No effect attempted',
            `Retry with --action-request-id ${requestId} --resume-action-request.`]) {
            expect(stderrText()).toContain(diagnostic);
          }
        } else {
          expect(stderrText()).toContain(`requestId: ${requestId}`);
        }
      } finally { exit.mockRestore(); signIn.mockRestore(); stderr.mockRestore(); stdout.restore(); }
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    process.exitCode = previousExitCode;
  }
});

it('gives a connection hint for a bare unavailable target', () => {
  expect(formatSessionCommandError(new Error('target_unavailable')))
    .toContain('Check its connection and try again.');
});

it.each(['mcp.servers.update', 'mcp.servers.delete'] as const)('reports a stale %s in CLI JSON and approval settlement', async actionId => {
  const entry = { id: 'notes', name: 'notes', transport: 'stdio' as const,
    stdio: { command: 'notes-mcp', args: [] }, env: {}, createdAt: 1, updatedAt: 1 };
  const existing: McpServerCatalogV1 = { v: 1, bindings: [], servers: [entry] };
  let catalog = existing;
  let revision = 2;
  let request: ApprovalRequest | null = null;
  let requireApproval = false;
  const executor = createActionExecutor({
    readActionsSettings: () => setActionApprovalOverride({ settings: normalizeActionsSettingsV1(null),
      actionId, surface: 'cli', approvalRequired: requireApproval }),
    approvalsCreate: async ({ request: next }) => {
      request = ApprovalRequestV2Schema.parse(next);
      return { artifactId: 'stale-mcp-edit' };
    },
    approvalsGet: async () => request,
    approvalsUpdate: async ({ request: next }) => {
      request = ApprovalRequestV2Schema.parse(next);
      return { ok: true };
    },
    isApprovalExecutionOriginCurrent: async () => true,
    mcpServerAction: createMcpServerActionExecuteV1({
      readCatalog: () => loadMcpServerCatalogV1({ mode: 'plain', material: null, readRow: async () => McpServerCatalogRowReadResponseV1Schema.parse({
        status: 'present', revision, content: { t: 'plain', v: catalog },
      }) }),
      mutate: (change, expectedRevision) => commitMcpServerCatalogMutationV1({
        catalog, change, revision: expectedRevision, scope: null,
        writeCatalog: async candidate => {
          if (candidate.expectedRevision !== revision) return { status: 'conflict', revision };
          catalog = candidate.catalog;
          return { status: 'updated', revision: ++revision, cursor: revision };
        },
      }),
      machine: async () => { throw new Error('This catalog change is Account-owned'); },
    }),
  });
  const context = { surface: 'cli', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'account',
    actionCaller: { kind: 'host' } } as const;
  const input = actionId === 'mcp.servers.update'
    ? { expectedRevision: 1, entry: { ...entry, title: 'Edited notes' } }
    : { expectedRevision: 1, serverId: entry.id, removeBindings: true };
  const home = createServer(async (incoming, response) => {
    response.setHeader('content-type', 'application/json');
    if (incoming.method === 'GET' && incoming.url?.split('?')[0] === '/v1/machines') {
      response.end(JSON.stringify([{ id: 'mcp-machine', active: true, kind: 'persistent', revokedAt: null, replacedByMachineId: null }]));
      return;
    }
    if (incoming.method !== 'POST') {
      response.writeHead(404);
      response.end('{}');
      return;
    }
    let body = '';
    for await (const chunk of incoming) body += String(chunk);
    const received = JSON.parse(body) as { requestId: string; input: unknown };
    const execution = await executor.execute(actionId, received.input, { ...context, actionRequestId: received.requestId });
    response.end(JSON.stringify({ v: 1, actionId, requestId: received.requestId, execution }));
  });
  await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
  const address = home.address();
  if (!address || typeof address === 'string') throw new Error('Expected fixture Home');
  const url = `http://127.0.0.1:${address.port}`;
  const previousExitCode = process.exitCode;
  let cliOutput: unknown;
  try {
    await withConfiguredDaemonTestHome({ prefix: 'actions-stale-catalog-', env: {
      HAPPIER_SERVER_URL: url, HAPPIER_WEBAPP_URL: url,
    } }, async () => {
      const stdout = captureStdout();
      try {
        await cmdSessionActionsExecute(['actions', 'execute', 'cmwt2olu5025agbmcwgbp5g3a', actionId,
          '--input-json', JSON.stringify(input), '--json'], { readCredentialsFn: async () => ({
          token: 'hap_v1_11111111-1111-4111-8111-111111111111_' + 'A'.repeat(43),
          encryption: null, credentialProvenance: 'api_token' as const,
        }) });
        cliOutput = JSON.parse(stdout.text());
      } finally { stdout.restore(); }
    });
  } finally {
    await new Promise<void>((resolve, reject) => home.close(error => error ? reject(error) : resolve()));
    process.exitCode = previousExitCode;
  }
  expect(catalog).toEqual(existing);
  expect.soft(cliOutput).toMatchObject({ ok: false, error: { code: 'mcp_catalog_conflict' } });

  requireApproval = true;
  await expect(executor.execute(actionId, input, { ...context, actionRequestId: 'review-stale-edit' }))
    .resolves.toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'stale-mcp-edit' } });
  await expect(executor.execute('approval.request.decide', { artifactId: 'stale-mcp-edit', decision: 'approve' },
    { surface: 'ui', authority: 'present_user', serverId: 'home', runtimeAccountId: 'account' }))
    .resolves.toMatchObject({ ok: true, result: { status: 'failed', execution: { ok: false, errorCode: 'mcp_catalog_conflict' } } });
  expect(catalog).toEqual(existing);
  expect(revision).toBe(2);
});
