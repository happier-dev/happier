import { projectSpawnValidationFailure } from '@/session/shared/spawnSessionContract';
import { ConnectedAccountOwnMachineRequiredError } from '../connectedAccountMachinePlacement';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { BrokerConnectedAccountCredentialDeliveryError } from '@happier-dev/cli-common/connectedAccounts';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { formatAgentLikeIdForDisplay } from '@happier-dev/agents/presentation';
import { readSessionStartupFailurePreview, readSessionRuntimeFailureCause, SessionRuntimeTeamCredentialDenialDetailsV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES, ConnectedServiceCredentialReconnectCauseV1Schema, ConnectedServiceUxDiagnosticCodeV1Schema } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { isConnectedServiceUxDiagnosticSpawnErrorDetail, SPAWN_SESSION_ERROR_CODES, SPAWN_SESSION_ERROR_DETAIL_KINDS } from '@happier-dev/protocol/spawnSession';
import type { ConnectedServiceUxDiagnosticV1, SpawnSessionResult } from '@happier-dev/protocol';

import type { CatalogAgentId } from '@/agent/catalog/ids';
import type { ConnectedServicesMaterializationDiagnostic } from '../materialization/materializer';
import {
  sanitizeConnectedServiceDiagnosticString,
} from '../runtimeAuth/sanitizeConnectedServiceDiagnosticString';
import { buildConnectedServiceUxDiagnostic } from './connectedServiceUxDiagnostics';

export const CONNECTED_SERVICE_PROFILE_MISSING_CODE = 'connected_service_profile_missing';

type ConnectedServiceCredentialRefreshSpawnError = Readonly<{
  name?: unknown;
  kind?: unknown;
  action?: unknown;
  status?: unknown;
  serviceId?: unknown;
  profileId?: unknown;
  diagnostic?: unknown;
  reason?: unknown;
  reconnectCause?: unknown;
}>;

type ConnectedServiceCredentialMissingSpawnError = Readonly<{
  name?: unknown;
  kind?: unknown;
  serviceId?: unknown;
  profileId?: unknown;
}>;

function readRecord(value: unknown): Record<string, unknown> | null {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function readStringField(record: Record<string, unknown> | null, key: string): string {
  return record ? readString(record[key]) : '';
}

function readCredentialRefreshSpawnError(error: unknown): ConnectedServiceCredentialRefreshSpawnError | null {
  const record = readRecord(error);
  if (!record) return null;
  const name = readString(record.name);
  const kind = readString(record.kind);
  if (
    name === 'ConnectedServiceSpawnCredentialRefreshError'
    && (kind === 'reconnect_required' || kind === 'transient_refresh_failed')
  ) return record;
  if (
    name === 'ConnectedServiceSpawnProfileActionRequiredError'
    && kind === 'profile_action_required'
    && readString(record.action) === 'reconnect_connected_service_profile'
  ) {
    return record;
  }
  return null;
}

function readCredentialMissingSpawnError(error: unknown): ConnectedServiceCredentialMissingSpawnError | null {
  const record = readRecord(error);
  if (!record) return null;
  if (readString(record.name) !== 'ConnectedServiceCredentialResolutionError') return null;
  if (readString(record.kind) !== 'present_but_unusable') return null;
  const serviceId = readString(record.serviceId);
  const profileId = readString(record.profileId);
  if (!serviceId || !profileId) return null;
  return record;
}

export function buildConnectedServiceDiagnosticSpawnValidationErrorResult(input: Readonly<{
  errorMessage: string;
  uxDiagnostic: ConnectedServiceUxDiagnosticV1;
}>): Extract<SpawnSessionResult, { type: 'error' }> {
  return {
    type: 'error',
    errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
    errorMessage: input.errorMessage,
    errorDetail: {
      kind: SPAWN_SESSION_ERROR_DETAIL_KINDS.CONNECTED_SERVICE_UX_DIAGNOSTIC,
      uxDiagnostic: input.uxDiagnostic,
    },
  };
}

export function buildConnectedServiceCredentialSpawnErrorResult(input: Readonly<{
  agentId: CatalogAgentId;
  error: unknown;
}>): Extract<SpawnSessionResult, { type: 'error' }> | null {
  if (input.error instanceof BrokerConnectedAccountCredentialDeliveryError) {
    const { code, ref } = input.error;
    if (!input.error.reconnectRequired) return projectSpawnValidationFailure(code, input.error.message);
    const uxCode = CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired;
    return buildConnectedServiceDiagnosticSpawnValidationErrorResult({
      errorMessage: uxCode,
      uxDiagnostic: buildConnectedServiceUxDiagnostic({
        code: uxCode,
        failurePhase: 'materialization',
        source: 'spawn_resume',
        agentId: input.agentId,
        serviceId: buildQualifiedPluginContributionKey(ref.service),
        profileId: ref.accountId,
        retryable: false,
        diagnostics: { reason: code, reconnectCause: 'credential_missing' },
      }),
    });
  }
  if (input.error instanceof ConnectedAccountOwnMachineRequiredError) {
    return projectSpawnValidationFailure(input.error.code, input.error.message);
  }
  if (isPluginError(input.error)) {
    const details = readRecord(input.error.details);
    if (input.error.code === CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired) {
      const teamCredential = SessionRuntimeTeamCredentialDenialDetailsV1Schema.safeParse(details?.teamCredential).data;
      if (teamCredential?.reasonCode === input.error.code) return projectSpawnValidationFailure({
        kind: 'launch_error', code: input.error.code, message: input.error.message, teamCredential,
      });
    }
    const failureCause = readSessionRuntimeFailureCause(input.error, 'client_start');
    const requiredKinds = Array.isArray(details?.requiredCredentialKinds)
      ? details.requiredCredentialKinds.flatMap(kind => kind === 'token' ? ['API key'] : kind === 'oauth' ? ['OAuth subscription'] : [])
      : [];
    const message = input.error.code === 'provider_incompatible_with_agent' && requiredKinds.length > 0
      ? `${formatAgentLikeIdForDisplay(input.agentId)} needs a Connected Account with ${requiredKinds.join(' or ')} credentials. Select a compatible account.`
      : readSessionStartupFailurePreview(failureCause?.code ?? input.error.code);
    if (failureCause?.phase === 'authentication' && message) {
      return { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        errorMessage: input.error.code,
        errorDetail: { kind: 'launch_error', code: input.error.code, message, failureCause } };
    }
  }
  const authorityError = readRecord(input.error);
  const authorityCode = readStringField(authorityError, 'code');
  const authorityName = readStringField(authorityError, 'name');
  let authorityMessage: string | undefined;
  if (authorityName === 'ConnectedServiceSpawnModelUnavailableError') {
    authorityMessage = 'No eligible member of the selected Connected Account group can serve the requested model.';
  } else if (authorityName === 'ConnectedServiceSpawnAuthGroupAuthorityError') {
    const kind = readStringField(authorityError, 'kind');
    authorityMessage = kind === 'active_profile_missing'
      ? 'The selected Connected Account profile is unavailable in your Account. Select a profile in your own Account and update the launch selection. For a Workflow, edit its Connected Account selection before starting a new Run.'
      : kind === 'group_missing'
        ? readSessionStartupFailurePreview(authorityCode) ?? undefined
        : 'Happier could not verify the selected Connected Account group.';
  }
  if (authorityCode && authorityMessage) {
    return {
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorMessage: authorityMessage,
      errorDetail: { kind: 'launch_error', code: authorityCode, message: authorityMessage },
    };
  }
  if (readStringField(authorityError, 'name') === 'ConnectedServiceCredentialResolutionError') {
    const kind = readStringField(authorityError, 'kind');
    if (kind === 'confirmed_missing' || kind === 'unknown') {
      const code = kind === 'confirmed_missing'
        ? CONNECTED_SERVICE_PROFILE_MISSING_CODE
        : 'connected_service_credential_resolution_unavailable';
      const message = kind === 'confirmed_missing'
        ? 'The selected login is no longer available. Open Connected Accounts and select a profile in your own Account. For a Workflow, edit its Connected Account selection before starting a new Run.'
        : 'Happier could not verify the selected login. Try again or choose a login in Connected Accounts.';
      return {
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        errorMessage: message,
        errorDetail: { kind: 'launch_error', code, message },
      };
    }
  }
  const missingCredential = readCredentialMissingSpawnError(input.error);
  if (missingCredential) {
    const code = CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired;
    return buildConnectedServiceDiagnosticSpawnValidationErrorResult({
      errorMessage: code,
      uxDiagnostic: buildConnectedServiceUxDiagnostic({
        code,
        failurePhase: 'materialization',
        source: 'spawn_resume',
        agentId: input.agentId,
        serviceId: readString(missingCredential.serviceId),
        profileId: readString(missingCredential.profileId),
        retryable: false,
        diagnostics: {
          reason: 'missing_credential',
          reconnectCause: 'credential_missing',
        },
      }),
    });
  }

  return buildConnectedServiceCredentialRefreshSpawnErrorResult(input);
}

export function buildConnectedServiceCredentialRefreshSpawnErrorResult(input: Readonly<{
  agentId: CatalogAgentId;
  error: unknown;
}>): Extract<SpawnSessionResult, { type: 'error' }> | null {
  const error = readCredentialRefreshSpawnError(input.error);
  if (!error) return null;

  const diagnostic = readRecord(error.diagnostic);
  const serviceId = readString(error.serviceId) || readStringField(diagnostic, 'serviceId');
  const profileId = readString(error.profileId) || readStringField(diagnostic, 'profileId');
  const status = readString(error.status) || readStringField(diagnostic, 'status');
  const reason = boundConnectedServiceMaterializationDiagnosticValue(readString(error.reason))
    || readStringField(diagnostic, 'reason') || (
    readString(error.kind) === 'profile_action_required' ? 'profile_action_required' : 'spawn_preflight'
  );
  const refreshStatus = status || null;
  const refreshCategory = readStringField(diagnostic, 'category') || null;
  const retryable = readString(error.kind) === 'transient_refresh_failed';
  const parsedReconnectCause = ConnectedServiceCredentialReconnectCauseV1Schema.safeParse(error.reconnectCause);
  const reconnectCause = readString(error.kind) === 'profile_action_required' && status === 'needs_reauth'
    ? 'listed_needs_reauth'
    : parsedReconnectCause.success ? parsedReconnectCause.data : undefined;
  if (retryable && reason === 'project_requester_home_unavailable') {
    const message = 'Requester Home is temporarily unavailable. Retry when it is available.';
    return {
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorMessage: message,
      errorDetail: { kind: 'launch_error', code: reason, message },
    };
  }
  const code = retryable
    ? CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialRefreshUnavailable
    : CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired;

  return buildConnectedServiceDiagnosticSpawnValidationErrorResult({
    errorMessage: code,
    uxDiagnostic: buildConnectedServiceUxDiagnostic({
      code,
      failurePhase: 'materialization',
      source: 'spawn_resume',
      agentId: input.agentId,
      ...(serviceId ? { serviceId } : {}),
      ...(profileId ? { profileId } : {}),
      retryable,
      diagnostics: retryable
        ? {
            reason,
            status: refreshStatus,
            category: refreshCategory,
          }
        : {
            reason,
            refreshStatus,
            refreshCategory,
            ...(reconnectCause ? { reconnectCause } : {}),
          },
    }),
  });
}

/**
 * Materialization diagnostics are plugin-authored prose, not a closed
 * classification: an ordinary trusted plugin that wraps an upstream failure can
 * carry a bearer token, API key, or local path in them. They cross the daemon
 * process boundary into the requesting client through the spawn result, so each
 * scalar is bounded and redacted here — at the one producer — with the existing
 * Connected Service diagnostic privacy owner.
 */
const MAX_MATERIALIZATION_DIAGNOSTIC_VALUE_LENGTH = 200;

export function boundConnectedServiceMaterializationDiagnosticValue(
  value: string | null | undefined,
): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) return null;
  const sanitized = sanitizeConnectedServiceDiagnosticString(trimmed, {
    maxLength: MAX_MATERIALIZATION_DIAGNOSTIC_VALUE_LENGTH,
  }).trim();
  return sanitized || null;
}

/**
 * The identifying fields of a connected-service spawn failure, for the daemon log. The result's
 * message is only the generic code, so without these a refusal caused by one account among several
 * cannot be traced to it. Ids and reasons only; never credential material.
 */
export function readConnectedServiceSpawnFailureLogFields(
  result: Extract<SpawnSessionResult, { type: 'error' }>,
): Readonly<Record<string, string | null>> {
  if (!isConnectedServiceUxDiagnosticSpawnErrorDetail(result.errorDetail)) return {};
  const diagnostic = result.errorDetail.uxDiagnostic;
  const details = readRecord(diagnostic.diagnostics);
  return {
    serviceId: readString(diagnostic.serviceId) || null,
    profileId: readString(diagnostic.profileId) || null,
    reason: readStringField(details, 'reason') || null,
    refreshStatus: readStringField(details, 'refreshStatus') || null,
    refreshCategory: readStringField(details, 'refreshCategory') || null,
  };
}

export function buildConnectedServiceMaterializationSpawnErrorResult(input: Readonly<{
  agentId: CatalogAgentId;
  diagnostics: readonly ConnectedServicesMaterializationDiagnostic[];
}>): Extract<SpawnSessionResult, { type: 'error' }> {
  const primary = input.diagnostics[0] ?? null;
  const parsedCode = ConnectedServiceUxDiagnosticCodeV1Schema.safeParse(primary?.code);
  const code = parsedCode.success
    ? parsedCode.data
    : CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.postSwitchVerificationFailed;

  return buildConnectedServiceDiagnosticSpawnValidationErrorResult({
    errorMessage: code,
    uxDiagnostic: buildConnectedServiceUxDiagnostic({
      code,
      failurePhase: 'materialization',
      source: 'spawn_resume',
      agentId: input.agentId,
      ...(primary?.serviceId ? { serviceId: primary.serviceId } : {}),
      retryable: false,
      diagnostics: {
        reason: boundConnectedServiceMaterializationDiagnosticValue(primary?.reason),
        materializationCode: boundConnectedServiceMaterializationDiagnosticValue(primary?.code),
        entryName: boundConnectedServiceMaterializationDiagnosticValue(primary?.entryName),
      },
    }),
  });
}
