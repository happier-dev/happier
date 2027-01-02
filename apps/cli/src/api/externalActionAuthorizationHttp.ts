import axios from '@/api/client/credentialAxios';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders, readCliClientUpgradeRequired } from '@/api/clientCompatibility/cliClientCompatibility';
import { CLIENT_UPGRADE_REQUIRED_HTTP_STATUS } from '@happier-dev/protocol/clientCompatibility/upgradeRequiredV1';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionHttpErrorSchema, ExternalActionExecutionAuthorizationAnswerV1Schema,
  isExternalActionInstallationRecipientMismatchV1, type ExternalActionExecutionAuthorizationV1,
  type ExternalActionExecutionAuthorizationRequestV1, type ExternalActionRequestEnvelope } from '@happier-dev/protocol/actions/externalActionApi';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { readAuthTokenProvenance } from '@happier-dev/protocol/auth/authToken';
import { decodeJwtPayload } from '@/cloud/decodeJwtPayload';
import { refuseExternalActionPhase, readSessionInputAdmissionDiagnostic } from '@/daemon/externalActions/externalActionPhase';
import { createHttpStatusError, readHomeGatewayPageError } from '@/api/client/httpStatusError';
import { exchangeAfterHomeReconnect, type HomeReadConnection } from '@/api/client/retryHomeOperation';
import { SignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { logger } from '@/ui/logger';
import { MACHINE_MANAGE_REQUIRED, MACHINE_MANAGE_REQUIRED_MESSAGE, type MachineAvailabilityDiagnosticV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { ExternalActionHttpErrorCodeSchema, projectExternalActionHttpFailureV1, type ExternalActionHttpErrorCode } from '@happier-dev/protocol/actions/externalActionHttpError';
import { projectGuestInstallationRefusalV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { PQ_ACCOUNT_FOREIGN_MACHINE } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import { readActionFailureCauseV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

type ExternalActionAuthorizationHttpFailure = Pick<ActionExecuteFailure, 'details' | 'failureCause' | 'requestId'> & Readonly<{
  ok: false;
  code: ExternalActionHttpErrorCode;
  error?: string;
  /** Private preparation fact; HTTP adapters still project only their existing code. */
  retryable?: true;
  diagnostic?: MachineAvailabilityDiagnosticV1;
}>;

export type ExternalActionAuthorizationHttpResult =
  | Readonly<{ ok: true; authorization: ExternalActionExecutionAuthorizationV1 }>
  | ExternalActionAuthorizationHttpFailure;

export async function mintExternalActionExecutionAuthorization(input: Readonly<{
  actionId: string;
  envelope: ExternalActionRequestEnvelope;
  machineId: string;
  serverHttpBaseUrl: string;
  // Null carries the original invocation without lowering it. Omission retains the terminal fallback.
  authorityCeiling?: 'account_automation' | null;
  sessionActionOrigin?: ExternalActionExecutionAuthorizationRequestV1['sessionActionOrigin'];
  workflowActionOrigin?: ExternalActionExecutionAuthorizationRequestV1['workflowActionOrigin'];
  executionAuthorization?: ExternalActionExecutionAuthorizationRequestV1['executionAuthorization'];
  sessionActionSource?: ExternalActionExecutionAuthorizationRequestV1['sessionActionSource'];
  installationProof?: ExternalActionExecutionAuthorizationRequestV1['installationProof'];
  managedContinuation?: ExternalActionExecutionAuthorizationRequestV1['managedContinuation'];
  nativeCredentialSpawnChild?: ExternalActionExecutionAuthorizationRequestV1['nativeCredentialSpawnChild'];
  restrictedSpawnBeforeActionSelection?: ExternalActionExecutionAuthorizationRequestV1['restrictedSpawnBeforeActionSelection'];
  requesterRunTeamCredential?: ExternalActionExecutionAuthorizationRequestV1['requesterRunTeamCredential'];
  requesterRunTeamModel?: ExternalActionExecutionAuthorizationRequestV1['requesterRunTeamModel'];
  enrolledWorkflowRunStep?: ExternalActionExecutionAuthorizationRequestV1['enrolledWorkflowRunStep'];
  requesterSessionBirthLead?: ExternalActionExecutionAuthorizationRequestV1['requesterSessionBirthLead'];
  workflowRequesterConfirmation?: ExternalActionExecutionAuthorizationRequestV1['workflowRequesterConfirmation'];
  armedActionKey?: ExternalActionExecutionAuthorizationRequestV1['armedActionKey'];
  startsWithoutSignIn?: true;
  pairedAttachedReviewStart?: true;
  homeReadConnection?: HomeReadConnection;
  signal?: AbortSignal;
}> & (
  | Readonly<{ pat: string; signRequest?: never }>
  | Readonly<{ pat?: never; signRequest(path: string, body: unknown): Promise<Readonly<Record<string, string>> | null> }>
)): Promise<ExternalActionAuthorizationHttpResult> {
  const path = bindExternalActionExecutionAuthorizationHttpPathV1(input.actionId);
  let response;
  try {
    const body = { v: 1, machineId: input.machineId, envelope: input.envelope,
        ...(input.sessionActionOrigin ? { sessionActionOrigin: input.sessionActionOrigin } : {}),
        ...(input.workflowActionOrigin ? { workflowActionOrigin: input.workflowActionOrigin } : {}),
        ...(input.executionAuthorization ? { executionAuthorization: input.executionAuthorization } : {}),
        ...(input.sessionActionSource ? { sessionActionSource: input.sessionActionSource } : {}),
        ...(input.managedContinuation ? { managedContinuation: input.managedContinuation } : {}),
        ...(input.nativeCredentialSpawnChild ? { nativeCredentialSpawnChild: input.nativeCredentialSpawnChild } : {}),
        ...(input.restrictedSpawnBeforeActionSelection !== undefined
          ? { restrictedSpawnBeforeActionSelection: input.restrictedSpawnBeforeActionSelection } : {}),
        ...(input.requesterRunTeamCredential ? { requesterRunTeamCredential: input.requesterRunTeamCredential } : {}),
        ...(input.requesterRunTeamModel ? { requesterRunTeamModel: input.requesterRunTeamModel } : {}),
        ...(input.enrolledWorkflowRunStep ? { enrolledWorkflowRunStep: input.enrolledWorkflowRunStep } : {}),
        ...(input.requesterSessionBirthLead ? { requesterSessionBirthLead: input.requesterSessionBirthLead } : {}),
        ...(input.workflowRequesterConfirmation ? { workflowRequesterConfirmation: input.workflowRequesterConfirmation } : {}),
        ...(input.armedActionKey ? { armedActionKey: input.armedActionKey } : {}),
        ...(input.startsWithoutSignIn ? { startsWithoutSignIn: true } : {}),
        ...(input.pairedAttachedReviewStart ? { pairedAttachedReviewStart: true } : {}),
        ...(input.installationProof ? { installationProof: input.installationProof } : {}) };
    response = await exchangeAfterHomeReconnect(input.homeReadConnection, input.signal, async () => {
      const headers = input.signRequest ? await input.signRequest(path, body)
        : { Authorization: `Bearer ${input.pat}`, 'Content-Type': 'application/json',
          ...(input.authorityCeiling === 'account_automation'
            || input.authorityCeiling === undefined
              && readAuthTokenProvenance(decodeJwtPayload(input.pat), { allowLegacyHome: false })?.provenance.kind === 'terminal'
            ? { [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' } : {}) };
      if (!headers) return null;
      const answer = await axios.post<unknown>(
        `${input.serverHttpBaseUrl}${path}`, body,
        {
          headers: { ...headers, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() },
          // An admitted Action owns cancellation through authorization preparation.
          timeout: input.signal ? 0 : 15_000,
          ...(input.signal ? { signal: input.signal } : {}),
          validateStatus: () => true,
        },
      );
      const interruption = input.homeReadConnection && readHomeGatewayPageError(answer.status, answer.data);
      if (interruption) throw interruption;
      return answer;
    });
    if (!response) return { ok: false, code: 'auth_unavailable' };
  } catch (error) {
    refuseExternalActionPhase('authorization_mint_http', input.machineId, error);
    if (error instanceof SignedHomeAuthorizationHttpError
      && (error.code === 'credential_scope_denied' || error.code === 'invalid_token')) {
      const { details, failureCause, requestId } = error.failure;
      return { ok: false, code: error.code,
        ...(details === undefined ? {} : { details }),
        ...(failureCause === undefined ? {} : { failureCause }),
        ...(requestId === undefined ? {} : { requestId }) };
    }
    return { ok: false, code: 'server_unavailable',
      ...(!input.signal?.aborted && classifyServerEndpointError(error).retryable ? { retryable: true as const } : {}) };
  }
  if (response.status === CLIENT_UPGRADE_REQUIRED_HTTP_STATUS) {
    const upgrade = readCliClientUpgradeRequired(response.data);
    if (upgrade) return { ok: false, code: 'auth_unavailable', failureCause: readActionFailureCauseV1({
      phase: 'home.authorization.mint', errorClass: 'HttpStatusError', errorCode: upgrade.error, httpStatus: response.status,
    }) };
  }
  const refusal = response.status < 200 || response.status >= 300
    ? ExternalActionHttpErrorSchema.safeParse(response.data) : null;
  if (refusal) {
    const diagnostic = readSessionInputAdmissionDiagnostic({ actionId: input.actionId, requestId: input.envelope.requestId });
    const actionId = ActionIdSchema.safeParse(input.actionId);
    // Mint refusals precede dispatch for every Action family. Only closed
    // protocol codes and registered Action ids enter this local witness; no
    // response carrier, authored identity, credential or exception stack does.
    refuseExternalActionPhase('authorization_mint_http_status', undefined, undefined, {
      ...diagnostic, httpStatus: response.status,
      ...(actionId.success ? { actionId: actionId.data } : {}),
      ...(refusal.success ? { refusalBranch: refusal.data.error === 'invalid_request'
        ? refusal.data.code : refusal.data.error } : {}),
    });
  }
  if (refusal?.success) {
    if ('requestId' in refusal.data && refusal.data.requestId !== undefined
      && refusal.data.requestId !== input.envelope.requestId) {
      // The incumbent code-only availability refusal carries no correlated target evidence.
      if ('code' in refusal.data && refusal.data.code === 'target_unavailable'
        && !('diagnostic' in refusal.data && refusal.data.diagnostic !== undefined)) {
        return { ok: false, code: refusal.data.code };
      }
      return { ok: false, code: 'auth_unavailable' };
    }
    const failure = projectExternalActionHttpFailureV1(refusal.data);
    const wireCode = 'code' in refusal.data ? refusal.data.code : refusal.data.error;
    // Home's mint route carries the Machine admission result inside the scope refusal.
    const code = wireCode === 'credential_scope_denied' && failure.failureCause?.errorCode === MACHINE_MANAGE_REQUIRED
      ? MACHINE_MANAGE_REQUIRED : wireCode;
    // A code-only Session mint denial still has a validated Home code and status.
    const failureCause: ExternalActionAuthorizationHttpFailure['failureCause'] = failure.failureCause
      ?? (input.sessionActionOrigin
        ? { phase: 'session.authorization.mint', errorClass: 'HttpStatusError', errorCode: code, httpStatus: response.status }
        : undefined);
    // Home uses 409 for typed issuer refusals. The generic conflict retry only
    // applies when Home did not return a recognized refusal.
    return { ok: false, code,
      ...(code === MACHINE_MANAGE_REQUIRED ? { error: MACHINE_MANAGE_REQUIRED_MESSAGE }
        : code === PQ_ACCOUNT_FOREIGN_MACHINE || code === 'computer_owner_encryption_disabled' ? { error: failure.error } : {}),
      ...(failure.requestId === undefined ? {} : { requestId: failure.requestId }),
      ...(failure.details === undefined ? {} : { details: failure.details }),
      ...(failureCause === undefined ? {} : { failureCause }),
      ...(response.status !== 409
        && classifyServerEndpointError(createHttpStatusError(response.status, 'Home authorization unavailable')).retryable
        ? { retryable: true as const } : {}),
      ...('code' in refusal.data && refusal.data.code === 'target_unavailable'
        && 'diagnostic' in refusal.data && refusal.data.diagnostic !== undefined
        ? { diagnostic: refusal.data.diagnostic } : {}),
    };
  }
  if (response.status === 401 || response.status === 403) return { ok: false, code: 'invalid_token' };
  if ([404, 405, 501].includes(response.status)) {
    return { ok: false, code: 'server_unavailable' };
  }
  if (response.status < 200 || response.status >= 300) {
    // Home's shared 5xx handler sits outside the Action refusal envelope.
    const homeCode = response.status >= 500 && response.data && typeof response.data === 'object' && 'code' in response.data
      ? ExternalActionHttpErrorCodeSchema.safeParse(response.data.code) : undefined;
    return { ok: false, code: 'auth_unavailable',
      ...(homeCode?.success ? { failureCause: readActionFailureCauseV1({
        phase: 'home.authorization.mint', errorClass: 'HttpStatusError',
        errorCode: homeCode.data, httpStatus: response.status,
      }) } : {}),
      ...(classifyServerEndpointError(createHttpStatusError(response.status, 'Home authorization unavailable')).retryable
        ? { retryable: true as const } : {}) };
  }
  const authorization = ExternalActionExecutionAuthorizationAnswerV1Schema.safeParse(response.data);
  if (authorization.success) return { ok: true, authorization: authorization.data };
  if (isExternalActionInstallationRecipientMismatchV1(authorization.error)) {
    const refusal = projectGuestInstallationRefusalV1('machine_key_changed');
    return { ok: false, code: 'target_unavailable', failureCause: refusal.failureCause };
  }

  // Field names only: the answer's values are secrets.
  logger.warnLocalFile('[Home] Invalid execution-authorization response', {
    issues: authorization.error.issues.map(issue => ({
      code: issue.code,
      path: issue.path,
      ...(issue.code === 'unrecognized_keys' ? { keys: issue.keys } : {}),
    })),
  });
  return { ok: false, code: 'auth_unavailable', failureCause: readActionFailureCauseV1({
    phase: 'home.authorization.mint', errorClass: '$ZodError', errorCode: 'client-upgrade-required', httpStatus: response.status,
  }) };
}
