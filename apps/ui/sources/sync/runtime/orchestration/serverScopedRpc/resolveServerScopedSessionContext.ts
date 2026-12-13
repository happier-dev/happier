import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import {
  areServerProfileIdentifiersEquivalent,
  getServerProfileById,
  resolveServerProfileScopeIdForIdentifier,
} from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { parseToken } from '@/utils/auth/parseToken';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { StaleServerGenerationError } from '@/sync/http/client';

import type { ScopedRpcSessionEncryptionContext } from './serverScopedRpcTypes';
import { DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS } from './serverScopedRpcTypes';

function normalizeId(raw: unknown): string {
  return String(raw ?? '').trim();
}

export type ResolvedServerSessionRpcContext =
  | Readonly<{ scope: 'active'; timeoutMs: number; assertCurrent: () => void }>
  | Readonly<{
      scope: 'scoped';
      timeoutMs: number;
      targetServerId: string;
      targetServerUrl: string;
      targetAccountId: string;
      token: string;
      credentialScopeKey: string;
      encryption: ScopedRpcSessionEncryptionContext;
    }>;

async function buildScopedContext(params: Readonly<{
  serverId: string;
  serverUrl: string;
  timeoutMs: number;
}>): Promise<Extract<ResolvedServerSessionRpcContext, { scope: 'scoped' }>> {
  const credentials = await TokenStorage.getCredentialsForServerUrl(params.serverUrl, { serverId: params.serverId });
  if (!credentials) {
    throw new Error(`No authentication credentials for target server "${params.serverId}"`);
  }

  const encryption = (await createEncryptionFromAuthCredentials(credentials)) as ScopedRpcSessionEncryptionContext;
  return {
    scope: 'scoped',
    timeoutMs: params.timeoutMs,
    targetServerId: params.serverId,
    targetServerUrl: params.serverUrl,
    targetAccountId: parseToken(credentials.token),
    token: credentials.token,
    credentialScopeKey: resolveAuthCredentialsScopeKey(credentials),
    encryption,
  };
}

export async function resolveServerScopedSessionContext(params: Readonly<{
  serverId?: string | null;
  timeoutMs?: number;
  preferScoped?: boolean;
}>): Promise<ResolvedServerSessionRpcContext> {
  const targetServerId = normalizeId(params.serverId);
  const timeoutMs = typeof params.timeoutMs === 'number' && params.timeoutMs > 0 ? params.timeoutMs : DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS;
  const activeSnapshot = getActiveServerSnapshot();

  const activeServerId = normalizeId(activeSnapshot.serverId);
  const targetsActiveServer = !targetServerId || areServerProfileIdentifiersEquivalent(targetServerId, activeServerId);
  if (targetsActiveServer) {
    if (params.preferScoped === true) {
      return await buildScopedContext({
        serverId: activeServerId,
        serverUrl: activeSnapshot.serverUrl,
        timeoutMs,
      });
    }
    const accountScope = getActiveServerAccountScope();
    return {
      scope: 'active',
      timeoutMs,
      assertCurrent: () => {
        const currentServer = getActiveServerSnapshot();
        const currentAccount = getActiveServerAccountScope();
        if (currentServer.generation !== activeSnapshot.generation
          || currentServer.serverId !== activeSnapshot.serverId
          || (accountScope !== currentAccount && !areServerAccountScopesEqual(accountScope, currentAccount))) {
          throw new StaleServerGenerationError();
        }
      },
    };
  }

  const resolvedTargetServerId = resolveServerProfileScopeIdForIdentifier(targetServerId);
  const targetProfile = getServerProfileById(resolvedTargetServerId);
  if (!targetProfile) {
    throw new Error(`Target server profile not found for serverId "${resolvedTargetServerId}"`);
  }

  return await buildScopedContext({
    serverId: resolvedTargetServerId,
    serverUrl: targetProfile.serverUrl,
    timeoutMs,
  });
}
