import { expect, it } from 'vitest';
import type { AgentExecutionRunEvent, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';

import { DEVIN_ACP_RUNTIME_DECLARATION } from '../../../../../../../packages/plugins/devin/src/agent/acp/runtimeDeclaration';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { withTempDir } from '@/testkit/fs/tempDir';
import { normalizePluginDeclarativeAcpRuntime } from '../definition/plugin';
import { createFiniteAcpRunFixture } from '../../testkit/createFiniteAcpRunFixture';
import { createPublicAcpSession, type PublicAcpComposerDependencies } from './createPublicAcpSession';

// Devin CLI 3000.18.2 includes this reply in its native ACP debug help.
const quotaReply = {
  code: -32011,
  message: 'Quota exhausted.',
  data: { 'cognition.ai/errorKind': 'resource_exhausted', 'cognition.ai/retryable': true },
};

const quotaDiagnostic = {
  code: 'provider_usage_limit',
  details: { usageLimit: {
    limitCategory: 'usage_limit',
    quotaScope: 'unknown',
    resetAtMs: null,
    connectedService: { serviceId: 'happier.agent.devin/devin-account' },
  } },
};

it.each([
  { surface: 'Session', reply: quotaReply, quota: true, retryAfterMs: null },
  { surface: 'Run', reply: quotaReply, quota: true, retryAfterMs: null },
  { surface: 'Session', reply: { ...quotaReply, data: { ...quotaReply.data, 'cognition.ai/retryAfterSeconds': 20 } }, quota: true, retryAfterMs: 20_000 },
  { surface: 'Session', reply: { ...quotaReply, data: {} }, quota: false, retryAfterMs: null },
  { surface: 'Session', reply: { ...quotaReply, code: 429, message: 'Too many requests' }, quota: false, retryAfterMs: null },
])('projects only the native Devin quota refusal in a $surface (quota: $quota, retry delay: $retryAfterMs)', async ({ surface, reply, quota, retryAfterMs }) => {
  await withTempDir('devin-acp-quota-', async directory => {
    const script = writeAcpTestAgentScript({ dir: directory, fileName: 'devin.mjs', source: `
      import { createInterface } from 'node:readline';
      for await (const line of createInterface({ input: process.stdin })) {
        const { id, method } = JSON.parse(line);
        if (id === undefined) continue;
        const response = method === 'session/prompt' ? { error: ${JSON.stringify(reply)} } :
          { result: method === 'initialize' ? { protocolVersion: 1, agentCapabilities: {} } : { sessionId: 'native-devin' } };
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...response }) + '\\n');
      }
    ` });
    const options = normalizePluginDeclarativeAcpRuntime(DEVIN_ACP_RUNTIME_DECLARATION);
    const dependencies: PublicAcpComposerDependencies = {
      pluginId: 'happier.agent.devin', agentId: 'devin', signal: new AbortController().signal, isCurrent: () => true,
      systemTools: { resolve: async () => ({ toolId: 'devin-cli', launch: { kind: 'binary', executablePath: process.execPath, args: [script] } }) },
      interactions: { async request() { throw new Error('Unexpected interaction'); } },
      media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
      models: { bind: () => ({ dispose() {} }) },
      modes: { bind: () => ({ dispose() {} }) },
    };
    if (surface === 'Run') {
      const run = await createFiniteAcpRunFixture({
        kind: 'create', runId: 'run', cwd: directory, profile: { pluginId: 'happier.agent.devin', localId: 'devin' },
        input: { text: 'Start the work' },
      }, options, dependencies);
      const events: AgentExecutionRunEvent[] = [];
      const watch = run.watch(event => { events.push(event); });
      try {
        await expect.poll(() => events.find(event => event.kind === 'run-failed')).toMatchObject({ diagnostic: quotaDiagnostic });
      } finally { watch.dispose(); await run.dispose(); }
      return;
    }

    const session = await createPublicAcpSession({ kind: 'create', sessionId: 'session', cwd: directory }, options, dependencies);
    const events: AgentSessionRuntimeEvent[] = [];
    const watch = session.watch(event => { events.push(event); });
    try {
      await session.send({ inputIds: ['input'], input: { text: 'Start the work' }, delivery: { kind: 'newTurn', turnId: 'turn' } });
      const readFailure = () => events.find(event => event.kind === 'turn-failed');
      await expect.poll(readFailure).toBeDefined();
      if (quota) expect(readFailure()).toMatchObject({ diagnostic: { ...quotaDiagnostic, details: { usageLimit: {
        ...quotaDiagnostic.details.usageLimit,
        retryAfterMs,
        resetAtMs: retryAfterMs ? expect.any(Number) : null,
      } } } });
      else expect(readFailure()).not.toMatchObject({ diagnostic: { code: 'provider_usage_limit' } });
    } finally { watch.dispose(); await session.dispose(); }
  });
});
