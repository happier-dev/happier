import { describe, expect, it, vi } from 'vitest';

import { markSessionListQueryResultV1 } from '@happier-dev/protocol/sessions/awareness/action';

import { HappierActionError, HappierTransportError } from '../errors.js';
import type { ActionExecute, ActionExecutionOptions } from '../types.js';
import { createSessions } from './sessions.js';

function row(id: string, activeAt: number) {
  return { id, createdAt: 1, updatedAt: activeAt, active: true, activeAt, encryption: { type: 'dataKey' as const } };
}

function page(sessions: ReturnType<typeof row>[], nextCursor: string | null = null) {
  return markSessionListQueryResultV1({
    sessions, nextCursor, hasNext: nextCursor !== null,
    attentionNextCursor: null, attentionHasNext: false,
  });
}

function setup(granted: string[]) {
  // Replace the Action transport. Grant selection and result assembly use the real fluent entry point.
  const execute = vi.fn<(actionId: string, input: unknown, options?: ActionExecutionOptions) => Promise<ReturnType<typeof page>>>();
  const sessions = createSessions<ActionExecutionOptions>({
    execute: execute as ActionExecute,
    readNamedSessionListGrant: async () => granted,
    spawn: async () => { throw new Error('Unexpected spawn'); },
    followTranscript: async function* () {},
    live: async () => { throw new Error('Unexpected live read'); },
    requireSessionId: id => id,
  });
  return { execute, sessions };
}

describe('fluent listing for a token with named Sessions', () => {
  it('keeps the available Session and reports the unanswered grant with its typed refusal', async () => {
    const { execute, sessions } = setup(['online', 'offline', 'gone', 'filtered']);
    const refusal = new HappierTransportError('That Machine isn’t answering.', {
      code: 'target_unavailable', status: 503,
      details: { reason: 'machine_offline', machineId: 'offline-machine' },
    });
    execute.mockResolvedValueOnce(page([row('online', 3)]))
      .mockRejectedValueOnce(refusal)
      .mockRejectedValueOnce(new HappierActionError('session_not_found', 'Session not found'))
      .mockResolvedValueOnce(page([]));

    await expect(sessions.list()).resolves.toEqual({
      ...page([row('online', 3)]),
      unavailableSources: [{ kind: 'session', id: 'offline', cause: refusal }],
    });
    expect(execute.mock.calls.map(([, , options]) => options?.target)).toEqual([
      { kind: 'session', sessionId: 'online' },
      { kind: 'session', sessionId: 'offline' },
      { kind: 'session', sessionId: 'gone' },
      { kind: 'session', sessionId: 'filtered' },
    ]);
  });

  it('reports continuation from a source even when the join did not cut any rows', async () => {
    const { execute, sessions } = setup(['one']);
    execute.mockResolvedValueOnce(page([row('one', 2)], 'source-cursor'));

    await expect(sessions.list({ limit: 3 })).resolves.toEqual({
      ...page([row('one', 2)]), hasNext: true,
    });
  });

  it('reports a cut in the join and returns all matching Sessions with a larger limit', async () => {
    const { execute, sessions } = setup(['older', 'newer']);
    const older = page([row('older', 2)]);
    const newer = page([row('newer', 3)]);
    execute.mockResolvedValueOnce(older).mockResolvedValueOnce(newer)
      .mockResolvedValueOnce(older).mockResolvedValueOnce(newer);

    await expect(sessions.list({ limit: 1 })).resolves.toEqual({
      ...newer, hasNext: true,
    });
    await expect(sessions.list({ limit: 2 })).resolves.toEqual(page([row('newer', 3), row('older', 2)]));
  });

  it('throws the first remaining refusal when every remaining lookup failed', async () => {
    const { execute, sessions } = setup(['gone', 'offline', 'denied']);
    const refusal = new HappierTransportError('That Machine isn’t answering.', { code: 'target_unavailable' });
    execute.mockRejectedValueOnce(new HappierActionError('session_not_found', 'Session not found'))
      .mockRejectedValueOnce(refusal)
      .mockRejectedValueOnce(new HappierActionError('credential_scope_denied', 'Scope denied'));

    await expect(sessions.list()).rejects.toBe(refusal);
  });

  it('returns an empty complete page when the only grant no longer exists', async () => {
    const { execute, sessions } = setup(['gone']);
    execute.mockRejectedValueOnce(new HappierActionError('session_not_found', 'Session not found'));

    await expect(sessions.list()).resolves.toEqual(page([]));
  });

  it('keeps the complete response shape when both lookups answer', async () => {
    const { execute, sessions } = setup(['visible', 'filtered']);
    execute.mockResolvedValueOnce(page([row('visible', 3)])).mockResolvedValueOnce(page([]));

    await expect(sessions.list()).resolves.toEqual(page([row('visible', 3)]));
  });
});
