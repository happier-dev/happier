import { readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { build } from 'esbuild';

const sdkPackages = ['plugin-sdk', 'plugin-ui'];
const pluginPrefix = '@happier-dev/plugins-';
const protocolPackage = '@happier-dev/protocol';

export function isProtocolReference(specifier) {
  return specifier === protocolPackage || specifier.startsWith(`${protocolPackage}/`);
}

export async function readOptionalJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function addSourceTargets(target, root, entryPoints) {
  if (typeof target === 'string') {
    if (target.startsWith('./src/') && /\.[cm]?tsx?$/u.test(target) && !target.endsWith('.d.ts')) {
      entryPoints.add(join(root, target));
    }
    return;
  }
  for (const [condition, value] of Object.entries(target ?? {})) {
    if (condition !== 'types') addSourceTargets(value, root, entryPoints);
  }
}

export async function readPluginHostInputManifests(packageRoot) {
  const manifestPath = root => relative(packageRoot, join(root, 'package.json'));
  const cliRoot = join(packageRoot, '../../apps/cli');
  const sdkRoots = sdkPackages.map(name => join(packageRoot, '..', name));
  const cliManifest = await readOptionalJson(join(cliRoot, 'package.json'));
  const pluginRoots = (cliManifest?.bundledDependencies ?? [])
    .filter(name => name.startsWith(pluginPrefix))
    .map(name => join(packageRoot, '../plugins', name.slice(pluginPrefix.length)));
  return { sdkRoots, pluginRoots, manifests: [cliRoot, ...sdkRoots, ...pluginRoots].map(manifestPath) };
}

/** Follow runtime imports across the SDK and bundled portable entry graphs.
 * Protocol is external at this boundary so its own re-exports do not enlarge
 * the set of modules an artifact can request from its host. */
export async function readPluginHostProtocolReferences(packageRoot, { sdkRoots, pluginRoots, manifests }) {
  const entryPoints = new Set();
  for (const root of sdkRoots) {
    const manifest = await readOptionalJson(join(root, 'package.json'));
    addSourceTargets(manifest?.exports, root, entryPoints);
  }
  for (const root of pluginRoots) {
    const manifest = await readOptionalJson(join(root, 'package.json'));
    for (const [specifier, target] of Object.entries(manifest?.exports ?? {})) {
      if (specifier.startsWith('./happier-plugin-ui/') && !specifier.endsWith('.bundle')) {
        addSourceTargets(target, root, entryPoints);
      }
    }
  }
  if (entryPoints.size === 0) return { specifiers: [], files: manifests };
  const result = await build({
    absWorkingDir: packageRoot, entryPoints: [...entryPoints], outdir: '.host-protocol-graph',
    bundle: true, write: false, metafile: true, format: 'esm', platform: 'node',
    conditions: ['happier-source'], treeShaking: false, logLevel: 'silent',
    plugins: [{
      name: 'plugin-host-protocol-references',
      setup(builder) {
        builder.onResolve({ filter: /^[^./#]/ }, args => {
          if (args.kind === 'entry-point') return null;
          if (isProtocolReference(args.path) || !args.path.startsWith('@happier-dev/')) {
            return { path: args.path, external: true };
          }
          return null;
        });
      },
    }],
  });
  const specifiers = new Set();
  for (const input of Object.values(result.metafile.inputs)) {
    for (const dependency of input.imports) {
      if (dependency.external && isProtocolReference(dependency.path)) specifiers.add(dependency.path);
    }
  }
  return { specifiers: [...specifiers].sort(), files: [...manifests, ...Object.keys(result.metafile.inputs)] };
}

/** The artifact compiler records its actual retained externals in this manifest. */
export async function readCompiledPluginProtocolReferences(pluginRoots) {
  const specifiers = new Set();
  await Promise.all(pluginRoots.map(async root => {
    const manifest = await readOptionalJson(join(root, 'dist/happier-plugin-ui/ui-artifacts.json'));
    for (const entry of manifest?.entries ?? []) {
      for (const specifier of entry.executable?.hostModules ?? []) {
        if (isProtocolReference(specifier)) specifiers.add(specifier);
      }
    }
  }));
  return specifiers;
}
