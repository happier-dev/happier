const path = require("node:path");
const { createArtifactAssetResponse } = require('./scripts/metroArtifactAssetResponse.cjs');
const { SOURCE_UI_STATUS_PATH, writeSourceUiStatus } = require('../stack/scripts/utils/expo/source_ui_status.cjs');
const fs = require("node:fs");
const { resolveLocaleAsset } = require('./scripts/metroLocaleAssets.cjs');
const { resolveWebProductionRouterCtx, shouldExcludeWebProductionDevRoutes } = require('./scripts/metroWebRouteExclusion.cjs');
const { resolveWebZodLocalesShim } = require('./scripts/metroWebZodLocales.cjs');
const { selectNativeBundleResponse } = require('./scripts/metroNativeBundleResponse.cjs');
const { isIP } = require('node:net');
const { createHash } = require('node:crypto');
const { createMetroCacheStore } = require('./scripts/metroCache.cjs');
const { protectMetroDependencyConsumption, processMetroDependencyChanges } = require('./scripts/metroDependencyConsumption.cjs');
const { builtinModules } = require("node:module");
const { createNodeBuiltinBoundary } = require('./scripts/metroNodeBuiltinBoundary.cjs');
const { isSvgAndroidTouchSoundImport } = require('../../packages/plugin-sdk/src/ui/build/isSvgAndroidTouchSoundImport.ts');
const { matchPackageExport, substitutePackageExportTarget } = require('../../packages/cli-common/packageExportMatch.cjs');
const {
  getSentryExpoConfig
} = require("@sentry/react-native/metro");
const { getDefaultConfig } = require("expo/metro-config");
const { keyWebDebugIdsByScriptUrl, runWebModulesFromMicrotask } = require('./scripts/metroWebScriptStart.cjs');

const generatedWorkletModulePrefixes = [
  "react-native-worklets/__generatedWorklets/",
  "react-native-worklets/.worklets/",
];
const generatedWorkletModuleIdNamespaceBase = 0x40000000;

function parseBooleanEnv(name, defaultValue) {
  const value = String(process.env[name] ?? "").trim().toLowerCase();
  if (!value) return defaultValue;
  if (value === "1" || value === "true" || value === "yes" || value === "on") return true;
  if (value === "0" || value === "false" || value === "no" || value === "off") return false;
  return defaultValue;
}

const workletsBundleModeEnabled = parseBooleanEnv("HAPPIER_UI_WORKLETS_BUNDLE_MODE", false);
const webProductionDevRoutesExcluded = shouldExcludeWebProductionDevRoutes({ platform: 'web' });
let workletsPackageParentDir = null;
try {
  workletsPackageParentDir = path.resolve(
    path.dirname(require.resolve("react-native-worklets/package.json")),
    "..",
  );
} catch {
  workletsPackageParentDir = null;
}

function getWorkletsBundleModeEntryPoints() {
  const entryPoints = [];
  for (const candidate of [
    "react-native-worklets/src/initializers/workletRuntimeEntry.native.ts",
    "react-native-worklets/lib/module/initializers/workletRuntimeEntry.native.js",
  ]) {
    try {
      entryPoints.push(require.resolve(candidate));
    } catch {
      // ignore unavailable package layouts
    }
  }
  return entryPoints;
}

function isGeneratedWorkletImport(moduleName) {
  return typeof moduleName === "string"
    && generatedWorkletModulePrefixes.some((prefix) => moduleName.startsWith(prefix));
}

function referencesGeneratedWorkletPath(moduleName) {
  return typeof moduleName === "string"
    && generatedWorkletModulePrefixes.some((prefix) => moduleName.includes(prefix));
}

function getGeneratedWorkletPrefixIndex(moduleName) {
  if (typeof moduleName !== "string") return -1;
  const normalizedModuleName = moduleName.replaceAll("\\", "/");
  return generatedWorkletModulePrefixes.findIndex((prefix) => normalizedModuleName.includes(prefix));
}

function createGeneratedWorkletModuleId(moduleName) {
  const prefixIndex = getGeneratedWorkletPrefixIndex(moduleName);
  if (prefixIndex < 0) return null;

  const basename = path.basename(moduleName, ".js");
  const parsedNumericId = Number(basename);
  if (!Number.isSafeInteger(parsedNumericId) || parsedNumericId < 0) return null;

  return generatedWorkletModuleIdNamespaceBase
    + (parsedNumericId * generatedWorkletModulePrefixes.length)
    + prefixIndex;
}

function isReservedGeneratedWorkletModuleId(moduleId) {
  return Number.isSafeInteger(moduleId) && moduleId >= generatedWorkletModuleIdNamespaceBase;
}

function createModuleNotFoundError(message, originModulePath) {
  // Expo removes the JavaScript stack after reporting an import stack. Metro
  // can format this resolution error again without trying to parse that stack.
  return Object.assign(new Error(message), {
    type: "NotFoundError",
    filename: originModulePath,
  });
}

function resolveGeneratedWorkletModule(moduleName, originModulePath) {
  if (!workletsBundleModeEnabled || !workletsPackageParentDir || !isGeneratedWorkletImport(moduleName)) return null;
  const filePath = path.join(workletsPackageParentDir, moduleName);
  if (!fs.existsSync(filePath)) {
    throw createModuleNotFoundError(
      `[Worklets] Generated Worklets Bundle Mode module "${moduleName}" does not exist at "${filePath}". `
      + "This usually means Metro is serving stale worklet transforms or Bundle Mode was toggled without clearing the cache; clear Metro cache before restarting. "
      + "Restart Metro with a cleared cache and keep HAPPIER_UI_WORKLETS_BUNDLE_MODE consistent between Babel and Metro.",
      originModulePath,
    );
  }
  return {
    type: "sourceFile",
    filePath,
  };
}

function resolveGeneratedWorkletsWatchFolders() {
  if (!workletsBundleModeEnabled || !workletsPackageParentDir) return null;
  return generatedWorkletModulePrefixes.map((prefix) => {
    const folder = path.resolve(workletsPackageParentDir, prefix);
    try {
      fs.mkdirSync(folder, { recursive: true });
    } catch {
      // Metro will surface the underlying filesystem problem if the folder cannot be crawled.
    }
    return folder;
  });
}

const config = getSentryExpoConfig(__dirname, {
  // Enable CSS support for web
  isCSSEnabled: true,
  // Sentry appends its debug-id plugin to this list; the web registration rewrites that module, so it follows it.
  getDefaultConfig: (projectRoot, options) => getDefaultConfig(projectRoot, {
    ...options,
    unstable_beforeAssetSerializationPlugins: [...options.unstable_beforeAssetSerializationPlugins, keyWebDebugIdsByScriptUrl],
  }),
});

// METROPOOL 2026-10-25: ~377 MiB/worker, no host-admission Metro share; measured latency knee is 16; MEM's 8-worker trial lowered peaks but slowed bundles.
config.maxWorkers = 16;

// Expo's transform cache key omits the project root and app Babel config.
// Stack adds its dependency/configuration lifetime; standalone Expo still
// invalidates Babel and the shared worklets mode at this configuration owner.
config.cacheVersion = JSON.stringify([
  `${config.cacheVersion ?? '1.0'}-web-script-import-meta-v1`,
  config.projectRoot,
  createHash('sha256').update(fs.readFileSync(path.join(__dirname, 'babel.config.js'))).digest('hex'),
  workletsBundleModeEnabled,
  webProductionDevRoutesExcluded,
  process.env.HAPPIER_UI_METRO_CACHE_IDENTITY ?? '',
]);

// Retain one source revision per Metro file/options slot, not every edit ever
// transformed. Stack supplies the current configuration generation's root.
const metroCacheRoot = process.env.HAPPIER_UI_METRO_CACHE_ROOT
  || path.join(require('node:os').tmpdir(), 'metro-cache-latest-v1');
config.cacheStores = ({ FileStore }) => [createMetroCacheStore({ FileStore, root: metroCacheRoot })];

// Development presentation entries share most of their dependencies. Lazy chunk
// requests create another transitive Metro graph per entry, repeating traversal
// and retaining overlapping code/maps. Keep one graph; inlineRequires still
// defers evaluation. HTTP, maps and HMR consume this URL policy. Production
// keeps Expo's mode.
const rewriteExpoRequestUrl = config.server.rewriteRequestUrl;
// Let Expo resolve the app's configured entry; stale lazy URLs must not make
// their former dependency path a second root after this policy changes.
const webDevelopmentEntryPath = new URL(rewriteExpoRequestUrl(
  '/.expo/.virtual-metro-entry.bundle?platform=web&dev=true',
), 'http://localhost').pathname.replace(/\.bundle$/, '');
config.server.rewriteRequestUrl = (requestUrl) => {
  const rewritten = rewriteExpoRequestUrl(requestUrl);
  const url = new URL(rewritten, 'http://localhost');
  const isDev = !url.searchParams.has('dev') || ['true', '1'].includes(url.searchParams.get('dev'));
  if (!['web', 'ios', 'android'].includes(url.searchParams.get('platform')) || !isDev || !/\.(bundle|map|delta)$/.test(url.pathname)) {
    return rewritten;
  }
  if (url.searchParams.get('platform') === 'web') {
    const extension = url.pathname.match(/\.(bundle|map|delta)$/)[0];
    url.pathname = `${webDevelopmentEntryPath}${extension}`;
    url.searchParams.delete('bundleEntry');
    // Retain modulesOnly/runModule: old chunk readers need definitions without
    // reinstalling the Metro runtime or executing the app entry again.
  }
  url.searchParams.set('lazy', 'false');
  return rewritten.startsWith('/') ? `${url.pathname}${url.search}${url.hash}` : url.toString();
};

const existingSerializer = config.serializer || {};
const existingGetModulesRunBeforeMainModule = existingSerializer.getModulesRunBeforeMainModule;
const existingCreateModuleIdFactory = existingSerializer.createModuleIdFactory;
config.serializer = {
  ...existingSerializer,
  customSerializer: runWebModulesFromMicrotask(existingSerializer.customSerializer),
  getModulesRunBeforeMainModule(dirname) {
    const existingModules = typeof existingGetModulesRunBeforeMainModule === "function"
      ? existingGetModulesRunBeforeMainModule(dirname)
      : [];
    return [
      ...(workletsBundleModeEnabled ? getWorkletsBundleModeEntryPoints() : []),
      ...existingModules,
    ];
  },
  createModuleIdFactory() {
    const existingFactory = typeof existingCreateModuleIdFactory === "function"
      ? existingCreateModuleIdFactory()
      : null;
    let nextModuleId = 0;
    const moduleIdByName = new Map();
    const assignedModuleIds = new Set();

    function allocateNonReservedModuleId() {
      while (assignedModuleIds.has(nextModuleId) || isReservedGeneratedWorkletModuleId(nextModuleId)) {
        nextModuleId += 1;
      }
      const moduleId = nextModuleId;
      nextModuleId += 1;
      return moduleId;
    }

    return (moduleName) => {
      if (moduleIdByName.has(moduleName)) return moduleIdByName.get(moduleName);
      if (workletsBundleModeEnabled && referencesGeneratedWorkletPath(moduleName)) {
        const moduleId = createGeneratedWorkletModuleId(moduleName) ?? allocateNonReservedModuleId();
        moduleIdByName.set(moduleName, moduleId);
        assignedModuleIds.add(moduleId);
        return moduleId;
      }
      const candidateModuleId = existingFactory ? existingFactory(moduleName) : allocateNonReservedModuleId();
      const moduleId = Number.isSafeInteger(candidateModuleId)
        && !assignedModuleIds.has(candidateModuleId)
        && !isReservedGeneratedWorkletModuleId(candidateModuleId)
        ? candidateModuleId
        : allocateNonReservedModuleId();
      moduleIdByName.set(moduleName, moduleId);
      assignedModuleIds.add(moduleId);
      return moduleId;
    };
  },
};

// Cache bust knob: bump Metro's cache version without changing CLI invocation.
// Useful when the stack starts Expo without `--clear`, or when Tauri/Metro appears to serve stale bundles.
const cacheBust = String(process.env.HAPPIER_UI_METRO_CACHE_VERSION_BUST ?? '').trim();
if (cacheBust) {
  const baseVersion = String(config.cacheVersion ?? '1.0').trim() || '1.0';
  config.cacheVersion = `${baseVersion}-${cacheBust}`;
}

// Metro defaults to Watchman (and, when unavailable, falls back to the native `find` crawler). In large monorepos,
// both Watchman and the native `find` crawler can be unreliable in non-interactive "stack/runtime build" contexts:
// - Watchman can hang for ~1 minute per `watch-project` (or fail on sandboxed runners)
// - the native `find` path can exceed Node's max string length and crash
//
// In CI/e2e and stack builds, prefer Metro's Node filesystem crawler (slower but deterministic).
const isStackRun = Boolean((process.env.HAPPIER_STACK_STACK ?? '').toString().trim());
const monorepoRoot = path.resolve(__dirname, "../../");

function parseEnvBool(raw) {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v) return null;
  if (v === '1' || v === 'true' || v === 'yes') return true;
  if (v === '0' || v === 'false' || v === 'no') return false;
  return null;
}

const watchmanOverride = parseEnvBool(process.env.HAPPIER_UI_METRO_USE_WATCHMAN);
const isWatchmanDisabledForLocalRun = parseEnvBool(process.env.HAPPIER_UI_METRO_DISABLE_WATCHMAN) === true;

// Keep Watchman opt-in. This app has historically hit Watchman startup / recrawl issues in the monorepo, so local
// development defaults to Metro's Node crawler unless a machine explicitly opts in.
const isCiRun = Boolean(process.env.CI);
const shouldUseWatchman = !isCiRun && !isStackRun && !isWatchmanDisabledForLocalRun && watchmanOverride === true;
config.resolver.useWatchman = shouldUseWatchman;
if (!shouldUseWatchman) {
  config.watcher = {
    ...(config.watcher || {}),
    useWatchman: false,
  };
}
if (config.watcher && Object.prototype.hasOwnProperty.call(config.watcher, 'unstable_workerThreads')) {
  delete config.watcher.unstable_workerThreads;
}

function safeReadJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function collectInternalWorkspacePackages(rootDir, maxDepth = 4) {
  const packages = new Map();

  function visit(dir, depth) {
    if (depth > maxDepth) return;
    const base = path.basename(dir);
    if (base === "node_modules" || base.startsWith(".")) return;

    const packageJsonPath = path.resolve(dir, "package.json");
    const pkg = safeReadJson(packageJsonPath);
    if (pkg && typeof pkg.name === "string" && pkg.name.startsWith("@happier-dev/")) {
      packages.set(pkg.name, dir);
      return;
    }

    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      visit(path.resolve(dir, entry.name), depth + 1);
    }
  }

  visit(rootDir, 0);
  return packages;
}

function collectDependencyNames(pkg, includeDevDependencies) {
  if (!pkg || typeof pkg !== "object") return [];
  const depSources = [
    pkg.dependencies,
    pkg.optionalDependencies,
    pkg.peerDependencies,
    ...(includeDevDependencies ? [pkg.devDependencies] : []),
  ];
  const names = [];
  for (const src of depSources) {
    if (!src || typeof src !== "object") continue;
    for (const name of Object.keys(src)) {
      if (String(name).startsWith("@happier-dev/")) {
        names.push(String(name));
      }
    }
  }
  return names;
}

function resolveInternalWorkspaceWatchFolders() {
  const uiPkgPath = path.resolve(__dirname, "package.json");
  const uiPkg = safeReadJson(uiPkgPath);
  if (!uiPkg) return [];

  const folders = [];
  const visited = new Set();
  const queue = collectDependencyNames(uiPkg, true);
  while (queue.length > 0) {
    const name = queue.shift();
    if (!name || visited.has(name)) continue;
    visited.add(name);

    const pkgDir = internalWorkspacePackages.get(name);
    if (!pkgDir) continue;
    folders.push(pkgDir);

    const pkg = safeReadJson(path.resolve(pkgDir, "package.json"));
    queue.push(...collectDependencyNames(pkg, false));
  }

  return folders;
}

const internalWorkspacePackages = collectInternalWorkspacePackages(path.resolve(monorepoRoot, "packages"));
const internalWorkspaceSourceRoots = new Set([...internalWorkspacePackages.values()]
  // Public authoring examples also supply live UI modules with NodeNext .js imports.
  .flatMap((packageRoot) => ["src", "examples"].map((folder) => path.resolve(packageRoot, folder))));
const internalWorkspaceWatchFolders = resolveInternalWorkspaceWatchFolders();
const internalWorkspaceBundledPluginUiArtifactRoots = internalWorkspaceWatchFolders.flatMap((packageRoot) => {
  const packageJson = safeReadJson(path.resolve(packageRoot, "package.json"));
  return typeof packageJson?.name === "string" && packageJson.name.startsWith("@happier-dev/plugins-")
    ? [path.resolve(packageRoot, "dist", "happier-plugin-ui")]
    : [];
});
const internalWorkspaceDistBlockList = internalWorkspaceWatchFolders.map((packageRoot) => {
  const normalizedDistPath = path.resolve(packageRoot, "dist").replace(/\\/g, "/");
  const pattern = normalizedDistPath
    .split("/")
    .map((segment) => segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("[\\\\/]");
  const keepsBundledPluginUiArtifactRoot = internalWorkspaceBundledPluginUiArtifactRoots.includes(
    path.resolve(packageRoot, "dist", "happier-plugin-ui"),
  );
  return new RegExp(keepsBundledPluginUiArtifactRoot
    // Metro evaluates directory paths before descending. Keep `dist` itself
    // crawlable for plugin packages, then prune every child except the
    // canonical bundled Plugin UI artifact tree.
    ? `${pattern}[\\\\/](?!happier-plugin-ui(?:[\\\\/]|$))`
    : `${pattern}(?:[\\\\/]|$)`);
});

function addInternalWorkspaceWatchFolders() {
  if (!(process.env.CI || isStackRun)) return;

  if (!Array.isArray(config.watchFolders)) {
    config.watchFolders = [];
  }

  for (const pkgDir of internalWorkspaceWatchFolders) {
    if (!config.watchFolders.includes(pkgDir)) {
      config.watchFolders.push(pkgDir);
    }
  }
}

// Add support for binary/runtime artifacts that are imported as packaged assets.
// - `.wasm` is required by Skia on every platform.
// - `.bundle` and `.map` are part of the bundled Plugin UI artifact trees on every platform. Metro's
//   file map only hashes configured source/asset extensions, so watched native chunks
//   and source maps are otherwise still invisible to `require()` and fail with
//   "Failed to get the SHA-1".
// Skia source: https://shopify.github.io/react-native-skia/docs/getting-started/installation/
//
// `bundle` and `map` are artifact-only: they exist for those artifact trees and are never meaningful
// as the trailing dot-segment of an npm package NAME. Every Plugin UI artifact the SDK declares is
// named to terminate in one of them (`entry.mjs.bundle`, `<platform>.bundle`, `[name].chunk.bundle`,
// `*.map`) precisely because Metro would otherwise transform and EXECUTE the artifact as app source;
// a source extension such as `js`/`mjs` can never join this list. See
// `packages/plugin-sdk/src/ui/artifactMetroAssetNaming.test.ts`. Metro decides asset-ness from that segment, so
// they are withheld again for colliding package specifiers — see
// `resolvePackageNameShadowedByArtifactAssetExt`.
const artifactOnlyAssetExts = ['bundle', 'map'];
config.resolver.assetExts.push('wasm', ...artifactOnlyAssetExts);

// Enable inlineRequires for proper Skia and Reanimated loading
// Source: https://shopify.github.io/react-native-skia/docs/getting-started/web/
// Without this, Skia throws "react-native-reanimated is not installed" error
// This is cross-platform compatible (iOS, Android, web)
// Keep development identifiers and source maps while omitting formatting from
// the source that Hermes and the browser must download and compile.
config.transformer.unstable_compactOutput = true;
config.transformer.getTransformOptions = async () => ({
  transform: {
    experimentalImportSupport: false,
    inlineRequires: true, // Critical for @shopify/react-native-skia
  },
});

// Tests anywhere in the watched workspace are never runtime bundle inputs.
// Colocated tests can import Vitest or use dynamic imports Metro cannot transform.
const testModuleBlockList = /\.(test|spec)\.[cm]?[jt]sx?$/;
// Match directory roots as well as descendants: the fallback watcher must
// prune transient Cargo trees before enumerating or attaching watches.
const projectArtifactsBlockList = /[\\/](?:\.project|(?:rust|src-tauri|runner-native-shell)[\\/](?:[^\\/]+[\\/])*target)(?:[\\/]|$)/;
const nextBuildArtifactsBlockList = /[\\/]\.next[\\/]/;
const hstackWebArtifactExportBlockList = /[\\/]\.expo[\\/]hstack[\\/]web-artifact-export[\\/]/;
// Package builders and the packer publish transient siblings of canonical output trees.
// Exclude those siblings at Metro's crawl boundary so a removed backup cannot remain watched.
const packTransientPublicationBlockList =
  /[\\/](?:\.tmp\.|\.backup\.|\.restore\.|\.dist\.build\.|\.dist\.backup\.|\.dist\.hstack-|\.happier-plugin-ui-stage-|\.happier-plugin-ui-staging(?:[\\/]|$)|\.happier-plugin-ui-publications(?:[\\/]|$)|dist\.staging\.|dist\.probe\.|dist\.__finalize_backup__\.)[^\\/]*(?:[\\/]|$)/;
// Repository metadata is never a bundle input. Excluding it at the crawl boundary also prevents
// Metro's fallback watcher from racing short-lived nested checkout and agent-instruction paths.
const repositoryMetadataBlockList = /[\\/](?:\.git|\.agents|\.codex)(?:[\\/]|$)/;
// The CLI's isolated runtime-snapshot staging area can retain multi-gigabyte native artifacts.
// It is not a Metro input, but `apps/cli` is an Expo workspace watch root in stack runs.
const cliRunnerSnapshotsBlockList = /[\\/]apps[\\/]cli[\\/]\.runner-snapshots(?:[\\/]|$)/;
// TypeScript package builds keep incremental compiler output below each watched package root.
// That cache is not a Metro input and may be removed or replaced after a compile. If Metro crawls
// it, the fallback watcher can retain a path that disappears during publication and abort startup
// with ENOENT before it ever reaches the package's canonical source or `dist` tree.
const typescriptPackageBuildCacheBlockList =
  /[\\/]\.happier[\\/]typescript-package-build(?:[\\/]|$)/;
// Package-manager shims, mutable workspace state, task locks and Skia's postinstall extraction tree
// are not bundle inputs. The installed Skia script creates this monorepo-
// relative scratch path, copies its contents to the package's real libs, then
// deletes it. Pacquet and pnpm likewise publish through temporary package
// directories. Prune each directory itself before FallbackWatcher descends,
// retaining the physical .pnpm store and ordinary package source trees.
const packageManagerTransientBlockList =
  /[\\/]node_modules[\\/](?:\.bin|\.pnpm-workspace-state-v1\.json|\.pnpm-task-run-state-v1|packages[\\/]skia[\\/]artifacts|(?:\.pnpm[\\/])?(?:@[^\\/]+[\\/])?[^\\/]+(?:_pacquet-stage_[^\\/]+|_tmp_[0-9]+))(?:[\\/]|$)/;
// Resolve workspace dependencies through the retained app/root trees, rather than crawling their
// duplicate private copies. Use the discovered roots so nested plugin packages follow the same rule.
const workspaceNodeModulesBlockList = new RegExp([
  String.raw`[\\/]apps[\\/](?!ui[\\/])[^\\/]+[\\/]node_modules(?:[\\/]|$)`,
  ...[...internalWorkspacePackages.values()].map((packageRoot) => {
    const pattern = path.relative(monorepoRoot, packageRoot).replace(/\\/g, "/")
      .split("/")
      .map((segment) => segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("[\\\\/]");
    return `[\\\\/]${pattern}[\\\\/]node_modules(?:[\\\\/]|$)`;
  }),
].join("|"));
// Also skip nested dependency-private `node_modules/**` trees under watched app/root `node_modules/**`.
// Metro resolves dependencies through the top-level search paths; crawling nested package-local copies adds a lot of
// redundant work and frequently hits transient ENOENTs in hoisted/symlinked dependency layouts. React Native's own
// `@react-native/*` packages are an exception: Yarn intentionally keeps packages such as virtualized-lists private to
// React Native, and narrowed Metro runs must still crawl the resolved source files.
// Pierre also declares an ESM-only private theming package. Retain that exact
// subtree (and its scope directory) so Metro can apply its public exports.
// Noble's post-quantum package likewise needs its private Noble dependencies;
// the app's older Noble packages cannot initialize the hybrid KEM.
// A dependency generation's own tree (`.happier/deps/node_modules/<generation>/node_modules`,
// the real path behind every linked node_modules) is a top-level tree, not a nested copy.
const nestedDependencyNodeModulesBlockList =
  /(?<![\\/]\.happier[\\/]deps)[\\/]node_modules[\\/](?!react-native[\\/]node_modules[\\/]@react-native[\\/]|@pierre[\\/]diffs[\\/]node_modules[\\/]@pierre(?:[\\/]theming(?:[\\/]|$)|$)|@noble[\\/]post-quantum[\\/]node_modules[\\/]@noble(?:[\\/]|$)|@expo[\\/]metro[\\/]node_modules[\\/])(?:@[^\\/]+[\\/])?[^\\/]+[\\/]node_modules[\\/]/;
const existingBlockList = config.resolver.blockList;
const inheritedBlockList = Array.isArray(existingBlockList) ? existingBlockList : existingBlockList ? [existingBlockList] : [];
config.resolver.blockList = [
  ...inheritedBlockList,
  testModuleBlockList, projectArtifactsBlockList, nextBuildArtifactsBlockList,
  hstackWebArtifactExportBlockList, packTransientPublicationBlockList, repositoryMetadataBlockList,
  cliRunnerSnapshotsBlockList, typescriptPackageBuildCacheBlockList, packageManagerTransientBlockList,
  workspaceNodeModulesBlockList, nestedDependencyNodeModulesBlockList,
  ...internalWorkspaceDistBlockList,
];

addInternalWorkspaceWatchFolders();

// Stack pins this child to the dependency generation selected immediately before
// spawn. Resolve and watch that immutable tree for the whole Metro lifetime;
// following the checkout's mutable links lets a publication move resolution
// outside the captured file map.
const pinnedDependencyGenerationRoot = String(process.env.HAPPIER_UI_METRO_GENERATION_ROOT ?? '').trim();
const dependencyGenerationRoot = pinnedDependencyGenerationRoot && path.isAbsolute(pinnedDependencyGenerationRoot)
  ? path.resolve(pinnedDependencyGenerationRoot)
  : null;
const rootNodeModules = dependencyGenerationRoot
  ? path.join(dependencyGenerationRoot, 'node_modules')
  : path.resolve(__dirname, "../../node_modules");
const appNodeModules = dependencyGenerationRoot
  ? path.join(dependencyGenerationRoot, path.relative(monorepoRoot, __dirname), 'node_modules')
  : path.resolve(__dirname, "node_modules");

const existingWatchFolders = Array.isArray(config.watchFolders) ? config.watchFolders : [];
config.watchFolders = existingWatchFolders.filter(
  (folder, index, all) => typeof folder === 'string' && folder.length > 0 && all.indexOf(folder) === index,
);
if (dependencyGenerationRoot) {
  for (const folder of [rootNodeModules, appNodeModules]) {
    if (!config.watchFolders.includes(folder)) config.watchFolders.push(folder);
  }
  config.resolver.nodeModulesPaths = [appNodeModules, rootNodeModules];
  // Expo resolves this loader from projectRoot, outside Metro's pinned resolver.
  // Hand it the file from the same generation the watcher already knows.
  const asyncRequireModulePath = config.transformer.asyncRequireModulePath;
  if (asyncRequireModulePath && !path.isAbsolute(asyncRequireModulePath)) {
    config.transformer.asyncRequireModulePath = require.resolve(asyncRequireModulePath, {
      paths: [path.dirname(appNodeModules), dependencyGenerationRoot],
    });
  }
}
// Every source Expo consumer owns an inventory and retained inputs. Finite
// exports and interactive Metro share this transport, not a writable inventory.
const privatePluginUiInventory = String(process.env.HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY ?? '').trim();
if (privatePluginUiInventory && !path.isAbsolute(privatePluginUiInventory)) {
  throw new Error('HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY must be an absolute path');
}
if (privatePluginUiInventory) config.watchFolders.push(path.dirname(privatePluginUiInventory));
const pluginUiAvailabilityRoot = path.resolve(__dirname, 'sources/sync/domains/plugins/availability');
// React Native can be hoisted even when its own dependencies are private.
// Derive both watch roots and lookup paths from the active installation.
const appReactNativeRoot = path.join(appNodeModules, "react-native");
const reactNativeRoot = fs.existsSync(appReactNativeRoot)
  ? appReactNativeRoot
  : path.join(rootNodeModules, "react-native");
const reactNativePrivateNodeModules = path.join(
  fs.existsSync(reactNativeRoot) ? fs.realpathSync(reactNativeRoot) : reactNativeRoot,
  "node_modules",
);
const patchedEnrichedMarkdownStreamingRevealModule =
  "react-native-enriched-markdown/lib/module/web/streamingReveal.js";

function resolvePatchedEnrichedMarkdownModule(moduleName, originModulePath) {
  if (moduleName !== patchedEnrichedMarkdownStreamingRevealModule) return null;
  for (const nodeModulesRoot of [appNodeModules, rootNodeModules]) {
    const candidate = path.resolve(nodeModulesRoot, ...moduleName.split("/"));
    if (fs.existsSync(candidate)) {
      return { type: "sourceFile", filePath: candidate };
    }
  }
  throw createModuleNotFoundError(
    `[Metro] Patched module "${moduleName}" is missing. Run the repository postinstall so the react-native-enriched-markdown patch is installed.`,
    originModulePath,
  );
}
const generatedWorkletsWatchFolders = resolveGeneratedWorkletsWatchFolders() || [];
for (const generatedWorkletsWatchFolder of generatedWorkletsWatchFolders) {
  if (!config.watchFolders.includes(generatedWorkletsWatchFolder)) {
    config.watchFolders.push(generatedWorkletsWatchFolder);
  }
}

// Metro requires that all resolved module files live under either `projectRoot` or `watchFolders` so it can compute
// SHA-1 hashes for caching. In Yarn workspaces, many deps are hoisted to the monorepo root `node_modules/**`.
//
// Default: include the monorepo root `node_modules/**` so hoisted dependencies (e.g. `fbjs`) never fail with
// "Failed to get the SHA-1".
//
// If Watchman is unstable on a machine, the recommended path is to disable Watchman
// (`HAPPIER_UI_METRO_USE_WATCHMAN=0`) rather than excluding hoisted deps from watch roots.
const watchRootNodeModulesSetting = parseEnvBool(process.env.HAPPIER_UI_METRO_WATCH_MONOREPO_ROOT_NODE_MODULES);
if (watchRootNodeModulesSetting === false) {
  config.watchFolders = config.watchFolders.filter((folder) => folder !== rootNodeModules);
}

function resolveHoistedExpoPackageWatchFolders(nodeModulesRoot) {
  const root = String(nodeModulesRoot ?? '').trim();
  if (!root) return [];
  if (String(process.env.HAPPIER_UI_METRO_WATCH_HOISTED_EXPO_PACKAGES ?? '1').trim() === '0') return [];

  try {
    const entries = fs.readdirSync(root, { withFileTypes: true });
    return entries
      .filter((entry) => entry?.isDirectory?.())
      .map((entry) => String(entry.name ?? '').trim())
      .filter((name) => name === 'expo' || name.startsWith('expo-'))
      .map((name) => path.resolve(root, name));
  } catch {
    return [];
  }
}

// Expo packages can be hoisted into the monorepo root `node_modules/**` and ship TypeScript entrypoints.
// Metro needs these files in its watch set to compute SHA-1 hashes during export/build, but we still want
// to avoid watching the entire monorepo `node_modules/**` tree.
const shouldWatchHoistedNodeModuleChildren = !config.watchFolders.includes(rootNodeModules);
const watchedHoistedNodeModuleRoots = shouldWatchHoistedNodeModuleChildren
  ? [
      path.resolve(rootNodeModules, "expo-modules-core"),
      path.resolve(rootNodeModules, "expo-system-ui"),
      ...resolveHoistedExpoPackageWatchFolders(rootNodeModules),
    ].filter((folder) => fs.existsSync(folder))
  : [];
for (const folder of watchedHoistedNodeModuleRoots) {
  if (!config.watchFolders.includes(folder)) {
    config.watchFolders.push(folder);
  }
}

function resolveReactNativePrivatePackageWatchFolders(nodeModulesRoot) {
  const scopeRoot = path.resolve(nodeModulesRoot, "@react-native");
  try {
    return fs.readdirSync(scopeRoot, { withFileTypes: true })
      .filter((entry) => entry?.isDirectory?.())
      .map((entry) => path.resolve(scopeRoot, entry.name))
      .filter((folder) => fs.existsSync(path.resolve(folder, "package.json")));
  } catch {
    return [];
  }
}

const reactNativePrivatePackageWatchFolders =
  resolveReactNativePrivatePackageWatchFolders(reactNativePrivateNodeModules);
for (const folder of reactNativePrivatePackageWatchFolders) {
  if (!config.watchFolders.includes(folder)) {
    config.watchFolders.push(folder);
  }
}

const shouldNarrowWatchFolders = parseEnvBool(process.env.HAPPIER_UI_METRO_NARROW_WATCH_FOLDERS) === true;
const shouldRestoreMinimalNodeModulesPaths =
  shouldNarrowWatchFolders && parseEnvBool(process.env.EXPO_NO_METRO_WORKSPACE_ROOT) === true;
if (shouldRestoreMinimalNodeModulesPaths) {
  const existingNodeModulesPaths = Array.isArray(config.resolver.nodeModulesPaths)
    ? config.resolver.nodeModulesPaths
    : [];
  // In narrowed CI/stack web runs, keep React and other peer singletons pinned to the app/root
  // node_modules search paths. Otherwise Metro can walk into nested package-local node_modules
  // (for example `@react-navigation/native/node_modules/react`) and produce invalid-hook-call
  // failures from duplicate React copies in the web bundle.
  config.resolver.disableHierarchicalLookup = true;
  config.resolver.nodeModulesPaths = [
    appNodeModules,
    reactNativePrivateNodeModules,
    rootNodeModules,
    ...existingNodeModulesPaths,
  ].filter((folder, index, all) => fs.existsSync(folder) && all.indexOf(folder) === index);
}
if (shouldNarrowWatchFolders) {
  const allowedWatchFolders = new Set([
    ...(privatePluginUiInventory ? [path.dirname(privatePluginUiInventory)] : []),
    ...(shouldRestoreMinimalNodeModulesPaths && fs.existsSync(rootNodeModules) ? [rootNodeModules] : []),
    ...internalWorkspaceWatchFolders,
    ...watchedHoistedNodeModuleRoots,
    ...reactNativePrivatePackageWatchFolders,
    ...generatedWorkletsWatchFolders,
  ]);
  config.watchFolders = config.watchFolders.filter((folder) => allowedWatchFolders.has(folder));
  if (shouldRestoreMinimalNodeModulesPaths && fs.existsSync(rootNodeModules) && !config.watchFolders.includes(rootNodeModules)) {
    config.watchFolders.unshift(rootNodeModules);
  }
}

// Captures mount installed entries into real, private node_modules directories.
// Metro resolves those entries to their installed bytes, outside the capture.
// Admit the installed modules roots for every resolution path (including app-
// local and scoped packages), after narrowing, without adding live workspace
// source roots or relying on a package-manager-specific layout/dependency list.
const { resolveInstalledModuleWatchRoots } = require('./scripts/metroInstalledModuleWatchRoots.cjs');
const installedModuleWatchRoots = resolveInstalledModuleWatchRoots([
  appNodeModules, rootNodeModules, ...(config.resolver.nodeModulesPaths ?? []),
]);
for (const folder of installedModuleWatchRoots) {
  const covered = [config.projectRoot, ...config.watchFolders].some(root => {
    const relative = path.relative(root, folder);
    return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
  });
  if (!covered) config.watchFolders.push(folder);
}

// Keep Expo's default workspace watch roots even when Watchman is disabled so the config stays aligned with Expo's
// dependency graph expectations. Large artifact trees are excluded via Metro block lists above instead of removing
// whole workspaces from the watch set.

const nodePathShim = path.resolve(__dirname, "sources/platform/nodeShims/nodePathShim.ts");
const nodeFsPromisesShim = path.resolve(__dirname, "sources/platform/nodeShims/nodeFsPromisesShim.ts");
const nodeFsShim = path.resolve(__dirname, "sources/platform/nodeShims/nodeFsShim.ts");
const nodeUrlShim = path.resolve(__dirname, "sources/platform/nodeShims/nodeUrlShim.ts");
const nodeCryptoShim = path.resolve(__dirname, "sources/platform/nodeShims/nodeCryptoShim.ts");
const nodeOsShim = path.resolve(__dirname, "sources/platform/nodeShims/nodeOsShim.ts");
const nodeEmptyBuiltinShim = path.resolve(__dirname, "sources/platform/nodeShims/nodeEmptyBuiltinShim.ts");
const transformersStub = path.resolve(__dirname, "sources/platform/stubs/huggingfaceTransformersStub.ts");
const fontFaceObserverWebShim = path.resolve(__dirname, "sources/platform/shims/fontFaceObserverWebShim.ts");
const reactNativeWebShim = path.resolve(__dirname, "sources/platform/shims/reactNativeWebShim.ts");
const expoSystemUiWebStub = path.resolve(__dirname, "sources/platform/stubs/expoSystemUiWebStub.ts");
const reactNativeDevToolsSettingsManagerWebStub = path.resolve(__dirname, "sources/platform/stubs/reactNativeDevToolsSettingsManagerWebStub.ts");
const expoAsyncRequireSetupShim = path.resolve(__dirname, "sources/dev/webHmrOptOut/expoAsyncRequireSetupShim.ts");
const expoMessageSocketShim = path.resolve(__dirname, "sources/dev/webHmrOptOut/expoMessageSocketShim.ts");
const workspaceEntryPoint = path.resolve(__dirname, "index.ts");
const nativeEmptyNodeBuiltins = new Set(
  builtinModules.flatMap((moduleName) => [moduleName, `node:${moduleName}`]),
);

function isExpoModuleOrigin(originModulePath, suffixes) {
  const origin = String(originModulePath ?? "");
  if (!origin) return false;

  return suffixes.some((suffix) => {
    const normalizedSuffix = suffix.replace(/\//g, "[\\\\/]");
    const pattern = new RegExp(`[\\\\/]node_modules[\\\\/]expo[\\\\/](?:src|build)[\\\\/]${normalizedSuffix}$`);
    return pattern.test(origin);
  });
}

function isFileBlockedByMetro(blockList, filePath) {
  if (!blockList || !filePath) return false;
  if (blockList instanceof RegExp) return blockList.test(filePath);
  if (Array.isArray(blockList)) return blockList.some((item) => item instanceof RegExp && item.test(filePath));
  return false;
}

function resolveExplicitRelativeImportFromOrigin({ originModulePath, moduleName, blockList, assetExts }) {
  if (typeof originModulePath !== 'string' || originModulePath.length === 0) return null;
  if (typeof moduleName !== 'string' || moduleName.length === 0) return null;
  if (!moduleName.startsWith('.')) return null;

  const ext = path.extname(moduleName);
  if (!ext) return null;
  // Relative assets must go through Metro's asset resolver, including its file-map
  // lookup and platform/scale variants. This shortcut only resolves source files.
  if (assetExts?.has(ext.slice(1))) return null;

  // Respect packages that explicitly import `*.node.js` files but ship a browser mapping
  // (via package.json "browser") that rewrites them to the non-node variant. Our CI/stack
  // fast-path resolver runs before Metro applies those mappings, so emulate the common
  // `*.node.js` -> `*.js` rewrite when the browser file exists.
  let normalizedModuleName = moduleName;
  if (normalizedModuleName.endsWith('.node.js')) {
    const browserVariant = normalizedModuleName.replace(/\.node\.js$/u, '.js');
    const browserCandidate = path.resolve(path.dirname(originModulePath), browserVariant);
    if (!isFileBlockedByMetro(blockList, browserCandidate) && fs.existsSync(browserCandidate)) {
      normalizedModuleName = browserVariant;
    }
  }

  const candidate = path.resolve(path.dirname(originModulePath), normalizedModuleName);
  if (isFileBlockedByMetro(blockList, candidate)) return null;
  if (fs.existsSync(candidate)) return candidate;
  return resolveInternalWorkspaceSourceImport(candidate, blockList);
}

function resolveInternalWorkspaceRelativeSourceImportFromOrigin({ originModulePath, moduleName, blockList }) {
  if (typeof originModulePath !== "string" || originModulePath.length === 0) return null;
  if (typeof moduleName !== "string" || !moduleName.startsWith(".")) return null;

  const candidate = path.resolve(path.dirname(originModulePath), moduleName);
  if (isFileBlockedByMetro(blockList, candidate)) return null;
  return resolveInternalWorkspaceSourceImport(candidate, blockList);
}

function resolvePackageSourceExportTarget(entry, platform) {
  // Direct authored exports are valid, but publication filenames never imply a source target.
  if (typeof entry === "string" && entry.length > 0) {
    return entry.replace(/\\/g, "/").replace(/^\.\//u, "").startsWith("dist/") ? null : entry;
  }
  if (!entry || typeof entry !== "object") return null;

  const platformCondition = platform === "web"
    ? entry.browser
    : platform
      ? entry["react-native"]
      : null;
  const platformCandidate = resolvePackageSourceExportTarget(platformCondition, platform);
  if (platformCandidate) return platformCandidate;

  const platformPublication = typeof platformCondition === "string"
    ? platformCondition
    : platformCondition?.default ?? platformCondition?.import ?? platformCondition?.require;
  const defaultPublication = entry.default ?? entry.import ?? entry.require;
  if (platformPublication && platformPublication !== defaultPublication) {
    throw new Error(`Workspace ${platform === "web" ? "browser" : "react-native"} export must declare its own happier-source target`);
  }

  const sourceCandidate = resolvePackageSourceExportTarget(entry["happier-source"], platform);
  if (sourceCandidate) return sourceCandidate;

  const candidate =
    entry.default ??
    entry.import ??
    entry.require ??
    null;
  return resolvePackageSourceExportTarget(candidate, platform);
}

function isInternalWorkspaceSourcePath(filePath) {
  if (typeof filePath !== "string" || filePath.length === 0) return false;
  // Visit this path's ancestors instead of scanning every workspace source root.
  let candidate = path.resolve(filePath);
  while (true) {
    if (internalWorkspaceSourceRoots.has(candidate)) return true;
    const parent = path.dirname(candidate);
    if (parent === candidate) return false;
    candidate = parent;
  }
}

function resolveExistingSourceCandidate(basePath, blockList) {
  const candidates = [
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.js`,
    `${basePath}.jsx`,
    `${basePath}.mts`,
    `${basePath}.cts`,
  ];
  for (const candidate of candidates) {
    if (isFileBlockedByMetro(blockList, candidate)) continue;
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function resolveInternalWorkspaceSourceImport(candidate, blockList) {
  const ext = path.extname(candidate);
  if (ext !== ".js" && ext !== ".mjs" && ext !== ".cjs") return null;
  if (!isInternalWorkspaceSourcePath(candidate)) return null;
  const basePath = candidate.slice(0, -ext.length);
  return resolveExistingSourceCandidate(basePath, blockList);
}

/**
 * Generated app-bundled Plugin UI inventories use this deliberately private
 * package-exported specifier shape for static bytes. The package remains
 * private and this resolver never resolves source code: only a real file under
 * one bundled plugin's verified `dist/happier-plugin-ui` tree can become a
 * Metro asset.
 */
function resolveBundledPluginUiArtifactAsset(moduleName) {
  if (typeof moduleName !== "string") return null;
  const segments = moduleName.split("/");
  if (
    segments.length < 4
    || segments[0] !== "@happier-dev"
    || !segments[1].startsWith("plugins-")
    || segments[2] !== "happier-plugin-ui"
  ) {
    return null;
  }

  const relativeSegments = segments.slice(3);
  if (relativeSegments.some((segment) => !segment || segment === "." || segment === ".." || segment.includes("\\"))) {
    return null;
  }

  const packageName = `${segments[0]}/${segments[1]}`;
  const packageRoot = internalWorkspacePackages.get(packageName);
  if (!packageRoot) return null;

  const artifactRoot = path.resolve(packageRoot, "dist", "happier-plugin-ui");
  const candidatePath = path.resolve(artifactRoot, ...relativeSegments);
  try {
    const realArtifactRoot = fs.realpathSync(artifactRoot);
    const realCandidatePath = fs.realpathSync(candidatePath);
    if (
      realCandidatePath === realArtifactRoot
      || !realCandidatePath.startsWith(`${realArtifactRoot}${path.sep}`)
      || !fs.statSync(realCandidatePath).isFile()
    ) {
      return null;
    }
    return { type: "assetFiles", filePaths: [realCandidatePath] };
  } catch {
    return null;
  }
}

function resolveInternalWorkspacePackageExport(moduleName, blockList, platform, context) {
  if (typeof moduleName !== "string" || !moduleName.startsWith("@happier-dev/")) return null;

  const parts = moduleName.split("/");
  if (parts.length < 2) return null;
  const packageName = parts.length >= 2 ? `${parts[0]}/${parts[1]}` : moduleName;
  const subpath = parts.length > 2 ? parts.slice(2).join("/") : "";
  const packageRoot = internalWorkspacePackages.get(packageName);
  if (!packageRoot) return null;
  const packageJsonPath = path.resolve(packageRoot, "package.json");
  // Metro owns manifest caching and invalidates it on file-map changes.
  // Standalone resolver callers without that context keep uncached reads.
  const packageJson = typeof context?.getPackage === "function"
    ? context.getPackage(packageJsonPath)
    : safeReadJson(packageJsonPath);
  if (!packageJson || typeof packageJson !== "object") return null;
  const exportKey = subpath.length > 0 ? `./${subpath}` : ".";
  const exportsMap = packageJson.exports;
  // Subpath maps use the repository's single Node-precedence matcher (exact key, then `*` patterns).
  const exportMatch = exportsMap && typeof exportsMap === "object" && Object.keys(exportsMap).some((key) => key.startsWith("."))
    ? matchPackageExport(exportsMap, exportKey) : null;
  const exportEntry = exportMatch?.declaration ?? (subpath.length === 0 ? packageJson.main : null);
  if (!exportEntry) return null;
  const exportTarget = substitutePackageExportTarget(resolvePackageSourceExportTarget(exportEntry, platform), exportMatch?.replacement);
  if (!exportTarget) {
    throw new Error(`Workspace export ${moduleName} must declare a happier-source target for ${platform ?? "default"}`);
  }

  const candidate = path.resolve(packageRoot, exportTarget);
  if (isFileBlockedByMetro(blockList, candidate) || !fs.existsSync(candidate)) {
    throw new Error(`Workspace source target is unavailable: ${moduleName} -> ${exportTarget}`);
  }
  return candidate;
}

// Metro classifies a specifier as an asset when ANY dot-suffix of its basename is a configured asset
// extension (`metro-resolver/src/utils/isAssetFile`), which does not distinguish a file extension from
// the tail of a package NAME. `artifactOnlyAssetExts` therefore shadows every bare npm package whose name ends
// in `.bundle`/`.map` — `array.prototype.map`, a runtime dependency of `promise.allsettled`, is such a
// package. Those specifiers take metro-resolver's asset branch, and `DependencyGraph.resolveAsset`
// keeps any file-map entry with a truthy `realPath`, including the package DIRECTORY. Metro then
// converts that asset resolution to `{ type: "sourceFile", filePath: <directory> }` and
// `Transformer.transformFile` fails with "Failed to get the SHA-1 for: <directory>".
//
// Withhold the artifact-only extensions for exactly those package names so normal package resolution
// applies. Subpath asset requests such as `@happier-dev/plugins-x/happier-plugin-ui/**/*.chunk.bundle.map`
// keep them, because the collision is in the package name segment only.
function getBarePackageName(moduleName) {
  if (typeof moduleName !== "string" || moduleName.length === 0) return null;
  if (moduleName.startsWith(".") || path.isAbsolute(moduleName)) return null;
  const segments = moduleName.split("/");
  if (moduleName.startsWith("@")) {
    return segments.length >= 2 && segments[0] && segments[1] ? `${segments[0]}/${segments[1]}` : null;
  }
  return segments[0] || null;
}

function resolvePackageNameShadowedByArtifactAssetExt(context, moduleName) {
  const assetExts = context?.assetExts;
  if (!(assetExts instanceof Set)) return context;
  const packageName = getBarePackageName(moduleName);
  if (packageName == null) return context;
  if (!artifactOnlyAssetExts.some((ext) => packageName.endsWith(`.${ext}`))) return context;

  const narrowedAssetExts = new Set(assetExts);
  for (const ext of artifactOnlyAssetExts) narrowedAssetExts.delete(ext);
  return { ...context, assetExts: narrowedAssetExts };
}

const defaultResolveRequest = config.resolver.resolveRequest;
const shikiGrammarRegistryPath = require('./scripts/shikiGrammarRegistry.cjs').resolveShikiGrammarRegistry(__dirname);
const resolveAppRequest = (context, moduleName, platform) => {
  const webProductionRouterCtx = resolveWebProductionRouterCtx(moduleName, platform, { excluded: webProductionDevRoutesExcluded });
  if (webProductionRouterCtx) return webProductionRouterCtx;
  const webZodLocalesShim = resolveWebZodLocalesShim(moduleName, context?.originModulePath, platform);
  if (webZodLocalesShim) return webZodLocalesShim;
  if (platform === 'web' && isSvgAndroidTouchSoundImport(moduleName, context?.originModulePath)) {
    return { type: 'empty' };
  }
  if (platform === 'web' && context?.originModulePath && moduleName.startsWith('.')
    && path.resolve(path.dirname(context.originModulePath), moduleName) === shikiGrammarRegistryPath) {
    return { type: 'sourceFile', filePath: path.join(__dirname,
      'sources/components/ui/code/highlighting/shiki/shikiGrammarRegistry.web.ts') };
  }
  const inventoryImportPath = privatePluginUiInventory
    ? moduleName.startsWith('@/')
      ? path.resolve(__dirname, 'sources', moduleName.slice(2))
      : path.isAbsolute(moduleName)
        ? path.normalize(moduleName)
        : moduleName.startsWith('.') && context?.originModulePath
          ? path.resolve(path.dirname(context.originModulePath), moduleName)
          : null
    : null;
  if (privatePluginUiInventory
    && [path.join(pluginUiAvailabilityRoot, 'generatedBundledPluginUiArtifacts'),
      path.join(pluginUiAvailabilityRoot, 'generatedBundledPluginUiArtifacts.js')].includes(inventoryImportPath)) {
    if (!fs.existsSync(privatePluginUiInventory)) {
      throw createModuleNotFoundError('Prepared Plugin UI inventory is missing', context?.originModulePath);
    }
    return { type: 'sourceFile', filePath: privatePluginUiInventory };
  }
  // Unistyles' Babel-generated component requires otherwise select its source
  // exports, while theme setup imports the packaged ESM runtime. Both must use
  // the same exported implementation or the rendered tree has no active theme.
  // Its nested component packages also expose a native source main field.
  if (platform === "web" && /^react-native-unistyles(?:\/|$)/u.test(moduleName)) {
    context = {
      ...context,
      isESMImport: true,
      mainFields: context.mainFields.filter((field) => field !== "react-native"),
    };
  }
  // Resolve runtime peers from the app, preserving Metro platform/export rules.
  // Hoisted dependencies must not introduce their own React or native renderers.
  if (/^(react|react-dom|react-native)(?:\/|$)/u.test(moduleName)) {
    context = { ...context, originModulePath: workspaceEntryPoint };
  }
  // Keep the installed private dependency for these importers while leaving
  // hierarchical lookup disabled and peer singletons pinned to the app.
  const packageName = getBarePackageName(moduleName);
  const originModulePath = context?.originModulePath ?? "";
  const privateDependencyOwner = packageName === "@pierre/theming"
    ? originModulePath.match(/^(.*[\\/]node_modules[\\/]@pierre[\\/]diffs)[\\/]/u)?.[1]
    : packageName === "entities" && context?.disableHierarchicalLookup
      ? originModulePath.match(/^(.*[\\/]node_modules[\\/](?:parse5|htmlparser2|dom-serializer))[\\/]/u)?.[1]
      : null;
  if (privateDependencyOwner) {
    context = {
      ...context,
      nodeModulesPaths: [path.join(privateDependencyOwner, "node_modules"), ...(context.nodeModulesPaths ?? [])],
    };
  }
  // Keep the installed version of Noble's private dependency graph in narrowed
  // builds, while React and other peers still resolve through the app roots.
  if (context?.disableHierarchicalLookup && moduleName.startsWith("@noble/")
    && /[\\/]node_modules[\\/]@noble[\\/]/u.test(context.originModulePath ?? "")) {
    context = { ...context, disableHierarchicalLookup: false };
  }
  // Expo CLI normally projects this platform fact before delegating to Metro,
  // but other legitimate consumers of the canonical config (release/proof
  // builders using Metro's public runBuild API) reach this resolver directly.
  // Metro's raw default is `true` on every platform, which makes a web build
  // prefer `.native.*` files and can initialize React Native's native bridge in
  // Chromium. Keep the decision at the app's one resolver owner so every web
  // build has identical platform semantics regardless of its driver.
  if (platform === "web" && context?.preferNativePlatform !== false) {
    context = { ...context, preferNativePlatform: false };
  }
  const generatedWorkletResolution = resolveGeneratedWorkletModule(moduleName, context?.originModulePath);
  if (generatedWorkletResolution) return generatedWorkletResolution;

  // This is an intentionally patched private file, not a package export. Resolve it by its
  // verified install path before Metro applies package-export validation (which fails on Windows).
  const patchedEnrichedMarkdownResolution = resolvePatchedEnrichedMarkdownModule(moduleName, context?.originModulePath);
  if (patchedEnrichedMarkdownResolution) return patchedEnrichedMarkdownResolution;

  let resolvedModuleName = moduleName;
  // Mermaid and enriched Markdown share one web renderer. Select its ESM
  // entry through Metro so it stays in the generation the file map watches.
  if (platform === "web" && moduleName === "katex") {
    resolvedModuleName = "katex/dist/katex.mjs";
  }
  // Fix event-target-shim/index import - exports define "." not "./index"
  if (moduleName === "event-target-shim/index") {
    resolvedModuleName = "event-target-shim";
  }
  // Exclude browser-only SDKs and unused React component re-exports from native
  // (iOS/Android) bundles while preserving normal web resolution:
  // - react-native-purchases requires ./browser/nativeModule (1.10 MB web billing UMD)
  //   even though native iOS/Android uses NativeModules.RNPurchases.
  // - @sentry/react-native re-exports browser session replay via @sentry/browser;
  //   native iOS/Android uses native mobileReplayIntegration(), not @sentry/replay.
  // - @livekit/react-native root barrel re-exports React UI hooks/components
  //   (@livekit/components-react) that Happier never imports; native voice only calls
  //   registerGlobals().
  if (platform !== "web") {
    const origin = String(context?.originModulePath ?? "");
    if (
      resolvedModuleName === "@revenuecat/purchases-js-hybrid-mappings"
      || resolvedModuleName.startsWith("@revenuecat/purchases-js-hybrid-mappings/")
      || (
        (resolvedModuleName === "./browser/nativeModule" || resolvedModuleName === "./browser/nativeModule.js")
        && /[\\/]node_modules[\\/]react-native-purchases[\\/]/u.test(origin)
      )
    ) {
      return { type: "empty" };
    }
    if (/^@sentry(?:-internal)?\/replay(?:-canvas)?(?:\/|$)/u.test(resolvedModuleName)) {
      return { type: "empty" };
    }
    if (
      resolvedModuleName === "@livekit/components-react"
      || resolvedModuleName.startsWith("@livekit/components-react/")
      || (
        (
          resolvedModuleName === "./hooks"
          || resolvedModuleName === "./components/BarVisualizer"
          || resolvedModuleName === "./components/LiveKitRoom"
        )
        && /[\\/]node_modules[\\/]@livekit[\\/]react-native[\\/]/u.test(origin)
      )
    ) {
      return { type: "empty" };
    }
  }
  const bundledPluginUiArtifactAsset = resolveBundledPluginUiArtifactAsset(resolvedModuleName);
  if (bundledPluginUiArtifactAsset) return bundledPluginUiArtifactAsset;

  const localeAsset = resolveLocaleAsset(config.projectRoot, context.originModulePath, resolvedModuleName);
  if (localeAsset) return localeAsset;

  const internalWorkspaceRelativeSourceImport = resolveInternalWorkspaceRelativeSourceImportFromOrigin({
    originModulePath: context?.originModulePath,
    moduleName: resolvedModuleName,
    blockList: config.resolver.blockList,
  });
  if (internalWorkspaceRelativeSourceImport) {
    return { type: "sourceFile", filePath: internalWorkspaceRelativeSourceImport };
  }

  if (process.env.CI || isStackRun) {
    const explicit = resolveExplicitRelativeImportFromOrigin({
      originModulePath: context?.originModulePath,
      moduleName: resolvedModuleName,
      blockList: config.resolver.blockList,
      assetExts: context?.assetExts,
    });
    if (explicit) {
      return { type: "sourceFile", filePath: explicit };
    }
  }

  const internalWorkspacePackagePath = resolveInternalWorkspacePackageExport(
    resolvedModuleName,
    config.resolver.blockList,
    platform,
    context,
  );
  if (internalWorkspacePackagePath) {
    return { type: "sourceFile", filePath: internalWorkspacePackagePath };
  }

  // Per-tab web QA opt-out: allow disabling Fast Refresh/HMR on specific browser tabs (via sessionStorage),
  // without turning it off for all connected clients.
  //
  // Expo's web dev runtime enables Fast Refresh/HMR by importing `expo/src/async-require/setup` very early
  // (via `expo/src/winter/runtime.ts`). We shim that module on web so it can consult a per-tab flag and
  // initialize the HMR client with `isEnabled=false` when opted out (keeps bundle splitting working).
  if (
    platform === "web" &&
    resolvedModuleName === "../async-require/setup" &&
    isExpoModuleOrigin(context?.originModulePath, ["winter/runtime\\.(ts|js)"])
  ) {
    return { type: "sourceFile", filePath: expoAsyncRequireSetupShim };
  }

  // Expo also opens a reload socket from Expo.fx.tsx. Intercept that path too so per-tab QA opt-out
  // suppresses full-page reload commands, not just Fast Refresh/HMR patch delivery.
  if (
    platform === "web" &&
    resolvedModuleName === "./async-require/messageSocket" &&
    isExpoModuleOrigin(context?.originModulePath, ["Expo\\.fx\\.(tsx|js)"])
  ) {
    return { type: "sourceFile", filePath: expoMessageSocketShim };
  }

  if (
    platform === "web" &&
    (resolvedModuleName === "./apps/ui/index.ts" || resolvedModuleName === "apps/ui/index.ts")
  ) {
    return { type: "sourceFile", filePath: workspaceEntryPoint };
  }

  // Browser Kokoro/ORT runtime support has been removed from the active web bundle.
  // Fail closed at the resolver boundary so transitive dependencies cannot pull the
  // old browser runtime back into export/build flows.
  if (
    platform === "web" &&
    (
      resolvedModuleName === "kokoro-js" ||
      resolvedModuleName.startsWith("kokoro-js/") ||
      resolvedModuleName === "onnxruntime-web" ||
      resolvedModuleName.startsWith("onnxruntime-web/")
    )
  ) {
    return { type: "empty" };
  }

  // On web, Expo aliases `react-native` to `react-native-web`, which does not export
  // `unstable_batchedUpdates`. Some libraries (e.g. `@legendapp/list`) import it from
  // `react-native` and crash at runtime. Use a shim that re-exports RNW + adds the missing API.
  if (platform === "web" && resolvedModuleName === "react-native") {
    return { type: "sourceFile", filePath: reactNativeWebShim };
  }

  if (
    platform === "web" &&
    (resolvedModuleName === "@huggingface/transformers" ||
      resolvedModuleName.startsWith("@huggingface/transformers/"))
  ) {
    return { type: "sourceFile", filePath: transformersStub };
  }

  // expo-font uses fontfaceobserver on web with a hard-coded timeout; in practice this can
  // surface as unhandled errors. Use a web-safe shim that avoids throwing on timeouts.
  if (platform === "web" && resolvedModuleName === "fontfaceobserver") {
    return { type: "sourceFile", filePath: fontFaceObserverWebShim };
  }

  // `expo-system-ui` is native-focused; the web bundle does not need to depend on it.
  if (platform === "web" && resolvedModuleName === "expo-system-ui") {
    return { type: "sourceFile", filePath: expoSystemUiWebStub };
  }

  if (
    platform === "web" &&
    resolvedModuleName === "../../src/private/devsupport/rndevtools/ReactDevToolsSettingsManager" &&
    /[\\/]node_modules[\\/]react-native[\\/]Libraries[\\/]Core[\\/]setUpReactDevTools\.js$/u.test(String(context?.originModulePath ?? ""))
  ) {
    return { type: "sourceFile", filePath: reactNativeDevToolsSettingsManagerWebStub };
  }

  if (moduleName === "path") {
    return { type: "sourceFile", filePath: nodePathShim };
  }
  if (moduleName === "node:fs/promises" || moduleName === "fs/promises") {
    return { type: "sourceFile", filePath: nodeFsPromisesShim };
  }
  if (moduleName === "node:fs" || moduleName === "fs") {
    return { type: "sourceFile", filePath: nodeFsShim };
  }
  if (moduleName === "node:path") {
    return { type: "sourceFile", filePath: nodePathShim };
  }
  if (moduleName === "node:url") {
    return { type: "sourceFile", filePath: nodeUrlShim };
  }
  if (moduleName === "node:crypto") {
    // `node:crypto` is imported by vitest-only `*.node.ts` platform variants
    // (e.g. cryptoRandom.node.ts). Metro scans those files during haste-map
    // build even though they're never imported from RN code, so the resolver
    // has to map the bare `node:crypto` specifier to an empty stub. The RN
    // runtime never reaches this — it uses expo-crypto via the sibling .ts.
    return { type: "sourceFile", filePath: nodeCryptoShim };
  }
  if (moduleName === "node:os" || moduleName === "os") {
    return { type: "sourceFile", filePath: nodeOsShim };
  }
  if (platform !== "web" && nativeEmptyNodeBuiltins.has(moduleName)) {
    // A bare Node-builtin NAME can also be a real installed npm package that ships a
    // browser/RN implementation (`events`; `punycode` is required by
    // whatwg-url's url-state-machine; also
    // buffer/process/util/...). Stubbing those to the empty shim breaks their
    // consumers at runtime ("Super expression must either be null or a function",
    // "Cannot read property 'decode' of undefined"). Prefer normal npm resolution for
    // bare names and only fall back to the empty shim for genuinely-unavailable
    // builtins. `node:`-prefixed specifiers always mean the builtin — keep stubbing.
    if (!moduleName.startsWith("node:")) {
      const builtinNameResolvers = [defaultResolveRequest, context?.resolveRequest];
      for (const resolveCandidate of builtinNameResolvers) {
        if (typeof resolveCandidate !== "function") continue;
        try {
          const resolvedBuiltinPackage = resolveCandidate(context, moduleName, platform);
          if (resolvedBuiltinPackage != null && resolvedBuiltinPackage.type !== "empty") {
            return resolvedBuiltinPackage;
          }
        } catch {
          // Not installed as a real package — fall through to the empty shim.
        }
      }
    }
    return { type: "sourceFile", filePath: nodeEmptyBuiltinShim };
  }

  const canTryNodeResolveFallback =
    typeof resolvedModuleName === "string" &&
    !resolvedModuleName.startsWith(".") &&
    !path.isAbsolute(resolvedModuleName) &&
    resolvedModuleName !== "happier";
  let lastResolutionError = null;

  const resolutionContext = resolvePackageNameShadowedByArtifactAssetExt(context, resolvedModuleName);

  if (typeof defaultResolveRequest === "function") {
    try {
      const resolved = defaultResolveRequest(resolutionContext, resolvedModuleName, platform);
      if (resolved != null) return resolved;
    } catch (error) {
      lastResolutionError = error;
      if (!canTryNodeResolveFallback) throw error;
    }
  }

  if (typeof resolutionContext.resolveRequest === "function") {
    try {
      const resolved = resolutionContext.resolveRequest(resolutionContext, resolvedModuleName, platform);
      if (resolved != null) return resolved;
    } catch (error) {
      lastResolutionError = error;
      if (!canTryNodeResolveFallback) throw error;
    }
  }

  // If Metro cannot resolve a package and we are running without crawling `node_modules` as a watch folder,
  // fall back to Node's resolution rooted at the monorepo `node_modules`. This keeps stack/runtime builds
  // working on machines without Watchman, without scanning the entire `node_modules/**` tree.
  if (canTryNodeResolveFallback) {
    try {
      const resolved = require.resolve(resolvedModuleName, {
        paths: [appNodeModules, reactNativePrivateNodeModules, rootNodeModules],
      });
      return { type: "sourceFile", filePath: resolved };
    } catch (error) {
      lastResolutionError = error;
    }
  }

  if (lastResolutionError) {
    throw lastResolutionError;
  }

  throw createModuleNotFoundError(
    `Unable to resolve module "${resolvedModuleName}" for platform "${platform ?? "unknown"}".`,
    context?.originModulePath,
  );
};

const refuseStubbedFirstPartyNodeBuiltin = createNodeBuiltinBoundary({
  repoRoot: monorepoRoot,
  stubDirectory: path.dirname(nodeEmptyBuiltinShim),
});
config.resolver.resolveRequest = (context, moduleName, platform) =>
  refuseStubbedFirstPartyNodeBuiltin(context, moduleName, platform, resolveAppRequest(context, moduleName, platform));

// A source Expo owns its inventory for its entire serving lifetime. Reuse
// Metro's change feed and the startup producer for managed and standalone dev.
config.watcher.unstable_processFileChanges = (processChanges, signal) =>
  processMetroDependencyChanges(config.projectRoot, processChanges, signal);

const enhanceMiddleware = config.server.enhanceMiddleware;
config.server.enhanceMiddleware = (middleware, metroServer) => {
  protectMetroDependencyConsumption(metroServer, config.projectRoot);
  const upstream = enhanceMiddleware ? enhanceMiddleware(middleware, metroServer) : middleware;
  let enhanced = upstream;
  // Expo disables Metro watching in CI, including finite source exports.
  // Their inventory is already prepared and must not start a live producer.
  if (privatePluginUiInventory && !parseBooleanEnv('CI', false)) {
    const refresh = import(require('node:url').pathToFileURL(path.join(__dirname, 'scripts/ensureWorkspacePackagesBuilt.mjs')).href)
      .then(({ watchUiSourcePluginInventory }) => watchUiSourcePluginInventory({ metroServer, metroConfig: config, uiPackageDir: __dirname }));
    void refresh.catch(error => console.error('[plugin-ui] source inventory watcher failed:', error));
    const end = metroServer.end.bind(metroServer);
    metroServer.end = async () => {
      try { await (await refresh).close(); } finally { await end(); }
    };
    enhanced = (req, res, next) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname === SOURCE_UI_STATUS_PATH) {
        void writeSourceUiStatus(res, async () => (await refresh).ready());
        return;
      }
      const isArtifactPath = value => artifactOnlyAssetExts.some(ext => value.endsWith(`.${ext}`));
      // Expo serves artifact assets through this query route. Ordinary images
      // do not consume the plugin inventory and must not re-read its byte graph.
      const assetPath = url.searchParams.get('unstable_path')?.split('?')[0] ?? '';
      const inventoryRequest = isArtifactPath(url.pathname) || url.pathname.endsWith('.assets')
        || (/^\/assets(?:\/|$)/.test(url.pathname) && isArtifactPath(assetPath));
      if (!inventoryRequest) return upstream(req, res, next);
      void refresh.then(owner => owner.ready()).then(() => upstream(req, res, next), next);
    };
  }
  const artifactAssetResponse = createArtifactAssetResponse(enhanced, artifactOnlyAssetExts);
  return (req, res, next) => {
    selectNativeBundleResponse(req);
    // Remove this diagnostic once the caller of platform-less bundle requests is fixed.
    const requestUrl = req.url ?? '/';
    if (requestUrl.split('?')[0].endsWith('.bundle')) {
      let url;
      try { url = new URL(requestUrl, 'http://localhost'); } catch { /* Diagnostics must not reject malformed URLs. */ }
      if (url?.pathname.endsWith('.bundle') && !url.searchParams.has('platform')) {
        const userAgent = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : '';
        const userAgentFamily = /\b(?:Mozilla|Chrome|Safari|Firefox|Edg)\//i.test(userAgent) ? 'browser'
          : /^curl(?:\/|\s|$)/i.test(userAgent) ? 'curl'
            : /\b(?:node(?:\.js)?|undici)(?:\/|\s|$)/i.test(userAgent) ? 'node' : 'other';
        const forwarded = typeof req.headers['x-forwarded-for'] === 'string'
          ? req.headers['x-forwarded-for'].split(',')[0].trim() : '';
        let callerHost = isIP(forwarded) ? forwarded : null;
        if (!callerHost && typeof req.headers.referer === 'string') {
          try { callerHost = new URL(req.headers.referer).host || null; } catch { /* No usable referer host. */ }
        }
        const readFlag = name => {
          const value = url.searchParams.get(name);
          return value === 'true' || value === '1' ? true : value === 'false' || value === '0' ? false : null;
        };
        console.info('[metro-request-attribution] ' + JSON.stringify({
          path: url.pathname, userAgentFamily, callerHost, lazy: readFlag('lazy'), modulesOnly: readFlag('modulesOnly'),
        }));
      }
    }
    return artifactAssetResponse(req, res, next);
  };
};

module.exports = config;
