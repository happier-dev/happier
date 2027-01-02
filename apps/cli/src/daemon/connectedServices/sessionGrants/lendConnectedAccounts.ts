import { prepareBorrowedBackgroundRunModelV1 } from '@happier-dev/protocol/execution/runs/borrowedPoolModelV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { readConnectedAccountPoolStartMemberV4, sameQualifiedConnectedAccountGroupRef, type QualifiedConnectedAccountGroupRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { readKeptWorkflowStartContentProbesV1 } from '@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1';
import { prepareCliKeptWorkflowStartContent } from '@/session/creation/restrictedSessionStart';
import { createActionExecuteFailureError, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ReadKeptWorkflowSignInsV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED, CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE, readConnectedAccountAccessOnlyExpiryMsV1, readPersonalConnectedAccountSessionRefusalV1 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef, type ReviewedConnectedAccountV1 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { ProviderConnectionId } from '@happier-dev/protocol/providers/ids';
import { type WorkflowOwnAgentPresetCheckV1, prepareKeptOwnAgentsV1, prepareRunOwnAgentsV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { assertRunProviderPlacementV1, lendRunProviderKeysV1, listRunProviderKeyRefsV1, readRunProvidersV1, type NewOwnRunProviderPlacementCheckV1 } from '@happier-dev/protocol/workflows/workflowRunProvidersV1';
import { readArmedWorkflowSignInNeedsV1, type readWorkflowRunSignInNeedsV1 } from '@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1';
import { readDetachedStartProviderConnectionIdsV1 } from '@happier-dev/protocol/actions/executor/review/engineRunSelection';
import { createPoolWithoutAccountRefusalV1, POOL_WITHOUT_ACCOUNT, createRestrictedWorkflowUnsealedAccountRefusalV1, lendRunConnectedAccountV1, listBackgroundRunOwnAgentTargetsV1, listWorkflowRunLentAccountsV1, nameSharedPoolStartFailureV1, readBackgroundRunSignInNeedsV1, readBackgroundRunSignInRefusalV1, readPressedWorkflowOwnMachineRefusalV1, readRestrictedWorkflowSignInChoicesV1, readWorkflowLentBrokeredModelsV1, resolveWorkflowRunPoolSignInsV1, withRunOwnAgentsV1, withWorkflowRunPermissionDefaultsV1, type LentRunConnectedAccountV1, type WorkflowPoolModelChoiceV1, type WorkflowRunSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';

import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { resolveExecutionRunRuntimeBackendId } from '@/agent/runtime/bridges/executionRun/backendTargets';
import { AccountEncryptionMaterialUnavailableError } from '@/api/client/encryptionKey';
import { listQualifiedConnectedAccountsV4, QualifiedConnectedAccountCredentialReadError, readQualifiedConnectedAccountCredentialV4, readQualifiedConnectedAccountGroupV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import { readConnectedAccountAuthenticationMode } from '../connectedAccountMachinePlacement';
import { createRequesterAgentReads } from '@/session/creation/requesterAgentReads';
import { ConnectedServicesDefaultUnavailableError, createCredentialsSpawnConnectedServicesTeamResourceCatalogResolver,
  resolveSessionSpawnConnectedServicesDefaultsPayload } from '@/session/services/spawnConnectedServicesDefaults';

import { readQualifiedConnectedAccountConfigurationMaterial, readQualifiedConnectedAccountCredentialMaterial } from '../qualifiedConnectedAccountEstablishedRuntimeOwner';

type Lender = Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  accountMode: 'plain' | 'e2ee' | 'unknown';
  signal?: AbortSignal | undefined;
}>;

type SavedSecretReads = Pick<ReturnType<typeof createRequesterAgentReads>, 'readSavedSecretValues'>;

export { readPersonalConnectedAccountMachineRefusal as readPreviouslyLentConnectedAccountRefusal } from '../connectedAccountMachinePlacement';

/** A schedule preview may resolve the requester's exact account from metadata alone. */
export async function readFixedReadConnectedAccount(source: Readonly<{ credentials: Pick<StoredCredentials, 'token'>; serverHttpBaseUrl?: string }>,
  account: QualifiedConnectedAccountRef, ownerAccountId: string, signal?: AbortSignal): Promise<ReviewedConnectedAccountV1 | null> {
  const { token } = source.credentials;
  if (readAccountIdFromToken(token) !== ownerAccountId) return null;
  const read = () => listQualifiedConnectedAccountsV4({ token, accounts: [account], signal });
  const { accounts } = await (source.serverHttpBaseUrl ? runWithServerHttpBaseUrl(source.serverHttpBaseUrl, read) : read());
  return accounts.some(entry => sameQualifiedConnectedAccountRef(entry.ref, account)) ? { account, ownerAccountId } : null;
}

/** One account read as this person and cut to what its mode may lend, before anything starts on the other Machine. */
export async function lendConnectedAccount({ credentials, serverHttpBaseUrl, accountMode, signal, reads }: Lender & Readonly<{ reads: SavedSecretReads }>,
  { service, accountId }: QualifiedConnectedAccountRef, ownMachine = false, restrictedWorkflow = false): Promise<LentRunConnectedAccountV1> {
  const account = { service, accountId };
  let destinationDenied = false;
  const lent = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => lendRunConnectedAccountV1(account, {
    readCredential: observe => readQualifiedConnectedAccountCredentialMaterial({
      credentials, account, getAccountEncryptionMode: async () => accountMode, signal,
      secrets: { async admit() {}, async read(ref) {
        const secret = (await reads.readSavedSecretValues([ref])).get(ref);
        if (secret?.sendable === false) destinationDenied = true;
        return secret?.sendable ? secret.value : null;
      } },
      readCredential: async input => {
        const snapshot = await readQualifiedConnectedAccountCredentialV4(input).catch((error: unknown) => {
          if (error instanceof QualifiedConnectedAccountCredentialReadError && error.kind === 'present_but_unusable') return null;
          throw error;
        });
        if (snapshot) observe(snapshot);
        return snapshot;
      },
    }),
    readAuthenticationMode: id => readConnectedAccountAuthenticationMode(account.service, id),
    readConfiguration: material => readQualifiedConnectedAccountConfigurationMaterial({ credentials, material, signal }),
    ownMachine, restrictedWorkflow, nowMs: Date.now,
  }));
  if (destinationDenied && 'refusal' in lent.content && lent.content.refusal === 'connected_service_credential_reconnect_required') {
    return { ...lent, content: { ...lent.content, refusal: 'connected_account_not_lendable' } };
  }
  return lent;
}

/** This person's default accounts for one Agent. */
export async function readAgentSignInDefault({ credentials, serverHttpBaseUrl, signal, isCurrent }: Pick<Lender, 'credentials' | 'serverHttpBaseUrl' | 'signal'>
  & Readonly<{ isCurrent(): Promise<boolean> }>, target: AgentExecutionTargetV1, sessionSource: 'local' | 'cloud' = 'local', defaultServiceIds?: ReadonlySet<string>): Promise<ConnectedServiceBindingsV2 | null> {
  const resolveTeamCredentialResourceCatalog = createCredentialsSpawnConnectedServicesTeamResourceCatalogResolver(credentials);
  const defaults = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => resolveSessionSpawnConnectedServicesDefaultsPayload({
    credentials, isCurrent, agentId: resolveExecutionRunRuntimeBackendId(target), sessionSource, defaultServiceIds, ...(signal ? { signal } : {}),
    ...(resolveTeamCredentialResourceCatalog ? { resolveTeamCredentialResourceCatalog } : {}) })).catch((error: unknown) => {
    if (!(error instanceof ConnectedServicesDefaultUnavailableError)) throw error;
    throw createActionExecuteFailureError({ ok: false, errorCode: error.code, error: error.reason,
      details: error.details, failureCause: error.failureCause.actionCause, effectAttempted: false });
  });
  return defaults?.connectedServices ?? null;
}

type RunLender = Lender & Readonly<{ isCurrent(): Promise<boolean>;
  /** Whose computer it is. Without it only the person's own saved secrets go along. */
  custodianAccountId?: string }>;
/** What the Run starts on: somebody else's computer, which the lender names the owner of, or one of this person's own that is only made for it. */
type RunComputer = Readonly<{ kind: 'new-own'; machineId?: string; checkPlacement?: NewOwnRunProviderPlacementCheckV1 }> | Readonly<{ kind: 'machine'; machineId: string }>;

type ProviderSignIns = Pick<WorkflowRunSignInsV1, 'providers' | 'providerKeys'>;

/** The Provider connections the steps name, with their keys as this computer reads them for the one that runs them. */
async function lendProviders(lender: Lender, reads: ReturnType<typeof createRequesterAgentReads>,
  connectionIds: ReadonlySet<ProviderConnectionId>, computer: RunComputer): Promise<ProviderSignIns> {
  if (connectionIds.size === 0) return {};
  const { credentials, serverHttpBaseUrl, signal } = lender;
  const operationContext = await reads.readOperation();
  const [{ prepareProviderConnectionsCatalogForCli }, { resolveAccountSettingsScopeKey }] = await Promise.all([
    import('@/providers/settings/hydrate'), import('@/settings/accountSettings/accountSettingsScopeKey')]);
  const snapshot = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => prepareProviderConnectionsCatalogForCli({
    expectedScopeKey: resolveAccountSettingsScopeKey(credentials), operationContext, signal }));
  const providers = readRunProvidersV1(connectionIds, { snapshot, computer,
    definitions: [...readCurrentContributionRegistry().providersByContributionKey]
      .map(([contributionKey, { definition, provenance }]) => ({ contributionKey, definition, provenance })) });
  const refs = listRunProviderKeyRefsV1(providers, computer.kind === 'machine' ? { machineId: computer.machineId, own: false } : { machineId: 'new', own: true });
  return { providers, providerKeys: await lendRunProviderKeysV1(refs, reads.readSavedSecretValues) };
}

type RunSignInNeeds = Pick<ReturnType<typeof readArmedWorkflowSignInNeedsV1>,
  'agentTargets' | 'connectedServices' | 'fixedReadAccounts' | 'providerConnectionIds' | 'defaultServiceIdsByAgentTargetKey'>
  & Partial<Pick<ReturnType<typeof readArmedWorkflowSignInNeedsV1>, 'poolModelChoices'>>;

async function readSignInChoices(lender: RunLender, needs: RunSignInNeeds, machineId?: string,
  prepared?: Awaited<ReturnType<typeof prepareCliBorrowedBackgroundRunModel>>) {
  const defaultsByAgentTargetKey: Record<string, ConnectedServiceBindingsV2> = {};
  for (const [key, target] of needs.agentTargets) {
    const defaults = prepared ? prepared.defaultsByAgentTargetKey[key]
      : await readAgentSignInDefault(lender, target, 'local', needs.defaultServiceIdsByAgentTargetKey?.get(key));
    if (defaults) defaultsByAgentTargetKey[key] = defaults;
  }
  const choices = [...needs.connectedServices, ...Object.values(defaultsByAgentTargetKey)];
  const { pools, personal } = await readRunPoolSignIns(lender, needs.poolModelChoices, defaultsByAgentTargetKey, choices,
    machineId, prepared?.readPoolMember);
  return { defaultsByAgentTargetKey, pools, personal, choices };
}

async function readRunPoolSignIns(
  lender: Lender, poolModelChoices: RunSignInNeeds['poolModelChoices'],
  defaultsByAgentTargetKey: WorkflowRunSignInsV1['defaultsByAgentTargetKey'],
  choices: readonly ConnectedServiceBindingsV2[], machineId?: string,
  readPoolMember = (group: QualifiedConnectedAccountGroupRef) => readRequesterPoolMember(lender, group),
  allowDirect = true,
) {
  return resolveWorkflowRunPoolSignInsV1({ choices, poolModelChoices, defaultsByAgentTargetKey, readPoolMember,
    selectBorrowedPoolModel: async (credential, agent, modelId) => {
      const { selectCliPoolTeamModel } = await import('@/session/services/sessionTeamCredentialProviderCatalog');
      return selectCliPoolTeamModel({ ...lender, machineId, allowDirect }, credential,
        { ...agent, resolvedAgentId: resolveExecutionRunRuntimeBackendId(agent.target) }, modelId === 'default' ? undefined : modelId);
    } });
}

/**
 * The accounts named, this person's default for each Agent and the Provider connections named, as they are now. One that
 * can't be lent keeps its reason.
 */
async function readSignIns(lender: RunLender, needs: RunSignInNeeds, computer: RunComputer,
  prepared?: Awaited<ReturnType<typeof prepareCliBorrowedBackgroundRunModel>>, restrictedWorkflow = false): ReturnType<ReadKeptWorkflowSignInsV1> {
  const versions: Awaited<ReturnType<ReadKeptWorkflowSignInsV1>>['accounts'] = [];
  const accountId = readAccountIdFromToken(lender.credentials.token);
  const ownMachine = computer.kind === 'new-own' || lender.custodianAccountId === accountId;
  const reads = createRequesterAgentReads({ ...lender, custodianAccountId: computer.kind === 'new-own' ? accountId ?? undefined : lender.custodianAccountId });
  const lentProviders = await lendProviders(lender, reads, needs.providerConnectionIds, computer);
  if (needs.agentTargets.size === 0 && needs.connectedServices.length === 0 && !needs.fixedReadAccounts?.length) return { accounts: versions,
    ...(lentProviders.providers ? { signIns: { defaultsByAgentTargetKey: {}, accounts: [], ...lentProviders } } : {}) };
  const accounts: WorkflowRunSignInsV1['accounts'] = [];
  const { defaultsByAgentTargetKey, pools, personal, choices } = await readSignInChoices(lender, needs, computer.machineId, prepared);
  for (const account of listWorkflowRunLentAccountsV1(choices, personal, needs.fixedReadAccounts)) {
    const { credentialRevision, content } = await lendConnectedAccount({ ...lender, reads }, account, ownMachine, restrictedWorkflow);
    versions.push({ account, credentialRevision });
    accounts.push({ account, content });
  }
  return { accounts: versions, signIns: { defaultsByAgentTargetKey, ...(pools.length > 0 ? { pools } : {}), accounts, ...lentProviders } };
}

function readRequesterPool(
  { credentials, serverHttpBaseUrl, signal }: Pick<RunLender, 'credentials' | 'serverHttpBaseUrl' | 'signal'>,
  group: QualifiedConnectedAccountGroupRef,
) {
  return runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readQualifiedConnectedAccountGroupV4({ token: credentials.token, group, signal }));
}

export async function readRequesterPoolMember(lender: Parameters<typeof readRequesterPool>[0], group: QualifiedConnectedAccountGroupRef) {
  return readConnectedAccountPoolStartMemberV4(await readRequesterPool(lender, group));
}

/** Resolve an explicit Workflow pool before starting a detached Run without a Session. */
export async function readPlainGuestWorkflowStepPools(lender: Lender, machineId: string,
  choice: WorkflowPoolModelChoiceV1 & Readonly<{ connectedServices: ConnectedServiceBindingsV2 }>): Promise<Pick<WorkflowRunSignInsV1, 'pools'>> {
  const { pools } = await readRunPoolSignIns(lender, [choice], {}, [choice.connectedServices], machineId, undefined, false);
  return { pools };
}

/** The pool member and default read during model selection also supply this start's personal sign-ins. */
export async function prepareCliBorrowedBackgroundRunModel(lender: RunLender, input: unknown, machineId: string) {
  const pools = new Map<string, ReturnType<typeof readRequesterPoolMember>>();
  const readPoolMember = (group: QualifiedConnectedAccountGroupRef) => {
    const key = JSON.stringify([buildQualifiedPluginContributionKey(group.service), group.groupId]);
    let member = pools.get(key);
    if (!member) {
      member = readRequesterPoolMember(lender, group);
      pools.set(key, member);
    }
    return member;
  };
  const prepared = await prepareBorrowedBackgroundRunModelV1(input, {
    readDefault: (target, serviceIds) => readAgentSignInDefault(lender, target, 'local', serviceIds),
    readPoolMember,
    selectBorrowedPoolModel: async (credential, agent, modelId) => {
      const { selectCliPoolTeamModel } = await import('@/session/services/sessionTeamCredentialProviderCatalog');
      return selectCliPoolTeamModel({ ...lender, machineId, allowDirect: false }, credential, agent, modelId);
    },
  });
  return { ...prepared, readPoolMember };
}

export async function readRestrictedWorkflowRunSignIns(lender: RunLender,
  needs: RunSignInNeeds & Pick<ReturnType<typeof readWorkflowRunSignInNeedsV1>, 'startAgentTargets'>, machineId: string, plainGuest: boolean, checkPresetBindings?: WorkflowOwnAgentPresetCheckV1): Promise<Readonly<{
    signIns?: WorkflowRunSignInsV1;
    lentTeamModels: ReturnType<typeof readWorkflowLentBrokeredModelsV1>;
  }>> {
  const personalNeeds = plainGuest ? needs : { ...needs, poolModelChoices: undefined };
  if (lender.accountMode === 'plain' && !plainGuest) {
    const { choices, personal } = await readRestrictedWorkflowSignInChoicesV1(() => readSignInChoices(lender, personalNeeds, machineId));
    const [account] = listWorkflowRunLentAccountsV1(choices, personal);
    if (account) throw createRestrictedWorkflowUnsealedAccountRefusalV1(account.service);
    const lentTeamModels = readWorkflowLentBrokeredModelsV1(needs.poolModelChoices ?? []);
    if (needs.providerConnectionIds.size === 0) return { lentTeamModels };
    const providers = await lendProviders(lender, createRequesterAgentReads(lender), needs.providerConnectionIds, { kind: 'machine', machineId });
    assertRunProviderPlacementV1(providers);
    return { signIns: { defaultsByAgentTargetKey: {}, accounts: [], ...providers }, lentTeamModels };
  }

  const read = () => readSignIns(lender, personalNeeds, { kind: 'machine', machineId }, undefined, true);
  const { signIns } = await (plainGuest ? read() : readRestrictedWorkflowSignInChoicesV1(read));
  assertRunProviderPlacementV1(signIns);
  const refusal = readPressedWorkflowOwnMachineRefusalV1(signIns);
  if (refusal) throw createActionExecuteFailureError(refusal);
  const own = await prepareRunOwnAgentsV1(needs.startAgentTargets.values(), { required: true, ...createRequesterAgentReads(lender),
    checkPresetBindings });
  if (!own.ok) throw createActionExecuteFailureError(own);
  return { signIns: withRunOwnAgentsV1(signIns, own.ownAgents),
    lentTeamModels: readWorkflowLentBrokeredModelsV1(needs.poolModelChoices ?? [], signIns?.pools) };
}

export async function readPlainDetachedStartProviderSignIns(lender: RunLender,
  selection: Parameters<typeof readDetachedStartProviderConnectionIdsV1>[0], machineId: string): Promise<ProviderSignIns | undefined> {
  const signIns = await lendProviders(lender, createRequesterAgentReads(lender),
    readDetachedStartProviderConnectionIdsV1(selection), { kind: 'machine', machineId });
  assertRunProviderPlacementV1(signIns);
  return signIns.providers?.length ? signIns : undefined;
}

export async function readFullWorkflowRunSignIns(lender: RunLender,
  needs: ReturnType<typeof readWorkflowRunSignInNeedsV1>, machineId: string): Promise<WorkflowRunSignInsV1 | undefined> {
  const { signIns } = await readSignIns(lender, needs, { kind: 'machine', machineId });
  const own = await prepareRunOwnAgentsV1(needs.startAgentTargets.values(), { required: true, ...createRequesterAgentReads(lender) });
  if (!own.ok) throw createActionExecuteFailureError(own);
  return withRunOwnAgentsV1(signIns, own.ownAgents);
}

/** What one background Run on another person's Machine needs: the account it names or this person's default for its Agent, and that Agent when it is their own. */
export async function readBackgroundRunSignIns(lender: RunLender, input: unknown, machineId: string,
  prepared?: Awaited<ReturnType<typeof prepareCliBorrowedBackgroundRunModel>>): Promise<WorkflowRunSignInsV1 | undefined> {
  const { signIns } = await readSignIns(lender, readBackgroundRunSignInNeedsV1(input), { kind: 'machine', machineId }, prepared);
  const refusal = readBackgroundRunSignInRefusalV1(input, signIns);
  if (refusal?.code === POOL_WITHOUT_ACCOUNT && refusal.label) throw createPoolWithoutAccountRefusalV1(refusal.label);
  if (refusal) throw createActionExecuteFailureError({ ok: false, errorCode: refusal.code,
    error: refusal.code === CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED ? CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE : refusal.code,
    ...(refusal.label ? { details: { accountName: refusal.label } } : {}), effectAttempted: false });
  assertRunProviderPlacementV1(signIns);
  const own = await prepareRunOwnAgentsV1(listBackgroundRunOwnAgentTargetsV1(input), { required: true, ...createRequesterAgentReads(lender) });
  if (!own.ok) throw createActionExecuteFailureError(own);
  return withRunOwnAgentsV1(signIns, own.ownAgents);
}

/**
 * The accounts, own Agents and Provider connections of a Workflow that is due, read by this person's own computer for the one it makes for the Run. The saved
 * start holds none: its steps say which they use, and this reads them as they are now. A step whose account
 * can't be lent stops with that reason.
 */
export async function readDueStartSignIns(lender: RunLender,
  start: Parameters<typeof readArmedWorkflowSignInNeedsV1>[0], machineId?: string): Promise<WorkflowRunSignInsV1 | undefined> {
  const primary = start.workflowCopy?.target?.definition ?? start.definition.inlineDefinition;
  const workflows = [...(primary ? [primary] : []), ...Object.values(start.workflowCopy?.children ?? {}).map(child => child.definition)];
  return (await readSignIns(lender, readArmedWorkflowSignInNeedsV1(start),
    { kind: 'new-own', machineId, checkPlacement: { kind: 'switch', workflows } })).signIns;
}

/** The same for a start another person's computer keeps, and which version of each that is. */
export async function readKeptWorkflowSignIns(lender: RunLender,
  start: Parameters<typeof readArmedWorkflowSignInNeedsV1>[0] & Parameters<typeof readKeptWorkflowStartContentProbesV1>[0], machineId: string,
  renewal: boolean, home?: Readonly<{ serverId: string; serverIdentityId: string }>, keepStartContent = false,
  permissionSettings?: Readonly<Record<string, string>>): ReturnType<ReadKeptWorkflowSignInsV1> {
  const needs = readArmedWorkflowSignInNeedsV1(start);
  const { signIns, accounts } = await readSignIns(lender, needs, { kind: 'machine', machineId });
  const reads = createRequesterAgentReads(lender);
  const own = await prepareKeptOwnAgentsV1(needs.startAgentTargets.values(), { ...reads, requiredDefinitionIds: renewal ? undefined : needs.stepAgentDefinitionIds });
  if (!own.ok) throw createActionExecuteFailureError(own);
  const startContent = home && await prepareCliKeptWorkflowStartContent({ ...lender, ...home, machineId }, reads,
    readKeptWorkflowStartContentProbesV1(start, needs.startAgentTargets.values()), keepStartContent);
  const birthSignIns = startContent && (startContent.startContent || startContent.startContentOmissions)
    ? { defaultsByAgentTargetKey: {}, accounts: [], ...signIns, ...startContent } : signIns;
  const withPermission = withWorkflowRunPermissionDefaultsV1(birthSignIns, needs.permissionDefaultAgentTargetKeys, permissionSettings);
  return { signIns: withRunOwnAgentsV1(withPermission, own.ownAgents), accounts, ownAgents: own.versions };
}

type WorkflowPoolLender = Lender & (
  Readonly<{ reads: SavedSecretReads; personalAccounts?: never }> |
  Readonly<{ reads?: never; personalAccounts: 'sealed' | 'native' }>
);

/** A new start can use only the requester's current member of each pool it names. */
export async function refreshWorkflowPoolSignIns(lender: WorkflowPoolLender, input: Readonly<{
  choices: readonly ConnectedServiceBindingsV2[]; poolModelChoices: readonly WorkflowPoolModelChoiceV1[];
}>, saved: WorkflowRunSignInsV1, machineId: string, ownMachine: boolean): Promise<WorkflowRunSignInsV1> {
  const { choices, poolModelChoices } = input;
  const { personalAccounts, reads } = lender;
  const readGroups: Array<QualifiedConnectedAccountGroupRef & { poolName: string }> = [];
  const previousPools = saved.pools ?? [];
  const { pools, personal } = await readRunPoolSignIns(lender, poolModelChoices, saved.defaultsByAgentTargetKey, choices, machineId, async group => {
    const current = await readRequesterPool(lender, group);
    readGroups.push({ ...group, poolName: current?.displayName ?? group.groupId });
    const member = readConnectedAccountPoolStartMemberV4(current);
    if (!member || member.kind === 'empty') {
      const previous = previousPools.find(pool => 'poolName' in pool && sameQualifiedConnectedAccountGroupRef(group, pool));
      if (previous && 'poolName' in previous) {
        const errorCode = 'connected_service_credential_reconnect_required';
        throw createActionExecuteFailureError(nameSharedPoolStartFailureV1(previous.poolName,
          { ok: false, errorCode, error: errorCode, effectAttempted: false }));
      }
    }
    return member;
  });
  if (readGroups.length === 0) return saved;

  const wasRead = (pool: QualifiedConnectedAccountGroupRef) => readGroups.some(group => sameQualifiedConnectedAccountGroupRef(group, pool));
  const otherPools = previousPools.filter(pool => !wasRead(pool));
  const currentPools = [...otherPools, ...pools];
  // The native runner opens the selected personal account from the requester's Account.
  if (personalAccounts === 'native') return { ...saved, pools: currentPools };
  const requireSealedPersonalGrants = personalAccounts === 'sealed';
  const separatelyNamed = listWorkflowRunLentAccountsV1(choices);
  const accounts = saved.accounts.filter(({ account }) => separatelyNamed.some(ref => sameQualifiedConnectedAccountRef(account, ref))
    || !previousPools.some(pool => 'accountId' in pool && wasRead(pool) && sameQualifiedConnectedAccountRef(account, pool))
    || otherPools.some(pool => 'accountId' in pool && sameQualifiedConnectedAccountRef(account, pool)));
  for (const account of listWorkflowRunLentAccountsV1(choices, personal)) {
    const active = personal.filter(pool => sameQualifiedConnectedAccountRef(account, pool));
    const [pool] = active;
    if (!pool) continue;
    const existing = accounts.findIndex(entry => sameQualifiedConnectedAccountRef(entry.account, account));
    const previous = previousPools.filter(pool => 'accountId' in pool && sameQualifiedConnectedAccountRef(account, pool));
    if (existing !== -1 && (previous.length === 0 || separatelyNamed.some(ref => sameQualifiedConnectedAccountRef(account, ref)))) continue;
    const kept = requireSealedPersonalGrants || !ownMachine && previous.some(old => active.some(group => sameQualifiedConnectedAccountGroupRef(old, group)))
      ? saved.accounts.find(entry => sameQualifiedConnectedAccountRef(entry.account, account)) : undefined;
    const poolName = readGroups.find(group => sameQualifiedConnectedAccountGroupRef(group, pool))?.poolName ?? pool.groupId;
    // The detached runner opens the grants sealed in the Workflow start.
    const fresh = kept ?? (reads
      ? await lendConnectedAccount({ ...lender, reads }, account, ownMachine).then(({ content }) => ({ account,
        content: 'refusal' in content ? { ...content, label: poolName } : content }), (error: unknown) => {
        if (!(error instanceof AccountEncryptionMaterialUnavailableError)) throw error;
        throw createActionExecuteFailureError({ ok: false, errorCode: error.code, error: `“${poolName}” · ${error.message}`,
          details: { poolName }, effectAttempted: false });
      })
      : { account, content: { refusal: 'connected_account_not_lendable' as const, label: poolName } });
    if (existing === -1) accounts.push(fresh);
    else accounts[existing] = fresh;
  }
  return { ...saved, pools: currentPools, accounts };
}

/** The accounts a schedule was saved with, for a start that is due now. A token that has ended since says so by its account's name. */
export function readKeptSignInsForStart(signIns: WorkflowRunSignInsV1, nowMs: number, ownMachine: boolean): WorkflowRunSignInsV1 {
  return { ...signIns, accounts: signIns.accounts.map(({ account, content }) => {
    if ('refusal' in content) return { account, content };
    const mode = readConnectedAccountAuthenticationMode(account.service, content.authenticationModeId);
    const refusal = mode && readPersonalConnectedAccountSessionRefusalV1(mode, ownMachine);
    if (refusal) return { account, content: { refusal, label: account.accountId } };
    const endsAt = mode?.accessOnlyExport ? readConnectedAccountAccessOnlyExpiryMsV1(mode.accessOnlyExport, content.payload) : null;
    return { account, content: endsAt !== null && endsAt <= nowMs ? { refusal: 'access_only_expired' as const, label: account.accountId } : content };
  }) };
}
