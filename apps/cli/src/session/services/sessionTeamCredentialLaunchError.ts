import { DIRECT_SHARED_SIGN_IN_ACCESS_REMOVED_V1, DIRECT_SHARED_SIGN_IN_WAIT_CODES_V1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { describeDirectSharedSignInRefusal, describeTeamCredentialBindingRejection } from '@/cli/commands/session/shared/teamCredentialRefusalText';
import type { TeamCredentialResourceReadinessV1 } from '@happier-dev/protocol/teams/credentials/resourceReadinessV1';
import { ProviderBrokerAdmissionFailureCodeV1Schema } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { TeamCredentialBrokerApplicationFailureCodeV1Schema, type TeamCredentialBrokerApplicationFailureCodeV1 } from '@happier-dev/protocol/teams/credentials/externalProviderApiV1';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES, ConnectedServiceUxDiagnosticCodeV1Schema, type ConnectedServiceUxDiagnosticCodeV1 } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { projectSessionRuntimeFailureCause, readSessionPreparationFailureCode, SESSION_PREPARATION_FAILURE_PREVIEWS, type SessionPreparationFailureCode, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { describeProviderRefusalV1 } from '@happier-dev/protocol/providers/refusalTextV1';
import { isActionOutcomeUnknownErrorCodeV1, UNEXPECTED_ACTION_FAILURE_CODES_V1 } from '@happier-dev/protocol/actions/actionExecutionResult';

export type TeamCredentialLaunchFailureCode = TeamCredentialBrokerApplicationFailureCodeV1
  | ConnectedServiceUxDiagnosticCodeV1 | SessionPreparationFailureCode | typeof DIRECT_SHARED_SIGN_IN_WAIT_CODES_V1.preparing;

/** Owner-local diagnostic locations; never launch options or provider content. */
export type TeamCredentialLaunchFailurePhase = 'binding' | 'agent_requirements' | 'teams_catalog'
  | 'resource_catalog' | 'catalog_revision' | 'connected_services' | 'agent_target'
  | 'resource_selection' | 'purpose_binding' | 'model_source' | 'model_selection' | 'model_catalog' | 'readiness' | 'consumer_endpoint';

function readCode(value: unknown): TeamCredentialLaunchFailureCode | null {
  if (typeof value !== 'string') return null;
  if (value === DIRECT_SHARED_SIGN_IN_WAIT_CODES_V1.preparing) return value;
  if (isActionOutcomeUnknownErrorCodeV1(value)) return UNEXPECTED_ACTION_FAILURE_CODES_V1[1];
  const broker = TeamCredentialBrokerApplicationFailureCodeV1Schema.safeParse(value);
  if (broker.success) return broker.data;
  const connected = ConnectedServiceUxDiagnosticCodeV1Schema.safeParse(value);
  return connected.success ? connected.data : readSessionPreparationFailureCode(value);
}

/** Read closed codes from the existing Action, broker and thrown-error envelopes. */
export function readTeamCredentialLaunchFailureCode(value: unknown): TeamCredentialLaunchFailureCode | null {
  if (!value || typeof value !== 'object') return readCode(value);
  for (const key of ['code', 'errorCode', 'reasonCode', 'reason'] as const) {
    const code = readCode(Reflect.get(value, key));
    if (code) return code;
  }
  const error = Reflect.get(value, 'error');
  if (typeof error === 'string') return readCode(error);
  if (error && typeof error === 'object') {
    return readCode(Reflect.get(error, 'code')) ?? readCode(Reflect.get(error, 'reasonCode'));
  }
  return null;
}

/** The Session runtime and Action carriers share the closed Team credential refusal. */
export function createTeamCredentialLaunchFailureCause(code: TeamCredentialLaunchFailureCode, phase: TeamCredentialLaunchFailurePhase,
  readinessReason?: Extract<TeamCredentialResourceReadinessV1, { kind: 'broker_unavailable' }>['reason']) {
  return { code, phase: 'authentication', failureReason: 'unknown',
    actionCause: { phase: `providers.team_credential.${phase}`, errorClass: 'Error', errorCode: code, httpStatus: null,
      ...(readinessReason ? { nativeErrorReason: readinessReason } : {}) },
  } satisfies NonNullable<SessionRuntimeIssueV1['failureCause']>;
}

export class SessionTeamCredentialLaunchUnavailableError extends Error {
  readonly details?: Readonly<{ v: 1; source: 'team_credential' }>;
  readonly failureCause: NonNullable<SessionRuntimeIssueV1['failureCause']>;

  // Binding/open guards without a lower-level reason retain the established selection code.
  // Launch and catalog decisions always supply their exact code and phase.
  constructor(readonly code: TeamCredentialLaunchFailureCode = 'team_credential_provider_selection_not_current',
    readonly phase: TeamCredentialLaunchFailurePhase = 'binding', cause?: unknown,
    /** The sentence of a caller that knows more than the code, such as the connection's name. */ message?: string) {
    super(message ?? describeDirectSharedSignInRefusal(code) ?? (code === 'broker_unavailable'
      ? SESSION_PREPARATION_FAILURE_PREVIEWS.broker_unavailable
      : code === CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired
      ? describeTeamCredentialBindingRejection(code)
      : code === 'provider_catalog_unavailable' && phase !== 'resource_catalog'
      ? 'Couldn’t list models on this machine.'
      : code === 'provider_secret_unavailable' || code === 'provider_secret_missing'
        || code === 'share_again_required' || code === 'share_record_unavailable'
        || code === 'provider_model_not_found'
      ? describeProviderRefusalV1(createProviderErrorV1(code))
      : `The Team credential could not be used (${code}). Choose an available credential for this Session.`));
    // The runner may fail before its webhook. Its existing stderr cause record
    // must retain this closed refusal independently of the process exit code.
    const refusal = createTeamCredentialLaunchFailureCause(code, phase);
    this.failureCause = { ...refusal,
      ...projectSessionRuntimeFailureCause(cause, 'authentication', refusal.actionCause.phase) };
    if (ProviderBrokerAdmissionFailureCodeV1Schema.safeParse(code).success) {
      this.details = { v: 1, source: 'team_credential' };
    }
  }
}

export function projectTeamCredentialLaunchFailure(error: unknown, phase: TeamCredentialLaunchFailurePhase,
  fallback: TeamCredentialLaunchFailureCode): SessionTeamCredentialLaunchUnavailableError {
  if (error instanceof Error && error.name === 'AbortError') throw error;
  return error instanceof SessionTeamCredentialLaunchUnavailableError ? error
    : new SessionTeamCredentialLaunchUnavailableError(readTeamCredentialLaunchFailureCode(error) ?? fallback, phase, error);
}

/** A Direct grant was explicitly withdrawn before this input could have an effect. */
export function createDirectCredentialWithdrawalError(scope: 'team' | 'personal') {
  const code = 'session_team_credential_binding_rejected';
  const failureCause = {
    code, phase: 'turn_start', failureReason: 'permission_denied', providerErrorCode: 'access_removed', retryable: false,
    actionCause: { phase: 'providers.team_credential.direct', errorClass: 'Error', errorCode: 'access_removed',
      httpStatus: null, nativeErrorReason: scope },
  } satisfies NonNullable<SessionRuntimeIssueV1['failureCause']>;
  return Object.assign(new Error(describeDirectSharedSignInRefusal(DIRECT_SHARED_SIGN_IN_ACCESS_REMOVED_V1)), {
    code, failureCause, details: { v: 1 as const, source: 'team_credential' as const },
  });
}
