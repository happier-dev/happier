import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { listBundledPluginUiArtifactExports, PLUGIN_UI_PACKAGED_RESOURCES_DIRECTORY } from '../../../packages/cli-common/packageBuildOutputTargets.mjs';
import {
  projectBundledPluginUiDeclaration, projectBundledPluginUiTargetDeclarations, projectBundledPluginUiFirstPaintDeclaration,
} from '../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs';
import { PLUGIN_PACKAGE_PREFIX, pluginPackageNameToPackageId, readBundledPluginPackageNames } from '../../cli/scripts/build-owned/bundledPluginMembership.ts';
import { SUPPORTED_LANGUAGE_CODES as DEFAULT_SUPPORTED_LANGUAGE_CODES } from '../sources/text/_all.ts';
import { readBundledPluginUiDeclarationSource, renderBundledPluginUiDeclarationSource } from './bundledPluginUiDeclarationSource.mjs';
import { nativeBundledPluginUiInventoryPath } from './bundledPluginUiInventoryPaths.cjs';
import { resolveBrandMarkOpticalScale } from './brandMarkOpticalScale.mjs';
import { reapHistoricalTempRoots } from '../../stack/scripts/utils/dev_targets/historical_temp_roots.mjs';
import { observePidLiveness } from '../../stack/scripts/utils/proc/pids.mjs';

import {
  createBundledPluginPublicationFailure,
  readBundledPluginPublicationFailures,
  writeBundledPluginPublicationFailures,
} from '../../../scripts/workspaces/bundledPluginPublicationFailure.mjs';

const uiDir = dirname(dirname(fileURLToPath(import.meta.url)));
const GENERATED_OUTPUT_RELATIVE_PATH = join(
  'apps',
  'ui',
  'sources',
  'sync',
  'domains',
  'plugins',
  'availability',
  'generatedBundledPluginUiArtifacts.js',
);

// This producer emits static JSON-quoted requires. Describe exactly that graph
// without executing an inventory; workspace startup owns file admission.
const INVENTORY_REQUIRE = /^(const BUNDLED_PLUGIN_UI_APP_ASSET_\d+ = (?:\(\) => )?)require\(("(?:[^"\\]|\\.)*")\);$/gm;
const INVENTORY_DECLARATION_IMPORT = /import\(("(?:[^"\\]|\\.)*")\)/g;
const INVENTORY_DECLARATION_ASSET = /^(const BUNDLED_PLUGIN_UI_APP_DECLARATION_ASSET_\d+ = (?:\(\) => )?)require\(("(?:[^"\\]|\\.)*")\);$/gm;
function readBundledPluginUiArtifactsInventory(inventoryPath, source) {
  try {
    source ??= readFileSync(inventoryPath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
    throw error;
  }
  if (!source.includes('export const BUNDLED_PLUGIN_UI_APP_ARTIFACTS')) return null;
  const references = [...source.matchAll(INVENTORY_REQUIRE)];
  if (references.length !== [...source.matchAll(/^const BUNDLED_PLUGIN_UI_APP_ASSET_\d+ = /gm)].length) return null;
  const require = createRequire(inventoryPath);
  const paths = [inventoryPath];
  try {
    for (const [, , encoded] of references) {
      const specifier = JSON.parse(encoded);
      paths.push(isAbsolute(specifier) ? specifier : require.resolve(specifier));
    }
  } catch {
    return null;
  }
  const declarationSpecifiers = [
    ...[...source.matchAll(INVENTORY_DECLARATION_IMPORT)].map(([, encoded]) => encoded),
    ...[...source.matchAll(INVENTORY_DECLARATION_ASSET)].map(([, , encoded]) => encoded),
  ];
  const declarationPaths = declarationSpecifiers.map(encoded => {
    const specifier = JSON.parse(encoded);
    return isAbsolute(specifier) ? specifier : resolve(dirname(inventoryPath), specifier);
  });
  // Empty compiler graphs have no asset row from which to recover their root.
  // Keep those existing reuse records reachable without adding runtime imports.
  const rootRecord = source.match(/^\/\/ BUNDLED_PLUGIN_UI_ARTIFACT_ROOTS = (.+);$/m);
  let artifactRoots = {};
  try {
    if (rootRecord) artifactRoots = Object.fromEntries(Object.entries(JSON.parse(rootRecord[1]))
      .filter(([, root]) => typeof root === 'string' && isAbsolute(root)));
  } catch { /* Optional compiler reuse metadata does not decide byte availability. */ }
  return { source, artifactRoots, references: paths.slice(1), declarationPaths, paths: Array.from(new Set([...paths, ...declarationPaths])) };
}

export function resolveBundledPluginUiArtifactsInputPaths(inventoryPath) {
  const browser = readBundledPluginUiArtifactsInventory(inventoryPath);
  if (!browser) return null;
  const native = readBundledPluginUiArtifactsInventory(nativeBundledPluginUiInventoryPath(inventoryPath));
  return [...new Set([...browser.paths, ...(native?.paths ?? [])])];
}

/** Inventories own retained graph membership; the serving lifecycle owns when
 * older browser/native URLs retire. A missing lifecycle observation retains
 * every served graph. Modern excluded stages were never published to clients.
 * Deletion, historical age and process/identity rechecks stay with Stack's reaper.
 */
export async function reapBundledPluginUiArtifactStore({ artifactStoreDir, inventoryPaths = [],
  procRoot = '/proc', dryRun = false, stagingOnly = false, minimumAgeMs, retainCandidate = () => true }) {
  const result = { reclaimedBytes: 0, reclaimedRoots: 0, retainedRoots: 0,
    observationUnavailable: null, reclaimableBytes: 0, reclaimableRoots: 0 };
  if (typeof process.getuid !== 'function') {
    result.observationUnavailable = 'Plugin UI retention requires process ownership observations';
    return result;
  }
  const store = resolve(artifactStoreDir);
  const inventories = [...new Set(inventoryPaths.flatMap(path => {
    const browserPath = resolve(path);
    const nativePath = nativeBundledPluginUiInventoryPath(browserPath);
    return existsSync(nativePath) ? [browserPath, nativePath] : [browserPath];
  }))];
  const isStage = name => name.startsWith('.happier-plugin-ui-stage-');
  const contains = (directory, path) => path === directory || path.startsWith(`${directory}${sep}`);
  let referenceSnapshot = null;
  const readReferences = () => {
    try {
      if (inventories.length === 0) throw new Error('Plugin UI retained inventory is unavailable');
      // Inventories are atomically published. Recheck their identity at the
      // final candidate boundary, resolving the full graph only on publication.
      const signature = inventories.map(path => {
        const info = statSync(path);
        return [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':');
      }).join(';');
      if (referenceSnapshot?.signature === signature) return referenceSnapshot.references;
      const references = inventories.flatMap(path => {
        const inventory = readBundledPluginUiArtifactsInventory(path);
        if (!inventory) throw new Error(`Plugin UI retained inventory is unavailable: ${path}`);
        return [...inventory.references, ...inventory.declarationPaths, ...Object.values(inventory.artifactRoots)]
          .map(path => realpathSync(path));
      });
      referenceSnapshot = { signature, references };
      return references;
    } catch (error) {
      result.observationUnavailable ??= error.message;
      return null;
    }
  };
  const retainedReferences = stagingOnly ? null : readReferences();
  const keep = (directory, currentReferences) => {
    const stage = isStage(basename(directory));
    const stagePid = stage && /^\.happier-plugin-ui-stage-(\d+)-/.exec(basename(directory))?.[1];
    if (stagePid && observePidLiveness(stagePid).status !== 'dead') return true;
    // Retention follows reference (owner ruling 2026-11-15): a live Metro bound
    // to an inventory serves that inventory's graphs, which the recheck below
    // retains; the binding alone no longer pins every graph it ever served.
    if (!stage && retainCandidate(directory, currentReferences) !== false) return true;
    // Recheck the producer's current and last-green selections immediately
    // before the canonical reaper removes an otherwise retired candidate.
    const references = readReferences();
    return references === null ? !stage : references.some(path => contains(directory, path));
  };
  const children = parent => {
    try {
      if (!lstatSync(parent).isDirectory()) throw new Error('Plugin UI retention parent is not a directory');
      return readdirSync(parent, { withFileTypes: true }).filter(entry => entry.isDirectory());
    } catch (error) {
      if (error.code !== 'ENOENT') result.observationUnavailable ??= error.message;
      return [];
    }
  };
  const sweep = async (parent, names) => {
    const candidates = names.filter(name => {
      if (isStage(name)) return true;
      const directory = join(parent, name);
      let canonicalDirectory;
      try { canonicalDirectory = realpathSync(directory); }
      catch (error) {
        result.observationUnavailable ??= error.message;
        result.retainedRoots++;
        return false;
      }
      if (retainedReferences === null || retainedReferences.some(path => contains(canonicalDirectory, path))
        || retainCandidate(directory) !== false) { result.retainedRoots++; return false; }
      return true;
    });
    if (candidates.length === 0) return;
    const swept = await reapHistoricalTempRoots(parent, procRoot, { candidateNames: candidates, minimumAgeMs, dryRun, retainCandidate: keep });
    for (const key of ['reclaimedBytes', 'reclaimedRoots', 'retainedRoots', 'reclaimableBytes', 'reclaimableRoots']) result[key] += swept[key];
    result.observationUnavailable ??= swept.observationUnavailable;
    return swept.observationUnavailable === null;
  };
  // Earlier source preparation published directly from preparation-XXXXXX.
  // These are served graphs, unlike the current excluded compiler stages.
  const parent = dirname(store);
  if (await sweep(parent, children(parent).filter(entry => isStage(entry.name)
    || (!stagingOnly && /^preparation-[A-Za-z0-9]{6}$/u.test(entry.name))).map(entry => entry.name)) === false) return result;
  if (stagingOnly) return result;
  const entries = children(store);
  if (await sweep(store, entries.filter(entry => isStage(entry.name)).map(entry => entry.name)) === false) return result;
  for (const entry of entries.filter(entry => !isStage(entry.name))) {
    const pluginRoot = join(store, entry.name);
    if (await sweep(pluginRoot, children(pluginRoot).filter(child => isStage(child.name)
      || /^[a-f0-9]{64}$/u.test(child.name)).map(child => child.name)) === false) return result;
  }
  return result;
}

/** Recover roots from this producer's static rows without evaluating UI code.
 * These are candidates only; publication revalidates their entire byte graph. */
export function resolveBundledPluginUiArtifactsRetainedRoots(inventoryPath) {
  return readBundledPluginUiArtifactsRetainedInventory(inventoryPath).roots;
}

/** Recover the producer's admitted declarations with their candidate roots.
 * Compiler reuse metadata is optional; it does not own last-green availability. */
export function readBundledPluginUiArtifactsRetainedInventory(inventoryPath, packageNames) {
  const retained = readBundledPluginUiArtifactsInventory(inventoryPath);
  const roots = new Map();
  const declarations = new Map();
  if (!retained) return { roots, declarations };
  for (const [pluginId, root] of Object.entries(retained.artifactRoots)) roots.set(pluginId, root);
  const retainRoot = (pluginId, relativePath, assetIndex) => {
    const path = retained.references[Number(assetIndex)];
    if (!path) return;
    const segments = relativePath.split('/');
    const root = resolve(dirname(path), ...segments.slice(1).map(() => '..'));
    if (resolve(root, ...segments) === path) roots.set(pluginId, root);
  };
  const rows = /pluginId: ("(?:[^"\\]|\\.)*"),[\s\S]*?files: Object.freeze\(\[\s*Object.freeze\(\{\s*relativePath: ("(?:[^"\\]|\\.)*"),\s*(?:asset: BUNDLED_PLUGIN_UI_APP_ASSET_(\d+)|get asset\(\) \{ return (?:readLazyAsset\()?BUNDLED_PLUGIN_UI_APP_ASSET_(\d+)(?:\)\(\)|\(\)|\)); \}),/g;
  for (const [, pluginId, relativePath, eagerAssetIndex, lazyAssetIndex] of retained.source.matchAll(rows)) {
    retainRoot(JSON.parse(pluginId), JSON.parse(relativePath), eagerAssetIndex ?? lazyAssetIndex);
  }
  for (const [, json] of retained.source.matchAll(/^const BUNDLED_PLUGIN_UI_APP_DECLARATION_\d+ = (.+);$/gm)) {
    try {
      const declaration = JSON.parse(json);
      declarations.set(declaration.pluginId, declaration);
    } catch { return { roots, declarations }; }
  }
  const selectedDeclarations = packageNames && new Set([...retained.source.matchAll(inventoryDeclaration)]
    .filter(([, , json]) => packageNames.has(JSON.parse(json).packageName))
    .map(([, index]) => index));
  const declarationPaths = selectedDeclarations ? [...retained.source.matchAll(INVENTORY_DECLARATION_ASSET)]
    .flatMap(([binding], index) => selectedDeclarations.has(binding.match(/ASSET_(\d+)/)[1]) ? [retained.declarationPaths[index]] : [])
    : retained.declarationPaths;
  for (const path of declarationPaths) {
    try {
      const source = readFileSync(path, 'utf8');
      const declaration = readBundledPluginUiDeclarationSource(source);
      declarations.set(declaration.pluginId, declaration);
    } catch { return { roots, declarations }; }
  }
  const resources = /^  Object.freeze\(\{\n    pluginId: ("(?:[^"\\]|\\.)*"),\n    resourceId: ("(?:[^"\\]|\\.)*"),\n    releaseVersion: [^\n]+\n    digest: [^\n]+\n    (?:asset: BUNDLED_PLUGIN_UI_APP_ASSET_(\d+)|get asset\(\) \{ return (?:readLazyAsset\()?BUNDLED_PLUGIN_UI_APP_ASSET_(\d+)(?:\)\(\)|\(\)|\)); \}),/gm;
  for (const [, encodedPluginId, encodedResourceId, eagerAssetIndex, lazyAssetIndex] of retained.source.matchAll(resources)) {
    const assetIndex = eagerAssetIndex ?? lazyAssetIndex;
    const pluginId = JSON.parse(encodedPluginId);
    const resourceId = JSON.parse(encodedResourceId);
    const resource = declarations.get(pluginId)?.normalizedManifest?.contributes?.resources?.find(entry => entry.id === resourceId);
    if (resource?.path) retainRoot(pluginId, `${PLUGIN_UI_PACKAGED_RESOURCES_DIRECTORY}/${resource.path}.bundle`, assetIndex);
  }
  if (packageNames) {
    for (const [id, declaration] of declarations) if (!packageNames.has(declaration.packageName)) declarations.delete(id);
    for (const id of roots.keys()) if (!declarations.has(id)) roots.delete(id);
  }
  return { roots, declarations };
}

/** Seed the existing consumer inventory from producer-owned retained bytes.
 * Absolute references preserve the artifact graph across inventory locations;
 * the normal compiler can later replace this same file atomically for Metro.
 */
export async function retainBundledPluginUiArtifactsInventory({ inventoryPath, outputPath }) {
  const full = readBundledPluginUiArtifactsInventory(inventoryPath);
  if (!full) return false;
  const nativePath = nativeBundledPluginUiInventoryPath(inventoryPath);
  const native = existsSync(nativePath) ? readBundledPluginUiArtifactsInventory(nativePath) : full;
  if (!native) return false;
  await relocateBundledPluginUiInventory({ retained: native,
    inventoryPath: native === full ? inventoryPath : nativePath, outputPath: nativeBundledPluginUiInventoryPath(outputPath) });
  await relocateBundledPluginUiInventory({ retained: full, inventoryPath, outputPath });
  return true;
}

async function relocateBundledPluginUiInventory({ retained, inventoryPath, outputPath }) {
  let index = 0;
  let declarationIndex = 0;
  const output = retained.source.replace(INVENTORY_REQUIRE, (_match, prefix) => `${prefix}require(${JSON.stringify(retained.references[index++])});`)
    .replace(INVENTORY_DECLARATION_IMPORT, () => `import(${JSON.stringify(retained.declarationPaths[declarationIndex++])})`)
    .replace(INVENTORY_DECLARATION_ASSET, (_match, prefix, encoded) => {
      const specifier = JSON.parse(encoded);
      const path = isAbsolute(specifier) ? specifier : resolve(dirname(inventoryPath), specifier);
      return `${prefix}require(${JSON.stringify(path)});`;
    });
  await mkdir(dirname(outputPath), { recursive: true });
  // An App that is still open uses the files of the inventory it loaded. They start to age now, not when they were made.
  const now = new Date();
  const roots = inventory => new Set((inventory?.paths ?? []).map(path => /^.*[\\/][a-f0-9]{64}(?=[\\/])/u.exec(path)?.[0]).filter(Boolean));
  const kept = roots(retained);
  await Promise.all([...roots(readBundledPluginUiArtifactsInventory(outputPath))].filter(root => !kept.has(root))
    .map(root => utimes(root, now, now).catch(error => { if (error.code !== 'ENOENT') throw error; })));
  const temporaryPath = `${outputPath}.tmp.${process.pid}`;
  await writeFile(temporaryPath, output, 'utf8');
  await rename(temporaryPath, outputPath);
}

function parseJson(bytes, path) {
  try {
    return JSON.parse(bytes);
  } catch (error) {
    throw new Error(`Invalid JSON at '${path}': ${error instanceof Error ? error.message : String(error)}`);
  }
}

function readRequiredString(record, key, label) {
  const value = record?.[key];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${label} must declare a non-empty '${key}'`);
  }
  return value.trim();
}

function assertArtifactPath(artifactsRoot, relativePath, packageName) {
  const absolutePath = resolve(artifactsRoot, ...relativePath.split('/'));
  const rootPrefix = artifactsRoot.endsWith(sep) ? artifactsRoot : `${artifactsRoot}${sep}`;
  if (!absolutePath.startsWith(rootPrefix)) {
    throw new Error(
      `Bundled Plugin UI artifact path escapes its artifact root for '${packageName}': '${relativePath}'`,
    );
  }
  return absolutePath;
}

async function materializeArtifactGraph(destination, files, reuseContent) {
  const outputs = files.map(file => ({ ...file, path: assertArtifactPath(destination, file.relativePath, destination) }));
  for (const file of outputs) {
    // A reused graph republishes nothing: identical bytes keep their inode and
    // mtime for package admission, Metro and reload captures.
    const existing = await readFile(file.path).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
    if (existing?.equals(file.bytes)) continue;
    if (reuseContent) {
      let missingRoot;
      for (let directory = dirname(file.path);; directory = dirname(directory)) {
        const info = await lstat(directory).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
        if (info) break;
        missingRoot = directory;
      }
      if (missingRoot) {
        // Publish complete new subtrees so a watcher can enumerate their
        // children as soon as it observes the final directory.
        const stage = await mkdtemp(join(dirname(missingRoot), `.happier-plugin-ui-stage-${process.pid}-`));
        try {
          for (const output of outputs.filter(output => output.path.startsWith(`${missingRoot}${sep}`))) {
            const stagedPath = join(stage, relative(missingRoot, output.path));
            await mkdir(dirname(stagedPath), { recursive: true });
            await writeFile(stagedPath, output.bytes);
          }
          await rename(stage, missingRoot);
        } finally { await rm(stage, { recursive: true, force: true }); }
        continue;
      }
    }
    await mkdir(dirname(file.path), { recursive: true });
    const temporary = `${file.path}.tmp.${process.pid}`;
    await writeFile(temporary, file.bytes);
    await rename(temporary, file.path);
  }
}

function bundledDataAssetPath(store, directory, digest, relativePath) {
  return resolve(store, directory, digest.slice('sha256:'.length), relativePath);
}

function artifactCoordinate({ pluginId, artifactId, tier, packageVersion }) {
  return [pluginId, artifactId, tier, packageVersion].join('\u001f');
}

export async function collectBundledPluginUiArtifactSources(repoRoot, initialPluginFailures = [], artifactRoots, pluginManifests = {}, artifactOutputDirs = {}, artifactStoreDir, writePackagedResources = false, {
  retainedRootOnly = false, admittedPluginArtifacts, retainedArtifactDirectories, dataAssetStore, bundled = true,
} = {}) {
  const {
    PluginUiArtifactsManifestV2Schema,
    computePluginUiArtifactFileSetSha256DigestV1,
    computePluginUiArtifactSha256DigestV1,
  } = await import('@happier-dev/protocol/plugins/ui');
  const uiPackageJsonPath = resolve(repoRoot, 'apps', 'ui', 'package.json');
  const uiPackageJson = parseJson(await readFile(uiPackageJsonPath, 'utf8'), uiPackageJsonPath);
  const uiDependencies = uiPackageJson?.dependencies && typeof uiPackageJson.dependencies === 'object'
    ? uiPackageJson.dependencies
    : {};
  const pluginsRoot = resolve(repoRoot, 'packages', 'plugins');
  const pluginDirectories = artifactRoots ? [...new Set([...Object.keys(artifactRoots), ...Object.keys(pluginManifests)])].sort()
    : readBundledPluginPackageNames(repoRoot, { requireManifestSource: false }).map(pluginPackageNameToPackageId);
  const sources = [];
  const packagedResources = [];
  const declarations = new Map();
  const publishedArtifactRoots = {};
  const compilerRoots = {};
  const pluginFailures = [...initialPluginFailures];
  const excludedPackageNames = new Set(initialPluginFailures.map((failure) => failure.packageName));
  const coordinateOwners = new Map();
  const assertUnambiguousSources = pluginSources => {
    for (const source of pluginSources) {
      const previousOwner = coordinateOwners.get(artifactCoordinate(source));
      if (previousOwner) {
        const { pluginId, artifactId, tier, packageVersion, packageName } = source;
        throw new Error(
          `Ambiguous bundled Plugin UI app artifact '${pluginId}/${artifactId}/${tier}/${packageVersion}' from '${previousOwner}' and '${packageName}'`,
        );
      }
    }
  };
  const addSources = pluginSources => {
    for (const source of pluginSources) {
      coordinateOwners.set(artifactCoordinate(source), source.packageName);
      sources.push(source);
    }
  };

  const defaultSupportedLocalePath = fileURLToPath(new URL('../sources/text/_all.ts', import.meta.url));
  const repoSupportedLocalePath = resolve(repoRoot, 'apps/ui/sources/text/_all.ts');
  const supportedLanguageCodes = repoSupportedLocalePath === defaultSupportedLocalePath || !existsSync(repoSupportedLocalePath)
    ? DEFAULT_SUPPORTED_LANGUAGE_CODES
    : (await import(pathToFileURL(repoSupportedLocalePath).href)).SUPPORTED_LANGUAGE_CODES;
  const supportedLocales = new Set(supportedLanguageCodes);

  for (const pluginDirectory of pluginDirectories) {
    const candidatePackageName = `${PLUGIN_PACKAGE_PREFIX}${pluginDirectory}`;
    if (excludedPackageNames.has(candidatePackageName)) continue;
    const packageRoot = resolve(pluginsRoot, pluginDirectory);
    const candidateRoots = artifactRoots
      ? (Object.hasOwn(artifactRoots, pluginDirectory)
        ? [...new Set([artifactRoots[pluginDirectory]].flat().filter(Boolean).map((root) => resolve(root)))]
        : [undefined])
      : [resolve(packageRoot, 'dist', 'happier-plugin-ui')];
    // Source preparation owns manifest/last-good selection. An explicit empty
    // candidate set means it could not select one; absent roots also cover
    // valid daemon-only declarations that need no UI compilation.
    if (candidateRoots.length === 0) continue;
    const admitted = admittedPluginArtifacts?.get(pluginDirectory);
    if (admitted && candidateRoots.length === 1 && admitted.artifactRoots[pluginDirectory] === candidateRoots[0]) {
      for (const declaration of admitted.declarations) declarations.set(declaration.pluginId, declaration);
      try {
        assertUnambiguousSources(admitted.sources);
        addSources(admitted.sources);
        packagedResources.push(...admitted.packagedResources);
        publishedArtifactRoots[pluginDirectory] = candidateRoots[0];
        Object.assign(compilerRoots, admitted.compilerRoots);
      } catch (error) {
        pluginFailures.push(createBundledPluginPublicationFailure({ repoRoot, packageName: candidatePackageName,
          pluginId: pluginManifests[pluginDirectory]?.id, code: 'plugin_ui_artifact_invalid', error }));
      }
      continue;
    }
    const packageJsonPath = resolve(packageRoot, 'package.json');
    const pluginManifestPath = resolve(packageRoot, '.happier-plugin', 'plugin.json');
    let packageJson;
    let pluginManifest;
    let packageName;
    let packageVersion;
    let browserOnlyArtifacts;
    let pluginId = pluginManifests[pluginDirectory]?.id ?? `happier.${pluginDirectory}`;
    try {
      packageJson = parseJson(await readFile(packageJsonPath, 'utf8'), packageJsonPath);
      packageName = readRequiredString(packageJson, 'name', packageJsonPath);
      packageVersion = readRequiredString(packageJson, 'version', packageJsonPath);
      const declaredBrowserOnlyArtifacts = packageJson.happierPluginUi?.browserOnlyArtifacts ?? [];
      if (!Array.isArray(declaredBrowserOnlyArtifacts) || declaredBrowserOnlyArtifacts.some(id => typeof id !== 'string')) {
        throw new Error(`Invalid happierPluginUi.browserOnlyArtifacts in ${packageJsonPath}`);
      }
      browserOnlyArtifacts = new Set(declaredBrowserOnlyArtifacts);
      if (!packageName.startsWith(PLUGIN_PACKAGE_PREFIX)) {
        throw new Error(`Bundled Plugin UI package '${packageName}' must use the '${PLUGIN_PACKAGE_PREFIX}' prefix`);
      }
      pluginManifest = pluginManifests[pluginDirectory] ?? await readFile(pluginManifestPath, 'utf8')
        .then(bytes => parseJson(bytes, pluginManifestPath))
        .catch(error => { if (error.code !== 'ENOENT') throw error; return undefined; });
      if (pluginManifest) {
        pluginId = readRequiredString(pluginManifest, 'id', pluginManifestPath);
      }
    } catch (error) {
      pluginFailures.push(createBundledPluginPublicationFailure({ repoRoot, packageName: candidatePackageName,
        pluginId, code: 'plugin_ui_artifact_invalid', error }));
      continue;
    }
    for (const [candidateIndex, artifactsRoot] of candidateRoots.entries()) {
    try {
    let rawArtifactManifest;
    let artifactManifestBytes;
    let artifactManifestError;
    if (artifactsRoot) {
      const artifactsManifestPath = resolve(artifactsRoot, 'ui-artifacts.json');
      try {
        artifactManifestBytes = await readFile(artifactsManifestPath);
        rawArtifactManifest = parseJson(artifactManifestBytes.toString('utf8'), artifactsManifestPath);
      } catch (error) {
        artifactManifestError = error;
      }
    }
    const parsedManifest = rawArtifactManifest === undefined ? undefined : PluginUiArtifactsManifestV2Schema.safeParse(rawArtifactManifest);
    // Select compiler facts before projecting. Failed metadata candidates must
    // not erase an earlier graph declaration; only final unresolved metadata
    // needs an empty-graph declaration when none has been produced yet.
    if (parsedManifest?.success || !artifactsRoot
      || (candidateIndex === candidateRoots.length - 1 && !declarations.has(pluginId))) {
      const declaration = await projectBundledPluginUiDeclaration({ packageName, packageVersion,
        manifest: pluginManifest, artifactGraphs: parsedManifest?.success ? parsedManifest.data.entries : [] });
      declarations.set(declaration.pluginId, declaration);
    }
    if (artifactManifestError) {
      if (artifactManifestError.code === 'ENOENT') {
        const bundleExports = listBundledPluginUiArtifactExports(packageJson);
        if (bundleExports.length > 0 || artifactRoots) {
          pluginId = readRequiredString(pluginManifest, 'id', pluginManifestPath);
          throw new Error(
            `Bundled Plugin UI artifact manifest is missing for '${pluginId}' with declared UI artifact exports: ${bundleExports.join(', ')}`,
          );
        }
      } else {
        throw artifactManifestError;
      }
    }

    pluginId = readRequiredString(pluginManifest, 'id', pluginManifestPath);
    if (rawArtifactManifest !== undefined && !parsedManifest?.success) {
      throw new Error(`Invalid bundled Plugin UI artifact manifest for '${packageName}'`);
    }
    const entries = parsedManifest?.success ? parsedManifest.data.entries : [];
    // App dependency membership applies to executable UI graphs. Daemon-only
    // packages may emit empty manifests and still contribute packaged brands.
    if (!artifactRoots && entries.length > 0 && uiDependencies[packageName] !== packageVersion) {
      throw new Error(
        `apps/ui must depend on bundled Plugin UI package '${packageName}' at '${packageVersion}'`,
      );
    }

    let destination = artifactOutputDirs[pluginDirectory] && resolve(artifactOutputDirs[pluginDirectory]);
    const pluginSources = [];
    const pluginFiles = [];
    const pluginResources = [];
    const resourceFiles = new Map();
    const declaration = declarations.get(pluginId);
    const supportedTranslationResourceIds = new Set(
      (declaration?.normalizedManifest?.contributes.ui?.translations ?? [])
        .filter(entry => typeof entry?.resourceId === 'string' && supportedLocales.has(entry.locale))
        .map(entry => entry.resourceId),
    );
    for (const resource of declaration?.normalizedManifest?.contributes.resources ?? []) {
      if (resource.source === 'dynamic' || resource.kind !== 'asset' || resource.contentType !== 'application/json') continue;
      const relativePath = `${PLUGIN_UI_PACKAGED_RESOURCES_DIRECTORY}/${resource.path}.bundle`;
      let file = resourceFiles.get(relativePath);
      if (!file) {
        const path = assertArtifactPath(packageRoot, resource.path, packageName);
        try {
          if (!(await lstat(path)).isFile()) throw new Error('not a regular file');
          const realRoot = await realpath(packageRoot);
          const realPath = await realpath(path);
          assertArtifactPath(realRoot, relative(realRoot, realPath).split(sep).join('/'), packageName);
          file = { relativePath, bytes: new Uint8Array(await readFile(path)) };
        } catch (error) {
          throw new Error(`Invalid packaged Resource file for '${packageName}': '${resource.path}' (${String(error)})`);
        }
        if (supportedTranslationResourceIds.has(resource.id)) continue;
        resourceFiles.set(relativePath, file);
      } else if (supportedTranslationResourceIds.has(resource.id)) {
        continue;
      }
      pluginResources.push({ pluginId, resourceId: resource.id, releaseVersion: packageVersion,
        digest: computePluginUiArtifactSha256DigestV1(file.bytes), relativePath });
    }
    if (!artifactsRoot && pluginResources.length === 0) break;
    for (const entry of entries) {
      const source = { packageName, packageVersion, pluginId, artifactId: entry.artifactId,
        tier: entry.tier, digest: entry.digest, artifactGraph: entry,
        browserOnly: entry.tier === 'hostedWeb' && browserOnlyArtifacts.has(entry.artifactId) };
      if (retainedArtifactDirectories?.has(pluginDirectory)) {
        const files = entry.files.map(file => ({
          relativePath: file.relativePath,
          specifier: bundled && entry.tier === 'hostedWeb'
            ? bundledDataAssetPath(dataAssetStore, 'hosted-ui-files', file.digest, 'asset.bundle')
            : assertArtifactPath(artifactsRoot, file.relativePath, packageName),
        })).sort((left, right) => left.relativePath.localeCompare(right.relativePath));
        const retained = await Promise.all(files.map(({ specifier }) => lstat(specifier)
          .then(info => info.isFile(), error => {
            if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
            throw error;
          })));
        // A previous publication owns these content addresses. Only a
        // missing published asset needs the full verification path below.
        if (retained.every(Boolean)) {
          pluginSources.push({ ...source, files });
          continue;
        }
      }
      const verifiedFiles = [];
      for (const file of entry.files) {
        const absolutePath = assertArtifactPath(artifactsRoot, file.relativePath, packageName);
        let bytes;
        try {
          if (!(await lstat(absolutePath)).isFile()) throw new Error('not a regular file');
          bytes = new Uint8Array(await readFile(absolutePath));
        } catch (error) {
          throw new Error(
            `Missing bundled Plugin UI artifact file for '${packageName}': '${file.relativePath}' (${String(error)})`,
          );
        }
        if (computePluginUiArtifactSha256DigestV1(bytes) !== file.digest) {
          throw new Error(
            `Bundled Plugin UI artifact file digest mismatch for '${packageName}': '${file.relativePath}'`,
          );
        }
        if (bytes.byteLength !== file.byteSize) {
          throw new Error(
            `Bundled Plugin UI artifact file byte size mismatch for '${packageName}': '${file.relativePath}'`,
          );
        }
        verifiedFiles.push({ relativePath: file.relativePath, bytes });
      }
      if (computePluginUiArtifactFileSetSha256DigestV1(verifiedFiles) !== entry.digest) {
        throw new Error(
          `Bundled Plugin UI artifact graph digest mismatch for '${packageName}/${entry.artifactId}'`,
        );
      }
      if (artifactStoreDir || (destination && destination !== artifactsRoot)) pluginFiles.push(...verifiedFiles);

      pluginSources.push({
        ...source,
        files: [...verifiedFiles]
          .sort((left, right) => left.relativePath.localeCompare(right.relativePath))
          // The compiler manifest owns byte paths for both built and source
          // inputs; package exports declare authored modules, not bundle files.
          .map(({ relativePath, bytes }) => ({ relativePath,
            specifier: assertArtifactPath(artifactsRoot, relativePath, packageName),
            ...(entry.tier === 'hostedWeb' ? { hostedAssetBytes: bytes } : {}),
          })),
      });
    }
    assertUnambiguousSources(pluginSources);
    pluginFiles.push(...resourceFiles.values());
    if (!destination && artifactStoreDir) {
      // Reuse the canonical graph digest: changes in compiler inputs that emit
      // identical bytes must not duplicate those bytes in a serving Expo.
      const files = [...new Map(pluginFiles.map(file => [file.relativePath, file])).values()];
      const digest = computePluginUiArtifactFileSetSha256DigestV1(files);
      destination = resolve(artifactStoreDir, pluginDirectory, digest.slice('sha256:'.length));
    }
    if (!destination && pluginResources.length > 0) destination = artifactsRoot;
    if (pluginResources.length > 0 && !destination) {
      throw new Error(`Packaged Resource output root is unavailable for '${packageName}'`);
    }
    // A compact admission result is usable only for this exact serving graph.
    if (retainedRootOnly && destination !== artifactsRoot) break;
    // Finite native construction owns fresh output roots. Write the exact
    // bytes just verified, so a concurrent package publication cannot change
    // the retained graph between validation and materialization.
    if (destination && destination !== artifactsRoot) {
      await materializeArtifactGraph(destination, [...pluginFiles,
        // The strict schema accepted these exact bytes. Re-serializing them would
        // change a package dist's recorded output and invalidate it every run.
        ...(parsedManifest?.success ? [{ relativePath: 'ui-artifacts.json', bytes: artifactManifestBytes }] : [])], Boolean(artifactStoreDir));
      for (const source of pluginSources) {
        source.files = source.files.map((file) => ({ ...file,
          specifier: assertArtifactPath(destination, file.relativePath, source.packageName) }));
      }
    }
    if (destination && pluginResources.length > 0) {
      if (writePackagedResources && destination === artifactsRoot) {
        await materializeArtifactGraph(destination, [...resourceFiles.values()], true);
      } else if (!writePackagedResources) for (const file of resourceFiles.values()) {
        const path = assertArtifactPath(destination, file.relativePath, packageName);
        if (!(await readFile(path)).equals(file.bytes)) throw new Error(`Packaged Resource bytes are out of date for '${packageName}': '${file.relativePath}'`);
      }
      for (const resource of pluginResources) {
        packagedResources.push({ ...resource, specifier: assertArtifactPath(destination, resource.relativePath, packageName) });
      }
    }
    publishedArtifactRoots[pluginDirectory] = destination ?? artifactsRoot;
    if (parsedManifest?.success) compilerRoots[pluginId] = destination ?? artifactsRoot;
    addSources(pluginSources);
    break;
    } catch (error) {
      if (candidateIndex < candidateRoots.length - 1) continue;
      pluginFailures.push(createBundledPluginPublicationFailure({
        repoRoot,
        packageName: candidatePackageName,
        pluginId,
        code: 'plugin_ui_artifact_invalid',
        error,
      }));
    }
    }
  }

  sources.sort((left, right) => (
    left.packageName.localeCompare(right.packageName)
    || left.artifactId.localeCompare(right.artifactId)
    || left.tier.localeCompare(right.tier)
    || left.digest.localeCompare(right.digest)
  ));
  packagedResources.sort((left, right) => left.pluginId.localeCompare(right.pluginId) || left.resourceId.localeCompare(right.resourceId));
  return { sources, packagedResources, declarations: [...declarations.values()].sort((left, right) => left.packageName.localeCompare(right.packageName)),
    pluginFailures, artifactRoots: publishedArtifactRoots, compilerRoots };
}

async function renderBundledPluginUiArtifactInventory(sources, declarations, packagedResources, declarationPaths, targetedDeclarationPaths, artifactRoots, brandMarks = [], brandMarkAssetPaths = new Map()) {
  const lines = [
    '/**',
    ' * GENERATED FILE CONTRACT (APP-BUNDLED-PLUGIN-UI-ARTIFACTS)',
    ' *',
    ' * This file is emitted by:',
    ' * - `apps/ui/scripts/generateBundledPluginUiArtifacts.mjs`',
    ' *',
    ' * Artifact rows carry the packaged graph and pre-seed locally shipped bytes. The semantic',
    ' * declaration projection is owned by the CLI build-owned projector;',
    ' * packaged byte availability does not admit plugin declarations.',
    ' */',
    '',
    "import { readBundledPluginUiAppArtifactAssetBytes, readBundledPluginUiDeclarationAsset, readBundledPluginUiTargetedDeclarationAsset } from '@/sync/domains/plugins/availability/bundledPluginUiArtifactAssetReader';",
    '',
  ];
  lines.push(`// BUNDLED_PLUGIN_UI_ARTIFACT_ROOTS = ${JSON.stringify(artifactRoots)};`, '');
  const assetSymbolBySpecifier = new Map();
  const targetedAssets = new Set([...targetedDeclarationPaths.values()].flatMap(rows => rows.map(({ path }) => path)));
  const brandMarkAssets = [...brandMarkAssetPaths.values()].map(specifier => ({ specifier }));
  // Keep literal requires in the Metro graph while deferring every asset
  // registration until a mounted consumer actually reads that asset.
  for (const files of [...sources.map(source => source.files), packagedResources,
    [...targetedAssets].map(specifier => ({ specifier })), brandMarkAssets]) {
    for (const file of files) {
      const specifier = file.specifier;
      if (assetSymbolBySpecifier.has(specifier)) continue;
      const symbol = `BUNDLED_PLUGIN_UI_APP_ASSET_${assetSymbolBySpecifier.size}`;
      assetSymbolBySpecifier.set(specifier, symbol);
      lines.push(`const ${symbol} = () => require(${JSON.stringify(specifier)});`);
    }
  }
  if (assetSymbolBySpecifier.size > 0) {
    lines.push(
      '',
      'const BUNDLED_PLUGIN_UI_APP_ASSET_CACHE = new Map();',
      '/** @template T @param {() => T} load @returns {T} */',
      'function readLazyAsset(load) {',
      '  if (!BUNDLED_PLUGIN_UI_APP_ASSET_CACHE.has(load)) BUNDLED_PLUGIN_UI_APP_ASSET_CACHE.set(load, load());',
      '  return BUNDLED_PLUGIN_UI_APP_ASSET_CACHE.get(load);',
      '}',
      '',
    );
  }
  const declarationSymbolByPluginId = new Map();
  for (const declaration of declarations) {
    const symbol = `BUNDLED_PLUGIN_UI_APP_DECLARATION_${declarationSymbolByPluginId.size}`;
    declarationSymbolByPluginId.set(declaration.pluginId, symbol);
    lines.push("/** @type {import('./bundledPluginUiArtifactInventory').PluginHostBundledUiDeclaration} */");
    const index = await projectBundledPluginUiFirstPaintDeclaration(declaration);
    lines.push(`const ${symbol} = ${JSON.stringify(index)};`);
    lines.push(`const ${symbol.replace('DECLARATION_', 'DECLARATION_ASSET_')} = () => require(${JSON.stringify(declarationPaths.get(declaration.pluginId))});`);
  }
  if (declarationSymbolByPluginId.size > 0) lines.push('');
  lines.push(
    "/** @type {ReadonlyArray<import('./bundledPluginUiArtifactInventory').PluginHostBundledUiDeclaration>} */",
    'export const BUNDLED_PLUGIN_UI_APP_DECLARATIONS = Object.freeze([',
    ...[...declarationSymbolByPluginId].map(([pluginId, symbol]) => {
      const targeted = targetedDeclarationPaths.get(pluginId) ?? [];
      const declarationAsset = symbol.replace('DECLARATION_', 'DECLARATION_ASSET_');
      const targetedLoaders = targeted.map(({ targetPluginId, path }) =>
        `${JSON.stringify(targetPluginId)}: () => readBundledPluginUiTargetedDeclarationAsset(${assetSymbolBySpecifier.get(path)}())`);
      const targetedLoader = targetedLoaders.length > 0
        ? `, loadTargetedDeclarations: Object.freeze({ ${targetedLoaders.join(', ')} })` : '';
      return `  Object.freeze({ ...${symbol}, loadDeclaration: () => readBundledPluginUiDeclarationAsset(${declarationAsset}())${targetedLoader} }),`;
    }),
    ']);',
    '',
  );
  lines.push(
    "/** @satisfies {import('./bundledPluginUiArtifactInventory').BundledPluginUiAppArtifactInventory} */",
    'export const BUNDLED_PLUGIN_UI_APP_ARTIFACTS = Object.freeze([',
  );
  for (const source of sources) {
    lines.push(
      '  Object.freeze({',
      `    pluginId: ${JSON.stringify(source.pluginId)},`,
      `    artifactId: ${JSON.stringify(source.artifactId)},`,
      `    tier: ${JSON.stringify(source.tier)},`,
      `    digest: ${JSON.stringify(source.digest)},`,
      `    releaseVersion: ${JSON.stringify(source.packageVersion)},`,
      `    artifactGraph: /** @satisfies {NonNullable<import('./bundledPluginUiArtifactInventory').BundledPluginUiAppArtifact['artifactGraph']>} */ (${JSON.stringify(source.artifactGraph)}),`,
      ...(source.browserOnly ? ['    pinToApp: true,'] : []),
      '    files: Object.freeze([',
    );
    for (const file of source.files) {
      const specifier = file.specifier;
      lines.push(
        '      Object.freeze({',
        `        relativePath: ${JSON.stringify(file.relativePath)},`,
        `        get asset() { return readLazyAsset(${assetSymbolBySpecifier.get(specifier)}); },`,
        '      }),',
      );
    }
    lines.push('    ]),', '  }),');
  }
  lines.push(']);', '');
  lines.push("/** @type {ReadonlyArray<import('./bundledPluginUiArtifactInventory').BundledPluginPackagedResource>} */",
    'export const BUNDLED_PLUGIN_PACKAGED_RESOURCES = Object.freeze([');
  for (const resource of packagedResources) {
    lines.push('  Object.freeze({',
      `    pluginId: ${JSON.stringify(resource.pluginId)},`,
      `    resourceId: ${JSON.stringify(resource.resourceId)},`,
      `    releaseVersion: ${JSON.stringify(resource.releaseVersion)},`,
      `    digest: ${JSON.stringify(resource.digest)},`,
      `    get asset() { return readLazyAsset(${assetSymbolBySpecifier.get(resource.specifier)}); },`,
      '  }),');
  }
  lines.push(']);', '');
  return lines.join('\n') + renderBundledPluginBrandMarks(brandMarks, brandMarkAssetPaths, assetSymbolBySpecifier);
}

async function collectBundledPluginBrandMarks(repoRoot, pluginManifests, excludedPackageNames) {
  const { computePluginUiArtifactSha256DigestV1 } = await import('@happier-dev/protocol/plugins/ui');
  const directories = Object.keys(pluginManifests).length > 0
    ? Object.keys(pluginManifests).sort()
    : readBundledPluginPackageNames(repoRoot, { requireManifestSource: false }).map(pluginPackageNameToPackageId);
  const marks = [];
  const pluginFailures = [];
  for (const directory of directories) {
    if (excludedPackageNames.has(`${PLUGIN_PACKAGE_PREFIX}${directory}`)) continue;
    const packageRoot = resolve(repoRoot, 'packages/plugins', directory);
    let pluginId = `happier.${directory}`;
    try {
    let manifest = pluginManifests[directory];
    if (!manifest) {
      try {
        manifest = parseJson(await readFile(join(packageRoot, '.happier-plugin/plugin.json'), 'utf8'), packageRoot);
      } catch (error) {
        if (error?.code === 'ENOENT') continue;
        throw error;
      }
    }
    if (!manifest.brand) continue;
    pluginId = manifest.id;
    const resource = manifest.contributes?.resources?.find((entry) => entry.id === manifest.brand.iconResourceId);
    if (!resource || resource.kind !== 'asset' || resource.contentType !== 'image/png') {
      throw new Error(`Invalid packaged brand Resource for '${manifest.id}'`);
    }
    const path = assertArtifactPath(packageRoot, resource.path, manifest.id);
    const bytes = new Uint8Array(await readFile(path));
    const packageJson = parseJson(await readFile(join(packageRoot, 'package.json'), 'utf8'), packageRoot);
    const opticalScale = resolveBrandMarkOpticalScale(bytes);
    marks.push({ pluginId: manifest.id,
      displayName: typeof manifest.displayName === 'string' ? manifest.displayName : manifest.displayName.fallback, resourceId: resource.id,
      releaseVersion: packageJson.version, digest: computePluginUiArtifactSha256DigestV1(bytes), bytes,
      ...(manifest.brand.monochrome === true ? { monochrome: true } : {}),
      ...(opticalScale === undefined ? {} : { opticalScale }) });
    } catch (error) {
      pluginFailures.push(createBundledPluginPublicationFailure({ repoRoot,
        packageName: `${PLUGIN_PACKAGE_PREFIX}${directory}`, pluginId,
        code: 'plugin_ui_artifact_invalid', error }));
    }
  }
  return { marks, pluginFailures };
}

function renderBundledPluginBrandMarks(marks, brandMarkAssetPaths, assetSymbolBySpecifier) {
  return [
    '/** Manifest-declared packaged identity bytes, admitted by the shared image owner before rendering. */',
    "/** @type {ReadonlyArray<import('./bundledPluginUiArtifactInventory').BundledPluginBrandMark>} */",
    'export const BUNDLED_PLUGIN_BRAND_MARKS = Object.freeze([',
    ...marks.flatMap((mark) => [
      '  Object.freeze({',
      ...Object.entries(mark).filter(([key]) => key !== 'bytes').map(([key, value]) => `    ${key}: ${JSON.stringify(value)},`),
      `    loadBytes: () => readBundledPluginUiAppArtifactAssetBytes(${assetSymbolBySpecifier.get(brandMarkAssetPaths.get(mark.pluginId))}()),`,
      '  }),',
    ]),
    ']);', '',
  ].join('\n');
}

const INVENTORY_ARRAY_NAMES = [
  'BUNDLED_PLUGIN_UI_APP_DECLARATIONS',
  'BUNDLED_PLUGIN_UI_APP_ARTIFACTS',
  'BUNDLED_PLUGIN_PACKAGED_RESOURCES',
  'BUNDLED_PLUGIN_BRAND_MARKS',
];

const inventoryArray = name => new RegExp(`(^export const ${name} = Object\\.freeze\\(\\[\\n)([\\s\\S]*?)(^\\]\\);$)`, 'm');
const inventoryDeclaration = /^const BUNDLED_PLUGIN_UI_APP_DECLARATION_(\d+) = (.+);$/gm;
const inventoryDeclarationBinding = /^(?:\/\*\* @type \{import\('.\/bundledPluginUiArtifactInventory'\)\.PluginHostBundledUiDeclaration\} \*\/\n)?const BUNDLED_PLUGIN_UI_APP_DECLARATION_(?:ASSET_)?\d+ = .+;\n/gm;
const inventoryAssetBinding = /^const BUNDLED_PLUGIN_UI_APP_ASSET_\d+ = .+;\n/gm;
const inventoryLazyReader = /^const BUNDLED_PLUGIN_UI_APP_ASSET_CACHE = new Map\(\);\n[\s\S]*?^}\n/m;

function readInventoryRows(inventory) {
  if (!inventory) return null;
  const { source } = inventory;
  const declarations = new Map([...source.matchAll(inventoryDeclaration)].map(([, index, json]) => [index, JSON.parse(json)]));
  const assets = new Map([...source.matchAll(INVENTORY_REQUIRE)].map(([binding], index) => [
    binding.match(/ASSET_(\d+)/)[1], inventory.references[index],
  ]));
  const declarationAssets = new Map([...source.matchAll(INVENTORY_DECLARATION_ASSET)].map(([binding], index) => [
    binding.match(/ASSET_(\d+)/)[1], inventory.declarationPaths[index],
  ]));
  const sections = INVENTORY_ARRAY_NAMES.map((name, index) => {
    const body = source.match(inventoryArray(name))?.[2];
    if (body === undefined) return null;
    const pattern = index === 0 ? /^  Object\.freeze\(\{ \.\.\.BUNDLED_PLUGIN_UI_APP_DECLARATION_(\d+),.*\}\),\n/gm
      : /^  Object\.freeze\(\{\n    pluginId: ("(?:[^"\\]|\\.)*"),\n[\s\S]*?^  \}\),\n/gm;
    const rows = [...body.matchAll(pattern)];
    if (rows.map(([row]) => row).join('') !== body) return null;
    return rows.map(([row, key]) => ({ row, key, pluginId: index === 0 ? declarations.get(key)?.pluginId : JSON.parse(key) }));
  });
  if (sections.some(rows => !rows || rows.some(row => !row.pluginId))
    || sections[0].length !== declarations.size || declarations.size !== declarationAssets.size) return null;
  const packages = new Map([...declarations.values()].map(({ pluginId, packageName }) => [pluginId, packageName]));
  if (sections.flat().some(({ pluginId }) => !packages.has(pluginId))) return null;
  return { ...inventory, declarations, declarationAssets, assets, sections, packages };
}

/** The current producer's static rows already carry admitted bytes and declarations. */
export function readBundledPluginUiInventoryRows(path) {
  try {
    const browser = readInventoryRows(readBundledPluginUiArtifactsInventory(path));
    const native = readInventoryRows(readBundledPluginUiArtifactsInventory(nativeBundledPluginUiInventoryPath(path)));
    if (browser && native) return { browser, native };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return null;
}

function mergeInventoryRows(current, fresh, updatedPackages) {
  const replacing = new Set([...current.packages].filter(([, name]) => updatedPackages.has(name)).map(([id]) => id));
  const retained = id => !replacing.has(id);
  const names = new Map([...current.packages].filter(([id]) => retained(id)));
  for (const [id, name] of fresh.packages) {
    if (names.has(id)) throw new Error(`Ambiguous bundled Plugin UI declaration '${id}' from '${names.get(id)}' and '${name}'`);
    names.set(id, name);
  }
  const assetBindings = new Map();
  const declarationBindings = [];
  const sections = current.sections.map((rows, section) => [
    ...rows.filter(({ pluginId }) => retained(pluginId)).map(row => ({ ...row, owner: current })),
    ...fresh.sections[section].map(row => ({ ...row, owner: fresh })),
  ].sort((a, b) => names.get(a.pluginId).localeCompare(names.get(b.pluginId)))
    .map(({ row, key, owner }) => {
      if (section === 0) {
        const index = declarationBindings.length;
        declarationBindings.push(
          "/** @type {import('./bundledPluginUiArtifactInventory').PluginHostBundledUiDeclaration} */",
          `const BUNDLED_PLUGIN_UI_APP_DECLARATION_${index} = ${JSON.stringify(owner.declarations.get(key))};`,
          `const BUNDLED_PLUGIN_UI_APP_DECLARATION_ASSET_${index} = () => require(${JSON.stringify(owner.declarationAssets.get(key))});`,
        );
        row = row.replace(/(?<=\.\.\.BUNDLED_PLUGIN_UI_APP_DECLARATION_)\d+|(?<=readBundledPluginUiDeclarationAsset\(BUNDLED_PLUGIN_UI_APP_DECLARATION_ASSET_)\d+/g, String(index));
      }
      const bind = (_match, prefix, index) => {
        const path = owner.assets.get(index);
        if (!path) throw new Error('Missing retained bundled Plugin UI asset binding');
        if (!assetBindings.has(path)) assetBindings.set(path, `BUNDLED_PLUGIN_UI_APP_ASSET_${assetBindings.size}`);
        return prefix + assetBindings.get(path);
      };
      return section === 0
        ? row.replace(/(\) => readBundledPluginUiTargetedDeclarationAsset\()BUNDLED_PLUGIN_UI_APP_ASSET_(\d+)(?=\(\)\))/g, bind)
        : row.replace(/(^ +(?:get asset\(\) \{ return readLazyAsset\(|loadBytes: \(\) => readBundledPluginUiAppArtifactAssetBytes\())BUNDLED_PLUGIN_UI_APP_ASSET_(\d+)/gm, bind);
    }).join(''));
  const roots = { ...Object.fromEntries(Object.entries(current.artifactRoots).filter(([id]) => retained(id))), ...fresh.artifactRoots };
  const lazyReader = fresh.source.match(inventoryLazyReader)?.[0] ?? current.source.match(inventoryLazyReader)?.[0];
  const bindings = [
    `// BUNDLED_PLUGIN_UI_ARTIFACT_ROOTS = ${JSON.stringify(roots)};`,
    '',
    ...[...assetBindings].map(([path, name]) => `const ${name} = () => require(${JSON.stringify(path)});`),
    ...(assetBindings.size > 0 ? ['', lazyReader] : []),
    ...declarationBindings,
  ].join('\n');
  let output = fresh.source.replace(inventoryDeclarationBinding, '').replace(inventoryAssetBinding, '').replace(inventoryLazyReader, '')
    .replace(/^\/\/ BUNDLED_PLUGIN_UI_ARTIFACT_ROOTS = .+;\n[\n]*/m, () => `${bindings}\n\n`);
  for (const [index, name] of INVENTORY_ARRAY_NAMES.entries()) {
    output = output.replace(inventoryArray(name), (_match, start, _body, end) => start + sections[index] + end);
  }
  return output;
}

export function resolveBundledPluginUiArtifactsOutputPath(repoRoot) {
  return resolve(repoRoot, GENERATED_OUTPUT_RELATIVE_PATH);
}

export async function generateBundledPluginUiArtifacts({
  repoRoot = resolve(uiDir, '../..'),
  mode = 'write',
  publicationMode = 'live',
  pluginFailures = [],
  compilationFailures = [],
  outputPath = resolveBundledPluginUiArtifactsOutputPath(repoRoot),
  artifactRoots,
  artifactOutputDirs = {},
  artifactStoreDir,
  pluginManifests = {},
  admittedPluginArtifacts,
  retainedArtifactDirectories,
  retainedRows,
  updatedPackages,
  // False when no App bundles this inventory. Only Metro needs content addresses, which add a copy with every change.
  bundled = true,
} = {}) {
  if (mode !== 'write' && mode !== 'check') {
    throw new Error(`Unsupported bundled Plugin UI artifact generation mode '${String(mode)}'`);
  }
  if (!['live', 'artifact', 'source'].includes(publicationMode)) {
    throw new Error(`Unsupported bundled Plugin UI publication mode '${String(publicationMode)}'`);
  }
  const inheritedCliFailures = publicationMode === 'live'
    ? readBundledPluginPublicationFailures(repoRoot).filter((failure) => (
      failure.diagnostic.code !== 'plugin_ui_artifact_invalid'
    ))
    : [];
  const initialFailures = [...new Map(
    [...inheritedCliFailures, ...pluginFailures].map((failure) => [failure.packageName, failure]),
  ).values()];
  const sourceWrite = mode === 'write' && publicationMode === 'source';
  const dataAssetStore = artifactStoreDir ?? dirname(outputPath);
  const collected = await collectBundledPluginUiArtifactSources(repoRoot, initialFailures, artifactRoots, pluginManifests,
    mode === 'write' ? artifactOutputDirs : {}, mode === 'write' ? artifactStoreDir : undefined, mode === 'write',
    { admittedPluginArtifacts: sourceWrite ? admittedPluginArtifacts : undefined,
      retainedArtifactDirectories: sourceWrite ? retainedArtifactDirectories : undefined, dataAssetStore, bundled });
  // A compiler failure can still have a validated retained byte graph. Only
  // unavailable graphs enter the existing failure set; every error is reported.
  const compilationFailureByPackage = new Map(compilationFailures.map((failure) => [failure.packageName, failure]));
  collected.pluginFailures = collected.pluginFailures.map((failure) => compilationFailureByPackage.get(failure.packageName) ?? failure);
  for (const failure of compilationFailures) {
    if (!collected.sources.some((source) => source.pluginId === failure.pluginId)
      && !collected.pluginFailures.some((row) => row.packageName === failure.packageName)) {
      collected.pluginFailures.push(failure);
    }
  }
  const brands = retainedRows && Object.keys(pluginManifests).length === 0 ? { marks: [], pluginFailures: [] }
    : await collectBundledPluginBrandMarks(repoRoot, pluginManifests,
    new Set(collected.pluginFailures.map((failure) => failure.packageName)));
  collected.pluginFailures.push(...brands.pluginFailures);
  if ((mode === 'check' || publicationMode === 'artifact') && collected.pluginFailures.length > 0) {
    throw new Error(`Bundled Plugin UI artifact publication failed for ${collected.pluginFailures.map((failure) => (
      `${failure.packageName}: ${failure.diagnostic.message}`
    )).join('; ')}`);
  }
  const { sources } = collected;
  const reportedFailures = [...new Map([...compilationFailures, ...collected.pluginFailures]
    .map((failure) => [failure.packageName, failure])).values()];
  const diagnostics = reportedFailures.map(({ pluginId, diagnostic }) => ({
    pluginId, ...diagnostic,
  }));
  const { computePluginUiArtifactSha256DigestV1 } = await import('@happier-dev/protocol/plugins/ui');
  const publishBundledDataAsset = async (directory, owner, relativePath, bytes) => {
    const path = bundled
      ? bundledDataAssetPath(dataAssetStore, directory, computePluginUiArtifactSha256DigestV1(bytes), relativePath)
      : resolve(dataAssetStore, directory, owner, relativePath);
    if (mode === 'write') await materializeArtifactGraph(dirname(path), [{ relativePath, bytes }], Boolean(artifactStoreDir));
    else if (!(await readFile(path)).equals(bytes)) throw new Error(`Bundled Plugin UI data asset is out of date: ${path}`);
    return path;
  };
  // Hosted files are guest bytes regardless of their filename. Give Metro only
  // the opaque asset path and keep the original guest URL and digest.
  for (const { pluginId, files } of bundled ? sources : []) {
    for (const file of files) {
      if (file.hostedAssetBytes) {
        file.specifier = await publishBundledDataAsset('hosted-ui-files', pluginId, 'asset.bundle', file.hostedAssetBytes);
      }
    }
  }

  const brandMarkAssetPaths = new Map();
  for (const mark of brands.marks) {
    brandMarkAssetPaths.set(
      mark.pluginId,
      await publishBundledDataAsset('hosted-ui-files', mark.pluginId, 'brand-mark.bundle', mark.bytes),
    );
  }
  const render = async (targetSources, declarations) => {
    const declarationPaths = new Map();
    const targetedDeclarationPaths = new Map();
    for (const declaration of declarations) {
      declarationPaths.set(declaration.pluginId, await publishBundledDataAsset('declarations', declaration.pluginId, 'declaration.json.bundle',
        Buffer.from(renderBundledPluginUiDeclarationSource(declaration))));
      const targetedPaths = [];
      for (const targeted of projectBundledPluginUiTargetDeclarations(declaration)) {
        const path = await publishBundledDataAsset('declarations', join(declaration.pluginId, targeted.targetPluginId), 'targeted-declaration.json.bundle',
          Buffer.from(renderBundledPluginUiDeclarationSource(targeted.manifest)));
        targetedPaths.push({ targetPluginId: targeted.targetPluginId, path });
      }
      targetedDeclarationPaths.set(declaration.pluginId, targetedPaths);
    }
    return renderBundledPluginUiArtifactInventory(targetSources, declarations, collected.packagedResources,
      declarationPaths, targetedDeclarationPaths, collected.compilerRoots, brands.marks, brandMarkAssetPaths);
  };
  let browserOutput = await render(sources, collected.declarations);
  let nativeOutput = sources.some(source => source.browserOnly)
    ? await render(sources.map(source => source.browserOnly ? { ...source, files: [] } : source), collected.declarations)
    : browserOutput;
  const nativeOutputPath = nativeBundledPluginUiInventoryPath(outputPath);
  if (retainedRows) {
    browserOutput = mergeInventoryRows(retainedRows.browser,
      readInventoryRows(readBundledPluginUiArtifactsInventory(outputPath, browserOutput)), updatedPackages);
    nativeOutput = mergeInventoryRows(retainedRows.native,
      readInventoryRows(readBundledPluginUiArtifactsInventory(nativeOutputPath, nativeOutput)), updatedPackages);
  }
  await publishInventory(nativeOutputPath, nativeOutput, { mode, repoRoot });
  await publishInventory(outputPath, browserOutput, { mode, repoRoot });
  if (mode === 'write' && publicationMode === 'live') {
    writeBundledPluginPublicationFailures(repoRoot, collected.pluginFailures);
  }
  return { outputPath, pluginFailures: collected.pluginFailures, diagnostics,
    ...(mode === 'write' ? { artifactRoots: collected.artifactRoots } : {}) };
}

async function publishInventory(outputPath, output, { mode, repoRoot }) {
  try {
    if (await readFile(outputPath, 'utf8') === output) return;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  if (mode === 'check') {
    throw new Error(
      `Generated bundled Plugin UI app-preseed registry is out of date: ${relative(repoRoot, outputPath)}`,
    );
  }
  await mkdir(dirname(outputPath), { recursive: true });
  const temporaryPath = `${outputPath}.tmp.${process.pid}`;
  await writeFile(temporaryPath, output, 'utf8');
  await rename(temporaryPath, outputPath);
}

function readMode(argv) {
  const modeIndex = argv.indexOf('--mode');
  return modeIndex === -1 ? 'write' : argv[modeIndex + 1];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  generateBundledPluginUiArtifacts({ mode: readMode(process.argv.slice(2)), publicationMode: 'artifact' }).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
