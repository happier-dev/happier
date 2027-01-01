import { ActionFailureCauseV1AnswerSchema } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import { stripVTControlCharacters } from 'node:util';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol';
import { ACTION_ID_FAMILIES_V1 } from '@happier-dev/protocol/actions/actionIds';
import { AccountRecipientEnvelopeUnavailableReasonSchema } from '@happier-dev/protocol/account/encryptionMode';
import { parseActionExecuteFailure, projectActionFailureForAgentV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/normalizeActionExecutorThrownError';
import { projectSessionHandoffFailureDetails } from '@happier-dev/protocol/actions/specs/session/lifecycle';
import { LocalServiceEstablishmentFailureV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { SessionGoalControlFailureV1Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import { DEPLOYMENT_TARGET_LINK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { readDeploymentRefusalRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { DeploymentExecutionFailureDetailsV1Schema } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { readDeploymentTemplateInstantiationPartialV1 } from '@happier-dev/protocol/deployments/deploymentTemplateInstantiationV1';
import { mapUnknownErrorToControlError } from '@/cli/control/controlErrorMapping';
import { logger } from '@/ui/logger';

import { CliActionFailureError, throwCliActionFailure } from './cliActionFailureError';
import { projectCliActionFailure, resolveActionFailureMessage, type CliActionFailure, type CliActionFailurePresentationOptions } from './projectCliActionFailure';

export { projectCliActionFailure, type CliActionFailure } from './projectCliActionFailure';
export { throwCliActionFailure };

export type NormalizedCliActionExecuteResult =
  | Readonly<{
    ok: true;
    data: unknown;
  }>
  | (CliActionFailure & Readonly<{ ok: false }>);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeErrorCode(value: unknown): string | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  return raw ? raw : null;
}

function normalizeErrorMessage(value: unknown): string | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  return raw ? raw : null;
}

export function normalizeActionExecuteResult(result: ActionExecuteResult, options?: CliActionFailurePresentationOptions): NormalizedCliActionExecuteResult {
  if (!result.ok) {
    result = projectActionFailureForAgentV1(result);
    const goalControlFailure = SessionGoalControlFailureV1Schema.safeParse(result.goalControlFailure);
    const failureCause = ActionFailureCauseV1AnswerSchema.safeParse(result.failureCause);
    const errorMessage = resolveActionFailureMessage(result.error, failureCause.success ? failureCause.data : undefined, result.errorCode, result.details, options);
    return {
      ok: false,
      errorCode: result.errorCode,
      ...(result.automationNotices ? { automationNotices: result.automationNotices } : {}),
      ...(result.requestId === undefined ? {} : { requestId: result.requestId }),
      ...(errorMessage ? { errorMessage } : {}),
      ...(result.details !== undefined ? { details: result.details } : {}),
      ...(failureCause.success ? { failureCause: failureCause.data } : {}),
      ...(typeof result.effectAttempted === 'boolean' ? { effectAttempted: result.effectAttempted } : {}),
      ...(goalControlFailure.success ? { goalControlFailure: goalControlFailure.data } : {}),
    };
  }

  const data = result.result;
  const dataObj = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
  if (dataObj && dataObj.ok === false) {
    const errorCode = normalizeErrorCode(dataObj.errorCode) ?? normalizeErrorCode(dataObj.code) ?? 'action_failed';
    const message = normalizeErrorMessage(dataObj.error)
      ?? normalizeErrorMessage(dataObj.errorMessage)
      ?? normalizeErrorMessage(dataObj.message)
      ?? undefined;
    const candidates = Array.isArray(dataObj.candidates) ? (dataObj.candidates.map((v) => String(v)) as string[]) : undefined;
    const projected = projectActionFailureForAgentV1({ ok: false, errorCode,
      error: message ?? errorCode, ...(dataObj.details === undefined ? {} : { details: dataObj.details }) });
    const details = projected.details;
    const goalControlFailure = SessionGoalControlFailureV1Schema.safeParse(dataObj.goalControlFailure);
    const failureCause = ActionFailureCauseV1AnswerSchema.safeParse(dataObj.failureCause);
    const errorMessage = resolveActionFailureMessage(message === undefined && projected.error === errorCode ? undefined : projected.error,
      failureCause.success ? failureCause.data : undefined, errorCode, details, options);
    return {
      ok: false,
      errorCode,
      ...(typeof dataObj.requestId === 'string' ? { requestId: dataObj.requestId } : {}),
      ...(result.automationNotices ? { automationNotices: result.automationNotices } : {}),
      ...(errorMessage ? { errorMessage } : {}),
      ...(candidates && candidates.length > 0 ? { candidates } : {}),
      ...(details !== undefined ? { details } : {}),
      ...(failureCause.success ? { failureCause: failureCause.data } : {}),
      ...(typeof dataObj.effectAttempted === 'boolean' ? { effectAttempted: dataObj.effectAttempted } : {}),
      ...(goalControlFailure.success ? { goalControlFailure: goalControlFailure.data } : {}),
    };
  }

  return { ok: true, data };
}

/** One output projection for generic and compiled Action commands. */
export function formatCliActionFailureText(
  message: string | undefined,
  failure: CliActionFailure,
  options?: Pick<CliActionFailurePresentationOptions, 'actionId' | 'serverApiUrl' | 'serverId'> & Readonly<{ requestId?: string; suffix?: string | null }>,
): string {
  const projected = projectCliActionFailure(failure, options?.requestId, options);
  const heading = projected.code === 'invalid_request' && projected.message === 'session_is_not_external'
    ? 'This Session already runs in Happier and you can continue it there.'
    : projected.code === 'not_a_supporter'
      ? 'You need to be a Supporter to use the Supporter profile.'
      : message ?? (projected.code === 'server_unreachable' && /^Home identity probe failed: (?:network|timeout)$/u.test(projected.message ?? '')
      ? "Couldn't reach your Home. Make sure it is running and reachable, then try again."
      : projected.message ?? projected.code);
  const summary = options?.suffix ? `${heading} ${options.suffix}` : heading;
  const cause = projected.failureCause;
  const recipientReason = projected.code === 'recipient_key_unavailable' && isRecord(projected.details)
    ? AccountRecipientEnvelopeUnavailableReasonSchema.safeParse(projected.details.reason)
    : undefined;
  const nativeReason = cause && 'nativeErrorReason' in cause ? cause.nativeErrorReason : undefined;
  const reason = recipientReason?.success ? recipientReason.data : nativeReason;
  const handoff = projectSessionHandoffFailureDetails(options?.actionId ?? '', {
    errorCode: projected.code, details: projected.details,
  });
  const recovery = handoff && 'handoffRecovery' in handoff && handoff.handoffRecovery
    ? 'Resume the Session on its original computer.' : null;
  const establishment = LocalServiceEstablishmentFailureV1Schema.safeParse(
    isRecord(projected.details) ? projected.details.establishmentFailure : undefined,
  );
  const exitCode = establishment.data?.exitCode;
  const rollbackFailureCode = DeploymentExecutionFailureDetailsV1Schema.safeParse(projected.details).data?.rollbackFailureCode;
  const terminalField = (value: string) => stripVTControlCharacters(value).replace(/\p{Cc}/gu, ' ');
  const diagnostics = [
    cause && heading !== projected.code ? `Code: ${terminalField(projected.code)}` : null,
    cause ? `Phase: ${cause.phase}` : null,
    cause?.errorCode && cause.errorCode !== projected.code ? `Cause: ${cause.errorCode}` : null,
    cause && cause.httpStatus !== null ? `HTTP ${cause.httpStatus}` : null,
    cause && 'nativeErrorCode' in cause && cause.nativeErrorCode ? `Native code: ${cause.nativeErrorCode}` : null,
    reason ? `Reason: ${reason}` : null,
    exitCode !== undefined ? `Exit code ${exitCode}` : null,
    rollbackFailureCode ? `Automatic rollback failed: ${terminalField(rollbackFailureCode)}` : null,
    ...(handoff && 'diagnostics' in handoff ? handoff.diagnostics.map(({ code, details }) =>
      `Handoff diagnostic: ${code} (${details.pathKind})`) : []),
    projected.requestId ? `requestId: ${terminalField(projected.requestId)}` : null,
    projected.effectAttempted === false ? 'No effect attempted' : null,
    projected.effectAttempted === true ? 'Effect attempted' : null,
  ].filter(part => part !== null).join('; ');
  const deployment = readDeploymentTemplateInstantiationPartialV1({
    ok: false, errorCode: projected.code, error: heading, details: projected.details,
  });
  const database = deployment?.continuation?.actionId === DEPLOYMENT_TARGET_LINK_ACTION_ID_V1
    && deployment.continuation.input.role === 'data' ? deployment.continuation : undefined;
  const providerPage = database?.input.provider.data?.providerConsole;
  const databaseRecovery = database
    ? [deployment?.remedy ? terminalField(deployment.remedy) : null,
      `Run happier actions invoke ${database.actionId} with the continuation input from the JSON result.`,
      providerPage ? terminalField(providerPage.url) : null]
    : deployment?.dataAdoption
      ? [`${terminalField(deployment.dataAdoption.receipt.projectName ?? 'The database project')} was created. Open the copy in the Happier app and choose the database to connect.`]
      : [];
  const { details } = projected;
  // Home refusals can carry their recovery facts inside the retained response.
  const deploymentDetails = isRecord(details) && details.ok === false && details.error === projected.code
    && isRecord(details.details) ? details.details : details;
  const deploymentRemedy = ACTION_ID_FAMILIES_V1.deployments.some(id => id === options?.actionId)
    ? readDeploymentRefusalRecoveryV1(projected.code, deploymentDetails, undefined, cause)?.remedy
    : undefined;
  const deploymentRecovery = deploymentRemedy ? terminalField(deploymentRemedy) : undefined;
  return [
    summary, diagnostics, recovery, ...databaseRecovery,
    deploymentRecovery && !summary.includes(deploymentRecovery) && !databaseRecovery.includes(deploymentRecovery)
      ? deploymentRecovery : null,
  ].filter(Boolean).join('\n');
}

/** Every thrown Action failure consumes the Protocol owner's typed carrier. */
export function normalizeCliActionThrownError(
  error: unknown,
  options?: Pick<CliActionFailurePresentationOptions, 'serverApiUrl' | 'serverId'>,
): Readonly<{ failure: CliActionFailure; unexpected: boolean }> {
  if (error instanceof CliActionFailureError) {
    const normalized = normalizeActionExecuteResult(error.actionFailure, options);
    if (!normalized.ok) return { failure: normalized, unexpected: false };
  }
  const failure = normalizeActionExecutorThrownError(error);
  let hasTypedFailure = parseActionExecuteFailure(error) !== null;
  if (!hasTypedFailure && error instanceof Error) {
    try {
      hasTypedFailure = parseActionExecuteFailure(error.cause) !== null;
    } catch { /* A private cause accessor cannot replace the original failure. */ }
  }
  const unclassified = !hasTypedFailure && failure.errorCode === 'action_failed' && failure.failureCause.errorCode === null;
  if (unclassified) {
    const mapped = mapUnknownErrorToControlError(error, 'none');
    if (!mapped.unexpected) {
      return { failure: { errorCode: mapped.code, errorMessage: failure.error }, unexpected: false };
    }
    // The person only gets a code for an unknown error; its text stays in this computer's log.
    logger.fatal(error);
  }
  return { failure: { errorCode: failure.errorCode,
    errorMessage: resolveActionFailureMessage(unclassified ? undefined : failure.error, failure.failureCause, failure.errorCode, failure.details, options),
    failureCause: failure.failureCause,
    ...(failure.requestId === undefined ? {} : { requestId: failure.requestId }),
    ...(failure.details === undefined ? {} : { details: failure.details }),
    ...(failure.effectAttempted === undefined ? {} : { effectAttempted: failure.effectAttempted }) },
    unexpected: unclassified };
}

export function unwrapCliActionSuccessPayload(data: unknown): unknown {
  if (!isRecord(data) || data.ok !== true) {
    return data;
  }

  if (Object.hasOwn(data, 'data')) {
    return data.data;
  }

  const { ok: _ok, ...payload } = data;
  return payload;
}
