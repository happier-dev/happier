import { describe, expect, it } from 'vitest';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';

import { openCodexNativeAppServerConversation } from './native.js';
import { prepareCodexConnectedAccountKeyRequest } from '../connectedAccountKeys.js';
import { CODEX_WORKSPACE_ACCESS_TOKEN_PURPOSE } from '../../../connectedAccounts/workspaceAccessToken.js';

const configuration = {
  mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
  permissionIntent: { value: 'read-only', updatedAtMs: 0 }, options: {},
  allowedTools: ['mcp__wilson-intake__*'], unlistedTools: 'deny',
} as const;

describe('Codex tool restriction launch boundaries', () => {
  it('refuses a selected key before attaching to an already-running server with another upstream', async () => {
    const request = prepareCodexConnectedAccountKeyRequest({
      kind: 'resume' as const, sessionId: 'selected-key-proxy', cwd: '/workspace', providerSessionId: 'thread-1',
      connectedAccounts: [{ purpose: 'kimi-code-api-key', account: {
        service: { pluginId: 'happier.agent.kimi', localId: 'kimi-code' }, accountId: 'selected' } }],
      launchEnvironment: { values: { KIMI_API_KEY: 'fake-key', KIMI_CODE_BASE_URL: 'https://api.kimi.com/coding/v1' }, unset: [] },
      configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: 'kimi-for-coding', updatedAtMs: 0 },
        permissionIntent: { value: 'default' as const, updatedAtMs: 0 }, options: {} },
      runtimeDescriptorV1: { v: 1 as const, agentId: 'codex', agent: {
        backendMode: 'appServer', providerSessionId: 'thread-1', appServerTransport: 'daemonProxy',
      } },
    });
    const beforeLaunch = { services: { exec: { readEnvironment: () => ({}) } } } as AgentSessionRuntimeContext;
    await expect(openCodexNativeAppServerConversation(request, beforeLaunch))
      .rejects.toMatchObject({ code: 'agent_startup_transport_failed', retryable: false });
  });

  it.each(['cloud', 'daemonProxy'] as const)('refuses a retained Run workspace token on %s', async transport => {
    const providerSessionId = '5db9d20b-19f9-41b8-a786-0f42369fd81d';
    const context = {
      signal: new AbortController().signal,
      services: { exec: { readEnvironment: () => ({}) } },
    } as AgentSessionRuntimeContext;
    await expect(openCodexNativeAppServerConversation({
      kind: 'resume', sessionId: 'retained-run', cwd: '/workspace', providerSessionId,
      runnerConnectedAccountPurposes: [CODEX_WORKSPACE_ACCESS_TOKEN_PURPOSE],
      launchEnvironment: { values: { CODEX_HOME: '/selected-account-home' }, unset: [] },
      runtimeDescriptorV1: {
        v: 1, agentId: 'codex', agent: { backendMode: 'appServer', providerSessionId, appServerTransport: transport },
      },
    }, context)).rejects.toMatchObject({ code: 'agent_startup_transport_failed', retryable: false });
  });

  it.each([
    [null, "This conversation runs in Codex's own background server, where Happier can't limit what Codex uses. Start a new Session instead."],
    ['plan', "This conversation runs in Codex's own background server, where Happier can't limit the agents Codex starts. To use Plan, start a new Session in Plan. To continue here, choose Default."],
  ] as const)('shows the recovery for a refused linked Session in mode %s', async (mode, message) => {
    // The refusal must precede any process/host service access.
    const unavailableContext = {} as AgentSessionRuntimeContext;
    await expect(openCodexNativeAppServerConversation({
      kind: 'resume', sessionId: 'restricted', cwd: '/workspace', providerSessionId: 'thread-1',
      configuration: { ...configuration, mode: { ...configuration.mode, value: mode } },
      runtimeDescriptorV1: {
        v: 1, agentId: 'codex', agent: {
          backendMode: 'appServer', providerSessionId: 'thread-1', appServerTransport: 'daemonProxy',
        },
      },
    }, unavailableContext)).rejects.toMatchObject({ code: 'codex_tool_restriction_unsupported_transport',
      diagnostic: { code: 'codex_tool_restriction_unsupported_transport', severity: 'error', message } });
  });

  it('refuses Restricted Cloud resume before accessing the vendor CLI or credentials', async () => {
    const context = { signal: new AbortController().signal } as AgentSessionRuntimeContext;
    await expect(openCodexNativeAppServerConversation({
      kind: 'resume', sessionId: 'restricted-cloud', cwd: '/workspace',
      providerSessionId: '5db9d20b-19f9-41b8-a786-0f42369fd81d',
      configuration,
      runtimeDescriptorV1: {
        v: 1, agentId: 'codex', agent: { backendMode: 'appServer', appServerTransport: 'cloud' },
      },
    }, context)).rejects.toMatchObject({
      code: 'cloud_permission_policy_unsupported', data: { effectAttempted: false }, retryable: false,
    });
  });

});
