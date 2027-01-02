import { readSessionCopyAdmissionV1 } from '@happier-dev/protocol/workspaces/workspaceSyncAdmissionV1';
import { readSessionStartCopySourceV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import { sealSessionStartCopySourceV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { loadMachineRowRecipientV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { readPublishedMachineRow } from '@/api/machine/readPublishedMachineRow';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readAccountEncryptionModeFromCurrentness } from '@/api/client/accountEncryptionMode';
import { readHostAdmittedReviewedChildHttpProofV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { isReviewedMachineSetupCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { randomBytes } from 'node:crypto';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions';
import { projectExternalActionIssuerFailure } from './externalActionIssuerRefusal';
import type { ActionExecutorContext, ExternalActionTargetV1 } from '@happier-dev/protocol';
import { ExternalActionWorkflowSessionLeafV1Schema, type ExternalActionExecutionAuthorizationRequestV1, type InstalledWorkflowSessionLeafAdmission } from '@happier-dev/protocol/actions/externalActionApi';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionSpawnNewActionIdV1';
import type { SessionSpawnNewActionAuthoringInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { WorkflowActionIdV1Schema } from '@happier-dev/protocol/actions/actionIds';
import { projectExternalActionAccountMaterialV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { decodeJwtPayload, readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import { readEndedTokenRefusal } from '@/session/actions/tokenStartContext';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { prepareExternalActionRequesterAccountAuthorizationResult, deliverExternalActionRequest, readRecipientMachineExecutorKeyPin,
  type dispatchOriginalAccountAction,
  type ExternalActionMachineRequestSigningKey } from './externalActionExecutionAuthorization';

type InstalledWorkflowActionInput = Readonly<{
  credentials: StoredCredentials;
  context: ActionExecutorContext;
  /** FIN supplies its captured admission, never defaultSessionId or Action input. */
  sessionLeaf?: InstalledWorkflowSessionLeafAdmission;
  actionId: string;
  input: unknown;
  target: ExternalActionTargetV1;
  machineId: string;
  serverId: string;
  serverIdentityId: string;
  serverHttpBaseUrl: string;
  installationId: string;
  privateKey: ExternalActionMachineRequestSigningKey;
  /** Existing WorkflowRun callers may supply their incumbent custody signal. */
  isCurrent?: () => Promise<boolean>;
}>;

function readInstalledWorkflowTokenEpoch(token: string): number | null {
  const payload = decodeJwtPayload(token);
  const extras = payload?.extras;
  const epoch = payload?.tokenEpoch ?? (extras && typeof extras === 'object' && 'tokenEpoch' in extras ? extras.tokenEpoch : undefined) ?? 0;
  return typeof epoch === 'number' && Number.isSafeInteger(epoch) && epoch >= 0 ? epoch : null;
}

type WorkflowSessionStartLeaf = NonNullable<
  NonNullable<ExternalActionExecutionAuthorizationRequestV1['workflowActionOrigin']>['sessionStartLeaf']
>;

async function prepareInstalledWorkflowAction(input: InstalledWorkflowActionInput, sessionStartLeaf?: WorkflowSessionStartLeaf) {
  const caller = input.context.actionCaller;
  const requestId = input.context.actionRequestId;
  const accountId = readAccountIdFromToken(input.credentials.token);
  const leaf = input.sessionLeaf;
  const runId = leaf?.runId ?? (caller?.kind === 'workflowRun' ? caller.runId : undefined);
  if (!requestId || !accountId || !runId || input.context.executionRunWorkflowRunId !== runId) return null;
  if (leaf && (caller?.kind !== 'session' || caller.sessionId !== leaf.sessionId
    || leaf.accountId !== accountId || !WorkflowActionIdV1Schema.safeParse(input.actionId).success)) return null;
  if (!leaf && caller?.kind !== 'workflowRun') return null;
  const sessionLeaf = leaf ? ExternalActionWorkflowSessionLeafV1Schema.safeParse({
    invocationId: leaf.invocationId, caller, authorization: leaf.authorization,
    workspaceWrites: input.context.workspaceWrites ?? 'deny', actionRequestAttributionV1: leaf.actionRequestAttributionV1,
  }) : undefined;
  if (sessionLeaf && !sessionLeaf.success) return null;
  const start = input.context.agentStartContext;
  const sessionAuthority = !leaf && caller?.kind === 'workflowRun' && input.target.kind === 'session'
    && start?.caller.kind === 'originless' && start.caller.runId === caller.runId && start.baseline.machineId === input.machineId
    ? { authorization: caller.authorization, runDepth: start.caller.runDepth,
      ...(start.caller.runOriginSessionId ? { runOriginSessionId: start.caller.runOriginSessionId } : {}),
      directory: start.baseline.directory, workspaceWrites: input.context.workspaceWrites ?? 'deny' as const }
    : undefined;
  if (!leaf && input.target.kind === 'session' && !sessionAuthority) return null;
  const tokenEpochHint = readInstalledWorkflowTokenEpoch(input.credentials.token);
  if (tokenEpochHint === null) return null;
  const encryption = await resolveCliAccountContentStorageContext({ credentials: input.credentials,
    serverBaseUrl: input.serverHttpBaseUrl, signal: input.context.signal });
  const actionCrypto = encryption.mode === 'e2ee' ? {
    material: projectExternalActionAccountMaterialV2(encryption.material),
    writePolicy: encryption.admittedWritePolicy,
  } : undefined;
  const reservedLaunch = input.context.reservedDiscussionParticipantLaunch;
  const prepared = await prepareExternalActionRequesterAccountAuthorizationResult({ ...input, accountId,
    requestId, token: input.credentials.token, tokenEpochHint, accountEncryptionMode: encryption.mode,
    ...(sessionStartLeaf && reservedLaunch && 'reserved' in reservedLaunch
      ? { reservedDiscussionParticipantLaunch: reservedLaunch } : {}),
    workflowActionOrigin: { runId, requestId, ...(sessionAuthority ? { sessionAuthority } : {}),
      ...(sessionLeaf?.success ? { sessionLeaf: sessionLeaf.data } : {}),
      ...(sessionStartLeaf ? { sessionStartLeaf } : {}) },
    ...(sessionStartLeaf ? { authorityCeiling: 'account_automation' } : {}),
    ...(actionCrypto ? { actionCrypto } : {}), signal: input.context.signal });
  return 'ok' in prepared ? prepared : { ...prepared, material: actionCrypto?.material };
}

/** The existing installed-source issuer binds admitted Run facts to the exact child envelope. */
export async function prepareInstalledWorkflowActionAuthorizationResult(input: InstalledWorkflowActionInput):
  Promise<Awaited<ReturnType<typeof prepareExternalActionRequesterAccountAuthorizationResult>> | null> {
  const prepared = await prepareInstalledWorkflowAction(input);
  if (!prepared || 'ok' in prepared) return prepared;
  return { authorization: prepared.authorization, envelope: prepared.envelope };
}

type InstalledWorkflowSessionStartInput = Omit<InstalledWorkflowActionInput, 'actionId' | 'input' | 'target' | 'sessionLeaf'>
  & Readonly<{
    input: SessionSpawnNewActionAuthoringInputV2;
    target: Extract<ExternalActionTargetV1, { kind: 'machine' }>;
    /** The coordinator supplies the committed live invocation, separately from Action input. */
    sessionStartLeaf: WorkflowSessionStartLeaf;
  }>;

/** Relay the ordinary Session start only after Home spends the lead's fresh Workflow leaf. */
export async function dispatchInstalledWorkflowSessionStart(input: InstalledWorkflowSessionStartInput): Promise<ActionExecuteResult> {
  const refused = { ok: false as const, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
  const actionId = SESSION_SPAWN_NEW_ACTION_ID_V1;
  const signal = input.context.signal;
  const isCurrent = async () => !signal?.aborted && (!input.isCurrent || await input.isCurrent());
  const prepared = await prepareInstalledWorkflowAction({ ...input, actionId, isCurrent }, input.sessionStartLeaf);
  if (!prepared) return refused;
  if ('ok' in prepared) return projectExternalActionIssuerFailure(prepared, refused.errorCode);
  const { authorization, envelope, material } = prepared;
  const { binding } = authorization;
  if (!('authentication' in binding)) return refused;
  const scope = readSessionStartCopySourceV1(input.input, binding.requestId);
  let deliveryAuthorization = authorization;
  if (scope) {
    const admitted = readSessionCopyAdmissionV1(binding);
    if (!admitted || admitted.source.machineId !== input.machineId || admitted.source.installationId !== input.installationId) return refused;
    try {
      const readRecipient = async (machineId: string, installationId: string) => {
        const row = await runWithServerHttpBaseUrl(input.serverHttpBaseUrl,
          () => readPublishedMachineRow(machineId, input.credentials, { signal }));
        if (!row || row.installationId !== installationId || row.access && row.access.custodian.accountId !== binding.accountId
          || !row.installationMlDsa65PublicKey || !row.installationXWingPublicKey) return null;
        const keys = await loadMachineRowRecipientV1(row);
        if (!keys) return null;
        const executorKeyPin = binding.accountEncryptionMode === 'e2ee' ? await readRecipientMachineExecutorKeyPin({
          credentials: input.credentials, machineId, serverHttpBaseUrl: input.serverHttpBaseUrl, signal,
          readHomeId: () => input.serverIdentityId, readRow: async () => row,
        }) : undefined;
        return { ...keys, machineId, executorKeyPin, publishedSigningKey: row.installationMlDsa65PublicKey };
      };
      const [source, receiver] = await Promise.all([
        readRecipient(admitted.source.machineId, admitted.source.installationId),
        readRecipient(binding.machineId, binding.installationId),
      ]);
      if (!source || !receiver || !await isCurrent()) return refused;
      deliveryAuthorization = { ...authorization, sessionProjectFilesSource: sealSessionStartCopySourceV1({
        authorization, scope, receiver, source, randomBytes, accountProofKeys: resolveAccountProofKeys(input.credentials),
        receivingInstallation: { machineId: receiver.machineId, installationId: receiver.installationId,
          installationMlDsa65PublicKey: receiver.publishedSigningKey, installationXWingPublicKey: receiver.installationXWingPublicKey },
      }) };
    } catch (error) {
      return parseActionExecuteFailure(error) ?? refused;
    }
  }
  return await deliverExternalActionRequest({ actionId, serverHttpBaseUrl: input.serverHttpBaseUrl, envelope,
    body: { v: 1, machineId: input.target.machineId, envelope, executionAuthorization: deliveryAuthorization },
    headers: { Authorization: `Bearer ${input.credentials.token}`, 'Content-Type': 'application/json',
      [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' }, isCurrent, signal,
    ...(material ? { material, binding: { serverIdentityId: binding.serverIdentityId, accountId: binding.accountId,
      authentication: binding.authentication, actionId, requestId: binding.requestId, target: input.target } } : {}),
  });
}

/** A finite native read carries the request, its reply key, and any required Account proof. */
export async function dispatchInstalledWorkflowMachineVitalsRead(input: Parameters<typeof dispatchOriginalAccountAction>[0]): Promise<ActionExecuteResult> {
  const refused = { ok: false as const, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
  const installed = input.installedWorkflow;
  const context = installed?.context;
  const caller = context?.actionCaller;
  const accountId = readAccountIdFromToken(input.credentials.token);
  const tokenEpochHint = readInstalledWorkflowTokenEpoch(input.credentials.token);
  if (!installed || !context || caller?.kind !== 'workflowRun' || !accountId || tokenEpochHint === null || !input.serverIdentityId
    || input.target.kind !== 'machine' || context.executionRunWorkflowRunId !== caller.runId
    || context.actionRequestId !== input.requestId) return refused;
  const accountEncryptionMode = await readAccountEncryptionModeFromCurrentness({ token: input.credentials.token,
    credentials: input.credentials, serverBaseUrl: input.serverHttpBaseUrl, signal: input.signal });
  const material = { type: 'dataKey' as const, machineKey: new Uint8Array(randomBytes(32)) };
  const isCurrent = async () => !input.signal?.aborted && (!input.isCurrent || await input.isCurrent());
  const prepared = await prepareExternalActionRequesterAccountAuthorizationResult({ actionId: input.actionId,
    input: input.input, requestId: input.requestId, target: input.target, machineId: installed.machineId,
    credentials: input.credentials,
    accountId, accountEncryptionMode, tokenEpochHint, token: input.credentials.token,
    workflowActionOrigin: { runId: caller.runId, requestId: input.requestId },
    actionCrypto: { material, writePolicy: 'invocation' }, controllerCodecMaterial: material,
    serverId: context.serverId ?? input.serverIdentityId, serverIdentityId: input.serverIdentityId,
    serverHttpBaseUrl: input.serverHttpBaseUrl, installationId: installed.installationId,
    privateKey: installed.privateKey, isCurrent, signal: input.signal });
  if ('ok' in prepared) return projectExternalActionIssuerFailure(prepared, refused.errorCode);
  const binding = prepared.authorization.binding;
  if (!('authentication' in binding)) return refused;
  return await deliverExternalActionRequest({ actionId: input.actionId, serverHttpBaseUrl: input.serverHttpBaseUrl,
    envelope: prepared.envelope, body: { v: 1, machineId: input.target.machineId,
      envelope: prepared.envelope, executionAuthorization: prepared.authorization },
    headers: { Authorization: `Bearer ${input.credentials.token}`, 'Content-Type': 'application/json',
      [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' }, isCurrent,
    ...(prepared.envelope.v === 2 ? { material, binding: { serverIdentityId: binding.serverIdentityId, accountId,
      authentication: binding.authentication, actionId: input.actionId, requestId: input.requestId, target: input.target } } : {}),
    signal: input.signal });
}

/** The existing confirmed Run spends its captured parent; only invocation codec leaves this host. */
export async function dispatchInstalledWorkflowNativeSetupAction(input: Parameters<typeof dispatchOriginalAccountAction>[0]): Promise<ActionExecuteResult> {
  const refused = { ok: false as const, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
  const installed = input.installedWorkflow;
  const context = installed?.context;
  const caller = context?.actionCaller;
  const parent = caller?.kind === 'workflowRun' ? caller.authorization.externalActionExecutionAuthorization : undefined;
  // A reviewed child's Run is named by its own reviewed child, which Home derives the Run from.
  // A root's own Run has none, so it carries the live Run reader's private exact leaf proof.
  const admittedChild = readHostAdmittedReviewedChildHttpProofV1(context);
  const runReviewedChild = caller?.kind === 'workflowRun' ? caller.authorization.reviewedChild : undefined;
  const reviewedChild = runReviewedChild ?? (admittedChild?.actionId === input.actionId
    ? admittedChild : undefined);
  const binding = parent?.binding;
  if (!installed || !context || caller?.kind !== 'workflowRun' || !parent || !binding
    || !isReviewedMachineSetupCodecV1({ actionId: input.actionId, workflowActionOrigin: {
      runId: caller.runId, requestId: input.requestId, reviewedChild } })
    || ('authentication' in binding ? binding.accountId : binding.custodianAccountId) !== readAccountIdFromToken(input.credentials.token)
    || binding.machineId !== installed.machineId || binding.installationId !== installed.installationId
    || binding.serverIdentityId !== input.serverIdentityId || !binding.accountEncryptionMode
    || input.target.kind !== 'machine'
    || context.executionRunWorkflowRunId !== caller.runId || context.actionRequestId !== input.requestId) return refused;
  // As before every other step a token started, Home says whether that token still stands.
  const ended = 'authentication' in binding ? null : await readEndedTokenRefusal({ authorization: parent,
    installation: { installationId: installed.installationId, privateKey: installed.privateKey },
    serverHttpBaseUrl: input.serverHttpBaseUrl, ...(input.signal ? { signal: input.signal } : {}) });
  if (ended) return ended;
  // This is an invocation key, distinct from the requester's Account machine key.
  const material = { type: 'dataKey' as const, machineKey: new Uint8Array(randomBytes(32)) };
  const isCurrent = async () => !input.signal?.aborted && (!input.isCurrent || await input.isCurrent());
  const prepared = await prepareExternalActionRequesterAccountAuthorizationResult({ actionId: input.actionId,
    input: input.input, requestId: input.requestId, target: input.target, machineId: installed.machineId,
    credentials: input.credentials,
    accountId: binding.accountId, accountEncryptionMode: binding.accountEncryptionMode,
    tokenEpochHint: 'authentication' in binding ? binding.authentication.tokenEpoch : 0, token: input.credentials.token,
    executionAuthorization: parent, workflowActionOrigin: { runId: caller.runId, requestId: input.requestId,
      ...(reviewedChild ? { reviewedChild } : {}) },
    actionCrypto: { material, writePolicy: 'invocation' }, controllerCodecMaterial: material, serverId: context.serverId ?? input.serverIdentityId!,
    ...(context.machineSetupAppBlockIds ? { machineSetupAppBlockIds: context.machineSetupAppBlockIds } : {}),
    serverIdentityId: input.serverIdentityId!, serverHttpBaseUrl: input.serverHttpBaseUrl,
    installationId: installed.installationId, privateKey: installed.privateKey, isCurrent,
    ...(input.signal ? { signal: input.signal } : {}) });
  if ('ok' in prepared) return projectExternalActionIssuerFailure(prepared, refused.errorCode);
  return await deliverExternalActionRequest({ actionId: input.actionId, serverHttpBaseUrl: input.serverHttpBaseUrl,
    envelope: prepared.envelope, body: { v: 1, machineId: input.target.machineId,
      envelope: prepared.envelope, executionAuthorization: prepared.authorization },
    headers: { Authorization: `Bearer ${input.credentials.token}`, 'Content-Type': 'application/json',
      [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' }, isCurrent,
    ...(prepared.envelope.v === 2 ? { material, binding: {
      serverIdentityId: binding.serverIdentityId, accountId: binding.accountId,
      ...('authentication' in binding ? { authentication: binding.authentication } : { credentialId: binding.credentialId }),
      actionId: input.actionId, requestId: input.requestId, target: input.target,
    } } : {}), ...(input.signal ? { signal: input.signal } : {}) });
}
