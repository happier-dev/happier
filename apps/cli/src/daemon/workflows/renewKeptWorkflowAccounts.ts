import { ActionExecuteFailureSchema, createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readKeptAccountsStateV1 } from '@happier-dev/protocol/workflows/armedWorkflowCopyV1';
import { WorkflowTriggerListResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { listQualifiedConnectedAccountsV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import type { CliActionDepsParams } from '@/session/actions/cliActionDeps/types';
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
 * A schedule on another person's computer runs with the AI accounts it was saved with. This saves the ones that hold
 * an older sign-in again as they are, as the person's App does while it is open. One that is refused waits for the next call.
 */
export async function renewKeptWorkflowAccounts({ credentials, machineId, serverHttpBaseUrl, ...home }: OwnHome): Promise<void> {
  const { token } = credentials;
  const accountId = readAccountIdFromToken(token);
  // Without their Account key this computer can't open a schedule, let alone seal one again.
  if (!accountId || !credentials.encryption || credentials.heldWorkflowRun || readRestrictedMachineCredentialScope(token)) return;
  const [{ createCliActionDeps }, { resolveSessionMetadataCryptoFromCredentials }] = await Promise.all([
    import('@/session/actions/createCliActionDeps'), import('@/session/transport/encryption/sessionEncryptionContext')]);
  const { workflowAction } = createCliActionDeps({ token, credentials, sessionId: '', ...resolveSessionMetadataCryptoFromCredentials(credentials),
    ...home, serverHttpBaseUrl, runtimeActionMachineId: machineId, automaticTriggerRenewal: { accountId } });
  if (!workflowAction) return;
  const context = { surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' }, serverId: home.serverId } as const;
  const listed = await workflowAction({ actionId: 'workflow.trigger.list', input: { scope: 'account_all' }, context });
  const unread = ActionExecuteFailureSchema.safeParse(listed);
  if (unread.success) throw createActionExecuteFailureError(unread.data);
  const { sets } = WorkflowTriggerListResultV1Schema.parse(listed);
  const held = sets.flatMap(set => readKeptAccountsStateV1(set, []) === null ? [] : set.context?.armedWorkflow?.accounts ?? []);
  if (held.length === 0) return;
  const refs = [...new Map(held.map(({ account }) => [JSON.stringify([account.service.pluginId, account.service.localId, account.accountId]), account])).values()];
  const { accounts } = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => listQualifiedConnectedAccountsV4({ token, accounts: refs }));
  for (const set of sets) {
    if (readKeptAccountsStateV1(set, accounts) !== 'outdated') continue;
    const refusal = ActionExecuteFailureSchema.safeParse(await workflowAction({ actionId: 'workflow.trigger.update',
      input: { automationId: set.automationId, expectedRevision: set.revision, patch: { enabled: set.enabled } }, context }));
    if (refusal.success) logger.debug('[DAEMON RUN] A schedule on another computer keeps its older AI accounts for now', { errorCode: refusal.data.errorCode });
  }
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
