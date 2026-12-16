import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol';
import { createCliActionExecutorHarness } from '../createCliActionExecutorHarness';
import { formatHappierMcpToolFailure } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { projectCliActionFailure } from '@/cli/commands/session/shared/projectCliActionFailure';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';

// Socket.IO is the network boundary. The executor, origin publisher and RPC
// registration manager stay real; this Home connects but never confirms.
const { io } = vi.hoisted(() => ({ io: vi.fn() }));
vi.mock('socket.io-client', () => ({ io }));

afterEach(() => { vi.unstubAllEnvs(); io.mockReset(); });

describe('live CLI approval origin', () => {
  it.each([
    { refusal: 'the caller is another Account', runtimeAccountId: 'bob', sockets: 0 },
    { refusal: 'Home never confirms the terminal', runtimeAccountId: 'alice', sockets: 1 },
  ])('keeps its typed refusal and runs nothing when $refusal', async ({ runtimeAccountId, sockets }) => {
    vi.stubEnv('HAPPIER_SESSION_SOCKET_ACK_TIMEOUT_MS', '20');
    io.mockImplementation(() => createApiSessionSocketStub());
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'alice' })).toString('base64url')}.signature`;
    const lifetime = new AbortController();
    const sessionActivityGet = vi.fn();
    const approvalsCreate = vi.fn();
    const { executor } = createCliActionExecutorHarness({
      token, credentials: { token, encryption: null }, sessionId: 'session-a', mode: 'plain', ctx: null,
      getCurrentSessionMetadata: () => ({}),
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1, actions: {
        'session.activity.get': { approvalRequiredSurfaces: ['cli'] },
      } }) },
    }, {
      hostActionApprovalLifetime: { actionId: 'session.activity.get', surface: 'cli', signal: lifetime.signal },
      sessionActivityGet, approvalsCreate,
    });

    const result = await executor.execute('session.activity.get', { sessionId: 'session-a' }, {
      surface: 'cli', authority: 'account_automation', runtimeAccountId, defaultSessionId: 'session-a',
      serverId: 'home', serverIdentityId: 'srv_home', actionRequestId: 'origin-unavailable', signal: lifetime.signal,
    });

    expect(result).toMatchObject({ ok: false, errorCode: 'approval_origin_unavailable' });
    expect(io).toHaveBeenCalledTimes(sockets);
    expect(approvalsCreate).not.toHaveBeenCalled();
    expect(sessionActivityGet).not.toHaveBeenCalled();
    if (result.ok) throw new Error('Expected the refusal');
    // Both terminal readers show the way to recover beside the unchanged code.
    expect(result.error).not.toBe(result.errorCode);
    expect(projectCliActionFailure({ errorCode: result.errorCode, errorMessage: result.error }))
      .toMatchObject({ code: 'approval_origin_unavailable', message: result.error });
    expect(JSON.parse((formatHappierMcpToolFailure(result).content[0] as { text: string }).text))
      .toMatchObject({ errorCode: 'approval_origin_unavailable', error: result.error });
  });
});
