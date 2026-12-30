import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BuildOptions, BuildResult } from 'esbuild';

import { ARTIFACT_HTML_WORKER_MODULE_URL_BANNER_V1, ARTIFACT_HTML_WORKER_MODULE_URL_NAME_V1 } from '@happier-dev/protocol/artifacts/artifactHtmlWorkerScriptV1';
import { PLUGIN_UI_ARTIFACT_GRAMMAR_VERSION_V2, PluginUiArtifactsManifestV2Schema } from '@happier-dev/protocol/plugins/ui/uiArtifactsManifest';
import { PLUGIN_UI_HOST_API_HOSTED_BASELINE_RANGE_V1 } from '@happier-dev/protocol/plugins/ui/hostApiDefinition';
import { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';

import type { PluginUiArtifactsManifestV2 } from '../hostedWebRuntime.js';

import { PluginUiBuildError } from './errors.js';
import { isSvgAndroidTouchSoundImport } from './isSvgAndroidTouchSoundImport.js';
import { hostedWebModuleAssets, hostedWebModuleOutputNames, type HostedWebOutputAsset } from './hostedWebModuleAssets.js';
import {
    discoverAllPluginUiArtifacts,
    type DiscoveredHostedStaticPluginUiArtifact,
} from './manifestArtifactDiscovery.js';

const UI_ARTIFACT_BUILD_CONCURRENCY = 4;

async function mapBounded<T, R>(
    items: readonly T[],
    concurrency: number,
    worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
    if (items.length === 0) return [];
    const results = new Array<R>(items.length);
    let nextIndex = 0;
    const workerCount = Math.min(concurrency, items.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
        while (nextIndex < items.length) {
            const index = nextIndex;
            nextIndex += 1;
            results[index] = await worker(items[index]!, index);
        }
    }));
    return results;
}

export const PLUGIN_UI_ARTIFACTS_ROOT_RELATIVE_PATH = 'dist/happier-plugin-ui';
export const PLUGIN_UI_ARTIFACTS_MANIFEST_FILE = 'ui-artifacts.json';

function resolvePluginUiArtifactsStagingParent(artifactsRoot: string): string {
    // Atomic rename requires the staged tree and destination to share a
    // filesystem. Author projects may symlink node_modules across devices.
    return join(dirname(artifactsRoot), '.happier-plugin-ui-publications');
}

export type BuildUniversalPluginUiArtifactsResult = Readonly<{
    artifactsRoot: string;
    manifest: PluginUiArtifactsManifestV2;
}>;

type StagedArtifactFile = Readonly<{
    bytes: Uint8Array;
    relativePath: string;
}>;

/**
 * Browsers offer crypto.randomUUID and crypto.subtle only in a secure context. A page
 * from an HTTP Home is none, and neither is a worker of the opaque frame that shows a
 * hosted page. This runs before the author's modules and supplies what is missing.
 */
const SECURE_CONTEXT_FUNCTIONS_MODULE = 'happier-secure-context-functions';
const SECURE_CONTEXT_FUNCTIONS_SOURCE = `import { sha256 } from '@noble/hashes/sha2.js';
const { crypto } = globalThis;
if (crypto && !crypto.randomUUID) Object.defineProperty(crypto, 'randomUUID', {
configurable: true, writable: true, value() {
const bytes = crypto.getRandomValues(new Uint8Array(16));
bytes[6] = bytes[6] & 15 | 64; bytes[8] = bytes[8] & 63 | 128;
const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
} });
if (crypto && !crypto.subtle) Object.defineProperty(crypto, 'subtle', {
configurable: true, value: { async digest(algorithm, data) {
const name = typeof algorithm === 'string' ? algorithm : algorithm.name;
if (name.toUpperCase() !== 'SHA-256') throw new DOMException(name + ' needs a secure context', 'NotSupportedError');
return sha256(ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data)).slice().buffer;
} } });`;

async function collectHostedStaticFiles(
    declaration: DiscoveredHostedStaticPluginUiArtifact,
    exportConditions?: readonly string[],
    resolveSourceImport?: (specifier: string) => string | undefined,
): Promise<readonly StagedArtifactFile[]> {
    const files: StagedArtifactFile[] = [];
    const conventionalSourceEntry = join(declaration.sourceRoot, 'entry.ts');
    let hasConventionalSourceEntry = false;
    try {
        const entryStat = await lstat(conventionalSourceEntry);
        if (entryStat.isSymbolicLink() || !entryStat.isFile()) {
            throw new PluginUiBuildError(
                entryStat.isSymbolicLink() ? 'hosted_static_symlink_unsupported' : 'hosted_static_file_type_unsupported',
                `Hosted-static artifact "${declaration.artifactId}" source entry must be a regular file`,
                declaration.artifactId,
            );
        }
        hasConventionalSourceEntry = true;
    } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause;
    }
    async function visit(directoryPath: string, relativeDirectory: string): Promise<void> {
        const entries = await readdir(directoryPath, { withFileTypes: true });
        entries.sort((left, right) => left.name.localeCompare(right.name));
        for (const entry of entries) {
            const sourcePath = join(directoryPath, entry.name);
            const sourceStat = await lstat(sourcePath);
            if (sourceStat.isSymbolicLink()) {
                throw new PluginUiBuildError(
                    'hosted_static_symlink_unsupported',
                    `Hosted-static artifact "${declaration.artifactId}" must not contain symlinks`,
                    declaration.artifactId,
                );
            }
            const nestedRelativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
            if (sourceStat.isDirectory()) {
                await visit(sourcePath, nestedRelativePath);
                continue;
            }
            if (!sourceStat.isFile()) {
                throw new PluginUiBuildError(
                    'hosted_static_file_type_unsupported',
                    `Hosted-static artifact "${declaration.artifactId}" contains a non-regular file`,
                    declaration.artifactId,
                );
            }
            if (hasConventionalSourceEntry && nestedRelativePath === 'entry.ts') continue;
            if (hasConventionalSourceEntry && nestedRelativePath === 'assets/app.js') continue;
            if (hasConventionalSourceEntry && nestedRelativePath === 'assets/app.css') continue;
            const bytes = await readFile(sourcePath);
            if (bytes.byteLength === 0) {
                throw new PluginUiBuildError(
                    'hosted_static_empty_file_unsupported',
                    `Hosted-static artifact "${declaration.artifactId}" contains an empty file`,
                    declaration.artifactId,
                );
            }
            files.push(Object.freeze({
                bytes,
                relativePath: `hosted-web/${declaration.artifactId}/${nestedRelativePath}`,
            }));
        }
    }
    let rootStat;
    try {
        rootStat = await lstat(declaration.sourceRoot);
    } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') {
            throw new PluginUiBuildError(
                'hosted_static_directory_missing',
                `Hosted-static artifact "${declaration.artifactId}" requires ${declaration.sourceRoot}`,
                declaration.artifactId,
            );
        }
        throw cause;
    }
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
        throw new PluginUiBuildError(
            rootStat.isSymbolicLink() ? 'hosted_static_symlink_unsupported' : 'hosted_static_directory_invalid',
            `Hosted-static artifact "${declaration.artifactId}" source must be a regular directory`,
            declaration.artifactId,
        );
    }
    await visit(declaration.sourceRoot, '');
    if (hasConventionalSourceEntry) {
        const { build } = await import('esbuild');
        const outputDirectory = join(declaration.sourceRoot, 'assets');
        const workerAssets = new Map<string, HostedWebOutputAsset>();
        let compiledFiles: readonly HostedWebOutputAsset[];
        try {
            const options: BuildOptions = {
                absWorkingDir: declaration.sourceRoot,
                bundle: true,
                platform: 'browser',
                alias: {
                    'react-native': 'react-native-web',
                    // The SVG web implementation still imports the legacy asset registry.
                    '@react-native/assets-registry/registry': 'react-native-web/asset-registry',
                },
                resolveExtensions: ['.web.tsx', '.web.ts', '.web.jsx', '.web.js', '.tsx', '.ts', '.jsx', '.js', '.css', '.json'],
                conditions: exportConditions ? [...exportConditions] : undefined,
                plugins: [{
                    name: 'hosted-ui-browser-resolution',
                    setup(builder) {
                        // The SVG web implementation shares a touchable mixin with native.
                        // Its Android-only sound require still needs a target at bundle time.
                        const svgTouchSoundNamespace = 'hosted-ui-svg-android-sound';
                        builder.onResolve({ filter: /NativeSvgSoundModule/ }, ({ path, importer }) => {
                            if (!isSvgAndroidTouchSoundImport(path, importer)) {
                                return undefined;
                            }
                            return { path, namespace: svgTouchSoundNamespace };
                        });
                        builder.onLoad({ filter: /.*/, namespace: svgTouchSoundNamespace }, () => ({
                            contents: 'export default undefined;',
                        }));
                        builder.onResolve({ filter: new RegExp(`^${SECURE_CONTEXT_FUNCTIONS_MODULE}$`) }, ({ path }) => (
                            { path, namespace: SECURE_CONTEXT_FUNCTIONS_MODULE, sideEffects: true }
                        ));
                        builder.onLoad({ filter: /.*/, namespace: SECURE_CONTEXT_FUNCTIONS_MODULE }, () => ({
                            contents: SECURE_CONTEXT_FUNCTIONS_SOURCE,
                            resolveDir: dirname(fileURLToPath(import.meta.url)),
                        }));
                        if (resolveSourceImport) {
                            builder.onResolve({ filter: /^[^./#]/ }, ({ path }) => {
                                const sourcePath = resolveSourceImport(path);
                                return sourcePath ? { path: sourcePath } : undefined;
                            });
                        }
                    },
                }],
                format: 'esm',
                minify: true,
                treeShaking: true,
                sourcemap: false,
                legalComments: 'none',
                charset: 'utf8',
                target: 'es2020',
                // React Native Web's animations read `global`; a browser page only has `globalThis`.
                define: { global: 'globalThis' },
                inject: [SECURE_CONTEXT_FUNCTIONS_MODULE],
                write: false,
                logLevel: 'silent',
                ...hostedWebModuleOutputNames,
            };
            const buildModules = (entry: string, worker: boolean): Promise<BuildResult<{ write: false }>> => build({
                ...options,
                write: false,
                entryPoints: { [worker ? 'worker' : 'app']: entry },
                outdir: outputDirectory,
                ...(worker ? {
                    // The resource server serves a module. The opaque browser
                    // host rewrites the banner URL and runs the same standalone
                    // body as a classic worker, which can load an opaque blob.
                    format: 'iife',
                    define: { ...options.define, 'import.meta.url': ARTIFACT_HTML_WORKER_MODULE_URL_NAME_V1 },
                    banner: { js: ARTIFACT_HTML_WORKER_MODULE_URL_BANNER_V1 },
                } satisfies BuildOptions : {}),
                plugins: [
                    ...options.plugins ?? [],
                    hostedWebModuleAssets(
                        async (source) => (await buildModules(source, true)).outputFiles!,
                        outputDirectory,
                        workerAssets,
                    ),
                ],
            });
            const compiled = await buildModules(conventionalSourceEntry, false);
            compiledFiles = [...workerAssets.values(), ...compiled.outputFiles!];
        } catch (cause) {
            const diagnostic = (cause as Readonly<{
                errors?: readonly Readonly<{ text?: string }>[];
            }>).errors?.find((error) => typeof error.text === 'string')?.text
                ?? (cause instanceof Error ? cause.message : undefined);
            throw new PluginUiBuildError(
                'hosted_static_compile_failed',
                `Hosted-static artifact "${declaration.artifactId}" failed to compile${diagnostic ? `: ${diagnostic}` : ''}`,
                declaration.artifactId,
            );
        }
        const stagedPaths = new Map(files.map((file) => [file.relativePath, file.bytes]));
        for (const file of compiledFiles) {
            const outputPath = relative(outputDirectory, file.path).split(sep).join('/');
            const relativePath = `hosted-web/${declaration.artifactId}/assets/${outputPath}`;
            const staged = stagedPaths.get(relativePath);
            if (staged) {
                if (Buffer.from(staged).equals(file.contents)) continue;
                throw new PluginUiBuildError(
                    'hosted_static_output_graph_invalid',
                    `Hosted-static artifact "${declaration.artifactId}" emits conflicting bytes at "${relativePath}"`,
                    declaration.artifactId,
                );
            }
            stagedPaths.set(relativePath, file.contents);
            files.push(Object.freeze({
                bytes: file.contents,
                relativePath,
            }));
        }
        files.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
    }
    const expectedEntry = `hosted-web/${declaration.artifactId}/index.html`;
    if (!files.some((file) => file.relativePath === expectedEntry)) {
        throw new PluginUiBuildError(
            'hosted_static_index_missing',
            `Hosted-static artifact "${declaration.artifactId}" requires a root index.html`,
            declaration.artifactId,
        );
    }
    return Object.freeze(files);
}

export async function buildUniversalPluginUiArtifacts(
    projectRootInput: string,
    manifestPath?: string,
    options: Readonly<{
        outputDir?: string;
        exportConditions?: readonly string[];
        resolveSourceImport?: (specifier: string) => string | undefined;
        observeProtocolExternal?: (specifier: string, external: boolean) => void;
    }> = {},
): Promise<BuildUniversalPluginUiArtifactsResult> {
    const projectRoot = resolve(projectRootInput);
    const { executable: declarations, hostedStatic: hostedStaticDeclarations } = await discoverAllPluginUiArtifacts(
        projectRoot,
        manifestPath,
        options.exportConditions,
    );
    const compileUniversal = declarations.length > 0
        ? (await import('./universalCommonJsCompiler.js')).compileUniversalPluginUiCommonJs
        : null;
    const [compiled, stagedHostedStatic] = await Promise.all([
        compileUniversal
            ? mapBounded(declarations, UI_ARTIFACT_BUILD_CONCURRENCY, (declaration) => compileUniversal({
                projectRoot,
                entryPath: declaration.entryPath,
                artifactId: declaration.artifactId,
                requestedExports: declaration.requestedExports,
                exportConditions: options.exportConditions,
                resolveSourceImport: options.resolveSourceImport,
                collectionMigrationManifest: declaration.collectionMigrationManifest,
                observeProtocolExternal: options.observeProtocolExternal,
            }))
            : Promise.resolve([]),
        mapBounded(hostedStaticDeclarations, UI_ARTIFACT_BUILD_CONCURRENCY, async (declaration) => Object.freeze({
            artifactId: declaration.artifactId,
            files: await collectHostedStaticFiles(declaration, options.exportConditions, options.resolveSourceImport),
        })),
    ]);
    const entries: unknown[] = compiled.map((artifact) => {
        const file = Object.freeze({
            relativePath: artifact.relativePath,
            bytes: artifact.bytes,
        });
        return Object.freeze({
            artifactId: artifact.artifactId,
            tier: 'reactNative' as const,
            entry: artifact.relativePath,
            files: [Object.freeze({
                relativePath: artifact.relativePath,
                digest: computePluginUiArtifactSha256DigestV1(artifact.bytes),
                byteSize: artifact.bytes.byteLength,
            })] as const,
            digest: computePluginUiArtifactFileSetSha256DigestV1([file]),
            builtWith: Object.freeze({ bundler: 'esbuild' as const, version: artifact.esbuildVersion }),
            // Hosts admit the artifact only when they provide every module it left external.
            executable: Object.freeze({ exports: artifact.exports, hostModules: artifact.externalSpecifiers }),
            hostUiApiRange: PLUGIN_UI_HOST_API_HOSTED_BASELINE_RANGE_V1,
        });
    });
    for (const artifact of stagedHostedStatic) {
        const files = artifact.files.map((file) => Object.freeze({
            relativePath: file.relativePath,
            digest: computePluginUiArtifactSha256DigestV1(file.bytes),
            byteSize: file.bytes.byteLength,
        }));
        entries.push(Object.freeze({
            artifactId: artifact.artifactId,
            tier: 'hostedWeb' as const,
            entry: `hosted-web/${artifact.artifactId}/index.html`,
            files,
            digest: computePluginUiArtifactFileSetSha256DigestV1(artifact.files),
            builtWith: Object.freeze({ staging: 'staticDirectory' as const }),
            hostUiApiRange: PLUGIN_UI_HOST_API_HOSTED_BASELINE_RANGE_V1,
        }));
    }
    const manifest = PluginUiArtifactsManifestV2Schema.parse({
        version: PLUGIN_UI_ARTIFACT_GRAMMAR_VERSION_V2,
        entries,
    });

    const workspaceDistOutputDir = process.env.HAPPIER_WORKSPACE_DIST_OUTPUT_DIR?.trim();
    const artifactsRoot = options.outputDir ? resolve(options.outputDir) : workspaceDistOutputDir
        ? join(resolve(workspaceDistOutputDir), 'happier-plugin-ui')
        : join(projectRoot, ...PLUGIN_UI_ARTIFACTS_ROOT_RELATIVE_PATH.split('/'));
    const manifestJsonText = `${JSON.stringify(manifest, null, 2)}\n`;
    // Fast-path for 0-UI plugins whose output directory already contains the exact empty inventory with no stale files.
    if (compiled.length === 0 && stagedHostedStatic.length === 0) {
        try {
            const existingEntries = await readdir(artifactsRoot);
            if (existingEntries.length === 1 && existingEntries[0] === PLUGIN_UI_ARTIFACTS_MANIFEST_FILE) {
                const existingManifest = await readFile(join(artifactsRoot, PLUGIN_UI_ARTIFACTS_MANIFEST_FILE), 'utf8');
                if (existingManifest === manifestJsonText) {
                    return Object.freeze({ artifactsRoot, manifest });
                }
            }
        } catch {
            // Missing or unreadable existing artifacts root falls through to atomic publication.
        }
    }
    await mkdir(dirname(artifactsRoot), { recursive: true });
    const stagingParent = resolvePluginUiArtifactsStagingParent(artifactsRoot);
    await mkdir(stagingParent, { recursive: true });
    const stagedRoot = await mkdtemp(join(stagingParent, 'publication-'));
    const previousRoot = `${stagedRoot}.previous`;
    let previousMoved = false;
    try {
        const filesToWrite: Array<Readonly<{ relativePath: string; bytes: Uint8Array }>> = [
            ...compiled.map((artifact) => ({ relativePath: artifact.relativePath, bytes: artifact.bytes })),
            ...stagedHostedStatic.flatMap((artifact) => artifact.files),
        ];
        const uniqueDirs = [...new Set(filesToWrite.map((file) => dirname(join(stagedRoot, ...file.relativePath.split('/')))))];
        await Promise.all(uniqueDirs.map((dir) => mkdir(dir, { recursive: true })));
        await Promise.all(filesToWrite.map((file) => writeFile(join(stagedRoot, ...file.relativePath.split('/')), file.bytes)));
        await writeFile(
            join(stagedRoot, PLUGIN_UI_ARTIFACTS_MANIFEST_FILE),
            manifestJsonText,
            'utf8',
        );
        try {
            await rename(artifactsRoot, previousRoot);
            previousMoved = true;
        } catch (cause) {
            if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause;
        }
        try {
            await rename(stagedRoot, artifactsRoot);
        } catch (cause) {
            if (previousMoved) {
                await rename(previousRoot, artifactsRoot);
                previousMoved = false;
            }
            throw cause;
        }
        if (previousMoved) {
            await rm(previousRoot, { recursive: true, force: true });
            previousMoved = false;
        }
    } finally {
        await rm(stagedRoot, { recursive: true, force: true });
    }
    return Object.freeze({ artifactsRoot, manifest });
}
