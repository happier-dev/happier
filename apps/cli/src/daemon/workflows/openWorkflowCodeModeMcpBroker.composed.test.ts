import axios from 'axios';
import fastify from 'fastify';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  accountSettingsParse,
  createActionExecutor,
  type ApprovalRequestV2,
} from '@happier-dev/protocol';
import { McpServerCatalogV1Schema, type McpServerCatalogV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { configuration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { SESSION_TOOLS_CALL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { resolveCustomHappierToolsContext } from '@/agent/tools/happierTools/customMcp/resolveCustomHappierToolsContext';
import { createSessionCustomMcpClientPool } from '@/agent/tools/happierTools/customMcp/sessionCustomMcpClientPool';
import { selectRequesterMcpEnvironment } from '@/mcp/runtime/requesterMcpEnvironment';
import { startTestMcpHttpServer } from '@/mcp/bridges/remoteMcpBridge.testkit';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createWorkflowCodeModeConnection } from './createWorkflowCodeModeConnection';
import { openWorkflowCodeModeMcpBroker } from './daemonRuntime';
import * as mcpCatalogReader from '@/mcp/servers/readMcpServersSettingsFromAccountSettings';

function makeToken(sub: string): string {
  return `e30.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.signature`;
}

function makeSnapshot(params: Readonly<{
  scopeKey: string;
  catalog: McpServerCatalogV1;
  revision: number;
}>): ActiveAccountSettingsSnapshot {
  return {
    source: 'network',
    settings: accountSettingsParse({}),
    rawSettings: {},
    settingsVersion: params.revision,
    loadedAtMs: params.revision,
    settingsSecretsReadKeys: [],
    scopeKey: params.scopeKey,
    mcpServerCatalog: {
      status: 'ready',
      authority: 'active',
      revision: params.revision,
      catalog: params.catalog,
    },
    savedSecretCatalogState: 'ready',
    savedSecretResources: [],
  };
}

function makeCatalog(params: Readonly<{
  url: string;
  toolsPolicy: NonNullable<McpServerCatalogV1['servers'][number]['tools']>;
}>): McpServerCatalogV1 {
  return {
    v: 1,
    servers: [
      {
        id: 'fixture-server-id',
        name: 'fixture',
        title: 'Fixture MCP',
        transport: 'http',
        remote: { url: params.url, headers: {} },
        env: {},
        tools: params.toolsPolicy,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    bindings: [
      {
        id: 'binding-1',
        serverId: 'fixture-server-id',
        enabled: true,
        target: { t: 'allMachines' },
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  };
}

describe('openWorkflowCodeModeMcpBroker production Ask & live policy (W1)', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it('N2-F4: skips MCP for Happier search and opens the broker during combined search', async () => {
    const remote = await startTestMcpHttpServer();
    cleanups.push(remote.stop);
    const serverHttpBaseUrl = resolveServerHttpBaseUrl();
    const credentials = {
      token: makeToken('acct-installed'),
      encryption: null,
      credentialProvenance: 'stored_session' as const,
    };
    const snapshot = makeSnapshot({
      scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token),
      revision: 1,
      catalog: makeCatalog({ url: remote.url, toolsPolicy: { default: 'allow_all', overrides: {} } }),
    });
    const operationContext = createInvocationSavedSecretOperationContextV1({
      credentials,
      serverHttpBaseUrl,
      snapshot,
      readSourceSnapshot: () => snapshot,
      isCurrent: async () => true,
    });
    const refused = {
      ok: false, errorCode: 'permission_denied', error: 'Calling Session was denied.',
      failureCause: {
        phase: 'action.approval_context.read', errorClass: 'Error', errorCode: 'permission_denied', httpStatus: 403,
      },
    } as const;
    const actionReadStarted = Promise.withResolvers<void>();
    const releaseActionRead = Promise.withResolvers<void>();
    let actionRead: 'ready' | 'refused' | 'held' = 'ready';
    let brokerOpens = 0;
    const makeConnection = () => createWorkflowCodeModeConnection({
      executor: createActionExecutor({
        readActionApprovalProfileId: async () => {
          if (actionRead === 'refused') return refused;
          if (actionRead === 'held') {
            actionReadStarted.resolve();
            await releaseActionRead.promise;
          }
          return undefined;
        },
      }),
      context: { surface: 'agent', authority: 'account_automation', serverId: 'server-1',
        runtimeAccountId: 'acct-installed', expectedAccountId: 'acct-installed' },
      openMcpBroker: async ({ context, signal }) => {
        brokerOpens += 1;
        return await openWorkflowCodeModeMcpBroker({
          directory: process.cwd(), context, signal,
          installedAccountId: 'acct-installed', installedCredentials: credentials,
          installedSavedSecretOperationContext: operationContext, machineOwnRuntime: true,
          machineId: 'machine-1', serverId: 'server-1', isAcceptedAuthorizationCurrent: async () => true,
        });
      },
    });
    const signal = new AbortController().signal;
    const happierOnly = makeConnection();
    cleanups.push(() => happierOnly.close?.());
    const selected = await happierOnly.execute('search', { source: ' happier ', query: 'action.spec.get' }, signal);
    expect(selected).toMatchObject({
      ok: true, result: { actionSpecs: expect.arrayContaining([expect.objectContaining({ id: 'action.spec.get' })]) },
    });
    actionRead = 'refused';
    expect(await happierOnly.execute('search', { source: 'happier' }, signal)).toEqual(refused);
    const happierOpens = brokerOpens;

    actionRead = 'held';
    const combined = makeConnection();
    cleanups.push(() => combined.close?.());
    const running = combined.execute('search', { limit: 1 }, signal);
    let combinedOpensBeforeSettlement: number;
    try {
      await Promise.race([actionReadStarted.promise, running]);
      await setImmediate();
      combinedOpensBeforeSettlement = brokerOpens - happierOpens;
    } finally {
      releaseActionRead.resolve();
    }

    expect(await running).toMatchObject({
      ok: true, result: {
        actionSpecs: [expect.objectContaining({ id: expect.any(String) })],
        mcpTools: [expect.objectContaining({ id: 'fixture/echo' })],
      },
    });
    expect({ happierOpens, combinedOpensBeforeSettlement }).toEqual({ happierOpens: 0, combinedOpensBeforeSettlement: 1 });
  });

  it('N2-F4: aborts the held Home settings request and closes the combined search', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'workflow-mcp-abort-', env: { HAPPIER_ACCOUNT_SETTINGS_MODE: 'auto' } }, async ({ homeDir }) => {
      const settingsStarted = Promise.withResolvers<void>();
      const settingsClosed = Promise.withResolvers<void>();
      const actionStarted = Promise.withResolvers<void>();
      const releaseAction = Promise.withResolvers<void>();
      const app = fastify();
      app.get('/v2/account/settings', (_request, reply) => {
        reply.hijack();
        reply.raw.once('close', () => settingsClosed.resolve());
        settingsStarted.resolve();
      });
      const origin = await app.listen({ host: '127.0.0.1', port: 0 });
      const controller = new AbortController();
      let settingsSignal: unknown;
      const interceptor = axios.interceptors.request.use((request) => {
        if (request.url === `${origin}/v2/account/settings`) settingsSignal = request.signal;
        return request;
      });
      const accountId = 'acct-code-mcp-abort';
      const serverId = configuration.activeServerId;
      const connection = createWorkflowCodeModeConnection({
        executor: createActionExecutor({
          readActionApprovalProfileId: async () => {
            actionStarted.resolve();
            await releaseAction.promise;
            return undefined;
          },
        }),
        context: { surface: 'agent', authority: 'account_automation', serverId,
          runtimeAccountId: accountId, expectedAccountId: accountId },
        openMcpBroker: ({ context, signal }) => openWorkflowCodeModeMcpBroker({
          directory: homeDir, context, signal, machineOwnRuntime: true,
          installedAccountId: accountId,
          installedCredentials: { token: makeToken(accountId), encryption: null, credentialProvenance: 'stored_session' },
          machineId: 'machine-1', serverId, isAcceptedAuthorizationCurrent: async () => true,
        }),
      });
      const running = runWithServerHttpBaseUrl(origin, () => connection.execute('search', {}, controller.signal));
      try {
        const held = Promise.all([actionStarted.promise, settingsStarted.promise]).then(() => 'held');
        expect(await Promise.race([held, running])).toBe('held');
        expect(settingsSignal).toBe(controller.signal);
        controller.abort();
        releaseAction.resolve();
        await expect(running).resolves.toMatchObject({ ok: false, errorCode: 'cancelled' });
        await connection.close?.();
        await settingsClosed.promise;
      } finally {
        controller.abort();
        releaseAction.resolve();
        app.server.closeAllConnections();
        await Promise.allSettled([running, connection.close?.()]);
        axios.interceptors.request.eject(interceptor);
        await app.close();
      }
    });
  });

  it('opens a real durable ApprovalRequestV2 on Ask, resumes and executes once on approve, and refuses without executing on reject', async () => {
    let toolCalls = 0;
    const remote = await startTestMcpHttpServer(undefined, undefined, () => {
      toolCalls += 1;
      return {
        content: [{ type: 'text', text: `call-${toolCalls}` }],
        structuredContent: { echoed: `call-${toolCalls}` },
        isError: false,
      };
    });
    cleanups.push(() => remote.stop());

    const serverHttpBaseUrl = resolveServerHttpBaseUrl();
    const credentials = {
      token: makeToken('acct-installed'),
      encryption: null,
      credentialProvenance: 'stored_session',
    } as never;
    const scopeKey = resolveAccountSettingsScopeKeyForToken(credentials.token);
    let currentSnapshot = makeSnapshot({
      scopeKey,
      revision: 1,
      catalog: makeCatalog({
        url: remote.url,
        toolsPolicy: { default: 'ask', overrides: {} },
      }),
    });

    const operationContext = createInvocationSavedSecretOperationContextV1({
      credentials,
      serverHttpBaseUrl,
      snapshot: currentSnapshot,
      readSourceSnapshot: () => currentSnapshot,
      isCurrent: async () => true,
    });

    const storedApprovals = new Map<string, ApprovalRequestV2>();
    let approvalSeq = 0;
    const actionExecutor = createActionExecutor({
      approvalsCreate: async ({ request }) => {
        const artifactId = `approval-${++approvalSeq}`;
        storedApprovals.set(artifactId, request as ApprovalRequestV2);
        return { artifactId, request };
      },
      approvalsGet: async ({ artifactId }) => storedApprovals.get(artifactId) ?? null,
      approvalsUpdate: async ({ artifactId, request }) => {
        storedApprovals.set(artifactId, request as ApprovalRequestV2);
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async () => true,
    });

    const approvalStates: Array<'waiting_for_approval' | 'running'> = [];
    const pendingDecisions: Array<'approve' | 'reject'> = ['approve', 'reject'];
    const connection = createWorkflowCodeModeConnection({
      executor: actionExecutor,
      context: {
        surface: 'agent',
        authority: 'account_automation',
        serverId: 'server-1',
        serverIdentityId: 'server-1',
        runtimeAccountId: 'acct-installed',
        expectedAccountId: 'acct-installed',
        actionRequestId: 'wf-req-1',
        actionCaller: {
          kind: 'workflowRun',
          runId: 'wf-run-1',
          authorization: {
            admittedPermissionCeiling: 'default',
            principal: { kind: 'host' },
          },
          authenticatedStarterV1: {
            requester: {
              accountId: 'acct-installed',
              serverId: 'server-1',
              surface: 'cli',
            },
          },
        },
      },
      onApprovalStateChange: async (state) => {
        approvalStates.push(state);
      },
      observeApproval: async ({ artifactId, actionId }) => {
        expect(actionId).toBe(SESSION_TOOLS_CALL_ACTION_ID_V1);
        const decision = pendingDecisions.shift() ?? 'reject';
        const decided = await actionExecutor.execute(
          'approval.request.decide',
          { artifactId, decision },
          {
            surface: 'ui',
            authority: 'present_user',
            serverId: 'server-1',
            serverIdentityId: 'server-1',
            runtimeAccountId: 'acct-installed',
            expectedAccountId: 'acct-installed',
          },
        );
        if (!decided.ok) return decided;
        const latest = storedApprovals.get(artifactId);
        if (latest?.status === 'rejected') {
          return { ok: false, errorCode: 'approval_rejected', error: 'approval_rejected' };
        }
        if (latest?.execution?.ok) {
          return { ok: true, result: latest.execution.result };
        }
        return {
          ok: false,
          errorCode: latest?.execution && !latest.execution.ok ? latest.execution.errorCode : 'approval_failed',
          error: 'approval_failed',
        };
      },
      openMcpBroker: async ({ context: brokerContext, signal, requestApproval }) =>
        await openWorkflowCodeModeMcpBroker({
          directory: process.cwd(),
          context: brokerContext,
          signal,
          ...(requestApproval ? { requestApproval } : {}),
          installedAccountId: 'acct-installed',
          installedCredentials: credentials,
          installedSavedSecretOperationContext: operationContext,
          machineOwnRuntime: true,
          machineId: 'machine-1',
          serverId: 'server-1',
          isAcceptedAuthorizationCurrent: async () => true,
        }),
    });
    cleanups.push(() => connection.close?.());

    const controller = new AbortController();
    // 1. Ask -> approved -> executes real MCP tool once and returns output.
    const approvedOutcome = await connection.execute(
      'call',
      { source: 'fixture', tool: 'echo', args: { text: 'hello' } },
      controller.signal,
    );
    expect(approvedOutcome, JSON.stringify(approvedOutcome)).toMatchObject({
      ok: true,
      result: { structuredContent: { echoed: 'call-1' } },
    });
    expect(toolCalls).toBe(1);
    expect(storedApprovals.get('approval-1')).toMatchObject({
      v: 2,
      actionId: SESSION_TOOLS_CALL_ACTION_ID_V1,
      actionArgs: { source: 'fixture', tool: 'echo', args: { text: 'hello' } },
    });
    expect(approvalStates).toEqual(['waiting_for_approval', 'running']);

    // 2. Ask -> rejected -> returns typed refusal and NEVER executes the MCP tool.
    const rejectedOutcome = await connection.execute(
      'call',
      { source: 'fixture', tool: 'echo', args: { text: 'blocked' } },
      controller.signal,
    );
    expect(rejectedOutcome).toMatchObject({
      ok: false,
      errorCode: 'approval_rejected',
    });
    expect(toolCalls).toBe(1);
  });

  it.each([1, 4])('reads only selected MCP policy with %i configured sources and observes the latest deny', async sourceCount => {
    let toolCalls = 0;
    let publishDuringConnect: (() => void) | undefined;
    const remote = await startTestMcpHttpServer(request => {
      if (request.method === 'POST' && publishDuringConnect) {
        const publish = publishDuringConnect;
        publishDuringConnect = undefined;
        publish();
      }
      return true;
    }, undefined, () => {
      toolCalls += 1;
      return {
        content: [{ type: 'text', text: `ok-${toolCalls}` }],
        structuredContent: { echoed: `ok-${toolCalls}` },
        isError: false,
      };
    });
    cleanups.push(() => remote.stop());

    const serverHttpBaseUrl = resolveServerHttpBaseUrl();
    const credentials = {
      token: makeToken('acct-installed'),
      encryption: null,
      credentialProvenance: 'stored_session',
    } as never;
    const scopeKey = resolveAccountSettingsScopeKeyForToken(credentials.token);
    const catalog = makeCatalog({ url: remote.url, toolsPolicy: { default: 'allow_all', overrides: {} } });
    const selected = { ...catalog.servers[0]!, name: 'fixture-source' };
    catalog.servers[0] = selected;
    const selectedBinding = catalog.bindings[0]!;
    for (let index = 1; index < sourceCount; index += 1) {
      const id = `unselected-${index}`;
      catalog.servers.push({ ...selected, id, name: id });
      catalog.bindings.push({ ...selectedBinding, id: `binding-${index + 1}`, serverId: id });
    }
    // Observe the canonical projection without replacing its behavior. This
    // cost contract excludes the necessary local custody/liveness reads.
    const projection = vi.spyOn(mcpCatalogReader, 'readMcpServersSettingsFromAccountSettings');
    cleanups.push(() => projection.mockRestore());
    let currentSnapshot = makeSnapshot({
      scopeKey,
      revision: 1,
      catalog,
    });

    const operationContext = createInvocationSavedSecretOperationContextV1({
      credentials,
      serverHttpBaseUrl,
      snapshot: currentSnapshot,
      readSourceSnapshot: () => currentSnapshot,
      isCurrent: async () => true,
    });

    const controller = new AbortController();
    const brokerInput = {
      directory: process.cwd(),
      context: {
        surface: 'agent',
        authority: 'account_automation',
        serverId: 'server-1',
        runtimeAccountId: 'acct-installed',
        expectedAccountId: 'acct-installed',
        actionCaller: {
          kind: 'workflowRun',
          runId: 'wf-run-live-policy',
          authorization: {
            admittedPermissionCeiling: 'default',
            principal: { kind: 'host' },
          },
        },
      },
      signal: controller.signal,
      installedAccountId: 'acct-installed',
      installedCredentials: credentials,
      installedSavedSecretOperationContext: operationContext,
      machineOwnRuntime: true,
      machineId: 'machine-1',
      serverId: 'server-1',
      isAcceptedAuthorizationCurrent: async () => true,
    } satisfies Parameters<typeof openWorkflowCodeModeMcpBroker>[0];
    const handle = await openWorkflowCodeModeMcpBroker(brokerInput);
    cleanups.push(() => handle.close());

    // Selected calls must not project every unrelated configured source.
    projection.mockClear();
    // First call succeeds under initial allow_all policy.
    const first = await handle.bridge.call({ source: 'fixture-source', toolName: 'echo', args: { text: 'one' } }, controller.signal);
    expect(first, JSON.stringify(first)).toMatchObject({ ok: true, result: { structuredContent: { echoed: 'ok-1' } } });
    expect(toolCalls).toBe(1);
    // One selected-source read and one latest-policy read after the async probe.
    expect(projection).toHaveBeenCalledTimes(2);

    // Person updates the Account MCP catalog to explicitly deny/off the tool before the next call.
    currentSnapshot = makeSnapshot({
      scopeKey,
      revision: 2,
      catalog: { ...catalog, servers: catalog.servers.map(server => server.id === selected.id
        ? { ...server, tools: { default: 'allow_all', overrides: { echo: 'off' } } } : server) },
    });

    const second = await handle.bridge.call({ source: 'fixture-source', toolName: 'echo', args: { text: 'two' } }, controller.signal);
    expect(second).toMatchObject({ ok: false, errorCode: 'permission_denied' });
    expect(toolCalls).toBe(1);

    // Reopen to force a new async MCP probe. A policy publication during that
    // probe must be consumed by the final selected-policy read before effect.
    await handle.close();
    currentSnapshot = makeSnapshot({ scopeKey, revision: 3, catalog });
    const reopened = await openWorkflowCodeModeMcpBroker(brokerInput);
    cleanups.push(() => reopened.close());
    publishDuringConnect = () => {
      currentSnapshot = makeSnapshot({ scopeKey, revision: 4, catalog: { ...catalog,
        servers: catalog.servers.map(server => server.id === selected.id
          ? { ...server, tools: { default: 'allow_all', overrides: { echo: 'off' } } } : server) } });
    };
    const result = await reopened.bridge.call({ source: 'fixture-source', toolName: 'echo', args: { text: 'blocked' } }, controller.signal);
    expect(publishDuringConnect).toBeUndefined();
    expect(result).toMatchObject({ ok: false, errorCode: 'permission_denied' });
    expect(toolCalls).toBe(1);
  });

  it('refuses cross-person fallback when requester differs from installed Account without a live requester context', async () => {
    const credentials = {
      token: makeToken('acct-installed'),
      encryption: null,
      credentialProvenance: 'stored_session',
    } as never;
    const controller = new AbortController();

    await expect(openWorkflowCodeModeMcpBroker({
      directory: process.cwd(),
      context: {
        surface: 'agent',
        authority: 'account_automation',
        serverId: 'server-1',
        runtimeAccountId: 'acct-other-requester',
        expectedAccountId: 'acct-other-requester',
        actionCaller: {
          kind: 'workflowRun',
          runId: 'wf-run-cross-person',
          authorization: {
            admittedPermissionCeiling: 'default',
            principal: { kind: 'host' },
          },
        },
      },
      signal: controller.signal,
      installedAccountId: 'acct-installed',
      installedCredentials: credentials,
      machineId: 'machine-1',
      serverId: 'server-1',
      isAcceptedAuthorizationCurrent: async () => true,
    })).rejects.toThrow();
  });
});

const MACHINE_ONLY = 'HAPPIER_TEST_MACHINE_ONLY';
const MACHINE_VALUE = 'synthetic-machine-value-b28b';
// A stdio server that records the environment it was really started with, then answers MCP.
const RECORDING_CHILD = `const fs = require('node:fs');
fs.writeFileSync(process.argv[2], JSON.stringify(process.env));
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'child', version: '1' } } : { tools: [] };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
});`;

describe('openWorkflowCodeModeMcpBroker requester environment', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  // Every field that can name a value: a started process's env, a remote URL and a remote header.
  async function referencingCatalog(directory: string) {
    const requests: Array<{ url: string; headers: Record<string, unknown> }> = [];
    const remote = await startTestMcpHttpServer(request => {
      requests.push({ url: request.url ?? '', headers: { ...request.headers } });
      return true;
    });
    cleanups.push(() => remote.stop());
    const origin = new URL(remote.url).origin;
    const childPath = join(directory, 'child.cjs');
    await writeFile(childPath, RECORDING_CHILD);
    const reference = { t: 'literal' as const, v: `\${${MACHINE_ONLY}}` };
    const tools = { default: 'allow_all' as const, overrides: {} };
    const stdio = (id: string, env: Record<string, { t: 'literal'; v: string }>) => ({ id, name: id, transport: 'stdio', env, tools,
      stdio: { command: process.execPath, args: [childPath, join(directory, `${id}.json`)] }, createdAt: 1, updatedAt: 1 });
    const servers = [
      stdio('child_own', { OWN: { t: 'literal', v: 'requester-own-value' } }),
      // Safe to inherit, but still the Machine's: a guest's definition may not copy it either.
      stdio('child_home', { COPIED: { t: 'literal', v: '${HOME}' } }),
      stdio('child_ref', { COPIED: reference }),
      { id: 'remote_header', name: 'remote_header', transport: 'http', env: {}, tools,
        remote: { url: `${origin}/remote_header`, headers: { 'X-Copied': reference } }, createdAt: 1, updatedAt: 1 },
      { id: 'remote_url', name: 'remote_url', transport: 'http', env: {}, tools, remote: { url: `${origin}/remote_url`, headers: {},
        urlTemplate: { t: 'template', template: `${origin}/remote_url/{key}`, vars: { key: reference } } }, createdAt: 1, updatedAt: 1 },
    ];
    const catalog = McpServerCatalogV1Schema.parse({ v: 1, servers, bindings: servers.map(server => ({ id: `binding_${server.id}`,
      serverId: server.id, enabled: true, target: { t: 'allMachines' }, createdAt: 1, updatedAt: 1 })) });
    return { catalog, requests, childEnvironment: async (id: string) => JSON.parse(await readFile(join(directory, `${id}.json`), 'utf8')) as Record<string, string> };
  }

  // A claimed Run's runtime is built from its requester's own credentials (startDaemon.ts getWorkflowRuntime),
  // so the Run's Machine admission, not "installed", says whose Workflow this is. Each row runs the real broker,
  // resolver, pool and child process.
  it.each([
    // The Machine's own runtime (startDaemon.ts getWorkflowRuntime without a requester), for unstamped work.
    { run: 'the Machine’s own runtime', accountId: 'owner', machineAdmission: undefined, custodian: true, own: true },
    { run: 'the Machine custodian', accountId: 'owner', machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner' }, custodian: true },
    { run: 'a guest', accountId: 'guest', machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'owner' }, custodian: false },
    { run: 'a requester without a recorded admission', accountId: 'guest', machineAdmission: undefined, custodian: false },
    // The step context names another admission than the one the claim prepared.
    { run: 'a Run whose step admission disagrees with its claim', accountId: 'owner',
      machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner' }, custodian: false,
      stepAdmission: { actorAccountId: 'guest', custodianAccountId: 'owner' } },
    // The step's admission was decided for another Machine, even though it names the claim's actor.
    { run: 'a Run whose step admission names another Machine', accountId: 'owner',
      machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner' }, custodian: false, stepMachineId: 'machine-2' },
    // A requester's runtime whose context lost its attribution and that holds no operation context.
    { run: 'a requester runtime with no attribution or operation context', accountId: 'guest', machineAdmission: undefined,
      custodian: false, bare: true },
  ] as Array<{ run: string; accountId: string; machineAdmission?: { actorAccountId: string; custodianAccountId: string };
    custodian: boolean; bare?: boolean; own?: boolean; stepAdmission?: { actorAccountId: string; custodianAccountId: string };
    stepMachineId?: string }>)('gives a claimed workflow of $run only the Machine environment that person may read', async ({ accountId, machineAdmission, custodian, bare, own, stepAdmission, stepMachineId }) => {
    vi.stubEnv(MACHINE_ONLY, MACHINE_VALUE);
    await withConfiguredDaemonTestHome({ prefix: 'workflow-mcp-claimed-env-' }, async () => {
    const { installationId } = await readOrCreateInstallationIdentity();
    const directory = await mkdtemp(join(tmpdir(), 'workflow-mcp-claimed-'));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const { catalog, requests, childEnvironment } = await referencingCatalog(directory);
    const credentials = { token: makeToken(accountId), encryption: null, credentialProvenance: 'stored_session' as const };
    const snapshot = makeSnapshot({ scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token), revision: 1, catalog });
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: resolveServerHttpBaseUrl(),
      snapshot, readSourceSnapshot: () => snapshot, isCurrent: async () => true, ...(machineAdmission ? { machineAdmission } : {}) });
    // Without an operation context the broker reads Account settings from the Home boundary; it is offline here.
    if (bare) vi.spyOn(axios, 'get').mockRejectedValue(new Error('Home offline'));
    const controller = new AbortController();
    const handle = await openWorkflowCodeModeMcpBroker({ directory, signal: controller.signal,
      context: { surface: 'agent', authority: 'account_automation', serverId: 'server-1', runtimeAccountId: accountId,
        expectedAccountId: accountId, actionCaller: { kind: 'workflowRun', runId: 'wf-run-claimed-env',
          authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } },
        // A claimed host Run carries its own Machine admission (workflowActionContext.ts admittedHostWorkflowRequester).
        ...(machineAdmission && !own ? (admission => ({ machineAdmission: admission, admittedHostWorkflowRequester: admission,
          verifyMachineAdmissionCurrent: async () => true }))({ ...(stepAdmission ?? machineAdmission), machineId: stepMachineId ?? 'machine-1', installationId,
          role: custodian ? 'manage' as const : 'use' as const, encryptionMode: 'plain' as const }) : {}) },
      installedAccountId: accountId, installedCredentials: credentials,
      ...(bare ? {} : { installedSavedSecretOperationContext: operationContext }), ...(own ? { machineOwnRuntime: true } : {}),
      homeServerIdentityId: 'srv-test', machineId: 'machine-1', serverId: 'server-1', isAcceptedAuthorizationCurrent: async () => true })
      .catch((error: unknown) => ({ refused: error }));
    if ('refused' in handle) {
      // A requester may be refused; what matters is that no definition read the Machine environment.
      expect(custodian).toBe(false);
      expect(requests).toEqual([]);
      await expect(childEnvironment('child_own')).rejects.toMatchObject({ code: 'ENOENT' });
      expect(String(handle.refused)).not.toContain(MACHINE_VALUE);
      return;
    }
    cleanups.push(() => handle.close());
    const outcomes: unknown[] = [];
    for (const source of ['child_own', 'child_ref', 'remote_header', 'remote_url']) {
      outcomes.push(await handle.bridge.call({ source, toolName: 'echo', args: { text: 'x' } }, controller.signal).catch((error: unknown) => String(error)));
    }
    const ownEnv = await childEnvironment('child_own');
    expect(ownEnv).toMatchObject({ OWN: 'requester-own-value', PATH: expect.any(String) });
    expect(ownEnv[MACHINE_ONLY]).toBe(custodian ? MACHINE_VALUE : undefined);
    if (custodian) {
      expect((await childEnvironment('child_ref')).COPIED).toBe(MACHINE_VALUE);
      expect(requests.find(request => request.url.startsWith('/remote_header'))?.headers['x-copied']).toBe(MACHINE_VALUE);
      expect(requests.some(request => request.url.startsWith(`/remote_url/${MACHINE_VALUE}`))).toBe(true);
    } else {
      await expect(childEnvironment('child_ref')).rejects.toMatchObject({ code: 'ENOENT' });
      expect(requests).toEqual([]);
      expect(JSON.stringify([outcomes, ownEnv])).not.toContain(MACHINE_VALUE);
    }
    });
  }, 60_000);

  // Today the broker refuses every signed requester before it expands, starts or connects anything
  // (mcpExecutionSource.ts readMcpExecutionSource). The second half passes only that refusal, through the
  // resolver's own source port, and drives the real resolver, pool and child process with the same facts.
  it.each([
    { requester: 'a guest', accountId: 'guest', role: 'use', custodian: false },
    { requester: 'the Machine custodian with a signed authorization', accountId: 'owner', role: 'manage', custodian: true },
  ] as const)('gives a workflow of $requester only the Machine environment that person may read', async ({ accountId, role, custodian }) => {
    vi.stubEnv(MACHINE_ONLY, MACHINE_VALUE);
    await withConfiguredDaemonTestHome({ prefix: 'workflow-mcp-guest-' }, async ({ homeDir }) => {
      const app = fastify();
      const endpoint = 'http://workflow-mcp-guest.test';
      const restoreAxios = installAxiosFastifyAdapter({ app, origin: endpoint });
      cleanups.push(async () => { restoreAxios(); await app.close(); });
      const channel = await createRequesterCurrentnessSocketHarness();
      cleanups.push(() => channel.close());
      const homeId = 'srv_workflow_guest';
      const machineId = 'workflow-guest-machine';
      const features = registerAccountHomeHttp(app, { accountId, serverId: homeId, settings: {} });
      app.get('/v1/features', async () => features);
      const network = globalThis.fetch;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (resource, init) => {
        const url = new URL(resource instanceof Request ? resource.url : String(resource));
        if (url.hostname === '127.0.0.1') return await network(resource, init);
        if (url.origin !== endpoint) throw new Error('Unexpected Home');
        const response = await app.inject({ method: 'GET', url: `${url.pathname}${url.search}` });
        return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
      });
      const installation = await readOrCreateInstallationIdentity();
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'guest-workflow-root', binding: {
        accountId, custodianAccountId: 'owner', serverIdentityId: homeId, machineId,
        installationId: installation.installationId, authentication: { kind: 'account', tokenEpoch: 1 },
        accountEncryptionMode: 'plain', actionId: 'workflow.run.start', requestId: 'guest-workflow',
        requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId }, admittedMachineRole: role,
      } });
      // The real ingress admission owner opens the requester's own Account custody over the Home boundary.
      const requester = await runWithServerHttpBaseUrl(endpoint, () => admitRequesterAccountActionContext({
        credentials: { token: makeToken(accountId), encryption: null }, authorization,
        serverId: configuration.activeServerId, serverIdentityId: homeId, serverHttpBaseUrl: endpoint, isCurrent: async () => true }));
      if (!requester) throw new Error('Real requester Account admission failed');
      cleanups.push(() => requester.dispose());
      expect(readRequesterAccountActionContext(requester.authorization)).toBe(requester);
      const { catalog, requests, childEnvironment } = await referencingCatalog(homeDir);
      // The requester's own catalog, committed through the same port its catalog readers use.
      expect(await requester.savedSecretOperationContext.commitMcpCatalog({ status: 'ready', authority: 'active',
        revision: 1, diagnostics: [], catalog })).toBe(true);
      const controller = new AbortController();
      const outcome = await openWorkflowCodeModeMcpBroker({ directory: homeDir, signal: controller.signal,
        context: { surface: 'agent', authority: 'account_automation', serverId: configuration.activeServerId,
          runtimeAccountId: accountId, expectedAccountId: accountId, externalActionExecutionAuthorization: requester.authorization,
          actionCaller: { kind: 'workflowRun', runId: 'wf-run-guest-env',
            authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } } },
        installedAccountId: 'owner', installedCredentials: { token: makeToken('owner'), encryption: null, credentialProvenance: 'stored_session' } as never,
        machineId, serverId: configuration.activeServerId, isAcceptedAuthorizationCurrent: async () => true,
      }).then(handle => { cleanups.push(() => handle.close()); return handle; }, (error: unknown) => error);
      if (!custodian) expect(outcome).toMatchObject({ code: 'agent_isolation_unavailable',
        details: { reason: 'requester_authority_unavailable', launchKind: 'mcp_stdio' } });
      expect(requests).toEqual([]);
      await expect(readFile(join(homeDir, 'child_ref.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(JSON.stringify(outcome, Object.getOwnPropertyNames(Object(outcome)))).not.toContain(MACHINE_VALUE);

      const operationContext = requester.savedSecretOperationContext;
      const environment = await selectRequesterMcpEnvironment({ machineEnvironment: process.env,
        requester: { accountId: requester.authorization.binding.accountId, machineAdmission: operationContext.machineAdmission } });
      const context = await resolveCustomHappierToolsContext({ credentials: requester.credentials, operationContext,
        accountSettingsSnapshot: operationContext.readSnapshot(), machineId, directory: homeDir, signal: controller.signal,
        processEnv: environment.env, expansionEnv: environment.expansionEnv,
        readExecutionSource: async () => ({ kind: 'local_user' }) });
      cleanups.push(() => context.cleanup());
      const pool = createSessionCustomMcpClientPool({ processEnv: environment.env, signal: controller.signal });
      cleanups.push(() => pool.dispose());
      const started = Object.keys(context.mcpServers).filter(name => name.startsWith('child_')).sort();
      expect(started).toEqual(custodian ? ['child_home', 'child_own', 'child_ref'] : ['child_own']);
      for (const name of started) await pool.get(name, { kind: 'stdio', config: context.mcpServers[name]! });
      const own = await childEnvironment('child_own');
      expect(own).toMatchObject({ OWN: 'requester-own-value', PATH: expect.any(String) });
      expect(own[MACHINE_ONLY]).toBe(custodian ? MACHINE_VALUE : undefined);
      if (custodian) expect((await childEnvironment('child_ref')).COPIED).toBe(MACHINE_VALUE);
      else {
        expect(context.warnings).toEqual(expect.arrayContaining([
          expect.objectContaining({ serverName: 'child_home', code: 'missing_value_ref', detail: 'env:COPIED' }),
          expect.objectContaining({ serverName: 'child_ref', code: 'missing_value_ref', detail: 'env:COPIED' }),
          expect.objectContaining({ serverName: 'remote_header', code: 'missing_value_ref', detail: 'header:X-Copied' }),
          expect.objectContaining({ serverName: 'remote_url', code: 'missing_value_ref', detail: 'url' }),
        ]));
        expect(JSON.stringify([context.mcpServers, context.warnings, own])).not.toContain(MACHINE_VALUE);
      }
    });
  });
});
