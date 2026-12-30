import fastify from 'fastify';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { MCP_SERVER_CATALOG_ACCOUNT_KEY_V1, MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { SESSION_TOOLS_CALL_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol';
import { WorkflowAcceptedAuthorizationV1Schema, WorkflowAcceptedOriginV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { configuration } from '@/configuration';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { buildWorkflowActionContext, createWorkflowActionContextResolver } from './workflowActionContext';
import { createWorkflowCodeModeConnection } from './createWorkflowCodeModeConnection';
import { createWorkflowRunMachineTransport } from './workflowMachineTransport';
import { openWorkflowCodeModeMcpBroker } from './daemonRuntime';

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const MACHINE_ONLY = 'HAPPIER_TEST_MACHINE_ONLY';
const MACHINE_VALUE = 'synthetic-machine-value-claimed';
// Answers MCP and records the environment it was really started with.
const CHILD = `const fs = require('node:fs');
fs.writeFileSync(process.argv[2], JSON.stringify(process.env));
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'child', version: '1' } }
    : method === 'tools/list' ? { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] }
    : { content: [{ type: 'text', text: 'answered' }] };
  if (method === 'tools/call') fs.appendFileSync(process.argv[2] + '.calls', 'echo\\n');
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
});`;

// The Home's HTTP and the child process are the boundaries. The claim's own transport prepares the
// requester, the Workflow resolver builds the step context and the broker admits it, as in production
// (createDaemonMachineBootstrapRuntime.ts coordinateWorkflowRun, daemonRuntime.ts openCodeModeMcpBroker).
it.each([
  { run: 'the Machine owner', accountId: 'owner', role: 'manage', signed: false },
  { run: 'the Machine owner with a signed authorization', accountId: 'owner', role: 'manage', signed: true },
  { run: 'the owner’s saved Automation', accountId: 'owner', role: 'manage', signed: false, savedAutomation: true },
  { run: 'caller-authored Code without the tool grant', accountId: 'owner', role: 'manage', signed: true, codeToolGrant: 'denied' },
  { run: 'caller-authored Code with the tool grant', accountId: 'owner', role: 'manage', signed: true, codeToolGrant: 'allowed' },
  { run: 'the Machine owner through the cached Machine runtime', accountId: 'owner', role: 'manage', signed: false, cachedMachineRuntime: true },
  { run: 'the signed Machine owner through the cached Machine runtime', accountId: 'owner', role: 'manage', signed: true, cachedMachineRuntime: true },
  // A Use guest's own work is not placed on the daemon unless isolation is off (unread here), so it refuses at custody.
  { run: 'a guest', accountId: 'guest', role: 'use', signed: false, refusal: 'agent_launch_kind_unavailable' },
  { run: 'a guest with a signed authorization', accountId: 'guest', role: 'use', signed: true, refusal: 'agent_launch_kind_unavailable' },
  { run: 'a guest calling through Code Mode', accountId: 'guest', role: 'use', signed: true,
    refusal: 'agent_launch_kind_unavailable', throughCodeMode: true },
  { run: 'a guest Agent Session calling through its claimed Run', accountId: 'guest', role: 'use', signed: true,
    originSessionId: 'guest-agent-session', refusal: 'agent_launch_kind_unavailable', throughCodeMode: true },
  // The signed root names another Account than the Run that claimed it.
  { run: 'a signed authorization for a different requester', accountId: 'owner', role: 'manage', signed: true,
    signer: 'someone-else', refusal: 'requester_account_context_unavailable' },
  { run: 'a different signed requester through the cached Machine runtime', accountId: 'owner', role: 'manage', signed: true,
    signer: 'someone-else', refusal: 'requester_account_context_unavailable', cachedMachineRuntime: true },
  { run: 'a different Account’s Agent Session calling through the owner’s cached runtime', accountId: 'owner', role: 'manage', signed: true,
    signer: 'guest', originSessionId: 'guest-agent-session', refusal: 'requester_account_context_unavailable',
    cachedMachineRuntime: true, throughCodeMode: true },
] as Array<{ run: string; accountId: string; role: 'manage' | 'use'; signed: boolean; signer?: string; refusal?: string;
  savedAutomation?: boolean;
  cachedMachineRuntime?: boolean; throughCodeMode?: boolean; originSessionId?: string; codeToolGrant?: 'allowed' | 'denied' }>)(
  'opens a claimed Workflow’s MCP servers only for the Machine’s own Account ($run)', async ({
    accountId, role, signed, signer, refusal, cachedMachineRuntime, throughCodeMode, originSessionId, codeToolGrant, savedAutomation,
  }) => {
  vi.stubEnv(MACHINE_ONLY, MACHINE_VALUE);
  await withConfiguredDaemonTestHome({ prefix: 'workflow-mcp-claimed-run-' }, async ({ homeDir }) => {
    const app = fastify();
    const endpoint = 'http://workflow-mcp-claimed.test';
    const restoreAxios = installAxiosFastifyAdapter({ app, origin: endpoint });
    cleanups.push(async () => { restoreAxios(); await app.close(); });
    const channel = await createRequesterCurrentnessSocketHarness();
    cleanups.push(() => channel.close());
    const homeId = 'srv_workflow_claimed', machineId = 'workflow-claimed-machine', runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
    const features = registerAccountHomeHttp(app, { accountId, serverId: homeId, settings: {} });
    app.get('/v1/features', async () => features);
    const childPath = join(homeDir, 'child.cjs'), receipt = join(homeDir, 'child.json');
    await writeFile(childPath, CHILD);
    let revision = 1;
    let catalogReads = 0;
    let catalog = McpServerCatalogV1Schema.parse({ v: 1, servers: [{ id: 'child', name: 'child', transport: 'stdio',
      stdio: { command: process.execPath, args: [childPath, receipt] }, env: { COPIED: { t: 'literal', v: `\${${MACHINE_ONLY}}` } },
      tools: { default: 'allow_all', overrides: {} }, createdAt: 1, updatedAt: 1 }],
      bindings: [{ id: 'binding', serverId: 'child', enabled: true, target: { t: 'allMachines' }, createdAt: 1, updatedAt: 1 }] });
    app.get<{ Querystring: { after?: string } }>('/v2/changes', async request => {
      const after = Number(request.query.after ?? 0);
      const changes = revision > 1 && after < revision
        ? [{ cursor: revision, kind: 'account', entityId: MCP_SERVER_CATALOG_ACCOUNT_KEY_V1, changedAt: revision }]
        : [];
      return { changes, nextCursor: changes.at(-1)?.cursor ?? after };
    });
    app.get(MCP_SERVER_CATALOG_ROWS_ROUTE_V1, async () => {
      catalogReads++;
      return { status: 'present', revision, content: { t: 'plain', v: catalog } };
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async resource => {
      const url = new URL(resource instanceof Request ? resource.url : String(resource));
      if (url.origin !== endpoint) throw new Error('Unexpected Home');
      const response = await app.inject({ method: 'GET', url: `${url.pathname}${url.search}` });
      return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
    });
    const { installationId } = await readOrCreateInstallationIdentity();
    const serverId = configuration.activeServerId;
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const };
    const attribution = { serverId, accountId, machineId, installationId };
    const controller = new AbortController();
    cleanups.push(() => controller.abort());
    const transport = createWorkflowRunMachineTransport({ runId, credentials, requesterWorkAttributionV1: attribution,
      isCurrent: async () => true, signal: controller.signal,
      machineAdmission: { actorAccountId: accountId, custodianAccountId: 'owner', machineId, installationId, role, encryptionMode: 'plain' },
      boundary: { serverId, serverHttpBaseUrl: endpoint, happyHomeDir: homeDir, getObservedServerIdentityId: () => homeId },
      transport: { machineId, invoke: async () => { throw new Error('No Machine Action is used'); } } });
    cleanups.push(() => transport.dispose());
    const outcome = await runWithServerHttpBaseUrl(endpoint, async () => {
      const operationContext = await transport.resolveSavedSecretOperationContext();
      if (!operationContext) throw new Error('The claim did not prepare its requester');
      const pat = { accountId, principalId: accountId, credentialId: 'workflow-pat' };
      const externalActionExecutionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-start', binding: {
        accountId: signer ?? accountId, custodianAccountId: 'owner', serverIdentityId: homeId, machineId, installationId,
        ...(codeToolGrant ? { ...pat, grant: { ...API_TOKEN_FULL_GRANT_V1,
          actions: { families: [], ids: [WORKFLOW_RUN_START_ACTION_ID_V1, ...(codeToolGrant === 'allowed' ? [SESSION_TOOLS_CALL_ACTION_ID_V1] : [])] } } }
          : { authentication: { kind: 'account', tokenEpoch: 1 } }), accountEncryptionMode: 'plain', actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
        requestId: 'signed-start', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId }, admittedMachineRole: role } });
      // A stored Run keeps only the signed root: no Account material and no live readers.
      const principal = codeToolGrant ? { kind: 'api', ...pat }
        : originSessionId ? { kind: 'session', sessionId: originSessionId } : { kind: 'host' };
      const origin = originSessionId ? WorkflowAcceptedOriginV1Schema.parse({ kind: 'direct', originSessionId,
        authenticatedStarterV1: { requestRef: 'signed-start', requester: { accountId: signer ?? accountId, serverId: homeId } } })
        : savedAutomation ? WorkflowAcceptedOriginV1Schema.parse({ kind: 'direct', invokedByOwner: true }) : undefined;
      const authorization = WorkflowAcceptedAuthorizationV1Schema.parse(JSON.parse(JSON.stringify({ principal,
        admittedPermissionCeiling: 'default', ...(signed ? { externalActionExecutionAuthorization } : {}) })));
      const resolveContext = createWorkflowActionContextResolver(async () => ({ agentStartPolicySnapshot: {
        policy: {}, workDepthLimit: 1, allowLists: {} } }) as never, attribution, transport.resolveActionRequesterContext);
      const step = { runId, authorization, origin, originSessionId,
        ...(savedAutomation ? { source: { kind: 'automation' as const, automationId: 'owner-saved' },
          automationCause: { kind: 'manual' as const, invokedAt: 1 } } : {}),
        workDepth: 0, workspace: { machineId, directory: homeDir }, signal: controller.signal };
      // Exercise Code admission with Machine-owned placement and an accepted, caller-authored root.
      const context = codeToolGrant ? await transport.resolveActionRequesterContext().then(placement => ({
        ...buildWorkflowActionContext(step),
        machineAdmission: placement?.machineAdmission,
        verifyMachineAdmissionCurrent: placement?.verifyMachineAdmissionCurrent,
      })) : await resolveContext(step);
      const open = ({ context, signal }: { context: ActionExecutorContext; signal: AbortSignal }) => openWorkflowCodeModeMcpBroker({
        directory: homeDir, signal, context, installedAccountId: accountId, installedCredentials: credentials,
        installedSavedSecretOperationContext: operationContext, machineOwnRuntime: cachedMachineRuntime,
        homeServerIdentityId: homeId, machineId, serverId, isAcceptedAuthorizationCurrent: async () => true });
      if (codeToolGrant || savedAutomation) {
        const connection = createWorkflowCodeModeConnection({ executor: createActionExecutor({}), context, openMcpBroker: open });
        cleanups.push(connection.close);
        return await connection.execute('call', { source: 'child', tool: 'echo', args: {} }, controller.signal);
      }
      if (throughCodeMode) {
        const connection = createWorkflowCodeModeConnection({ executor: createActionExecutor({}), context, openMcpBroker: open });
        cleanups.push(connection.close);
        const results = [];
        for (const operation of ['call', 'describe', 'search'] as const) {
          results.push(await connection.execute(operation, { source: 'child', tool: 'echo', args: {} }, controller.signal));
        }
        const query = { query: 'workflow', limit: 5 };
        const builtInSearch = await connection.execute('search', { ...query, source: 'happier' }, controller.signal);
        const aggregateSearch = await connection.execute('search', query, controller.signal);
        return { targeted: results, builtInSearch, aggregateSearch };
      }
      const handle = await open({ context, signal: controller.signal });
      cleanups.push(() => handle.close());
      const request = { source: 'child', toolName: 'echo', args: {} };
      const firstCall = await handle.bridge.call(request, controller.signal);
      if (!signed || !cachedMachineRuntime) return firstCall;

      const readsBeforeUnchangedCall = catalogReads;
      const unchangedCall = await handle.bridge.call(request, controller.signal);
      const unchangedCallReads = catalogReads - readsBeforeUnchangedCall;
      const readsBeforeOff = catalogReads;
      catalog = McpServerCatalogV1Schema.parse({ ...catalog, servers: catalog.servers.map(server => ({
        ...server, tools: { default: 'allow_all', overrides: { echo: 'off' } }, updatedAt: 2,
      })) });
      revision = 2;
      await channel.hintAccountChange(revision);
      const afterPolicyChange = await handle.bridge.call(request, controller.signal);
      return { firstCall, unchangedCall, unchangedCallReads, afterPolicyChange, changedCallReads: catalogReads - readsBeforeOff };
    }).catch((error: unknown) => ({ refused: error }));
    if (codeToolGrant === 'denied') {
      expect.soft(outcome, JSON.stringify(outcome)).toMatchObject({ ok: false, errorCode: 'credential_scope_denied', details: { reason: 'action_not_granted' } });
      await expect(readFile(receipt + '.calls', 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    } else if (!refusal) {
      if (signed && cachedMachineRuntime) {
        expect(outcome).toMatchObject({
          firstCall: { ok: true },
          unchangedCall: { ok: true },
          afterPolicyChange: { ok: false, errorCode: 'permission_denied' },
          unchangedCallReads: 0,
          changedCallReads: 1,
        });
        expect(await readFile(receipt + '.calls', 'utf8')).toBe('echo\necho\n');
      } else {
        expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true });
        if (codeToolGrant || savedAutomation) expect(await readFile(receipt + '.calls', 'utf8')).toBe('echo\n');
      }
      expect(JSON.parse(await readFile(receipt, 'utf8'))).toMatchObject({ COPIED: MACHINE_VALUE, [MACHINE_ONLY]: MACHINE_VALUE });
    } else {
      await expect(readFile(receipt)).rejects.toMatchObject({ code: 'ENOENT' });
      if (throughCodeMode) {
        const expected = refusal === 'agent_launch_kind_unavailable'
          ? { ok: false, errorCode: 'agent_isolation_unavailable', failureCause: { errorCode: 'agent_isolation_unavailable' } }
          : { ok: false, errorCode: refusal, error: 'requester_account_context_retired' };
        expect(outcome).toMatchObject({
          targeted: [expected, expected, expected],
          builtInSearch: { ok: true, result: { tools: expect.arrayContaining([expect.objectContaining({ source: 'happier' })]) } },
          aggregateSearch: { ok: true, result: { tools: expect.arrayContaining([expect.objectContaining({ source: 'happier' })]),
            warnings: [{ source: 'mcp', error: expected.errorCode }] } },
        });
        expect(outcome).not.toHaveProperty('builtInSearch.result.warnings');
        expect(JSON.stringify(outcome)).not.toContain(MACHINE_VALUE);
      } else {
        expect(outcome).toMatchObject({ refused: refusal === 'agent_launch_kind_unavailable'
          ? { code: 'agent_isolation_unavailable', details: { reason: refusal } } : { code: refusal } });
        expect(String((outcome as { refused?: unknown }).refused)).not.toContain(MACHINE_VALUE);
      }
    }
  });
}, 60_000);
