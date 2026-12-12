import { isDeepStrictEqual } from 'node:util';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { CredentialRequestRedirectError } from '@happier-dev/cli-common/homeTarget';

import { readPublishedMachineRow } from '@/api/machine/readPublishedMachineRow';
import { normalizeServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { hasStoredSessionCredentialProvenance, sameStoredCredentials, type StoredCredentials } from '@/persistence';
import { isHostRequesterUnrestrictedOwner, isRequesterOwnWorkPlacedOnDaemonForHost, selectHostRequesterExecutionIdentity,
  type HostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { readHostAccountExecutionIdentity, type AdmittedSessionOwnerRead } from '@/daemon/agentIsolation/agentIsolationAccountCustody';
import { logger } from '@/ui/logger';
import { configuration } from '@/configuration';
import { observeServerFeaturesSnapshot, readAuthenticatedServerIdentityIdFromFeaturesSnapshot } from '@/features/serverFeaturesClient';

export type McpExecutionSource =
  | Readonly<{ kind: 'local_user' }>
  | Readonly<{ kind: 'requester'; identity: HostRequesterExecutionIdentity; credentials?: StoredCredentials;
      hostHomeServerIdentityId?: string }>;

/** Local-file diagnostic only: names which check refused. Never sent on the wire. */
export type McpExecutionRefusalBranch = 'session_home_unobserved' | 'session_home_changed' | 'account_home_unobserved';

export function refuseMcpExecutionSource(reason: Extract<HostRequesterExecutionIdentity, { kind: 'unknown' }>['reason']
  | 'agent_launch_kind_unavailable', branch?: McpExecutionRefusalBranch): never {
  try {
    logger.warnLocalFile('[MCP] Execution admission refused', { code: 'agent_isolation_unavailable', reason,
      launchKind: 'mcp_stdio', phase: 'mcp_execution_admission', ...(branch ? { branch } : {}) });
  } catch { /* File diagnostics cannot replace the original no-effect refusal. */ }
  // Both the Plugin ABI and the existing Machine RPC transport must retain the
  // same closed refusal code. The transport reads its own rpcErrorCode carrier.
  throw Object.assign(new PluginError({ code: 'agent_isolation_unavailable',
    message: 'MCP execution cannot use the current requester transport', retryable: false,
    details: { reason, launchKind: 'mcp_stdio' } }), { rpcErrorCode: 'agent_isolation_unavailable' });
}

/** Qualify the captured source's custody once at its parent owner. Transport
 * admission remains below; this does not grant an unsupported stdio launch. */
export async function qualifyMcpExecutionSourceForHost(source: McpExecutionSource, signal?: AbortSignal): Promise<McpExecutionSource> {
  signal?.throwIfAborted();
  if (source.kind !== 'requester') return source;
  if (source.identity.kind === 'unknown') return refuseMcpExecutionSource(source.identity.reason);
  if (source.identity.kind !== 'isolated' || !source.identity.separationRequired) return source;
  const credentials = source.credentials;
  const scope = credentials?.requesterSessionCredentialScope;
  if (!credentials || !scope) return source;
  const requester = source.identity.requester;
  const hostHomeServerIdentityId = source.hostHomeServerIdentityId;
  if (!hostHomeServerIdentityId) return refuseMcpExecutionSource('requester_authority_unavailable');
  const row = await runWithServerHttpBaseUrl(scope.serverHttpBaseUrl, () =>
    readPublishedMachineRow(requester.machineId, credentials, { signal }))
    .catch(() => { signal?.throwIfAborted(); return refuseMcpExecutionSource('requester_authority_unavailable'); });
  signal?.throwIfAborted();
  if (!row || row.id !== requester.machineId || row.installationId !== requester.installationId
    || row.revokedAt != null || row.replacedByMachineId != null || row.access?.accessState !== 'ready') {
    return refuseMcpExecutionSource('requester_authority_unavailable');
  }
  const identity = selectHostRequesterExecutionIdentity({ sessionRequester: requester,
    sessionRequesterHomeServerIdentityId: scope.requesterSession?.homeServerIdentityId,
    hostHomeServerIdentityId, sessionCustodianAccountId: row.access.custodian.accountId });
  if (identity.kind === 'unknown') return refuseMcpExecutionSource(identity.reason);
  return { ...source, identity };
}

/** Account material is selected only after its existing private custody is known. */
export async function readMcpExecutionSource(input: Readonly<{
  credentials: StoredCredentials | null | undefined;
  catalogCredentials?: StoredCredentials | null;
  sessionId?: string;
  machineId?: string;
  serverHttpBaseUrl?: string;
  /** In-memory fact supplied only by a direct local CLI composition owner. */
  localWorkflow?: boolean;
  /** Held only by the Account Session composition, never parsed Session input. */
  accountSession?: Readonly<{ serverId: string; homeServerIdentityId: string | null | undefined;
    admittedOwnerRead?: AdmittedSessionOwnerRead; isCurrent(): boolean }>;
  /** Closed local API command, never a Session/Agent provenance substitution. */
  accountAutomation?: Readonly<{ homeServerIdentityId: string | null | undefined; isCurrent(): boolean }>;
  signal?: AbortSignal;
}>): Promise<McpExecutionSource> {
  input.signal?.throwIfAborted();
  const credentials = input.credentials;
  const scope = credentials?.requesterSessionCredentialScope;
  const hasRequesterScope = !!credentials && 'requesterSessionCredentialScope' in credentials;
  const custody = scope?.requesterSession;
  if (!custody) {
    if (input.accountAutomation && input.accountSession) return refuseMcpExecutionSource('requester_authority_unavailable');
    if (credentials && input.localWorkflow === true && !hasRequesterScope && hasStoredSessionCredentialProvenance(credentials)
      && (input.catalogCredentials === undefined || sameStoredCredentials(credentials, input.catalogCredentials))) {
      return { kind: 'local_user' };
    }
    const accountAutomation = input.localWorkflow === true ? input.accountAutomation : undefined;
    const accountBinding = accountAutomation ?? input.accountSession;
    if (input.accountSession && !input.sessionId) return refuseMcpExecutionSource('session_requester_unavailable');
    const identity = await readHostAccountExecutionIdentity({ credentials, catalogCredentials: input.catalogCredentials,
      kind: accountAutomation ? 'automation' : 'agent', machineId: input.machineId,
      hostHomeServerIdentityId: accountBinding?.homeServerIdentityId, serverHttpBaseUrl: input.serverHttpBaseUrl,
      ...(input.accountSession ? { exactSession: { sessionId: input.sessionId!, serverId: input.accountSession.serverId,
        happyHomeDir: configuration.happyHomeDir, admittedOwnerRead: input.accountSession.admittedOwnerRead } } : {}),
      isCurrent: () => accountBinding?.isCurrent() === true, signal: input.signal });
    if (credentials && accountBinding?.homeServerIdentityId
      && (accountAutomation ? isHostRequesterUnrestrictedOwner(identity) : identity.kind === 'isolated' && !identity.separationRequired)) {
      return { kind: 'requester', identity, credentials, hostHomeServerIdentityId: accountBinding.homeServerIdentityId };
    }
    return refuseMcpExecutionSource('requester_authority_unavailable',
      accountBinding && !accountBinding.homeServerIdentityId ? 'account_home_unobserved' : undefined);
  }
  if (!scope || !credentials || scope.serverId !== custody.attribution.serverId
    || (input.sessionId !== undefined && custody.sessionId !== input.sessionId)
    || (input.machineId !== undefined && custody.attribution.machineId !== input.machineId)
    || (input.serverHttpBaseUrl !== undefined
      && normalizeServerHttpBaseUrl(input.serverHttpBaseUrl) !== normalizeServerHttpBaseUrl(scope.serverHttpBaseUrl))
    || (input.catalogCredentials !== undefined && !isDeepStrictEqual(
      custody, input.catalogCredentials?.requesterSessionCredentialScope?.requesterSession))) {
    return refuseMcpExecutionSource('session_requester_unavailable');
  }
  const birth = { sessionRequester: custody.attribution,
    sessionRequesterHomeServerIdentityId: custody.homeServerIdentityId };
  const retainedIdentity = selectHostRequesterExecutionIdentity(birth);
  if (retainedIdentity.kind === 'unknown') return refuseMcpExecutionSource(retainedIdentity.reason);
  let hostHomeServerIdentityId = await resolveServerProfileHomeIdentityId(scope.serverId);
  input.signal?.throwIfAborted();
  // A named profile can use an authenticated Home whose descriptor has a
  // different local owner. Observe the already bound Session origin in that
  // case. The current authenticated identity must agree with retained birth.
  if (!hostHomeServerIdentityId && input.sessionId && input.machineId && input.serverHttpBaseUrl) {
    const snapshot = await observeServerFeaturesSnapshot({
      serverUrl: normalizeServerHttpBaseUrl(scope.serverHttpBaseUrl), token: credentials.token, signal: input.signal,
    }).catch((error: unknown) => {
      if (error instanceof CredentialRequestRedirectError) return undefined;
      throw error;
    });
    hostHomeServerIdentityId = readAuthenticatedServerIdentityIdFromFeaturesSnapshot(snapshot);
  }
  input.signal?.throwIfAborted();
  const identity = selectHostRequesterExecutionIdentity({ ...birth, hostHomeServerIdentityId });
  if (identity.kind === 'unknown') return refuseMcpExecutionSource(identity.reason);
  return { kind: 'requester', identity, credentials,
    ...(hostHomeServerIdentityId ? { hostHomeServerIdentityId } : {}) };
}

/** Direct servers and remote bridges both use SDK stdio, without framed stdin
 * or cross-UID child custody. Authored bridge env can also select executable code.
 * A requester's stdio runs where the Machine placement owner runs that
 * requester's own work (daemon when isolation is off, any Home-admitted
 * grantee); its custody is still qualified once. */
export async function assertMcpStdioExecutionSupported(source: McpExecutionSource, isolationEnabled?: boolean,
  signal?: AbortSignal): Promise<McpExecutionSource> {
  signal?.throwIfAborted();
  if (source.kind === 'local_user' && isolationEnabled !== true) return source;
  if (source.kind === 'requester') {
    if (source.identity.kind === 'unknown') return refuseMcpExecutionSource(source.identity.reason);
    if (isHostRequesterUnrestrictedOwner(source.identity)) return source;
    if (isRequesterOwnWorkPlacedOnDaemonForHost(source.identity,
      () => isolationEnabled === undefined ? undefined : { enabled: isolationEnabled })) {
      const qualified = await qualifyMcpExecutionSourceForHost(source, signal);
      if (qualified.kind === 'requester' && qualified.identity.kind === 'isolated') return qualified;
    }
  }
  return refuseMcpExecutionSource('agent_launch_kind_unavailable');
}
