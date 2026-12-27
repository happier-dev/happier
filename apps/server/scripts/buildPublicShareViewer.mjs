import { createHash, randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { collectBundledArtifactViewers } from '../../../scripts/workspaces/collectBundledArtifactViewers.mjs';
import { publicViewerAppAliases } from '../../../scripts/workspaces/publicViewerAppAliases.mjs';
import { PUBLIC_RENDERER_ASSET_PATHS, PUBLIC_SHARE_DECLARATIVE_VIEWER_PATH } from './publicRendererAssetPaths.mjs';
import { publicRendererNativeOnlyPlugin } from './publicRendererNativeOnlyPlugin.mjs';

const defaultProjectDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function assetId(file) {
    return createHash('sha256').update(file.contents).digest('hex');
}

function bundleInputPaths(result, repoRoot) {
    // esbuild uses synthetic keys for the generated registry and disabled browser modules.
    return Object.keys(result.metafile?.inputs ?? {})
        .filter(path => !path.startsWith('(disabled):') && !path.startsWith('public-share:'))
        .map(path => resolve(repoRoot, path));
}

function publicViewerBuildOptions(projectDir) {
    const repoRoot = resolve(projectDir, '../..');
    return {
        absWorkingDir: repoRoot,
        outdir: resolve(projectDir, 'dist/public-share-viewer'),
        bundle: true, write: false, platform: 'browser', format: 'esm', target: ['es2022'],
        tsconfig: resolve(projectDir, 'tsconfig.publicViewer.json'),
        conditions: ['happier-source'],
    };
}

function lazyViewerEntries(projectDir, viewers) {
    return new Set([resolve(projectDir, PUBLIC_SHARE_DECLARATIVE_VIEWER_PATH), ...viewers.values()]);
}

/** Source capture uses the browser compiler to resolve authored viewer imports. */
export async function readPublicShareViewerSourceInputs({ projectDir, viewers }) {
    const inputs = new Set();
    try {
        await build({
            ...publicViewerBuildOptions(projectDir),
            entryPoints: [...lazyViewerEntries(projectDir, viewers)],
            packages: 'external',
            logLevel: 'silent',
            plugins: [publicViewerAppAliases(resolve(projectDir, '../ui/sources')), {
                name: 'public-share-source-inputs',
                setup({ onLoad }) {
                    onLoad({ filter: /.*/, namespace: 'file' }, ({ path }) => { inputs.add(path); });
                },
            }],
        });
    } catch (error) {
        // Incomplete edits still have inputs to watch. The full viewer build owns compiler failures.
        if (!Array.isArray(error.errors) || inputs.size === 0) throw error;
    }
    return [...inputs].sort();
}

/**
 * A viewer may read the app's own presenters, so a public page words and draws a thing exactly as the app does.
 * The app's locale catalog, and the Action and builtin Workflow definitions the presenters only take names from,
 * are many times the page: its English words come from one small module and the names are written out here.
 */
async function createAppPresenterPlugin(repoRoot) {
    const uiSources = resolve(repoRoot, 'apps/ui/sources');
    const protocol = resolve(repoRoot, 'packages/protocol/src');
    const actionSpecs = resolve(protocol, 'actions/actionSpecs.ts');
    const builtinWorkflows = resolve(protocol, 'workflows/builtins/catalog.ts');
    const [{ listActionSpecs }, { getBuiltinWorkflowCatalogV1 }] = await Promise.all([
        import(pathToFileURL(actionSpecs).href), import(pathToFileURL(builtinWorkflows).href),
    ]);
    const names = new Map([
        ['@happier-dev/protocol/actions/actionSpecs', `const specs = ${JSON.stringify(listActionSpecs().map(({ id, title, titleKey }) => ({ id, title, titleKey })))};
export const listActionSpecs = () => specs;
export const findActionSpec = id => specs.find(spec => spec.id === id);`],
        ['@happier-dev/protocol/workflows', `const catalog = ${JSON.stringify(getBuiltinWorkflowCatalogV1().map(({ id, titleKey }) => ({ id, titleKey })))};
export const getBuiltinWorkflowCatalogV1 = () => catalog;`],
    ]);
    return {
        inputPaths: [actionSpecs, builtinWorkflows],
        plugin: { name: 'public-share-app-presenters', setup({ onResolve, onLoad }) {
            const fromApp = importer => importer.startsWith(uiSources);
            onResolve({ filter: /^@happier-dev\/protocol\/(?:actions\/actionSpecs|workflows)$/ }, ({ path, importer }) => (
                fromApp(importer) ? { path, namespace: 'public-share' } : undefined));
            onLoad({ filter: /^@happier-dev\//, namespace: 'public-share' }, ({ path }) => ({ contents: names.get(path) }));
        } },
    };
}

/** Generate the browser asset consumed in place by source and bundled servers. */
export async function buildPublicShareViewerBundle({ projectDir = defaultProjectDir, check = false, printPatch = false, traceInputs = false } = {}) {
    const requireUi = createRequire(resolve(projectDir, '../ui/package.json'));
    const target = resolve(projectDir, PUBLIC_RENDERER_ASSET_PATHS.share);
    const sourceDir = dirname(target);
    const repoRoot = resolve(projectDir, '../..');
    const entry = resolve(sourceDir, 'publicShareViewerBrowser.ts');
    const options = {
        ...publicViewerBuildOptions(projectDir),
        metafile: traceInputs,
        minify: true,
        // Source builds bind portable presentation to the workspace's existing web host runtime.
        alias: {
            'react': dirname(requireUi.resolve('react/package.json')),
            'react-dom': dirname(requireUi.resolve('react-dom/package.json')),
            'react-native': requireUi.resolve('react-native-web/dist/index.js'),
            'react-native-svg': requireUi.resolve('react-native-svg/lib/module/elements.web.js'),
        },
        define: { 'process.env.NODE_ENV': '"production"', '__DEV__': 'false' },
        legalComments: 'eof',
        plugins: [publicRendererNativeOnlyPlugin, publicViewerAppAliases(resolve(projectDir, '../ui/sources'))],
    };
    // Registers the source runtime the presenter names are read through.
    const { viewers, inputPaths, manifestDir } = await collectBundledArtifactViewers(repoRoot);
    const appPresenters = await createAppPresenterPlugin(repoRoot);
    options.plugins.push(appPresenters.plugin);
    const byKind = [...viewers];
    const declarativeEntry = resolve(projectDir, PUBLIC_SHARE_DECLARATIVE_VIEWER_PATH);
    // esbuild's shared chunks can pull a lazy viewer's additional exports into the shell
    // when both import the same Protocol module. Give each presentation its own output.
    const lazyAssets = new Map(await Promise.all([...lazyViewerEntries(projectDir, viewers)].map(async path => {
        const built = await build({ ...options, entryPoints: [path] });
        const file = built.outputFiles[0];
        return [path, { id: assetId(file), script: file.text, inputs: bundleInputPaths(built, repoRoot) }];
    })));
    const entries = byKind.map(([kind, path]) => (
        `[${JSON.stringify(kind)}, () => import('./${lazyAssets.get(path).id}.js').then(module => module.default)]`
    ));
    const result = await build({
        ...options,
        entryPoints: [entry],
        plugins: [publicRendererNativeOnlyPlugin, { name: 'public-share-artifact-viewers', setup({ onResolve, onLoad }) {
            onResolve({ filter: /^happier:public-artifact-viewers$/ }, () => ({ path: 'artifact-viewers', namespace: 'public-share' }));
            onResolve({ filter: /^\.\/publicDeclarativeViewer$/ }, () => ({ path: `./${lazyAssets.get(declarativeEntry).id}.js`, external: true }));
            onResolve({ filter: /^\.\/[a-f0-9]{64}\.js$/, namespace: 'public-share' }, ({ path }) => ({ path, external: true }));
            onLoad({ filter: /^artifact-viewers$/, namespace: 'public-share' }, () => ({
                contents: `const viewers = new Map([${entries.join(',\n')}]);\nexport const loadArtifactViewer = kind => viewers.get(kind)?.();`,
            }));
        } }],
    });
    const shell = result.outputFiles[0];
    const entryId = assetId(shell);
    const assets = [{ id: entryId, script: shell.text }, ...lazyAssets.values()];
    // Keep payload strings inside functions. Bun evaluates a same-bundle dynamic module at startup.
    // The scripts are compressed because every server program carries them, and 0.2 refuses to update to a program over 256 MiB.
    const source = '// Generated by scripts/buildPublicShareViewer.mjs; do not edit.\n'
        + "import { inflateRawSync } from 'node:zlib';\n\n"
        + `export const publicShareViewerEntryId = ${JSON.stringify(entryId)};\n`
        + `export const publicShareViewerAssetIds = ${JSON.stringify(assets.map(({ id }) => id))};\n`
        + 'const opened = new Map<string, string>();\n\n'
        + 'function readCompressedScript(id: string): string | undefined {\n    switch (id) {\n'
        + assets.map(({ id, script }) => `        case ${JSON.stringify(id)}: return ${JSON.stringify(deflateRawSync(script, { level: 9 }).toString('base64'))};`).join('\n')
        + '\n        default: return undefined;\n    }\n}\n\n'
        + 'export function readPublicShareViewerAsset(id: string): string | undefined {\n'
        + '    const known = opened.get(id);\n    if (known !== undefined) return known;\n'
        + '    const compressed = readCompressedScript(id);\n    if (compressed === undefined) return undefined;\n'
        + "    const script = inflateRawSync(Buffer.from(compressed, 'base64')).toString();\n"
        + '    opened.set(id, script);\n    return script;\n}\n';
    if (printPatch) {
        // stdout is a generator transport for remote execution, not runtime code.
        process.stdout.write(`*** Begin Patch\n*** Add File: ${target}\n${source.split('\n').filter(Boolean).map(line => '+' + line).join('\n')}\n*** End Patch\n`);
        return;
    }
    const current = await readFile(target, 'utf8').catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
    });
    if (check && current !== source) throw new Error('Public-share browser bundle is stale; run build:public-viewer');
    if (!check && current !== source) {
        const staged = `${target}.${randomUUID()}.tmp`;
        try {
            await writeFile(staged, source);
            await rename(staged, target);
        } finally {
            await rm(staged, { force: true });
        }
    }
    return { manifestDir, inputPaths: [...new Set([...inputPaths, ...appPresenters.inputPaths, ...bundleInputPaths(result, repoRoot), ...[...lazyAssets.values()].flatMap(asset => asset.inputs)])] };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await buildPublicShareViewerBundle({ check: process.argv.includes('--check'), printPatch: process.argv.includes('--print-patch') });
}
