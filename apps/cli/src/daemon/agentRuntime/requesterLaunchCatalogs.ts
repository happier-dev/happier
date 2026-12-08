import { readSessionCapabilitySelectionFromMetadataV1, writeSessionCapabilitySelectionToMetadataV1 } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import type { SessionCapabilitySelectionV1 } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';

import { hasExplicitlyEmptyManagedMcpSelection } from '@/mcp/servers/resolveSessionCapabilitiesForDirectory';
import type { RequesterLaunchCatalogRevisions } from '@/settings/secrets/savedSecretOperationContext';
import type { AdmittedRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';

type CatalogScope = Readonly<{ accountId: string; homeServerIdentityId: string; machineId: string }>;
export type RequesterLaunchCatalogDemand = CatalogScope & Readonly<{
  selection: SessionCapabilitySelectionV1;
  readCurrent(scope: CatalogScope): RequesterLaunchCatalogRevisions | undefined;
}>;

export function createRequesterLaunchCatalogDemand(
  requester: Pick<AdmittedRequesterSessionBootstrap, 'attribution' | 'homeServerIdentityId' | 'readLaunchCatalogRevisions'> | undefined,
  machineId: string | undefined,
  metadata: object | null | undefined,
  selectionOverride?: SessionCapabilitySelectionV1,
): RequesterLaunchCatalogDemand | undefined {
  const homeServerIdentityId = requester?.homeServerIdentityId;
  if (!requester || !homeServerIdentityId || !machineId || !requester.readLaunchCatalogRevisions) return undefined;
  const accountId = requester.attribution.accountId;
  const startupMetadata = selectionOverride === undefined ? metadata
    : writeSessionCapabilitySelectionToMetadataV1(metadata ?? {}, selectionOverride, { sessionActive: false });
  const mcpDemanded = !hasExplicitlyEmptyManagedMcpSelection(startupMetadata);
  return {
    accountId, homeServerIdentityId, machineId,
    selection: readSessionCapabilitySelectionFromMetadataV1(startupMetadata),
    readCurrent: scope => {
      if (scope.accountId !== accountId || scope.homeServerIdentityId !== homeServerIdentityId
        || scope.machineId !== requester.attribution.machineId) return undefined;
      const revisions = requester.readLaunchCatalogRevisions?.();
      return { mcp: mcpDemanded ? revisions?.mcp : undefined, skillRules: revisions?.skillRules };
    },
  };
}

export function projectRequesterLaunchCatalogs(input: RequesterLaunchCatalogDemand | undefined) {
  if (!input) return undefined;
  const { accountId, homeServerIdentityId, machineId, selection } = input;
  const scope = { accountId, homeServerIdentityId, machineId };
  const observed = input.readCurrent(scope);
  if (observed?.mcp === undefined && observed?.skillRules === undefined) return undefined;
  return { ...scope, selection, mcp: observed.mcp, skillRules: observed.skillRules };
}
