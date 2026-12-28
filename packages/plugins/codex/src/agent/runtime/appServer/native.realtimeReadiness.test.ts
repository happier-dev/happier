import { assertAgentSessionRealtimeRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { describe, expect, it } from 'vitest';

import { withCodexNativeAttachFixture } from './runtime.nativeAttach.test-support.js';

describe('Codex native Session Voice readiness', () => {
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
