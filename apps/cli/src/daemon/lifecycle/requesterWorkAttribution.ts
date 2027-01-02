import type { RpcHandlerContext, RpcLocalActionContext } from '@/api/rpc/types';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { projectDaemonSpawnUnavailable, type SpawnSessionOptions, type SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { rethrowRequesterHomeReadFailure } from '../sessionEncryption/requesterCurrentness';
import { isOriginalAccountActionCustody } from '../sessionEncryption/requesterAccountActionProjection';
import { readRequesterAccountActionTransportContext } from '../sessionEncryption/requesterAccountActionContext';
import { readHostReviewedChildOriginalAuthorizationV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isOriginalExternalActionCustody } from '@happier-dev/protocol/actions/externalActionBindingAuthority';
import { deriveAdmittedDetachedReviewIdV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { RequesterWorkAttributionV1Schema, type RequesterWorkAttributionV1 } from '@happier-dev/protocol/machines/requesterWorkAttributionV1';
import { matchesAdmittedReviewVerificationSuggestion } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
export { RequesterWorkAttributionV1Schema, RequesterWorkAttributionStoredReadV1Schema,
  type RequesterWorkAttributionV1 } from '@happier-dev/protocol/machines/requesterWorkAttributionV1';

/** Stamp the held Home identity; a resource target's serverId is a local profile alias. */
export function projectDaemonRequesterWorkAttribution(target: Readonly<{
  serverId: string; custodianAccountId: string; machineId: string; installationId: string;
}> | null, homeServerIdentityId: string | null): RequesterWorkAttributionV1 | null {
  return target && homeServerIdentityId ? { serverId: homeServerIdentityId, accountId: target.custodianAccountId,
    machineId: target.machineId, installationId: target.installationId } : null;
}

/** Carry already-admitted requester facts into host-owned work, never public RPC input. */
export function projectRpcRequesterWorkAttribution(context: Readonly<Partial<Pick<RpcHandlerContext,
  'signal' | 'machineAdmission' | 'callerInputAuthorization' | 'localActionContext' | 'requesterSessionBootstrap'>> & {
    requesterWorkAttributionV1?: RequesterWorkAttributionV1;
    authenticatedLocalRootCustody?: RpcLocalActionContext['authenticatedLocalRootCustody'];
  }> | undefined, serverId?: string): RequesterWorkAttributionV1 | undefined {
  const admission = context?.machineAdmission;
  const binding = context?.callerInputAuthorization?.binding;
  const localRoot = context?.authenticatedLocalRootCustody ?? context?.localActionContext?.authenticatedLocalRootCustody;
  // The authenticated Machine stamp wins over any in-process inherited context.
  const candidate = admission ? { serverId, accountId: admission.actorAccountId,
    machineId: admission.machineId, installationId: admission.installationId }
    : binding ? { serverId: serverId ?? binding.serverIdentityId, accountId: binding.accountId,
      machineId: binding.machineId, installationId: binding.installationId }
    : localRoot ? { serverId: serverId ?? localRoot.serverIdentityId, accountId: localRoot.accountId,
      machineId: localRoot.machineId, installationId: localRoot.installationId }
    : context?.requesterWorkAttributionV1 ?? context?.localActionContext?.requesterWorkAttributionV1
      ?? context?.requesterSessionBootstrap?.attribution;
  const parsed = RequesterWorkAttributionV1Schema.safeParse(candidate);
  return parsed.success ? Object.freeze(parsed.data) : undefined;
}

/** Project the Account from host-admitted Action authority. Transport custody is checked separately. */
export function readAdmittedActionRequesterAccountId(
  context: import('@/rpc/handlers/_actionDispatchAdapter').RpcActionExecutorContext | undefined,
  externalAuthorization?: ActionExecutorContext['externalActionExecutionAuthorization'],
): string | undefined {
  return context?.admittedSavedHealthCheck?.accountId
    ?? externalAuthorization?.binding.accountId
    ?? context?.externalActionExecutionAuthorization?.binding.accountId
    ?? context?.callerInputAuthorization?.binding.accountId
    ?? context?.machineAdmission?.actorAccountId
    ?? context?.admittedHostWorkflowRequester?.actorAccountId
    ?? context?.authenticatedLocalRootCustody?.accountId
    ?? projectRpcRequesterWorkAttribution(context, context?.serverId ?? undefined)?.accountId
    ?? (carriesNonLocalRequesterAuthority(context) ? undefined : context?.runtimeAccountId);
}

/**
 * This Session's owner receipt names the host's own Account, so a request that carries nothing else is the owner's own.
 * Any other requester authority on it stays, and decides who asks.
 */
export function withoutSessionOwnerReceipt(
  sessionId: string | null,
  context: import('@/rpc/handlers/_actionDispatchAdapter').RpcActionExecutorContext | undefined,
): import('@/rpc/handlers/_actionDispatchAdapter').RpcActionExecutorContext | undefined {
  const { rpcSessionAuthorization: receipt, ...withoutReceipt } = context ?? {};
  return sessionId !== null && receipt?.kind === 'session.write' && receipt.authority === 'sessionOwner'
    && receipt.sessionId === sessionId ? withoutReceipt : context;
}

/** Principal equality only; the caller must still verify the admission's currentness. */
export function isCustodianMachineAdmission(admission: Pick<NonNullable<RpcHandlerContext['machineAdmission']>,
  'actorAccountId' | 'custodianAccountId'>): boolean {
  return admission.actorAccountId === admission.custodianAccountId;
}

export type CustodianRequesterAdmissionFacts = Readonly<{
  /** The Account the admitted work is attributed to, when it can differ from the admission's actor. */
  accountId?: string;
  /** The Home-signed Machine grant the requester's work was admitted with. */
  machineAdmission: Pick<NonNullable<RpcHandlerContext['machineAdmission']>, 'actorAccountId' | 'custodianAccountId'>
    | null | undefined;
}>;

/** The admitted requester is this Machine's custodian acting as themself. No admission is no custody. */
export function isCustodianRequesterAdmission(facts: CustodianRequesterAdmissionFacts): boolean {
  const admission = facts.machineAdmission;
  return !!admission && isCustodianMachineAdmission(admission)
    && (facts.accountId === undefined || facts.accountId === admission.actorAccountId);
}

/** Read the installed Account custody recorded on admitted Machine and Action work. */
export function hasInstalledRuntimeAccountCustody(
  admission: ActionExecutorContext['machineAdmission'],
  ...authorizations: ReadonlyArray<ActionExecutorContext['externalActionExecutionAuthorization']>
): boolean {
  return (!admission || isCustodianMachineAdmission(admission))
    && authorizations.every(authorization => !authorization
      || authorization.binding.accountId === authorization.binding.custodianAccountId);
}

/** C41 owns Machine permission. This only prevents borrowing a different Account's credentials. */
export async function canUseCustodianAccountForMachineRequest(context: Pick<RpcHandlerContext,
  'machineAdmission' | 'verifyMachineAdmissionCurrent'> & Readonly<{ signal?: AbortSignal }> | undefined): Promise<boolean> {
  return (!context?.machineAdmission || isCustodianMachineAdmission(context.machineAdmission))
    && await isMachineCredentialCurrent(context);
}

async function isMachineCredentialCurrent(
  context: Parameters<typeof canUseCustodianAccountForMachineRequest>[0],
): Promise<boolean> {
  if (!context?.machineAdmission) return !context?.signal?.aborted;
  if (context.signal?.aborted || !context.verifyMachineAdmissionCurrent) return false;
  try { return await context.verifyMachineAdmissionCurrent() && !context.signal?.aborted; }
  catch { return false; }
}

/**
 * True when ingress carries requester, external, API-token, Session-scoped or
 * requester-Session authority. Credential reuse additionally distinguishes
 * original own Account custody in canUseLocalRuntimeAccount.
 */
export function carriesNonLocalRequesterAuthority(context: Readonly<{
  callerInputAuthorization?: unknown; externalActionExecutionAuthorization?: unknown; externalActionCredential?: unknown;
  sessionActionOrigin?: unknown; rpcSessionAuthorization?: unknown; requesterSessionBootstrap?: unknown;
}> | undefined): boolean {
  return context?.callerInputAuthorization !== undefined || context?.externalActionExecutionAuthorization !== undefined
    || context?.externalActionCredential !== undefined || context?.sessionActionOrigin !== undefined
    || context?.rpcSessionAuthorization !== undefined || context?.requesterSessionBootstrap !== undefined;
}

/** Only work for this runtime's own Account can borrow its local credentials. */
export async function canUseLocalRuntimeAccount(
  context: (ActionExecutorContext & Pick<RpcHandlerContext, 'callerInputAuthorization' | 'requesterSessionBootstrap'>) | undefined,
  localAccountId: string | null,
  serverId?: string,
  options?: Readonly<{ requireOriginatingAttribution?: boolean }>,
): Promise<boolean> {
  if (localAccountId === null) return false;
  const bootstrap = context?.requesterSessionBootstrap;
  // A claimed Workflow approval replay carries the custodian's own admitted bootstrap.
  // Machine custody and original-authority checks still apply to every remaining carrier.
  const ownWorkflowBootstrap = Boolean(
    context?.executionRunWorkflowRunId && context.machineAdmission
    && bootstrap?.allowNativeAccountCredentials === true && bootstrap.attribution.accountId === localAccountId,
  );
  const authorityContext = ownWorkflowBootstrap && context
    ? (({ requesterSessionBootstrap: _admittedWorkflowRequester, ...rest }) => rest)(context)
    : context;
  return hasOriginalRuntimeAccountAuthorities(authorityContext, localAccountId)
    && await canUseAttributedRuntimeAccount(authorityContext, localAccountId, serverId, 'machine',
      options?.requireOriginatingAttribution);
}

export function hasOriginalRuntimeAccountAuthorities(
  context: Parameters<typeof canUseLocalRuntimeAccount>[0],
  localAccountId: string,
): boolean {
  const { externalActionExecutionAuthorization, callerInputAuthorization, ...independentAuthority } = context ?? {};
  if (carriesNonLocalRequesterAuthority(independentAuthority)) return false;
  // Inspect both verified carriers without changing the context passed to work.
  // Original own custody cannot erase an independently narrowed caller scope.
  for (const authorization of [externalActionExecutionAuthorization, callerInputAuthorization]) {
    if (authorization && (!isOriginalAccountActionCustody(authorization.binding)
      || authorization.binding.accountId !== localAccountId)) return false;
  }
  return true;
}

/** Select the same claimed Workflow requester the coordinator uses for its own Review. */
export function readWorkflowReviewVerifierRequester(
  context: (ActionExecutorContext & Pick<RpcHandlerContext, 'requesterSessionBootstrap' | 'sessionActionOrigin'>) | undefined,
) {
  const bootstrap = context?.requesterSessionBootstrap;
  const admission = context?.machineAdmission;
  if (!context?.reviewVerification || !context.executionRunWorkflowRunId || context.sessionActionOrigin || !admission
    || !bootstrap || bootstrap.attribution.accountId !== admission.actorAccountId
    || bootstrap.attribution.machineId !== admission.machineId
    || bootstrap.attribution.installationId !== admission.installationId) return undefined;
  return bootstrap;
}

/**
 * The internal step a plugin Action hands its work to, in the person's own Session on their own computer. Home signed
 * the step together with its plugin and its turn. A turn another person sent, or nobody, keeps its narrower access.
 */
export function isOwnSessionPluginStep(context: NonNullable<Parameters<typeof canUseLocalRuntimeReviewAccount>[0]>, localAccountId: string): boolean {
  const { externalActionExecutionAuthorization: authorization, ...independentAuthority } = context;
  if (!authorization || carriesNonLocalRequesterAuthority(independentAuthority)) return false;
  const { binding } = authorization;
  // Rebinding the Home request for the step copies the authorization, so its token and binding identify the admitted root.
  const admitted = readRequesterAccountActionTransportContext(authorization)?.authorization;
  return binding.sessionPluginChild !== undefined
    && binding.sessionActionOrigin?.actionRequestAttributionV1?.requester?.accountId === localAccountId
    && binding.accountId === localAccountId
    && context.machineAdmission?.actorAccountId === localAccountId
    && admitted?.token === authorization.token && sameStrictJsonValue(admitted.binding, binding);
}

/** Review ports consume own-Account custody from the admitted Session or Workflow. */
export async function canUseLocalRuntimeReviewAccount(
  context: (ActionExecutorContext & Pick<RpcHandlerContext, 'callerInputAuthorization' | 'requesterSessionBootstrap' | 'sessionActionOrigin'>) | undefined,
  localAccountId: string | null,
  serverId?: string,
  action?: Readonly<{ id: string; input: unknown }>,
): Promise<boolean> {
  if (context?.rpcSessionAuthorization?.authority === 'sessionOwner' && !context.sessionActionOrigin) {
    const { rpcSessionAuthorization: _owner, ...ownerContext } = context;
    // A signed Account action admitted by Home for this Session uses the
    // Session runner's credentials. Its Machine custodian can be another Account.
    if (ownerContext.callerInputAuthorization || ownerContext.externalActionExecutionAuthorization) {
      return localAccountId !== null && hasOriginalRuntimeAccountAuthorities(ownerContext, localAccountId)
        && await canUseAttributedRuntimeAccount(ownerContext, localAccountId, serverId, 'accountOwner');
    }
    return await canUseLocalRuntimeAccount(ownerContext, localAccountId, serverId);
  }
  if (context && localAccountId !== null && action?.id === 'reviews.comments.claimPublicationDispatch'
    && isOwnSessionPluginStep(context, localAccountId)) {
    return await canUseAttributedRuntimeAccount(context, localAccountId, serverId);
  }
  if (!context?.sessionActionOrigin) {
    const bootstrap = context?.requesterSessionBootstrap;
    if (context?.executionRunWorkflowRunId && context.machineAdmission) {
      const claimedWorkflow = context.actionCaller?.kind === 'workflowRun'
        && context.actionCaller.runId === context.executionRunWorkflowRunId;
      if (bootstrap?.attribution.accountId === localAccountId
        && (claimedWorkflow || bootstrap.allowNativeAccountCredentials || (action
          && matchesAdmittedReviewVerificationSuggestion(context.reviewVerification, action.id, action.input)
          && readWorkflowReviewVerifierRequester(context)))) {
        // The claimed Workflow carries the receiver's own-Account custody in its
        // bootstrap. Its Machine custodian can be another Account.
        const { requesterSessionBootstrap: _admittedWorkflowRequester, ...workflowContext } = context;
        return localAccountId !== null && hasOriginalRuntimeAccountAuthorities(workflowContext, localAccountId)
          && await canUseAttributedRuntimeAccount(workflowContext, localAccountId, serverId, 'accountOwner');
      }
      if (claimedWorkflow) {
        // A claimed Workflow coordinator runs with its requester's own credentials;
        // on a shared Machine, the Machine custodian can be another Account.
        return localAccountId !== null && hasOriginalRuntimeAccountAuthorities(context, localAccountId)
          && await canUseAttributedRuntimeAccount(context, localAccountId, serverId, 'accountOwner');
      }
    }
    return await canUseLocalRuntimeAccount(context, localAccountId, serverId);
  }
  const { externalActionExecutionAuthorization, callerInputAuthorization, sessionActionOrigin, ...independentAuthority } = context;
  if (!localAccountId || carriesNonLocalRequesterAuthority(independentAuthority)) return false;
  // The reviewed child may attach an exact-purpose HTTP view of the same
  // root. Its verified issuer proof retains the original private custody.
  const originalAuthorization = readHostReviewedChildOriginalAuthorizationV1(context) ?? externalActionExecutionAuthorization;
  const authorizations = [originalAuthorization, callerInputAuthorization].filter(authorization => authorization !== undefined);
  if (authorizations.length === 0) return false;
  for (const authorization of authorizations) {
    const custody = readRequesterAccountActionTransportContext(authorization);
    const binding = authorization.binding;
    if (custody?.authorization !== authorization
      || binding.accountId !== localAccountId
      || !('authentication' in binding)
      || binding.authentication.kind !== 'account' && binding.authentication.kind !== 'terminal'
      || binding.workflowActionOrigin
      || !sameStrictJsonValue(sessionActionOrigin, binding.sessionActionOrigin)) return false;
  }
  return await canUseAttributedRuntimeAccount(context, localAccountId, serverId, 'accountOwner');
}

/**
 * A person's API token never spends their Review access in general. Its own `review.start`, signed by Home, may save
 * into the one Review that this request created: that id follows from the signed request, so the caller can't
 * name an existing Review. Only its first round: repeating the same request after the person started another round
 * must not write into theirs.
 */
export async function canSaveOwnTokenReview(
  context: Parameters<typeof canUseLocalRuntimeReviewAccount>[0],
  localAccountId: string | null,
  serverId: string | undefined,
  reviewRound: Readonly<{ reviewId?: unknown; roundOrdinal?: unknown }> | undefined,
): Promise<boolean> {
  if (!context || localAccountId === null) return false;
  const { externalActionExecutionAuthorization, callerInputAuthorization, externalActionCredential, rpcSessionAuthorization,
    ...independentAuthority } = context;
  if (carriesNonLocalRequesterAuthority(independentAuthority)
    || rpcSessionAuthorization && rpcSessionAuthorization.authority !== 'sessionOwner') return false;
  const roots = [externalActionExecutionAuthorization, callerInputAuthorization].filter(root => root !== undefined);
  return roots.length > 0
    && roots.every(({ binding }) => 'credentialId' in binding && binding.actionId === REVIEW_START_ACTION_ID_V1
      && binding.accountId === localAccountId && isOriginalExternalActionCustody(binding)
      && (!externalActionCredential || externalActionCredential.accountId === binding.accountId
        && externalActionCredential.credentialId === binding.credentialId)
      && reviewRound?.roundOrdinal === 1 && reviewRound.reviewId === deriveAdmittedDetachedReviewIdV1(binding))
    // Also requires that the same person installed this computer.
    && await canUseAttributedRuntimeAccount(context, localAccountId, serverId);
}

async function canUseAttributedRuntimeAccount(
  context: Parameters<typeof canUseLocalRuntimeAccount>[0], localAccountId: string, serverId?: string,
  custody: 'machine' | 'accountOwner' = 'machine',
  requireOriginatingAttribution = false,
): Promise<boolean> {
  const attribution = projectRpcRequesterWorkAttribution(context, context?.serverId ?? serverId);
  if (requireOriginatingAttribution && !attribution) return false;
  const attributedAccountId = attribution?.accountId ?? context?.runtimeAccountId;
  return (attributedAccountId === undefined || attributedAccountId === localAccountId)
    && (custody === 'accountOwner' || hasInstalledRuntimeAccountCustody(context?.machineAdmission,
      context?.externalActionExecutionAuthorization, context?.callerInputAuthorization))
    && await isMachineCredentialCurrent(context);
}

/** Transient launch currentness supplied by the verified ingress, not by stored attribution. */
export async function isRequesterLaunchAdmissionCurrent(options: Pick<SpawnSessionOptions,
  'verifyRequesterMachineAdmissionCurrent'>): Promise<boolean> {
  if (!options.verifyRequesterMachineAdmissionCurrent) return true;
  try { return await options.verifyRequesterMachineAdmissionCurrent(); }
  catch (error) {
    rethrowRequesterHomeReadFailure(error);
    return false;
  }
}

/** One spawn-result projection for every fresh requester admission checkpoint. */
export async function resolveRequesterLaunchAdmissionFailure(options: Pick<SpawnSessionOptions,
  'verifyRequesterMachineAdmissionCurrent'>): Promise<Extract<SpawnSessionResult, { type: 'error' }> | null> {
  const refusal = projectDaemonSpawnUnavailable('requester_machine_admission_unavailable', 'Requester Machine admission unavailable');
  try { return await isRequesterLaunchAdmissionCurrent(options) ? null : refusal; }
  catch (error) {
    if (!isPluginError(error) || error.code !== 'project_requester_home_unavailable' || error.retryable !== true) return refusal;
    return { ...refusal, errorMessage: 'Requester Home is temporarily unavailable',
      errorDetail: { kind: 'requester_home_unavailable' } };
  }
}
