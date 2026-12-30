import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import type { Client } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MCP_TOOL_CALL_TIMEOUT_MS, reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';

import {
  callMcpToolWithResolvedTimeout,
  resolveMcpToolCallRequestTimeoutMs,
} from './mcpToolCallRequestOptions';

describe('resolveMcpToolCallRequestTimeoutMs', () => {
  const envKeys = [
    'HAPPIER_MCP_TOOL_CALL_TIMEOUT_MS',
    'HAPPIER_MCP_EXECUTION_RUN_WAIT_TIMEOUT_GRACE_MS',
  ] as const;
  let envScope = createEnvKeyScope(envKeys);

  afterEach(() => {
    envScope.restore();
    envScope = createEnvKeyScope(envKeys);
  });

  it('uses a long default timeout instead of the MCP SDK 60s default', async () => {
    delete process.env.HAPPIER_MCP_TOOL_CALL_TIMEOUT_MS;
    delete process.env.HAPPIER_MCP_EXECUTION_RUN_WAIT_TIMEOUT_GRACE_MS;
    reloadConfiguration();

    expect(resolveMcpToolCallRequestTimeoutMs({ toolName: 'get_status', args: {} })).toBe(DEFAULT_MCP_TOOL_CALL_TIMEOUT_MS);
    expect(DEFAULT_MCP_TOOL_CALL_TIMEOUT_MS).toBeGreaterThan(60_000);
  });

  it('uses each hosted Session’s admitted timeout and wait grace concurrently', async () => {
    process.env.HAPPIER_MCP_TOOL_CALL_TIMEOUT_MS = '240000';
    process.env.HAPPIER_MCP_EXECUTION_RUN_WAIT_TIMEOUT_GRACE_MS = '45000';
    const calls = [
      { toolName: 'get_status', args: {} },
      { toolName: 'execution_run_wait', args: { runId: 'run_123', timeoutSeconds: 120 } },
    ];
    const readTimeouts = (timeout: string, grace: string) => runAddedHostedSession({
      environment: {
        HAPPIER_MCP_TOOL_CALL_TIMEOUT_MS: timeout,
        HAPPIER_MCP_EXECUTION_RUN_WAIT_TIMEOUT_GRACE_MS: grace,
      },
      workingDirectory: '/workspace',
      end: () => undefined,
    }, async () => {
      await Promise.resolve();
      const callTool = vi.fn<Client['callTool']>().mockResolvedValue({ content: [] });
      for (const call of calls) await callMcpToolWithResolvedTimeout({ client: { callTool }, ...call });
      return callTool.mock.calls.map(([, options]) => options?.timeout);
    });

    await expect(Promise.all([readTimeouts('310000', '12000'), readTimeouts('430000', '26000')]))
      .resolves.toEqual([[310_000, 132_000], [430_000, 146_000]]);
  });

  it('lets configuration env override the general MCP tool call timeout', async () => {
    process.env.HAPPIER_MCP_TOOL_CALL_TIMEOUT_MS = '240000';
    reloadConfiguration();

    expect(resolveMcpToolCallRequestTimeoutMs({
      toolName: 'get_status',
      args: {},
    })).toBe(240_000);
  });

  it.each(['execution_run_wait', 'mcp__happier__execution_run_wait'])('aligns %s timeout with timeoutSeconds plus configured grace', async (toolName) => {
    process.env.HAPPIER_MCP_EXECUTION_RUN_WAIT_TIMEOUT_GRACE_MS = '45000';
    reloadConfiguration();

    expect(resolveMcpToolCallRequestTimeoutMs({
      toolName,
      args: { runId: 'run_123', timeoutSeconds: 120 },
    })).toBe(165_000);
  });

  it.each(['wait', 'mcp__happier__wait'])('keeps %s observation deadline plus the existing transport grace', (toolName) => {
    process.env.HAPPIER_MCP_EXECUTION_RUN_WAIT_TIMEOUT_GRACE_MS = '45000';
    reloadConfiguration();
    expect(resolveMcpToolCallRequestTimeoutMs({ toolName, args: { timeout: { durationMs: 120000 } } })).toBe(165000);
  });

  it('keeps the original Session input wait alive through the scoped Action tool', () => {
    process.env.HAPPIER_MCP_TOOL_CALL_TIMEOUT_MS = '60000';
    process.env.HAPPIER_MCP_EXECUTION_RUN_WAIT_TIMEOUT_GRACE_MS = '45000';
    expect(resolveMcpToolCallRequestTimeoutMs({ toolName: 'action_execute',
      args: { actionId: 'session.input.result.get', input: { timeoutSeconds: 120 } } })).toBe(165_000);
    expect(resolveMcpToolCallRequestTimeoutMs({ toolName: 'action_execute',
      args: { actionId: 'session.input.result.get', input: {} } })).toBe(60_000);
  });
});

describe('callMcpToolWithResolvedTimeout', () => {
  const envKeys = ['HAPPIER_MCP_EXECUTION_RUN_WAIT_TIMEOUT_GRACE_MS'] as const;
  let envScope = createEnvKeyScope(envKeys);

  afterEach(() => {
    envScope.restore();
    envScope = createEnvKeyScope(envKeys);
  });

  it('carries execution_run_start start-and-wait timeout through the MCP client while keeping immediate starts at the default', async () => {
    process.env.HAPPIER_MCP_EXECUTION_RUN_WAIT_TIMEOUT_GRACE_MS = '45000';
    reloadConfiguration();

    const callTool = vi.fn().mockResolvedValue({ content: [] });
    const client = { callTool } as unknown as Pick<Client, 'callTool'>;

    await callMcpToolWithResolvedTimeout({
      client,
      toolName: 'execution_run_start',
      args: { waitForCompletion: true, waitTimeoutSeconds: 120 },
    });
    await callMcpToolWithResolvedTimeout({
      client,
      toolName: 'execution_run_start',
      args: { waitForCompletion: false },
    });
    await callMcpToolWithResolvedTimeout({
      client,
      toolName: 'mcp__happier__execution_run_start',
      args: { waitForCompletion: true, waitTimeoutSeconds: 120 },
    });

    expect(callTool).toHaveBeenNthCalledWith(
      1,
      { name: 'execution_run_start', arguments: { waitForCompletion: true, waitTimeoutSeconds: 120 } },
      { timeout: 165_000 },
    );
    expect(callTool).toHaveBeenNthCalledWith(
      2,
      { name: 'execution_run_start', arguments: { waitForCompletion: false } },
      { timeout: DEFAULT_MCP_TOOL_CALL_TIMEOUT_MS },
    );
    expect(callTool).toHaveBeenNthCalledWith(
      3,
      {
        name: 'mcp__happier__execution_run_start',
        arguments: { waitForCompletion: true, waitTimeoutSeconds: 120 },
      },
      { timeout: 165_000 },
    );
  });

  it('forwards the caller abort signal alongside the resolved timeout', async () => {
    const callTool = vi.fn().mockResolvedValue({ content: [] });
    const client = { callTool } as unknown as Pick<Client, 'callTool'>;
    const controller = new AbortController();

    await callMcpToolWithResolvedTimeout({
      client,
      toolName: 'get_status',
      args: {},
      signal: controller.signal,
    });

    expect(callTool).toHaveBeenCalledWith(
      { name: 'get_status', arguments: {} },
      expect.objectContaining({
        signal: controller.signal,
      }),
    );
  });

  it('forwards request metadata and progress handling alongside the resolved timeout', async () => {
    const callTool = vi.fn().mockResolvedValue({ content: [] });
    const client = { callTool } as unknown as Pick<Client, 'callTool'>;
    const onprogress = vi.fn();

    await callMcpToolWithResolvedTimeout({
      client,
      toolName: 'get_status',
      args: {},
      requestMetadata: { progressToken: 'downstream-progress', callId: 'codex-native-call', 'claudecode/toolUseId': 'claude-native-call' },
      onprogress,
    });

    expect(callTool).toHaveBeenCalledWith(
      {
        name: 'get_status',
        arguments: {},
        _meta: { progressToken: 'downstream-progress', callId: 'codex-native-call', 'claudecode/toolUseId': 'claude-native-call' },
      },
      expect.objectContaining({
        onprogress,
        resetTimeoutOnProgress: true,
      }),
    );
  });
});
