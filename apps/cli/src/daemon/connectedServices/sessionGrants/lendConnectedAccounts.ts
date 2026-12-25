import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { resolveConnectedAccountExportDeclarationV1 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { projectConnectedServiceSessionGrantContentV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { listWorkflowRunLentAccountsV1, readArmedWorkflowSignInNeedsV1, readBackgroundRunSignInNeedsV1, readBackgroundRunSignInRefusalV1,
  readWorkflowRunPoolAccountsV1, type WorkflowRunSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';

import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { resolveExecutionRunRuntimeBackendId } from '@/agent/runtime/bridges/executionRun/backendTargets';
import { readQualifiedConnectedAccountGroupV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '@/persistence';
import { ConnectedServicesDefaultUnavailableError, createCredentialsSpawnConnectedServicesTeamResourceCatalogResolver,
  resolveSessionSpawnConnectedServicesDefaultsPayload } from '@/session/services/spawnConnectedServicesDefaults';

import { readQualifiedConnectedAccountConfigurationMaterial, readQualifiedConnectedAccountCredentialMaterial } from '../qualifiedConnectedAccountEstablishedRuntimeOwner';

type Lender = Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  accountMode: 'plain' | 'e2ee' | 'unknown';
  signal?: AbortSignal | undefined;
}>;

type LentContent = ReturnType<typeof projectConnectedServiceSessionGrantContentV1>;

/** One account read as this person and cut to what its mode may lend, before anything starts on the other Machine. */
export async function lendConnectedAccount({ credentials, serverHttpBaseUrl, accountMode, signal }: Lender,
  { service, accountId }: QualifiedConnectedAccountRef): Promise<Extract<LentContent, { ok: true }>
    | Readonly<{ ok: false; code: Extract<LentContent, { ok: false }>['code'] | 'connected_service_credential_reconnect_required'; label?: string }>> {
  const material = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readQualifiedConnectedAccountCredentialMaterial({ credentials,
    account: { service, accountId }, getAccountEncryptionMode: async () => accountMode, signal }));
  if (!material) return { ok: false, code: 'connected_service_credential_reconnect_required' };
  const { displayName } = material.snapshot.metadata;
  const label = displayName ? { label: displayName } : {};
  // The mode the account was established with, as this computer's plugins declare it.
  const mode = [...readCurrentContributionRegistry().connectedAccountDescriptorsById.values()].find(candidate =>
    candidate.pluginId === service.pluginId && candidate.definition.id === service.localId)
    ?.definition.authentication.modes.find(candidate => candidate.id === material.snapshot.authenticationModeId);
  if (!mode) return { ok: false, code: 'connected_account_not_lendable', ...label };
  const configuration = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readQualifiedConnectedAccountConfigurationMaterial({ credentials, material, signal }));
  const lent = projectConnectedServiceSessionGrantContentV1({ ...resolveConnectedAccountExportDeclarationV1(mode, material.snapshot.metadata.kind),
    authenticationModeId: material.snapshot.authenticationModeId, credentialRevision: material.snapshot.credentialRevision,
    credential: material.credential, configuration, nowMs: Date.now() });
  return lent.ok ? lent : { ...lent, ...label };
}

/** This person's default accounts for one Agent. */
export async function readAgentSignInDefault({ credentials, serverHttpBaseUrl, signal, isCurrent }: Pick<Lender, 'credentials' | 'serverHttpBaseUrl' | 'signal'>
  & Readonly<{ isCurrent(): Promise<boolean> }>, target: AgentExecutionTargetV1, sessionSource: 'local' | 'cloud' = 'local'): Promise<ConnectedServiceBindingsV2 | null> {
  const resolveTeamCredentialResourceCatalog = createCredentialsSpawnConnectedServicesTeamResourceCatalogResolver(credentials);
  const defaults = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => resolveSessionSpawnConnectedServicesDefaultsPayload({
    credentials, isCurrent, agentId: resolveExecutionRunRuntimeBackendId(target), sessionSource, ...(signal ? { signal } : {}),
    ...(resolveTeamCredentialResourceCatalog ? { resolveTeamCredentialResourceCatalog } : {}) })).catch((error: unknown) => {
    if (!(error instanceof ConnectedServicesDefaultUnavailableError)) throw error;
    throw createActionExecuteFailureError({ ok: false, errorCode: error.code, error: error.reason, effectAttempted: false });
  });
  return defaults?.connectedServices ?? null;
}

type RunLender = Lender & Readonly<{ isCurrent(): Promise<boolean> }>;

/** The accounts named and this person's default for each Agent, as they are now. One that can't be lent keeps its reason. */
async function readSignIns(lender: RunLender,
  { agentTargets, connectedServices }: ReturnType<typeof readArmedWorkflowSignInNeedsV1>): Promise<WorkflowRunSignInsV1 | undefined> {
  if (agentTargets.size === 0 && connectedServices.length === 0) return undefined;
  const defaultsByAgentTargetKey: Record<string, ConnectedServiceBindingsV2> = {};
  for (const [key, target] of agentTargets) {
    const defaults = await readAgentSignInDefault(lender, target);
    if (defaults) defaultsByAgentTargetKey[key] = defaults;
  }
  const accounts: WorkflowRunSignInsV1['accounts'] = [];
  const choices = [...connectedServices, ...Object.values(defaultsByAgentTargetKey)];
  const pools = await readWorkflowRunPoolAccountsV1(choices, async group => (await runWithServerHttpBaseUrl(lender.serverHttpBaseUrl, () =>
    readQualifiedConnectedAccountGroupV4({ token: lender.credentials.token, group, ...(lender.signal ? { signal: lender.signal } : {}) })))?.activeConnectedAccountId ?? null);
  for (const account of listWorkflowRunLentAccountsV1(choices, pools)) {
    const lent = await lendConnectedAccount(lender, account);
    accounts.push({ account, content: lent.ok ? lent.content
      : { refusal: lent.code, ...(lent.label ? { label: lent.label } : {}) } });
  }
  return { defaultsByAgentTargetKey, ...(pools.length > 0 ? { pools } : {}), accounts };
}

/** What one background Run on another person's Machine needs: the account it names, or this person's default for its Agent. */
export async function readBackgroundRunSignIns(lender: RunLender, input: unknown): Promise<WorkflowRunSignInsV1 | undefined> {
  const signIns = await readSignIns(lender, readBackgroundRunSignInNeedsV1(input));
  const refusal = readBackgroundRunSignInRefusalV1(input, signIns);
  if (refusal) throw createActionExecuteFailureError({ ok: false, errorCode: refusal, error: refusal, effectAttempted: false });
  return signIns;
}

/**
 * The accounts of a Workflow that is due, read by this person's own computer for the one it makes for the Run. The saved
 * start holds none: its steps say which accounts they use, and this reads them as they are now. A step whose account
 * can't be lent stops with that reason.
 */
export async function readDueStartSignIns(lender: RunLender,
  start: Parameters<typeof readArmedWorkflowSignInNeedsV1>[0]): Promise<WorkflowRunSignInsV1 | undefined> {
  return await readSignIns(lender, readArmedWorkflowSignInNeedsV1(start));
}
