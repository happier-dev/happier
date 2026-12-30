import { describe, expect, it } from 'vitest';

import { normalizeExecutionRunStartToolInput } from './manualToolContracts';

describe('normalizeExecutionRunStartToolInput connected-services error contract (R4-3)', () => {
  it('rejects a malformed connected-services selection with invalid_parameters (canonical actionspec contract)', () => {
    const result = normalizeExecutionRunStartToolInput({
      sessionId: 'sess-1',
      args: {
        intent: 'review',
        backendId: 'codex',
        connectedServices: 123,
      },
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected rejection');
    // The canonical action path (actionExecutor) returns `invalid_parameters` for a malformed
    // connected-services selection; the legacy manual tool must not drift to `invalid_action_input`.
    expect(result.errorCode).toBe('invalid_parameters');
  });

  it('still rejects an unparseable run payload with invalid_action_input (unrelated codes unchanged)', () => {
    const result = normalizeExecutionRunStartToolInput({
      sessionId: 'sess-1',
      args: { intent: 'not-a-real-intent' },
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected rejection');
    expect(result.errorCode).toBe('invalid_action_input');
  });

  it('forwards notifyParentOnCompletion when boolean, omits it when undefined, and rejects invalid values', () => {
    const base = {
      intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Review this.',
    };

    const whenTrue = normalizeExecutionRunStartToolInput({
      sessionId: 'sess-1',
      args: { ...base, notifyParentOnCompletion: true },
    });
    expect(whenTrue.ok).toBe(true);
    if (!whenTrue.ok) throw new Error('expected success');
    expect(whenTrue.request.notifyParentOnCompletion).toBe(true);

    const whenFalse = normalizeExecutionRunStartToolInput({
      sessionId: 'sess-1',
      args: { ...base, notifyParentOnCompletion: false },
    });
    expect(whenFalse.ok).toBe(true);
    if (!whenFalse.ok) throw new Error('expected success');
    expect(whenFalse.request.notifyParentOnCompletion).toBe(false);

    const whenOmitted = normalizeExecutionRunStartToolInput({
      sessionId: 'sess-1',
      args: base,
    });
    expect(whenOmitted.ok).toBe(true);
    if (!whenOmitted.ok) throw new Error('expected success');
    expect(Object.prototype.hasOwnProperty.call(whenOmitted.request, 'notifyParentOnCompletion')).toBe(false);

    const whenInvalid = normalizeExecutionRunStartToolInput({
      sessionId: 'sess-1',
      args: { ...base, notifyParentOnCompletion: 'yes' },
    });
    expect(whenInvalid.ok).toBe(false);
    if (whenInvalid.ok) throw new Error('expected rejection');
    expect(whenInvalid.errorCode).toBe('invalid_action_input');
  });
});
