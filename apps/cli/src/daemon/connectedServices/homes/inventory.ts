import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { CONNECTED_SERVICE_GROUPS_HOME_SEGMENT, resolveConnectedServiceHomesDir } from './resolveConnectedServiceHomeDir';

export async function readConnectedServiceHomeDirectoryNames(directory: string): Promise<readonly string[]> {
  try {
    return (await readdir(directory, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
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
