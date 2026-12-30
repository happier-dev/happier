import { prepareBorrowedBackgroundRunModelV1, type SavedRunPoolSignInV1 } from '@happier-dev/protocol/execution/runs/borrowedPoolModelV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { readActiveConnectedAccountPoolMemberV4, type QualifiedConnectedAccountGroupRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { readKeptWorkflowStartContentProbesV1 } from '@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1';
import { prepareCliKeptWorkflowStartContent } from '@/session/creation/restrictedSessionStart';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ReadKeptWorkflowSignInsV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED, CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE, readConnectedAccountAccessOnlyExpiryMsV1, readPersonalConnectedAccountSessionRefusalV1, resolveConnectedAccountExportDeclarationV1 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { projectConnectedServiceSessionGrantContentV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import type { ProviderConnectionId } from '@happier-dev/protocol/providers/ids';
import { readKeptAccountVersionV1 } from '@happier-dev/protocol/workflows/armedWorkflowCopyV1';
import { prepareKeptOwnAgentsV1, prepareRunOwnAgentsV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { assertRunProviderPlacementV1, lendRunProviderKeysV1, listRunProviderKeyRefsV1, readRunProvidersV1 } from '@happier-dev/protocol/workflows/workflowRunProvidersV1';
import { readArmedWorkflowSignInNeedsV1, type readWorkflowRunSignInNeedsV1 } from '@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1';
import { readDetachedStartProviderConnectionIdsV1 } from '@happier-dev/protocol/actions/executor/review/engineRunSelection';
import { listBackgroundRunOwnAgentTargetsV1, listWorkflowRunLentAccountsV1, readBackgroundRunSignInNeedsV1, readBackgroundRunSignInRefusalV1, readWorkflowRunPoolAccountsV1, requirePersonalWorkflowRunPoolAccountsV1, withRunOwnAgentsV1, withWorkflowRunPermissionDefaultsV1, type WorkflowRunSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';

import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { resolveExecutionRunRuntimeBackendId } from '@/agent/runtime/bridges/executionRun/backendTargets';
import { readQualifiedConnectedAccountGroupV4 } from '@/api/client/qualifiedConnectedAccountApi';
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

export { readPersonalConnectedAccountMachineRefusal as readPreviouslyLentConnectedAccountRefusal } from '../connectedAccountMachinePlacement';

type LentContent = ReturnType<typeof projectConnectedServiceSessionGrantContentV1>;

/** One account read as this person and cut to what its mode may lend, before anything starts on the other Machine. */
export async function lendConnectedAccount({ credentials, serverHttpBaseUrl, accountMode, signal }: Lender,
  { service, accountId }: QualifiedConnectedAccountRef, ownMachine = false): Promise<(Extract<LentContent, { ok: true }> & Readonly<{ credentialRevision: string | null }>)
    | Readonly<{ ok: false; credentialRevision: string | null; code: Extract<LentContent, { ok: false }>['code'] | 'connected_service_credential_reconnect_required'; label?: string }>> {
  const material = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readQualifiedConnectedAccountCredentialMaterial({ credentials,
    account: { service, accountId }, getAccountEncryptionMode: async () => accountMode, signal }));
  if (!material) return { ok: false, credentialRevision: null, code: 'connected_service_credential_reconnect_required' };
  const { metadata: { displayName } } = material.snapshot;
  const credentialRevision = readKeptAccountVersionV1(material.snapshot);
  const label = displayName ? { label: displayName } : {};
  const mode = readConnectedAccountAuthenticationMode(service, material.snapshot.authenticationModeId);
  if (!mode) return { ok: false, credentialRevision, code: 'connected_account_not_lendable', ...label };
  const configuration = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readQualifiedConnectedAccountConfigurationMaterial({ credentials, material, signal }));
  const lent = projectConnectedServiceSessionGrantContentV1({ ...resolveConnectedAccountExportDeclarationV1(mode, material.snapshot.metadata.kind),
    authenticationModeId: material.snapshot.authenticationModeId, credentialRevision: material.snapshot.credentialRevision,
    credential: material.credential, configuration, nowMs: Date.now(), ownMachine });
  return { credentialRevision, ...(lent.ok ? lent : { ...lent, ...label }) };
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
type RunComputer = Readonly<{ kind: 'new-own' }> | Readonly<{ kind: 'machine'; machineId: string }>;

type ProviderSignIns = Pick<WorkflowRunSignInsV1, 'providers' | 'providerKeys'>;

/** The Provider connections the steps name, with their keys as this computer reads them for the one that runs them. */
async function lendProviders(lender: RunLender, connectionIds: ReadonlySet<ProviderConnectionId>, computer: RunComputer): Promise<ProviderSignIns> {
  if (connectionIds.size === 0) return {};
  const { credentials, serverHttpBaseUrl, signal } = lender;
  const accountId = readAccountIdFromToken(credentials.token) ?? undefined;
  const reads = createRequesterAgentReads({ ...lender, custodianAccountId: computer.kind === 'machine' ? lender.custodianAccountId : accountId });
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

/**
 * The accounts named, this person's default for each Agent and the Provider connections named, as they are now. One that
 * can't be lent keeps its reason.
 */
async function readSignIns(lender: RunLender,
  { agentTargets, connectedServices, providerConnectionIds, defaultServiceIdsByAgentTargetKey }: Pick<ReturnType<typeof readArmedWorkflowSignInNeedsV1>,
    'agentTargets' | 'connectedServices' | 'providerConnectionIds' | 'defaultServiceIdsByAgentTargetKey'>, computer?: RunComputer,
    prepared?: Awaited<ReturnType<typeof prepareCliBorrowedBackgroundRunModel>>): ReturnType<ReadKeptWorkflowSignInsV1> {
  const versions: Awaited<ReturnType<ReadKeptWorkflowSignInsV1>>['accounts'] = [];
  const lentProviders = computer ? await lendProviders(lender, providerConnectionIds, computer) : {};
  if (agentTargets.size === 0 && connectedServices.length === 0) return { accounts: versions,
    ...(lentProviders.providers ? { signIns: { defaultsByAgentTargetKey: {}, accounts: [], ...lentProviders } } : {}) };
  const defaultsByAgentTargetKey: Record<string, ConnectedServiceBindingsV2> = {};
  for (const [key, target] of agentTargets) {
    const defaults = prepared ? prepared.defaultsByAgentTargetKey[key]
      : await readAgentSignInDefault(lender, target, 'local', defaultServiceIdsByAgentTargetKey?.get(key));
    if (defaults) defaultsByAgentTargetKey[key] = defaults;
  }
  const accounts: WorkflowRunSignInsV1['accounts'] = [];
  const choices = [...connectedServices, ...Object.values(defaultsByAgentTargetKey)];
  const pools = requirePersonalWorkflowRunPoolAccountsV1(await readWorkflowRunPoolAccountsV1(choices,
    prepared?.readPoolMember ?? (group => readRequesterPoolMember(lender, group))));
  const ownMachine = computer?.kind === 'new-own' || lender.custodianAccountId === readAccountIdFromToken(lender.credentials.token);
  for (const account of listWorkflowRunLentAccountsV1(choices, pools)) {
    const lent = await lendConnectedAccount(lender, account, ownMachine);
    versions.push({ account, credentialRevision: lent.credentialRevision });
    accounts.push({ account, content: lent.ok ? lent.content
      : { refusal: lent.code, ...(lent.label ? { label: lent.label } : {}) } });
  }
  return { accounts: versions, signIns: { defaultsByAgentTargetKey, ...(pools.length > 0 ? { pools } : {}), accounts, ...lentProviders } };
}

export async function readRequesterPoolMember(
  { credentials, serverHttpBaseUrl, signal }: Pick<RunLender, 'credentials' | 'serverHttpBaseUrl' | 'signal'>,
  group: QualifiedConnectedAccountGroupRef,
) {
  return readActiveConnectedAccountPoolMemberV4(await runWithServerHttpBaseUrl(serverHttpBaseUrl, () =>
    readQualifiedConnectedAccountGroupV4({ token: credentials.token, group, signal })));
}

/** The pool member and default read during model selection also supply this start's personal sign-ins. */
export async function prepareCliBorrowedBackgroundRunModel(lender: RunLender, input: unknown, machineId: string,
  savedPoolSignIn?: SavedRunPoolSignInV1) {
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
  }, savedPoolSignIn);
  return { ...prepared, readPoolMember };
}

export async function readRestrictedWorkflowRunSignIns(lender: RunLender,
  needs: Parameters<typeof readSignIns>[1], machineId: string): Promise<WorkflowRunSignInsV1 | undefined> {
  const defaults = await Promise.all([...needs.agentTargets].map(([key, target]) =>
    readAgentSignInDefault(lender, target, 'local', needs.defaultServiceIdsByAgentTargetKey?.get(key))));
  const choices = [...needs.connectedServices, ...defaults.flatMap(value => value ? [value] : [])];
  const pools = requirePersonalWorkflowRunPoolAccountsV1(await readWorkflowRunPoolAccountsV1(choices, group => readRequesterPoolMember(lender, group)));
  const [personal] = listWorkflowRunLentAccountsV1(choices, pools);
  if (personal) throw createActionExecuteFailureError({ ok: false, errorCode: 'hosted_worker_use_not_allowed',
    error: 'Choose your own computer with Full access to use this sign-in.', details: { service: personal.service }, effectAttempted: false });
  if (needs.providerConnectionIds.size === 0) return undefined;
  const providers = await lendProviders(lender, needs.providerConnectionIds, { kind: 'machine', machineId });
  assertRunProviderPlacementV1(providers);
  return { defaultsByAgentTargetKey: {}, accounts: [], ...providers };
}

export async function readPlainDetachedStartProviderSignIns(lender: RunLender, actionId: string, input: unknown, machineId: string): Promise<ProviderSignIns | undefined> {
  const signIns = await lendProviders(lender, readDetachedStartProviderConnectionIdsV1(actionId, input), { kind: 'machine', machineId });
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
  if (refusal) throw createActionExecuteFailureError({ ok: false, errorCode: refusal,
    error: refusal === CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED ? CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE : refusal, effectAttempted: false });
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
  start: Parameters<typeof readArmedWorkflowSignInNeedsV1>[0]): Promise<WorkflowRunSignInsV1 | undefined> {
  return (await readSignIns(lender, readArmedWorkflowSignInNeedsV1(start), { kind: 'new-own' })).signIns;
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

/** The accounts a schedule was saved with, for a start that is due now. A token that has ended since says so by its account's name. */
export function readKeptSignInsForStart(signIns: WorkflowRunSignInsV1, nowMs: number, ownMachine: boolean): WorkflowRunSignInsV1 {
  return { ...signIns, accounts: signIns.accounts.map(({ account, content }) => {
    if ('refusal' in content) return { account, content };
    const mode = readConnectedAccountAuthenticationMode(account.service, content.authenticationModeId);
    const refusal = mode && readPersonalConnectedAccountSessionRefusalV1(mode, ownMachine);
    if (refusal) return { account, content: { refusal } };
    const endsAt = mode?.accessOnlyExport ? readConnectedAccountAccessOnlyExpiryMsV1(mode.accessOnlyExport, content.payload) : null;
    return { account, content: endsAt !== null && endsAt <= nowMs ? { refusal: 'access_only_expired' as const, label: account.accountId } : content };
  }) };
}
