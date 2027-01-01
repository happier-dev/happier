import { beforeAll, describe, expect, it } from 'vitest';
import { z } from '../../zodRuntimePolicy.js';
import { FILESYSTEM_ACTION_IDS } from '../filesystemActionIdsV1.js';
import { CODE_INTELLIGENCE_ACTION_IDS } from '../codeIntelligenceActionIdsV1.js';
import { RpcError } from '../../rpc/errors.js';
import { AccountRecipientKeyUnavailableError } from '../../teams/resourceRecipientKeyPreparationV1.js';
import { createActionExecuteFailureError } from '../actionExecutionResult.js';
import { completeActionResult, completeSpawnActionResult, normalizeActionExecutorThrownError, settleActionOutput } from './resultProjection.js';

// The first settlement loads the whole Action catalog; that isn't one case's own time.
beforeAll(() => { settleActionOutput('session.capabilities.get', completeActionResult({ ok: false, code: 'preview_timeout' })); }, 60_000);

describe('Session spawn Action settlement', () => {
  it.each([undefined, false, true])('settles a typed spawn refusal as failure and retains producer effect evidence (%s)', effectAttempted => {
    const failureCause = { phase: 'dispatch.requester_authentication', errorClass: 'RpcError' as const,
      errorCode: 'admission_unavailable', httpStatus: null };
    const refusal = { type: 'error' as const, code: 'spawn_failed' as const, retryable: true,
      launchError: { kind: 'launch_error' as const, code: 'admission_unavailable', message: 'admission_unavailable' },
      ...(effectAttempted === undefined ? {} : { failureCause, effectAttempted }) };
    const settled = settleActionOutput('session.spawn_new', completeSpawnActionResult(refusal));
    expect(settled).toMatchObject({ ok: false, errorCode: 'spawn_failed',
      details: refusal });
    if (settled.ok) throw new Error('Spawn refusal was reported as successful execution');
    expect(settled.error).toContain('admission_unavailable');
    expect(settled.effectAttempted).toBe(effectAttempted);
    expect(settled.failureCause).toEqual(effectAttempted === undefined
      ? { phase: 'session.launch', errorClass: 'Error', errorCode: 'admission_unavailable', httpStatus: null }
      : failureCause);
  });

  it('explains why a withdrawn Team credential stopped Session creation', () => {
    const refusal = { type: 'error', code: 'session_team_credential_binding_rejected', reason: 'access_removed', retryable: false } as const;
    const settled = settleActionOutput('session.spawn_new', completeSpawnActionResult(refusal));
    expect(settled).toMatchObject({ ok: false, errorCode: refusal.code, details: refusal,
      error: 'You no longer have access to this shared model. Choose another model.' });
  });

  it('carries a sibling native launch refusal and its phase through settlement', () => {
    const settled = settleActionOutput('session.spawn_new', completeSpawnActionResult({
      type: 'error', code: 'spawn_failed', retryable: false,
      launchError: { kind: 'launch_error', code: 'agent_startup_model_reconciliation_failed', message: 'Choose a model',
        failureCause: { code: 'agent_startup_model_reconciliation_failed', phase: 'client_start',
          failureReason: 'model_selection_required' } },
    }));
    expect(settled).toMatchObject({ ok: false, errorCode: 'spawn_failed', failureCause: {
      phase: 'session.launch.client_start', errorCode: 'agent_startup_model_reconciliation_failed',
    } });
  });

  it('passes through an existing Action cause carried by a runtime refusal', () => {
    const actionCause = { phase: 'providers.catalog', errorClass: 'HttpStatusError', errorCode: 'provider_unavailable', httpStatus: 503 };
    const settled = settleActionOutput('session.spawn_new', completeSpawnActionResult({
      type: 'error', code: 'spawn_failed', retryable: false,
      launchError: { kind: 'launch_error', code: 'provider_unavailable', message: 'Provider unavailable',
        failureCause: { phase: 'client_start', failureReason: 'unknown', actionCause } },
    }));
    expect(settled).toMatchObject({ ok: false, failureCause: actionCause });
  });

  it('keeps an unclassified spawn failure without a typed cause', () => {
    const settled = settleActionOutput('session.spawn_new', completeSpawnActionResult({
      type: 'error', code: 'spawn_failed', retryable: true,
      launchError: { kind: 'launch_error', code: 'spawn_failed', message: 'Session launch failed' },
    }));
    expect(settled).not.toHaveProperty('failureCause');
  });

  it('keeps an accepted pending spawn successful without declaring effects', () => {
    expect(completeSpawnActionResult({ type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' }))
      .toEqual({ ok: true, result: { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' } });
  });
});

describe('Action thrown-error classification', () => {
  it('carries the existing Account recipient failure when an Ask cannot seal', () => {
    const refusal = new AccountRecipientKeyUnavailableError('encryption_setup_required');
    expect(normalizeActionExecutorThrownError(refusal, 'dispatch')).toMatchObject({
      errorCode: 'recipient_key_unavailable',
      error: 'recipient_key_unavailable',
      details: { reason: 'encryption_setup_required' },
      failureCause: { phase: 'dispatch', errorCode: 'recipient_key_unavailable' },
    });
  });

  it.each([true, false, undefined])('retains the complete typed child behind a code wrapper (effect %s)', effectAttempted => {
    const child = { ok: false as const, errorCode: 'database_transaction_timeout', error: 'database_transaction_timeout',
      requestId: 'child-request', failureCause: { phase: 'home.database.transaction', errorClass: 'HttpStatusError' as const,
        errorCode: 'database_transaction_timeout', httpStatus: 503 },
      ...(effectAttempted === undefined ? {} : { effectAttempted }) };
    const wrapper = Object.assign(createActionExecuteFailureError({ ok: false, errorCode: child.errorCode, error: child.errorCode }), { cause: child });
    expect(normalizeActionExecutorThrownError(wrapper)).toMatchObject(child);
    expect(normalizeActionExecutorThrownError(wrapper).effectAttempted).toBe(effectAttempted);
    const authored = Object.assign(createActionExecuteFailureError({ ...child, requestId: 'outer-request' }), { cause: child });
    expect(normalizeActionExecutorThrownError(authored).requestId).toBe('outer-request');
  });
  it.each(['code', 'errorCode'])('does not promote an ordinary Error %s into a domain refusal', field => {
    const failure = normalizeActionExecutorThrownError(Object.assign(new Error('Transport failed'), {
      [field]: 'role_read_only',
    }));
    expect(failure).toMatchObject({ errorCode: 'action_failed', error: 'Transport failed',
      failureCause: { errorClass: 'Error', errorCode: null } });
  });

  it('preserves the same domain code when a typed RPC refusal carries it', () => {
    expect(normalizeActionExecutorThrownError(new RpcError('Role cannot be changed', 'role_read_only')))
      .toMatchObject({ errorCode: 'role_read_only', error: 'Role cannot be changed',
        failureCause: { errorClass: 'RpcError', errorCode: 'role_read_only' } });
  });
});

describe('declared typed Action failures', () => {
  it('carries an actionable Setup retry through final Action settlement', () => {
    const failure = { ok: false as const, errorCode: 'native_effect_failed', error: 'native_effect_failed' };
    const setupRetry = {
      runId: '4d5dbe56-ada7-4fc8-afc6-f1f0a05b73d2',
      invocationId: 'c40618ca-7351-46ea-8928-4721c6d0c941',
    };
    expect(settleActionOutput('machines.setup.apply', { ...failure, setupRetry }))
      .toEqual({ ...failure, setupRetry });
  });

  it.each([
    ['sessions.spawn.capabilities.preview', { ok: false, reason: 'machine_unreachable' }, 'machine_unreachable'],
    ['session.capabilities.get', { ok: false, code: 'preview_timeout' }, 'preview_timeout'],
    ['session.capabilities.set', { ok: false, code: 'conflict' }, 'conflict'],
    ['code.restart', { status: 'error', errorCode: 'request_failed' }, 'request_failed'],
    ['code.rename.apply', { ok: false, code: 'invalid_request' }, 'invalid_request'],
  ] as const)('projects %s refusal once and retains its typed details', (actionId, refusal, errorCode) => {
    const settled = settleActionOutput(actionId, completeActionResult(refusal));
    expect(settled).toMatchObject({ ok: false, errorCode, details: refusal });
    expect(settled).not.toHaveProperty('effectAttempted');
    expect(settled).not.toHaveProperty('failureCause');
  });

  it.each(CODE_INTELLIGENCE_ACTION_IDS)('projects the declared error branch of %s', actionId => {
    const refusal = { status: 'error', errorCode: 'request_failed' };
    expect(settleActionOutput(actionId, completeActionResult(refusal)))
      .toMatchObject({ ok: false, errorCode: 'request_failed', details: refusal });
  });

  it.each(['execution.run.wait', 'code.restart'] as const)('does not apply the legacy fallback to undeclared or unmatched %s output', actionId => {
    // The effective public output schema is an existing settlement boundary port.
    // This negative observation is valid data even though it resembles a legacy refusal.
    const observation = { type: 'error', errorCode: 'spawn_failed' };
    const outputSchema = z.strictObject({ type: z.literal('error'), errorCode: z.literal('spawn_failed') });
    expect(settleActionOutput(actionId, { ok: true, result: observation }, undefined, outputSchema))
      .toEqual({ ok: true, result: observation });
    const negative = { ok: false, errorCode: 'probe_unavailable' };
    const negativeSchema = z.strictObject({ ok: z.literal(false), errorCode: z.literal('probe_unavailable') });
    expect(settleActionOutput(actionId, { ok: true, result: negative }, undefined, negativeSchema))
      .toEqual({ ok: true, result: negative });
  });

  it('settles run-wait refusals and retains unavailable/loading answers as successful data', () => {
    const negative = { ok: false, code: 'cancelled' };
    expect(settleActionOutput('execution.run.wait', completeActionResult(negative)))
      .toMatchObject({ ok: false, errorCode: 'cancelled', details: negative });
    for (const result of [{ status: 'loading' }, { status: 'unavailable', reason: 'server_missing' }]) {
      expect(settleActionOutput('code.restart', completeActionResult(result))).toEqual({ ok: true, result });
    }
  });
});


describe('filesystem Action failure receipts', () => {
  it.each(FILESYSTEM_ACTION_IDS.filter(id => id !== 'daemon.filesystem.listRoots'
    && id !== 'daemon.filesystem.browseDirectory' && id !== 'daemon.filesystem.listFiles'))(
    'settles a native failure from %s with its original receipt', actionId => {
      const receipt = { success: false, error: 'File is absent', errorCode: 'ENOENT',
        ...(actionId === 'daemon.filesystem.upload' || actionId === 'daemon.filesystem.download'
          ? { status: 'failed' } : {}) };
      expect(settleActionOutput(actionId, { ok: true, result: receipt }))
        .toMatchObject({ ok: false, errorCode: 'ENOENT', error: receipt.error, details: receipt });
    });

  it('keeps the filesystem custody reason at its existing failure-details boundary', () => {
    const details = { reason: 'requester_identity_unavailable' };
    const receipt = { success: false, error: 'Custody unavailable',
      errorCode: 'filesystem_identity_custody_unavailable', details };
    expect(settleActionOutput('daemon.filesystem.readFile', { ok: true, result: receipt }))
      .toMatchObject({ ok: false, errorCode: receipt.errorCode, details });
  });

  it('uses the shared unclassified code without interpreting filesystem prose', () => {
    const receipt = { success: false, error: 'Path is a directory' };
    expect(settleActionOutput('daemon.filesystem.readFile', { ok: true, result: receipt }))
      .toMatchObject({ ok: false, errorCode: 'action_failed', details: receipt });
  });
});
