import { describe, expect, it, vi } from 'vitest';

import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor.js';
import { getActionSpec, isPluginSurfaceExcludedActionId } from './actionSpecs.js';
import { bindHomeDomainHttpRequestV1 } from './homeDomainHttpBinding.js';
import { SessionAttentionSetInputV1Schema } from '../sessions/organization/attentionAction.js';
import { SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, SessionOrganizationBatchResponseV1Schema } from '../sessions/organization/batch.js';

describe('session.attention.set (ORC R-10)', () => {
  it('names the one organization batch route as its server transport', () => {
    const spec = getActionSpec('session.attention.set');

    expect(spec.serverTransport).toEqual({
      method: 'POST',
      path: SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1,
      sessionBatchOp: 'attentionStanding',
    });
    expect(bindHomeDomainHttpRequestV1({ transport: spec.serverTransport!, inputSchema: spec.inputSchema,
      input: { sessionIds: ['s-1', 's-2'], standing: false } })).toEqual({ method: 'POST', path: SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1,
      body: { sessionIds: ['s-1', 's-2'], op: { kind: 'attentionStanding', request: { standing: false } } } });
    expect(spec.inputSchema).toBe(SessionAttentionSetInputV1Schema);
    expect(spec.outputSchema).toBe(SessionOrganizationBatchResponseV1Schema);
    expect(spec.requiredAuthority).toBe('account_automation');
    expect(spec.surfaces).toMatchObject({ ui: true, cli: true, voice: true, agent: true, mcp: true, plugin: true, api: true });
    expect(isPluginSurfaceExcludedActionId(spec.id)).toBe(false);
  });

  it('writes Settle as standing:false and snooze as remindAt for every named Session through one port, with the exact Home', async () => {
    // The port is the HTTP boundary to the batch route; the executor's admission is real.
    const sessionAttentionSet = vi.fn(async (args: { sessionIds: readonly string[]; request: Record<string, unknown> }) => ({
      results: args.sessionIds.map(sessionId => ({ sessionId, ok: true, result: {
        standing: 'standing' in args.request
          ? { sessionId, standing: args.request.standing, updatedAt: 10 }
          : { sessionId, standing: false, remindAt: args.request.remindAt, updatedAt: 11 },
      } })),
    }));
    const executor = createActionExecutor({
      sessionAttentionSet,
      resolveServerIdForSessionId: () => 'home-1',
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute('session.attention.set', { sessionIds: ['session-1', 'session-2'], standing: false }, {
      surface: 'ui',
      authority: 'present_user',
    })).resolves.toEqual({
      ok: true,
      result: { results: [
        { sessionId: 'session-1', ok: true, result: { standing: { sessionId: 'session-1', standing: false, updatedAt: 10 } } },
        { sessionId: 'session-2', ok: true, result: { standing: { sessionId: 'session-2', standing: false, updatedAt: 10 } } },
      ] },
    });
    expect(sessionAttentionSet).toHaveBeenLastCalledWith(expect.objectContaining({
      sessionIds: ['session-1', 'session-2'],
      request: { standing: false },
      serverId: 'home-1',
    }));

    await expect(executor.execute('session.attention.set', { sessionIds: ['session-1'], remindAt: 5_000 }, {
      surface: 'ui',
      authority: 'present_user',
    })).resolves.toMatchObject({ ok: true, result: { results: [{ ok: true, result: { standing: { remindAt: 5_000 } } }] } });
    expect(sessionAttentionSet).toHaveBeenLastCalledWith(expect.objectContaining({ request: { remindAt: 5_000 } }));
  });

  it('keeps a refused Session beside its committed siblings and rejects a result for a different Session', async () => {
    const executor = createActionExecutor({
      sessionAttentionSet: async () => ({ results: [
        { sessionId: 'a', ok: true, result: { standing: { sessionId: 'a', standing: false, updatedAt: 1 } } },
        { sessionId: 'b', ok: false, error: 'session-not-found' },
      ] }),
    } as unknown as ActionExecutorDeps);
    await expect(executor.execute('session.attention.set', { sessionIds: ['a', 'b'], standing: false }, { surface: 'ui', authority: 'present_user' }))
      .resolves.toMatchObject({ ok: true, result: { results: [{ sessionId: 'a', ok: true }, { sessionId: 'b', ok: false, error: 'session-not-found' }] } });
    const foreign = createActionExecutor({
      sessionAttentionSet: async () => ({ results: [{ sessionId: 'other', ok: false, error: 'session-not-found' }] }),
    } as unknown as ActionExecutorDeps);
    await expect(foreign.execute('session.attention.set', { sessionIds: ['a'], standing: false }, { surface: 'ui', authority: 'present_user' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'invalid_action_output' });
  });

  it('refuses a body that changes both or neither field before the route is written', async () => {
    const sessionAttentionSet = vi.fn();
    const executor = createActionExecutor({
      sessionAttentionSet,
    } as unknown as ActionExecutorDeps);

    for (const input of [
      { sessionIds: ['session-1'] },
      { sessionIds: ['session-1'], standing: false, remindAt: 5_000 },
      { sessionIds: [], standing: false },
    ]) {
      await expect(executor.execute('session.attention.set', input, { surface: 'ui', authority: 'present_user' }))
        .resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    }
    expect(sessionAttentionSet).not.toHaveBeenCalled();
  });

  it('allows an Agent or automation to settle when the canonical approval policy permits it', async () => {
    const sessionAttentionSet = vi.fn(async () => ({ results: [
      { sessionId: 'session-1', ok: true, result: { standing: { sessionId: 'session-1', standing: false, updatedAt: 10 } } },
    ] }));
    const executor = createActionExecutor({
      sessionAttentionSet,
    } as unknown as ActionExecutorDeps);

    await expect(executor.execute('session.attention.set', { sessionIds: ['session-1'], standing: false }, {
      surface: 'agent',
      authority: 'account_automation',
      actionCaller: { kind: 'host' },
      defaultSessionId: 'session-1',
    })).resolves.toMatchObject({ ok: true, result: { results: [{ ok: true }] } });
    await expect(executor.execute('session.attention.set', { sessionIds: ['session-1'], standing: false }, {
      surface: 'cli',
      authority: 'account_automation',
      actionCaller: { kind: 'host' },
    })).resolves.toMatchObject({ ok: true, result: { results: [{ ok: true }] } });
  });
});
