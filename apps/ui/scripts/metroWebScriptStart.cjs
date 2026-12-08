'use strict';

// What an exported web script does at its top level. V8 collects source positions for every
// frame of the first captured stack, and a script's top-level frame stays live under everything
// it calls: one stack captured during module evaluation re-parses the whole entry script
// (1.1-1.2 s on the cut 84 entry). Neither statement below keeps or captures that frame.
// Development and native bundles are returned untouched.

const path = require('node:path');

const SENTRY_DEBUG_ID_MODULE_PATH = '__debugid__';
const SENTRY_STACK_KEY = '(new Error).stack';
// One Chrome-format frame naming the executing script. Sentry parses registration keys with the
// client's stack parser and keeps the frame's filename, so this resolves to the same filename a
// captured stack would. Scripts without a script element (workers) keep the captured stack.
const SCRIPT_URL_STACK_KEY = '("undefined"!=typeof document&&document.currentScript&&document.currentScript.src'
  + '?"Error\\n    at "+document.currentScript.src+":1:1":(new Error).stack)';
// Only top-level root and route-group layouts (e.g. `sources/app/_layout.tsx` and
// `sources/app/(app)/_layout.tsx`) load with every route. Nested feature layouts
// (`settings/**`, `dev/`, `embed/`, `setup/`, `session/[id]/`) must not force their
// feature-only shared chunks into `index.html` `<link rel="preload">` tags on cold boot.
const ROOT_DOCUMENT_LAYOUT_RELATIVE_PATTERN = /^(?:(?:sources\/)?app\/)?(?:\([^/]+\)\/)?_layout\.[cm]?[jt]sx?$/;

function isProductionWebClient(graph) {
  const options = graph?.transformOptions;
  return options?.platform === 'web' && options.dev === false
    && (options.customTransformOptions?.environment ?? 'client') === 'client';
}

function isRootDocumentLayoutModule(modulePath, projectRoot) {
  if (typeof modulePath !== 'string' || modulePath.length === 0) return false;
  const normalizedModule = modulePath.replaceAll('\\', '/');
  let relative = normalizedModule;
  if (typeof projectRoot === 'string' && projectRoot.length > 0) {
    const rel = path.relative(projectRoot, modulePath).replaceAll('\\', '/');
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      relative = rel;
    }
  }
  return ROOT_DOCUMENT_LAYOUT_RELATIVE_PATTERN.test(relative);
}

/** Narrows exported SPA `<link rel="preload" as="script">` markers to root/group layouts only. */
function narrowDocumentPreloadsToRootLayouts(result, projectRoot) {
  if (!result || !Array.isArray(result.artifacts)) return result;
  const rootLayoutRequires = new Set();
  let foundRootLayout = false;
  for (const asset of result.artifacts) {
    if (asset?.type !== 'js' || !asset.metadata?.isAsync) continue;
    const modulePaths = asset.metadata.modulePaths;
    if (!Array.isArray(modulePaths)) continue;
    if (modulePaths.some((modulePath) => isRootDocumentLayoutModule(modulePath, projectRoot))) {
      foundRootLayout = true;
      for (const req of asset.metadata.requires ?? []) {
        rootLayoutRequires.add(req);
      }
    }
  }
  if (!foundRootLayout) return result;
  let changed = false;
  const artifacts = result.artifacts.map((asset) => {
    if (asset?.type !== 'js' || asset.metadata?.preloadWithDocument !== true) return asset;
    if (rootLayoutRequires.has(asset.filename)) return asset;
    changed = true;
    return {
      ...asset,
      metadata: {
        ...asset.metadata,
        preloadWithDocument: false,
      },
    };
  });
  return changed ? { ...result, artifacts } : result;
}

/** Runs the entry's modules from a microtask: before any other task, with the script's top-level frame gone. */
function runWebModulesFromMicrotask(customSerializer) {
  const serializer = (entryPoint, preModules, graph, options) => {
    if (!isProductionWebClient(graph)) {
      return customSerializer(entryPoint, preModules, graph, options);
    }
    const nextOptions = {
      ...options,
      getRunModuleStatement: (moduleId, globalPrefix) =>
        `queueMicrotask(function(){${options.getRunModuleStatement(moduleId, globalPrefix)}});`,
    };
    const result = customSerializer(entryPoint, preModules, graph, nextOptions);
    if (!options?.serializerOptions?.exporting) return result;
    return Promise.resolve(result).then((serialized) =>
      narrowDocumentPreloadsToRootLayouts(serialized, options.projectRoot),
    );
  };
  // Expo reads its own markers back from the configured serializer.
  return Object.assign(serializer, customSerializer);
}

/** Asset plugin placed after Sentry's: registers each web script's debug id under its script URL. */
function keyWebDebugIdsByScriptUrl({ graph, premodules, debugId }) {
  if (!debugId || !isProductionWebClient(graph)) return premodules;
  const index = premodules.findIndex(module => module.path === SENTRY_DEBUG_ID_MODULE_PATH);
  const registration = premodules[index]?.output[0];
  if (!registration?.data.code.includes(SENTRY_STACK_KEY)) {
    throw new Error('Sentry debug-id registration changed shape; update apps/ui/scripts/metroWebScriptStart.cjs');
  }
  const code = registration.data.code.replace(SENTRY_STACK_KEY, SCRIPT_URL_STACK_KEY);
  const next = [...premodules];
  next[index] = {
    ...premodules[index],
    getSource: () => Buffer.from(code),
    output: [{ ...registration, data: { ...registration.data, code } }],
  };
  return next;
}

module.exports = { keyWebDebugIdsByScriptUrl, runWebModulesFromMicrotask };
