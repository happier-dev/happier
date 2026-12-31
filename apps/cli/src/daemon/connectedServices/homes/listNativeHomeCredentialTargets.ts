import { dirname, join } from 'node:path';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { readCurrentCatalogHook } from '@/agent/catalog/runtimeEntry';
import { CatalogAgentNotInstalledError } from '@/agent/catalog/registry';
import type { CatalogAgentId } from '@/agent/catalog/ids';
import { listConnectedServiceSelectionAgentHomes, listExistingConnectedServiceHomeSelections, readConnectedServiceHomeDirectoryNames } from './inventory';
import { CONNECTED_SERVICE_GROUPS_HOME_SEGMENT, resolveConnectedServiceAccountHomesDir, resolveReleasedAntigravityNativeHome } from './resolveConnectedServiceHomeDir';
import { readNativeHomeDirectoryName } from '../materialize/resolveConnectedServiceNativeHomeTarget';

/** Old pool homes have no member provenance. Both selected and pool homes retain
 * history and deliberate noncredential configuration when credentials are revoked.
 * Without an Account: every home below this server directory. */
export async function listNativeHomeCredentialTargets(input: Readonly<{
  activeServerDir: string;
  account?: QualifiedConnectedAccountRef;
}>): Promise<readonly Readonly<{
  groupId: string | null;
  agentId: CatalogAgentId;
  path: string;
  secretEntries: readonly string[];
}>[]> {
  const targets: Array<{ groupId: string | null; agentId: CatalogAgentId; path: string; secretEntries: readonly string[] }> = [];
  const selections: Array<{ directory: string; groupId: string | null }> = [];
  if (input.account) {
    const accountRoot = resolveConnectedServiceAccountHomesDir({ activeServerDir: input.activeServerDir,
      serviceId: buildQualifiedPluginContributionKey(input.account.service), profileId: input.account.accountId });
    selections.push({ directory: accountRoot, groupId: null });
    const groups = join(dirname(accountRoot), CONNECTED_SERVICE_GROUPS_HOME_SEGMENT);
    for (const groupId of await readConnectedServiceHomeDirectoryNames(groups)) selections.push({ directory: join(groups, groupId), groupId });
  } else {
    for (const { kind, selectionId, directory } of await listExistingConnectedServiceHomeSelections(input.activeServerDir)) {
      selections.push({ directory, groupId: kind === 'group' ? selectionId : null });
    }
  }
  const scannedSelections = await Promise.all(selections.map(async (selection) => ({
    selection,
    homes: await listConnectedServiceSelectionAgentHomes(selection.directory),
  })));

  const releasedHome = input.account
    ? resolveReleasedAntigravityNativeHome({ activeServerDir: input.activeServerDir, account: input.account }) : null;
  const uniqueAgentIds = [...new Set([...scannedSelections.flatMap(({ homes }) => homes.map((home) => home.agentId)),
    ...(releasedHome ? ['antigravity'] : [])])];
  const descriptorsByAgentId = new Map(await Promise.all(uniqueAgentIds.map(async (agentId) => [
    agentId,
    await readCurrentCatalogHook(agentId, entry => entry.getConnectedServiceStateSharingDescriptor?.()),
  ] as const)));

  for (const { selection, homes } of scannedSelections) {
    for (const home of homes) {
      const descriptor = descriptorsByAgentId.get(home.agentId);
      if (!descriptor) throw new CatalogAgentNotInstalledError(home.agentId);
      if (!descriptor.nativeHome || descriptor.authIsolation.mode !== 'materialized_home') continue;
      const directoryName = readNativeHomeDirectoryName(descriptor.nativeHome);
      if (!directoryName) continue; // Invocation-scoped homes have no durable directory.
      targets.push({ ...home, groupId: selection.groupId, path: join(home.path, directoryName),
        secretEntries: descriptor.authIsolation.secretEntries });
    }
  }
  if (releasedHome) {
    const descriptor = descriptorsByAgentId.get('antigravity');
    if (!descriptor) throw new CatalogAgentNotInstalledError('antigravity');
    targets.push({ groupId: null, agentId: 'antigravity', path: releasedHome, secretEntries: descriptor.authIsolation.secretEntries });
  }
  return targets;
}
