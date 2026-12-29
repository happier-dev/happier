import { readFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';

import type { BuildOptions, Loader, OutputFile, Plugin } from 'esbuild';

const loaders: Readonly<Record<string, Loader>> = {
    '.js': 'js', '.mjs': 'js', '.cjs': 'js',
    '.jsx': 'jsx', '.ts': 'ts', '.mts': 'ts', '.cts': 'ts', '.tsx': 'tsx',
};

/** Bundle module workers independently because browsers do not give them the page's import map. */
export function hostedWebModuleAssets(
    compileWorker: (entry: string) => Promise<readonly OutputFile[]>,
    outputDirectory: string,
    workerAssets: Map<string, OutputFile>,
): Plugin {
    return {
        name: 'hosted-web-module-assets',
        setup(builder) {
            builder.onResolve({ filter: /^hosted-(file|worker):/ }, ({ path, resolveDir }) => {
                const colon = path.indexOf(':');
                const namespace = path.slice(0, colon);
                const source = resolve(resolveDir, path.slice(colon + 1));
                return {
                    path: namespace === 'hosted-worker' ? source + '.worker.js' : source,
                    namespace,
                    pluginData: source,
                };
            });
            builder.onLoad({ filter: /.*/, namespace: 'hosted-file' }, async ({ path }) => ({
                contents: await readFile(path),
                loader: 'file',
                watchFiles: [path],
            }));
            builder.onLoad({ filter: /.*/, namespace: 'hosted-worker' }, async ({ pluginData }) => {
                const source: string = pluginData;
                const worker = await compileWorker(source);
                const scriptPath = resolve(outputDirectory, 'worker.js');
                const script = worker.find((file) => file.path === scriptPath);
                if (!script || worker.some((file) => file.path.endsWith('.css'))) {
                    throw new Error(`Hosted module worker must emit a standalone script: ${source}`);
                }
                for (const file of worker) {
                    if (file !== script) workerAssets.set(file.path, file);
                }
                return { contents: script.contents, loader: 'file', watchFiles: [source] };
            });
            builder.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, async ({ path }) => {
                const loader = loaders[extname(path)];
                if (!loader) return;
                const source = await readFile(path, 'utf8');
                const original = { contents: source, loader, resolveDir: dirname(path), watchFiles: [path] };
                if (!source.includes('import.meta') || !source.includes('URL')) return original;
                const { parseSync, types: t } = await import('@babel/core');
                const ast = parseSync(source, {
                    filename: path,
                    configFile: false,
                    babelrc: false,
                    sourceType: 'unambiguous',
                    parserOpts: {
                        plugins: loader === 'tsx' ? ['typescript', 'jsx']
                            : loader === 'ts' ? ['typescript'] : loader === 'jsx' || loader === 'js' ? ['jsx'] : [],
                    },
                });
                if (!ast) return original;
                const workerUrls = new Set<object>();
                const imports = new Map<string, string>();
                const replacements: { start: number; end: number; identifier: string }[] = [];
                t.traverseFast(ast, (node) => {
                    if (!t.isNewExpression(node)) return;
                    if (t.isIdentifier(node.callee, { name: 'Worker' }) && node.arguments[0]) {
                        workerUrls.add(node.arguments[0]);
                    }
                    if (!t.isIdentifier(node.callee, { name: 'URL' }) || node.arguments.length !== 2) return;
                    const [asset, base] = node.arguments;
                    if (!t.isStringLiteral(asset) || !/^\.\.?\//u.test(asset.value)
                        || !t.isMemberExpression(base, { computed: false }) || !t.isIdentifier(base.property, { name: 'url' })
                        || !t.isMetaProperty(base.object) || base.object.meta.name !== 'import' || base.object.property.name !== 'meta'
                        || asset.start == null || asset.end == null) return;
                    const suffixIndex = asset.value.search(/[?#]/u);
                    const assetPath = suffixIndex < 0 ? asset.value : asset.value.slice(0, suffixIndex);
                    const suffix = suffixIndex < 0 ? '' : asset.value.slice(suffixIndex);
                    const specifier = `${workerUrls.has(node) ? 'hosted-worker' : 'hosted-file'}:${assetPath}`;
                    let identifier = imports.get(specifier);
                    if (!identifier) {
                        identifier = `__happierHostedAsset${imports.size}`;
                        while (source.includes(identifier) || [...imports.values()].includes(identifier)) identifier += '_';
                        imports.set(specifier, identifier);
                    }
                    replacements.push({
                        start: asset.start,
                        end: asset.end,
                        identifier: suffix ? `${identifier}+${JSON.stringify(suffix)}` : identifier,
                    });
                });
                if (!replacements.length) return original;
                let contents = source;
                for (const { start, end, identifier } of replacements.sort((a, b) => b.start - a.start)) {
                    contents = contents.slice(0, start) + identifier + contents.slice(end);
                }
                // Append imports to leave directives and any initial hashbang in place.
                for (const [specifier, identifier] of imports) {
                    contents += `\nimport ${identifier} from ${JSON.stringify(specifier)};`;
                }
                return { ...original, contents };
            });
        },
    };
}

export const hostedWebModuleOutputNames = {
    // Keep these siblings so generated URLs work from both page chunks and workers.
    chunkNames: 'chunk-[hash]',
    assetNames: '[name]-[hash]',
} satisfies BuildOptions;
