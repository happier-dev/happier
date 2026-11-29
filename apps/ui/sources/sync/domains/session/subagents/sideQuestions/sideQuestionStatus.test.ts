import { describe, expect, it } from 'vitest';
import type { ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';

import { resolveSideQuestionStatus } from './sideQuestionStatus';

/** A public Run state as the Run owner publishes it; only the lifecycle fields vary per case. */
function run(
  fields: Partial<ExecutionRunPublicState>,
): ExecutionRunPublicState {
  return {
    runId: 'run_1',
    callId: 'subagent_run_side_question_1',
    sidechainId: 'subagent_run_side_question_1',
    intent: 'side_question',
    backendTarget: { backendId: 'claude' },
    permissionMode: 'read_only',
    retentionPolicy: 'resumable',
    runClass: 'bounded',
    ioMode: 'streaming',
    status: 'running',
    startedAtMs: 1,
    ...fields,
  } as ExecutionRunPublicState;
}

describe('resolveSideQuestionStatus (one reading for the chip and the surface)', () => {
  it('is working until the Run settles: spinner, and × stops it first', () => {
    expect(resolveSideQuestionStatus({ unread: false }, null)).toMatchObject({
      phase: 'running',
      mark: 'spinner',
      dismissStops: true,
    });
    expect(
      resolveSideQuestionStatus(
        { unread: false },
        { run: run({ status: 'running', turnInFlight: true }) },
      ),
    ).toMatchObject({ phase: 'running', mark: 'spinner', dismissStops: true });
  });

  it('treats a bounded Run whose turn settled as answered, so × only dismisses', () => {
    // A bounded Run keeps `running` while it processes its outcome; the turn itself has ended.
    const settled = resolveSideQuestionStatus(
      { unread: false },
      { run: run({ status: 'succeeded' }) },
    );
    expect(settled).toMatchObject({
      phase: 'answered',
      mark: 'question',
      dismissStops: false,
    });
  });

  it('marks a new answer with the unread dot until it is opened', () => {
    expect(
      resolveSideQuestionStatus(
        { unread: true },
        { run: run({ status: 'succeeded' }) },
      ).mark,
    ).toBe('unread');
    // Unread never outranks the Run's own state: a failed Run speaks as failed.
    expect(
      resolveSideQuestionStatus(
        { unread: true },
        { run: run({ status: 'failed', error: { code: 'x' } }) },
      ).mark,
    ).toBe('warning');
  });

  it("passes the Run owner's typed failure through unchanged", () => {
    const error = {
      code: 'connected_service_reauth_required',
      message: 'Claude Code needs you to sign in again',
    };
    const status = resolveSideQuestionStatus(
      { unread: false },
      { run: run({ status: 'failed', error }) },
    );
    expect(status).toMatchObject({
      phase: 'failed',
      mark: 'warning',
      dismissStops: false,
    });
    expect(status.failure).toBe(error);
  });

  it('says stopped for a cancelled Run, and offline when its Machine does not answer', () => {
    expect(
      resolveSideQuestionStatus(
        { unread: false },
        { run: run({ status: 'cancelled' }) },
      ),
    ).toMatchObject({
      phase: 'stopped',
      mark: 'question',
      dismissStops: false,
    });
    expect(
      resolveSideQuestionStatus(
        { unread: false },
        { run: run({ status: 'running' }), unavailable: 'target_unavailable' },
      ),
    ).toMatchObject({ phase: 'offline', mark: 'warning' });
  });

  it.each(['machine_offline', 'machine_unavailable', 'machine_socket_unavailable'])(
    'shows an explicit %s admission refusal as offline even before reachability updates',
    (errorCode) => {
      const refusal = { question: 'What follows?', failure: { ok: false as const, error: errorCode, errorCode } };
      expect(resolveSideQuestionStatus({ unread: false, refusal }, null)).toMatchObject({
        phase: 'offline', mark: 'warning', dismissStops: false,
      });
    },
  );

  it.each(['session_inactive', 'target_unavailable', 'execution_run_target_unavailable'])(
    'shows an ambiguous %s admission refusal as offline only with offline reachability',
    (errorCode) => {
      const refusal = { question: 'What follows?', failure: { ok: false as const, error: errorCode, errorCode } };
      expect(resolveSideQuestionStatus({ unread: false, refusal }, null, false).phase).toBe('failed');
      expect(resolveSideQuestionStatus({ unread: false, refusal }, null, true).phase).toBe('offline');
    },
  );

  it('preserves a permission refusal when the Machine is offline', () => {
    const refusal = { question: 'What follows?', failure: { ok: false as const, error: 'Denied', errorCode: 'session_access_denied' } };
    expect(resolveSideQuestionStatus({ unread: false, refusal }, null, true).phase).toBe('failed');
  });
});
