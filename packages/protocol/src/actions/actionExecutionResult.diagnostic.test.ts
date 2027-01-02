import { describe, expect, it } from 'vitest';
import { readActionFailureEnvelope } from './executor/actionFailureEnvelope.js';
import { completeActionResult, normalizeActionExecutorThrownError } from './executor/resultProjection.js';
import { ActionOperationFailureV1Schema } from './operations/v1.js';
import { ActionFailureCauseV1Schema, projectActionFailureCauseV1, readUnexpectedActionErrorDiagnosticV1 } from './actionExecutionResult.js';
import * as actionResults from './actionExecutionResult.js';
import { DEPLOYMENT_RECOVERY_SENTENCES_V1 } from '../deployments/deploymentFailureRecoveryV1.js';
import { RpcError } from '../rpc/errors.js';
import { restorePluginErrorFromWire } from '../plugins/errors.js';
import { PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE } from '../plugins/actions/invocation.js';

it('distinguishes plugin cancellation after dispatch from a definite target refusal', () => {
  expect(actionResults.isActionOutcomeUnknownErrorCodeV1(PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE)).toBe(true);
  expect(actionResults.isActionOutcomeUnknownErrorCodeV1('target_unavailable')).toBe(false);
});

it('gives Agent and CLI requesters the installed-client remedy for an unsigned deployment check', () => {
  const refusal = {
    ok: false as const,
    errorCode: 'broker_signer_unavailable',
    error: 'broker_signer_unavailable',
  };
  expect(actionResults.projectActionFailureForAgentV1(refusal)).toEqual({
    ...refusal,
    error: DEPLOYMENT_RECOVERY_SENTENCES_V1.broker_signer_unavailable.remedy,
  });
});

it.each([undefined, { actionId: 'workflow.run.start' }])('never tells an Agent that an Action is off while the Home only did not answer', voice => {
  const refusal = { ok: false as const, errorCode: 'action_disabled', error: 'Action is disabled', details: {
    available: false, reason: 'disabled_by_policy', actionId: 'workflow.run.start', surface: 'agent',
    featureDecision: { featureId: 'workflows', state: 'unknown', blockedBy: 'server', blockerCode: 'probe_failed' } } };
  const told = actionResults.projectActionFailureForAgentV1(refusal, voice);
  expect(told).toMatchObject({ errorCode: 'action_disabled', details: refusal.details });
  expect(told.error).toContain('Try again in a moment');
  const off = { ...refusal, details: { ...refusal.details, featureDecision: { ...refusal.details.featureDecision, state: 'disabled', blockerCode: 'feature_disabled' } } };
  expect(actionResults.projectActionFailureForAgentV1(off, voice).error).not.toContain('Try again');
});

describe('Action failure error adapter', () => {
  it('retains an explicitly public child failure in an adapter cause and excludes raw causes', () => {
    const publicFailure = actionResults.createActionExecuteFailureError({ ok: false,
      errorCode: 'credential_unavailable', error: 'Sign in to Docker: run sbx login',
      details: { name: 'PluginError', code: 'credential_unavailable', message: 'Sign in to Docker: run sbx login' },
    });
    const adapter = Object.assign(new Error('adapter', { cause: publicFailure }), { code: 'credential_unavailable' });
    expect(normalizeActionExecutorThrownError(adapter)).toMatchObject({ errorCode: 'credential_unavailable',
      details: publicFailure.details, error: publicFailure.error });
    const raw = Object.assign(new Error('adapter', { cause: new Error('PRIVATE_REASON') }), { code: 'credential_unavailable' });
    expect(JSON.stringify(normalizeActionExecutorThrownError(raw))).not.toContain('PRIVATE_REASON');
  });

  it.each([false, true, undefined])('preserves public cause and effect disposition when throwing a failure (%s)', effectAttempted => {
    const failure = {
      ok: false as const, errorCode: 'RPC_TRANSPORT_UNAVAILABLE', error: 'Transport unavailable',
      requestId: 'request-1', details: { requiredFact: 'connected_account_machine_online' },
      failureCause: projectActionFailureCauseV1(Object.assign(new Error('private'), { code: 'ECONNREFUSED' }), 'connected_account.authentication'),
      ...(effectAttempted === undefined ? {} : { effectAttempted }),
      bridgePrivate: 'must-not-cross',
    };
    const error = actionResults.createActionExecuteFailureError(failure);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe(failure.error);
    expect(error).toMatchObject({ ...actionResults.projectActionExecuteFailure(failure), code: failure.errorCode });
    expect(error).not.toHaveProperty('bridgePrivate');
    expect(normalizeActionExecutorThrownError(error)).toMatchObject({
      requestId: failure.requestId, details: failure.details,
      ...(effectAttempted === undefined ? {} : { effectAttempted }),
    });
    if (effectAttempted === undefined) expect(error).not.toHaveProperty('effectAttempted');
  });
});

describe('Action failure cause projection', () => {
  it.each([
    { error: { code: 'private_account_token_7d91c2', status: 429 },
      expected: { phase: 'voice.provider', errorClass: 'UnknownThrownValue', errorCode: null, httpStatus: 429 } },
    { error: { name: 'ManagedMachineControllerError', code: 'private_account_token_7d91c2', status: 429 },
      expected: { phase: 'voice.provider', errorClass: 'ManagedMachineControllerError', errorCode: null, httpStatus: 429 } },
    { error: Object.assign(new Error('private provider response'), {
      name: 'ManagedMachineControllerError', code: 'private_account_token_7d91c2', status: 429 }),
      expected: { phase: 'voice.provider', errorClass: 'ManagedMachineControllerError', errorCode: null, httpStatus: 429 } },
    { error: Object.assign(new Error('private provider response'), { code: 'private-vendor-code', status: 429 }),
      expected: { phase: 'voice.provider', errorClass: 'Error', errorCode: null, httpStatus: 429 } },
    { error: new TypeError('private wrapper', { cause: Object.assign(new Error('private response'), {
      code: 'private-vendor-code', status: 503,
    }) }), expected: { phase: 'voice.provider', errorClass: 'TypeError', errorCode: null, httpStatus: 503 } },
    { error: Object.assign(new Error('private provider response'), { code: 'ECONNRESET', status: 429 }),
      expected: { phase: 'voice.provider', errorClass: 'Error', errorCode: 'ECONNRESET', httpStatus: 429 } },
    { error: Object.assign(new Error('private wrapper', { cause: Object.assign(new Error('private response'), { status: 503 }) }),
      { code: 'EACCES' }), expected: { phase: 'voice.provider', errorClass: 'Error', errorCode: 'EACCES', httpStatus: 503 } },
    { error: Object.assign(new Error('private wrapper', { cause: Object.assign(new Error('private response'), { status: 429 }) }),
      { code: 'EACCES', status: 401 }), expected: { phase: 'voice.provider', errorClass: 'Error', errorCode: 'EACCES', httpStatus: 401 } },
    { error: Object.assign(new Error('private wrapper'), { failureCause: {
      phase: 'voice.provider.open', errorClass: 'TypeError', errorCode: 'provider_refused', httpStatus: 429,
    } }), expected: { phase: 'voice.provider.open', errorClass: 'TypeError', errorCode: 'provider_refused', httpStatus: 429 } },
  ])('projects external failures without copying arbitrary native codes ($expected.errorClass/$expected.httpStatus)', ({ error, expected }) => {
    const cause = projectActionFailureCauseV1(error, 'voice.provider');
    expect(cause).toEqual(expected);
    expect(JSON.stringify(cause)).not.toContain('private');
  });

  it.each([
    actionResults.createActionExecuteFailureError({ ok: false, errorCode: 'role_read_only', error: 'Role cannot be changed' }),
    new RpcError('Role cannot be changed', 'role_read_only'),
    restorePluginErrorFromWire({ name: 'PluginError', code: 'role_read_only', message: 'Role cannot be changed' }),
  ])('retains a domain code carried by its declared public failure owner', error => {
    expect(projectActionFailureCauseV1(error, 'roles.change'))
      .toMatchObject({ phase: 'roles.change', errorCode: 'role_read_only', httpStatus: null });
  });

  it('reads the error itself when its cause has the Session runtime\'s own shape', () => {
    expect(projectActionFailureCauseV1(Object.assign(new Error('private'), { code: 'ECONNREFUSED',
      failureCause: { phase: 'client_start', code: 'ECONNREFUSED', failureReason: 'unknown' } }), 'foreground.admission'))
      .toEqual({ phase: 'foreground.admission', errorClass: 'Error', errorCode: 'ECONNREFUSED', httpStatus: null });
  });

  it.each(['route_conflict', 'invalid_provider_output', 'deployment_unavailable', 'provider_request_failed',
    'enrollment_retired', 'workspace_sync_child_unavailable'])('retains the closed diagnostic code %s', code => {
    expect(projectActionFailureCauseV1({ code, status: 503 }, 'dispatch'))
      .toMatchObject({ errorCode: code, httpStatus: 503 });
  });

  it.each(['session_owner_authority_required', 'session_publisher_authority_lost',
    'session_transition_divider_unavailable', 'credential_scope_denied'])('logs the typed divider failure %s', code => {
    const error = Object.assign(new Error('private Session context'), { code });
    const diagnostic = readUnexpectedActionErrorDiagnosticV1(error);
    expect(diagnostic.errorCode).toBe(code);
    expect(JSON.stringify(diagnostic)).not.toContain(error.message);
  });

  it('retains the native invalid spawn argument code without exposing the argument', () => {
    const error = Object.assign(new TypeError('private launch argument'), { code: 'ERR_INVALID_ARG_VALUE' });
    expect(projectActionFailureCauseV1(error, 'exec.spawn')).toEqual({
      phase: 'exec.spawn', errorClass: 'TypeError', errorCode: 'ERR_INVALID_ARG_VALUE', httpStatus: null,
    });
  });

  it('retains the original Action cause after a Session wrapper crosses another Action boundary', () => {
    const actionCause = { phase: 'providers.source_open', errorClass: 'TypeError', errorCode: 'ECONNRESET', httpStatus: 503 } as const;
    const failureCause = { phase: 'authentication', failureReason: 'unknown', actionCause };
    const error = Object.assign(new Error('PRIVATE_SESSION_CONTEXT'), { code: 'resource_unavailable', failureCause });
    expect(projectActionFailureCauseV1(error, 'providers.materialization')).toEqual(actionCause);
    expect(JSON.stringify(projectActionFailureCauseV1(error))).not.toContain(error.message);
  });

  it('reads the canonical PluginError data carrier before reclassifying its wrapper', () => {
    const failureCause = { phase: 'managed_service.establishment', errorClass: 'TypeError',
      errorCode: 'ECONNRESET', httpStatus: 503 } as const;
    const error = Object.assign(new Error('PRIVATE_WRAPPER'), { name: 'PluginError',
      code: 'plugin_managed_service_establishment_failed', retryable: false,
      data: { name: 'PluginError', code: 'plugin_managed_service_establishment_failed',
        message: 'PRIVATE_WRAPPER', failureCause } });
    expect(projectActionFailureCauseV1(error, 'providers.runtime_start')).toEqual(failureCause);
    expect(JSON.stringify(projectActionFailureCauseV1(error))).not.toContain(error.message);
  });

  it('retains producer-projected native reason codes independently of numeric codes and invalid sibling fields', () => {
    const cause = { phase: 'elevenlabs.disconnect.agent.close', errorClass: 'UnknownThrownValue',
      errorCode: null, httpStatus: null, nativeErrorCode: '1000', nativeErrorReason: 'agent_disconnected' } as const;
    expect(ActionFailureCauseV1Schema.parse(cause)).toEqual(cause);
    expect(actionResults.readActionFailureCauseV1({ ...cause, httpStatus: 'invalid' })).toEqual(cause);
    expect(actionResults.readActionFailureCauseV1({ ...cause, nativeErrorReason: 'PRIVATE vendor prose' }))
      .toEqual({ phase: cause.phase, errorClass: cause.errorClass, errorCode: null, httpStatus: null, nativeErrorCode: '1000' });
  });
  it('preserves native codes separately and salvages sibling cause fields', () => {
    const native = { phase: 'deployment.target.create', errorClass: 'Error', errorCode: null,
      nativeErrorCode: '10000', httpStatus: 403 } as const;
    expect(ActionFailureCauseV1Schema.parse(native)).toEqual(native);
    expect(ActionFailureCauseV1Schema.safeParse({ ...native, errorCode: '10000' }).success).toBe(false);
    expect(actionResults.readActionFailureCauseV1({ ...native, errorCode: '10000', nativeErrorCode: undefined })).toEqual(native);
    expect(actionResults.readActionFailureCauseV1({ ...native, errorCode: 'invalid code' })).toEqual(native);
    expect(actionResults.readActionFailureCauseV1({ ...native, httpStatus: 'invalid' })).toEqual({ ...native, httpStatus: null });
    expect(actionResults.readActionFailureCauseV1({ ...native, phase: 'invalid phase' })).toEqual({ ...native, phase: 'dispatch' });
    expect(actionResults.readActionFailureCauseV1({ ...native, errorClass: 'invalid class' })).toEqual({ ...native, errorClass: 'UnknownThrownValue' });
    for (const errorCode of ['project_already_exists', null]) {
      const cause = { phase: native.phase, errorClass: native.errorClass, errorCode, httpStatus: 403 };
      expect(actionResults.readActionFailureCauseV1(cause)).toEqual(cause);
    }
  });
  it('salvages a numeric native cause through public Action settlement and thrown PluginError normalization', () => {
    const failureCause = { phase: 'deployment.target.create', errorClass: 'Error', errorCode: '10000', httpStatus: 403 };
    const expected = { ...failureCause, errorCode: null, nativeErrorCode: '10000' };
    const failure = { ok: false, errorCode: 'provider_refused', error: 'Check the selected account.', failureCause };
    expect(actionResults.parseActionExecuteFailure(failure)).toMatchObject({ failureCause: expected });
    expect(readActionFailureEnvelope(failure)).toMatchObject({ failureCause: expected });
    expect(completeActionResult(failure)).toMatchObject({ failureCause: expected });
    const error = Object.assign(new Error(failure.error), { name: 'PluginError', code: failure.errorCode, retryable: false,
      data: { name: 'PluginError', code: failure.errorCode, message: failure.error, failureCause } });
    expect(normalizeActionExecutorThrownError(error)).toMatchObject({ failureCause: expected });
  });
  it('retains the Home execution authorization phase without disclosing exception text', () => {
    const cause = projectActionFailureCauseV1(new Error('PRIVATE_MINT_CAUSE'), 'execution_authorization');
    expect(cause).toEqual({ phase: 'execution_authorization', errorClass: 'Error', errorCode: null, httpStatus: null });
    expect(ActionFailureCauseV1Schema.parse(cause)).toEqual(cause);
  });
  it('retains the captured Account retirement refusal without disclosing its error payload', () => {
    const error = Object.assign(new Error('PRIVATE_MESSAGE'), {
      code: 'action_account_scope_changed', details: { token: 'PRIVATE_TOKEN' },
    });
    const result = normalizeActionExecutorThrownError(error, 'usage.recap.private.deliver');
    expect(result).toMatchObject({ errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' });
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_MESSAGE|PRIVATE_TOKEN/);
  });
  it('reads only one immediate cause and never carries text or traverses a deeper wrap', () => {
    let reads = 0;
    const error = new TypeError('token=PRIVATE_TOKEN');
    Object.defineProperty(error, 'cause', { get() { reads++; return Object.assign(new Error('private'), {
      code: 'ECONNRESET', status: 503, cause: Object.assign(new Error('deeper'), { code: 'ENOSPC' }),
    }); } });
    expect(actionResults.projectActionFailureCauseV1(error, 'rpc.handler')).toEqual({
      phase: 'rpc.handler', errorClass: 'TypeError', errorCode: 'ECONNRESET', httpStatus: 503,
    });
    expect(reads).toBe(1);
  });
  it('keeps an outer code without reading the immediate cause', () => {
    const error = Object.assign(new Error('private'), { code: 'ENOSPC' });
    Object.defineProperty(error, 'cause', { get() { throw new Error('must not read'); } });
    expect(actionResults.projectActionFailureCauseV1(error, 'machines.setup.apply')).toMatchObject({ errorCode: 'ENOSPC' });
    expect(normalizeActionExecutorThrownError(error, 'machines.setup.apply')).toMatchObject({
      failureCause: { phase: 'machines.setup.apply', errorClass: 'Error', errorCode: 'ENOSPC', httpStatus: null },
    });
  });
  it('accepts its one-hop JSON-RPC code while retaining the outer exception class', () => {
    const error = new TypeError('request failed', { cause: Object.assign(new Error('native failure'), {
      name: 'JsonRpcApplicationError', code: -32603,
    }) });
    const cause = projectActionFailureCauseV1(error, 'rpc.handler');
    expect(cause).toEqual({ phase: 'rpc.handler', errorClass: 'TypeError', errorCode: '-32603', httpStatus: null });
    expect(ActionFailureCauseV1Schema.safeParse(cause).success).toBe(true);
  });
});

describe('code-only JSON-RPC failure diagnostics', () => {
  it('retains the known Undici dispatcher incompatibility code without transport secrets', () => {
    const error = Object.assign(new Error('PRIVATE_MESSAGE'), {
      code: 'UND_ERR_INVALID_ARG', request: { authorization: 'PRIVATE_TOKEN' },
    });
    const result = readUnexpectedActionErrorDiagnosticV1(error);
    expect(result).toMatchObject({ errorClass: 'Error', errorCode: 'UND_ERR_INVALID_ARG' });
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_/);
    expect(readUnexpectedActionErrorDiagnosticV1({ code: 'UND_ERR_PRIVATE_TOKEN' }).errorCode).toBeNull();
    expect(readUnexpectedActionErrorDiagnosticV1({ code: 're_link_required' }).errorCode).toBe('re_link_required');
  });
  it.each(['DEPTH_ZERO_SELF_SIGNED_CERT', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID',
    'ERR_TLS_CERT_ALTNAME_FORMAT'])('retains the documented TLS certificate code %s', code => {
    const error = Object.assign(new Error('PRIVATE_CERTIFICATE_DETAILS'), { code });
    const diagnostic = readUnexpectedActionErrorDiagnosticV1(error);
    expect(diagnostic).toMatchObject({ errorClass: 'Error', errorCode: code });
    expect(JSON.stringify(diagnostic)).not.toContain('PRIVATE_CERTIFICATE_DETAILS');
  });
  it('rejects OUT_OF_MEM and unknown codes even when they resemble Node TLS codes', () => {
    expect(readUnexpectedActionErrorDiagnosticV1({ code: 'OUT_OF_MEM' }).errorCode).toBeNull();
    expect(readUnexpectedActionErrorDiagnosticV1({ code: 'ERR_TLS_PRIVATE_TOKEN' }).errorCode).toBeNull();
  });
  it.each(['database_transaction_conflict_exhausted', 'database_connection_unavailable', 'database_transaction_timeout'])('retains the known Home refusal %s without its body', code => {
    const result = readUnexpectedActionErrorDiagnosticV1({ code: 'ERR_BAD_RESPONSE',
      response: { status: 503, data: { error: code, message: 'PRIVATE_MESSAGE', token: 'PRIVATE_TOKEN' } } });
    expect(result).toMatchObject({ errorCode: code, httpStatus: 503 });
    expect(readUnexpectedActionErrorDiagnosticV1({ code }).errorCode).toBe(code);
    expect(readUnexpectedActionErrorDiagnosticV1({ response: {
      status: 503, data: { error: 'invalid_request', code, message: 'PRIVATE_MESSAGE' },
    } })).toMatchObject({ errorCode: code, httpStatus: 503 });
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_MESSAGE|PRIVATE_TOKEN/);
    expect(readUnexpectedActionErrorDiagnosticV1({ response: { status: 503, data: { error: 'PRIVATE_TOKEN' } } }).errorCode).toBeNull();
  });
  it.each([-32700, -32600, -32601, -32602, -32603, -32000, -32099])('retains protocol code %s without native data', code => {
    const error = Object.assign(new Error('PRIVATE_MESSAGE'), {
      name: 'JsonRpcApplicationError', code, data: { token: 'PRIVATE_TOKEN' },
    });
    const result = readUnexpectedActionErrorDiagnosticV1(error);
    expect(result).toMatchObject({ errorClass: 'JsonRpcApplicationError', errorCode: String(code) });
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_MESSAGE|PRIVATE_TOKEN/);
  });
  it.each([
    { name: 'JsonRpcApplicationError', code: 123456 },
    { name: 'JsonRpcApplicationError', code: 'PRIVATE_TOKEN' },
    { name: 'Error', code: -32600 },
  ])('rejects arbitrary numeric or private string codes (%j)', fields => {
    expect(readUnexpectedActionErrorDiagnosticV1(Object.assign(new Error('private'), fields)).errorCode).toBeNull();
  });
});

describe('managed controller failure causes', () => {
  it('retains an explicitly public managed controller cause without copying raw fields', () => {
    const error = Object.assign(new Error('PRIVATE_MESSAGE', { cause: { ok: false,
      errorCode: 'native_acquisition_unconfirmed', error: 'native_acquisition_unconfirmed' } }), { name: 'ManagedMachineControllerError',
      code: 'PRIVATE_CONTROLLER_CODE', data: { token: 'PRIVATE_TOKEN' } });
    const result = readUnexpectedActionErrorDiagnosticV1(error);
    expect(result).toMatchObject({ errorClass: 'ManagedMachineControllerError', errorCode: null });
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_/);
    expect(projectActionFailureCauseV1(error, 'machines.managed.acquire')).toEqual({
      phase: 'machines.managed.acquire', errorClass: 'ManagedMachineControllerError',
      errorCode: 'native_acquisition_unconfirmed', httpStatus: null });
    expect(ActionFailureCauseV1Schema.safeParse(projectActionFailureCauseV1(error, 'machines.managed.acquire')).success).toBe(true);
    // The detached operation stores exactly this projection, so its readers see the code.
    const { ok: _ok, ...failure } = { ok: false, ...normalizeActionExecutorThrownError(error, 'machines.managed.acquire') };
    expect(ActionOperationFailureV1Schema.parse(failure)).toMatchObject({ errorCode: 'native_acquisition_unconfirmed',
      failureCause: { errorClass: 'ManagedMachineControllerError', errorCode: 'native_acquisition_unconfirmed' } });
  });
  it.each([
    { name: 'ManagedMachineControllerError', code: 'Has Spaces And PRIVATE_TOKEN' },
    { name: 'ManagedMachineControllerError', code: 'x'.repeat(201) },
    { name: 'Error', code: 'native_acquisition_unconfirmed' },
  ])('rejects prose-shaped or foreign-class codes (%j)', fields => {
    expect(readUnexpectedActionErrorDiagnosticV1(Object.assign(new Error('private'), fields)).errorCode).toBeNull();
  });
});

it('retains a producer-projected cause when a failure crosses an Action adapter', () => {
  const failureCause = projectActionFailureCauseV1(Object.assign(new Error('private'), { code: 'EACCES' }), 'plugins.development.prepare');
  expect(projectActionFailureCauseV1({ failureCause }, 'dispatch')).toEqual(failureCause);
});

describe('Action failure discrimination', () => {
  it('admits only the failure envelope, not a success row that reports an error code', () => {
    expect(actionResults.isActionExecuteFailure({ ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' })).toBe(true);
    expect(actionResults.isActionExecuteFailure({ kind: 'setupIncomplete', errorCode: 'trusted_host_key_mismatch' })).toBe(false);
    expect(actionResults.isActionExecuteFailure({ ok: false, error: 'deployment_unavailable' })).toBe(false);
    expect(actionResults.isActionExecuteFailure({ ok: true, errorCode: 'x', error: 'x' })).toBe(false);
  });
});
