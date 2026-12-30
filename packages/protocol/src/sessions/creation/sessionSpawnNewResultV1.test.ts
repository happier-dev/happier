import { describe, expect, it, vi } from 'vitest';
import {
  projectSessionSpawnNewActionResultV1,
  projectSessionSpawnNewRefusalFailureV1,
  readSessionSpawnNewActionResultV1,
  SessionSpawnNewActionResultV1Schema,
  SessionAgentUpdateNoticeV1Schema,
  SessionSpawnNewResultV1Schema,
} from './sessionSpawnNewResultV1.js';
import { ActionFailureCauseV1Schema } from '../../actions/actionExecutionResult.js';
import { createProviderErrorV1, createSavedSecretProviderErrorV1 } from '../../providers/errors.js';
import { completeSpawnActionResult, settleActionOutput } from '../../actions/executor/resultProjection.js';
import { SessionSpawnNewResultV1Schema as preObservationResultSchema } from './testFixtures/sessionSpawnResultBeforeCommitObservation.js';

describe('Session creation fork files', () => {
  it('retains optional update Request IDs and accepts notices from before the diagnostic field', () => {
    const previous = { agentId: 'codex', status: 'pending' };
    expect(SessionAgentUpdateNoticeV1Schema.parse(previous)).toEqual(previous);
    const current = { ...previous, requestId: 'manual:optional-update' };
    expect(SessionAgentUpdateNoticeV1Schema.parse(current)).toEqual(current);
    expect(SessionAgentUpdateNoticeV1Schema.safeParse({ ...current, requestId: ' ' }).success).toBe(false);
  });

  it('preserves Agent setup recovery identity when an installed Agent needs attention', () => {
    const failure = { type: 'error', code: 'agent_cli_not_ready', agentId: 'fixture-agent', retryable: false };
    expect(SessionSpawnNewResultV1Schema.parse(failure)).toEqual(failure);
    expect(SessionSpawnNewActionResultV1Schema.parse(failure)).toEqual(failure);
  });

  it('preserves only canonical content-free runtime causes on launch failures', () => {
    const legacy = { type: 'error', code: 'spawn_failed', retryable: true,
      launchError: { kind: 'launch_error', code: 'CHILD_EXITED_BEFORE_WEBHOOK', message: 'Runner exited' } };
    expect(SessionSpawnNewResultV1Schema.parse(legacy)).toEqual(legacy);
    const failureCause = { code: 'agent_startup_failed', phase: 'client_start', failureReason: 'unclassified_provider_error' };
    const current = { ...legacy, launchError: { ...legacy.launchError, failureCause } };
    expect(SessionSpawnNewResultV1Schema.parse(current)).toEqual(current);
    expect(SessionSpawnNewActionResultV1Schema.parse(current)).toEqual(current);
    for (const invalid of [
      { ...failureCause, message: 'PRIVATE_PROVIDER_BODY' },
      { ...failureCause, path: '/private/person' },
      { ...failureCause, code: 'PRIVATE provider prose' },
      { ...failureCause, failureReason: 'PRIVATE_PROVIDER_BODY' },
    ]) {
      expect(SessionSpawnNewResultV1Schema.safeParse({ ...legacy,
        launchError: { ...legacy.launchError, failureCause: invalid } }).success).toBe(false);
    }
  });

  it('bounds child exit diagnostics without a platform TextEncoder', () => {
    vi.stubGlobal('TextEncoder', undefined);
    try {
      const result = { type: 'error', code: 'spawn_failed', retryable: true,
        launchError: { kind: 'launch_error', code: 'CHILD_EXITED_BEFORE_WEBHOOK', message: 'Runner exited',
          childExit: { code: null, signal: 'SIGTERM', stderrHead: '🙂'.repeat(512) } } };
      expect(SessionSpawnNewResultV1Schema.parse(result)).toEqual(result);
      expect(SessionSpawnNewResultV1Schema.safeParse({ ...result,
        launchError: { ...result.launchError, childExit: { ...result.launchError.childExit,
          stderrHead: `${result.launchError.childExit.stderrHead}🙂` } } }).success).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('preserves optional closed child exit presentation while accepting legacy launch failures', () => {
    const legacy = { type: 'error', code: 'spawn_failed', retryable: false,
      launchError: { kind: 'launch_error', code: 'CHILD_EXITED_BEFORE_WEBHOOK', message: 'Runner exited' } };
    expect(SessionSpawnNewResultV1Schema.parse(legacy)).toEqual(legacy);
    const childExit = { code: null, signal: 'SIGTERM', stderrHead: 'Cannot find module [REDACTED]',
      cause: { kind: 'module_not_found', specifierBasename: 'nacl-fast.js' } };
    const current = { ...legacy, launchError: { ...legacy.launchError, childExit } };
    expect(SessionSpawnNewResultV1Schema.parse(current)).toEqual(current);
    expect(SessionSpawnNewActionResultV1Schema.parse(current)).toEqual(current);
    const unicode = { ...current, launchError: { ...current.launchError,
      childExit: { ...childExit, cause: { ...childExit.cause, specifierBasename: '缺少.js' } } } };
    expect(SessionSpawnNewResultV1Schema.parse(unicode)).toEqual(unicode);
    for (const invalid of [
      { ...childExit, cwd: '/private/person' },
      { ...childExit, cause: { ...childExit.cause, specifierBasename: '/private/nacl-fast.js' } },
      { ...childExit, stderrHead: '🙂'.repeat(2_048) },
    ]) {
      expect(SessionSpawnNewResultV1Schema.safeParse({ ...legacy,
        launchError: { ...legacy.launchError, childExit: invalid } }).success).toBe(false);
    }
  });

  it('carries committed Session proof only on an accepted pending receipt', () => {
    const accepted = { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted', sessionId: 'session-1',
      operation: { serverId: 'home', machineId: 'machine', operationId: 'operation' } };
    expect(SessionSpawnNewResultV1Schema.parse(accepted)).toEqual(accepted);
    expect(SessionSpawnNewActionResultV1Schema.parse(accepted)).toEqual(accepted);
    expect(preObservationResultSchema.safeParse(accepted).success).toBe(false);
    const { sessionId: _committedProof, ...legacyPending } = accepted;
    expect(preObservationResultSchema.parse(legacyPending)).toEqual(legacyPending);
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...accepted, outcome: 'unknown' }).success).toBe(false);
    expect(SessionSpawnNewActionResultV1Schema.safeParse({ ...accepted, outcome: 'unknown' }).success).toBe(false);
    expect(SessionSpawnNewResultV1Schema.parse({ type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' }))
      .not.toHaveProperty('sessionId');
  });
  it('returns a committed Home Cloud Start without inventing a daemon target', () => {
    const homeResult = {
      type: 'success',
      disposition: 'created',
      sessionId: 'session-cloud',
      executionTarget: { kind: 'home', homeId: 'srv_home' },
      organizationPlacement: { sectionId: null, tagIds: [] },
      initialInput: { status: 'accepted', localId: 'home-input' },
    };
    expect(SessionSpawnNewResultV1Schema.safeParse(homeResult).success).toBe(false);
    expect(SessionSpawnNewActionResultV1Schema.safeParse({
      ...homeResult, executionTarget: { ...homeResult.executionTarget, machineId: 'other-machine' },
    }).success).toBe(false);
    expect(SessionSpawnNewActionResultV1Schema.safeParse(homeResult)).toEqual({ success: true, data: homeResult });
  });

  it('projects the public Action section vocabulary and restores the internal placement', () => {
    const internal = SessionSpawnNewResultV1Schema.parse({
      type: 'success', disposition: 'created', sessionId: 'session-1',
      executionTarget: { serverId: 'server-1', machineId: 'machine-2' },
      organizationPlacement: { folderId: 'section-3', tagIds: ['tag-4'] },
      initialInput: { status: 'notRequested' },
    });
    const action = projectSessionSpawnNewActionResultV1(internal);
    expect(action).toMatchObject({ organizationPlacement: { sectionId: 'section-3', tagIds: ['tag-4'] } });
    expect(action.organizationPlacement).not.toHaveProperty('folderId');
    expect(SessionSpawnNewActionResultV1Schema.parse(action)).toEqual(action);
    expect(readSessionSpawnNewActionResultV1(action)).toEqual(internal);
  });

  it('returns strict persisted attested birth facts with committed Session creation', () => {
    const result = {
      type: 'success', disposition: 'rejoined', sessionId: 'session-1',
      executionTarget: { serverId: 'server-1', machineId: 'machine-2' },
      organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' },
      attestedContext: { externalPrincipalId: 'sales@batiplus.ch', sourceMessageId: '<original@example.test>' },
    };
    expect(SessionSpawnNewResultV1Schema.safeParse(result)).toMatchObject({ success: true, data: result });
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result,
      attestedContext: { ...result.attestedContext, sessionId: 'forged-session' },
    }).success).toBe(false);
  });

  it('keeps committed creation successful while source-key preparation waits', () => {
    const result = {
      type: 'success', disposition: 'created', sessionId: 'session-1',
      executionTarget: { serverId: 'server-1', machineId: 'machine-2' },
      organizationPlacement: { folderId: null, tagIds: [] },
      initialInput: { status: 'accepted', localId: 'initial-input' },
      sourceKeyPreparation: { kind: 'waiting', reason: 'source_key_unavailable' },
    };
    expect(SessionSpawnNewResultV1Schema.safeParse(result)).toMatchObject({ success: true, data: result });
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result,
      sourceKeyPreparation: { kind: 'waiting', reason: 'source_key_unavailable', sourceDataKey: 'private' },
    }).success).toBe(false);
  });
  it('reports an empty cross-machine fork without accepting unbounded reasons', () => {
    const result = {
      type: 'success', disposition: 'created', sessionId: 'session-1',
      executionTarget: { serverId: 'server-1', machineId: 'machine-2' },
      organizationPlacement: { folderId: null, tagIds: [] },
      initialInput: { status: 'notRequested' },
      filesNotCopied: { reason: 'cross_machine' },
    };
    expect(SessionSpawnNewResultV1Schema.safeParse(result)).toMatchObject({ success: true, data: result });
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result, filesNotCopied: { reason: 'unknown' } }).success).toBe(false);
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result, filesNotCopied: { reason: 'cross_machine', sourcePath: '/private' } }).success).toBe(false);
  });
});

describe('Session creation Agent preconditions', () => {
  it.each(['agent_cli_missing', 'agent_signed_out'])('requires Agent identity only for %s', (code) => {
    const result = { type: 'error', code, agentId: 'antigravity', retryable: false };
    expect(SessionSpawnNewResultV1Schema.safeParse(result)).toMatchObject({ success: true, data: result });
    expect(SessionSpawnNewResultV1Schema.safeParse({ type: 'error', code, retryable: false }).success).toBe(false);
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result, agentId: ' ' }).success).toBe(false);
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result, code: 'spawn_failed' }).success).toBe(false);
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result, retryable: true }).success).toBe(false);
  });

  it('accepts signed-out recovery detail without changing the precondition or accepting another cause', () => {
    const result = { type: 'error', code: 'agent_signed_out', agentId: 'custom-agent', retryable: false,
      launchError: { kind: 'launch_error', code: 'agent_signed_out', message: 'Choose your sign-in method.' } };
    expect(SessionSpawnNewResultV1Schema.safeParse(result)).toMatchObject({ success: true, data: result });
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result,
      launchError: { ...result.launchError, code: 'SPAWN_FAILED' },
    }).success).toBe(false);
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result,
      launchError: { ...result.launchError, auth: 'private' },
    }).success).toBe(false);
  });
});

describe('Session creation Provider recovery', () => {
  it('retains closed content-free scoped transport diagnostics in the launch cause', () => {
    const result = { type: 'error', code: 'spawn_failed', retryable: true,
      launchError: { kind: 'launch_error', code: 'MACHINE_RPC_TIMEOUT', message: 'Setup timed out.',
        rpcErrorCode: 'MACHINE_RPC_TIMEOUT', connectionPhase: 'socket-connect' } };
    expect(SessionSpawnNewResultV1Schema.parse(result)).toEqual(result);
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result,
      launchError: { ...result.launchError, connectionPhase: 'private request content' } }).success).toBe(false);
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result,
      launchError: { ...result.launchError, rpcErrorCode: 'private credential' } }).success).toBe(false);
  });
  it('keeps a bounded incompatibility predicate only on a nonretryable incompatible target', () => {
    const result = { type: 'error', code: 'incompatible_target', retryable: false,
      incompatibleTarget: { reason: 'target_preparation_invalid_result' } };
    expect(SessionSpawnNewResultV1Schema.safeParse(result)).toMatchObject({ success: true, data: result });
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result, code: 'spawn_failed' }).success).toBe(false);
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result, retryable: true }).success).toBe(false);
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result,
      incompatibleTarget: { reason: 'unbounded_exception_message' } }).success).toBe(false);
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result,
      incompatibleTarget: { reason: 'target_preparation_invalid_result', response: 'private' } }).success).toBe(false);
  });
  it('retains terminal-host setup recovery only for nonretryable incompatible targets', () => {
    const terminalHostError = { kind: 'terminal_host_unavailable', host: 'herdr', reason: 'installation_unavailable' };
    const result = { type: 'error', code: 'incompatible_target', retryable: false, terminalHostError };
    expect(SessionSpawnNewResultV1Schema.safeParse(result)).toMatchObject({ success: true, data: result });
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result, retryable: true }).success).toBe(false);
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result, code: 'spawn_failed' }).success).toBe(false);
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result, terminalHostError: { ...terminalHostError, localPath: '/private' } }).success).toBe(false);
    expect(SessionSpawnNewResultV1Schema.safeParse({ type: 'error', code: 'incompatible_target', retryable: false }).success).toBe(true);
  });
  it.each(['provider_not_enabled_on_machine', 'provider_compatibility_unverified', 'provider_materialization_failed',
    'provider_incompatible_with_agent', 'provider_credential_transport_unavailable'] as const)(
    'preserves bounded Provider details and their canonical retryability (%s)', code => {
    const providerError = createProviderErrorV1(code, {
      connectionId: 'pc_work', machineId: 'machine-1',
    });
    const result = { type: 'error', code: 'spawn_failed', retryable: false, providerError };
    expect(SessionSpawnNewResultV1Schema.safeParse(result)).toMatchObject({ success: true, data: result });
    expect(SessionSpawnNewActionResultV1Schema.safeParse(result)).toMatchObject({ success: true, data: result });
    expect(settleActionOutput('session.spawn_new', completeSpawnActionResult(result)))
      .toMatchObject({ ok: false, errorCode: 'spawn_failed', details: result });
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result, retryable: true }).success).toBe(false);
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result, code: 'machine_offline' }).success).toBe(false);
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result, providerError: { ...providerError, token: 'secret' } }).success).toBe(false);
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result, providerError: { ...providerError, action: 'retry' } }).success).toBe(false);
    expect(SessionSpawnNewResultV1Schema.safeParse({ type: 'error', code: 'spawn_failed', retryable: true })).toMatchObject({ success: true });
  });
});

describe('Session creation update requirement', () => {
  const details = { kind: 'update_required', operation: 'session.spawn_new', component: 'server', reason: 'session_initial_access_update_required' };
  it('preserves a strict component-specific update requirement', () => {
    const result = { type: 'error', code: 'update_required', retryable: false, details };
    expect(SessionSpawnNewResultV1Schema.safeParse(result)).toMatchObject({ success: true, data: result });
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result, details: { ...details, token: 'secret' } }).success).toBe(false);
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result, retryable: true }).success).toBe(false);
    expect(SessionSpawnNewResultV1Schema.safeParse({ type: 'error', code: 'update_required', retryable: false }).success).toBe(false);
    expect(SessionSpawnNewResultV1Schema.safeParse({ type: 'error', code: 'spawn_failed', retryable: false, details }).success).toBe(false);
  });
});

describe('Session creation initial-access failures', () => {
  it.each([
    ['recipient_key_unavailable', false],
    ['session_access_invalid_recipient_envelope', false],
    ['session_access_subject_not_found', false],
    ['session_access_subject_ineligible', false],
    ['session_access_external_sharing_requires_team_admin', false],
    ['session_access_external_sharing_disabled', false],
    ['session_access_sharing_unavailable', false],
    ['session_access_authentication_required', false],
    ['session_access_authentication_unavailable', false],
    ['session_data_key_unavailable', false],
    ['session_access_request_failed', true],
  ] as const)('preserves the strict %s outcome without secret-bearing details', (code, retryable) => {
    const result = { type: 'error', code, retryable } as const;
    expect(SessionSpawnNewResultV1Schema.safeParse(result)).toMatchObject({ success: true, data: result });
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result, retryable: !retryable }).success).toBe(false);
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result, details: { publicKey: 'secret' } }).success).toBe(false);
    expect(SessionSpawnNewResultV1Schema.safeParse({ ...result, providerError: { code: 'provider_unknown', retryable: false } }).success).toBe(false);
  });
});

describe('projectSessionSpawnNewRefusalFailureV1', () => {
  it('explains how to recover when access to a Saved Secret is withdrawn', () => {
    const refusal = { type: 'error', code: 'spawn_failed', retryable: false } as const;
    const providerError = createSavedSecretProviderErrorV1('reference_forbidden');
    const forbidden = projectSessionSpawnNewRefusalFailureV1({ ...refusal, providerError });
    const missing = projectSessionSpawnNewRefusalFailureV1({
      ...refusal,
      providerError: createSavedSecretProviderErrorV1('reference_missing'),
    });

    expect(forbidden.details).toMatchObject({ providerError: { savedSecretReason: 'reference_forbidden' } });
    expect(forbidden.error).toContain('no longer shared with you');
    expect(forbidden.error).toContain('Ask its owner to share it again, or choose another Saved Secret.');
    expect(missing.error).toContain('Add a Saved Secret to the Provider connection.');
  });

  it('preserves OS spawnFailure errno and reason on SPAWN_NO_PID without leaking cwd', () => {
    const refusal = {
      type: 'error' as const,
      code: 'spawn_failed' as const,
      retryable: true,
      launchError: {
        kind: 'launch_error' as const,
        code: 'SPAWN_NO_PID',
        message: 'Failed to spawn Happier process - no PID returned',
        spawnFailure: { reason: 'other' as const, errno: 'EACCES', nativeErrno: -13, cwd: '/private/work' },
      },
    };
    const projected = projectSessionSpawnNewRefusalFailureV1(refusal);
    expect(projected.failureCause).toEqual({
      phase: 'session.launch',
      errorClass: 'Error',
      errorCode: 'SPAWN_NO_PID',
      nativeErrorCode: 'EACCES',
      nativeErrorReason: 'other',
      httpStatus: null,
    });
    expect(ActionFailureCauseV1Schema.safeParse(projected.failureCause).success).toBe(true);
    expect(JSON.stringify(projected.failureCause)).not.toContain('/private/work');
  });
});
