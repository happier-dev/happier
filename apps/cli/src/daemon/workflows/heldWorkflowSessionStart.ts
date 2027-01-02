import { exchangeAfterHomeReconnect, type HomeReadConnection } from '@/api/client/retryHomeOperation';
import { randomBytes as nodeRandomBytes } from 'node:crypto';

import { buildScopedSessionBirthMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import type { ActionExecutorContext, ActionPrepareResult } from '@happier-dev/protocol';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { createActionExecuteFailureError, isActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ExternalActionRequestEnvelopeV1Schema, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { deriveWorkflowStepSessionSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { areSessionMcpSelectionsEquivalent } from '@happier-dev/protocol/mcp/servers/sessionSelectionV1';
import { selectPromptStackSystemAppendEntriesV1 } from '@happier-dev/protocol/prompts/library/resolvePromptStackSystemAppendBlocksV1';
import { readLaunchValuesPresetIdV1 } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import { SESSION_ON_OTHERS_MACHINE_NOTICE_CODE_V1, type RunStartContentOmissionsV1, type SessionCapabilityNoticeV1 } from '@happier-dev/protocol/sessions/messages/sessionCapabilityNoticeV1';
import { listStartToolKeysV1 } from '@happier-dev/protocol/sessions/creation/restrictedStartToolServersV1';
import { readRestrictedRunStartProjectV1, selectStartSkills } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { readWorkflowRunLaunchProfileV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { SessionSecretGrantErrorV1Schema } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { checkRestrictedSpawnSessionRecipientV1, projectGuestInstallationRefusalV1, projectRestrictedSpawnPublicationFailureV1, publishRestrictedSpawnSessionKeyV1, publishRestrictedSpawnSessionV1, readRestrictedSpawnTeamSelectionV1, type RestrictedSpawnSelectedGrantV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { admitSessionSpawnNewActionInputV2, projectSessionSpawnNewActionInputV2, SessionSpawnNewMachineActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { deriveWorkflowSessionCreationTag, SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { createSessionOwnerMetadataV1, type SessionLifecycleStateReason } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readAuthoredSessionModelSelection, readTeamCredentialProviderModelSelection } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { projectSessionMessageCollectBirthV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { AccountRecipientKeyUnavailableError, requireAccountSealCurrentnessProofV1, type VerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { describeUnavailableWorkflowTeamModelV1, readWorkflowStepStartContentV1, readWorkflowStepTeamModelV1, describeWorkflowStepProviderRefusalV1, describeWorkflowStepSignInRefusalV1, nameSharedPoolStartFailureV1, projectWorkflowStepPoolSignInV1, readWorkflowStepAccountsV1, selectRunOwnAgentV1, selectRunStartEnvironmentV1, selectWorkflowStepSignInGrantsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { sealWorkflowStepSessionBirthV1, sealWorkflowStepSessionOwnerFactsV1 } from '@happier-dev/protocol/workflows/workflowStepSessionV1';

import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import axios from '@/api/client/credentialAxios';
import { createSessionDataKeyCipher } from '@/api/encryption';
import { requireOwnAccountSealRecipient } from '@/api/encryption/resourceDataKey';
import { mintExternalActionExecutionAuthorization } from '@/api/externalActionAuthorizationHttp';
import { projectExternalActionRequesterHttpAuthorization, type ExternalActionMachineRequestSigningKey } from '@/api/externalActionExecutionAuthorization';
import { matchesRestrictedPressedWorkflowRunV1 } from '@happier-dev/protocol/auth/authToken';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { describeTeamCredentialRefusal } from '@/cli/commands/session/shared/teamCredentialRefusalText';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { createRequesterAgentReads } from '@/session/creation/requesterAgentReads';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { retainRestrictedSessionBirthCarrier } from '@/daemon/sessionEncryption/restrictedSessionBirthCarrier';
import { readRestrictedSessionHttpAuthority } from '@/daemon/spawn/commitRestrictedDaemonSessionBirth';
import { encodeRequesterCredentials, type StoredCredentials } from '@/persistence';
import { refuseStartAgentV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { createDefaultPluginInstallationPublisherHeader } from '@/plugins/installations/publisherProof';
import { readDefaultSessionAgentTarget } from '@/session/creation/resolveSessionCreationAgentTarget';

import { deriveHeldWorkflowStepSessionId, readHeldWorkflowStartEnvironments, refreshHeldWorkflowStepPools, selectHeldWorkflowStepProvider } from './heldWorkflowStepSession';
import type { PressedWorkflowRunAdmission } from './heldWorkflowAction';
import { retainWorkflowStepPoolChoices, WorkflowSessionCompositionError } from './workflowConversation';
import type { WorkflowSessionStartup } from './sessionStepExecutor';

type StepAdmission = NonNullable<Parameters<WorkflowSessionStartup>[0]['actionAdmission']>;

type WorkflowStepTeamModelPick = NonNullable<Parameters<typeof publishRestrictedSpawnSessionV1>[0]['teamCredentialBindings']>[number];

function throwWorkflowStepFailure(failure: ActionExecuteFailure): never {
  throw new WorkflowSessionCompositionError(failure.errorCode, failure.error, undefined, undefined, undefined, failure.failureCause);
}

function prepareWorkflowStepSignIn(
  signIns: Parameters<typeof refreshHeldWorkflowStepPools>[1],
  start: StepAdmission['input'],
) {
  const authoredModel = readAuthoredSessionModelSelection(start);
  const requestedAccounts = readWorkflowStepAccountsV1(start, signIns);
  const projected = projectWorkflowStepPoolSignInV1(signIns, {
    agentTarget: start.agentTarget,
    connectedServices: requestedAccounts,
    modelRef: authoredModel?.ref,
  });
  if (!projected.ok) throwWorkflowStepFailure(projected);
  const { teamCredentialModel, poolName } = projected;
  const connectedServices = projected.connectedServices ?? undefined;
  let modelSelection = start.modelSelection;
  if (teamCredentialModel) {
    const { kind: _kind, ...teamModelRef } = teamCredentialModel;
    modelSelection = { v: 2, updatedAt: authoredModel?.updatedAt ?? 0, ref: { ...teamModelRef, source: 'team_resource' } };
  }
  const selection = { connectedServices, teamCredentialBindings: start.teamCredentialBindings, modelSelection };
  const teamModel = readTeamCredentialProviderModelSelection(selection);
  const teamModelPick = readRestrictedSpawnTeamSelectionV1(selection)?.find(({ pick }) => pick.slot.kind === 'provider_model')?.pick;
  const retainedConnectedServices = retainWorkflowStepPoolChoices(requestedAccounts, projected.connectedServices,
    projected.sharedPoolServiceId) ?? undefined;
  return { connectedServices, retainedConnectedServices, modelSelection, poolName, teamModel, teamModelPick };
}

function requireWorkflowStepTeamSignIn(
  { poolName, teamModel, teamModelPick }: ReturnType<typeof prepareWorkflowStepSignIn>,
  carriesRequesterSignIn: boolean,
  carriesLentModel: boolean,
): void {
  if (teamModel && !carriesLentModel && (!carriesRequesterSignIn || teamModelPick?.deliveryMode !== 'brokered')) {
    const errorCode = 'team_credential_provider_binding_unavailable';
    throwWorkflowStepFailure(poolName
      ? nameSharedPoolStartFailureV1(poolName, { ok: false, errorCode, error: errorCode, effectAttempted: false })
      : { ok: false, errorCode, error: describeUnavailableWorkflowTeamModelV1(teamModel.modelId), effectAttempted: false });
  }
}

function prepareWorkflowStepSessionPublication(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1;
  authority: NonNullable<ReturnType<typeof readRestrictedSessionHttpAuthority>>;
  installation: Parameters<typeof publishRestrictedSpawnSessionKeyV1>[0]['installation'];
  selected: readonly RestrictedSpawnSelectedGrantV1[];
  teamModelPick?: WorkflowStepTeamModelPick;
  poolName?: string;
  encodedSessionKey?: string;
  managedId?: string | undefined;
  enrolled: boolean;
  run: Pick<Parameters<typeof prepareHeldWorkflowSessionStart>[0], 'credentials' | 'isCurrent' | 'signal' | 'serverHttpBaseUrl'>;
}>) {
  const { authorization, authority, installation, selected, teamModelPick, poolName, encodedSessionKey, managedId, enrolled, run } = input;
  const { credentials: { token }, signal, serverHttpBaseUrl } = run;
  return async (sessionId: string): Promise<void> => {
    const dataKey = encodedSessionKey === undefined ? undefined : decodeBase64(encodedSessionKey);
    try {
      const publication: Parameters<typeof publishRestrictedSpawnSessionKeyV1>[0] = {
        authorization, installation, sessionId, dataKey, managedId,
        randomBytes: length => new Uint8Array(nodeRandomBytes(length)),
        checkCurrent: async () => {
          signal?.throwIfAborted();
          if (!await run.isCurrent()) throw new WorkflowSessionCompositionError('credential_scope_denied');
        },
        request: async (method, path, body, headers) => {
          // An enrolled computer's sign-in writes nothing by itself; this start's signature admits publication.
          const credential = enrolled ? await authority.authorizeRequest({ method, path, body }, signal) : { Authorization: `Bearer ${token}` };
          if (!credential) throw new WorkflowSessionCompositionError('credential_scope_denied');
          const response = await axios[method === 'POST' ? 'post' : 'put']<unknown>(`${serverHttpBaseUrl}${path}`, body, {
            headers: { ...credential, ...headers }, ...(signal ? { signal } : {}), maxRedirects: 0, validateStatus: () => true });
          return { status: response.status, ok: response.status === 200, body: response.data };
        },
      };
      if (selected.length > 0 || teamModelPick) await publishRestrictedSpawnSessionV1({ ...publication, authorization, selected,
        ...(teamModelPick ? { teamCredentialBindings: [teamModelPick] } : {}), createSessionCipher: createSessionDataKeyCipher });
      else await publishRestrictedSpawnSessionKeyV1(publication);
    } catch (error) {
      if (!teamModelPick) throw error;
      const failure = projectRestrictedSpawnPublicationFailureV1(error, sessionId);
      // The Home refused the Session or this computer, not the model.
      if (failure.errorCode === 'outcome_unknown' || SessionSecretGrantErrorV1Schema.safeParse(failure.errorCode).success) throw error;
      const modelId = teamModelPick.resourceId === null ? undefined : teamModelPick.providerModelSelection?.modelId;
      throw createActionExecuteFailureError(poolName ? nameSharedPoolStartFailureV1(poolName, failure)
        : modelId ? { ...failure, error: describeTeamCredentialRefusal(failure.errorCode, failure.details)
          ?? describeUnavailableWorkflowTeamModelV1(modelId) } : failure);
    } finally { dataKey?.fill(0); }
  };
}

function selectWorkflowStepSessionGrants(input: Readonly<{
  connectedAccounts: readonly RestrictedSpawnSelectedGrantV1[];
  project: ReturnType<typeof readRestrictedRunStartProjectV1>;
  environment: Record<string, string>;
  startSkills: NonNullable<ReturnType<typeof readWorkflowStepStartContentV1>>['startSkills'];
  teamModel: ReturnType<typeof readWorkflowStepTeamModelV1>;
}>): RestrictedSpawnSelectedGrantV1[] {
  const { connectedAccounts, project, environment, startSkills, teamModel } = input;
  const payload = teamModel?.payload;
  return [...connectedAccounts,
    ...(payload ? [{ credential: { kind: 'teamCredential' as const, teamId: payload.teamId, resourceId: payload.resourceId,
      resourceRevision: payload.resourceRevision }, open: async () => ({ kind: 'teamCredential' as const, payload }) }] : []),
    ...(project ? [{ credential: { kind: 'startProject' as const },
      open: async () => ({ kind: 'startProject' as const, project }) }] : []),
    ...(Object.keys(environment).length > 0 ? [{ credential: { kind: 'startEnvironment' as const },
      open: async () => ({ kind: 'startEnvironment' as const, values: environment }) }] : []),
    ...(startSkills?.length ? [{ credential: { kind: 'startSkills' as const },
      open: async () => ({ kind: 'startSkills' as const, skills: startSkills }) }] : []),
  ];
}

function projectWorkflowSessionStartContentNotice(
  omissions: RunStartContentOmissionsV1 | undefined,
  projectNotCarried: boolean,
): SessionCapabilityNoticeV1 | undefined {
  const items: SessionCapabilityNoticeV1['items'] = [];
  if (projectNotCarried || omissions?.includes('project_setup')) {
    items.push({ kind: 'project_setup', name: 'Project variables and setup', code: SESSION_ON_OTHERS_MACHINE_NOTICE_CODE_V1 });
  }
  if (omissions?.includes('git_identity')) {
    items.push({ kind: 'git_identity', name: 'Commit identity', code: 'content_unreadable' });
  }
  return items.length > 0 ? { v: 1, items } : undefined;
}

/** The Home signs a cold computer's step only for the installation that holds the Run's lease. */
export function signAsThisComputer(token: string) {
  return async (path: string, body: unknown): Promise<Readonly<Record<string, string>> | null> => {
    const proof = await createDefaultPluginInstallationPublisherHeader({ method: 'POST', path, body });
    return proof ? { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
      [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: proof } : null;
  };
}

/**
 * The Action step "Create Session" in a held Run. The Run's sign-in can't ask this computer for a Session the way a person's
 * can, so the step takes the start every Agent step of the Run takes. Null when the Session belongs on another computer.
 */
export function prepareHeldSessionAction(deps: Readonly<{
  credentials: StoredCredentials;
  runId: string;
  serverId: string;
  machineId: string;
  workDepth: number;
  directory: string;
  machineAdmissionTransport: Parameters<WorkflowSessionStartup>[0]['request']['machineAdmissionTransport'];
  sessionStartup: WorkflowSessionStartup;
  runStartupScope: Parameters<WorkflowSessionStartup>[0]['runStartupScope'];
}>, rawInput: unknown, context: ActionExecutorContext): ActionPrepareResult | null {
  const authored = SessionSpawnNewMachineActionInputV2Schema.safeParse(rawInput);
  const recordId = context.workflowSessionInput?.purpose === 'invocation' ? context.workflowSessionInput.invocationRecordId : undefined;
  if (!authored.success || !recordId || (authored.data.executionTarget?.machineId ?? deps.machineId) !== deps.machineId) return null;
  const agentTarget = authored.data.agentTarget ?? readDefaultSessionAgentTarget();
  const { credentials, runId, serverId, machineId } = deps;
  const creationKey = SessionCreationKeyV1Schema.parse(`workflow:${runId}:${recordId}`);
  const input = projectSessionSpawnNewActionInputV2(admitSessionSpawnNewActionInputV2({ ...authored.data, creationKey,
    ...(agentTarget ? { agentTarget } : {}), executionTarget: authored.data.executionTarget ?? { serverId, machineId } }));
  return { kind: 'ready', invocation: { run: async () => {
    try {
      const { sessionId, started } = await deps.sessionStartup({ creationKey, actionAdmission: { input, context },
        ...(deps.runStartupScope ? { runStartupScope: deps.runStartupScope } : {}),
        request: { credentials, serverId, machineId, directory: input.directory.kind === 'path' ? input.directory.path : deps.directory,
          approvedNewDirectoryCreation: false, spawnNonce: creationKey, originKind: 'run_step', originRunId: runId, workDepth: deps.workDepth + 1,
          sessionCreationTag: deriveWorkflowSessionCreationTag(serverId, runId, creationKey), agentTarget: input.agentTarget,
          ...(deps.machineAdmissionTransport ? { machineAdmissionTransport: deps.machineAdmissionTransport } : {}),
          ...(context.signal ? { signal: context.signal } : {}) },
        onObservation: async ({ progress }) => { if (progress) context.operationOwnerUpdate?.update({ progress }); } });
      return { ok: true, result: started ?? { sessionId } };
    } catch (error) {
      if (!(error instanceof WorkflowSessionCompositionError)) throw error;
      const details = error.details;
      const missingAgent = details && 'code' in details && details.code === 'ACP_CATALOG_UNAVAILABLE' ? details : undefined;
      return { ok: false, errorCode: error.code, error: error.message,
        ...(missingAgent ? { details: { definitionId: missingAgent.definitionId } } : {}),
        ...(error.failureCause ? { failureCause: error.failureCause } : {}) };
    }
  } } };
}

/**
 * An encrypted guest's Run starts its step Sessions the way the guest's own device starts one on somebody else's
 * computer: the Home signs the start for the guest, and the Session runs here without the guest's sign-in or keys.
 * The Run key the guest's device sent stands in for that device. A repeated step finds the Session it started before.
 * A cold computer of the person's own does the same for the one Run it was enrolled for, as that computer.
 */
function unavailableWorkflowStepOwnAgent(definitionId: string): WorkflowSessionCompositionError {
  const refusal = refuseStartAgentV1(definitionId);
  return new WorkflowSessionCompositionError(refusal.errorCode, refusal.error, { code: 'ACP_CATALOG_UNAVAILABLE', definitionId });
}

export async function prepareHeldWorkflowSessionStart(input: Readonly<{
  credentials: StoredCredentials;
  runId: string;
  creationKey: string;
  workDepth: number;
  managerSessionId?: string;
  admission: StepAdmission;
  pressed?: PressedWorkflowRunAdmission;
  serverId: string;
  serverIdentityId: string;
  serverHttpBaseUrl: string;
  machineId: string;
  installation: Readonly<{ installationId: string; publicKey: string; privateKey: ExternalActionMachineRequestSigningKey }>;
  isCurrent: () => Promise<boolean>;
  /** Whether the definition this computer opened for the Run has the step with this name. */
  isAcceptedStep: (creationKey: string) => ReturnType<NonNullable<Parameters<WorkflowSessionStartup>[0]['isAcceptedStep']>> | boolean;
  homeReadConnection?: HomeReadConnection;
  signal?: AbortSignal;
}>): Promise<Readonly<{ authorization: ExternalActionExecutionAuthorizationV1; admission: StepAdmission }>> {
  const { credentials, runId, creationKey, machineId, installation, serverIdentityId, serverHttpBaseUrl, signal } = input;
  const { heldWorkflowRun, token } = credentials;
  const { pressed } = input;
  const ownScope = readRestrictedMachineCredentialScope(token);
  const admission = input.admission.context.machineAdmission;
  const accountId = pressed ? admission?.actorAccountId : readAccountIdFromToken(token);
  if (!accountId || (pressed ? pressed.runId !== runId || (ownScope && !matchesRestrictedPressedWorkflowRunV1(ownScope, runId))
    || !admission || admission.custodianAccountId !== readAccountIdFromToken(token) || admission.installationId !== installation.installationId
    || admission.machineId !== machineId || admission.encryptionMode !== pressed.accountCurrentness.mode
    : ownScope !== undefined && ownScope?.managedEnrollment?.requestId !== runId)) {
    throw new WorkflowSessionCompositionError('credential_scope_denied');
  }
  if (pressed?.accountCurrentness.mode === 'plain' && admission) {
    return await preparePlainPressedWorkflowSessionStart(input, admission);
  }
  if (heldWorkflowRun?.runId !== runId) throw new WorkflowSessionCompositionError('credential_scope_denied');
  const collect = projectSessionMessageCollectBirthV1(input.admission.sessionMessageCollect);
  const enrolled = Boolean(ownScope || pressed);
  const managedId = ownScope?.managedEnrollment?.managedId;
  const { secretReferenceOverlay, ...start } = input.admission.input;
  const savedSignIns = heldWorkflowRun.birth.signIns;
  const ownAgent = selectRunOwnAgentV1(savedSignIns?.ownAgents, start.agentTarget);
  if (pressed && start.agentTarget?.definitionId && !ownAgent) {
    throw unavailableWorkflowStepOwnAgent(start.agentTarget.definitionId);
  }
  const accounts = readWorkflowStepAccountsV1(start, savedSignIns);
  const usesPool = Object.values(accounts?.bindingsByServiceId ?? {}).some(binding =>
    binding.source === 'connected' && binding.selection === 'group');
  const prepareSignIn = (signIns: typeof savedSignIns) => {
    const selection = prepareWorkflowStepSignIn(signIns, start);
    const lent = selectWorkflowStepSignInGrantsV1(signIns, selection.connectedServices);
    if (!lent.ok) throw new WorkflowSessionCompositionError(lent.code, describeWorkflowStepSignInRefusalV1(lent));
    const named = selectHeldWorkflowStepProvider(credentials, selection.modelSelection, machineId);
    if (named && !named.ok) throw new WorkflowSessionCompositionError(named.code, describeWorkflowStepProviderRefusalV1(named));
    return { selection, lent, named };
  };
  const savedStepSignIn = usesPool && !enrolled ? undefined : prepareSignIn(savedSignIns);
  const stepTeamModel = pressed ? readWorkflowStepTeamModelV1(savedStepSignIn?.selection.teamModel, savedSignIns) : undefined;
  const randomBytes = (length: number) => new Uint8Array(nodeRandomBytes(length));
  // The person's device named this key when it started or saved the Workflow. The Home may only confirm it.
  const confirmRecipient = (signedXWingRecipient: unknown) => requireOwnAccountSealRecipient({ credentials, homeId: serverIdentityId, accountId,
    signedXWingRecipient }).catch((error: unknown) => {
    // This computer cannot follow a new recovery key; the person's own device starts the next Run with it.
    if (error instanceof AccountRecipientKeyUnavailableError) throw new WorkflowSessionCompositionError('recipient_changed');
    throw error;
  });
  const guestRecipient = enrolled ? undefined : await confirmRecipient(requireAccountSealCurrentnessProofV1(
    await exchangeAfterHomeReconnect(input.homeReadConnection, signal, () =>
      fetchAccountEncryptionCurrentness({ credentials, token, serverBaseUrl: serverHttpBaseUrl, ...(signal ? { signal } : {}) }))));
  const runDataKey = decodeBase64(heldWorkflowRun.birth.runDataKey);
  try {
    const target = { kind: 'machine' as const, machineId };
    // The Home names the Session after this envelope. The same step must send the same bytes, so its key and nonce
    // come from the Run key, and its input is only the step's own name.
    const seed = (purpose: string, length: number) => deriveWorkflowStepSessionSeedV1(runDataKey, creationKey, purpose, length);
    const envelope = sealExternalActionRequestV2({
      binding: { serverIdentityId, accountId, authentication: { kind: 'account', tokenEpoch: 0 }, actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
        requestId: creationKey, target },
      material: { type: 'dataKey', machineKey: seed('request-key', 32) }, writePolicy: 'invocation', input: { creationKey },
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes: length => seed('request-nonce', length),
    });
    const minted = await mintExternalActionExecutionAuthorization({ actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, envelope, machineId,
      serverHttpBaseUrl, restrictedSpawnBeforeActionSelection: [], homeReadConnection: input.homeReadConnection, ...(signal ? { signal } : {}),
      ...(enrolled ? { enrolledWorkflowRunStep: { runId, creationKey, ...(stepTeamModel ? { teamModel: stepTeamModel.model } : {}) },
        signRequest: signAsThisComputer(token) }
        : { pat: token, authorityCeiling: 'account_automation' as const,
          ...(input.managerSessionId ? { requesterSessionBirthLead: { sessionId: input.managerSessionId, workDepth: input.workDepth } } : {}) }) });
    // The Home names no reason to somebody who may no longer use this computer. It can't be offline: it is the one asking.
    if (!minted.ok && !enrolled && minted.code === 'target_unavailable' && !minted.diagnostic && !minted.failureCause) {
      throw new WorkflowSessionCompositionError('machine_access_withdrawn' satisfies SessionLifecycleStateReason);
    }
    if (!minted.ok) {
      if (stepTeamModel && savedStepSignIn && (minted.code === 'credential_scope_denied' || minted.code === 'invalid_envelope')) {
        requireWorkflowStepTeamSignIn(savedStepSignIn.selection, false, false);
      }
      throw new WorkflowSessionCompositionError(minted.code, minted.code, undefined, undefined, undefined, minted.failureCause);
    }
    const { installationRecipient, ...signed } = minted.authorization;
    const { binding } = signed;
    const acceptedStep = await input.isAcceptedStep(creationKey);
    if (!installationRecipient || binding.accountId !== accountId || binding.serverIdentityId !== serverIdentityId
      || binding.machineId !== machineId || binding.installationId !== installation.installationId || binding.requestId !== creationKey
      // The Session's key and its accounts are sealed to this computer itself, never to a key the Home names for it.
      || installationRecipient.installationXWingPublicKey !== await readInstallationXWingPublicKey(installation)
      || binding.restrictedSessionSpawnCodec !== true || binding.restrictedTarget !== true
      || binding.enrolledWorkflowRunStep?.runId !== (enrolled ? runId : undefined)
      || (pressed && (binding.enrolledWorkflowRunStep?.pressed !== true || binding.sealsRequesterSignIn
        || binding.custodianAccountId !== admission?.custodianAccountId || binding.accountEncryptionMode !== 'e2ee'))
      // The Home's signature doesn't make a step: the opened definition must have the one it signed.
      || !acceptedStep) {
      throw new WorkflowSessionCompositionError('credential_scope_denied');
    }
    const checkedRecipient = await checkRestrictedSpawnSessionRecipientV1({ binding, installation: installationRecipient, managedId });
    if (!checkedRecipient.ok) {
      if (binding.custodianAccountId !== accountId && installationRecipient.accessClass === 'full' && checkedRecipient.reason === 'machine_key_changed') {
        throwWorkflowStepFailure(projectGuestInstallationRefusalV1(checkedRecipient.reason));
      }
      throw new WorkflowSessionCompositionError('credential_scope_denied');
    }
    // A Full start carries the requester's sign-in. A pressed step carries only the exact model lent to it.
    const carriesRequesterSignIn = !enrolled && binding.sealsRequesterSignIn === true;
    const signIns = !savedStepSignIn && carriesRequesterSignIn ? await refreshHeldWorkflowStepPools({
      credentials, serverHttpBaseUrl, machineId, ownMachine: binding.custodianAccountId === accountId,
      accountMode: 'e2ee', signal,
      reads: createRequesterAgentReads({ credentials, serverHttpBaseUrl, signal, isCurrent: input.isCurrent,
        custodianAccountId: binding.custodianAccountId }),
    }, savedSignIns, start).catch((error: unknown) => {
      if (isActionExecuteFailure(error)) throwWorkflowStepFailure(error);
      throw error;
    }) : savedSignIns;
    const { selection, lent, named } = savedStepSignIn ?? prepareSignIn(signIns);
    const carriesLentModel = stepTeamModel !== undefined
      && sameStrictJsonValue(stepTeamModel.model, binding.enrolledWorkflowRunStep?.teamModel, { omitUndefinedObjectMembers: true });
    requireWorkflowStepTeamSignIn(selection, carriesRequesterSignIn, carriesLentModel);
    const { connectedServices, modelSelection, poolName, teamModelPick } = selection;
    const presetId = readLaunchValuesPresetIdV1({
      admittedPreset: input.admission.context.admittedPresetSecretBindingsV1, profileId: start.profileId,
    });
    const carried = typeof signIns?.startEnvironments === 'string'
      ? selectRunStartEnvironmentV1(await readHeldWorkflowStartEnvironments({
          sealedContent: signIns.startEnvironments, homeId: serverIdentityId, accountId, runId, installation,
        }), { ...start, profileId: presetId, secretReferenceOverlay }) : undefined;
    const sessionInput = { ...start,
      ...(!carried && secretReferenceOverlay ? { secretReferenceOverlay } : {}),
      ...(connectedServices === undefined ? {} : { connectedServices }),
      ...(modelSelection === undefined ? {} : { modelSelection }) };
    // These stand-ins carry the guest's choices and keys where this computer can't read their settings.
    let recipient: VerifiedOtherResourceRecipientV1;
    if (pressed) {
      if (!credentials.accountXWingPublicKey || !pressed.recipientFingerprint) throw new WorkflowSessionCompositionError('credential_scope_denied');
      recipient = { recipientAccountId: accountId, publicKey: credentials.accountXWingPublicKey,
        bindingFingerprint: pressed.recipientFingerprint };
    } else {
      ({ recipient } = guestRecipient ?? await confirmRecipient(installationRecipient.custodianRecipient?.signedXWingRecipient));
    }
    const sessionId = deriveHeldWorkflowStepSessionId(runDataKey, creationKey);
    const { directory } = sessionInput;
    if (directory.kind !== 'path' && directory.kind !== 'managed') throw new WorkflowSessionCompositionError('target_unavailable');
    const owner = createSessionOwnerMetadataV1({ metadata: {
      ...buildScopedSessionBirthMetadata(machineId, {
        ...sessionInput, directory, accountSettings: heldWorkflowRun.birth.launchFacts,
        configuredAgent: ownAgent?.definition,
        sessionMessageCollect: collect,
        startSettingsApplied: input.admission.startSettingsApplied,
      }),
      ...(selection.retainedConnectedServices ? { connectedServices: selection.retainedConnectedServices } : {}),
    } });
    if (!owner.ok) throw new WorkflowSessionCompositionError('target_unavailable');
    const brought = readWorkflowStepStartContentV1(signIns, typeof acceptedStep === 'object' ? acceptedStep : undefined);
    const tools = brought?.mcp && listStartToolKeysV1(brought.mcp);
    const toolKeys = tools && Object.fromEntries(tools.flatMap(({ name }) => {
      const value = brought?.toolKeys?.[name];
      return value === undefined ? [] : [[name, value]];
    }));
    const startKeys = { ...carried?.values, ...ownAgent?.secretEnvironment, ...named?.keys, ...toolKeys };
    const startKeyNames = Object.keys(startKeys);
    const project = directory.kind === 'path' ? readRestrictedRunStartProjectV1(brought, directory.path) : undefined;
    const selected = selectWorkflowStepSessionGrants({ connectedAccounts: lent.selected, project,
      environment: startKeys, startSkills: brought?.startSkills, teamModel: stepTeamModel });
    // The step's Session acts at the Home with the sign-in this Run already holds, never with this computer's own.
    const birth = { ...sealWorkflowStepSessionBirthV1({ runDataKey, sessionId, ownerMetadata: owner.ownerMetadata,
      recipient, kem: await loadXWingDraft11(), randomBytes }),
      ...(binding.sealsRequesterSignIn ? { credentials: await encodeRequesterCredentials(credentials) } : {}) };
    const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: signed, serverId: input.serverId,
      serverIdentityId, serverHttpBaseUrl, target, installationId: installation.installationId, privateKey: installation.privateKey,
      isCurrent: input.isCurrent, rootAdmitted: true, ...(signal ? { signal } : {}) });
    const authority = authorization && readRestrictedSessionHttpAuthority(authorization, token);
    if (!authorization || !authority) throw new WorkflowSessionCompositionError('credential_scope_denied');
    const launchProfile = presetId ? readWorkflowRunLaunchProfileV1(heldWorkflowRun.birth, presetId) : null;
    const omissions = signIns?.startContentOmissions;
    const startContentNotice = projectWorkflowSessionStartContentNotice(omissions, Boolean(brought?.project && !project));
    // Action steps can choose content at runtime, after the requester prepares the Run.
    const hasChosenSkills = !omissions?.includes('skill') && sessionInput.capabilitySelection?.skills &&
      (await selectStartSkills({ spawnInput: sessionInput, readSkillRules: async () => null })).selected.length > 0;
    const hasChosenPrompts = !omissions?.includes('prompt_library') &&
      selectPromptStackSystemAppendEntriesV1({ surface: 'coding', sessionEntries: sessionInput.promptStack }).length > 0;
    const mcp = sessionInput.capabilitySelection?.mcp;
    // The guest picked a tool server, but this held Run cannot read their tool list.
    const toolListUnreadable = !omissions?.includes('mcp_server') && (guestRecipient || pressed) && mcp && !areSessionMcpSelectionsEquivalent(mcp, { ...mcp, forceIncludeServerIds: [] });
    const codingPromptBehaviorV1 = heldWorkflowRun.birth.codingPromptBehaviorV1;
    retainRestrictedSessionBirthCarrier(authorization, { birth,
      startValues: {
        ...(codingPromptBehaviorV1 ? { codingPromptBehaviorV1 } : {}),
        ...(project ? { project: true as const } : {}),
        ...(ownAgent ? { agent: ownAgent.definition } : {}),
        ...(launchProfile ? { launchProfile } : {}),
        ...(named ? { provider: named.provider } : {}),
        ...(startKeyNames.length > 0 ? { secretEnvironmentNames: startKeyNames } : {}),
        ...(brought?.skills ? { skills: brought.skills } : {}),
        ...(brought?.skillsIncomplete || (!brought && (omissions?.includes('skill') || hasChosenSkills)) ? { skillsIncomplete: true } : {}),
        ...(brought?.prompts ? { prompts: brought.prompts }
          : !brought && (omissions?.includes('prompt_library') || hasChosenPrompts) ? { prompts: { inheritedBlocks: [], sessionBlocks: [], incomplete: true } } : {}),
        ...(brought?.mcp ? { mcp: brought.mcp }
          : !brought && (omissions?.includes('mcp_server') || toolListUnreadable) ? { mcp: { servers: [], unreadable: true } } : {}),
      },
      workflowStep: { runId, workDepth: input.workDepth, recipientFingerprint: recipient.bindingFingerprint,
        retainedConnectedServices: selection.retainedConnectedServices,
        ...(enrolled && heldWorkflowRun.birth.sessionStartRules ? { sessionStartRules: heldWorkflowRun.birth.sessionStartRules } : {}),
        sealOwnerMetadata: (dataKey, selected) => {
          const startSettings = selected.work?.sessionStartSettingsV1;
          const profileChanged = selected.approvalProfileId !== undefined;
          if (!profileChanged && !startSettings && !selected.sessionMessageCollect) return birth.ownerMetadata;
          const key = decodeBase64(heldWorkflowRun.birth.runDataKey);
          try {
            return sealWorkflowStepSessionOwnerFactsV1({ runDataKey: key, sessionId, dataKey, randomBytes,
              ownerMetadata: {
                ...owner.ownerMetadata,
                ...(selected.workCapacityV1 === undefined ? {} : { workCapacityV1: selected.workCapacityV1 }),
                ...(startSettings ? { work: { ...owner.ownerMetadata.work, sessionStartSettingsV1: startSettings } } : {}),
                runtime: {
                  ...owner.ownerMetadata.runtime,
                  ...(profileChanged ? { approvalProfileId: selected.approvalProfileId,
                    approvalProfileTeamOrGroupDerived: selected.approvalProfileTeamOrGroupDerived } : {}),
                  ...(selected.sessionMessageCollect ? { sessionMessageCollect: selected.sessionMessageCollect } : {}),
                },
              } });
          } finally {
            key.fill(0);
          }
        },
        ...(startContentNotice ? { startContentNotice } : {}),
        publish: prepareWorkflowStepSessionPublication({ authorization, authority, installation: installationRecipient, selected,
          teamModelPick, poolName, encodedSessionKey: birth.sessionDataKey, managedId, enrolled, run: input }),
      },
    });
    return { authorization, admission: { ...input.admission, input: sessionInput, context: { ...input.admission.context,
      externalActionExecutionAuthorization: authorization, externalActionTarget: target } } };
  } finally {
    runDataKey.fill(0);
  }
}

/** A plain claimed Run uses the same scoped Session write and carries its admitted step grants. */
async function preparePlainPressedWorkflowSessionStart(
  input: Parameters<typeof prepareHeldWorkflowSessionStart>[0],
  machineAdmission: NonNullable<StepAdmission['context']['machineAdmission']>,
): ReturnType<typeof prepareHeldWorkflowSessionStart> {
  const { runId, creationKey, machineId, installation, serverIdentityId, serverHttpBaseUrl, signal } = input;
  const target = { kind: 'machine' as const, machineId };
  const saved = input.credentials.pressedWorkflowRun;
  const signIns = saved?.signIns;
  const { secretReferenceOverlay, ...start } = input.admission.input;
  const ownAgent = selectRunOwnAgentV1(signIns?.ownAgents, start.agentTarget);
  const definitionId = start.agentTarget?.definitionId;
  if (definitionId && !ownAgent) throw unavailableWorkflowStepOwnAgent(definitionId);
  const acceptedStep = await input.isAcceptedStep(creationKey);
  if (!acceptedStep) throw new WorkflowSessionCompositionError('credential_scope_denied');
  const presetId = readLaunchValuesPresetIdV1({ admittedPreset: input.admission.context.admittedPresetSecretBindingsV1,
    profileId: start.profileId });
  const carried = selectRunStartEnvironmentV1(signIns?.startEnvironments, { ...start, profileId: presetId, secretReferenceOverlay });
  const selection = prepareWorkflowStepSignIn(signIns, start);
  const { connectedServices, modelSelection, poolName, teamModelPick } = selection;
  const stepTeamModel = readWorkflowStepTeamModelV1(selection.teamModel, signIns);
  requireWorkflowStepTeamSignIn(selection, false, stepTeamModel !== undefined);
  const sessionInput = { ...start, ...(!carried && secretReferenceOverlay ? { secretReferenceOverlay } : {}),
    ...(connectedServices === undefined ? {} : { connectedServices }),
    ...(modelSelection === undefined ? {} : { modelSelection }) };
  const lent = selectWorkflowStepSignInGrantsV1(signIns, connectedServices);
  if (!lent.ok) throw new WorkflowSessionCompositionError(lent.code, describeWorkflowStepSignInRefusalV1(lent));
  const named = selectHeldWorkflowStepProvider(input.credentials, sessionInput.modelSelection, machineId);
  if (named && !named.ok) throw new WorkflowSessionCompositionError(named.code, describeWorkflowStepProviderRefusalV1(named));
  const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: creationKey, target, input: { creationKey } });
  const minted = await mintExternalActionExecutionAuthorization({ actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, envelope, machineId,
    serverHttpBaseUrl, enrolledWorkflowRunStep: { runId, creationKey, ...(stepTeamModel ? { teamModel: stepTeamModel.model } : {}) },
    signRequest: signAsThisComputer(input.credentials.token), homeReadConnection: input.homeReadConnection,
    ...(signal ? { signal } : {}) });
  if (!minted.ok) {
    if (stepTeamModel && (minted.code === 'credential_scope_denied' || minted.code === 'invalid_envelope')) {
      requireWorkflowStepTeamSignIn(selection, false, false);
    }
    throw new WorkflowSessionCompositionError(minted.code, minted.code, undefined, undefined, undefined, minted.failureCause);
  }
  const { binding } = minted.authorization;
  if (binding.actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1 || binding.accountId !== machineAdmission.actorAccountId
    || binding.custodianAccountId !== machineAdmission.custodianAccountId || binding.accountEncryptionMode !== 'plain'
    || binding.serverIdentityId !== serverIdentityId || binding.installationId !== installation.installationId || binding.machineId !== machineId
    || binding.requestId !== creationKey || binding.enrolledWorkflowRunStep?.runId !== runId
    || binding.enrolledWorkflowRunStep.pressed !== true || binding.restrictedTarget !== true
    || binding.restrictedSessionSpawnCodec || binding.sealsRequesterSignIn) throw new WorkflowSessionCompositionError('credential_scope_denied');
  requireWorkflowStepTeamSignIn(selection, false, stepTeamModel !== undefined
    && sameStrictJsonValue(stepTeamModel.model, binding.enrolledWorkflowRunStep.teamModel, { omitUndefinedObjectMembers: true }));
  const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: minted.authorization, serverId: input.serverId,
    serverIdentityId, serverHttpBaseUrl, target, installationId: installation.installationId, privateKey: installation.privateKey,
    isCurrent: input.isCurrent, rootAdmitted: true, ...(signal ? { signal } : {}) });
  const authority = authorization && readRestrictedSessionHttpAuthority(authorization, input.credentials.token);
  if (!authorization || !authority) throw new WorkflowSessionCompositionError('credential_scope_denied');
  const brought = readWorkflowStepStartContentV1(signIns, typeof acceptedStep === 'object' ? acceptedStep : undefined);
  const { directory } = sessionInput;
  const project = directory.kind === 'path' ? readRestrictedRunStartProjectV1(brought, directory.path) : undefined;
  const startContentNotice = projectWorkflowSessionStartContentNotice(signIns?.startContentOmissions, Boolean(brought?.project && !project));
  const toolKeys = brought?.mcp && Object.fromEntries(listStartToolKeysV1(brought.mcp).flatMap(({ name }) => {
    const value = brought.toolKeys?.[name];
    return value === undefined ? [] : [[name, value]];
  }));
  const launchProfile = carried?.launchProfile ?? (presetId ? saved?.launchProfiles?.find(profile => profile.id === presetId) : undefined);
  const environment = { ...carried?.values, ...ownAgent?.secretEnvironment, ...named?.keys, ...toolKeys };
  const startKeyNames = Object.keys(environment);
  const selected = selectWorkflowStepSessionGrants({ connectedAccounts: lent.selected, project,
    environment, startSkills: brought?.startSkills, teamModel: stepTeamModel });
  const publish = selected.length > 0 || teamModelPick ? prepareWorkflowStepSessionPublication({ authorization, authority,
    // The verified start places this Session here. Seal its grants to this installation's own registered keys.
    installation: { installationId: installation.installationId, installationMlDsa65PublicKey: readInstallationMlDsa65PublicKey(installation),
      installationXWingPublicKey: await readInstallationXWingPublicKey(installation) },
    selected, teamModelPick, poolName, enrolled: true, run: input,
  }) : undefined;
  const codingPromptBehaviorV1 = signIns?.codingPromptBehaviorV1 ?? saved?.launchFacts?.codingPromptBehaviorV1;
  retainRestrictedSessionBirthCarrier(authorization, {
    startValues: { ...(codingPromptBehaviorV1 ? { codingPromptBehaviorV1 } : {}), ...(named ? { provider: named.provider } : {}), ...(ownAgent ? { agent: ownAgent.definition } : {}),
      ...(project ? { project: true as const } : {}), ...(launchProfile ? { launchProfile } : {}), ...(brought?.skills ? { skills: brought.skills } : {}),
      ...(brought?.skillsIncomplete || (!brought && signIns?.startContentOmissions?.includes('skill')) ? { skillsIncomplete: true } : {}), ...(brought?.prompts ? { prompts: brought.prompts } : {}),
      ...(brought?.mcp ? { mcp: brought.mcp } : {}), ...(startKeyNames.length > 0 ? { secretEnvironmentNames: startKeyNames } : {}) },
    workflowStep: { runId, workDepth: input.workDepth, ...(publish ? { publish } : {}),
      retainedConnectedServices: selection.retainedConnectedServices,
      ...(signIns?.sessionStartRules ? { sessionStartRules: signIns.sessionStartRules } : {}),
      ...(startContentNotice ? { startContentNotice } : {}) },
  });
  return { authorization, admission: { ...input.admission, input: sessionInput, context: { ...input.admission.context,
    externalActionExecutionAuthorization: authorization, externalActionTarget: target } } };
}
