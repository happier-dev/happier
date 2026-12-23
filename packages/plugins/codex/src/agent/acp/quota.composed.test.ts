import { expect, it, vi } from 'vitest';
import type { AgentExecutionRunConversationEventV1, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';

import { createPublicAcpExecutionRunConversation, createPublicAcpSession, type PublicAcpComposerDependencies } from '@/agent/acp/runtime/publicSession/createPublicAcpSession';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { withTempDir } from '@/testkit/fs/tempDir';
import { buildCodexNativeAcpRuntimeOptions } from './backend.js';

it.each([
  { scope: 'session', errorCode: -32003 },
  { scope: 'run', errorCode: -32003 },
  { scope: 'session', errorCode: 429 },
] as const)('reports native ACP failure $errorCode in a $scope', async ({ scope, errorCode }) => {
  await withTempDir('codex-acp-quota-', async cwd => {
    const reset = '2027-01-03T08:00:00Z';
    const error = errorCode === -32003
      ? { code: errorCode, message: 'Allowance has been spent', data: { poolId: 'codex', meterId: 'primary', resetsAt: reset } }
      : { code: errorCode, message: 'Too many requests' };
    const script = writeAcpTestAgentScript({ dir: cwd, fileName: 'codex-acp.mjs', source: `
      import { createInterface } from 'node:readline';
      for await (const line of createInterface({ input: process.stdin })) {
        const request = JSON.parse(line);
        if (request.id === undefined) continue;
        const result = request.method === 'initialize'
          ? { protocolVersion: 1, agentCapabilities: { quota: {} } }
          : request.method === 'session/new' ? { sessionId: 'native' } : {};
        const reply = request.method === 'session/prompt' ? { error: ${JSON.stringify(error)} } : { result };
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...reply }) + '\\n');
      }
    ` });
    const dependencies: PublicAcpComposerDependencies = {
      pluginId: 'happier.agent.codex', agentId: 'codex', signal: new AbortController().signal, isCurrent: () => true,
      systemTools: { async resolve() { throw new Error('Unexpected system tool'); } },
      managedDependencies: { async resolve() { return { command: process.execPath, args: [script], release() {} }; } },
      interactions: { async request() { throw new Error('Unexpected interaction'); } },
      media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
      models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
    };
    const sessionRequest = { kind: 'create', sessionId: 'session-quota', cwd,
      connectedAccounts: [{ purpose: 'primary', account: { service: OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE, accountId: 'fixture' } }],
    } as const;
    const runRequest = { kind: 'create', runId: 'run-quota', cwd, profile: { pluginId: 'happier.agent.codex', localId: 'codex' },
      runnerConnectedAccountPurposes: ['openai-api-key'], input: { text: 'go' },
    } as const;
    const runtime = scope === 'session'
      ? await createPublicAcpSession(sessionRequest, buildCodexNativeAcpRuntimeOptions(sessionRequest), dependencies)
      : await createPublicAcpExecutionRunConversation(runRequest, buildCodexNativeAcpRuntimeOptions(runRequest), dependencies);
    const events: Array<AgentSessionRuntimeEvent | AgentExecutionRunConversationEventV1> = [];
    const subscription = runtime.watch(event => events.push(event));
    try {
      await runtime.send({ inputIds: ['input'], input: { text: 'go' }, delivery: { kind: 'newTurn', turnId: 'turn' } });
      await vi.waitFor(() => expect(events.some(event => event.kind === 'turn-failed')).toBe(true));
      const failure = events.find(event => event.kind === 'turn-failed');
      if (errorCode === 429) {
        expect(failure?.diagnostic?.details).toMatchObject({ usageLimit: {
          limitCategory: 'rate_limit', quotaScope: 'unknown', resetAtMs: null,
        } });
      } else {
        expect(failure).toMatchObject({ diagnostic: { code: 'provider_usage_limit', details: {
          usageLimit: {
            limitCategory: 'usage_limit',
            quotaScope: 'unknown',
            resetAtMs: Date.parse(reset),
            connectedService: { serviceId: scope === 'run' ? 'happier.voice.openai/openai' : 'happier.agent.codex/openai-codex' },
          },
        } } });
      }
    } finally { subscription.dispose(); await runtime.dispose(); }
  });
});
