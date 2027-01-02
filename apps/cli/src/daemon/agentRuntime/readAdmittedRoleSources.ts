import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { isHomeReconnectInterruption } from '@/api/client/retryHomeOperation';
import { readRequesterRoleSourcesV1, type RequesterRolesV1 } from '@happier-dev/protocol/prompts/roles/requesterRolesV1';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';

import { REQUESTER_ADMITTED_FACTS_UNAVAILABLE, type AgentRuntimeDaemonServiceResponseV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createRoleSourceReader } from '@/session/roles/roleSources';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';

import type { AdmittedRequesterSessionBootstrap } from '../sessionEncryption/requesterSessionCredentials';

export async function readAdmittedRoleSources(input: Readonly<{
  sessionId: string;
  bootstrap: AdmittedRequesterSessionBootstrap;
  roleIds?: readonly string[];
  /** What this requester's start brought, for an Account this computer can't open. */
  startRoles: RequesterRolesV1 | undefined;
  signal?: AbortSignal;
  isCurrent(): Promise<boolean>;
}>): Promise<AgentRuntimeDaemonServiceResponseV1> {
  const { bootstrap, sessionId, roleIds, signal } = input;
  const { credentials, savedSecretOperationContext } = bootstrap;
  const unavailable: AgentRuntimeDaemonServiceResponseV1 = { ok: false, error: {
    code: REQUESTER_ADMITTED_FACTS_UNAVAILABLE, message: 'Requester Session Role sources are unavailable',
  } };
  const current = async () => await bootstrap.isCurrent(signal) && await input.isCurrent();
  if (!await current()) return unavailable;
  if (bootstrap.settingsWithheld) {
    const { status, entries, diagnostics, leftOut } = readRequesterRoleSourcesV1(input.startRoles);
    return { ok: true, result: { kind: 'admitted_facts', facts: { kind: 'role_sources', inventory: { status, diagnostics: [...diagnostics],
      entries: entries.filter(entry => !roleIds || roleIds.includes(entry.roleId)), ...(leftOut ? { leftOut: [...leftOut] } : {}) } } } };
  }
  const session = await fetchSessionById({
    reason: 'session-control', token: credentials.token, sessionId, serverUrl: bootstrap.serverHttpBaseUrl, signal,
  }).catch((error: unknown) => {
    signal?.throwIfAborted();
    if (isHomeReconnectInterruption(error)) throw error;
    return null;
  });
  if (session?.id !== sessionId || readSessionAccessProjectionRoleV1(session) !== 'owner') return unavailable;
  const read = createRoleSourceReader({
    artifactStore: createCredentialedAccountArtifactStore(credentials, {
      serverIdentityId: bootstrap.homeServerIdentityId,
      getAccountEncryptionMode: async () => bootstrap.accountEncryptionMode,
    }),
    accountId: bootstrap.attribution.accountId,
    readPluginRoles: () => [],
    readRawAccountSettings: async () => {
      if (!await bootstrap.ensureAccountSettingsCurrent(signal)) throw new Error('Requester Role settings are unavailable');
      const snapshot = savedSecretOperationContext.readSnapshot();
      if (!snapshot?.rawSettings || snapshot.source === 'none') throw new Error('Requester Role settings are unavailable');
      return snapshot.rawSettings;
    },
  });
  const inventory = await read(signal, { roleIds });
  if (!await current()) return unavailable;
  return { ok: true, result: { kind: 'admitted_facts', facts: { kind: 'role_sources', inventory: {
    status: inventory.status,
    entries: inventory.entries.filter(entry => !Object.hasOwn(BUILT_IN_ROLES_V1, entry.roleId)),
    diagnostics: [...inventory.diagnostics],
  } } } };
}
