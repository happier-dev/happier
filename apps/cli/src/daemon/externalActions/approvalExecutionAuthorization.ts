import { signCliMachineInstallationMessage } from '@/api/encryption/native25519';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentVersionSaveInputV1Schema } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { projectExternalActionMachineRuntimeDemandV1, readExternalActionRequesterAccountContentDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { isExternalActionAuthorizationBoundToEnvelope } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { classifyOwnEncryptedApprovalKeyEvidenceV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalOriginFailure } from '@happier-dev/protocol/approvals/approvalStaleReason';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openInstalledControllerCodec, readOwnInstallationRecipient, withInstallationXWing } from './openInstalledControllerCodec';
import { openManagedCreationActionCodecV1, usesManagedControllerExternalActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { projectExternalActionRequesterHttpAuthorization, readReviewedExternalActionInput } from '@/api/externalActionExecutionAuthorization';
import type { CurrentMachineExecutionOriginContext } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import { admitAcceptedWorkflowRunAuthorization } from '@/daemon/sessionEncryption/acceptedWorkflowRunAuthorization';
import { retainVerifiedExternalActionRequester } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { openOwnLimitedTokenRequest, type ProvenOwnLimitedToken } from '@/daemon/sessionEncryption/ownMachineAccountKeys';
import { readRequesterAccountActionsSettings, retainApprovedAskPluginData, type RequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { isManagedEnrollmentPolicyChildAccountCustody, isOriginalOwnAccountActionCustody, readOriginalRequesterSessionCustodyId } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { admitOwnAccountAction, keepsOpenedTokenDeploymentRoot, prepareApiTokenDeploymentAccountProjection } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { retainApiTokenDeploymentContentAccess } from '@/auth/apiTokenDeploymentCustody';
import { allowsApiTokenContentDelegation } from '@happier-dev/protocol/auth/accountApiTokenCredentialV1';
import { openExternalActionApprovalKeyEvidenceV2, openExternalActionRequestV2, projectExternalActionEncryptionBindingV2,
  type ExternalActionApiTokenContentAccessV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import type { PrepareExternalActionRequesterAccountContext, ResolveExternalActionEncryption } from './executeExternalAction';
import { projectInstalledAccountEncryption } from './installedAccountEncryption';
import { prepareNestedApprovalKeyEvidence, projectApprovalRootKeyEvidence, sealApprovalRootKeyEvidence } from './approvalRootKeyEvidence';
import { createCredentialedWorkflowActionAdmissionReader } from '../workflows/workflowActionAdmission';
import { readWorkflowSessionStartRuntime } from '../workflows/workflowSessionStartAdmission';

type Authorization = NonNullable<ActionExecutorContext['externalActionExecutionAuthorization']>;

function readPreparedSaveKeyEvidence(binding: Authorization['binding'], input: unknown) {
  if (binding.actionId !== DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1 || !('authentication' in binding)
    || (binding.authentication.kind !== 'account' && binding.authentication.kind !== 'terminal')
    || !binding.sessionActionOrigin || binding.accountEncryptionMode !== 'e2ee'
    || binding.accountId !== binding.custodianAccountId) return undefined;
  const saved = DeploymentVersionSaveInputV1Schema.safeParse(input);
  if (!saved.success || !saved.data.content || saved.data.environmentId !== binding.environmentId) return undefined;
  return { requestEnvelopeDigest: binding.requestEnvelopeDigest, environmentId: saved.data.environmentId, content: saved.data.content };
}

/** Exchange the admitted draft transport for Account-key evidence of the exact reviewed reference. */
export function prepareDeploymentSaveApprovalKeyEvidence(
  authorization: Authorization,
  envelope: NonNullable<ActionExecutorContext['originalActionEnvelope']>,
  credentials: Parameters<typeof projectInstalledAccountEncryption>[0],
): NonNullable<ActionExecutorContext['prepareDeploymentSaveApprovalKeyEvidence']> {
  return preparedInput => {
    const { binding } = authorization;
    const input = readPreparedSaveKeyEvidence(binding, preparedInput);
    if (!input || envelope.v !== 2 || envelope.invocationKeys || envelope.managedCreationCodec || authorization.invocationTransportKey
      || !isExternalActionAuthorizationBoundToEnvelope(binding, { actionId: binding.actionId, machineId: binding.machineId, envelope })) {
      return undefined;
    }
    const encryption = projectInstalledAccountEncryption(credentials);
    if (!encryption?.accountContentEncryption) return undefined;
    const transport = { binding: projectExternalActionEncryptionBindingV2(binding), material: encryption.material,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 };
    const opened = openExternalActionRequestV2({ ...transport, envelope });
    if (!opened || !DeploymentVersionSaveInputV1Schema.safeParse(opened.input).data?.draft) return undefined;
    return sealApprovalRootKeyEvidence({ authorization, envelope, material: encryption.material, input });
  };
}

/** Reacquire the ingress owner's private custody after decoding an approval. */
export function createDaemonApprovalExecutionAuthorizationPreparer(input: Readonly<{
  machineId: string;
  serverId: string;
  serverBaseUrl: string;
  resolveCurrentMachineExecutionOriginContext?: (signal?: AbortSignal) => Promise<CurrentMachineExecutionOriginContext | null>;
  requesterAccountContext?: RequesterAccountActionContext;
  prepareRequesterAccountContext?: PrepareExternalActionRequesterAccountContext;
  /** Signed native Workflow custody already reopened by the exact approval origin. */
  prepareWorkflowRequester?: (request: Parameters<NonNullable<ActionExecutorDeps['prepareApprovalExecutionAuthorization']>>[0]) =>
    Pick<NonNullable<Awaited<ReturnType<NonNullable<ActionExecutorDeps['prepareApprovalExecutionAuthorization']>>>>,
      'authorization' | 'actionsSettings'> & Readonly<{ runId: string }> | undefined;
  resolveEncryption?: ResolveExternalActionEncryption;
  installedAccountId?: string | null;
  receivingCustody: Parameters<typeof admitOwnAccountAction>[0]['receivingCustody'];
  /** Snapshot from this admitted requester's Account/Home owner, never the deciding caller's policy. */
  readAdmittedRequesterActionsSettings?: (request: Parameters<NonNullable<ActionExecutorDeps['prepareApprovalExecutionAuthorization']>>[0]) =>
    Promise<ActionExecutorContext['actionsSettings'] | null>;
  daemonWorkSignal: AbortSignal;
}>): NonNullable<ActionExecutorDeps['prepareApprovalExecutionAuthorization']> {
  type Request = Parameters<NonNullable<ActionExecutorDeps['prepareApprovalExecutionAuthorization']>>[0];
  type Prepared = NonNullable<Awaited<ReturnType<NonNullable<ActionExecutorDeps['prepareApprovalExecutionAuthorization']>>>>;
  type Reopened = Prepared & Readonly<{
    openedTokenInput?: unknown;
    accountKeyProofChecked?: true;
    openedCodec?: Parameters<typeof admitOwnAccountAction>[0]['openedCodec'];
  }>;
  const admitAccount = (binding: Request['authorization']['binding'], signal?: AbortSignal,
    evidence?: Pick<Parameters<typeof admitOwnAccountAction>[0], 'opened' | 'openedCodec' | 'limitedToken' | 'accountKeyProofChecked'>) =>
    admitOwnAccountAction({ binding, signal, installedAccountId: input.installedAccountId,
      receivingCustody: input.receivingCustody, ...evidence });
  const prepareRequesterContext = async ({ authorization, approvedAction, originalActionEnvelope, signal }: Request): Promise<Reopened | null> => {
    if ('credentialId' in authorization.binding) {
      // Artifact decoding drops private ports. Rebuild the same signed
      // HTTP custody used at ingress without lending Account credentials.
      const binding = authorization.binding;
      const installation = readInstallationIdentityIfExistsSync();
      const origin = await input.resolveCurrentMachineExecutionOriginContext?.(signal);
      if (!installation || installation.installationId !== binding.installationId
        || origin?.serverIdentityId !== binding.serverIdentityId
        || origin.machineId !== binding.machineId || binding.machineId !== input.machineId) return null;
      let projected = await projectExternalActionRequesterHttpAuthorization({ authorization,
        serverId: input.serverId, serverIdentityId: origin.serverIdentityId,
        serverHttpBaseUrl: input.serverBaseUrl, target: binding.target,
        installationId: installation.installationId, privateKey: installation.privateKey,
        ...(signal ? { signal } : {}),
      });
      if (!projected) return null;
      const plain = binding.accountEncryptionMode === 'plain' && !binding.sessionActionOrigin && !binding.workflowActionOrigin;
      let actionInput: unknown;
      let access: ExternalActionApiTokenContentAccessV2 | undefined;
      let accessSource: Parameters<typeof retainApiTokenDeploymentContentAccess>[2];
      let openedOwnTransport: Parameters<typeof admitOwnAccountAction>[0]['opened'];
      let limitedToken: ProvenOwnLimitedToken | undefined;
      let openedCodec: Reopened['openedCodec'];
      if (binding.accountId === input.installedAccountId && binding.accountEncryptionMode === 'e2ee'
        && usesManagedControllerExternalActionCodecV1(binding)) {
        const codec = await openInstalledControllerCodec({ authorization, machineId: input.machineId,
          installationId: installation.installationId, serverIdentityId: binding.serverIdentityId,
          installationPrivateKey: decodeBase64(installation.privateKey, 'base64url') });
        if (!codec) return null;
        openedCodec = { provenRequest: codec.provenRequest };
        if (originalActionEnvelope?.v === 2) {
          const opened = openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
            envelope: originalActionEnvelope, material: codec.material, binding: { serverIdentityId: binding.serverIdentityId,
              accountId: binding.accountId, credentialId: binding.credentialId, actionId: binding.actionId,
              requestId: binding.requestId, target: binding.target } });
          codec.material.machineKey.fill(0);
          if (!opened) return null;
          actionInput = opened.input;
        } else {
          codec.material.machineKey.fill(0);
          if (approvedAction?.actionId === binding.actionId) actionInput = approvedAction.actionArgs;
        }
      } else if (binding.accountEncryptionMode === 'e2ee' && originalActionEnvelope?.v === 2) {
        const encryption = await input.resolveEncryption?.(signal, projected);
        if (!encryption || encryption.serverIdentityId !== binding.serverIdentityId) return null;
        const limited = originalActionEnvelope.invocationKeys
          ? await openOwnLimitedTokenRequest({ envelope: originalActionEnvelope, binding, own: encryption, ...(signal ? { signal } : {}) }) : undefined;
        if (limited === null || limited && 'refusal' in limited) return null;
        limitedToken = limited;
        const opened = limited?.request ?? openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: originalActionEnvelope, material: encryption.material,
          binding: { serverIdentityId: binding.serverIdentityId, accountId: binding.accountId,
            credentialId: binding.credentialId, actionId: binding.actionId,
            requestId: binding.requestId, target: binding.target } });
        if (!opened) return null;
        if (!limited) openedOwnTransport = { encryption };
        actionInput = opened.input;
        access = limited ? undefined : opened.apiTokenContentAccess;
        const resolveAuthenticatedOwnAccountId = encryption.resolveAuthenticatedOwnAccountId;
        if (access && resolveAuthenticatedOwnAccountId) {
          accessSource = {
            requestCiphertext: originalActionEnvelope.payload.c,
            contentRoot: encryption.material.contentRoot,
            resolveAccountId: () => resolveAuthenticatedOwnAccountId(signal),
          };
        }
      } else {
        if (originalActionEnvelope?.v === 1) actionInput = originalActionEnvelope.input;
        else if (approvedAction?.actionId === binding.actionId) actionInput = approvedAction.actionArgs;
      }
      const openedOwnAccountRoot = await admitAccount(binding, signal, { opened: openedOwnTransport, limitedToken, openedCodec });
      if (openedOwnAccountRoot === null) return null;
      const contentDemand = readExternalActionRequesterAccountContentDemandV1({
        actionId: binding.actionId, input: actionInput, target: binding.target,
      });
      // The stored request may come from an older client; replay admits its access by the ingress rule.
      if (openedOwnAccountRoot || !allowsApiTokenContentDelegation(contentDemand, binding.accountId === binding.custodianAccountId)) access = undefined;
      // Rebuild the ingress owner's projection from the stored binding. It owns
      // keyless metadata and typed content refusal as well as PAT content custody.
      projected = Object.defineProperties({ ...projected }, Object.getOwnPropertyDescriptors(projected));
      const releaseAccess = access ? retainApiTokenDeploymentContentAccess(projected, access, accessSource) : undefined;
      try {
        const content = await prepareApiTokenDeploymentAccountProjection(projected, signal,
          { ...(contentDemand === true && !limitedToken ? {} : { metadataOnly: true as const }),
            ...(limitedToken ? { limitedToken } : {}),
            ...(limitedToken?.sessionDataKey ? { exactSessionKey: limitedToken.sessionDataKey } : {}),
            ...(openedOwnAccountRoot ? { openedOwnAccountRoot } : {}) });
        if (!content) {
          releaseAccess?.();
          return !plain && !access && !openedOwnAccountRoot ? { authorization: projected, openedTokenInput: actionInput } : null;
        }
        return { authorization: projected, openedTokenInput: actionInput, dispose: async () => { content.dispose(); releaseAccess?.(); } };
      } catch (error) {
        releaseAccess?.();
        throw error;
      }
    }
    // Controller codecs carry no Account credentials. Reopen their exact
    // admitted root with the same purpose owner used at native ingress.
    if (authorization.requesterAccountContext
      && (authorization.binding.accountId !== authorization.binding.custodianAccountId
        || authorization.providerDescribeCodec || usesManagedControllerExternalActionCodecV1(authorization.binding))) {
      const installation = readInstallationIdentityIfExistsSync();
      const codec = installation && await openInstalledControllerCodec({ authorization, machineId: input.machineId,
        installationId: installation.installationId, serverIdentityId: authorization.binding.serverIdentityId,
        installationPrivateKey: decodeBase64(installation.privateKey, 'base64url') });
      if (codec) {
        codec.material.machineKey.fill(0);
        return { authorization, openedCodec: { provenRequest: codec.provenRequest } };
      }
    }
    // Replay consumes first admission's custody, including an own-Account
    // Workflow child. A Session-origin enrollment policy child carries the
    // guest's own custody from ingress into replay.
    if (!authorization.requesterAccountContext && !isOriginalOwnAccountActionCustody(authorization.binding)
      && !isManagedEnrollmentPolicyChildAccountCustody(authorization.binding)
      && readOriginalRequesterSessionCustodyId(authorization.binding) === null) {
      const binding = authorization.binding;
      const requester = input.requesterAccountContext;
      if (!requester || !('authentication' in binding)
        || (binding.authentication.kind !== 'account' && binding.authentication.kind !== 'terminal')
        || binding.sessionActionOrigin || binding.workflowActionOrigin
        || binding.accountId !== requester.authorization.binding.accountId
        || binding.serverIdentityId !== requester.authorization.binding.serverIdentityId
        || binding.machineId !== input.machineId) return { authorization };
      // Stored approval provenance has no credential box. The deciding
      // invocation already holds this requester's admitted private custody;
      // rehydrate the unchanged root through the incumbent ingress owner.
      const installation = readInstallationIdentityIfExistsSync();
      if (!installation || installation.installationId !== binding.installationId) return null;
      const sealed = await requester.authorization.requesterAccountProjection?.sealRequesterAccountContext?.({
        authorization, purpose: { kind: 'external_action' },
        ...await readOwnInstallationRecipient(installation),
      });
      if (!sealed) return null;
      authorization = sealed;
    }
    const prepared = await input.prepareRequesterAccountContext?.({ authorization, approvedAskReplay: true,
      ...(signal ? { signal } : {}) });
    if (!prepared) return null;
    const { actionsSettings, ...preparedContext } = prepared;
    // Replay already treats null as absent; do not substitute host policy.
    return { ...preparedContext, ...(actionsSettings == null ? {} : { actionsSettings }) };
  };
  return async request => {
    const workflowRequester = input.prepareWorkflowRequester?.(request);
    // A step that signed its own request was admitted at the ingress. Its replay takes the same access from there,
    // once the Run's own requester is proven; every other step keeps the Run's custody.
    const requesterContext: Awaited<ReturnType<typeof prepareRequesterContext>> =
      workflowRequester && !request.authorization.binding.workflowActionOrigin ? workflowRequester : await prepareRequesterContext(request);
    const stopped = [request.signal, input.daemonWorkSignal].find(signal => signal?.aborted);
    if (stopped) {
      // Stopping is no refusal: the saved consent stays for the next replay.
      await requesterContext?.dispose?.();
      throw stopped.reason;
    }
    if (!requesterContext) return null;
    const { openedTokenInput, accountKeyProofChecked, openedCodec, ...prepared } = requesterContext;
    try {
      let authorization = prepared.authorization;
      const binding = authorization.binding;
      const installation = readInstallationIdentityIfExistsSync();
      const origin = await input.resolveCurrentMachineExecutionOriginContext?.(request.signal);
      // Routed roots keep their incumbent native owner; they cannot acquire
      // this installed receiver's ordinary filesystem custody.
      if (!installation || installation.installationId !== binding.installationId
        || binding.machineId !== input.machineId || origin?.machineId !== binding.machineId
        || origin.serverIdentityId !== binding.serverIdentityId) {
        if (!authorization.invocationTransportKey) return prepared;
        await prepared.dispose?.();
        return null;
      }
      let prepareChildEvidence: ActionExecutorContext['prepareNestedApprovalKeyEvidence'];
      if (!('credentialId' in binding) && binding.accountId === input.installedAccountId) {
        const original = request.authorization;
        const envelope = request.originalActionEnvelope;
        const opening = { authorization: original, machineId: input.machineId, installationId: installation.installationId,
          serverIdentityId: binding.serverIdentityId, installationPrivateKey: decodeBase64(installation.privateKey, 'base64url') };
        // A Workflow step's requester proved the Account when their Run was accepted. The step's Ask isn't asked for it again.
        let evidence: Parameters<typeof admitAccount>[2] = {
          accountKeyProofChecked: workflowRequester ? true : accountKeyProofChecked, openedCodec };
        if (!openedCodec && (original.providerDescribeCodec || usesManagedControllerExternalActionCodecV1(binding))) {
          const codec = await openInstalledControllerCodec(opening);
          if (!codec) { await prepared.dispose?.(); return null; }
          codec.material.machineKey.fill(0);
          evidence = { openedCodec: { provenRequest: codec.provenRequest } };
        } else if (!openedCodec && envelope?.managedCreationCodec) {
          const codec = await withInstallationXWing(opening, installationXWing =>
            openManagedCreationActionCodecV1({ ...opening, envelope, installationXWing, includeInvocation: true }));
          if (!codec) { await prepared.dispose?.(); return null; }
          codec.material?.machineKey.fill(0);
          evidence = { openedCodec: {} };
        } else if (request.proposalKeyEvidence) {
          // Origin currentness already verified the installation's signature over the reviewed input and authorization token.
          const proof = request.proposalKeyEvidence;
          const encryption = await input.resolveEncryption?.(request.signal, original);
          const evidenceKind = !workflowRequester && request.approvedAction
            && classifyOwnEncryptedApprovalKeyEvidenceV1(original, request.approvedAction.actionId, undefined, proof);
          const exactProposal = evidenceKind === 'session_proposal'
            && isExternalActionAuthorizationBoundToEnvelope(binding, { actionId: binding.actionId,
              machineId: input.machineId, envelope: proof });
          const savedReference = request.approvedAction?.actionId === DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1
            ? readPreparedSaveKeyEvidence(binding, request.approvedAction.actionArgs) : undefined;
          const expectedProof = savedReference ?? (evidenceKind === 'nested_action' ? projectApprovalRootKeyEvidence(binding) : undefined);
          const opened = !envelope && !proof.invocationKeys && !proof.managedCreationCodec && !original.invocationTransportKey
            && (exactProposal || expectedProof) && encryption?.accountContentEncryption
            && encryption.serverIdentityId === binding.serverIdentityId
            ? expectedProof
              ? openExternalActionApprovalKeyEvidenceV2({ envelope: proof, material: encryption.material,
                  binding: projectExternalActionEncryptionBindingV2(binding) })
              : openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                  envelope: proof, material: encryption.material, binding: projectExternalActionEncryptionBindingV2(binding) })
            : null;
          if (!encryption || !opened || (expectedProof && !sameStrictJsonValue(opened.input, expectedProof))) {
            throw createActionExecuteFailureError(buildApprovalOriginFailure('proposal_key_evidence_unavailable'));
          }
          evidence = { opened: { encryption } };
          if (evidenceKind === 'nested_action' && !savedReference) {
            prepareChildEvidence = root => root.token === original.token ? proof : undefined;
          }
        } else if (!openedCodec && envelope?.v === 2 && envelope.target && !accountKeyProofChecked && !original.invocationTransportKey) {
          const encryption = await input.resolveEncryption?.(request.signal, original);
          if (encryption?.accountContentEncryption && encryption.serverIdentityId === binding.serverIdentityId
            && openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
              envelope, material: encryption.material, binding: { serverIdentityId: binding.serverIdentityId,
                accountId: binding.accountId, actionId: binding.actionId, requestId: binding.requestId,
                target: envelope.target, authentication: { kind: binding.authentication.kind, tokenEpoch: binding.authentication.tokenEpoch } } })) {
            evidence = { opened: { encryption } };
            if (input.receivingCustody.kind === 'account') {
              prepareChildEvidence = prepareNestedApprovalKeyEvidence(original, envelope, encryption.material, false);
            }
          }
        }
        await admitAccount(binding, request.signal, evidence);
      }
      const isCurrent = async () => {
        if (request.signal?.aborted || input.daemonWorkSignal.aborted
          || readInstallationIdentityIfExistsSync()?.installationId !== installation.installationId) return false;
        const currentOrigin = await input.resolveCurrentMachineExecutionOriginContext?.(request.signal);
        // Preparation above is this replay's Home admission and the approval
        // owner verifies the signed actual effect; replay work keeps local cancel.
        return currentOrigin?.machineId === binding.machineId && currentOrigin.serverIdentityId === binding.serverIdentityId
          && !request.signal?.aborted && !input.daemonWorkSignal.aborted;
      };
      // Durable approval content retains the signed root, not its private HTTP
      // port. The replay owner verified that root before this preparation.
      if (!authorization.requesterHttpProjection) {
        const projected = await projectExternalActionRequesterHttpAuthorization({ authorization,
          serverId: input.serverId, serverIdentityId: origin.serverIdentityId,
          serverHttpBaseUrl: input.serverBaseUrl, target: binding.target,
          installationId: installation.installationId, privateKey: installation.privateKey,
          isCurrent, rootAdmitted: true, ...(request.signal ? { signal: request.signal } : {}),
        });
        if (!projected) { await prepared.dispose?.(); return null; }
        authorization = projected;
      }
      authorization = retainVerifiedExternalActionRequester({ authorization, isCurrent,
        ...(openedTokenInput !== undefined && keepsOpenedTokenDeploymentRoot(binding)
          ? { openedCiDeploymentRoot: structuredClone(openedTokenInput) } : {}) });
      // The approved step names its Run to Home, as a step without an Ask does.
      if (workflowRequester) authorization = admitAcceptedWorkflowRunAuthorization(authorization, workflowRequester.runId);
      if (authorization.invocationTransportKey && await readReviewedExternalActionInput({ authorization,
        envelope: request.originalActionEnvelope, ...(request.signal ? { signal: request.signal } : {}) }) == null) {
        await prepared.dispose?.();
        return null;
      }
      const actionsSettings = workflowRequester ? workflowRequester.actionsSettings : authorization.invocationTransportKey ? undefined
        : readRequesterAccountActionsSettings(authorization)
          ?? prepared.actionsSettings ?? await input.readAdmittedRequesterActionsSettings?.({ ...request, authorization });
      let workflowSessionStartRuntime = request.workflowSessionStartRuntime;
      if (binding.workflowActionOrigin?.sessionStartLeaf && !workflowSessionStartRuntime) {
        const credentials = input.receivingCustody.kind === 'account'
          ? input.receivingCustody.readOwnWorkflowRunCredentials?.(binding.accountId) : undefined;
        const runId = binding.workflowActionOrigin.runId;
        const admission = credentials && await createCredentialedWorkflowActionAdmissionReader({
          credentials, serverHttpBaseUrl: input.serverBaseUrl,
        })({ runId, context: { actionRequestId: binding.requestId, externalActionExecutionAuthorization: authorization,
          signal: request.signal }, phase: 'approval_replay' });
        workflowSessionStartRuntime = (admission && await readWorkflowSessionStartRuntime(admission)) ?? undefined;
        if (!workflowSessionStartRuntime) { await prepared.dispose?.(); return null; }
      }
      const decidingRequester = input.requesterAccountContext;
      const approvedAsk = decidingRequester?.invocation?.requesterPolicy?.approvedAsk;
      const decision = decidingRequester?.authorization.binding.approvalDecisionAdmission;
      if (decidingRequester && approvedAsk && decision?.decision === 'approve'
        && approvedAsk.artifactId === decision.artifactId && approvedAsk.actionId === request.approvedAction?.actionId) {
        retainApprovedAskPluginData(authorization, decidingRequester.authorization);
      }
      return { ...prepared, ...(actionsSettings ? { actionsSettings } : {}),
        ...(prepareChildEvidence ? { prepareNestedApprovalKeyEvidence: prepareChildEvidence } : {}),
        ...(workflowSessionStartRuntime ? { workflowSessionStartRuntime } : {}),
        signExternalActionApprovalInput: ({ actionId, input: approvedInput, target, requesterConfirmation, sessionTargetsV1 }) =>
          signExternalActionApprovalInputV1({ authorizationToken: authorization.token,
            actionId, input: approvedInput, target, privateKey: installation.privateKey,
            ...(requesterConfirmation ? { requesterConfirmation } : {}),
            ...(sessionTargetsV1 ? { sessionTargetsV1 } : {}) }, signCliMachineInstallationMessage),
        authorization };
    } catch (error) {
      await prepared.dispose?.();
      throw error;
    }
  };
}
