import { ActionExecuteFailureSchema, createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readHeldStartRenewalV1, readKeptAccountsStateV1 } from '@happier-dev/protocol/workflows/armedWorkflowCopyV1';
import { WorkflowTriggerListResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { listQualifiedConnectedAccountsV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import type { CliActionDepsParams } from '@/session/actions/cliActionDeps/types';
import { createRequesterAgentReads } from '@/session/creation/requesterAgentReads';
import { getActiveAccountSettingsSnapshot, subscribeActiveAccountSettingsSnapshotChanges, type ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { logger } from '@/ui/logger';

type OwnHome = Pick<CliActionDepsParams, 'resolveServerFeaturesSnapshot'> & Readonly<{
  /** The saved sign-in of the person this computer belongs to, never one it holds for somebody else. */
  credentials: StoredCredentials;
  machineId: string;
  serverId: string;
  serverIdentityId: string;
  serverHttpBaseUrl: string;
}>;

/**
 * A schedule on another person's computer runs with the AI accounts and own Agents it was saved with. This saves the ones
 * that hold an older one again as they are, and those whose computer lost the sign-in while access was Restricted, as the
 * person's App does while it is open. One that is refused waits for the next call.
 */
export async function renewKeptWorkflowAccounts({ credentials, machineId, ...home }: OwnHome): Promise<void> {
  const { resolveSessionMetadataCryptoFromCredentials } = await import('@/session/transport/encryption/sessionEncryptionContext');
  await renewKeptWorkflowStarts({ token: credentials.token, credentials, sessionId: '', ...resolveSessionMetadataCryptoFromCredentials(credentials),
    ...home, runtimeActionMachineId: machineId });
}

/**
 * The same with an Action host that exists already, for older Off and Ask choices too. Says whether a schedule still
 * keeps an earlier choice: one held by Happier waits for the person's App, which alone can sign its new start.
 */
export async function renewKeptWorkflowStarts(params: CliActionDepsParams): Promise<Readonly<{ keepsEarlierChoice: boolean }>> {
  const { credentials, serverHttpBaseUrl = resolveServerHttpBaseUrl(), serverId = configuration.activeServerId } = params;
  const none = { keepsEarlierChoice: false };
  if (!credentials) return none;
  const { token } = credentials;
  const accountId = readAccountIdFromToken(token);
  // Without their Account key this computer can't open a schedule, let alone seal one again.
  if (!accountId || !credentials.encryption || credentials.heldWorkflowRun || readRestrictedMachineCredentialScope(token)) return none;
  const { createCliActionDeps } = await import('@/session/actions/createCliActionDeps');
  const { workflowAction } = createCliActionDeps({ ...params, automaticTriggerRenewal: { accountId } });
  if (!workflowAction) return none;
  const context = { surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' }, serverId } as const;
  const listed = await workflowAction({ actionId: 'workflow.trigger.list', input: { scope: 'account_all' }, context });
  const unread = ActionExecuteFailureSchema.safeParse(listed);
  if (unread.success) throw createActionExecuteFailureError(unread.data);
  const { sets } = WorkflowTriggerListResultV1Schema.parse(listed);
  const kept = sets.flatMap(set => readKeptAccountsStateV1(set, []) === null ? [] : set.context?.armedWorkflow ?? []);
  const held = kept.flatMap(({ accounts = [] }) => accounts);
  const agentIds = [...new Set(kept.flatMap(({ ownAgents = [] }) => ownAgents.map(({ definitionId }) => definitionId)))];
  if (held.length === 0 && agentIds.length === 0 && !sets.some(set => set.armedWorkflowOutdated || readHeldStartRenewalV1(set) === 'again')) return none;
  const refs = [...new Map(held.map(({ account }) => [JSON.stringify([account.service.pluginId, account.service.localId, account.accountId]), account])).values()];
  const { accounts } = refs.length === 0 ? { accounts: [] }
    : await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => listQualifiedConnectedAccountsV4({ token, accounts: refs }));
  const own = agentIds.length === 0 ? null
    : await createRequesterAgentReads({ credentials, serverHttpBaseUrl, isCurrent: async () => true }).readOwnAgentVersionSource(agentIds);
  let keepsEarlierChoice = false;
  for (const set of sets) {
    const state = readKeptAccountsStateV1(set, accounts, own);
    if (set.enabled && set.arming?.kind === 'hosted' && set.armedActionChoicesOutdated) keepsEarlierChoice = true;
    const renewal = readHeldStartRenewalV1(set);
    if (renewal === 'never' || renewal === null && (state === null || state === 'current' && !set.armedWorkflowOutdated)) continue;
    const refusal = ActionExecuteFailureSchema.safeParse(await workflowAction({ actionId: 'workflow.trigger.update',
      input: { automationId: set.automationId, expectedRevision: set.revision, patch: { enabled: set.enabled } }, context }));
    if (!refusal.success) continue;
    logger.debug('[DAEMON RUN] A schedule on another computer keeps its older start for now', { errorCode: refusal.data.errorCode });
    if (set.armedActionChoicesOutdated) keepsEarlierChoice = true;
  }
  return { keepsEarlierChoice };
}

/** Renews when one of this person's own Agents or saved keys is another version than before. Reading them first is no change. */
export function observeOwnAgentsKeptElsewhere(renew: () => void): () => void {
  let agents: string | undefined;
  let keys: string | undefined;
  const check = (snapshot: ActiveAccountSettingsSnapshot | null) => {
    const { acpCatalog, savedSecretResources, savedSecretCatalogState } = snapshot ?? {};
    const nextAgents = acpCatalog?.status === 'ready' ? JSON.stringify(acpCatalog.record.definitions.map(({ id, updatedAt }) => [id, updatedAt])) : agents;
    const nextKeys = savedSecretCatalogState === 'ready' && savedSecretResources
      ? JSON.stringify(savedSecretResources.map(({ resourceId, revision }) => [resourceId, revision])) : keys;
    const changed = (agents !== undefined && agents !== nextAgents) || (keys !== undefined && keys !== nextKeys);
    agents = nextAgents;
    keys = nextKeys;
    if (changed) renew();
  };
  check(getActiveAccountSettingsSnapshot());
  return subscribeActiveAccountSettingsSnapshotChanges((_, next) => check(next));
}

/** One renewal at a time. A sign-in replaced meanwhile gets one more, so the saves never race each other. */
export function createKeptWorkflowAccountRenewal(readHome: () => OwnHome | null): () => void {
  let running = false;
  let again = false;
  return function renew() {
    if (running) { again = true; return; }
    const home = readHome();
    if (!home) return;
    running = true;
    void renewKeptWorkflowAccounts(home)
      .catch(error => logger.debug('[DAEMON RUN] Schedules on other computers keep their older AI accounts for now', error))
      .finally(() => { running = false; if (again) { again = false; renew(); } });
  };
}
