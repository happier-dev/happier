import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { CatalogAgentId } from '@/agent/catalog/ids';
import { CatalogAgentNotInstalledError } from '@/agent/catalog/registry';
import { resolveCatalogAgentId } from '@/agent/catalog/resolution';
import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';

import { CONNECTED_SERVICE_GROUPS_HOME_SEGMENT, resolveConnectedServiceHomesDir } from './resolveConnectedServiceHomeDir';

export async function readConnectedServiceHomeDirectoryNames(directory: string): Promise<readonly string[]> {
  try {
    return (await readdir(directory, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
}

function resolveHomeAgentId(name: string): CatalogAgentId | null {
  const agentId = resolveCatalogAgentId(name);
  if (!agentId && readCurrentContributionRegistry().unavailableAgentPluginsByBackendId?.[name]) {
    throw new CatalogAgentNotInstalledError(name);
  }
  return agentId;
}

export async function listConnectedServiceSelectionAgentHomes(selectionDirectory: string): Promise<readonly Readonly<{
  agentId: CatalogAgentId;
  path: string;
}>[]> {
  const homes: Array<{ agentId: CatalogAgentId; path: string }> = [];
  for (const name of await readConnectedServiceHomeDirectoryNames(selectionDirectory)) {
    const path = join(selectionDirectory, name);
    if (name === '.quarantine') {
      for (const entry of await readConnectedServiceHomeDirectoryNames(path)) {
        // The quarantine owner writes <time>-<agent>[-<collision>].
        const original = entry.replace(/^\d+-/u, '');
        const agentId = resolveHomeAgentId(original) ?? resolveHomeAgentId(original.replace(/-\d+$/u, ''));
        if (agentId) homes.push({ agentId, path: join(path, entry) });
      }
      continue;
    }
    const agentId = resolveHomeAgentId(name);
    if (agentId) {
      homes.push({ agentId, path });
      continue;
    }
    for (const localId of await readConnectedServiceHomeDirectoryNames(path)) {
      const qualifiedAgentId = resolveHomeAgentId(name + '/' + localId);
      if (qualifiedAgentId) homes.push({ agentId: qualifiedAgentId, path: join(path, localId) });
    }
  }
  return homes;
}

/** Enumerates only selection roots; Agent state beneath a home is never traversed. */
export async function listExistingConnectedServiceHomeSelections(activeServerDir: string): Promise<readonly Readonly<{
  serviceDirectoryName: string;
  kind: 'profile' | 'group';
  selectionId: string;
  directory: string;
}>[]> {
  const homesRoot = resolveConnectedServiceHomesDir(activeServerDir);
  const serviceDirectoryNames = await readConnectedServiceHomeDirectoryNames(homesRoot);
  const nested = await Promise.all(serviceDirectoryNames.map(async (serviceDirectoryName) => {
    const serviceRoot = join(homesRoot, serviceDirectoryName);
    const entryNames = await readConnectedServiceHomeDirectoryNames(serviceRoot);
    const entrySelections = await Promise.all(entryNames.map(async (name) => {
      if (name === CONNECTED_SERVICE_GROUPS_HOME_SEGMENT) {
        const groupsRoot = join(serviceRoot, name);
        const groupIds = await readConnectedServiceHomeDirectoryNames(groupsRoot);
        return groupIds.map((selectionId) => ({
          serviceDirectoryName,
          kind: 'group' as const,
          selectionId,
          directory: join(groupsRoot, selectionId),
        }));
      }
      return [{
        serviceDirectoryName,
        kind: 'profile' as const,
        selectionId: name,
        directory: join(serviceRoot, name),
      }];
    }));
    return entrySelections.flat();
  }));
  return nested.flat();
}
