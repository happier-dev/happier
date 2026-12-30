import { describe, expect, it } from 'vitest';

import {
  SessionRuntimeIssueV1Schema,
  SessionRuntimeFailureCauseV1Schema,
  readSessionRuntimeFailureCause,
  projectSessionRuntimeFailureCause,
  projectProviderSessionFailureCause,
  SessionRuntimeTemporaryThrottleDetailsV1Schema,
  SessionRuntimeUsageLimitDetailsV1Schema,
  sanitizeSessionRuntimeIssueV1,
  resolveSessionRuntimeIssueSignInRecovery,
  readSessionPreparationFailureCode,
  readSessionStartupFailurePreview,
} from './runtimeIssueV1.js';
import { projectSessionRuntimeIssueForRecipientV1, projectSessionRuntimeIssueMetadataV1 } from './runtimeIssueMetadataV1.js';

describe('workspace launch diagnostics', () => {
  const cause = { phase: 'workspace', code: 'workspace_not_directory', failureReason: 'workspace_preparation_failed' };

  it('accepts a known workspace refusal and rejects unclassified or content-bearing causes', () => {
    expect(SessionRuntimeFailureCauseV1Schema.parse(cause)).toEqual(cause);
    for (const candidate of [
      { ...cause, code: 'unrecognized_os_error' },
      { ...cause, code: undefined },
      { ...cause, providerErrorMessage: 'private path' },
    ]) {
      expect(SessionRuntimeFailureCauseV1Schema.safeParse(candidate).success).toBe(false);
    }
  });
});

describe('public Composer attachment repair metadata', () => {
  it('keeps only the allowlisted plugin repair identifier across repeated projection', () => {
    const issue = SessionRuntimeIssueV1Schema.parse({
      v: 1, scope: 'primary_session', status: 'failed', source: 'dependency_failure',
      code: 'composer_attachment_resolution_failed', occurredAt: 1,
      sanitizedPreview: 'Private source text',
      failureCause: {
        phase: 'turn_start', failureReason: 'unknown', code: 'composer_attachment_resolution_failed', retryable: false,
        requestId: 'private-turn-request',
        preparationCause: { code: 'plugin_daemon_module_load_failed', stage: 'dispatch', requestId: 'private-plugin-request' },
      },
    });

    const publicIssue = SessionRuntimeIssueV1Schema.parse(projectSessionRuntimeIssueMetadataV1(issue));
    expect(publicIssue.attachmentPluginRepairCode).toBe('plugin_daemon_module_load_failed');
    expect(publicIssue.failureCause?.preparationCause).toBeUndefined();
    expect(publicIssue.failureCause?.requestId).toBeUndefined();
    expect(publicIssue.sanitizedPreview).toBeUndefined();
    const storedIssue = projectSessionRuntimeIssueMetadataV1(publicIssue);
    expect(storedIssue).toEqual(publicIssue);
    for (const isOwner of [true, false]) {
      const readerIssue = projectSessionRuntimeIssueForRecipientV1(storedIssue, isOwner);
      expect(readerIssue?.attachmentPluginRepairCode).toBe('plugin_daemon_module_load_failed');
      expect(readerIssue?.failureCause?.requestId).toBeUndefined();
      expect(readerIssue?.sanitizedPreview).toBeUndefined();
    }

    const otherPluginDiagnostic = SessionRuntimeIssueV1Schema.parse({
      ...issue, failureCause: {
        ...issue.failureCause, preparationCause: { code: 'private_task_identifier', stage: 'dispatch' },
      },
    });
    expect(projectSessionRuntimeIssueMetadataV1(otherPluginDiagnostic).attachmentPluginRepairCode).toBeUndefined();
  });
});

describe('runtime authentication recovery', () => {
  it.each([['/tmp/claude-fixture/payload.json', undefined], ['invalid_api_key', 'invalid_api_key'], [-32603, -32603]] as const)(
    'keeps only code-shaped native identifiers in public runtime issue metadata (%s)', (providerErrorCode, expected) => {
      const issue = SessionRuntimeIssueV1Schema.parse({
        v: 1, scope: 'primary_session', status: 'failed', source: 'dependency_failure',
        code: 'plugin_mcp_preparation_unavailable', occurredAt: 1,
        failureCause: { phase: 'client_start', failureReason: 'unknown', providerErrorCode },
      });
      const projected = projectSessionRuntimeIssueMetadataV1(issue);
      expect(projected.failureCause?.providerErrorCode).toBe(expected);
    },
  );
  it('retains decoded native vendor facts without inventing an absent cause or overriding a known refusal', () => {
    expect(projectProviderSessionFailureCause({}, 'turn', { code: 'overloaded_error', httpStatus: 503 }))
      .toMatchObject({ phase: 'turn', failureReason: 'unknown', providerErrorCode: 'overloaded_error', httpStatus: 503 });
    expect(projectProviderSessionFailureCause({}, 'turn_start', {})).toBeUndefined();
    expect(projectProviderSessionFailureCause({}, 'turn', { diagnosticCode: 'pi_provider_session_error' })).toBeUndefined();
    const failureCause = { phase: 'turn' as const, failureReason: 'permission_denied' as const, providerErrorCode: 'known_denial' };
    expect(projectProviderSessionFailureCause({ failureCause }, 'turn', { code: 'overloaded_error', httpStatus: 503 }))
      .toEqual(failureCause);
  });
  it('takes HTTP 403 for a sign-in fault only when the vendor says so', () => {
    expect(projectProviderSessionFailureCause({}, 'turn', { httpStatus: 403, authenticationEvidence: 'Your plan does not include this model.' }))
      .toMatchObject({ phase: 'turn', failureReason: 'unknown', httpStatus: 403 });
    expect(projectProviderSessionFailureCause({}, 'turn', { httpStatus: 403, authenticationEvidence: 'API error: 403 This model is not offered in your region.' }))
      .toMatchObject({ phase: 'turn', failureReason: 'unknown', httpStatus: 403 });
    expect(projectProviderSessionFailureCause({}, 'turn', { httpStatus: 403, authenticationEvidence: 'Invalid API key' }))
      .toMatchObject({ phase: 'authentication', failureReason: 'authentication_required', httpStatus: 403 });
    expect(projectProviderSessionFailureCause({}, 'turn', { httpStatus: 401 }))
      .toMatchObject({ phase: 'authentication', failureReason: 'authentication_required', httpStatus: 401 });
  });
  it('names a decoded HTTP 429 as a rate limit and keeps a known refusal', () => {
    // Pi and OpenCode decode the status at their wire boundary; a 429 is the provider limiting requests.
    expect(projectProviderSessionFailureCause({ status: 429 }, 'turn', { code: null, httpStatus: 429, retryable: true }))
      .toMatchObject({ phase: 'turn', failureReason: 'rate_limit', httpStatus: 429 });
    const usageLimit = { phase: 'turn' as const, failureReason: 'usage_limit' as const };
    expect(projectProviderSessionFailureCause({ failureCause: usageLimit }, 'turn', { httpStatus: 429 })).toEqual(usageLimit);
  });
  it.each(['session_launch_material_missing', 'managed_binary_missing', 'session_mcp_context_missing'] as const)(
    'retains only closed native launch operands (%s) at the runtime cause owner', code => {
      const source = { code: 'agent_isolation_unavailable', details: { cause: code, phase: 'native_execution_preparation',
        token: 'PRIVATE_TOKEN', path: '/PRIVATE_PATH' } };
      const result = readSessionRuntimeFailureCause(source);
      expect(result).toMatchObject({ code, phase: 'client_start', providerErrorCode: 'agent_isolation_unavailable', retryable: false });
      expect(JSON.stringify(result)).not.toContain('PRIVATE_');
      expect(readSessionRuntimeFailureCause({ ...source, code: 'another_plugin_failure' })).toBeUndefined();
      expect(readSessionRuntimeFailureCause({ ...source, details: { cause: 'PRIVATE_TOKEN' } })).toBeUndefined();
    });
  it('retains only closed carrier stages through the public Session cause parser', () => {
    const carrierFailure = { closingSide: 'initiator', closingStage: 'local_http_head' };
    const failureCause = { phase: 'turn', failureReason: 'unknown', carrierFailure };
    expect(readSessionRuntimeFailureCause({ failureCause })).toEqual(failureCause);
    const issue = { v: 1, scope: 'primary_session', status: 'failed', code: 'agent_session_error',
      source: 'agent_session_error', occurredAt: 1, failureCause };
    expect(SessionRuntimeIssueV1Schema.parse(issue).failureCause).toEqual(failureCause);
    let accessorReads = 0;
    const accessorCarrier = Object.defineProperty({ closingStage: 'local_http_head' }, 'closingSide', {
      enumerable: true, get: () => { accessorReads++; return 'initiator'; },
    });
    expect(readSessionRuntimeFailureCause({ failureCause: { ...failureCause, carrierFailure: accessorCarrier } })).toBeUndefined();
    expect(accessorReads).toBe(0);
    for (const invalid of [{ ...carrierFailure, message: 'PRIVATE_DETAIL' },
      { ...carrierFailure, closingStage: 'PRIVATE_DETAIL' }]) {
      expect(SessionRuntimeIssueV1Schema.safeParse({ ...issue,
        failureCause: { ...failureCause, carrierFailure: invalid } }).success).toBe(false);
    }
  });

  it('reads a retained Setup process outcome without evaluating accessors', () => {
    const outcome = { exitCode: 23, signal: null };
    const cause = { phase: 'client_start', failureReason: 'unknown', code: 'project_setup_step_failed' };
    expect(readSessionRuntimeFailureCause({ failureCause: { ...cause, finiteCommandFailure: outcome } }))
      .toEqual({ ...cause, finiteCommandFailure: outcome });
    let accessorReads = 0;
    const accessorOutcome = Object.defineProperty({ signal: null }, 'exitCode', {
      enumerable: true, get: () => { accessorReads++; return 23; },
    });
    expect(readSessionRuntimeFailureCause({ failureCause: { ...cause, finiteCommandFailure: accessorOutcome } }))
      .toBeUndefined();
    expect(accessorReads).toBe(0);
  });


  it.each([
    { code: 'private_customer_token', expectedCode: null },
    { code: 'ECONNRESET', expectedCode: 'ECONNRESET' },
  ])('projects only closed raw exception codes into Session causes ($code)', ({ code, expectedCode }) => {
    const error = Object.assign(new TypeError('PRIVATE_NATIVE_CONTEXT'), { code, status: 429 });
    const result = projectSessionRuntimeFailureCause(error, 'client_start', 'capabilities.preflight.models');
    expect(result).toMatchObject({ phase: 'client_start', httpStatus: 429, actionCause: {
      phase: 'capabilities.preflight.models', errorClass: 'TypeError', errorCode: expectedCode, httpStatus: 429,
    } });
    expect(result?.providerErrorCode).toBe(expectedCode ?? undefined);
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_NATIVE_CONTEXT|private_customer_token/);
  });

  it('projects raw native failures once while retaining an existing Session cause unchanged', () => {
    expect(projectSessionRuntimeFailureCause(undefined, 'turn_start')).toBeUndefined();
    const error = new TypeError('PRIVATE_NATIVE_CONTEXT', { cause: Object.assign(new Error('PRIVATE_NATIVE_DETAIL'), { code: 'ECONNRESET' }) });
    const projected = projectSessionRuntimeFailureCause(error, 'turn_start', 'agent.turn');
    expect(projected).toMatchObject({ phase: 'turn_start', providerErrorCode: 'ECONNRESET', actionCause: {
      phase: 'agent.turn', errorClass: 'TypeError', errorCode: 'ECONNRESET',
    } });
    expect(JSON.stringify(projected)).not.toMatch(/PRIVATE_NATIVE_CONTEXT|PRIVATE_NATIVE_DETAIL/);
    const failureCause = { phase: 'thread_open', failureReason: 'permission_denied', providerErrorCode: 'EACCES' } as const;
    expect(projectSessionRuntimeFailureCause({ failureCause }, 'turn_start', 'agent.turn')).toEqual(failureCause);
  });

  it('retains an uncoded Provider TypeError instead of flattening it to the recovery code', () => {
    const actionCause = { phase: 'providers.materialization', errorClass: 'TypeError', errorCode: null, httpStatus: null };
    const issue = readSessionRuntimeFailureCause({ code: 'provider_materialization_failed', failureCause: actionCause }, 'client_start');
    expect(issue).toMatchObject({ code: 'provider_materialization_failed', actionCause });
    expect(SessionRuntimeIssueV1Schema.parse({ v: 1, scope: 'primary_session', status: 'failed',
      code: 'agent_session_error', source: 'agent_session_error', occurredAt: 1, failureCause: issue }).failureCause).toEqual(issue);
  });
  it('retains the Action cause when publication requires private Session metadata', () => {
    const failureCause = { phase: 'agent.turn', errorClass: 'TypeError', errorCode: 'ECONNRESET', httpStatus: 503 };
    const error = { code: 'metadata_privacy_upgrade_required', failureCause };
    expect(projectSessionRuntimeFailureCause(error, 'turn_start')).toEqual({
      code: 'metadata_privacy_upgrade_required', phase: 'turn_start', failureReason: 'session_configuration_invalid',
      retryable: false, actionCause: failureCause, providerErrorCode: 'ECONNRESET', httpStatus: 503,
    });
  });
  it.each(['native', 'action'] as const)('reads the canonical PluginError data %s cause at the Session boundary', kind => {
    const native = { phase: 'turn_start', failureReason: 'permission_denied', providerErrorCode: 'EACCES' };
    const action = { phase: 'agent.launch', errorClass: 'TypeError', errorCode: 'ECONNRESET', httpStatus: null };
    const failureCause = kind === 'native' ? native : action;
    const error = Object.assign(new Error('Launch refused'), { name: 'PluginError', code: 'plugin_native_launch_failed', retryable: false,
      data: { name: 'PluginError', code: 'plugin_native_launch_failed', message: 'Launch refused', retryable: false, failureCause } });
    expect(readSessionRuntimeFailureCause(error, 'client_start')).toMatchObject(kind === 'native' ? native : { actionCause: action });
  });
  it.each(['managed_service.establishment', 'managed_service.health'])(
    'reports the managed server exit observed during %s in the startup failure',
    phase => {
      const actionCause = { phase, errorClass: 'Error', errorCode: 'plugin_managed_server_process_exited', httpStatus: null };
      const error = {
        code: 'plugin_managed_service_establishment_failed',
        failureCause: actionCause,
        details: { establishmentFailure: { cause: 'process_exited', exitCode: 23, lastStderrLine: 'Error: invalid configuration ([REDACTED])' } },
      };
      const failure = {
        phase: 'client_start', code: 'agent_startup_transport_failed', failureReason: 'unknown',
        actionCause, providerErrorCode: 23,
      };
      expect(readSessionRuntimeFailureCause(error, 'client_start')).toEqual({
        ...failure, providerErrorMessage: 'Error: invalid configuration ([REDACTED])',
      });
      expect(readSessionRuntimeFailureCause({
        ...error, details: { establishmentFailure: { cause: 'process_exited', exitCode: 23 } },
      }, 'client_start')).toEqual({
        ...failure, providerErrorMessage: 'Managed server exited with code 23',
      });
    },
  );
  it('explains a managed service refusal before an unavailable tool can start', () => {
    const actionCause = { phase: 'dispatch', errorClass: 'Error',
      errorCode: 'plugin_exec_system_tool_unavailable', httpStatus: null };
    expect(readSessionRuntimeFailureCause({
      code: 'plugin_managed_service_establishment_failed', failureCause: actionCause,
    }, 'client_start')).toMatchObject({
      code: 'agent_startup_transport_failed', actionCause,
      providerErrorMessage: 'The program this Agent needs was not found on this computer. Install it, then try again.',
    });
  });
  it('retains the declared tool and missing executable reason in a model probe refusal', () => {
    const privateProgramPath = '/private/preset/opencode';
    const error = {
      name: 'PluginError', code: 'plugin_exec_system_tool_unavailable',
      message: `Could not launch ${privateProgramPath}`,
      details: { kind: 'systemToolUnavailable', toolId: 'opencode-cli-v2', remedy: 'install_on_machine_and_add_to_daemon_path' },
    };
    const cause = projectSessionRuntimeFailureCause(error, 'client_start', 'capabilities.preflight.models');
    expect(cause).toMatchObject({
      actionCause: { phase: 'capabilities.preflight.models', errorCode: error.code },
      providerErrorMessage: 'No runnable executable for opencode-cli-v2 was found on this machine.',
    });
    expect(JSON.stringify(cause)).not.toContain(privateProgramPath);
  });

  it('retains a typed Action cause on a wrapper without its own recovery code', () => {
    const actionCause = { phase: 'providers.materialization', errorClass: 'TypeError', errorCode: 'ECONNRESET', httpStatus: null };
    expect(readSessionRuntimeFailureCause({ failureCause: actionCause }, 'client_start')).toEqual({
      phase: 'client_start', failureReason: 'unknown', actionCause, providerErrorCode: 'ECONNRESET',
    });
    expect(projectSessionRuntimeFailureCause({ failureCause: { ...actionCause, errorCode: 'authored_native_code' } }, 'client_start'))
      .toMatchObject({ actionCause: { ...actionCause, errorCode: 'authored_native_code' } });
  });
  it('retains broker source evidence using the authentication phase supplied by the launch owner', () => {
    const failureCause = { phase: 'providers.source_open', errorClass: 'TypeError', errorCode: 'ECONNRESET', httpStatus: 503 };
    const error = { code: 'resource_unavailable', failureCause };
    expect(readSessionRuntimeFailureCause(error, 'authentication')).toEqual({
      code: 'resource_unavailable', phase: 'authentication', failureReason: 'unknown', providerErrorCode: 'ECONNRESET', httpStatus: 503, actionCause: failureCause,
    });
    expect(readSessionRuntimeFailureCause(error)).toBeUndefined();
    expect(readSessionRuntimeFailureCause({ ...error, code: 'PRIVATE refusal prose' }, 'authentication')).toBeUndefined();
  });

  it('explains incompatible brokered Team sources and native-login recovery', () => {
    const message = readSessionStartupFailurePreview('provider_incompatible_with_agent');
    expect(message).toMatch(/brokered Team/);
    expect(message).toMatch(/own login/);
  });
  it('says that a signed-out account needs a new sign-in, also when the account is not shared', () => {
    const message = readSessionStartupFailurePreview('connected_service_credential_reconnect_required');
    expect(message).toMatch(/account.*signed out/iu);
    expect(message).not.toMatch(/Team|shared/iu);
  });
  it('names the computer behind a model connection, personal or Team, when it could not be reached', () => {
    expect(readSessionStartupFailurePreview('broker_unavailable')).toMatch(/computer.*model connection/iu);
  });
  it('reads an existing public runtime issue cause without evaluating foreign Error accessors', () => {
    const failureCause = { code: 'provider_endpoint_unauthorized', phase: 'client_start', failureReason: 'permission_denied', httpStatus: 403 };
    const issue = SessionRuntimeIssueV1Schema.parse({ v: 1, scope: 'primary_session', status: 'failed',
      code: 'agent_session_error', source: 'agent_session_error', occurredAt: 1, failureCause });
    expect(readSessionRuntimeFailureCause(issue)).toEqual(failureCause);
    let reads = 0;
    const error = Object.defineProperty(new Error('foreign'), 'details', { get() { reads += 1; return { failureCause }; } });
    expect(readSessionRuntimeFailureCause(error)).toBeUndefined();
    const hostileCause = Object.defineProperty({}, 'phase', { enumerable: true, get() { reads += 1; return 'client_start'; } });
    expect(readSessionRuntimeFailureCause({ failureCause: hostileCause })).toBeUndefined();
    expect(reads).toBe(0);
  });
  it('keeps a missing explicit model distinct from a rejected selected model', () => {
    const code = 'agent_startup_model_reconciliation_failed';
    const failureCause = { code, phase: 'client_start', failureReason: 'model_selection_required', retryable: false };
    const issue = sanitizeSessionRuntimeIssueV1({ v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1,
      code, source: 'agent_session_error', failureCause });
    expect(issue?.failureCause).toEqual(failureCause);
    expect(readSessionStartupFailurePreview(code, null, issue?.failureCause)).toMatch(/choose.*model/iu);
    expect(readSessionStartupFailurePreview(code)).toMatch(/could not be applied/iu);
  });
  it.each(['team_credential_model_selection_required', 'resource_corrupt', 'policy_denied'])(
    'admits %s as a closed preparation reason', (code) => {
    expect(readSessionPreparationFailureCode(code)).toBe(code);
    expect(readSessionStartupFailurePreview(code)).toBeTruthy();
    expect(readSessionPreparationFailureCode(`${code}: private detail`)).toBeNull();
  });
  it('retains closed failure evidence while refusing provider prose in the cause', () => {
    const failureCause = { phase: 'turn', failureReason: 'authentication_required', httpStatus: 401 };
    const issue = { v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1,
      code: 'provider_endpoint_auth_required', source: 'auth_error', agentId: 'codex', failureCause };
    expect(sanitizeSessionRuntimeIssueV1(issue)).toMatchObject({ failureCause });
    expect(sanitizeSessionRuntimeIssueV1({ ...issue, failureCause: { ...failureCause, message: 'PRIVATE_PROVIDER' } })).toBeNull();
    expect(sanitizeSessionRuntimeIssueV1({ ...issue, failureCause: { ...failureCause, failureReason: 'PRIVATE_PROVIDER' } })).toBeNull();
    expect(sanitizeSessionRuntimeIssueV1({ ...issue, failureCause: { ...failureCause, code: 'PRIVATE provider prose' } })).toBeNull();
    expect(sanitizeSessionRuntimeIssueV1({ ...issue, failureCause: undefined })).not.toBeNull();
    const authentication = { phase: 'authentication', failureReason: 'unclassified_provider_error', reason: 'refresh_bridge_unavailable' };
    expect(sanitizeSessionRuntimeIssueV1({ ...issue, failureCause: authentication })).toMatchObject({ failureCause: authentication });
    expect(sanitizeSessionRuntimeIssueV1({ ...issue, failureCause: { ...authentication, reason: 'PRIVATE_PROVIDER' } })).toBeNull();
    const preparationCause = { code: 'ENOENT', stage: 'registry_acquisition' };
    const preparation = { phase: 'client_start', failureReason: 'unclassified_provider_error', preparationCause };
    expect(sanitizeSessionRuntimeIssueV1({ ...issue, failureCause: preparation })).toMatchObject({ failureCause: preparation });
    const sourcePreparation = { ...preparation, preparationCause: { ...preparationCause, code: 'repository-not-found' } };
    expect(sanitizeSessionRuntimeIssueV1({ ...issue, failureCause: sourcePreparation })).toMatchObject({ failureCause: sourcePreparation });
    for (const invalid of [
      { ...preparationCause, stage: 'PRIVATE_PROVIDER' },
      { ...preparationCause, code: 'PRIVATE provider prose' },
      { ...preparationCause, message: 'PRIVATE_PROVIDER' },
    ]) {
      expect(sanitizeSessionRuntimeIssueV1({ ...issue, failureCause: { ...preparation, preparationCause: invalid } })).toBeNull();
    }
  });

  it('does not offer Agent sign-in for a Provider endpoint credential failure', () => {
    const issue = SessionRuntimeIssueV1Schema.parse({ v: 1, scope: 'primary_session', status: 'failed',
      code: 'invalid_api_key', source: 'auth_error', occurredAt: 1, agentId: 'muse',
      failureCause: { phase: 'authentication', failureReason: 'authentication_required', providerErrorCode: 'invalid_api_key', httpStatus: 401 } });
    expect(resolveSessionRuntimeIssueSignInRecovery(issue, 'machine')).toBeNull();
  });

  it.each(['provider_endpoint_auth_required', 'codex_refresh_free_auth_unsupported'])(
    'targets the failing native Agent on the same machine for %s, including normalized predecessor issues', (code) => {
      const issue = SessionRuntimeIssueV1Schema.parse({ v: 1, scope: 'primary_session', status: 'failed',
        code, source: 'auth_error', occurredAt: 1, provider: 'codex' });
      expect(resolveSessionRuntimeIssueSignInRecovery(issue, 'machine')).toEqual({ kind: 'agent_sign_in', machineId: 'machine', agentId: 'codex' });
      expect(resolveSessionRuntimeIssueSignInRecovery({ ...issue, source: 'usage_limit' }, 'machine')).toBeNull();
      expect(resolveSessionRuntimeIssueSignInRecovery(issue, null)).toBeNull();
      expect(resolveSessionRuntimeIssueSignInRecovery({ ...issue, agentId: undefined }, 'machine')).toBeNull();
    },
  );
});

describe('SessionRuntimeUsageLimitDetailsV1Schema', () => {
  const baseDetails = {
    v: 1,
    resetAtMs: 1_000,
    retryAfterMs: 500,
    quotaScope: 'account',
    recoverability: 'wait',
  } as const;

  it('requires a URL for open_url actions', () => {
    expect(() => SessionRuntimeUsageLimitDetailsV1Schema.parse({
      ...baseDetails,
      action: {
        kind: 'open_url',
        labelKey: 'provider_usage_settings',
      },
    })).toThrow();

    expect(SessionRuntimeUsageLimitDetailsV1Schema.parse({
      ...baseDetails,
      action: {
        kind: 'open_url',
        labelKey: 'provider_usage_settings',
        url: 'https://example.com/usage',
      },
    }).action).toEqual({
      kind: 'open_url',
      labelKey: 'provider_usage_settings',
      url: 'https://example.com/usage',
    });
  });

  it('keeps settings and none actions minimal', () => {
    expect(SessionRuntimeUsageLimitDetailsV1Schema.parse({
      ...baseDetails,
      action: {
        kind: 'settings',
      },
    }).action).toEqual({
      kind: 'settings',
    });
    expect(SessionRuntimeUsageLimitDetailsV1Schema.parse({
      ...baseDetails,
      action: {
        kind: 'none',
      },
    }).action).toEqual({
      kind: 'none',
    });

    expect(() => SessionRuntimeUsageLimitDetailsV1Schema.parse({
      ...baseDetails,
      action: {
        kind: 'settings',
        url: 'https://example.com/usage',
      },
    })).toThrow();
    expect(() => SessionRuntimeUsageLimitDetailsV1Schema.parse({
      ...baseDetails,
      action: {
        kind: 'none',
        labelKey: 'provider_usage_settings',
      },
    })).toThrow();
  });

  it('parses normalized limit category and effective meter recovery fields', () => {
    const parsed = SessionRuntimeUsageLimitDetailsV1Schema.parse({
      ...baseDetails,
      limitCategory: 'usage_limit',
      quotaSnapshotRef: {
        serviceId: 'openai-codex',
        profileId: 'work',
        groupId: 'codex-main',
        fetchedAtMs: 2_000,
      },
      effectiveMeterId: 'weekly',
      effectiveRemainingPct: 7,
      allWindows: [
        {
          meterId: 'daily',
          scope: 'daily',
          remainingPct: 42,
          resetAtMs: 3_000,
          status: 'ok',
        },
        {
          meterId: 'weekly',
          scope: 'weekly',
          remainingPct: 7,
          resetAtMs: 4_000,
          status: 'ok',
        },
      ],
      recoveryDecision: 'switching',
    });

    expect(parsed.limitCategory).toBe('usage_limit');
    expect(parsed.effectiveMeterId).toBe('weekly');
    expect(parsed.effectiveRemainingPct).toBe(7);
    expect(parsed.allWindows).toHaveLength(2);
    expect(parsed.recoveryDecision).toBe('switching');
  });

  it('parses temporary provider throttle details outside usage-limit details', () => {
    const throttle = SessionRuntimeTemporaryThrottleDetailsV1Schema.parse({
      v: 1,
      retryAfterMs: 30_000,
      recoverability: 'retry',
    });

    expect(throttle).toEqual({
      v: 1,
      retryAfterMs: 30_000,
      recoverability: 'retry',
    });
    expect(SessionRuntimeIssueV1Schema.parse({
      v: 1,
      scope: 'primary_session',
      status: 'failed',
      code: 'provider_temporary_throttle',
      source: 'agent_status_error',
      occurredAt: 1_000,
      provider: 'codex',
      sanitizedPreview: 'Provider is temporarily limiting requests',
      temporaryThrottle: throttle,
    })).toMatchObject({
      source: 'agent_status_error',
      temporaryThrottle: throttle,
    });
  });
});

describe('SessionRuntimeIssueV1Schema', () => {
  it('normalizes persisted AGY account and quota references while retaining generic recovery details', () => {
    const issue = SessionRuntimeIssueV1Schema.parse({
      v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit',
      occurredAt: 1000, sanitizedPreview: 'Selected account reached its quota',
      usageLimit: {
        v: 1, resetAtMs: 9000, retryAfterMs: 8000, quotaScope: 'account', recoverability: 'switch_account',
        connectedService: { serviceId: 'antigravity', profileId: 'selected-account', groupId: 'account-pool', groupExhausted: true },
        quotaSnapshotRef: { serviceId: 'antigravity', profileId: 'selected-account', groupId: 'account-pool', fetchedAtMs: 1200 },
        effectiveMeterId: 'model-window', effectiveRemainingPct: 0, recoveryDecision: 'switching',
      },
    });
    const qualifiedServiceKey = 'happier.agent.antigravity/antigravity-account';
    expect(issue).toMatchObject({ status: 'failed', occurredAt: 1000, sanitizedPreview: 'Selected account reached its quota',
      usageLimit: {
        resetAtMs: 9000, retryAfterMs: 8000, quotaScope: 'account', recoverability: 'switch_account',
        connectedService: { serviceId: qualifiedServiceKey, profileId: 'selected-account', groupId: 'account-pool', groupExhausted: true },
        quotaSnapshotRef: { serviceId: qualifiedServiceKey, profileId: 'selected-account', groupId: 'account-pool', fetchedAtMs: 1200 },
        effectiveMeterId: 'model-window', effectiveRemainingPct: 0, recoveryDecision: 'switching',
      },
    });
  });

  it('accepts dependency failure runtime issues', () => {
    const parsed = SessionRuntimeIssueV1Schema.safeParse({
      v: 1,
      scope: 'primary_session',
      status: 'failed',
      code: 'dependency_failure',
      source: 'dependency_failure',
      occurredAt: 1,
      sanitizedPreview: 'Provider dependency failed',
    });

    expect(parsed.success).toBe(true);
  });

  it('accepts temporary throttle details separately from usage limits', () => {
    const parsed = SessionRuntimeIssueV1Schema.safeParse({
      v: 1,
      scope: 'primary_session',
      status: 'failed',
      code: 'provider_temporary_throttle',
      source: 'agent_status_error',
      occurredAt: 1,
      sanitizedPreview: 'Provider is temporarily limiting requests',
      temporaryThrottle: {
        v: 1,
        retryAfterMs: 12_000,
        recoverability: 'retry',
      },
    });

    expect(parsed.success).toBe(true);
    if (!parsed.success) throw new Error('Expected runtime issue to parse');
    expect(parsed.data.temporaryThrottle).toEqual({
      v: 1,
      retryAfterMs: 12_000,
      recoverability: 'retry',
    });
  });

  it('accepts persisted temporary throttle recoverability values written by dev and remote-dev', () => {
    for (const recoverability of ['manual', 'wait'] as const) {
      const parsed = SessionRuntimeIssueV1Schema.safeParse({
        v: 1,
        scope: 'primary_session',
        status: 'failed',
        code: 'provider_temporary_throttle',
        source: 'agent_status_error',
        occurredAt: 1,
        temporaryThrottle: {
          v: 1,
          retryAfterMs: null,
          recoverability,
        },
      });

      expect(parsed.success).toBe(true);
      if (!parsed.success) throw new Error(`Expected ${recoverability} throttle issue to parse`);
      expect(parsed.data.temporaryThrottle?.recoverability).toBe(recoverability);
    }
  });

  it('accepts provider process exits after connected-service switches', () => {
    const parsed = SessionRuntimeIssueV1Schema.safeParse({
      v: 1,
      scope: 'primary_session',
      status: 'failed',
      code: 'agent_process_exit_after_switch',
      source: 'agent_process_exit_after_switch',
      occurredAt: 1_000,
      provider: 'pi',
      sanitizedPreview: 'Provider process exited after connected-service switch',
      agentProcessExitAfterSwitch: {
        exitCode: 1,
        signal: null,
        lastStderrLine: 'session file missing',
        vendorResumeId: 'resume_123',
        materializationRoot: '/tmp/happier/pi-home',
        effectiveStateMode: 'isolated',
      },
    });

    expect(parsed.success).toBe(true);
    if (!parsed.success) throw new Error('Expected provider process-exit-after-switch issue to parse');
    expect(parsed.data).toMatchObject({
      source: 'agent_process_exit_after_switch',
      agentProcessExitAfterSwitch: {
        exitCode: 1,
        signal: null,
        lastStderrLine: 'session file missing',
        vendorResumeId: 'resume_123',
        materializationRoot: '/tmp/happier/pi-home',
        effectiveStateMode: 'isolated',
      },
    });
  });

  it('normalizes deployed provider-vocabulary runtime issues', () => {
    const parsed = SessionRuntimeIssueV1Schema.parse({
      v: 1,
      scope: 'primary_session',
      status: 'failed',
      code: 'provider_process_exit_after_switch',
      source: 'provider_process_exit_after_switch',
      occurredAt: 1_000,
      provider: 'pi',
      providerTurnId: 'turn-1',
      providerProcessExitAfterSwitch: {
        exitCode: 1,
        signal: null,
        lastStderrLine: 'session file missing',
        vendorResumeId: 'resume_123',
        materializationRoot: '/tmp/happier/pi-home',
        effectiveStateMode: 'isolated',
      },
    });

    expect(parsed).toMatchObject({
      code: 'agent_process_exit_after_switch',
      source: 'agent_process_exit_after_switch',
      agentId: 'pi',
      agentTurnId: 'turn-1',
      agentProcessExitAfterSwitch: {
        exitCode: 1,
        vendorResumeId: 'resume_123',
      },
    });
    expect(parsed).not.toHaveProperty('provider');
    expect(parsed).not.toHaveProperty('providerTurnId');
    expect(parsed).not.toHaveProperty('providerProcessExitAfterSwitch');
  });
});

describe('sanitizeSessionRuntimeIssueV1', () => {
  it('drops unsafe usage-limit provider strings and action URLs', () => {
    const sanitized = sanitizeSessionRuntimeIssueV1({
      v: 1,
      scope: 'primary_session',
      status: 'failed',
      code: 'usage_limit',
      source: 'usage_limit',
      occurredAt: 1_000,
      provider: 'codex',
      sanitizedPreview: 'Usage limit reached',
      usageLimit: {
        v: 1,
        resetAtMs: null,
        retryAfterMs: null,
        quotaScope: 'account',
        recoverability: 'wait',
        providerLimitId: 'Bearer secret-provider-limit-token',
        planType: 'enterprise secret plan',
        action: {
          kind: 'open_url',
          url: 'https://provider.example/usage?access_token=secret#fragment',
        },
      },
    });

    expect(sanitized?.usageLimit).toMatchObject({
      v: 1,
      resetAtMs: null,
      retryAfterMs: null,
      quotaScope: 'account',
      recoverability: 'wait',
    });
    expect(sanitized?.usageLimit).not.toHaveProperty('providerLimitId');
    expect(sanitized?.usageLimit?.planType).toBeNull();
    expect(sanitized?.usageLimit).not.toHaveProperty('action');
  });

  it('preserves safe usage-limit provider strings and action URLs', () => {
    const sanitized = sanitizeSessionRuntimeIssueV1({
      v: 1,
      scope: 'primary_session',
      status: 'failed',
      code: 'usage_limit',
      source: 'usage_limit',
      occurredAt: 1_000,
      provider: 'codex',
      sanitizedPreview: 'Usage limit reached',
      usageLimit: {
        v: 1,
        resetAtMs: null,
        retryAfterMs: null,
        quotaScope: 'account',
        recoverability: 'wait',
        providerLimitId: 'weekly',
        planType: 'team',
        action: {
          kind: 'open_url',
          url: 'https://provider.example/usage',
        },
      },
    });

    expect(sanitized?.usageLimit).toMatchObject({
      providerLimitId: 'weekly',
      planType: 'team',
      action: {
        kind: 'open_url',
        url: 'https://provider.example/usage',
      },
    });
  });
});
