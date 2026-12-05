'use strict';

// What an exported web script does at its top level. V8 collects source positions for every
// frame of the first captured stack, and a script's top-level frame stays live under everything
// it calls: one stack captured during module evaluation re-parses the whole entry script
// (1.1-1.2 s on the cut 84 entry). Neither statement below keeps or captures that frame.
// Development and native bundles are returned untouched.

const SENTRY_DEBUG_ID_MODULE_PATH = '__debugid__';
const SENTRY_STACK_KEY = '(new Error).stack';
// One Chrome-format frame naming the executing script. Sentry parses registration keys with the
// client's stack parser and keeps the frame's filename, so this resolves to the same filename a
// captured stack would. Scripts without a script element (workers) keep the captured stack.
const SCRIPT_URL_STACK_KEY = '("undefined"!=typeof document&&document.currentScript&&document.currentScript.src'
  + '?"Error\\n    at "+document.currentScript.src+":1:1":(new Error).stack)';

function isProductionWebClient(graph) {
  const options = graph?.transformOptions;
  return options?.platform === 'web' && options.dev === false
    && (options.customTransformOptions?.environment ?? 'client') === 'client';
}

/** Runs the entry's modules from a microtask: before any other task, with the script's top-level frame gone. */
function runWebModulesFromMicrotask(customSerializer) {
  const serializer = (entryPoint, preModules, graph, options) => customSerializer(entryPoint, preModules, graph,
    isProductionWebClient(graph)
      ? {
        ...options,
        getRunModuleStatement: (moduleId, globalPrefix) =>
          `queueMicrotask(function(){${options.getRunModuleStatement(moduleId, globalPrefix)}});`,
      }
      : options);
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
