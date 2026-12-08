import { describe, expect, it, vi } from 'vitest';
import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor.js';

function createPinExecutor(sessionOrganizationPinSet: NonNullable<ActionExecutorDeps['sessionOrganizationPinSet']>) {
  // Unused host effect ports fail loudly; admission, policy and dispatch remain real.
  const unexpectedBoundary = async (): Promise<never> => { throw new Error('unexpected host boundary'); };
  const deps: ActionExecutorDeps = {
    executionRunStart: unexpectedBoundary, executionRunList: unexpectedBoundary, executionRunGet: unexpectedBoundary,
    detachedExecutionRunSend: unexpectedBoundary, executionRunStop: unexpectedBoundary, executionRunAction: unexpectedBoundary,
    executionRunWait: unexpectedBoundary, sessionOpen: unexpectedBoundary, sessionFork: unexpectedBoundary,
    sessionRollback: unexpectedBoundary, sessionSpawnNew: unexpectedBoundary, pathsListRecent: unexpectedBoundary,
    machinesList: unexpectedBoundary, serversList: unexpectedBoundary, reviewEnginesList: unexpectedBoundary,
    agentsBackendsList: unexpectedBoundary, agentsModelsList: unexpectedBoundary, sessionSendMessage: unexpectedBoundary,
    sessionPermissionRespond: unexpectedBoundary, sessionUserActionAnswer: unexpectedBoundary, sessionModeSet: unexpectedBoundary,
    sessionModesList: unexpectedBoundary, sessionTargetPrimarySet: unexpectedBoundary, sessionTargetTrackedSet: unexpectedBoundary,
    sessionList: unexpectedBoundary, sessionActivityGet: unexpectedBoundary, sessionRecentMessagesGet: unexpectedBoundary,
    resetGlobalVoiceAgent: () => { throw new Error('unexpected host boundary'); },
    sessionOrganizationPinSet,
  };
  return createActionExecutor(deps);
}

describe('session.organization.pin.set', () => {
  it('declares the one organization batch route and binds its Session list to the batch body', async () => {
    const { getActionSpec } = await import('./actionSpecs.js');
    const { bindHomeDomainHttpRequestV1 } = await import('./homeDomainHttpBinding.js');
    const spec = getActionSpec('session.organization.pin.set');
    expect(spec.serverTransport).toEqual({ method: 'POST', path: '/v2/session-organization/batch', sessionBatchOp: 'pin' });
    expect(bindHomeDomainHttpRequestV1({ transport: spec.serverTransport!, inputSchema: spec.inputSchema,
      input: { sessionIds: ['s1', 's2'], pinned: true, serverId: 'home' } }).body)
      .toEqual({ sessionIds: ['s1', 's2'], op: { kind: 'pin', request: { pinned: true } } });
  });

  it('writes a named surface for every listed Session through the Account transport and retains its acknowledged memberships', async () => {
    // The host port is the real Account HTTP write boundary.
    const pin = (sessionId: string) => ({ sessionId, sortKey: 'a', pinnedAt: 10, listPinned: false, railPinned: true });
    const sessionOrganizationPinSet = vi.fn(async () => ({ results: [
      { sessionId: 's1', ok: true as const, result: { pin: pin('s1') } },
      { sessionId: 's2', ok: false as const, error: 'session-pin-limit-exceeded' as const, limit: 50 },
    ] }));
    const executor = createPinExecutor(sessionOrganizationPinSet);
    await expect(executor.execute('session.organization.pin.set',
      { sessionIds: ['s1', 's2'], pinned: true, surface: 'rail', serverId: 'srv_home1' }, {
        surface: 'cli', authority: 'account_automation', serverId: 'home1', serverIdentityId: 'srv_home1',
      }))
      .resolves.toEqual({ ok: true, result: { results: [
        { sessionId: 's1', ok: true, result: { pin: pin('s1') } },
        { sessionId: 's2', ok: false, error: 'session-pin-limit-exceeded', limit: 50 },
      ] } });
    expect(sessionOrganizationPinSet).toHaveBeenCalledWith(expect.objectContaining({
      sessionIds: ['s1', 's2'], request: { pinned: true, surface: 'rail' }, serverId: 'srv_home1',
    }));
    sessionOrganizationPinSet.mockClear();
    await expect(executor.execute('session.organization.pin.set',
      { sessionIds: ['s1'], pinned: true, surface: 'rail', serverId: 'srv_foreign' }, {
        surface: 'cli', authority: 'account_automation', serverId: 'home1', serverIdentityId: 'srv_home1',
      })).resolves.toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
    expect(sessionOrganizationPinSet).not.toHaveBeenCalled();
  });

  it('rejects unsupported surface input or an empty Session list before the Account mutation', async () => {
    const sessionOrganizationPinSet = vi.fn();
    const executor = createPinExecutor(sessionOrganizationPinSet);
    for (const input of [{ sessionIds: ['s1'], pinned: true, surface: 'other' }, { sessionIds: [], pinned: true }, { sessionId: 's1', pinned: true }]) {
      await expect(executor.execute('session.organization.pin.set', input, { surface: 'cli', authority: 'account_automation' }))
        .resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    }
    expect(sessionOrganizationPinSet).not.toHaveBeenCalled();
  });

  it('does not acknowledge a different target, order or membership as a successful pin write', async () => {
    for (const results of [
      [{ sessionId: 's1', ok: true, result: { pin: { sessionId: 'foreign', sortKey: 'a', pinnedAt: 10, listPinned: true, railPinned: true } } }],
      [{ sessionId: 's1', ok: true, result: { pin: { sessionId: 's1', sortKey: 'a', pinnedAt: 10, listPinned: true, railPinned: false } } }],
      [{ sessionId: 'other', ok: false, error: 'session-not-found' }],
      [],
    ]) {
      const executor = createPinExecutor(async () => ({ results }));
      await expect(executor.execute('session.organization.pin.set',
        { sessionIds: ['s1'], pinned: true, surface: 'rail' }, { surface: 'cli', authority: 'account_automation' }))
        .resolves.toMatchObject({ ok: false, errorCode: 'invalid_action_output' });
    }
  });
});
