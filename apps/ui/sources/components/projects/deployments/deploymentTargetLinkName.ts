import { readPlatformResourceName, type DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';

import { databaseEngineTitle } from './databasePresentation';

/** What a person knows one of an Environment's targets by: its platform resource, its database or the computer it runs on. */
export function targetLinkDisplayName(
  row: DeploymentEnvironmentReadDetailV1['targetLinks'][number],
  content: DeploymentEnvironmentReadDetailV1['targetLinks'][number]['content'],
  platformTitle: string | null,
  environmentName: string,
  machineName: (machineId: string) => string,
): string {
  const resource = readPlatformResourceName(content);
  if (resource) return resource;
  if (row.targetLink.role === 'data') {
    if (content?.data) return databaseEngineTitle(content.data);
    const providerResource = content?.providerIdentity?.providerResourceId?.trim();
    if (providerResource) return providerResource;
    if (platformTitle) return platformTitle;
    return row.targetLink.targetKind;
  }
  if (row.targetLink.source.kind === 'host' && row.targetLink.machines.length > 0) {
    return machineName(row.targetLink.machines[0]);
  }
  const providerResource = content?.providerIdentity?.providerResourceId?.trim();
  if (providerResource) return providerResource;
  return platformTitle ?? (environmentName || row.targetLink.targetKind);
}
