import { WorkspaceRefV2WriteSchema, type WorkspaceAddressV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { RequestPluginCollectionQueryV1 } from '@happier-dev/protocol/plugins/data/requestPluginDataV1';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { RequestedSecretAnswerV1, RestrictedReviewBirthV1, ReviewRunKeyV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { WorkspaceSyncRequestRowsV1 } from '@happier-dev/protocol/workspaces/workspaceSyncRequestRowsV1';
import { createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readRetainedVerifiedExternalActionRequester, retainVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import type { AccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import type { RequesterRolesV1 } from '@happier-dev/protocol/prompts/roles/requesterRolesV1';
import type { WorkflowRunSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { isScopedDetachedRunBindingV1, isScopedReviewStartBindingV1, type ExternalActionExecutionAuthorizationV1, type ExternalActionRequesterAccountProjectionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { ExternalActionRequesterAccountContextPurposeV1, ExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import type { RequestPluginDataV1 } from '@happier-dev/protocol/plugins/data/requestPluginDataV1';
import type { StoredCredentials } from '@/persistence';
import { logger } from '@/ui/logger';
import type { RpcHandlerContext } from '@/api/rpc/types';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import type { AdmittedRequesterSessionBootstrap } from './requesterSessionCredentials';
import type { AccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createRequesterSettingsUnavailableError, createInvocationSavedSecretOperationContextV1, type SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createRequesterAccountSettingsPublication } from '@/settings/accountSettings/requesterAccountSettingsPublication';
import { projectExternalActionAccountMaterialV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { AccountEncryptionCurrentnessUnavailableError } from '@/api/client/accountEncryptionCurrentness';
import { isHomeReconnectInterruption } from '@/api/client/retryHomeOperation';
import type { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import type { ResolveExternalActionEncryption } from '../externalActions/executeExternalAction';
import { readPressedWorkflowMaterial, retainPressedWorkflowMaterial } from '@/daemon/workflows/restrictedWorkflowRunClaimPlaintext';
import type { RequesterEnvironmentAccessObservation } from '@/api/client/accountEncryptionCurrentnessObservation';
import type { ExecutionRunNativeOfferedModelReader } from '@/agent/runtime/bridges/executionRun/executionRunTypes';

/** Report teardown alongside the admitted result and let its other owners finish. */
export async function settleRequesterActionCleanup(
  phase: string,
  cleanup: () => void | Promise<void> | undefined,
): Promise<void> {
  try {
    await cleanup();
  } catch (error) {
    logger.warnLocalFile('[Requester Action] Cleanup failed', { phase, errorClass: error instanceof Error ? error.name : 'unknown' });
  }
}

export type RetainedRequesterAccountCustody = Readonly<{
  isCurrent(): Promise<boolean>;
  prepareForOperation(): Promise<boolean>;
  savedSecretOperationContext: SavedSecretOperationContextV1;
  refreshAccountSettings(signal?: AbortSignal): Promise<boolean>;
  retainCustody(signal?: AbortSignal): RetainedRequesterAccountCustody;
  release(): Promise<void>;
}>;

/** Finite Account custody at an admitted ingress, never a Session or a credential store. */
export type RequesterAccountActionContext = Readonly<{
  invocation?: ExternalActionRequesterInvocationV1;
  /** The one Sync link this request is about, as an encrypted guest's own device opened it. */
  workspaceSyncRows?: WorkspaceSyncRequestRowsV1;
  /** The accounts an encrypted person's own device lent the background Run this request starts. */
  runSignIns?: WorkflowRunSignInsV1;
  /** Host-local retained controller packet; never serialized as Action input or a new credential. */
  deploymentChildExecution?: import('@happier-dev/protocol/socketRpc').WorkspaceSyncSourceExecutionV1;
  deploymentChild?: import('@happier-dev/protocol').DeploymentChildRpcV1;
  credentials: StoredCredentials;
  /** The key of the one Discussion this Review request writes to, when the person's Account is encrypted. */
  reviewRunKey?: ReviewRunKeyV1;
  reviewRoles?: RequesterRolesV1;
  machineSetupPreset?: import('@happier-dev/protocol/machines/managed/actionsV1').MachineSetupRequesterPresetV1;
  /** The value a guest's App sent beside this one decision; only that decision's own call reads it. */
  secretAnswer?: RequestedSecretAnswerV1;
  /** Reads the one older encrypted Session a Plain Account's start names as its source; nothing is written with it. */
  olderSourceCredentials?: StoredCredentials;
  /** What this computer's owner lets the person deploy, where the person's own keys stay away. The owner's key stays with the host. */
  openDeployerArtifacts?(context: ActionExecutorContext): Promise<AccountArtifactStore | null>;
  accountEncryptionCurrentness: AccountEncryptionCurrentnessResponse;
  accountSettingsContext: AccountSettingsContext | null;
  savedSecretOperationContext: SavedSecretOperationContextV1;
  authorization: ExternalActionExecutionAuthorizationV1;
  /** Native Stop bound to the original installed requester admission. */
  sessionStop?: NonNullable<ActionExecutorDeps['sessionStop']>;
  /** Invocation-local native catalog admission; never serialized or retained as Run custody. */
  readNativeOfferedModel?: ExecutionRunNativeOfferedModelReader;
  serverHttpBaseUrl: string;
  resolveEncryption: ResolveExternalActionEncryption;
  isCurrent(): Promise<boolean>;
  /** Local installed custody, separate from fresh Home effect authorization. */
  isCustodyCurrent?: () => Promise<boolean>;
  refreshAccountSettings(signal?: AbortSignal): Promise<boolean>;
  /** Existing requester Account/Home feed; invalidation only, never an access grant. */
  readHomeSessionDefaults?: ReturnType<typeof acquireRequesterAccountEncryptionCurrentness>['readHomeSessionDefaults'];
  subscribeEnvironmentAccess(listener: (event: RequesterEnvironmentAccessObservation) => void): () => void;
  waitForPendingChanges?: ReturnType<typeof acquireRequesterAccountEncryptionCurrentness>['waitForPendingChanges'];
  /** Retained relationship custody needs an installed lifetime owner independent of finite ingress. */
  retainCustody?: (signal?: AbortSignal) => RetainedRequesterAccountCustody;
  /** An admitted operation replaces its transport lifetime without spending a new Home admission.
   * A Run binds its cancellation signal when it opens the retained ports. */
  retainForOperation?: (signal?: AbortSignal) => Promise<Readonly<{
    authorization: ExternalActionExecutionAuthorizationV1;
    dispose(): Promise<void>;
  }>>;
  retain(): () => Promise<void>;
  dispose(): Promise<void>;
}>;

/** Private custody for the admitted Review and its scoped runner inputs. */
export type RequesterReviewKey = Readonly<{
  dataKey: Uint8Array;
  dataEncryptionKey: string;
  recipientFingerprint?: string;
  documentEdition?: RestrictedReviewBirthV1['documentEdition'];
  codingPromptBehaviorV1?: RestrictedReviewBirthV1['codingPromptBehaviorV1'];
  /** The loan sealed on the admitted Review request. */
  runSignIns?: WorkflowRunSignInsV1;
  reviewRoles?: RequesterRolesV1;
}>;
export function projectRequesterReviewKey(birth: RestrictedReviewBirthV1): RequesterReviewKey {
  return { dataKey: decodeBase64(birth.reviewDataKey), dataEncryptionKey: birth.dataEncryptionKey,
    recipientFingerprint: birth.recipientFingerprint, documentEdition: birth.documentEdition,
    codingPromptBehaviorV1: birth.codingPromptBehaviorV1 };
}
export function projectContinuedRequesterReviewKey(
  key: Pick<Parameters<typeof projectRequesterReviewKey>[0], 'reviewDataKey' | 'dataEncryptionKey'>,
  runSignIns: WorkflowRunSignInsV1,
  reviewRoles: RequesterRolesV1,
): RequesterReviewKey {
  return { dataKey: decodeBase64(key.reviewDataKey), dataEncryptionKey: key.dataEncryptionKey, runSignIns, reviewRoles };
}
type ScopedRunStartValues = Readonly<{ runSignIns: WorkflowRunSignInsV1 }>;
const requesterRunStartValues = new WeakMap<ExternalActionExecutionAuthorizationV1, RequesterReviewKey | ScopedRunStartValues>();
export function retainRequesterReviewKey(authorization: ExternalActionExecutionAuthorizationV1, key: RequesterReviewKey): void {
  requesterRunStartValues.set(authorization, key);
}
export function readRequesterReviewKey(authorization?: ExternalActionExecutionAuthorizationV1): RequesterReviewKey | undefined {
  const values = authorization && requesterRunStartValues.get(authorization);
  return values && 'dataKey' in values ? values : undefined;
}

export function retainScopedRunSignIns(authorization: ExternalActionExecutionAuthorizationV1, runSignIns: WorkflowRunSignInsV1): void {
  requesterRunStartValues.set(authorization, { runSignIns });
}

export function readScopedRunSignIns(authorization?: ExternalActionExecutionAuthorizationV1): WorkflowRunSignInsV1 | undefined {
  return authorization && requesterRunStartValues.get(authorization)?.runSignIns;
}

export function readRequesterReviewCodingPromptBehavior(
  authorization?: ExternalActionExecutionAuthorizationV1,
): RestrictedReviewBirthV1['codingPromptBehaviorV1'] {
  return readScopedRunSignIns(authorization)?.codingPromptBehaviorV1
    ?? readRequesterReviewKey(authorization)?.codingPromptBehaviorV1
    ?? readRequesterAccountActionContext(authorization)?.runSignIns?.codingPromptBehaviorV1;
}

export function readRequesterReviewRoles(authorization?: ExternalActionExecutionAuthorizationV1): RequesterRolesV1 | undefined {
  return readRequesterReviewKey(authorization)?.reviewRoles ?? readRequesterAccountActionContext(authorization)?.reviewRoles;
}

export type SessionCopySourcePermit =
  NonNullable<ReturnType<typeof import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1').openSessionStartCopySourceV1>>
  & Readonly<{ workflowSignal?: AbortSignal }>;
const sessionCopySourcePermits = new WeakMap<ExternalActionExecutionAuthorizationV1, SessionCopySourcePermit>();
export function retainSessionCopySourcePermit(authorization: ExternalActionExecutionAuthorizationV1, permit: SessionCopySourcePermit): void {
  sessionCopySourcePermits.set(authorization, permit);
}
export function readSessionCopySourcePermit(authorization?: ExternalActionExecutionAuthorizationV1): SessionCopySourcePermit | undefined {
  return authorization && sessionCopySourcePermits.get(authorization);
}

type RestrictedCopySourceRecipient = NonNullable<ReturnType<typeof import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1').openRestrictedProjectCopySourceV1>>['receivingInstallation'];
type RestrictedCopySourceSeal = NonNullable<ExternalActionExecutionAuthorizationV1['requesterAccountContext']>;
type RestrictedCopyProjectRows = NonNullable<ExternalActionRequesterAccountProjectionV1['projectRequestRows']>;
const codecWorkspaceSyncRows = new WeakMap<ExternalActionExecutionAuthorizationV1, {
  rows: WorkspaceSyncRequestRowsV1;
  sourceSeal?: RestrictedCopySourceSeal;
  projectRows?: RestrictedCopyProjectRows;
  receivingInstallation?: RestrictedCopySourceRecipient;
}>();
/** Pause, resume, flush and Stop send no sign-in, so their rows stay beside the admitted authorization. */
export function retainRequesterWorkspaceSyncRows(authorization: ExternalActionExecutionAuthorizationV1,
  rows: WorkspaceSyncRequestRowsV1, restrictedCopy?: { sourceSeal: RestrictedCopySourceSeal }): void {
  const sourceWorkspaceRefId = authorization.binding.workspaceSyncAdmission?.sourceWorkspaceRefId;
  const workspaceRefs = restrictedCopy ? rows.workspaceRefs.map(({ lastOpenedAtMs: _recency, ...ref }) => ref) : [];
  codecWorkspaceSyncRows.set(authorization, restrictedCopy ? { rows, ...restrictedCopy,
    projectRows: { sent: { workspaceRefs: workspaceRefs.filter(row => row.id === sourceWorkspaceRefId) }, current: workspaceRefs },
  } : { rows });
}
export function readRestrictedProjectCopySourceSeal(authorization?: ExternalActionExecutionAuthorizationV1): RestrictedCopySourceSeal | undefined {
  return authorization && codecWorkspaceSyncRows.get(authorization)?.sourceSeal;
}
export function projectSessionCopySourceWorkspace(scope: WorkspaceAddressV2) {
  const { workspaceId, ...workspace } = scope;
  return WorkspaceRefV2WriteSchema.parse({ ...workspace, id: workspaceId, createdAtMs: Date.now() });
}

const sessionCopyDestinationRows = new WeakMap<ExternalActionExecutionAuthorizationV1, RestrictedCopyProjectRows>();
export function retainSessionCopyDestinationRows(authorization: ExternalActionExecutionAuthorizationV1, scope: WorkspaceAddressV2): void {
  const source = projectSessionCopySourceWorkspace(scope);
  sessionCopyDestinationRows.set(authorization, { sent: { workspaceRefs: [source] }, current: [source] });
}

export function readRestrictedProjectCopyRequestRows(authorization?: ExternalActionExecutionAuthorizationV1):
  RestrictedCopyProjectRows | undefined {
  return authorization && (codecWorkspaceSyncRows.get(authorization)?.projectRows ?? sessionCopyDestinationRows.get(authorization));
}
export function retainRestrictedProjectCopySourceRecipient(authorization: ExternalActionExecutionAuthorizationV1,
  receivingInstallation: RestrictedCopySourceRecipient): void {
  const carrier = codecWorkspaceSyncRows.get(authorization);
  if (carrier) carrier.receivingInstallation = receivingInstallation;
}
export function readRestrictedProjectCopySourceRecipient(authorization?: ExternalActionExecutionAuthorizationV1): RestrictedCopySourceRecipient | undefined {
  return authorization && codecWorkspaceSyncRows.get(authorization)?.receivingInstallation;
}
export function readRequesterWorkspaceSyncRows(authorization?: ExternalActionExecutionAuthorizationV1): WorkspaceSyncRequestRowsV1 | undefined {
  return authorization && (readRequesterAccountActionContext(authorization)?.workspaceSyncRows ?? codecWorkspaceSyncRows.get(authorization)?.rows);
}

type ApprovedAskRequester = ExternalActionExecutionAuthorizationV1 | AdmittedRequesterSessionBootstrap;

type RequestPluginCollectionQuery = (operation: RequestPluginCollectionQueryV1) => Promise<unknown>;

export function retainRequestPluginCollectionQuery(
  authorization: ExternalActionExecutionAuthorizationV1,
  query: RequestPluginCollectionQuery,
): () => void {
  const request: ApprovedAskPluginData = { data: readRequestPluginData(authorization), query: async operation => {
    try {
      return await query(operation);
    } catch (error) {
      if (!(error instanceof Error) || error.name !== 'AbortError') throw error;
      throw new PluginError({ code: 'requester_account_material_unavailable', message: 'Requester Account data is unavailable' });
    }
  } };
  approvedAskPluginData.set(authorization, request);
  // A Session may borrow this port for an approved call. The same port ends for every borrower.
  return () => { delete request.query; };
}

type ApprovedAskPluginData = {
  readonly data: readonly RequestPluginDataV1[];
  query?: RequestPluginCollectionQuery;
};
const approvedAskPluginData = new WeakMap<ApprovedAskRequester, ApprovedAskPluginData>();

/** Keep the same App-owned continuation when its verified root gains an HTTP projection. */
export function rebindRequestPluginCollectionQuery(
  previous: ExternalActionExecutionAuthorizationV1,
  authorization: ExternalActionExecutionAuthorizationV1,
): void {
  const request = approvedAskPluginData.get(previous);
  if (request?.query) approvedAskPluginData.set(authorization, request);
}

export type ApprovedAskCollectionData = Readonly<{
  collections: readonly RequestPluginDataV1[];
  query?: RequestPluginCollectionQuery;
}>;

type AskCollectionOrigin = Readonly<{ accountId?: string; serverIdentityId?: string }> | undefined;

function readRequestPluginCollectionApproval(
  decider: ExternalActionExecutionAuthorizationV1,
  origin: AskCollectionOrigin,
): ApprovedAskPluginData | undefined {
  const { accountId, serverIdentityId, accountEncryptionMode } = decider.binding;
  if (accountEncryptionMode !== 'e2ee' || origin?.accountId !== accountId || origin.serverIdentityId !== serverIdentityId) return undefined;
  const request = approvedAskPluginData.get(decider);
  return request?.query && request.data.some(data => data.queries?.length) ? request : undefined;
}

export function hasRequestPluginCollectionApproval(decider: ExternalActionExecutionAuthorizationV1, origin: AskCollectionOrigin): boolean {
  return readRequestPluginCollectionApproval(decider, origin) !== undefined;
}

/** The guest's App can open Collections for this one admitted Action. */
export function readApprovedAskCollectionData(
  origin: AskCollectionOrigin,
  decider: ExternalActionExecutionAuthorizationV1,
): ApprovedAskCollectionData | undefined {
  const request = readRequestPluginCollectionApproval(decider, origin);
  if (!request) return undefined;
  return {
    collections: request.data.filter(data => data.queries?.length).map(({ pluginId, queries }) => ({ pluginId, kv: [], queries })),
    get query() { return request.query; },
  };
}
/** The answer that the asker's own App finished for this Ask, for a call that holds no signed request to keep it on. */
export function readApprovedAskResult(origin: AskCollectionOrigin, decider: ExternalActionExecutionAuthorizationV1,
  pluginId: string): RequestPluginDataV1['result'] {
  const { accountId, serverIdentityId } = decider.binding;
  return origin?.accountId === accountId && origin.serverIdentityId === serverIdentityId
    ? readRequestPluginData(decider).find(data => data.pluginId === pluginId)?.result : undefined;
}

/** An approved Ask runs under the request that asked. What the same person's App sent with their yes goes along. */
export function retainApprovedAskPluginData(asked: ApprovedAskRequester, decided: ExternalActionExecutionAuthorizationV1): void {
  const accountId = 'binding' in asked ? asked.binding.accountId : asked.attribution.accountId;
  const homeId = 'binding' in asked ? asked.binding.serverIdentityId : asked.homeServerIdentityId;
  if (accountId === decided.binding.accountId && homeId === decided.binding.serverIdentityId) {
    const sent = readRequestPluginData(decided);
    // A yes that brings nothing leaves what the asking request brought itself.
    const decision = approvedAskPluginData.get(decided);
    if (sent.length || decision?.query) approvedAskPluginData.set(asked, {
      data: sent.length ? sent : readRequestPluginData('binding' in asked ? asked : undefined, 'binding' in asked ? undefined : asked),
      get query() { return decision?.query; },
    });
  }
}

/** What plugins saved in the person's Account, opened by their own App for this one request. Every reader gets the same objects. */
export function readRequestPluginData(
  authorization?: ExternalActionExecutionAuthorizationV1,
  bootstrap?: AdmittedRequesterSessionBootstrap,
): readonly RequestPluginDataV1[] {
  return (authorization && approvedAskPluginData.get(authorization)?.data)
    ?? (bootstrap && approvedAskPluginData.get(bootstrap)?.data)
    ?? readRequesterAccountActionContext(authorization)?.invocation?.requesterPolicy?.pluginData ?? [];
}

export function readRequestPluginCollectionQuery(
  authorization?: ExternalActionExecutionAuthorizationV1,
  bootstrap?: AdmittedRequesterSessionBootstrap,
): RequestPluginCollectionQuery | undefined {
  return (authorization && approvedAskPluginData.get(authorization)?.query)
    ?? (bootstrap && approvedAskPluginData.get(bootstrap)?.query);
}

export const requesterActionContext = Symbol('admittedRequesterAccountActionContext');

export const requesterTelemetryArtifact = Symbol('requesterTelemetryArtifact');
export type TelemetryArtifactAuthorization = ExternalActionExecutionAuthorizationV1 & {
  [requesterTelemetryArtifact]?: (authorization: ExternalActionExecutionAuthorizationV1, signal?: AbortSignal) =>
    Promise<import('@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1').DeploymentArtifactDocumentV1 | null>;
};

export function createRequesterAccountContextRetiredError(effectAttempted?: false) {
  return createActionExecuteFailureError({ ok: false, errorCode: 'requester_account_context_unavailable',
    error: 'requester_account_context_retired', ...(effectAttempted === false ? { effectAttempted } : {}) });
}

/** Session issuers already own Account custody without an ingress settings lifetime. */
export type RequesterAccountActionTransportContext = Pick<RequesterAccountActionContext,
  'authorization' | 'credentials' | 'serverHttpBaseUrl' | 'isCurrent' | 'resolveEncryption' | 'reviewRunKey' | 'runSignIns' | 'machineSetupPreset'> & Readonly<{
    /** Present only when the issuing Session holds its Account's private Settings. */
    readAccountSettings?(signal?: AbortSignal): Promise<Readonly<Record<string, unknown>> | null>;
  }>;

function readRequesterAccountCarrierContext(authorization?: ExternalActionExecutionAuthorizationV1):
  RequesterAccountActionContext | RequesterAccountActionTransportContext | null {
  const projection: (ExternalActionRequesterAccountProjectionV1 & {
    [requesterActionContext]?: RequesterAccountActionContext | RequesterAccountActionTransportContext;
  }) | undefined = authorization?.requesterAccountProjection;
  return projection?.[requesterActionContext] ?? null;
}

/**
 * Plugin host services consume the same admitted requester as invocation attribution.
 * A service can use only the ports present on that carrier.
 */
export function readPluginInvocationRequester(
  approvalContext?: Pick<RpcActionExecutorContext, 'externalActionExecutionAuthorization' | 'callerInputAuthorization' | 'requesterSessionBootstrap'>,
  externalAuthorization?: ExternalActionExecutionAuthorizationV1,
) {
  const authorization = externalAuthorization ?? approvalContext?.externalActionExecutionAuthorization
    ?? approvalContext?.callerInputAuthorization;
  return { authorization, carried: readRequesterAccountCarrierContext(authorization),
    bootstrap: approvalContext?.requesterSessionBootstrap };
}

/** Both issuer and installed ingress expose the same admitted transport custody. */
export function readRequesterAccountActionTransportContext(authorization?: ExternalActionExecutionAuthorizationV1):
  RequesterAccountActionTransportContext | null {
  return readRequesterAccountCarrierContext(authorization);
}

export function readActionSessionRequester(context?: Parameters<typeof resolveReceivedSessionRequester>[0]) {
  return readRequesterAccountActionTransportContext(context?.externalActionExecutionAuthorization)
    ?? resolveReceivedSessionRequester(context);
}

/**
 * Whose Account a received Session control runs as: the admitted requester's custody, null for
 * the installed Account, or 'unavailable' when another person arrived without their own.
 */
export function resolveReceivedSessionRequester(context?: Pick<RpcHandlerContext,
  'requesterSessionBootstrap' | 'callerInputAuthorization'> & Readonly<{
    machineAdmission?: Pick<NonNullable<RpcHandlerContext['machineAdmission']>, 'actorAccountId' | 'custodianAccountId'>;
    externalActionExecutionAuthorization?: ExternalActionExecutionAuthorizationV1;
  }>): AdmittedRequesterSessionBootstrap | RequesterAccountActionContext | RequesterAccountActionTransportContext | 'unavailable' | null {
  if (context?.requesterSessionBootstrap) return context.requesterSessionBootstrap;
  const authorization = context?.callerInputAuthorization ?? context?.externalActionExecutionAuthorization;
  const isOther = context?.machineAdmission
    ? context.machineAdmission.actorAccountId !== context.machineAdmission.custodianAccountId
    : authorization !== undefined && authorization.binding.accountId !== authorization.binding.custodianAccountId;
  return isOther ? readRequesterAccountCarrierContext(authorization) ?? 'unavailable' : null;
}

/**
 * Whose Account Secrets a plugin invocation reads: another person's own admitted custody, or
 * none when their request brought no custody. Empty for the installed Account.
 * A signed authorization names the requester; an unsigned Machine call names them in its
 * received admission.
 */
export function resolvePluginInvocationSecretCustody(context?: Pick<RpcActionExecutorContext,
  'machineAdmission' | 'requesterSessionBootstrap' | 'callerInputAuthorization' | 'externalActionExecutionAuthorization'>,
  authorization = readPluginInvocationRequester(context).authorization,
): Readonly<{ requesterAccount?: SavedSecretOperationContextV1; requesterSavedSecretCustodyWithheld?: true }> {
  const signedAccount = readRequesterAccountActionContext(authorization)?.savedSecretOperationContext;
  if (signedAccount) return { requesterAccount: signedAccount };
  const binding = authorization?.binding;
  if (binding && (isScopedDetachedRunBindingV1(binding) || isScopedReviewStartBindingV1(binding))) {
    return { requesterSavedSecretCustodyWithheld: true };
  }
  const requester = resolveReceivedSessionRequester({
    requesterSessionBootstrap: context?.requesterSessionBootstrap,
    machineAdmission: context?.machineAdmission,
    externalActionExecutionAuthorization: authorization,
  });
  if (requester === null) return {};
  return requester !== 'unavailable' && 'savedSecretOperationContext' in requester
    ? { requesterAccount: requester.savedSecretOperationContext }
    : { requesterSavedSecretCustodyWithheld: true };
}

/** Enumerable only for host-local object spread; HTTP header enumeration omits Symbols. */
export const requesterAccountEncryptionMode = Symbol('admittedRequesterAccountEncryptionMode');
export type RequesterAccountAuthorizationHeaders = Readonly<Record<string, string>> & Readonly<{
  [requesterAccountEncryptionMode]?: 'plain' | 'e2ee';
}>;

/**
 * Host-local custody facet; strict parsing/JSON forwarding cannot carry credentials or settings.
 * The one requester-read chooser (Coordination ruling 2026-11-23 20:15Z): present, a row is read
 * with the requester's own open Account custody; absent, through the admitted work's signed
 * admission. Never with the root of the Action being executed.
 */
export function readRequesterAccountActionContext(authorization?: ExternalActionExecutionAuthorizationV1): RequesterAccountActionContext | null {
  const context = readRequesterAccountCarrierContext(authorization);
  return context && 'savedSecretOperationContext' in context ? context : null;
}

/** Read the guest's Action choices without opening their private Account Settings. */
export async function readRequesterAccountActionsSettings(authorization: ExternalActionExecutionAuthorizationV1) {
  const operation = readRequesterAccountActionContext(authorization)?.savedSecretOperationContext;
  if (operation?.settingsWithheld) {
    const { readWithheldRequesterActionsSettings } = await import('@/settings/accountSettings/withheldRequesterAccountSettings');
    return readWithheldRequesterActionsSettings(authorization.binding.accountId);
  }
  return operation?.readSnapshot()?.settings.actionsSettingsV1;
}

/** Signs what admitted work still writes after its caller left: the same requester, under this computer's own lifetime. */
export async function createAdmittedWorkRequestHeaders(authorization: ExternalActionExecutionAuthorizationV1,
  request: Parameters<NonNullable<ExternalActionExecutionAuthorizationV1['requesterHttpProjection']>['createRequestHeaders']>[0]) {
  const headers = await authorization.requesterHttpProjection?.createRequestHeaders(request);
  if (headers) return headers;
  let retained: Awaited<ReturnType<NonNullable<RequesterAccountActionContext['retainForOperation']>>> | undefined;
  try { retained = await readRequesterAccountActionContext(authorization)?.retainForOperation?.(); }
  catch (error) {
    // The custody is gone: each caller gives its own refusal.
    if (parseActionExecuteFailure(error)?.errorCode === 'requester_account_context_unavailable') return null;
    throw error;
  }
  try { return await retained?.authorization.requesterHttpProjection?.createRequestHeaders(request) ?? null; }
  finally { await retained?.dispose(); }
}

/**
 * The admitted requester of one Run invocation. A direct call carries it as caller input; a local
 * child carries its parent's admitted Action. Run settings, defaults and Home all read this choice.
 */
export function readRunRequesterAuthorization(ingress?: Pick<RpcHandlerContext, 'callerInputAuthorization' | 'localActionContext'>):
  ExternalActionExecutionAuthorizationV1 | undefined {
  return ingress?.callerInputAuthorization ?? ingress?.localActionContext?.externalActionExecutionAuthorization;
}

/** Select private author custody once; a signed requester cannot inherit the daemon Account. */
export function resolveRequesterSavedSecretActionCustody(input: Readonly<{
  authorization?: ExternalActionExecutionAuthorizationV1;
  credentials: StoredCredentials;
  operationContext?: SavedSecretOperationContextV1;
  ownAccountSessionBind?: true;
  settingsRequirement?: 'requester_account_settings';
}>): Readonly<{ credentials: StoredCredentials; operation: SavedSecretOperationContextV1 | undefined }> {
  const requester = readRequesterAccountActionContext(input.authorization);
  if (requester && !requester.accountSettingsContext) {
    throw createRequesterSettingsUnavailableError(input.settingsRequirement ?? 'saved_secret',
      input.settingsRequirement ? REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 : undefined);
  }
  const binding = input.authorization?.binding;
  const ownCustody = input.ownAccountSessionBind === true;
  const operation = requester?.savedSecretOperationContext
    ?? (!binding || ownCustody ? input.operationContext : undefined);
  if (binding && !ownCustody && !operation) throw Object.assign(createActionExecuteFailureError({ ok: false,
    errorCode: 'client_required', error: 'client_required' }), { message: 'Saved Secret requester custody is unavailable' });
  return { credentials: operation?.credentials ?? input.credentials, operation };
}

/**
 * Custody for resolving a Session's unset defaults. Another person's Machine holds the requester's
 * sealed decision, never their Settings: every step then uses only the defaults that travelled with
 * the request, and the operation that would read Settings is withheld. A bound private source still
 * refuses through resolveRequesterSavedSecretActionCustody.
 */
export function resolveRequesterSessionDefaultsCustody(input: Parameters<typeof resolveRequesterSavedSecretActionCustody>[0]):
  ReturnType<typeof resolveRequesterSavedSecretActionCustody> & Readonly<{ settingsWithheld: boolean; serverHttpBaseUrl?: string }> {
  const requester = readRequesterAccountActionContext(input.authorization);
  if (requester && !requester.accountSettingsContext) {
    return { credentials: requester.credentials, operation: undefined, settingsWithheld: true,
      serverHttpBaseUrl: requester.serverHttpBaseUrl };
  }
  const custody = resolveRequesterSavedSecretActionCustody(input);
  return { ...custody, settingsWithheld: false, serverHttpBaseUrl: custody.operation?.serverHttpBaseUrl };
}

/** Keep admitted custody when its owner enriches the same signed root. */
export function rebindRequesterAccountActionContext(
  authorization: ExternalActionExecutionAuthorizationV1,
  previous: ExternalActionExecutionAuthorizationV1,
  retainedContext?: RequesterAccountActionContext,
): ExternalActionExecutionAuthorizationV1 {
  const context = retainedContext ?? readRequesterAccountCarrierContext(previous);
  if (!context) return authorization;
  const source = retainedContext ? authorization.requesterAccountProjection! : previous.requesterAccountProjection!;
  const descriptors = Object.getOwnPropertyDescriptors(source);
  Reflect.deleteProperty(descriptors, requesterActionContext);
  const projection = Object.defineProperties({ ...source }, descriptors);
  const carrier: ExternalActionExecutionAuthorizationV1 = Object.defineProperties({ ...authorization }, {
    ...Object.getOwnPropertyDescriptors(authorization),
    requesterAccountProjection: { value: projection, enumerable: false },
  });
  // An operation's own proof stays; the one of the call that asked for it ends with that call.
  const verifiedRequester = readRetainedVerifiedExternalActionRequester(authorization)
    ?? readRetainedVerifiedExternalActionRequester(previous);
  const approvedData = approvedAskPluginData.get(previous);
  const pressedMaterial = readPressedWorkflowMaterial(previous);
  // Only enrich the same signed root with its admitted private data.
  const sameRoot = (verifiedRequester || approvedData || pressedMaterial) && authorization.token === previous.token
    && sameStrictJsonValue(authorization.binding, previous.binding);
  const bound = verifiedRequester && sameRoot
    ? retainVerifiedExternalActionRequester({ ...verifiedRequester, authorization: carrier })
    : carrier;
  if (approvedData && sameRoot) approvedAskPluginData.set(bound, approvedData);
  if (pressedMaterial && sameRoot) retainPressedWorkflowMaterial(bound, pressedMaterial);
  Object.defineProperty(projection, requesterActionContext, {
    value: Object.freeze({ ...context, authorization: bound }), enumerable: false,
  });
  Object.freeze(projection);
  return Object.freeze(bound);
}

export function createRequesterEncryptionResolver(credentials: StoredCredentials, serverIdentityId: string,
  isCurrent: () => Promise<boolean>): ResolveExternalActionEncryption {
  return async signal => {
    if (signal?.aborted || !await isCurrent()) return null;
    const material = resolveCliAccountScopedCryptoMaterial(credentials);
    return material ? { serverIdentityId, material: projectExternalActionAccountMaterialV2(material) } : null;
  };
}

/** Both ingress owners construct the same private Account facet from their admitted facts.
 * The supplying owner keeps its existing observation/publication retirement. */
export function createAdmittedRequesterAccountActionContext(params: Readonly<{
  input: Readonly<{
    credentials: StoredCredentials;
    olderSourceCredentials?: StoredCredentials;
    serverIdentityId: string;
    serverHttpBaseUrl: string;
    isCurrent(): Promise<boolean>;
    isCustodyCurrent?: () => Promise<boolean>;
    isRetainedCustodyCurrent?: () => Promise<boolean>;
    purpose?: ExternalActionRequesterAccountContextPurposeV1;
    invocation?: ExternalActionRequesterInvocationV1;
    workspaceSyncRows?: WorkspaceSyncRequestRowsV1;
    runSignIns?: WorkflowRunSignInsV1;
    deploymentChildExecution?: import('@happier-dev/protocol/socketRpc').WorkspaceSyncSourceExecutionV1;
    deploymentChild?: import('@happier-dev/protocol').DeploymentChildRpcV1;
  }>;
  authorization: ExternalActionExecutionAuthorizationV1;
  currentness: AccountEncryptionCurrentnessResponse;
  accountSettingsContext: AccountSettingsContext | null;
  savedSecretOperationContext: SavedSecretOperationContextV1;
  settingsPublication?: ReturnType<typeof createRequesterAccountSettingsPublication>;
  observation: ReturnType<typeof acquireRequesterAccountEncryptionCurrentness>;
  onRetire(): Promise<void>;
}>): RequesterAccountActionContext {
  const { input, authorization, currentness, accountSettingsContext, savedSecretOperationContext,
    settingsPublication, observation } = params;
  const sourcePreparation = input.purpose?.kind === 'workspace_sync_prepare' && input.isCustodyCurrent !== undefined;
  let live = true;
  let references = 1;
  let ingressReleased = false;
  const release = async () => { if (--references === 0) { live = false; await params.onRetire(); } };
  const retain = () => {
    if (!live) throw createRequesterAccountContextRetiredError();
    references += 1;
    let released = false;
    return async () => { if (!released) { released = true; await release(); } };
  };
  const refreshAccountSettings = settingsPublication?.ensureCurrent ?? authorization.requesterAccountProjection!.isCurrent;
  const resolveEncryption = createRequesterEncryptionResolver(input.credentials, input.serverIdentityId,
    authorization.requesterAccountProjection!.isCurrent);
  const retainCustodyFrom = (source: SavedSecretOperationContextV1): (signal?: AbortSignal) => RetainedRequesterAccountCustody => (signal?: AbortSignal) => {
    const isInstalledCurrent = input.isRetainedCustodyCurrent!;
    const snapshot = accountSettingsContext ? source.readSnapshot() : null;
    if (accountSettingsContext && !snapshot) throw createRequesterAccountContextRetiredError();
    const releaseReference = retain();
    let retained = true;
    const isLive = () => retained && live && !signal?.aborted;
    const isInstalledCustodyCurrent = async () => isLive() && await isInstalledCurrent() && isLive();
    const isRetainedCurrent = async () => await isInstalledCustodyCurrent() && observation.isCurrent(currentness);
    const retainedSecrets = createInvocationSavedSecretOperationContextV1({
      credentials: input.credentials, snapshot, serverHttpBaseUrl: input.serverHttpBaseUrl,
      machineAdmission: source.machineAdmission, isCurrent: isRetainedCurrent,
      settingsWithheld: source.settingsWithheld, accountMaterialWithheld: source.accountMaterialWithheld,
    });
    const retainedPublication = snapshot ? createRequesterAccountSettingsPublication({
      observation: observation, currentness, operationContext: retainedSecrets,
    }) : undefined;
    return Object.freeze({
      isCurrent: isRetainedCurrent,
      prepareForOperation: async () => {
        if (!await isInstalledCustodyCurrent()) return false;
        if (observation.isCurrent(currentness)) return true;
        // A missing observation can recover at dispatch. A retired installation
        // or a different encryption identity cannot lend its private material.
        try { await observation.read(signal); }
        catch (error) {
          if (error instanceof AccountEncryptionCurrentnessUnavailableError && !isHomeReconnectInterruption(error)) return false;
          throw error;
        }
        return await isRetainedCurrent();
      },
      savedSecretOperationContext: retainedSecrets,
      refreshAccountSettings: retainedPublication?.ensureCurrent ?? isRetainedCurrent,
      retainCustody: retainCustodyFrom(retainedSecrets),
      release: async () => { if (retained) { retained = false; retainedPublication?.dispose();
        try { await retainedSecrets.isCurrent(); } finally { await releaseReference(); } } },
    });
  };
  // HTTP projection retains this exact private Account facet. Its symbol is
  // not an authorization input and never enters the public carrier schema.
  const projectionDescriptors = Object.getOwnPropertyDescriptors(authorization.requesterAccountProjection!);
  Reflect.deleteProperty(projectionDescriptors, requesterActionContext);
  const projection = Object.defineProperties({ ...authorization.requesterAccountProjection! }, projectionDescriptors);
  const carrier: ExternalActionExecutionAuthorizationV1 = Object.defineProperties({ ...authorization }, {
    ...Object.getOwnPropertyDescriptors(authorization),
    requesterAccountProjection: { value: projection, enumerable: false },
  });
  const context: RequesterAccountActionContext = Object.freeze({ credentials: input.credentials, accountEncryptionCurrentness: currentness,
    ...(input.olderSourceCredentials ? { olderSourceCredentials: input.olderSourceCredentials } : {}),
    accountSettingsContext,
    savedSecretOperationContext,
    ...(input.deploymentChildExecution ? { deploymentChildExecution: input.deploymentChildExecution } : {}),
    ...(input.deploymentChild ? { deploymentChild: input.deploymentChild } : {}),
    ...(input.invocation ? { invocation: input.invocation } : {}),
    ...(input.workspaceSyncRows ? { workspaceSyncRows: input.workspaceSyncRows } : {}),
    ...(input.runSignIns ? { runSignIns: input.runSignIns } : {}),
    authorization: carrier, resolveEncryption,
    refreshAccountSettings,
    readHomeSessionDefaults: observation.readHomeSessionDefaults,
    subscribeEnvironmentAccess: observation.subscribeEnvironmentAccess,
    waitForPendingChanges: observation.waitForPendingChanges,
    serverHttpBaseUrl: input.serverHttpBaseUrl,
    // input.isCurrent spent Home admission above. Finite work keeps installed
    // custody; only a forwarded receiver retains its own child proof.
    isCurrent: input.purpose?.kind === 'machine_rpc' && input.purpose.recipient
      ? async () => await authorization.requesterAccountProjection!.isCurrent()
        && await input.isCurrent() && await authorization.requesterAccountProjection!.isCurrent()
      : authorization.requesterAccountProjection!.isCurrent,
    ...(input.isCustodyCurrent && !sourcePreparation ? { isCustodyCurrent: authorization.requesterAccountProjection!.isCurrent } : {}),
    ...(input.isRetainedCustodyCurrent ? { retainCustody: retainCustodyFrom(savedSecretOperationContext) } : {}),
    retain,
    dispose: async () => { if (!ingressReleased) { ingressReleased = true; await release(); } },
  });
  Object.defineProperty(projection, requesterActionContext, { value: context, enumerable: false });
  Object.freeze(projection);
  Object.freeze(carrier);
  return context;
}
