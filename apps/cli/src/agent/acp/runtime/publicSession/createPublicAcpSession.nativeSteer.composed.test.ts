import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { expect, it } from 'vitest';

import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { withTempDir } from '@/testkit/fs/tempDir';
import { buildGrokAcpRuntimeDefinition } from '../../../../../../../packages/plugins/grok/src/agent/acp/definition';
import { KIRO_ACP_RUNTIME_DEFINITION } from '../../../../../../../packages/plugins/kiro/src/agent/acp/runtimeDefinition';

import { createPublicAcpSession } from './createPublicAcpSession';

it.each([
  { engine: 'kiro', advertise: true },
  { engine: 'kiro', advertise: false },
  { engine: 'grok', advertise: true },
] as const)('uses the $engine ACP steer codec with advertisement $advertise', async ({ engine, advertise }) => {
  await withTempDir('acp-native-steering-', async cwd => {
    const marker = `steer-${engine}-applied-to-incumbent`;
    const script = writeAcpTestAgentScript({ dir: cwd, fileName: 'agent.mjs', source: String.raw`
      import { createInterface } from 'node:readline';
      const engine = ${JSON.stringify(engine)};
      const advertise = ${advertise};
      const sessionId = 'vendor-session';
      const send = frame => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
      const chunk = text => send({ method: 'session/update', params: {
        sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
      } });
      let original;
      for await (const line of createInterface({ input: process.stdin })) {
        const { method, id, params } = JSON.parse(line);
        if (method === 'initialize') {
          send({ id, result: { protocolVersion: 1, authMethods: engine === 'grok'
            ? [{ id: 'cached_token', name: 'Cached credentials' }] : [], agentCapabilities: { _meta: {
            kiro: { extensionMethods: advertise ? ['_session/steer'] : [] },
          } } } });
        } else if (method === 'authenticate') {
          send({ id, result: {} });
        } else if (method === 'session/new') {
          send({ id, result: { sessionId } });
        } else if (method === 'session/prompt' && original === undefined) {
          original = id;
          chunk('incumbent working');
        } else if (advertise && original !== undefined && params?.sessionId === sessionId && (
          (engine === 'kiro' && method === '_session/steer' && typeof params.message === 'string') ||
          (engine === 'grok' && method === 'x.ai/interject' && params.interjectionId === 'input-steer' &&
            params.content?.[0]?.type === 'text' && params.content[0].text === params.text)
        )) {
          send({ id, result: engine === 'kiro' ? { queued: true } : { status: 'queued' } });
          chunk(params.message ?? params.text);
          send({ id: original, result: { stopReason: 'end_turn' } });
        } else if (id !== undefined) {
          send({ id, error: { code: -32601, message: 'Unexpected vendor method or request shape' } });
        }
      }
    ` });
    const session = await createPublicAcpSession({ kind: 'create', sessionId: 'native-steer', cwd }, {
      transport: { kind: 'stdio', executable: { kind: 'systemTool', id: engine } },
      definition: engine === 'kiro' ? KIRO_ACP_RUNTIME_DEFINITION : buildGrokAcpRuntimeDefinition({}),
    }, {
      pluginId: engine, agentId: engine, signal: new AbortController().signal, isCurrent: () => true,
      systemTools: { resolve: async () => ({ toolId: engine, launch: {
        kind: 'binary', executablePath: process.execPath, args: [script],
      } }) },
      interactions: { async request() { throw new Error('Unexpected interaction'); } },
      media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
      models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
    });
    const events: AgentSessionRuntimeEvent[] = [];
    const subscription = session.watch(event => events.push(event));
    try {
      expect(session.inFlightSteerSupported).toBe(advertise);
      await session.send({ inputIds: ['original'], input: { text: 'Start working' }, delivery: { kind: 'newTurn', turnId: 'incumbent' } });
      await expect.poll(() => events.some(event => event.kind === 'message-delta')).toBe(true);
      const delivery = { kind: 'steer', turnId: 'incumbent' } as const;
      const result = await session.send({ inputIds: ['input-steer'], input: { text: marker }, delivery });
      if (!advertise) {
        expect(result).toMatchObject({ status: 'unsupported', diagnostic: { code: 'acp_steer_unsupported' } });
        return;
      }
      expect(result).toEqual({ status: 'admitted' });
      await expect.poll(() => events.find(event => event.kind === 'turn-complete')).toMatchObject({ turnId: 'incumbent' });
      expect(events).toContainEqual(expect.objectContaining({ kind: 'input-accepted', inputIds: ['input-steer'], delivery }));
      expect(events).toContainEqual(expect.objectContaining({ kind: 'message-delta', text: marker, turnId: 'incumbent' }));
      expect(events.filter(event => event.kind === 'turn-start' || event.kind === 'turn-cancelled')).toEqual([
        expect.objectContaining({ kind: 'turn-start', turnId: 'incumbent' }),
      ]);
    } finally { subscription.dispose(); await session.dispose(); }
  });
});
