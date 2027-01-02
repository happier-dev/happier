import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { isApprovalPersonReviewedV1, readApprovingPersonV1 } from '@happier-dev/protocol/approvals/approvalAutomaticChecks';
import { fingerprintPluginActionCurrentIntent } from '@happier-dev/protocol/plugins/actions/invocation';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { isOwnSessionPluginStep } from '@/daemon/lifecycle/requesterWorkAttribution';
import type { StoredCredentials } from '@/persistence';
import { pluginSourceCustodyEqual } from '@/plugins/runtime/sourceAuthority';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { logger } from '@/ui/logger';

type ContributedRequest = Parameters<NonNullable<ActionExecutorDeps['invokeContributedAction']>>[0];

/**
 * A plugin Action that a person approved can hand its work to an internal step of the same plugin. The step's request
 * names that Ask, and the Ask itself is read here: while it is being carried out, for the calling Action, this exact
 * input, this Session and this person, its yes covers the step's own host effects, as it does the
 * calling Action's. Returns who said yes, or null when the step asks as before.
 */
export async function readAnsweredPluginStepApproval(request: ContributedRequest, credentials: StoredCredentials): Promise<Readonly<{ accountId: string }> | null> {
  const { context } = request;
  const binding = context.externalActionExecutionAuthorization?.binding;
  const caller = binding?.sessionPluginChild;
  const session = binding?.sessionActionOrigin?.caller;
  const accountId = readAccountIdFromToken(credentials.token);
  if (!caller?.answeredAskId || !caller.sourceCustody || session?.kind !== 'session' || !accountId
    || request.action.pluginId !== caller.pluginId || !isOwnSessionPluginStep(context, accountId)) return null;
  const ask = await createCliApprovalsArtifactStore({ credentials, serverId: context.serverId ?? undefined, serverIdentityId: context.serverIdentityId })
    .targetActionApprovalsGet({ artifactId: caller.answeredAskId })
    .catch((error: unknown) => { logger.debug('[ExternalAction] The Ask a plugin step names could not be read', error); return null; });
  const origin = ask?.executionOriginV1;
  const action = { pluginId: caller.pluginId, localId: caller.contributionLocalId };
  const approvedBy = ask && readApprovingPersonV1(ask);
  if (!ask || ask.status !== 'executing' || !isApprovalPersonReviewedV1(ask) || !approvedBy
    || origin?.accountId !== accountId || origin.actionRequestAttributionV1?.requester?.accountId !== accountId
    || origin.caller.kind !== 'session' || origin.caller.sessionId !== session.sessionId
    || !pluginSourceCustodyEqual(ask.sourceCustody, caller.sourceCustody)
    || ask.subjectFingerprint !== fingerprintPluginActionCurrentIntent({ input: request.input, surface: ask.requestedSurface, invocationSurface: ask.requestedSurface,
      policy: { qualifiedId: formatQualifiedPluginActionId(action), environmentApprovalScope: ask.environmentApprovalScope ?? undefined } })) return null;
  return approvedBy;
}
