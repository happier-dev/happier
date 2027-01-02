import { REQUESTER_ADMITTED_FACTS_UNAVAILABLE, type AgentRuntimeDaemonServiceResponseV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { prepareActiveAccountRoleOverrides } from '@/settings/prompts/hydratePromptLibraryCatalog';
import { readRequesterRoleOverridesV1, type RequesterRolesV1 } from '@happier-dev/protocol/prompts/roles/requesterRolesV1';
import { readAdmittedFactHomeAway } from '../sessionEncryption/requesterCurrentness';
import type { AdmittedRequesterSessionBootstrap } from '../sessionEncryption/requesterSessionCredentials';

/**
 * A protected launch keeps the Account operation in the daemon. The Role owner
 * reads the tracked Session requester's overrides with that requester's own
 * operation and names the Account, so a Run for anyone else cannot use them.
 */
export async function readAdmittedRoleOverrides(input: Readonly<{
  bootstrap: Pick<AdmittedRequesterSessionBootstrap, 'attribution' | 'savedSecretOperationContext' | 'settingsWithheld' | 'isCurrent'>;
  /** What this requester's start brought, for an Account this computer can't open. */
  startRoles: RequesterRolesV1 | undefined;
  signal?: AbortSignal;
  isCurrent(): Promise<boolean>;
}>): Promise<AgentRuntimeDaemonServiceResponseV1> {
  const { bootstrap, signal } = input;
  const overrides = bootstrap.settingsWithheld ? readRequesterRoleOverridesV1(input.startRoles)
    : await prepareActiveAccountRoleOverrides({ operationContext: bootstrap.savedSecretOperationContext, signal,
      refresh: 'unless-role-overrides-observed' });
  if (!await bootstrap.isCurrent(signal) || !await input.isCurrent()) {
    return { ok: false, error: { code: REQUESTER_ADMITTED_FACTS_UNAVAILABLE, message: 'Requester Session facts are unavailable' } };
  }
  const homeAway = readAdmittedFactHomeAway(overrides);
  if (homeAway) return homeAway;
  return { ok: true, result: { kind: 'admitted_facts', facts: {
    kind: 'role_overrides', accountId: bootstrap.attribution.accountId, overrides,
  } } };
}
