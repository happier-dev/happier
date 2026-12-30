import { SESSION_MODEL_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readOwnEmbedComposerCredentials } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import type { CliActionDepsParams } from '../actions/cliActionDeps/types';
import type { ActionExecutorDeps, ActionExecutorContext } from '@happier-dev/protocol';
import type { SetSessionModelResult } from '@/session/services/setSessionModel';
import { SessionModelTransitionResultV1Schema } from '@happier-dev/protocol/sessions/control/modelTransitionV1';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readRequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { describeTeamCredentialRefusal } from '@/cli/commands/session/shared/teamCredentialRefusalText';
import { projectPluginFailureMessage } from '@/plugins/runtime/lifecycle/utils';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

type FamilyActionDeps = Pick<ActionExecutorDeps, 'sessionModelUnarm' | 'sessionModelSet'>;

function projectSessionModelActionFailure(result: Extract<SetSessionModelResult, { ok: false }>) {
  const errorCode = 'code' in result ? result.code : result.status;
  const ownerReason = 'reason' in result && (result.status === 'owner_unavailable'
    || ('failureCause' in result && result.failureCause?.code === 'agent_conversation_stays_with_provider'))
    ? result.reason
    : undefined;
  return {
    ok: false as const,
    errorCode,
    error: errorCode === 'restart_required'
      ? `This model change requires a runner restart. Create a new Session with ${readCliToolName()} session create using the requested model and Provider.`
      : errorCode === 'publication_failed_rolled_back' ? 'The model change couldn’t be saved, so the previous model is still in use. Choose the model again.'
      : ownerReason ? projectPluginFailureMessage(ownerReason) : errorCode,
    ...('candidates' in result && result.candidates ? { candidates: result.candidates } : {}),
    ...('status' in result ? { details: result } : {}),
  };
}

function projectTeamBindingRefusal(error: unknown) {
  const errorCode = 'session_team_credential_binding_rejected';
  if (!(error instanceof Error && 'code' in error && error.code === errorCode && 'reason' in error)) throw error;
  const details = { reason: error.reason };
  return { ok: false as const, errorCode, error: describeTeamCredentialRefusal(errorCode, details) ?? errorCode, details };
}

export function createCliSessionModelActionDeps(
  params: CliActionDepsParams,
  { projectHomeId, resolveServerRequestHeaders }: Readonly<{

    projectHomeId: string;
    resolveServerRequestHeaders: (context: ActionExecutorContext | undefined, effectActionId: string, request: Readonly<{ method: string; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null;
  }>,
): FamilyActionDeps {
  return {
    sessionModelUnarm: async ({ sessionId, context }) => {
      if (!params.credentials) return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      const externalRequest = Boolean(context.externalActionCredential || context.externalActionExecutionAuthorization);
      const resolveAuthorizationHeaders = (request: Readonly<{ method: 'GET' | 'POST' | 'PATCH'; path: string; body?: unknown }>) =>
        resolveServerRequestHeaders(context, 'session.model.unarm', request);
      if (externalRequest && (!params.externalActionMachineInstallationId || !params.externalActionMachineRequestPrivateKey
        || !resolveAuthorizationHeaders({ method: 'GET', path: '/v1/account/encryption/currentness' }))) {
        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      }
      const { setSessionModel } = await import("@/session/services/setSessionModel");
      const mutate = async () => setSessionModel({ credentials: params.credentials!, idOrPrefix: sessionId, serverId: projectHomeId, unarm: true,
        serverFeaturesSnapshot: await params.resolveServerFeaturesSnapshot?.(),
        ...(externalRequest ? { resolveAuthorizationHeaders } : {}),
        ...(externalRequest && params.externalActionMachineInstallationId && params.externalActionMachineRequestPrivateKey ? {
          externalAction: { context, effectActionId: 'session.model.unarm', installationId: params.externalActionMachineInstallationId,
            privateKey: params.externalActionMachineRequestPrivateKey },
        } : {}),
      });
      let result: SetSessionModelResult;
      try {
        result = await (params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, mutate) : mutate());
      } catch (error) {
        return projectTeamBindingRefusal(error);
      }
      if (!result.ok) return projectSessionModelActionFailure(result);
      const { sessionId: _sessionId, ...transition } = result;
      return SessionModelTransitionResultV1Schema.parse(transition);
    },
    sessionModelSet: async ({ context, callerInputConstraints, sessionId, modelId, providerConnectionId, modelSelection, connectedAccountBinding, teamCredentialModel, teamVisibilityGrantConsent, captureBefore, expected, applyTiming }) => {
      const authorization = context?.externalActionExecutionAuthorization;
      const embedCredentials = readOwnEmbedComposerCredentials(authorization, SESSION_MODEL_SET_ACTION_ID_V1, sessionId, params.credentials);
      const directModelBinding = authorization?.binding.sessionDirectTeamModelNeedsGrant ? authorization.binding : undefined;
      const requester = directModelBinding ? readRequesterAccountActionTransportContext(authorization) : null;
      if (directModelBinding && !requester && params.credentials
        && readAccountIdFromToken(params.credentials.token) !== directModelBinding.accountId) {
        return { ok: false, errorCode: 'content_unavailable', error: 'content_unavailable' };
      }
      const credentials = embedCredentials ?? requester?.credentials ?? params.credentials;
      if (!credentials) {
        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      }
      if (embedCredentials && (connectedAccountBinding || teamCredentialModel || teamVisibilityGrantConsent || captureBefore || expected)) {
        return { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied' };
      }
      const normalizedModelId = readNonBlankOpaqueIdentifier(modelId);
      if (!normalizedModelId && modelSelection === undefined && teamCredentialModel === undefined) {
        return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
      }
      const externalRequest = Boolean(context?.externalActionCredential || context?.externalActionExecutionAuthorization);
      const signingContext = directModelBinding && !context?.externalActionTarget
        ? { ...context, externalActionTarget: directModelBinding.target } : context;
      const resolveAuthorizationHeaders = (request: Readonly<{ method: 'GET' | 'POST' | 'PATCH'; path: string; body?: unknown }>) =>
        resolveServerRequestHeaders(signingContext, SESSION_MODEL_SET_ACTION_ID_V1, request);
      if (externalRequest && (!params.externalActionMachineInstallationId || !params.externalActionMachineRequestPrivateKey
        || !resolveAuthorizationHeaders({ method: 'GET', path: '/v1/account/encryption/currentness' }))) {
        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      }
      const { setSessionModel } = await import("@/session/services/setSessionModel");
      const mutate = async () => setSessionModel({
        credentials,
        serverFeaturesSnapshot: await params.resolveServerFeaturesSnapshot?.(),
        idOrPrefix: sessionId,
        serverId: projectHomeId,
        context,
        ...(applyTiming ? { applyTiming } : {}),
        ...(captureBefore !== undefined ? { captureBefore } : {}),
        ...(expected ? { expected } : {}),
        ...(normalizedModelId ? { modelId: normalizedModelId } : {}),
        ...(providerConnectionId !== undefined ? { providerConnectionId } : embedCredentials ? { providerConnectionId: null } : {}),
        ...(embedCredentials && authorization ? { expectedSessionAddress: { sessionId, serverId: authorization.binding.serverIdentityId } } : {}),
        ...(modelSelection !== undefined ? { modelSelection } : {}),
        ...(connectedAccountBinding !== undefined ? { connectedAccountBinding } : {}),
        ...(teamCredentialModel !== undefined ? { teamCredentialModel } : {}),
        ...(teamVisibilityGrantConsent !== undefined ? { teamVisibilityGrantConsent } : {}),
        ...(callerInputConstraints ? { callerInputConstraints } : {}),
        ...(externalRequest ? { resolveAuthorizationHeaders } : {}),
        ...(externalRequest && context && params.externalActionMachineInstallationId && params.externalActionMachineRequestPrivateKey ? {
          externalAction: { context, effectActionId: SESSION_MODEL_SET_ACTION_ID_V1,
            installationId: params.externalActionMachineInstallationId, privateKey: params.externalActionMachineRequestPrivateKey },
        } : {}),
      });
      let res: SetSessionModelResult;
      try {
        res = await (params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, mutate) : mutate());
      } catch (error) {
        return projectTeamBindingRefusal(error);
      }
      if (!res.ok) return projectSessionModelActionFailure(res);
      if (res.status === 'intent_updated') {
        return {
          ok: true,
          status: res.status,
          sessionId: res.sessionId,
          modelId: 'ref' in res.selection ? res.selection.ref.modelId : res.selection.modelId,
          selection: res.selection,
          updatedAt: res.updatedAt,
          ...('reversal' in res && res.reversal ? { reversal: res.reversal } : {}),
        };
      }
      return {
        ...res,
        modelId: res.activeSelection.modelId,
      };
    },
  };
}
