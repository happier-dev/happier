import { describe, expect, it } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';

import {
  SPAWN_SESSION_ERROR_CODES,
  isConnectedServiceUxDiagnosticSpawnErrorDetail,
} from '@happier-dev/protocol';

import {
  buildConnectedServiceCredentialSpawnErrorResult,
  buildConnectedServiceCredentialRefreshSpawnErrorResult,
  buildConnectedServiceMaterializationSpawnErrorResult,
  readConnectedServiceSpawnFailureLogFields,
} from './buildConnectedServiceDiagnosticSpawnErrorResult';
import { ConnectedServiceCredentialResolutionError } from '@/cloud/connectedServices/resolveConnectedServiceCredentials';
import { ConnectedServiceSpawnModelUnavailableError } from '../resolveConnectedServiceAuthForSpawn';

describe('buildConnectedServiceCredentialRefreshSpawnErrorResult', () => {
  it('SB1 retains canonical cause fields instead of rebuilding a four-field subset', () => {
    const failureCause = { code: 'credential_unavailable', phase: 'authentication', failureReason: 'authentication_required', retryable: false, httpStatus: 401 } as const;
    const result = buildConnectedServiceCredentialSpawnErrorResult({ agentId: 'pi', error: new PluginError({ code: 'credential_unavailable', retryable: false, details: { failureCause } }) });
    expect(result?.errorDetail).toMatchObject({ failureCause });
  });
  it('names the declared required kind in the presented incompatible-account refusal', () => {
    const result = buildConnectedServiceCredentialSpawnErrorResult({ agentId: 'pi',
      error: new PluginError({ code: 'provider_incompatible_with_agent', retryable: false,
        details: { requiredCredentialKinds: ['token'], failureCause: {
          code: 'provider_incompatible_with_agent', phase: 'authentication',
          failureReason: 'permission_denied', retryable: false,
        } },
      }),
    });
    expect(result?.errorDetail).toMatchObject({ kind: 'launch_error',
      message: expect.stringMatching(/API key/i) });
  });
  it.each(['credential_unavailable', 'provider_incompatible_with_agent'] as const)(
    'preserves typed Connected Account launch refusal %s without private provider text', (code) => {
      const failureCause = { code, phase: 'authentication',
        failureReason: code === 'credential_unavailable' ? 'authentication_required' : 'permission_denied',
        retryable: false } as const;
      const result = buildConnectedServiceCredentialSpawnErrorResult({ agentId: 'pi',
        error: new PluginError({ code, message: 'private provider text', retryable: false,
          details: { failureCause, privateCredential: 'must-not-leak' } }),
      });
      expect(result).toMatchObject({ type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        errorDetail: { kind: 'launch_error', code, message: expect.any(String), failureCause },
      });
      expect(JSON.stringify(result)).not.toContain('private provider text');
      expect(JSON.stringify(result)).not.toContain('must-not-leak');
    },
  );

  it('preserves a declared launch refusal with a canonical credential cause without exposing plugin details', () => {
    const code = 'github_cli_team_brokered_unavailable';
    const failureCause = { code: 'credential_unavailable', phase: 'authentication',
      failureReason: 'authentication_required', retryable: false } as const;
    const result = buildConnectedServiceCredentialSpawnErrorResult({ agentId: 'pi',
      error: new PluginError({ code, message: 'private provider text', retryable: false,
        details: { failureCause, privateCredential: 'must-not-leak' } }),
    });
    expect(result).toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorDetail: { kind: 'launch_error', code, message: expect.any(String), failureCause } });
    expect(JSON.stringify(result)).not.toContain('private provider text');
    expect(JSON.stringify(result)).not.toContain('must-not-leak');
    expect(buildConnectedServiceCredentialSpawnErrorResult({ agentId: 'pi', error: new PluginError({
      code: 'unclassified_plugin_error', message: 'private provider text', retryable: false,
    }) })).toBeNull();
  });

  it('retains the connected group’s model refusal without exposing the private model identifier', () => {
    const modelId = 'private-model-route';
    const error = new ConnectedServiceSpawnModelUnavailableError(modelId);
    const result = buildConnectedServiceCredentialSpawnErrorResult({ agentId: 'codex', error });
    expect(result?.errorDetail).toMatchObject({ kind: 'launch_error', code: error.code });
    expect(JSON.stringify(result)).not.toContain(modelId);
  });

  it('normalizes historical materialization failures to generic reconnect diagnostics on spawn failure', () => {
    const result = buildConnectedServiceMaterializationSpawnErrorResult({
      agentId: 'claude',
      diagnostics: [{
        code: 'claude_subscription_missing_claude_code_scope',
        providerId: 'claude',
        serviceId: 'claude-subscription',
        severity: 'blocking',
        reason: 'missing_required_scope',
        entryName: 'user:sessions:claude_code',
      }],
    });

    expect(result).toMatchObject({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorMessage: 'connected_service_credential_scope_missing',
    });
    expect(isConnectedServiceUxDiagnosticSpawnErrorDetail(result.errorDetail)).toBe(true);
    if (!isConnectedServiceUxDiagnosticSpawnErrorDetail(result.errorDetail)) {
      throw new Error('expected connected-service diagnostic spawn detail');
    }
    expect(result.errorDetail.uxDiagnostic).toMatchObject({
      code: 'connected_service_credential_scope_missing',
      failurePhase: 'materialization',
      source: 'spawn_resume',
      agentId: 'claude',
      serviceId: 'happier.agent.claude/claude-subscription',
      retryable: false,
      suggestedActions: ['reconnect_profile', 'open_connected_accounts'],
      diagnostics: {
        reason: 'missing_required_scope',
        materializationCode: 'claude_subscription_missing_claude_code_scope',
        entryName: 'user:sessions:claude_code',
      },
    });
  });

  it('builds a reconnect-required spawn diagnostic without leaking raw credential material', () => {
    const result = buildConnectedServiceCredentialRefreshSpawnErrorResult({
      agentId: 'claude',
      error: Object.assign(new Error('raw refresh token should not be copied'), {
        name: 'ConnectedServiceSpawnCredentialRefreshError',
        kind: 'reconnect_required',
        serviceId: 'claude-subscription',
        profileId: 'batiplus',
        diagnostic: {
          serviceId: 'claude-subscription',
          profileId: 'batiplus',
          reason: 'spawn_preflight',
          status: 'refresh_failed',
          category: 'invalid_grant',
          refreshToken: 'must-not-leak',
        },
      }),
    });

    expect(result).not.toBeNull();
    if (!result) {
      throw new Error('expected reconnect-required spawn diagnostic');
    }

    expect(result).toMatchObject({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorMessage: 'connected_service_credential_reconnect_required',
    });
    expect(isConnectedServiceUxDiagnosticSpawnErrorDetail(result.errorDetail)).toBe(true);
    if (!isConnectedServiceUxDiagnosticSpawnErrorDetail(result.errorDetail)) {
      throw new Error('expected connected-service diagnostic spawn detail');
    }
    expect(result.errorDetail.uxDiagnostic).toMatchObject({
      code: 'connected_service_credential_reconnect_required',
      failurePhase: 'materialization',
      source: 'spawn_resume',
      serviceId: 'happier.agent.claude/claude-subscription',
      agentId: 'claude',
      profileId: 'batiplus',
      retryable: false,
      suggestedActions: ['reconnect_profile', 'open_connected_accounts'],
      diagnostics: {
        reason: 'spawn_preflight',
        refreshStatus: 'refresh_failed',
        refreshCategory: 'invalid_grant',
      },
    });
    expect(result.errorDetail.uxDiagnostic.diagnostics).not.toHaveProperty('reconnectCause');
    expect(JSON.stringify(result)).not.toContain('must-not-leak');
  });

  it('builds a retryable transient-refresh diagnostic with only sanitized classification facts', () => {
    const rawProviderText = 'provider response token=must-not-leak';
    const result = buildConnectedServiceCredentialRefreshSpawnErrorResult({
      agentId: 'codex',
      error: Object.assign(new Error(rawProviderText), {
        name: 'ConnectedServiceSpawnCredentialRefreshError',
        kind: 'transient_refresh_failed',
        serviceId: 'openai-codex',
        profileId: 'voice-profile',
        diagnostic: {
          serviceId: 'openai-codex',
          profileId: 'voice-profile',
          reason: 'spawn_preflight',
          status: 'refresh_failed',
          category: 'network_error',
          providerErrorCode: rawProviderText,
          refreshToken: 'must-not-leak',
        },
      }),
    });

    expect(result).not.toBeNull();
    if (!result) throw new Error('expected transient-refresh spawn diagnostic');
    expect(result).toMatchObject({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorMessage: 'connected_service_credential_refresh_unavailable',
    });
    expect(isConnectedServiceUxDiagnosticSpawnErrorDetail(result.errorDetail)).toBe(true);
    if (!isConnectedServiceUxDiagnosticSpawnErrorDetail(result.errorDetail)) {
      throw new Error('expected connected-service diagnostic spawn detail');
    }
    expect(result.errorDetail.uxDiagnostic).toEqual({
      code: 'connected_service_credential_refresh_unavailable',
      failurePhase: 'materialization',
      source: 'spawn_resume',
      serviceId: 'happier.agent.codex/openai-codex',
      agentId: 'codex',
      profileId: 'voice-profile',
      retryable: true,
      suggestedActions: ['retry', 'open_connected_accounts'],
      diagnostics: {
        reason: 'spawn_preflight',
        status: 'refresh_failed',
        category: 'network_error',
      },
    });
    expect(JSON.stringify(result)).not.toContain(rawProviderText);
    expect(JSON.stringify(result)).not.toContain('must-not-leak');
  });

  it('keeps refresh-lease contention retryable without inventing a failure category', () => {
    const result = buildConnectedServiceCredentialRefreshSpawnErrorResult({
      agentId: 'codex',
      error: Object.assign(new Error('lease was held elsewhere'), {
        name: 'ConnectedServiceSpawnCredentialRefreshError',
        kind: 'transient_refresh_failed',
        diagnostic: {
          serviceId: 'openai-codex',
          profileId: 'voice-profile',
          reason: 'spawn_preflight',
          status: 'lease_not_acquired',
        },
      }),
    });

    expect(result).not.toBeNull();
    if (!result || !isConnectedServiceUxDiagnosticSpawnErrorDetail(result.errorDetail)) {
      throw new Error('expected refresh-lease diagnostic spawn detail');
    }
    expect(result.errorDetail.uxDiagnostic).toMatchObject({
      code: 'connected_service_credential_refresh_unavailable',
      retryable: true,
      suggestedActions: ['retry', 'open_connected_accounts'],
      diagnostics: {
        reason: 'spawn_preflight',
        status: 'lease_not_acquired',
        category: null,
      },
    });
  });

  it('maps profile action required spawn failures to the same reconnect diagnostic', () => {
    const result = buildConnectedServiceCredentialRefreshSpawnErrorResult({
      agentId: 'claude',
      error: Object.assign(new Error('profile needs reconnect'), {
        name: 'ConnectedServiceSpawnProfileActionRequiredError',
        kind: 'profile_action_required',
        action: 'reconnect_connected_service_profile',
        serviceId: 'claude-subscription',
        profileId: 'batiplus',
        status: 'needs_reauth',
      }),
    });

    expect(result).not.toBeNull();
    if (!result) {
      throw new Error('expected profile-action-required spawn diagnostic');
    }
    expect(result).toMatchObject({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorMessage: 'connected_service_credential_reconnect_required',
    });
    expect(isConnectedServiceUxDiagnosticSpawnErrorDetail(result.errorDetail)).toBe(true);
    if (!isConnectedServiceUxDiagnosticSpawnErrorDetail(result.errorDetail)) {
      throw new Error('expected connected-service diagnostic spawn detail');
    }
    expect(result.errorDetail.uxDiagnostic).toMatchObject({
      code: 'connected_service_credential_reconnect_required',
      source: 'spawn_resume',
      serviceId: 'happier.agent.claude/claude-subscription',
      profileId: 'batiplus',
      diagnostics: {
        reason: 'profile_action_required',
        refreshStatus: 'needs_reauth',
        reconnectCause: 'listed_needs_reauth',
      },
    });
  });

  it('maps unusable connected-service credentials to the reconnect-required spawn diagnostic', () => {
    const result = buildConnectedServiceCredentialSpawnErrorResult({
      agentId: 'claude',
      error: new ConnectedServiceCredentialResolutionError({
        serviceId: 'claude-subscription',
        profileId: 'batiplus',
      }, 'present_but_unusable'),
    });

    expect(result).not.toBeNull();
    if (!result) {
      throw new Error('expected missing-credential spawn diagnostic');
    }
    expect(result).toMatchObject({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorMessage: 'connected_service_credential_reconnect_required',
    });
    expect(isConnectedServiceUxDiagnosticSpawnErrorDetail(result.errorDetail)).toBe(true);
    if (!isConnectedServiceUxDiagnosticSpawnErrorDetail(result.errorDetail)) {
      throw new Error('expected connected-service diagnostic spawn detail');
    }
    expect(result.errorDetail.uxDiagnostic).toMatchObject({
      code: 'connected_service_credential_reconnect_required',
      failurePhase: 'materialization',
      source: 'spawn_resume',
      serviceId: 'happier.agent.claude/claude-subscription',
      profileId: 'batiplus',
      retryable: false,
      suggestedActions: ['reconnect_profile', 'open_connected_accounts'],
      diagnostics: {
        reason: 'missing_credential',
        reconnectCause: 'credential_missing',
      },
    });
  });
});

describe('readConnectedServiceSpawnFailureLogFields', () => {
  it('names the service, profile and reason that failed the credential preflight', () => {
    // The daemon used to log only the generic reconnect-required code, so a spawn refused for one
    // of several connected accounts could not be traced back to the account that caused it.
    const result = buildConnectedServiceCredentialRefreshSpawnErrorResult({
      agentId: 'claude',
      error: {
        name: 'ConnectedServiceSpawnCredentialRefreshError',
        kind: 'reconnect_required',
        serviceId: 'claude-subscription',
        profileId: 'Claude2',
        diagnostic: { reason: 'spawn_preflight', status: 'refresh_failed', category: 'invalid_grant' },
      },
    });
    if (!result) throw new Error('expected a spawn error result');

    expect(readConnectedServiceSpawnFailureLogFields(result)).toEqual({
      serviceId: 'happier.agent.claude/claude-subscription',
      profileId: 'Claude2',
      reason: 'spawn_preflight',
      refreshStatus: 'refresh_failed',
      refreshCategory: 'invalid_grant',
    });
  });

  it('returns nothing for an error that carries no connected-service diagnostic', () => {
    expect(readConnectedServiceSpawnFailureLogFields({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorMessage: 'something else',
    })).toEqual({});
  });
});
