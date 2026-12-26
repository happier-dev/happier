import * as React from 'react';
import { isCommunityIndexCatalogUrlV1 } from '@happier-dev/protocol/registries';

import { useRegistrySourceDescriptor } from '@/registries/useRegistrySourceRevision';
import { describeHomeCommunitySource } from '@/registries/homeCommunitySource';
import { subscribeServerProfiles } from '@/sync/domains/server/serverProfiles';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { CommunityIndexReportTarget } from '@/sync/api/communityIndex/apiCommunityIndexPublisher';


/** The matched Home Action or this admitted Community catalog's public report endpoint. */
export function useCommunityReportTarget(
  sourceId: string,
): CommunityIndexReportTarget | null {
  const source = useRegistrySourceDescriptor(sourceId);
  const sourceUrl = source && 'url' in source ? source.url : undefined;
  const scope = useAccountSettingsScope();
  const serverId = scope?.serverId;
  const accountId = scope?.accountId;
  const readHomeUrl = React.useCallback(() => serverId ? describeHomeCommunitySource(serverId)?.url : undefined, [serverId]);
  const homeUrl = React.useSyncExternalStore(subscribeServerProfiles, readHomeUrl, readHomeUrl);
  return React.useMemo(() => classifyReportTarget(sourceUrl,
    serverId && accountId ? { serverId, accountId } : null, homeUrl), [accountId, homeUrl, serverId, sourceUrl]);
}

export function resolveCommunityReportTarget(
  sourceUrl: string | undefined, scope: ServerAccountScope | null,
): CommunityIndexReportTarget | null {
  return classifyReportTarget(sourceUrl, scope, scope ? describeHomeCommunitySource(scope.serverId)?.url : undefined);
}

function classifyReportTarget(
  sourceUrl: string | undefined, scope: ServerAccountScope | null, homeUrl: string | undefined,
): CommunityIndexReportTarget | null {
  if (!sourceUrl || !isCommunityIndexCatalogUrlV1(sourceUrl)) return null;
  return scope && new URL(sourceUrl).href === homeUrl
    ? { kind: 'governed', scope }
    : { kind: 'public', catalogUrl: sourceUrl };
}
