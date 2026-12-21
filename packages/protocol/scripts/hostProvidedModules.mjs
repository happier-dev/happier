import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { build, version as esbuildVersion } from 'esbuild';
import { withWorkspaceBundleLock } from '../../../scripts/workspaces/workspaceBundleLock.mjs';
import { tmpdir } from 'node:os';
import { readPluginHostInputManifests, readPluginHostProtocolReferences } from './pluginHostProtocolReferences.mjs';

/**
 * Host-provided Protocol modules for Plugin UI artifacts.
 *
 * Plugin UIs run in the app (React Native/Hermes on iOS and Android, the same
 * source on web and desktop) and, for Account runtimes, in the CLI. Each host
 * supplies the React Native-loadable public Protocol exports. The SDK and
 * executable plugin graphs verify consumption of that public ABI.
 */
export const HOST_PROVIDED_SUBPATHS_FILE = 'src/plugins/ui/hostProvidedProtocolSubpaths.generated.ts';
export const HOST_PROVIDED_MODULES_FILE = 'src/plugins/ui/hostProvidedProtocolModules.generated.ts';
export const HOST_PROVIDED_MODULE_LOADERS_FILE = 'src/plugins/ui/hostProvidedProtocolModuleLoaders.generated.ts';
const generatedSources = new Set([HOST_PROVIDED_SUBPATHS_FILE, HOST_PROVIDED_MODULES_FILE, HOST_PROVIDED_MODULE_LOADERS_FILE]
  .map(file => file.slice('src/'.length, -'.ts'.length)));
// The schema compiler imports its private engine through a platform condition. Putting either
// implementation in a host table adds an unconditional Metro edge to that implementation.
const schemaEngineImplementations = new Set([
  'plugins/actions/jsonSchemaEngine',
  'plugins/actions/jsonSchemaEngine.browser',
]);
const isHostCandidate = source => !generatedSources.has(source)
  && source !== 'demo/story' && !schemaEngineImplementations.has(source);
const cacheFile = 'node_modules/.cache/happier-protocol-host-provided-modules.json';
const analyzerIdentity = createHash('sha256')
  .update(await readFile(fileURLToPath(import.meta.url)))
  .update(await readFile(new URL('./pluginHostProtocolReferences.mjs', import.meta.url))).update(esbuildVersion).digest('hex');
const nodeBuiltins = new Set(builtinModules.flatMap(name => [name, `node:${name}`]));
const rnDisabledNamespace = 'happier-react-native-disabled';
const stdinFile = '<host-provided-protocol-modules>';

/** The same resolution React Native's Metro applies: installed packages by their
 * React Native fields, workspace packages by their `happier-source` export (so a
 * dependency whose dist is not built yet still resolves during export generation). */
const reactNativeResolution = Object.freeze({
  platform: 'browser',
  mainFields: ['react-native', 'browser', 'module', 'main'],
  conditions: ['happier-source', 'react-native', 'browser', 'module', 'import', 'default'],
});

const specifierOf = key => key === '.' ? '@happier-dev/protocol' : `@happier-dev/protocol/${key.slice(2)}`;

/** Every public specifier (pattern sources plus exact aliases) and the source module it loads. */
function readCandidates(publicSources, exports) {
  const candidates = new Map();
  for (const source of publicSources) {
    if (isHostCandidate(source)) candidates.set(specifierOf(`./${source}`), source);
  }
  for (const [key, entry] of Object.entries(exports)) {
    if (key === './package.json' || key.includes('*') || !entry || typeof entry !== 'object') continue;
    const source = String(entry['happier-source'] ?? '').replace(/^\.\/src\//, '').replace(/\.ts$/, '');
    if (publicSources.has(source) && isHostCandidate(source)) candidates.set(specifierOf(key), source);
  }
  return new Map([...candidates].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0));
}

async function analyzeImportGraph(packageRoot, sources) {
  const unloadable = new Map();
  const result = await build({
    absWorkingDir: packageRoot,
    stdin: {
      contents: sources.map((source, index) => `export * as m${index} from './src/${source}.ts';`).join('\n'),
      resolveDir: packageRoot, sourcefile: stdinFile, loader: 'ts',
    },
    ...reactNativeResolution,
    bundle: true, write: false, format: 'esm', treeShaking: false, minify: false, sourcemap: false,
    legalComments: 'none', metafile: true, logLevel: 'silent',
    plugins: [{
      name: 'happier-react-native-loadability',
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /.*/ }, async args => {
          if (!nodeBuiltins.has(args.path) || args.pluginData?.builtinProbe) return null;
          // zip.js's native CJS entry tries a computed URL require to set its
          // worker base URI in Node and catches failure on other hosts. Esbuild
          // folds that specifier into a static builtin edge during analysis.
          if (args.path === 'url' && args.kind === 'require-call'
            && args.importer.replaceAll('\\', '/').endsWith('/node_modules/@zip.js/zip.js/index-native.cjs')) {
            return { path: args.path, external: true };
          }
          // A package may replace a builtin with `false` in its browser map
          // (tweetnacl's guarded `require('crypto')`); Metro honours that too.
          const mapped = await pluginBuild.resolve(args.path, {
            kind: args.kind, importer: args.importer, resolveDir: args.resolveDir, pluginData: { builtinProbe: true },
          });
          if (mapped.errors.length === 0 && !args.path.startsWith('node:')) {
            return { path: args.path, namespace: rnDisabledNamespace };
          }
          unloadable.set(relative(packageRoot, args.importer).replaceAll('\\', '/'), args.path);
          return { path: args.path, external: true };
        });
        pluginBuild.onLoad({ filter: /.*/, namespace: rnDisabledNamespace }, () => ({ contents: 'module.exports = {};', loader: 'js' }));
      },
    }],
  });
  const files = Object.keys(result.metafile.inputs).filter(file => !file.startsWith(`${rnDisabledNamespace}:`));
  const edges = new Map(files.map(file => [file, result.metafile.inputs[file].imports
    .filter(imported => !imported.external && !imported.path.startsWith(`${rnDisabledNamespace}:`))
    .map(imported => imported.path)]));
  // A source without top-level import/export (an empty file) is not a module to
  // TypeScript, so the generated namespace import of it would not compile.
  const modules = new Set();
  for (const source of sources) {
    const file = `src/${source}.ts`;
    if (/^[ \t]*(?:import|export)\b/mu.test(await readFile(join(packageRoot, file), 'utf8'))) modules.add(file);
  }
  return { files: files.filter(file => file !== stdinFile), edges, unloadable, modules };
}

/** The import chain from one module to the Node-only import that makes it unloadable. */
function explainUnloadable(start, graph) {
  const previous = new Map([[start, null]]);
  const queue = [start];
  while (queue.length > 0) {
    const file = queue.shift();
    if (graph.unloadable.has(file)) {
      const chain = [graph.unloadable.get(file)];
      for (let at = file; at; at = previous.get(at)) chain.unshift(at);
      return chain.join(' -> ');
    }
    for (const next of graph.edges.get(file) ?? []) {
      if (!previous.has(next)) { previous.set(next, file); queue.push(next); }
    }
  }
  return start;
}

function deriveProvided(candidates, graph) {
  const importers = new Map();
  for (const [file, imports] of graph.edges) {
    for (const imported of imports) {
      if (!importers.has(imported)) importers.set(imported, []);
      importers.get(imported).push(file);
    }
  }
  const unloadable = new Set(graph.unloadable.keys());
  const queue = [...unloadable];
  while (queue.length > 0) {
    for (const importer of importers.get(queue.pop()) ?? []) {
      if (!unloadable.has(importer)) { unloadable.add(importer); queue.push(importer); }
    }
  }
  const provided = [];
  const refused = new Map();
  for (const [specifier, source] of candidates) {
    const file = `src/${source}.ts`;
    if (unloadable.has(file)) refused.set(specifier, explainUnloadable(file, graph));
    else if (graph.modules.has(file)) provided.push(specifier);
  }
  return { provided, refused };
}

async function digestFiles(packageRoot, files) {
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(file).update('\0');
    try { hash.update(await readFile(join(packageRoot, file))); } catch { hash.update('missing'); }
    hash.update('\0');
  }
  return hash.digest('hex');
}

async function readCache(packageRoot) {
  try { return JSON.parse(await readFile(join(packageRoot, cacheFile), 'utf8')); } catch { return null; }
}

/**
 * The analysis is keyed by its exact inputs: the candidate list and the
 * contents of every file the last graph reached (Protocol sources and the
 * installed packages they import). A file outside that graph cannot change the
 * result until a reached file starts importing it.
 */
async function analyze(packageRoot, candidates, inputs, signal) {
  const candidateKey = createHash('sha256').update(analyzerIdentity)
    .update(JSON.stringify([...candidates])).digest('hex');
  const readCurrent = async () => {
    const cached = await readCache(packageRoot);
    return cached?.candidateKey === candidateKey && Array.isArray(cached.files)
      && cached.filesDigest === await digestFiles(packageRoot, cached.files)
      ? { provided: cached.provided, refused: new Map(cached.refused), requiredRefusals: new Map(cached.requiredRefusals) } : null;
  };
  const current = await readCurrent();
  if (current) return current;
  // Concurrent preparations over the same tree run one analysis; the others
  // wait for it and adopt its record when their inputs still match it.
  return await withWorkspaceBundleLock(async () => await readCurrent() ?? await analyzeAndRecord(packageRoot, candidates, inputs, candidateKey), {
    // Host-local and always writable: revision trees mount the package read-only.
    lockPath: join(tmpdir(), `happier-protocol-host-modules-${createHash('sha256').update(packageRoot).digest('hex').slice(0, 16)}.lock`),
    timeoutMs: null, errorLabel: 'Protocol host-module analysis', signal,
  });
}

async function analyzeAndRecord(packageRoot, candidates, inputs, candidateKey) {
  const startedAt = Date.now();
  const { specifiers, files: inputFiles } = await readPluginHostProtocolReferences(packageRoot, inputs);
  const graph = await analyzeImportGraph(packageRoot, [...new Set(candidates.values())].sort());
  const { provided, refused } = deriveProvided(candidates, graph);
  const providedSet = new Set(provided);
  const requiredRefusals = new Map();
  for (const specifier of specifiers) {
    if (!providedSet.has(specifier)) {
      requiredRefusals.set(specifier, refused.get(specifier) ?? 'no public executable Protocol source');
    }
  }
  const derived = { provided, refused, requiredRefusals };
  // One full esbuild graph walk; under Protocol churn it dominates test preparation.
  console.error(`[protocol-host-modules] analyzed ${graph.files.length} files for ${candidates.size} public subpaths in ${Date.now() - startedAt}ms`);
  // esbuild lists the resolved source, but omits the package exports that
  // selected it. Capture those manifests once while discovering both graphs.
  const inputsReached = new Set([...graph.files, ...inputFiles]);
  const visited = new Set(['.']);
  for (const file of inputsReached) {
    for (let dir = dirname(file); !visited.has(dir); dir = dirname(dir)) {
      if (basename(dir) === '..' || basename(dir) === 'node_modules') break;
      visited.add(dir);
      const manifest = join(dir, 'package.json');
      if (existsSync(join(packageRoot, manifest))) inputsReached.add(manifest);
    }
  }
  const files = [...inputsReached].sort();
  const record = { candidateKey, files, filesDigest: await digestFiles(packageRoot, files),
    provided, refused: [...refused], requiredRefusals: [...requiredRefusals] };
  try {
    await mkdir(dirname(join(packageRoot, cacheFile)), { recursive: true });
    const temporary = `${join(packageRoot, cacheFile)}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(record));
    await rename(temporary, join(packageRoot, cacheFile));
  } catch (error) {
    // The record only skips repeated analysis; a read-only tree still generates.
    console.warn('[protocol-host-modules] analysis record not written', error instanceof Error ? error.message : error);
  }
  return derived;
}

function readPreviouslyProvided(text) {
  return new Set(text === null ? [] : [...text.matchAll(/'(@happier-dev\/protocol(?:\/[^']+)?)'/gu)].map(match => match[1]));
}

const header = [
  '// Generated by packages/protocol/scripts/generate-exports.mjs. Do not edit.',
  '// Every public Protocol subpath whose import graph the React Native host can load.',
  '// The plugin UI compiler leaves these external; every Plugin UI host provides them.',
].join('\n');

function renderSubpaths(provided) {
  return `${header}\nexport const PLUGIN_UI_HOST_PROVIDED_PROTOCOL_SPECIFIERS: readonly string[] = Object.freeze([\n${
    provided.map(specifier => `    '${specifier}',\n`).join('')}]);\n`;
}

function renderModules(provided, candidates) {
  const fromModules = relative(dirname(HOST_PROVIDED_MODULES_FILE), 'src').replaceAll('\\', '/');
  // The policy leaf re-exports external Zod bindings. Making it a split entry
  // causes esbuild to drop those bindings from other chunks' namespace imports.
  const policySource = 'zodRuntimePolicy';
  const policyImport = provided.some(specifier => candidates.get(specifier) === policySource)
    ? `\nimport * as zodRuntimePolicy from '${fromModules}/${policySource}.js';\n`
    : '';
  return `${header}${policyImport}
export const PLUGIN_UI_HOST_PROVIDED_PROTOCOL_MODULE_IMPORTERS: Readonly<Record<string, () => Promise<unknown>>> = Object.freeze({
${
  provided.map(specifier => {
    const source = candidates.get(specifier);
    const load = source === policySource
      ? 'Promise.resolve(zodRuntimePolicy)'
      : `import('${fromModules}/${source}.js')`;
    return `    '${specifier}': () => ${load},\n`;
  }).join('')}});\n`;
}

/**
 * Metro receives the same set. Literal requires keep each edge visible to its
 * bundler while deferring evaluation.
 */
function renderModuleLoaders(provided) {
  return `${header}
export const HAS_BUNDLED_PROTOCOL_MODULE_REQUIRE = typeof require === 'function';
export const PLUGIN_UI_HOST_PROVIDED_PROTOCOL_MODULE_LOADERS: Readonly<Record<string, () => unknown>> = Object.freeze({
${provided.map(specifier => `    '${specifier}': () => require('${specifier}'),\n`).join('')}});\n`;
}

async function readText(path) {
  try { return await readFile(path, 'utf8'); } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

/** Derives and validates the shared Plugin UI host ABI. */
export async function deriveHostProvidedProtocolModules({ packageRoot, publicSources, exports, signal }) {
  const candidates = readCandidates(publicSources, exports);
  const inputs = await readPluginHostInputManifests(packageRoot);
  const { provided, refused, requiredRefusals } = await analyze(packageRoot, candidates, inputs, signal);
  const currentSubpaths = await readText(join(packageRoot, HOST_PROVIDED_SUBPATHS_FILE));
  const listed = readPreviouslyProvided(currentSubpaths);
  for (const specifier of listed) {
    if (refused.has(specifier)) requiredRefusals.set(specifier, refused.get(specifier));
  }
  if (requiredRefusals.size > 0) {
    throw new Error([
      'Required Protocol host modules cannot be provided:',
      ...[...requiredRefusals].map(([specifier, reason]) => `  ${specifier}: ${reason}`),
    ].join('\n'));
  }
  const currentModules = await readText(join(packageRoot, HOST_PROVIDED_MODULES_FILE));
  const currentModuleLoaders = await readText(join(packageRoot, HOST_PROVIDED_MODULE_LOADERS_FILE));
  return {
    files: [
      { path: join(packageRoot, HOST_PROVIDED_SUBPATHS_FILE), current: currentSubpaths, next: renderSubpaths(provided) },
      { path: join(packageRoot, HOST_PROVIDED_MODULES_FILE), current: currentModules, next: renderModules(provided, candidates) },
      { path: join(packageRoot, HOST_PROVIDED_MODULE_LOADERS_FILE), current: currentModuleLoaders, next: renderModuleLoaders(provided) },
    ],
  };
}
