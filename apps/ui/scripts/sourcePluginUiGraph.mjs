import { existsSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { packageNameOfSpecifier, resolveWorkspaceSource } from '../../../packages/cli-common/sourceRuntimeEntries.mjs';
import { sourcePluginUiBuildOptions } from '../../../scripts/workspaces/sourcePluginUiBuildOptions.mjs';
import { listBundledPluginUiArtifactExports } from '../../../packages/cli-common/packageBuildOutputTargets.mjs';

const CONTRIBUTION_CATALOG = '@happier-dev/protocol/plugins/contributions/catalog';

// Ask the source compiler's resolver for its file graph, rather than treating
// every source file in an SDK dependency as an input of every plugin UI.
// Installed packages stay external here; `installedImports` names each one with
// the package.json it resolves from, so its installed content keys the bundle.
// `pluginDirectory` may name several plugins: one pass reads a file they share once.
export async function readSourcePluginUiGraph({ repoDir, compiler, pluginDirectory, packages, resolveSourceImport, inventory = false }) {
  const owners = [pluginDirectory].flat().map(directory => packages.get(`@happier-dev/plugins-${directory}`)).filter(Boolean);
  const ownerEntries = new Map(owners.map(owner => [owner.manifest.name, [
    // The caller fingerprints the evaluated manifest value separately. Its
    // authoring graph does not become executable code in a UI artifact.
    ...(inventory && owner.manifest.exports?.['./manifest']
      ? [resolveWorkspaceSource(packages, `${owner.manifest.name}/manifest`)] : []),
    ...listBundledPluginUiArtifactExports(owner.manifest).map(path =>
      resolveWorkspaceSource(packages, `${owner.manifest.name}${path.slice(1)}`)),
  ]]));
  const entries = compiler ? [
    inventory ? 'apps/ui/scripts/prepareSourcePluginUiArtifacts.mjs'
      : 'packages/plugin-sdk/src/ui/build/buildUniversalUiArtifacts.ts',
  ].map(path => resolve(repoDir, path)).filter(existsSync) : [...ownerEntries.values()].flat();
  if (entries.length === 0) return { files: [], installedImports: [] };
  const { build } = await import('esbuild');
  const options = await sourcePluginUiBuildOptions({ repoRoot: repoDir, packages, resolveSourceImport });
  const isHostExternal = compiler || inventory ? undefined
    : (await import('@happier-dev/protocol/plugins/ui/hostModuleAdmission')).isPluginUiHostRuntimeExternalSpecifierV1;
  const inputs = new Set();
  const sideEffectFree = new Set();
  const annotationInputs = new Set();
  const installedImports = new Set();
  let inventoryInputs;
  const resolverInputs = new Map();
  const workspaceOwners = [...packages.values()].sort((a, b) => b.root.length - a.root.length);
  try {
    const result = await build({
      absWorkingDir: repoDir, outdir: resolve(repoDir, '.source-plugin-ui-graph'),
      // The inventory reads individual input edges from a single linked scan.
      ...(inventory && !compiler ? { stdin: { resolveDir: repoDir,
        contents: entries.map(path => `import ${JSON.stringify(path)};`).join('\n') }, loader: { '.html': 'file' } }
        : { entryPoints: entries }),
      bundle: true, write: false, metafile: true, platform: 'node', format: 'esm',
      packages: 'external', conditions: options.exportConditions, logLevel: 'silent',
      plugins: [{ name: 'source-plugin-ui-inputs', setup(builder) {
        builder.onLoad({ filter: /.*/ }, async ({ path }) => {
          inputs.add(path);
          if (inventory) return;
          // Only the compiler's positive annotation permits omission: an
          // unannotated pure module can gain a top-level effect on the next edit.
          const resolved = await builder.resolve(path, { kind: 'import-statement', resolveDir: dirname(path) });
          if (resolved.sideEffects !== false) return;
          sideEffectFree.add(path);
          const workspace = workspaceOwners.find(owner => path.startsWith(`${owner.root}${sep}`));
          if (workspace) annotationInputs.add(resolve(workspace.root, 'package.json'));
        });
        builder.onResolve({ filter: /^[^./#]/ }, ({ path, kind, resolveDir, importer }) => {
          // Match the universal compiler before workspace source resolution:
          // the app supplies these modules when it evaluates the artifact.
          if (isHostExternal?.(path)) return { path, external: true };
          // The catalog only selects which artifacts to compile, and each plugin
          // keys that selection. Its source reaches almost all of Protocol, so
          // keying it here recompiled every plugin after any Protocol edit.
          if (compiler && !inventory && path === CONTRIBUTION_CATALOG) return { path, external: true };
          // Hosts are not inputs of portable plugin UI. This is the same
          // exclusion as the containing source-input inventory.
          const dependency = packages.get(packageNameOfSpecifier(path));
          if (dependency && relative(repoDir, dependency.root).split(sep)[0] === 'apps') return { path, external: true };
          if (dependency) {
            const manifest = resolve(dependency.root, 'package.json');
            annotationInputs.add(manifest);
            if (!resolverInputs.has(importer)) resolverInputs.set(importer, new Set());
            resolverInputs.get(importer).add(manifest);
          }
          const source = options.resolveSourceImport(path);
          if (!source && !dependency && kind !== 'entry-point' && !isBuiltin(path)) {
            const importerOwner = workspaceOwners.find(owner => importer.startsWith(`${owner.root}${sep}`));
            const resolveFrom = relative(repoDir, join(importerOwner?.root ?? repoDir, 'package.json')).split(sep).join('/');
            installedImports.add(JSON.stringify([packageNameOfSpecifier(path), resolveFrom]));
          }
          return source ? builder.resolve(source, { kind, resolveDir, importer }) : undefined;
        });
      } }],
    });
    if (inventory) inventoryInputs = new Map(Object.entries(result.metafile.inputs)
      .map(([path, input]) => [resolve(repoDir, path), input]));
    if (!inventory) {
      // Eliminate annotated unused subtrees, retaining import/reexport ancestors
      // of live code: even a code-free wrapper can redirect a dependency.
      const observed = [...inputs];
      inputs.clear();
      for (const path of observed) if (!sideEffectFree.has(path)) inputs.add(path);
      for (const path of annotationInputs) inputs.add(path);
      const importers = new Map();
      for (const [path, input] of Object.entries(result.metafile.inputs)) {
        for (const dependency of input.imports) {
          if (dependency.external) continue;
          const key = resolve(repoDir, dependency.path);
          if (!importers.has(key)) importers.set(key, []);
          importers.get(key).push(resolve(repoDir, path));
        }
      }
      for (const output of Object.values(result.metafile.outputs)) {
        for (const [path, input] of Object.entries(output.inputs)) {
          if (input.bytesInOutput > 0) inputs.add(resolve(repoDir, path));
        }
      }
      const pending = [...inputs, ...entries];
      for (const path of pending) {
        inputs.add(path);
        for (const importer of importers.get(path) ?? []) {
          if (inputs.has(importer)) continue;
          inputs.add(importer);
          pending.push(importer);
        }
      }
    }
  } catch (error) {
    // A broken plugin still contributes its observed inputs for repair. The
    // real compiler reports the failure within its per-plugin boundary; input
    // discovery must not prevent healthy sibling plugins from refreshing.
    if (!Array.isArray(error.errors)) throw error;
  }
  for (const path of annotationInputs) inputs.add(path);
  const checkoutFiles = paths => [...paths].map(path => relative(repoDir, resolve(repoDir, path)).split(sep).join('/'))
    .filter(path => !isAbsolute(path) && !path.startsWith('../') && !path.split('/').includes('node_modules'));
  const files = checkoutFiles(inputs);
  const filesByPlugin = new Map();
  if (inventory && !compiler) {
    const directories = [...ownerEntries.keys()].map(name => name.slice('@happier-dev/plugins-'.length));
    if (!inventoryInputs && directories.length > 1) {
      // esbuild returns no metafile for a failed scan. Split only failed
      // batches so healthy plugins still share their dependency scan.
      const middle = Math.floor(directories.length / 2);
      for (const batch of [directories.slice(0, middle), directories.slice(middle)]) {
        const graph = await readSourcePluginUiGraph({ repoDir, pluginDirectory: batch, packages, resolveSourceImport, inventory });
        for (const [directory, inputs] of graph.filesByPlugin ?? []) filesByPlugin.set(directory, inputs);
      }
    } else for (const [name, roots] of ownerEntries) {
      const reached = new Set(roots);
      if (inventoryInputs) for (const path of reached) {
        for (const input of inventoryInputs.get(path)?.imports ?? []) if (!input.external) reached.add(resolve(repoDir, input.path));
        for (const manifest of resolverInputs.get(path) ?? []) reached.add(manifest);
      }
      filesByPlugin.set(name.slice('@happier-dev/plugins-'.length), inventoryInputs ? checkoutFiles(reached) : files);
    }
  }
  return { files, filesByPlugin, installedImports: [...installedImports].sort().map(entry => JSON.parse(entry)) };
}
