import type { AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import { assertAgentSessionRealtimeRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { describe, expect, it } from 'vitest';

import { withCodexNativeAttachFixture } from './runtime.nativeAttach.test-support.js';

const customProviderBinding = {
  connectionId: 'pc_work', model: { id: 'fixture-model', name: 'Fixture' },
  upstream: { protocol: 'openai-responses', normalizedUrl: 'https://gateway.example.test/v1', credential: 'apiKey' },
  materialization: { v: 1, kind: 'engineConfig', engineConfig: { v: 1, modelProvider: 'ollama', config: {} } },
} satisfies AgentSessionOpenRequest['providerBinding'];

describe('Codex native Session Voice readiness', () => {
  it('refuses the admitted brokered binding at INSPECT and START before asking Codex to start Realtime', async () => {
    await withCodexNativeAttachFixture(async (fixture) => {
      const session = await fixture.openConfiguredSession();
      const { realtimeConversation } = assertAgentSessionRealtimeRuntime(session);
      const refusal = {
        status: 'unavailable', reason: 'feature_unavailable',
        diagnostic: { code: 'codex_realtime_shared_account_unavailable' },
      };

      const requestCount = fixture.requests.length;
      await expect(realtimeConversation.inspect()).resolves.toMatchObject(refusal);
      await expect(realtimeConversation.start({ transport: { kind: 'webrtc', offerSdp: 'offer' } }))
        .resolves.toMatchObject(refusal);
      expect(fixture.requests.slice(requestCount).map(({ method }) => method)).toEqual([]);
    }, { providerBinding: customProviderBinding, providerBindingDeliveryMode: 'brokered', advertisesRealtime: true });
  });

  it.each([
    { title: 'native sign-in' },
    { title: 'a directly admitted custom provider', providerBinding: customProviderBinding, providerBindingDeliveryMode: 'direct' as const },
  ])('starts Realtime with $title', async ({ title: _title, ...options }) => {
    await withCodexNativeAttachFixture(async (fixture) => {
      const session = await fixture.openConfiguredSession();
      const { realtimeConversation } = assertAgentSessionRealtimeRuntime(session);

      await expect(realtimeConversation.inspect()).resolves.toEqual({ status: 'available', transport: 'webrtc' });
      await expect(realtimeConversation.start({ transport: { kind: 'webrtc', offerSdp: 'offer' } }))
        .resolves.toMatchObject({ status: 'started', transport: { kind: 'webrtc', answerSdp: 'answer' } });
      expect(fixture.requests.filter(({ method }) => method === 'thread/realtime/start')).toHaveLength(1);
    }, { ...options, advertisesRealtime: true });
  });

  it('asks the linked daemon about the exact resumed thread', async () => {
    await withCodexNativeAttachFixture(async (fixture) => {
      const session = await fixture.openConfiguredSession('linked-thread');
      const { realtimeConversation } = assertAgentSessionRealtimeRuntime(session);

      await expect(realtimeConversation.inspect()).resolves.toEqual({ status: 'available', transport: 'webrtc' });
      expect(fixture.requests.filter(({ method }) => method === 'experimentalFeature/list')).toEqual([
        { method: 'experimentalFeature/list', params: { threadId: 'linked-thread', cursor: null, limit: expect.any(Number) } },
      ]);
      expect(fixture.nativeLaunches).toHaveLength(0);
    }, { appServerTransport: 'daemonProxy' });
  });

  it('refuses before querying when the managed launch explicitly did not advertise support', async () => {
    await withCodexNativeAttachFixture(async (fixture) => {
      const session = await fixture.openConfiguredSession('managed-thread');
      const { realtimeConversation } = assertAgentSessionRealtimeRuntime(session);

      await expect(realtimeConversation.inspect()).resolves.toMatchObject({
        status: 'unavailable', reason: 'update_required', diagnostic: { code: 'codex_realtime_feature_not_advertised' },
      });
      expect(fixture.requests.some(({ method }) => method === 'experimentalFeature/list')).toBe(false);
    });
  });
});
