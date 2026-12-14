import { describe, expect, it } from 'vitest';
import { HappyError } from '@/utils/errors/errors';
import { PluginError } from '@happier-dev/plugin-sdk';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionApprovalRequestCreatedError, requireActionSuccess } from './actionResult';

describe('a failed Action envelope', () => {
  it('keeps ordinary failure details and the request id for the failure presenter', () => {
    const details = { httpStatus: 403 };
    let thrown: unknown;
    try {
      requireActionSuccess({ ok: false, errorCode: 'home_forbidden', error: 'home_forbidden', details, requestId: '5b2057fb-request' });
    } catch (error) { thrown = error; }
    expect(thrown).toBeInstanceOf(HappyError);
    expect(thrown).toMatchObject({ code: 'home_forbidden', details, requestId: '5b2057fb-request' });
    expect(normalizeActionExecutorThrownError(thrown)).toMatchObject({ errorCode: 'home_forbidden', details, requestId: '5b2057fb-request' });
  });

  it('exposes plugin recovery details while preserving the public failure as its cause', () => {
    const details = { requiredFact: 'connectedAccountCredential', remedy: 'Reconnect the selected connection.' };
    const failureCause = { phase: 'execution_authorization', errorClass: 'Error',
      errorCode: 'credential_unavailable', httpStatus: null } as const;
    const failure = { ok: false, ...normalizeActionExecutorThrownError(new PluginError({
      code: 'credential_unavailable', details, failureCause,
    })), requestId: 'plugin-recovery-request', effectAttempted: false } satisfies ActionExecuteFailure;
    let thrown: unknown;
    try { requireActionSuccess(failure); } catch (error) { thrown = error; }
    expect(thrown).toBeInstanceOf(HappyError);
    expect(thrown).toMatchObject({ code: 'credential_unavailable', details, failureCause,
      effectAttempted: false, cause: failure });
    expect((thrown as Error).cause).toBe(failure);
    expect(normalizeActionExecutorThrownError(thrown)).toMatchObject({ errorCode: 'credential_unavailable',
      details: { name: 'PluginError', code: 'credential_unavailable', details, failureCause },
      failureCause, effectAttempted: false });
  });

  it('retains a plugin deferred approval pointer for the existing receipt reader', () => {
    const details = { kind: 'approval_request_created', actionId: 'action.invoke', artifactId: 'managed-review' };
    const failure = { ok: false, ...normalizeActionExecutorThrownError(new PluginError({
      code: 'approval_request_created', details,
    })) } satisfies ActionExecuteFailure;
    let thrown: unknown;
    try { requireActionSuccess(failure); } catch (error) { thrown = error; }
    expect(readActionApprovalRequestCreatedError(thrown)).toEqual({ artifactId: 'managed-review' });
  });
});
