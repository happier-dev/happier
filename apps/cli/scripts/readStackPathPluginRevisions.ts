import { pathToFileURL } from 'node:url';

import { createPluginRegistryStateStore } from '../src/plugins/store/registry/currentState';

export async function readStackPathPluginRevisions(homes: ReadonlyArray<Readonly<{ identity: string; path: string }>>) {
  const installed = await Promise.all(homes.map(async ({ identity, path }) => {
    const { plugins } = await createPluginRegistryStateStore({ happyHomeDir: path }).read();
    return Object.entries(plugins).flatMap(([pluginId, { source }]) => source.kind === 'path'
      ? [{ identity, pluginId, revision: source.resolvedCommit ?? null }] : []);
  }));
  return installed.flat();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await readStackPathPluginRevisions(JSON.parse(process.argv[2]))));
}
