import fastify from 'fastify';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { bindManagedHerdrSession } from './bindManagedSession';
import { ApiSessionClient } from '@/api/session/sessionClient';
import { createPlainSessionFixture } from '@/testkit/backends/sessionFixtures';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';

// Stored credentials are an OS boundary; this test must never read the user's credentials.
vi.mock('@/persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: vi.fn(async () => null),
}));

describe('managed Herdr activity', () => {
  it('projects pending remote approvals before thinking and clears them through the real session state', async () => {
    const sessionSocket = createApiSessionSocketStub();
    // The test Home supports layout-0 Session updates and advertises no optional capabilities.
    const features = FeaturesResponseSchema.parse({ features: {} });
    const home = fastify();
    home.get('/v1/features', async () => features);
    home.get('/v1/auth/ping', async () => ({ ok: true }));
    onTestFinished(() => home.close());
    const origin = await home.listen({ host: '127.0.0.1', port: 0 });
    const session = new ApiSessionClient('test-token', createPlainSessionFixture({
      id: 'session-remote-approval',
      agentState: {
        requests: { approval: { tool: 'Write', arguments: { path: '/tmp/example' }, createdAt: 1 } },
      },
    }), {
      localMachineId: 'herdr-activity-machine',
      metadataAuthority: {
        kind: 'owner',
        credentials: { token: 'test-token', encryption: null },
        readCurrentCredentials: async () => null,
      },
      transport: {
        serverId: 'herdr-activity-home',
        serverUrl: origin,
        createSessionSocketTransport: () => ({
          socket: sessionSocket as never,
          transport: createSocketTransportAdapter(sessionSocket),
        }),
      },
    });
    const request = vi.fn(async () => ({}));
    try {
      bindManagedHerdrSession({
        session,
        client: { findPane: async () => ({ paneId: 'w1:p2', terminalId: 'term_42', workspaceId: 'w1', tabId: 'w1:t1' }), request },
        terminalId: 'term_42', agent: 'claude', sessionId: session.sessionId,
      });
      await vi.waitFor(() => expect(request).toHaveBeenLastCalledWith('pane.report_agent', expect.objectContaining({ state: 'blocked' })));
      session.keepAlive(true, 'remote');
      await vi.waitFor(() => expect(request).toHaveBeenLastCalledWith('pane.report_agent', expect.objectContaining({ state: 'blocked' })));

      // Exercise the supported older server's state update transport, not the current
      // owner-write HTTP tuple contract, which is independent of Herdr projection.
      await vi.waitFor(() => expect(sessionSocket.getHandler('update')).toBeTypeOf('function'));
      sessionSocket.trigger('update', UpdateContainerSchema.parse({
        id: 'approval-completed', seq: 1, createdAt: 2,
        body: {
          t: 'update-session', id: session.sessionId,
          agentState: {
            version: 1,
            value: JSON.stringify({
              ...session.getAgentStateSnapshot(),
              requests: {},
              completedRequests: { approval: { tool: 'Write', arguments: { path: '/tmp/example' }, createdAt: 1, completedAt: 2, status: 'approved' } },
            }),
          },
        },
      }));
      expect(session.getAgentStateSnapshot()?.requests).toEqual({});
      session.keepAlive(true, 'remote');
      await vi.waitFor(() => expect(request).toHaveBeenLastCalledWith('pane.report_agent', expect.objectContaining({ state: 'working' })));
      session.keepAlive(false, 'remote');
      await vi.waitFor(() => expect(request).toHaveBeenLastCalledWith('pane.report_agent', expect.objectContaining({ state: 'idle' })));
    } finally {
      await session.close();
    }
  });
});
