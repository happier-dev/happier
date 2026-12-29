import { STEER_REQUIRES_OWN_TURN } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { TestInteractions } from '@/agent/acp/testkit/interactionsFixture';
import type { AgentAcpRuntimeOptions, AgentSessionOpenRequest, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ConnectedAccountBindingEvent } from '@happier-dev/plugin-sdk/connected-accounts';
import { expect, it } from 'vitest';

import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { withTempDir } from '@/testkit/fs/tempDir';
import { resolveAntigravityLaunch } from '../../../../../../../packages/plugins/antigravity/src/agent/runtime/factory';
import { COPILOT_ACP_RUNTIME_DEFINITION } from '../../../../../../../packages/plugins/copilot/src/agent/acp/definition';
import { buildGrokAcpRuntimeDefinition } from '../../../../../../../packages/plugins/grok/src/agent/acp/definition';
import { KIRO_ACP_RUNTIME_DEFINITION } from '../../../../../../../packages/plugins/kiro/src/agent/acp/runtimeDefinition';
import { createOhMyPiAgentRuntime } from '../../../../../../../packages/plugins/ohmypi/src/agent/runtime/engine';

import { createPublicAcpSession } from './createPublicAcpSession';

const definitions = {
  antigravity: resolveAntigravityLaunch({}).options.definition,
  copilot: COPILOT_ACP_RUNTIME_DEFINITION,
  grok: buildGrokAcpRuntimeDefinition({}),
  kiro: KIRO_ACP_RUNTIME_DEFINITION,
};

it.each([
  { engine: 'copilot', advertise: true, permission: 'denied', description: 'keeps words for a new turn after a denial' },
  { engine: 'copilot', advertise: true, permission: 'approved', description: 'steers after approval' },
  { engine: 'copilot', advertise: true, description: 'injects into the incumbent turn' },
  { engine: 'copilot', advertise: true, dropped: true, description: 'keeps a native idle refusal retryable' },
  { engine: 'copilot', advertise: false, description: 'refuses a session without the extension' },
  { engine: 'kiro', advertise: true, description: 'accepts the exact injected input' },
  { engine: 'kiro', advertise: true, dropped: true, description: 'rejects the exact cleared input' },
  { engine: 'kiro', advertise: true, terminalWithoutReceipt: true, description: 'settles missing evidence before turn completion' },
  { engine: 'kiro', advertise: false, description: 'refuses a session without the extension' },
  { engine: 'kiro', advertise: true, disconnect: true, description: 'settles missing evidence before a failed process exit' },
  { engine: 'kiro', advertise: true, disconnect: true, cleanExit: true, description: 'settles missing evidence before a clean process exit' },
  { engine: 'grok', advertise: true, description: 'refuses undeclared concurrent prompts' },
  { engine: 'antigravity', advertise: false, description: 'uses the declared concurrent prompt' },
  { engine: 'ohmypi', advertise: true, dropped: true, description: 'keeps a native refusal retryable' },
  { engine: 'ohmypi', advertise: true, description: 'accepts the negotiated extension receipt' },
  { engine: 'ohmypi', advertise: false, description: 'refuses a session without the extension' },
] as const)('$engine ACP steering $description', async (scenario) => {
  const { engine, advertise } = scenario;
  const permission = 'permission' in scenario ? scenario.permission : null;
  const disconnect = 'disconnect' in scenario;
  const cleanExit = 'cleanExit' in scenario;
  const dropped = 'dropped' in scenario;
  const terminalWithoutReceipt = 'terminalWithoutReceipt' in scenario;
  const expectedSupport = engine === 'antigravity' || (advertise && engine !== 'grok');
  await withTempDir('acp-native-steering-', async cwd => {
    const marker = `steer-${engine}-applied-to-incumbent`;
    const script = writeAcpTestAgentScript({ dir: cwd, fileName: 'agent.mjs', source: String.raw`
      import { createInterface } from 'node:readline';
      import { setTimeout } from 'node:timers/promises';
      const engine = ${JSON.stringify(engine)};
      const advertise = ${advertise};
      const permission = ${JSON.stringify(permission)};
      const disconnect = ${disconnect};
      const cleanExit = ${cleanExit};
      const dropped = ${dropped};
      const terminalWithoutReceipt = ${terminalWithoutReceipt};
      const sessionId = 'vendor-session';
      const send = frame => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
      const chunk = text => send({ method: 'session/update', params: {
        sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
      } });
      let original;
      let answer;
      for await (const line of createInterface({ input: process.stdin })) {
        const { method, id, params, result: response } = JSON.parse(line);
        if (method === 'initialize') {
          send({ id, result: { protocolVersion: 1, authMethods: engine === 'grok'
            ? [{ id: 'cached_token', name: 'Cached credentials' }] : [], agentCapabilities: { _meta: {
            kiro: { extensionMethods: advertise ? ['_session/steer'] : [] },
          } }, ...(['copilot', 'ohmypi'].includes(engine) ? { _meta: { steering: { supported: advertise } } } : {}) } });
        } else if (method === 'authenticate') {
          send({ id, result: {} });
        } else if (method === 'session/new') {
          send({ id, result: { sessionId } });
        } else if (method === 'session/prompt' && original === undefined) {
          original = id;
          chunk('incumbent working');
          if (permission) send({ id: 700, method: 'session/request_permission', params: {
            sessionId, toolCall: { toolCallId: 'command', title: 'Run command', kind: 'execute', status: 'pending',
              rawInput: { command: 'echo ready', commands: [] } },
            options: [
              { optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' },
              { optionId: 'reject_once', kind: 'reject_once', name: 'Deny' },
            ],
          } });
        } else if (method === undefined && id === 700) {
          answer = response;
        } else if (method === '_test/permission_answer') {
          send({ id, result: answer ?? null });
        } else if (method === '_test/finish_denied_prompt') {
          send({ id: original, result: { stopReason: 'cancelled' } });
          send({ id, result: {} });
        } else if (permission === 'denied' && method === 'session/prompt') {
          chunk(params.prompt[0].text);
          send({ id, result: { stopReason: 'end_turn' } });
        } else if (engine === 'antigravity' && method === 'session/prompt' && params?.sessionId === sessionId) {
          chunk(params.prompt[0].text);
          send({ id: original, result: { stopReason: 'end_turn' } });
          send({ id, result: { stopReason: 'end_turn' } });
        } else if (advertise && original !== undefined && params?.sessionId === sessionId && (
          (engine === 'kiro' && method === '_session/steer' && typeof params.message === 'string') ||
          (engine === 'grok' && method === '_x.ai/interject' && params.interjectionId === 'input-steer' &&
            params.content?.[0]?.type === 'text' && params.content[0].text === params.text) ||
          (engine === 'ohmypi' && method === '_session/steering' && params.prompt?.[0]?.type === 'text') ||
          (engine === 'copilot' && method === '_session/steering' &&
            params._meta?.steering?.idleBehavior === 'promptRequired' && params.prompt?.[0]?.type === 'text')
        )) {
          if (disconnect) process.exit(cleanExit ? 0 : 1);
          if (engine === 'kiro') {
            if (typeof params.messageId !== 'string') {
              send({ id, error: { code: -32602, message: 'A caller identity is required for this fixture' } });
              continue;
            }
            const messageId = 'steer-' + params.messageId;
            const evidence = kiro => send({ method: 'session/update', params: {
              sessionId, update: { sessionUpdate: 'session_info_update', _meta: { kiro } },
            } });
            evidence({ kind: 'steering_queued', messageId, content: params.message });
            if (!terminalWithoutReceipt) send({ id, result: { queued: true, messageId } });
            await setTimeout(50);
            if (dropped) {
              evidence({ kind: 'steering_injected', messageId: 'steer-other-input', content: params.message });
              evidence({ kind: 'steering_cleared', messageIds: [messageId] });
            } else if (!terminalWithoutReceipt) {
              evidence({ kind: 'steering_injected', messageId, content: params.message });
              chunk(params.message);
            }
            send({ id: original, result: { stopReason: 'end_turn' } });
            continue;
          }
          if (engine === 'copilot' && dropped) {
            send({ id, result: { outcome: 'promptRequired', reason: 'noRunningTurn' } });
            send({ id: original, result: { stopReason: 'end_turn' } });
            continue;
          }
          if (engine === 'ohmypi' && dropped) {
            send({ id, result: { outcome: 'promptRequired' } });
            send({ id: original, result: { stopReason: 'end_turn' } });
            continue;
          }
          const result = engine === 'copilot' ? { outcome: 'injected' }
            : engine === 'grok' ? { status: 'queued' }
            : { outcome: 'injected', queue: 'steering' };
          chunk(params.message ?? params.text ?? params.prompt[0].text);
          send({ id: original, result: { stopReason: 'end_turn' } });
          await setTimeout(50);
          send({ id, result });
        } else if (id !== undefined) {
          send({ id, error: { code: -32601, message: 'Unexpected vendor method or request shape' } });
        }
      }
    ` });
    const signal = new AbortController().signal;
    const open = (request: AgentSessionOpenRequest, options: AgentAcpRuntimeOptions) => createPublicAcpSession(request, options, {
      pluginId: engine, agentId: engine, signal, isCurrent: () => true,
      systemTools: { resolve: async ({ toolId }) => ({ toolId, launch: {
        kind: 'binary', executablePath: process.execPath, args: [script],
      } }) },
      interactions: new TestInteractions(async request => {
        if (request.kind !== 'approval' || !permission) throw new Error('Unexpected interaction');
        return { requestId: 'command-approval', kind: 'approval', status: permission === 'denied' ? 'declined' : 'approved',
          ...(request.nativeChoices ? { nativeChoice: { requirementId: request.nativeChoices.requirementId,
            choiceId: permission === 'denied' ? 'reject_once' : 'allow_once' } } : {}) };
      }),
      media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
      models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
    });
    const request = { kind: 'create', sessionId: 'native-steer', cwd } as const;
    const session = engine === 'ohmypi'
      ? await (await createOhMyPiAgentRuntime({ plugin: { id: 'happier.agent.ohmypi', version: '0.0.0' }, agent: { id: engine }, signal }))
        .sessions.open(request, {
          signal,
          protocols: { acp: { open } },
          services: { connectedAccounts: {
            getBinding: async () => null,
            watch(_purpose: string, listener: (event: ConnectedAccountBindingEvent) => void | Promise<void>) {
              queueMicrotask(() => void listener({ kind: 'resync', authorityChanged: false }));
              return { dispose() {} };
            },
          } },
        } as unknown as AgentSessionRuntimeContext)
      : await open(request, {
        transport: { kind: 'stdio', executable: { kind: 'systemTool', id: engine } },
        definition: definitions[engine],
      });
    const events: AgentSessionRuntimeEvent[] = [];
    const subscription = session.watch(event => events.push(event));
    try {
      expect(session.inFlightSteerSupported).toBe(expectedSupport);
      await session.send({ inputIds: ['original'], input: { text: 'Start working' }, delivery: { kind: 'newTurn', turnId: 'incumbent' },
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } });
      await expect.poll(() => events.some(event => event.kind === 'message-delta')).toBe(true);
      if (permission) await expect.poll(() => session.requestExtension('_test/permission_answer', {}))
        .toMatchObject({ outcome: { outcome: 'selected', optionId: permission === 'denied' ? 'reject_once' : 'allow_once' } });
      const delivery = { kind: 'steer', turnId: 'incumbent' } as const;
      const result = await session.send({ inputIds: ['input-steer'], input: { text: marker }, delivery });
      if (permission === 'denied') {
        expect(result).toMatchObject({ status: 'rejected', diagnostic: { code: STEER_REQUIRES_OWN_TURN }, retryable: true });
        await session.requestExtension('_test/finish_denied_prompt', {});
        await expect.poll(() => events.some(event => event.kind === 'turn-cancelled' && event.turnId === 'incumbent')).toBe(true);
        await session.send({ inputIds: ['input-steer'], input: { text: marker }, delivery: { kind: 'newTurn', turnId: 'following' } });
        await expect.poll(() => events.find(event => event.kind === 'message-delta' && event.text === marker))
          .toMatchObject({ turnId: 'following' });
        return;
      }
      if (!expectedSupport) {
        expect(result).toMatchObject({ status: 'unsupported', diagnostic: { code: 'acp_steer_unsupported' } });
        expect(events).not.toContainEqual(expect.objectContaining({ kind: 'input-accepted', inputIds: ['input-steer'] }));
        return;
      }
      if (dropped) {
        expect(result).toMatchObject({
          status: 'rejected', retryable: true, diagnostic: { code: 'native_steer_requires_turn_admission' },
        });
        expect(events).not.toContainEqual(expect.objectContaining({ kind: 'input-accepted', inputIds: ['input-steer'] }));
        expect(events).not.toContainEqual(expect.objectContaining({ kind: 'input-rejected', inputIds: ['input-steer'] }));
        return;
      }
      expect(result).toEqual({ status: 'admitted' });
      if (disconnect) {
        await expect.poll(() => events.find(event => event.kind === 'runtime-ended')).toBeDefined();
        const receipt = events.findIndex(event => event.kind === 'input-custody-unknown' && event.inputIds.includes('input-steer'));
        const terminal = events.findIndex(event => event.kind === 'turn-failed' && event.turnId === 'incumbent');
        expect(receipt).toBeGreaterThanOrEqual(0);
        expect(receipt).toBeLessThan(terminal);
        expect(events.at(-1)).toMatchObject({ kind: 'runtime-ended' });
        return;
      }
      await expect.poll(() => events.find(event => event.kind === 'turn-complete')).toMatchObject({ turnId: 'incumbent' });
      if (terminalWithoutReceipt) {
        expect(events).not.toContainEqual(expect.objectContaining({ kind: 'input-accepted', inputIds: ['input-steer'] }));
        const receipt = events.findIndex(event => event.kind === 'input-custody-unknown' && event.inputIds.includes('input-steer'));
        expect(receipt).toBeGreaterThanOrEqual(0);
        expect(events[receipt]).toMatchObject({ issue: { code: 'acp_steer_custody_unknown' } });
        expect(receipt).toBeLessThan(events.findIndex(event => event.kind === 'turn-complete'));
        return;
      }
      expect(events).toContainEqual(expect.objectContaining({ kind: 'input-accepted', inputIds: ['input-steer'], delivery }));
      expect(events.findIndex(event => event.kind === 'input-accepted' && event.inputIds.includes('input-steer')))
        .toBeLessThan(events.findIndex(event => event.kind === 'turn-complete'));
      expect(events).toContainEqual(expect.objectContaining({
        kind: 'message-delta', text: expect.stringContaining(marker), turnId: 'incumbent',
      }));
      expect(events.filter(event => event.kind === 'turn-start' || event.kind === 'turn-cancelled')).toEqual([
        expect.objectContaining({ kind: 'turn-start', turnId: 'incumbent' }),
      ]);
    } finally { subscription.dispose(); await session.dispose(); }
  });
});
