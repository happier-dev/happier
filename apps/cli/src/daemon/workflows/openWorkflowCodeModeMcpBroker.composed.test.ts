import { afterEach, describe, expect, it } from 'vitest';
import {
  accountSettingsParse,
  createActionExecutor,
  type ApprovalRequestV2,
} from '@happier-dev/protocol';
import type { McpServerCatalogV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { SESSION_TOOLS_CALL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { startTestMcpHttpServer } from '@/mcp/bridges/remoteMcpBridge.testkit';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createWorkflowCodeModeConnection } from './createWorkflowCodeModeConnection';
import { openWorkflowCodeModeMcpBroker } from './daemonRuntime';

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

  it('respects a newer explicit deny/off in the Account MCP catalog on subsequent calls through the same open broker', async () => {
    let toolCalls = 0;
    const remote = await startTestMcpHttpServer(undefined, undefined, () => {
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
    let currentSnapshot = makeSnapshot({
      scopeKey,
      revision: 1,
      catalog: makeCatalog({
        url: remote.url,
        toolsPolicy: { default: 'allow_all', overrides: {} },
      }),
    });

    const operationContext = createInvocationSavedSecretOperationContextV1({
      credentials,
      serverHttpBaseUrl,
      snapshot: currentSnapshot,
      readSourceSnapshot: () => currentSnapshot,
      isCurrent: async () => true,
    });

    const controller = new AbortController();
    const handle = await openWorkflowCodeModeMcpBroker({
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
      machineId: 'machine-1',
      serverId: 'server-1',
      isAcceptedAuthorizationCurrent: async () => true,
    });
    cleanups.push(() => handle.close());

    // First call succeeds under initial allow_all policy.
    const first = await handle.bridge.call({ source: 'fixture', toolName: 'echo', args: { text: 'one' } }, controller.signal);
    expect(first, JSON.stringify(first)).toMatchObject({ ok: true, result: { structuredContent: { echoed: 'ok-1' } } });
    expect(toolCalls).toBe(1);

    // Person updates the Account MCP catalog to explicitly deny/off the tool before the next call.
    currentSnapshot = makeSnapshot({
      scopeKey,
      revision: 2,
      catalog: makeCatalog({
        url: remote.url,
        toolsPolicy: { default: 'allow_all', overrides: { echo: 'off' } },
      }),
    });

    const second = await handle.bridge.call({ source: 'fixture', toolName: 'echo', args: { text: 'two' } }, controller.signal);
    expect(second).toMatchObject({ ok: false, errorCode: 'permission_denied' });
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
