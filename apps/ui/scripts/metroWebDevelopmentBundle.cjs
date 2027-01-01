'use strict';

const { wrapModule, isJsModule } = require('@expo/metro-config/build/serializer/fork/js');

const MODULES_PLACE = '/* the modules go here */';
const NEWLINE = Buffer.from('\n');

/**
 * The web app in development is over 200 MB in one script, and nearly every page load follows some edit. Expo writes
 * all modules again for each one; this keeps the bytes of every module that did not change. The script is the same.
 * Without dev it also leaves out the source map Expo makes for every page: for the whole app that is too long for one string.
 */
function keepUnchangedWebModules(customSerializer) {
  const kept = new WeakMap();
  const serializer = async (entryPoint, preModules, graph, options) => {
    // Only the script a page asked for: a build reads its code as text.
    const environment = graph.transformOptions?.customTransformOptions?.environment ?? 'client';
    if (graph.transformOptions?.platform !== 'web' || environment !== 'client' || options.includeAsyncPaths
      || options.inlineSourceMap || options.serializerOptions || !options.sourceUrl || /\.map\b|serializer\.output=static/.test(options.sourceUrl)) {
      return customSerializer(entryPoint, preModules, graph, options);
    }
    // Expo numbers modules by platform and environment too.
    const createModuleId = modulePath => options.createModuleId(modulePath, { platform: 'web', environment });
    const modules = [...graph.dependencies.values()].map(module => [createModuleId(module.path), module])
      .filter(([, module]) => isJsModule(module) && options.processModuleFilter(module)).sort((a, b) => a[0] - b[0]);
    const place = { path: '\0modules-place', dependencies: new Map(), inverseDependencies: new Set(), getSource: () => Buffer.from(''),
      output: [{ type: 'js/script/virtual', data: { code: MODULES_PLACE, lineCount: 1, map: [] } }] };
    const result = await customSerializer(entryPoint, preModules,
      { ...graph, dependencies: new Map([...graph.dependencies, [place.path, place]]) },
      { ...options, processModuleFilter: module => module === place
        || (graph.dependencies.get(module.path) !== module && options.processModuleFilter(module)),
      createModuleId: (modulePath, ...rest) => modulePath === place.path ? -1 : options.createModuleId(modulePath, ...rest) });
    const [before, after] = (typeof result === 'string' ? result : result.code).split(MODULES_PLACE);
    const parts = [Buffer.from(before)];
    for (const [, module] of modules) {
      // Metro replaces a module's object when its code or what it imports changes.
      let code = kept.get(module);
      if (!code) {
        code = Buffer.from(wrapModule(module, { ...options, createModuleId, platform: 'web', splitChunks: false, computedAsyncModulePaths: null }).src);
        kept.set(module, code);
      }
      if (code.length) parts.push(code, NEWLINE);
    }
    parts.pop();
    parts.push(Buffer.from(after));
    const script = Buffer.allocUnsafeSlow(parts.reduce((size, part) => size + part.length, 0));
    let size = 0;
    for (const part of parts) size += part.copy(script, size);
    // With dev Metro makes a Buffer of it, and one of an ArrayBuffer is no second copy. Without, it sends it as it is.
    return { code: options.dev ? script.buffer : script, map: '' };
  };
  // Expo reads its own markers back from the configured serializer.
  return Object.assign(serializer, customSerializer);
}

module.exports = { keepUnchangedWebModules };
