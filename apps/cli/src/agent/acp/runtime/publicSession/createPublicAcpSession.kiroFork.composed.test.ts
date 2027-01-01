import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import type { AgentSessionOpenRequest, AgentSessionRuntime, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';

import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { waitForCondition } from '@/testkit/async/waitFor';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createKiroAgentRuntime } from '../../../../../../../packages/plugins/kiro/src/agent/runtime/factory';
import { KIRO_PLUGIN } from '../../../../../../../packages/plugins/kiro/src/manifest';
import { createPublicAcpSession } from './createPublicAcpSession';

function nativeKiroFixture(cwd: string, forkCapability: null | { _meta?: { kiro: { messageId: true } } }) {
  const forkRequest = join(cwd, 'native-kiro-fork-request.json');
  const forkResult = join(cwd, 'native-kiro-fork.json');
  const script = writeAcpTestAgentScript({ dir: cwd, fileName: 'kiro-native-fork.mjs', source: String.raw`
    import { createInterface } from 'node:readline';
    import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    const cwd = ${JSON.stringify(cwd)};
    const forkCapability = ${JSON.stringify(forkCapability)};
    const forkRequest = ${JSON.stringify(forkRequest)};
    const forkResult = ${JSON.stringify(forkResult)};
    const messages = join(cwd, 'native-kiro-parent.jsonl');
    const readMessages = () => readFileSync(messages, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    const update = (sessionId, update) => send({ method: 'session/update', params: { sessionId, update } });
    let active;
    let nextMessage = 0;
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line);
      if (id === undefined) continue;
      if (method === 'initialize') {
        send({ id, result: { protocolVersion: 1, agentInfo: { name: 'kiro-cli', version: '2.33.1' },
          agentCapabilities: { loadSession: true, sessionCapabilities: forkCapability ? { fork: forkCapability } : {} } } });
      } else if (method === 'session/new') {
        active = 'kiro-parent';
        send({ id, result: { sessionId: active } });
      } else if (method === 'session/fork') {
        // Model the provider boundary. Kiro gives the ID alone and the child must be loaded.
        writeFileSync(forkRequest, JSON.stringify(params));
        const rows = readMessages();
        const target = params._meta?.kiro?.messageId === undefined
          ? rows.length - 1
          : rows.findIndex(row => row.id === params._meta.kiro.messageId);
        if (params.sessionId !== 'kiro-parent' || params.cwd !== cwd || params.mcpServers?.length !== 0 || target < 0) {
          send({ id, error: { code: -32602, message: 'Unexpected selected-message fork request' } });
          continue;
        }
        writeFileSync(forkResult, JSON.stringify(rows.slice(0, target + 1)));
        send({ id, result: { sessionId: 'kiro-child' } });
      } else if (method === 'session/load' && params.sessionId === 'kiro-child' && existsSync(forkResult)) {
        active = 'kiro-child';
        send({ id, result: {} });
      } else if (method === 'session/prompt' && params.sessionId === active) {
        if (active === 'kiro-parent') {
          const userMessageId = ['kiro-native-first', 'kiro-native-second'][nextMessage++];
          const text = params.prompt[0].text;
          appendFileSync(messages, JSON.stringify({ id: userMessageId, text }) + '\n');
          update(active, { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'user_message_id_assigned', userMessageId } } });
          update(active, { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'context_usage', usagePercentage: 2 } } });
          update(active, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'parent response' } });
        } else {
          const rows = JSON.parse(readFileSync(forkResult, 'utf8'));
          const text = rows.map(row => row.text).join(',');
          const userMessageId = 'kiro-native-child-' + rows.length;
          rows.push({ id: userMessageId, text: params.prompt[0].text });
          writeFileSync(forkResult, JSON.stringify(rows));
          update(active, { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'user_message_id_assigned', userMessageId } } });
          update(active, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
        }
        send({ id, result: { stopReason: 'end_turn' } });
      } else {
        send({ id, error: { code: -32601, message: method } });
      }
    }
  ` });
  const manifest = KIRO_PLUGIN.manifest;
  const agent = PluginAgentContributionV2Schema.parse(manifest.contributes.agents?.find(value => value.id === 'kiro'));
  const plugin = { id: manifest.id, version: manifest.version };
  return {
    forkRequest,
    async open(request: AgentSessionOpenRequest) {
      const signal = new AbortController().signal;
      const factory = await createKiroAgentRuntime({ plugin, agent, signal });
      if (!factory.sessions) throw new Error('Kiro sessions unavailable');
      const services = createUnavailablePluginServices();
      const host = createAcpSessionRuntimeContextFixture({
        agent, pluginId: plugin.id, pluginVersion: plugin.version, sessionId: request.sessionId, directory: cwd, signal,
        services: { ...services, connectedAccounts: { ...services.connectedAccounts, async getBinding() { return null; } } },
        protocols: { acp: {
          open: (openRequest, options) => createPublicAcpSession(openRequest, options, {
            pluginId: plugin.id, agentId: agent.id, signal, isCurrent: () => true,
            systemTools: { resolve: async () => ({ toolId: 'kiro-cli', launch: {
              kind: 'binary', executablePath: process.execPath, args: [script],
            } }) },
            interactions: host.context.session.services.interactions,
            media: host.context.session.services.media,
            models: host.context.session.services.models,
            modes: host.context.session.services.modes,
          }),
          async openExecutionRunConversationV1() { throw new Error('Unexpected finite run'); },
        } },
      });
      try {
        const runtime = await factory.sessions.open(request, host.context);
        return { runtime, async dispose() {
          try { await runtime.dispose(); } finally { await host.dispose(); }
        } };
      } catch (error) {
        await host.dispose();
        throw error;
      }
    },
  };
}

async function send(runtime: AgentSessionRuntime, events: AgentSessionRuntimeEvent[], turnId: string, text: string) {
  await runtime.send({ inputIds: [turnId], input: { text }, delivery: { kind: 'newTurn', turnId } });
  await waitForCondition(() => events.some(event => event.kind === 'turn-complete' && event.turnId === turnId), {
    timeoutMs: 5_000, intervalMs: 10, label: `Kiro turn ${turnId}`,
  });
}

it.each([
  { title: 'selected completed turn and reopens the retained child', forkCapability: { _meta: { kiro: { messageId: true as const } } }, exact: true,
    expectedHistory: 'keep the first prompt' },
  { title: 'latest when only standard fork is advertised', forkCapability: {}, exact: false,
    expectedHistory: 'keep the first prompt,exclude the second prompt' },
])('forks Kiro through the $title', async ({ forkCapability, exact, expectedHistory }) => {
  await withTempDir('happier-kiro-exact-fork-', async cwd => {
    const fixture = nativeKiroFixture(cwd, forkCapability);
    const parent = await fixture.open({ kind: 'create', sessionId: 'host-parent', cwd });
    const events: AgentSessionRuntimeEvent[] = [];
    const watchParent = parent.runtime.watch(event => events.push(event));
    try {
      expect(parent.runtime.runtimeCapabilities?.sessionCapabilities.sessionFork).toMatchObject({
        conversation: 'supported', fromMessage: exact ? 'supported' : 'unsupported',
      });
      await send(parent.runtime, events, 'host-first', 'keep the first prompt');
      await send(parent.runtime, events, 'host-second', 'exclude the second prompt');
      const boundaries = events.filter(event => event.kind === 'turn-rollback-boundary');
      expect(boundaries.map(({ turnId }) => turnId)).toEqual(['host-first', 'host-second']);
      const providerCheckpoint = boundaries[0]?.providerCheckpoint;
      expect(providerCheckpoint).toBeDefined();
      if (!providerCheckpoint) throw new Error('Missing Kiro provider checkpoint');
      const child = await fixture.open({ kind: 'fork', sessionId: 'host-child', cwd,
        source: { sessionId: 'host-parent', providerSessionId: 'kiro-parent', cwd,
          ...(exact ? { target: { turnId: 'host-first', providerCheckpoint } } : {}) } });
      const childEvents: AgentSessionRuntimeEvent[] = [];
      const watchChild = child.runtime.watch(event => childEvents.push(event));
      const childPrompt = 'Remember this child-only prompt';
      try {
        await send(child.runtime, childEvents, 'host-child-first', childPrompt);
        expect(childEvents.filter(event => event.kind === 'message-delta')).toEqual([
          expect.objectContaining({ turnId: 'host-child-first', text: expectedHistory }),
        ]);
      } finally { watchChild.dispose(); await child.dispose(); }
      const childProviderSessionId = childEvents.find(event => event.kind === 'provider-session-id')?.providerSessionId;
      expect(childProviderSessionId).toBe('kiro-child');
      if (!exact || !childProviderSessionId) return;

      const reopened = await fixture.open({ kind: 'resume', sessionId: 'host-child', cwd, providerSessionId: childProviderSessionId });
      const reopenedEvents: AgentSessionRuntimeEvent[] = [];
      const watchReopened = reopened.runtime.watch(event => reopenedEvents.push(event));
      try {
        expect(reopened.runtime.runtimeCapabilities?.sessionCapabilities.sessionFork).toMatchObject({
          conversation: 'supported', fromMessage: 'supported',
        });
        await send(reopened.runtime, reopenedEvents, 'host-child-after-reopen', 'What do you remember?');
        expect(reopenedEvents).toContainEqual(expect.objectContaining({
          kind: 'provider-session-id', providerSessionId: childProviderSessionId,
        }));
        expect(reopenedEvents.filter(event => event.kind === 'message-delta')).toEqual([
          expect.objectContaining({ turnId: 'host-child-after-reopen', text: `${expectedHistory},${childPrompt}` }),
        ]);
        expect(reopenedEvents).toContainEqual(expect.objectContaining({
          kind: 'turn-rollback-boundary', turnId: 'host-child-after-reopen',
          providerCheckpoint: { kind: 'kiro_user_message_id', messageId: 'kiro-native-child-2' },
        }));
      } finally { watchReopened.dispose(); await reopened.dispose(); }
    } finally { watchParent.dispose(); await parent.dispose(); }
  });
});

it.each([
  { forkCapability: {}, reason: 'Kiro with latest fork only' },
  { forkCapability: null, reason: 'Kiro without advertised fork support' },
])('refuses to dispatch the anchored fork for $reason', async ({ forkCapability }) => {
  await withTempDir('happier-kiro-unavailable-fork-', async cwd => {
    const fixture = nativeKiroFixture(cwd, forkCapability);
    await expect(fixture.open({ kind: 'fork', sessionId: 'host-child', cwd,
      source: { sessionId: 'host-parent', providerSessionId: 'kiro-parent', cwd,
        target: { turnId: 'host-first', providerCheckpoint: { kind: 'kiro_user_message_id', messageId: 'kiro-native-first' } } } })).rejects.toMatchObject({
      code: 'agent_session_fork_unavailable',
      data: { effectAttempted: false },
      diagnostic: { code: 'agent_session_fork_unavailable' },
    });
    expect(existsSync(fixture.forkRequest)).toBe(false);
  });
});
