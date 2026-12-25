import { dirname, join } from 'node:path';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { readCurrentCatalogHook } from '@/agent/catalog/runtimeEntry';
import { resolveCatalogAgentId } from '@/agent/catalog/resolution';
import { CatalogAgentNotInstalledError } from '@/agent/catalog/registry';
import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import type { CatalogAgentId } from '@/agent/catalog/ids';
import { listExistingConnectedServiceHomeSelections, readConnectedServiceHomeDirectoryNames } from './inventory';
import { CONNECTED_SERVICE_GROUPS_HOME_SEGMENT, resolveConnectedServiceAccountHomesDir } from './resolveConnectedServiceHomeDir';
import { readNativeHomeDirectoryName } from '../materialize/resolveConnectedServiceNativeHomeTarget';

function resolveHomeAgentId(name: string): CatalogAgentId | null {
  const agentId = resolveCatalogAgentId(name);
  if (!agentId && readCurrentContributionRegistry().unavailableAgentPluginsByBackendId?.[name]) {
    throw new CatalogAgentNotInstalledError(name);
  }
  return agentId;
}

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
  const scannedSelections = await Promise.all(selections.map(async (selection) => {
    const group = selection.directory;
    const names = await readConnectedServiceHomeDirectoryNames(group);
    const hasQuarantine = names.includes('.quarantine');
    const quarantineEntries = hasQuarantine ? await readConnectedServiceHomeDirectoryNames(join(group, '.quarantine')) : [];
    const homes: Array<{ agentId: CatalogAgentId; path: string }> = [];
    for (const name of names) {
      if (name === '.quarantine') {
        for (const entry of quarantineEntries) {
          // The existing quarantine owner writes <time>-<agent>[-<collision>].
          const original = entry.replace(/^\d+-/u, '');
          const agentId = resolveHomeAgentId(original) ?? resolveHomeAgentId(original.replace(/-\d+$/u, ''));
          if (agentId) homes.push({ agentId, path: join(group, name, entry) });
        }
      } else {
        const agentId = resolveHomeAgentId(name);
        if (agentId) homes.push({ agentId, path: join(group, name) });
      }
    }
    return { selection, homes };
  }));

  const uniqueAgentIds = [...new Set(scannedSelections.flatMap(({ homes }) => homes.map((home) => home.agentId)))];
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
  return targets;
}
