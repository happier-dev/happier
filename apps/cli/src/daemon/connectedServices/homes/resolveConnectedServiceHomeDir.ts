import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { ConnectedAccountServiceKeySchema, ConnectedServiceAuthGroupIdSchema, ConnectedServiceIdSchema, ConnectedServiceProfileIdSchema } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { ConnectedAccountServiceKey, QualifiedConnectedAccountRef } from '@happier-dev/protocol';
import { readBuiltInLegacyConnectedServiceIdForQualifiedService, readStoredBuiltInLegacyConnectedServiceId } from '@happier-dev/protocol/connect/connected-service-bindings';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import type { CatalogAgentId } from '@/agent/catalog/ids';
import { normalizeMaterializationKeyForPath } from '../materialize/normalizeMaterializationKeyForPath';

type JoinPath = (...paths: string[]) => string;

export const CONNECTED_SERVICE_GROUPS_HOME_SEGMENT = '__groups';


export function resolveConnectedServiceHomesDir(activeServerDir: string, pathJoin: JoinPath = join): string {
  return pathJoin(activeServerDir, 'daemon', 'connected-services', 'homes');
}

function serviceHomeSegment(serviceId: ConnectedAccountServiceKey): string {
  const legacy = ConnectedServiceIdSchema.safeParse(serviceId);
  if (legacy.success) return legacy.data;
  const qualified = parseQualifiedPluginContributionKey(serviceId);
  return (qualified ? readBuiltInLegacyConnectedServiceIdForQualifiedService(qualified) : null)
    ?? `qualified-${normalizeMaterializationKeyForPath(ConnectedAccountServiceKeySchema.parse(serviceId))}`;
}

export function resolveConnectedServiceAccountHomesDir(params: Readonly<{
  activeServerDir: string;
  serviceId: ConnectedAccountServiceKey;
  profileId: string;
  pathJoin?: JoinPath;
}>): string {
  const pathJoin = params.pathJoin ?? join;
  return pathJoin(
    resolveConnectedServiceHomesDir(params.activeServerDir, pathJoin),
    serviceHomeSegment(params.serviceId),
    ConnectedServiceProfileIdSchema.safeParse(params.profileId).success
      ? params.profileId : normalizeMaterializationKeyForPath(params.profileId),
  );
}

/**
 * 0.2 named the Antigravity Agent `agy` and used its folder itself as the native home. An account that has
 * that folder goes on using it: it can hold the only copy of its conversations.
 */
export function resolveReleasedAntigravityNativeHome(params: Readonly<{
  activeServerDir: string;
  account: QualifiedConnectedAccountRef;
}>): string | null {
  const { service, accountId } = params.account;
  if (readStoredBuiltInLegacyConnectedServiceId(service) !== 'antigravity'
    || !ConnectedServiceProfileIdSchema.safeParse(accountId).success) return null;
  const home = join(resolveConnectedServiceHomesDir(params.activeServerDir), 'antigravity', accountId, 'agy');
  return existsSync(home) ? home : null;
}

export function resolveConnectedServiceHomeDir(params: Readonly<{
  activeServerDir: string;
  serviceId: ConnectedAccountServiceKey;
  profileId: string;
  agentId: CatalogAgentId;
  providerScopedKey?: string | null;
  pathJoin?: JoinPath;
}>): string {
  const pathJoin = params.pathJoin ?? join;
  const base = pathJoin(
    resolveConnectedServiceAccountHomesDir(params),
    params.agentId,
  );
  const providerScopedKey = typeof params.providerScopedKey === 'string' ? params.providerScopedKey.trim() : '';
  if (!providerScopedKey) return base;
  return pathJoin(base, normalizeMaterializationKeyForPath(providerScopedKey));
}

export function resolveConnectedServiceGroupHomeDir(params: Readonly<{
  activeServerDir: string;
  serviceId: ConnectedAccountServiceKey;
  groupId: string;
  agentId: CatalogAgentId;
  providerScopedKey?: string | null;
  pathJoin?: JoinPath;
}>): string {
  const pathJoin = params.pathJoin ?? join;
  const base = pathJoin(
    resolveConnectedServiceHomesDir(params.activeServerDir, pathJoin),
    serviceHomeSegment(params.serviceId),
    CONNECTED_SERVICE_GROUPS_HOME_SEGMENT,
    ConnectedServiceAuthGroupIdSchema.safeParse(params.groupId).success
      ? params.groupId : normalizeMaterializationKeyForPath(params.groupId),
    params.agentId,
  );
  const providerScopedKey = typeof params.providerScopedKey === 'string' ? params.providerScopedKey.trim() : '';
  if (!providerScopedKey) return base;
  return pathJoin(base, normalizeMaterializationKeyForPath(providerScopedKey));
}
