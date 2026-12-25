// Which bundled plugin manifests a change can affect.
import { BUNDLED_MANIFEST_GRAPH } from '../../apps/stack/scripts/perf/entry-graphs.mjs';
import { TEST_OR_DOC } from './actionDtoCommitInputs.mjs';
import { COMMIT_SOURCE_PATH } from './commitProducerClosure.mjs';

const MANIFESTS = 'apps/cli/assets/bundled-plugin-manifests/';
export const BUNDLED_MANIFEST_ASSET = /^apps\/cli\/assets\/bundled-plugin-manifests\/[a-z0-9-]+\.json$/u;

export function selectBundledManifestChecks(paths, { includeOutputChanges = true } = {}) {
  const changedPaths = paths.filter(path => !TEST_OR_DOC.test(path));
  const selected = new Set(changedPaths.flatMap(path => {
    const plugin = /^packages\/plugins\/([a-z0-9-]+)\//u.exec(path)?.[1];
    if (plugin) return [`plugins-${plugin}`];
    if (includeOutputChanges && BUNDLED_MANIFEST_ASSET.test(path)) {
      return [`plugins-${path.slice(MANIFESTS.length, -5)}`];
    }
    return [];
  }));
  const sharedRoots = new Set();
  let generatorChanged = false;
  for (const path of changedPaths) {
    // CLI runtime modules can be imported by the writer or a plugin. Resolve
    // those edges like shared workspace source, keeping projections explicit.
    if (path.startsWith('apps/cli/src/plugins/runtime/')
      || (path.startsWith('apps/cli/src/plugins/daemon/') && COMMIT_SOURCE_PATH.test(path))) {
      sharedRoots.add('apps/cli');
      continue;
    }
    const root = /^(packages\/[^/]+)\/(?:src\/|scripts\/|package\.json$)/u.exec(path)?.[1];
    if (root && root !== 'packages/plugins') sharedRoots.add(root);
    if (!path.startsWith('packages/') && !BUNDLED_MANIFEST_ASSET.test(path)
      && BUNDLED_MANIFEST_GRAPH.commitInputs.paths.some(matches => matches.test(path))) generatorChanged = true;
  }
  return { selected, sharedRoots, generatorChanged, changedPaths };
}
