import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPluginUiHostRuntimeExternalSpecifierV1 } from '@happier-dev/protocol/plugins/ui/hostModuleAdmission';
import { buildUniversalPluginUiArtifacts } from '../../../packages/plugin-sdk/src/ui/build/buildUniversalUiArtifacts.ts';
import { discoverPluginUiArtifactsFromManifest, projectCollectionMigrationArtifactManifest } from '../../../packages/plugin-sdk/src/ui/build/manifestArtifactDiscovery.ts';
import { generateBundledPluginUiArtifacts, readBundledPluginUiArtifactsRetainedInventory,
  resolveBundledPluginUiArtifactsOutputPath, collectBundledPluginUiArtifactSources, readBundledPluginUiInventoryRows } from './generateBundledPluginUiArtifacts.mjs';
import { createBundledPluginPublicationFailure } from '../../../scripts/workspaces/bundledPluginPublicationFailure.mjs';
import { readWorkspacePackages, SOURCE_CONDITION } from '../../../packages/cli-common/sourceRuntimeEntries.mjs';
import { sourcePluginUiBuildOptions, SOURCE_PLUGIN_UI_IMPORT_CONDITIONS } from '../../../scripts/workspaces/sourcePluginUiBuildOptions.mjs';
import { readSourcePluginUiBuildInputs, readSourcePluginUiBuildInputRecord, readSourcePluginUiInstalledIdentity,
  readSourcePluginUiInstalledImports, readSourcePluginUiInputIdentity } from '../../stack/scripts/utils/fs/workspaceBuildInputs.mjs';
import { digestBuildInputRecordManifest, WORKSPACE_PACKAGE_BUILD_INPUT_RECORD } from '../../../packages/cli-common/packageBuildOutputTargets.mjs';
import { readJsonIfExists, writeJsonAtomic, writeJsonAtomicSync } from '../../stack/scripts/utils/fs/json.mjs';

/** Everything shared by all plugins that can change a compiled Plugin UI: the
 * compiler's sources, the installed packages they import (by content), and the
 * esbuild version. Lockfile, install marker and host manifests are not inputs:
 * an unrelated dependency edit must not recompile every plugin. */
export async function readSourcePluginUiCompilerIdentity({ compilerRepo = fileURLToPath(new URL('../../../', import.meta.url)), retainedCompilerInputs } = {}) {
  const compilerPackages = await readWorkspacePackages(compilerRepo);
  const compilerPackageInputs = new Map();
  const compilerFiles = await readSourcePluginUiBuildInputs({ repoDir: compilerRepo, compiler: true,
    packages: compilerPackages, packageInputs: compilerPackageInputs, retainedInputs: retainedCompilerInputs });
  const installedImports = await readSourcePluginUiInstalledImports({ compiler: true, packageInputs: compilerPackageInputs });
  const compilerInputs = await readSourcePluginUiBuildInputRecord({ repoDir: compilerRepo, files: compilerFiles,
    installedImports, packages: compilerPackages, packageInputs: compilerPackageInputs });
  // The executable compiler consults the generated set per import. Key the
  // compiler code here and attest each bundle's decisions below. The web
  // launcher selects plugins and destinations, which cannot change the bytes
  // for a given artifact selection and compiler invocation.
  const compilerCodeFiles = compilerFiles.filter(path =>
    path !== 'packages/protocol/src/plugins/ui/hostProvidedProtocolSubpaths.generated.ts'
    && path !== 'apps/stack/scripts/build/build_source_web_ui.mjs');
  const compilerIdentity = await readSourcePluginUiInputIdentity({ sourceDir: compilerRepo, files: compilerCodeFiles });
  // Read the installed manifest, not require's module cache: long-lived
  // preparation processes outlive a dependency refresh.
  const esbuildVersion = JSON.parse(await readFile(createRequire(join(compilerRepo, 'packages/plugin-sdk/package.json'))
    .resolve('esbuild/package.json'), 'utf8')).version;
  return { compilerInputs, identity: [compilerIdentity, esbuildVersion,
    readSourcePluginUiInstalledIdentity({ repoDir: compilerRepo, installedImports })] };
}

function protocolExternalsMatch(decisions) {
  return Array.isArray(decisions) && decisions.every(decision => Array.isArray(decision) && decision.length === 2
    && typeof decision[0] === 'string' && decision[1] === isPluginUiHostRuntimeExternalSpecifierV1(decision[0]));
}

/**
 * Validates a bundled build record's manifest once, here, with the runtime's canonical validator,
 * and returns the digest the runtime compares before skipping its own validation
 * (`readGeneratedPluginCompiledAccountResourceIdsSync`). An invalid manifest gets no digest, so the
 * runtime keeps validating it.
 */
export async function attestBuildInputRecordManifest(manifest) {
  const { PluginManifestV2Schema } = await import('@happier-dev/protocol/plugins/manifest/v2');
  return PluginManifestV2Schema.safeParse(manifest).success ? digestBuildInputRecordManifest(manifest) : undefined;
}

async function retainSourcePluginUiInputGraph({ repoRoot, directory, manifest, root, cacheRoot, record }) {
  await mkdir(dirname(cacheRoot), { recursive: true });
  const stage = await mkdtemp(`${cacheRoot}.stage-`);
  try {
    const graph = await collectBundledPluginUiArtifactSources(repoRoot, [], { [directory]: root },
      { [directory]: manifest }, { [directory]: stage });
    if (graph.pluginFailures.length > 0) return;
    writeJsonAtomicSync(join(stage, WORKSPACE_PACKAGE_BUILD_INPUT_RECORD), record);
    // What lies there is the same graph, or one that lacks a file: another preparation may be reading it, or put it there just now.
    const replaced = `${stage}.old`;
    await rename(cacheRoot, replaced).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rename(stage, cacheRoot).catch(error => { if (!['ENOTEMPTY', 'EEXIST', 'EPERM'].includes(error.code)) throw error; });
    await rm(replaced, { recursive: true, force: true });
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
  // Only the exact sources find a graph again, so what no preparation used for a day goes when this plugin gets a new one.
  // On 31 December 2026 one computer held 12,743 of them, 47 GB.
  const cache = dirname(cacheRoot);
  for (const name of await readdir(cache)) {
    const kept = join(cache, name);
    try {
      if (Date.now() - (await stat(kept)).mtimeMs > 24 * 60 * 60_000) await rm(kept, { recursive: true, force: true });
    } catch (error) {
      console.error(`[source-ui] an unused Plugin UI graph stays: ${error.message}`);
    }
  }
}

/** Reuse the universal UI artifact compiler and inventory owner without publishing
 * package dist or compiler projections. Callers publish a consumer-owned inventory
 * beside retained input roots, never the shared source-tree projection. Several
 * preparations may share an input cache; only a lock around them compiles a graph once. */
export async function prepareSourcePluginUiArtifacts({ repoRoot, outputDir, plugins, pluginDirectories, resolveSourceImport, sourceImportConditions: conditions = SOURCE_PLUGIN_UI_IMPORT_CONDITIONS, artifactOutputDirs = {}, retainedArtifactOutputDirs = {}, artifactStoreDir, inputCacheDir, outputPath = join(outputDir, 'inventory.js'), retainedInventoryPath = outputPath, bundled }) {
  const retainedRows = pluginDirectories && artifactStoreDir && readBundledPluginUiInventoryRows(retainedInventoryPath);
  const updatedPackages = retainedRows && new Set(pluginDirectories.map(directory => `@happier-dev/plugins-${directory}`));
  if (retainedRows) plugins = plugins.filter(({ directory }) => updatedPackages.has(`@happier-dev/plugins-${directory}`));
  const artifactRoots = {};
  const pluginManifests = {};
  /** @type {Map<string, Awaited<ReturnType<typeof collectBundledPluginUiArtifactSources>>>} */
  const admittedPluginArtifacts = new Map();
  const outputDirs = { ...artifactOutputDirs };
  const compilationFailures = [];
  const retainedInventory = readBundledPluginUiArtifactsRetainedInventory(retainedInventoryPath, updatedPackages || undefined);
  const producerInventory = readBundledPluginUiArtifactsRetainedInventory(resolveBundledPluginUiArtifactsOutputPath(repoRoot), updatedPackages || undefined);
  const retainedRoots = retainedInventory.roots;
  const producerRoots = producerInventory.roots;
  const retainedRecords = new Map();
  for (const root of new Set([...retainedRoots.values(), ...producerRoots.values(), ...Object.values(artifactOutputDirs),
    ...plugins.map(({ directory }) => join(repoRoot, 'packages/plugins', directory, 'dist/happier-plugin-ui'))])) {
    retainedRecords.set(root, await readJsonIfExists(join(root, WORKSPACE_PACKAGE_BUILD_INPUT_RECORD)));
  }
  // A fresh revision has no local dist. Borrow a graph hint from the same
  // cache that supplies the bytes. The input owner checks membership and
  // content before reuse, and only the exact fingerprint selects artifacts.
  if (inputCacheDir) {
    for (const { directory } of plugins) {
      const localRoot = join(repoRoot, 'packages/plugins', directory, 'dist/happier-plugin-ui');
      if (retainedRecords.get(localRoot)?.sourceInputs) continue;
      const cache = join(inputCacheDir, directory);
      const entries = await readdir(cache).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
      if (entries.length) retainedRecords.set(localRoot,
        await readJsonIfExists(join(cache, entries[0], WORKSPACE_PACKAGE_BUILD_INPUT_RECORD)));
    }
  }
  for (const [directory, root] of Object.entries(retainedArtifactOutputDirs)) {
    const record = retainedRecords.get(root) ?? await readJsonIfExists(join(root, WORKSPACE_PACKAGE_BUILD_INPUT_RECORD));
    artifactRoots[directory] = root;
    pluginManifests[directory] = record?.manifest;
  }
  const retainedCompilerInputs = [...retainedRecords.values()].find(record => record?.compilerInputs)?.compilerInputs;
  const { compilerInputs, identity: compilerIdentity } = await readSourcePluginUiCompilerIdentity({ retainedCompilerInputs });
  const packages = await readWorkspacePackages(repoRoot);
  const buildOptions = await sourcePluginUiBuildOptions({ repoRoot, packages, resolveSourceImport,
    sourceImportConditions: conditions });
  const successfulInputs = new Map();
  // The inventory retains the admitted declaration even when compiler-reuse
  // metadata is absent. Prefer its original manifest when that metadata exists;
  // the inventory producer still revalidates the complete candidate below.
  const retainedInputs = new Map();
  for (const inventory of [producerInventory, retainedInventory]) {
    for (const declaration of inventory.declarations.values()) {
      const root = inventory.roots.get(declaration.pluginId);
      if (root && declaration.packageName && declaration.normalizedManifest?.id) {
        retainedInputs.set(declaration.packageName, { root, manifest: declaration.normalizedManifest });
      }
    }
    for (const root of new Set(inventory.roots.values())) {
      const record = await readJsonIfExists(join(root, WORKSPACE_PACKAGE_BUILD_INPUT_RECORD));
      if (record?.version === 2 && record.packageName && record.manifest?.id) {
        retainedInputs.set(record.packageName, { root, manifest: record.manifest });
      }
    }
  }
  await mkdir(outputDir, { recursive: true });
  const packageInputs = new Map();
  for (const { directory, manifest: suppliedManifest, loadManifest, uiArtifacts = true } of plugins) {
    let manifest;
    let candidates = [];
    const packageName = `@happier-dev/plugins-${directory}`;
    const projectRoot = join(repoRoot, 'packages/plugins', directory);
    const artifactOutputDir = artifactOutputDirs[directory] ?? join(outputDir, directory, 'happier-plugin-ui');
    try {
      manifest = loadManifest ? await loadManifest() : suppliedManifest;
      pluginManifests[directory] = manifest;
      if (!uiArtifacts) {
        if (!artifactStoreDir) outputDirs[directory] ??= artifactOutputDir;
        continue;
      }
      candidates = [...new Set([artifactOutputDir, retainedRoots.get(manifest.id),
        producerRoots.get(manifest.id), join(projectRoot, 'dist/happier-plugin-ui')].filter(Boolean))];
      // The inventory attests the full receiving declaration. Compile reuse
      // keys only the artifact selection and declaration bytes embedded in UI.
      const compilerManifest = JSON.parse(JSON.stringify(manifest));
      const packageJson = JSON.parse(await readFile(join(projectRoot, 'package.json'), 'utf8'));
      const { executable, hostedStatic } = discoverPluginUiArtifactsFromManifest(projectRoot, packageJson,
        compilerManifest, buildOptions.exportConditions);
      const localPath = path => relative(projectRoot, path).split(sep).join('/');
      const artifactInputs = [
        executable.map(({ artifactId, entryPath, requestedExports, collectionMigrationManifest }) => [
          artifactId, localPath(entryPath), requestedExports,
          collectionMigrationManifest && projectCollectionMigrationArtifactManifest(collectionMigrationManifest),
        ]),
        hostedStatic.map(({ artifactId, sourceRoot }) => [artifactId, localPath(sourceRoot)]),
      ];
      // When a host import becomes bundled again, its source must re-enter
      // the graph before computing this and subsequent fingerprints.
      const retainedInputs = candidates.map(root => retainedRecords.get(root))
        .find(record => record?.compilerInputs?.identity === compilerInputs.identity
          && protocolExternalsMatch(record.protocolExternals))?.sourceInputs;
      const files = await readSourcePluginUiBuildInputs({ repoDir: repoRoot, pluginDirectory: directory, packages, packageInputs,
        resolveSourceImport: buildOptions.resolveSourceImport, retainedInputs, inputOptions: conditions });
      const installedImports = await readSourcePluginUiInstalledImports({ pluginDirectory: directory, packageInputs });
      const sourceInputs = await readSourcePluginUiBuildInputRecord({ repoDir: repoRoot, files, installedImports,
        packages, packageInputs, inputOptions: conditions });
      const options = [artifactInputs, ...compilerIdentity, readSourcePluginUiInstalledIdentity({ repoDir: repoRoot, installedImports }), conditions, SOURCE_CONDITION, process.version, process.platform, process.arch];
      const inputFingerprint = await readSourcePluginUiInputIdentity({ sourceDir: repoRoot, files, options });
      const storeRoot = retainedRoots.get(manifest.id);
      if (artifactStoreDir && storeRoot && !inputCacheDir && !artifactOutputDirs[directory]
        && dirname(storeRoot) === resolve(artifactStoreDir, directory)) {
        const record = await readJsonIfExists(join(storeRoot, WORKSPACE_PACKAGE_BUILD_INPUT_RECORD));
        if (record?.version === 2 && record.fingerprint === inputFingerprint && protocolExternalsMatch(record.protocolExternals)) {
          // Metro holds the store's publication lock for the entire preparation.
          // Carry this check into publication only when no copying is involved.
          const admitted = await collectBundledPluginUiArtifactSources(repoRoot, [], { [directory]: storeRoot },
            { [directory]: manifest }, {}, artifactStoreDir, false, { retainedRootOnly: true });
          if (admitted.artifactRoots[directory] === storeRoot) {
            admittedPluginArtifacts.set(directory, admitted);
            artifactRoots[directory] = storeRoot;
            successfulInputs.set(directory, { options, inputFingerprint, sourceInputs,
              protocolExternals: record.protocolExternals, reusedRoot: storeRoot });
            continue;
          }
        }
      }
      const cacheRoot = inputCacheDir && join(inputCacheDir, directory, inputFingerprint);
      if (cacheRoot) candidates.unshift(cacheRoot);
      let retainedProtocolExternals;
      for (const root of candidates) {
        const record = await readJsonIfExists(join(root, WORKSPACE_PACKAGE_BUILD_INPUT_RECORD));
        if (record?.version !== 2 || record.fingerprint !== inputFingerprint || !protocolExternalsMatch(record.protocolExternals)) continue;
        const retained = await collectBundledPluginUiArtifactSources(repoRoot, [], { [directory]: root }, { [directory]: manifest });
        if (retained.pluginFailures.length > 0) continue;
        artifactRoots[directory] = root;
        if (root === cacheRoot) await utimes(root, new Date(), new Date());
        retainedProtocolExternals = record.protocolExternals;
        break;
      }
      if (artifactRoots[directory]) {
        successfulInputs.set(directory, { options, inputFingerprint, sourceInputs,
          protocolExternals: retainedProtocolExternals, reusedRoot: artifactRoots[directory] });
        continue;
      }
      const manifestPath = join(outputDir, `${directory}.json`);
      await writeJsonAtomic(manifestPath, compilerManifest);
      const protocolExternals = new Map();
      const { artifactsRoot } = await buildUniversalPluginUiArtifacts(projectRoot, manifestPath, {
        ...buildOptions, outputDir: artifactOutputDir,
        observeProtocolExternal: (specifier, external) => protocolExternals.set(specifier, external),
      });
      artifactRoots[directory] = artifactsRoot;
      successfulInputs.set(directory, { options, inputFingerprint, sourceInputs,
        protocolExternals: [...protocolExternals].sort(([left], [right]) => left.localeCompare(right)) });
    } catch (error) {
      const retained = retainedInputs.get(packageName);
      if (retained) {
        // Retained bytes keep the declaration they were compiled against,
        // including when a valid new manifest has an uncompilable UI.
        manifest = retained.manifest;
        pluginManifests[directory] = manifest;
        candidates = [retained.root];
      }
      compilationFailures.push(createBundledPluginPublicationFailure({ repoRoot,
        packageName, pluginId: manifest?.id,
        code: 'plugin_ui_artifact_invalid', error }));
      // The compiler leaves prior publications intact. The inventory owner
      // selects only a candidate whose manifest and complete graph validate.
      artifactRoots[directory] = candidates;
      // Finite runtime construction collects these roots even when UI is
      // unavailable, including the consumer-owned root it named for this
      // plugin. Absence of a manifest keeps artifact admission closed.
      await mkdir(artifactOutputDir, { recursive: true });
      if (artifactOutputDirs[directory]) await mkdir(artifactOutputDirs[directory], { recursive: true });
    }
  }
  const result = await generateBundledPluginUiArtifacts({
    repoRoot, outputPath, artifactRoots, artifactOutputDirs: outputDirs, artifactStoreDir,
    pluginManifests, compilationFailures, admittedPluginArtifacts, publicationMode: 'source',
    retainedArtifactDirectories: new Set(Object.keys(retainedArtifactOutputDirs)), retainedRows, updatedPackages, bundled,
  });
  const publicationPackageInputs = new Map();
  const reusedInputRecords = [];
  for (const [directory, input] of successfulInputs) {
    if (result.pluginFailures.some((failure) => failure.packageName === `@happier-dev/plugins-${directory}`)) continue;
    const root = result.artifactRoots[directory] ?? artifactOutputDirs[directory] ?? artifactRoots[directory];
    // Borrowed producer roots stay read-only. Consumer-owned graphs can retain
    // their admitted manifest even when identical bytes were reused.
    if (input.reusedRoot && resolve(root) === input.reusedRoot && !artifactStoreDir && !artifactOutputDirs[directory]) continue;
    // The runtime always needs the adopted graph's declaration. An edit during
    // compilation only prevents this publication from certifying input reuse.
    const files = await readSourcePluginUiBuildInputs({ repoDir: repoRoot, pluginDirectory: directory, packages,
      packageInputs: publicationPackageInputs, resolveSourceImport: buildOptions.resolveSourceImport,
      retainedInputs: input.sourceInputs, inputOptions: conditions });
    const reusable = await readSourcePluginUiInputIdentity({ sourceDir: repoRoot, files, options: input.options }) === input.inputFingerprint;
    const recordPath = join(root, WORKSPACE_PACKAGE_BUILD_INPUT_RECORD);
    const record = await readJsonIfExists(recordPath);
    const manifestDigest = await attestBuildInputRecordManifest(pluginManifests[directory]);
    const buildRecord = { version: 2, packageName: `@happier-dev/plugins-${directory}`,
      manifest: pluginManifests[directory], ...(manifestDigest ? { manifestDigest } : {}),
      ...(reusable ? { fingerprint: input.inputFingerprint, sourceInputs: input.sourceInputs, compilerInputs,
        protocolExternals: input.protocolExternals } : {}) };
    if (!(reusable && record?.version === 2 && record.fingerprint === input.inputFingerprint && record.manifest && record.packageName
      && record.sourceInputs?.identity === input.sourceInputs.identity && record.compilerInputs?.identity === compilerInputs.identity
      && record.manifestDigest === manifestDigest
      && JSON.stringify(record.protocolExternals) === JSON.stringify(input.protocolExternals))) {
      writeJsonAtomicSync(recordPath, buildRecord);
    }
    if (reusable && input.reusedRoot) reusedInputRecords.push(recordPath);
    const cacheRoot = inputCacheDir && join(inputCacheDir, directory, input.inputFingerprint);
    if (reusable && cacheRoot && input.reusedRoot !== cacheRoot) {
      await retainSourcePluginUiInputGraph({ repoRoot, directory, manifest: pluginManifests[directory],
        root, cacheRoot, record: buildRecord });
    }
  }
  for (const diagnostic of result.diagnostics) {
    const unavailable = result.pluginFailures.some((failure) => failure.pluginId === diagnostic.pluginId);
    console.error(`[plugin:${diagnostic.pluginId}] ${diagnostic.code}: ${diagnostic.message} (${unavailable ? 'UI unavailable' : 'serving last-green UI; stale'})`);
  }
  const reused = [...successfulInputs.values()].filter(input => input.reusedRoot).length;
  console.error(`[source-ui] phase=plugin-ui-input-reuse visited=${plugins.length} compiled=${successfulInputs.size - reused} reused=${reused} failed=${compilationFailures.length}`);
  return { ...result, reusedInputRecords };
}

// Native construction invokes this same compiler/inventory owner as source QA,
// with package-local outputs. Only build tooling uses the source preload.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const options = JSON.parse(input);
  await prepareSourcePluginUiArtifacts(options);
}
