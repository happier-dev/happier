import { REQUESTER_ADMITTED_FACTS_UNAVAILABLE, type AgentRuntimeDaemonServiceResponseV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { prepareActiveAccountRoleOverrides } from '@/settings/prompts/hydratePromptLibraryCatalog';
import type { AdmittedRequesterSessionBootstrap } from '../sessionEncryption/requesterSessionCredentials';

/**
 * A protected launch keeps the Account operation in the daemon. The Role owner
 * reads the tracked Session requester's overrides with that requester's own
 * operation and names the Account, so a Run for anyone else cannot use them.
 */
export async function readAdmittedRoleOverrides(input: Readonly<{
  bootstrap: Pick<AdmittedRequesterSessionBootstrap, 'attribution' | 'savedSecretOperationContext' | 'isCurrent'>;
  signal?: AbortSignal;
  isCurrent(): Promise<boolean>;
}>): Promise<AgentRuntimeDaemonServiceResponseV1> {
  const { bootstrap, signal } = input;
  const overrides = await prepareActiveAccountRoleOverrides({ operationContext: bootstrap.savedSecretOperationContext, signal,
    // The tracked operation outlives many Runs; each start uses the Role as it is now.
    refresh: true });
  if (!await bootstrap.isCurrent(signal) || !await input.isCurrent()) {
    return { ok: false, error: { code: REQUESTER_ADMITTED_FACTS_UNAVAILABLE, message: 'Requester Session facts are unavailable' } };
  }
  return { ok: true, result: { kind: 'admitted_facts', facts: {
    kind: 'role_overrides', accountId: bootstrap.attribution.accountId, overrides,
  } } };
}
