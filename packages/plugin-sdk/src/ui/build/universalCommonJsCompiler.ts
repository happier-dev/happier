import { readFile, readdir } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import type { PluginObject, types as BabelTypes } from '@babel/core';
import { build, version as esbuildVersion, type BuildOptions, type Metafile, type Plugin } from 'esbuild';

import { isPluginUiHostRuntimeExternalSpecifierV1 } from '@happier-dev/protocol/plugins/ui/hostModuleAdmission';
import { describeNonAsciiCode } from '@happier-dev/cli-common/sourceRuntimeEntries';
import { projectCollectionMigrationArtifactManifest, UNIVERSAL_PLUGIN_UI_EXPORT_CONDITIONS } from './manifestArtifactDiscovery.js';

export { UNIVERSAL_PLUGIN_UI_EXPORT_CONDITIONS };

export class PluginUiUniversalCompilerError extends Error {
    readonly code: string;
    readonly artifactId: string;

    constructor(code: string, artifactId: string, message: string) {
        super(message);
        this.name = 'PluginUiUniversalCompilerError';
        this.code = code;
        this.artifactId = artifactId;
    }
}

export type UniversalPluginUiCommonJsCompileResult = Readonly<{
    artifactId: string;
    relativePath: `react-native/${string}/entry.cjs.bundle`;
    bytes: Uint8Array;
    exports: readonly string[];
    externalSpecifiers: readonly string[];
    esbuildVersion: string;
    metafile: Metafile;
    outputFiles: readonly Readonly<{ path: string; bytes: Uint8Array }>[];
}>;

const nodeBuiltins = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));
// Go RE2-compatible (no /u flag) for esbuild onResolve filters.
const unsupportedAssetExtension = /\.(?:avif|bmp|gif|ico|jpe?g|mp3|mp4|otf|pdf|png|svg|ttf|wav|webm|webp|woff2?)$/i;
const platformVariantSourceExtension = /\.(?:[cm]?[jt]sx?|json)$/u;
const platformVariantSuffix = /\.(?:ios|android|native|web)(?=\.[^./\\]+$)/u;
const platformVariantTailExtension = /^(?:ios|android|native|web)\.(?:[cm]?[jt]sx?|json)$/u;

function isPathWithinRoot(root: string, candidate: string): boolean {
    const relativePath = relative(root, candidate);
    return relativePath === '' || (
        !isAbsolute(relativePath)
        && relativePath !== '..'
        && !relativePath.startsWith(`..${sep}`)
    );
}

function isPluginOwnedInput(projectRoot: string, inputPath: string): boolean {
    if (!isPathWithinRoot(projectRoot, inputPath)) return false;
    return !relative(projectRoot, inputPath).split(/[/\\]/u).includes('node_modules');
}

async function assertPortablePluginOwnedInputs(
    projectRoot: string,
    artifactId: string,
    metafileInputs: Readonly<Record<string, unknown>>,
): Promise<void> {
    const sourceChecks: Array<Readonly<{
        displayPath: string;
        directoryPath: string;
        stemPrefix: string;
    }>> = [];
    const uniqueDirs = new Set<string>();
    for (const metafileInput of Object.keys(metafileInputs)) {
        const inputPath = isAbsolute(metafileInput) ? metafileInput : resolve(projectRoot, metafileInput);
        if (!isPluginOwnedInput(projectRoot, inputPath)) continue;
        const inputName = basename(inputPath);
        const displayPath = relative(projectRoot, inputPath);
        if (platformVariantSuffix.test(inputName)) {
            throw new PluginUiUniversalCompilerError(
                'platform_variant_unsupported',
                artifactId,
                `Executable Plugin UI artifact "${artifactId}" reaches platform-specific source "${displayPath}"; use one portable source graph and branch on Platform.OS at runtime`,
            );
        }
        const extension = extname(inputName);
        if (!platformVariantSourceExtension.test(extension)) continue;
        const stemPrefix = `${inputName.slice(0, -extension.length)}.`;
        const directoryPath = dirname(inputPath);
        uniqueDirs.add(directoryPath);
        sourceChecks.push({ displayPath, directoryPath, stemPrefix });
    }
    if (sourceChecks.length === 0) return;
    const directoryEntries = new Map<string, readonly string[]>();
    await Promise.all([...uniqueDirs].map(async (dir) => {
        directoryEntries.set(dir, await readdir(dir));
    }));
    for (const { displayPath, directoryPath, stemPrefix } of sourceChecks) {
        const siblingNames = directoryEntries.get(directoryPath)!;
        const platformSibling = siblingNames.find((candidate) => (
            candidate.startsWith(stemPrefix)
            && platformVariantTailExtension.test(candidate.slice(stemPrefix.length))
        ));
        if (platformSibling) {
            throw new PluginUiUniversalCompilerError(
                'platform_variant_ambiguous',
                artifactId,
                `Executable Plugin UI artifact "${artifactId}" reaches portable source "${displayPath}" beside platform variant "${relative(projectRoot, join(directoryPath, platformSibling))}"; remove the ambiguous platform sibling and branch on Platform.OS at runtime`,
            );
        }
    }
}

function compilerPolicyPlugin(
    artifactId: string,
    resolveSourceImport?: (specifier: string) => string | undefined,
    observeProtocolExternal?: (specifier: string, external: boolean) => void,
): Plugin {
    const resolveBrowserBuiltin = Symbol('resolveBrowserBuiltin');
    return {
        name: 'happier-plugin-ui-universal-cjs-policy',
        setup(pluginBuild) {
            const handlePolicyResolve = async (args: Parameters<Parameters<typeof pluginBuild.onResolve>[1]>[0]) => {
                if (args.path === '@happier-dev/plugin-ui/presentation'
                    || args.path.startsWith('@happier-dev/plugin-ui/presentation/')) {
                    throw new PluginUiUniversalCompilerError(
                        'host_private_import_unsupported',
                        artifactId,
                        `Executable Plugin UI artifact "${artifactId}" imports host-private "${args.path}"; use @happier-dev/plugin-ui/components`,
                    );
                }
                if (args.path === 'react-native-web' && args.kind !== 'entry-point') {
                    throw new PluginUiUniversalCompilerError(
                        'direct_react_native_web_import',
                        artifactId,
                        `Executable Plugin UI artifact "${artifactId}" must import react-native, not react-native-web`,
                    );
                }
                if (nodeBuiltins.has(args.path)) {
                    if (args.pluginData === resolveBrowserBuiltin) return null;
                    const resolution = await pluginBuild.resolve(args.path, {
                        importer: args.importer, resolveDir: args.resolveDir, kind: args.kind,
                        pluginData: resolveBrowserBuiltin,
                    });
                    // A dependency's browser map may explicitly turn an optional
                    // Node import off. Let esbuild emit its empty module.
                    if (resolution.errors.length === 0 && !resolution.external
                        && resolution.namespace === '' && resolution.path === args.path) return null;
                    throw new PluginUiUniversalCompilerError(
                        'node_builtin_unsupported',
                        artifactId,
                        `Executable Plugin UI artifact "${artifactId}" imports unsupported Node built-in "${args.path}"`,
                    );
                }
                // Host-provided Protocol subpaths come from the host's own instance: an
                // artifact never carries a private copy of the Protocol schema graph.
                const hostExternal = isPluginUiHostRuntimeExternalSpecifierV1(args.path);
                if (args.path === '@happier-dev/protocol' || args.path.startsWith('@happier-dev/protocol/')) {
                    observeProtocolExternal?.(args.path, hostExternal);
                }
                if (hostExternal) {
                    return { path: args.path, external: true };
                }
                if (unsupportedAssetExtension.test(args.path)) {
                    throw new PluginUiUniversalCompilerError(
                        'binary_asset_import_unsupported',
                        artifactId,
                        `Executable Plugin UI artifact "${artifactId}" imports a binary asset; use Plugin Resources, a bounded data representation, or hosted static UI`,
                    );
                }
                if (/^[^./#]/u.test(args.path)) {
                    const sourcePath = resolveSourceImport?.(args.path);
                    if (sourcePath) {
                        // Let esbuild retain package-owned sideEffects metadata
                        // when authoring builds redirect a package to its source.
                        return pluginBuild.resolve(sourcePath, {
                            kind: args.kind, resolveDir: args.resolveDir, importer: args.importer,
                        });
                    }
                }
                return null;
            };
            // Only bare specifiers and binary asset extensions need policy inspection;
            // relative JS/TS/JSON imports stay inside esbuild's native resolver with zero IPC.
            pluginBuild.onResolve({ filter: /^[^./#]/ }, handlePolicyResolve);
            pluginBuild.onResolve({ filter: unsupportedAssetExtension }, handlePolicyResolve);
        },
    };
}

/**
 * The native app evaluates artifacts with Hermes, whose `new Function` compiles `let`/`const` to one
 * function-scoped binding: every closure created in a loop shares it. esbuild keeps those loops at any target,
 * including its own namespace helper, so a plugin's `React.useMemo` would read React's last export. Lower them
 * here, once, for the one universal artifact. Class syntax also needs lowering: this evaluator rejects
 * small class bodies at parse time and can miscompile construction in large ones as undefined.prototype.
 */
// esbuild escapes non-ASCII names as `\u` sequences; Babel reprints them raw.
// Property positions can carry the name as an escaped string instead.
// Kept license comments are inert text, so their non-ASCII is written as escapes.
function createKeepAsciiOutput(babelTypes: typeof BabelTypes): () => PluginObject {
    return () => ({ pre(file) {
        for (const comment of file.ast.comments ?? []) {
            comment.value = comment.value.replace(/[^\x00-\x7f]/gu, (char) => `\\u{${char.codePointAt(0)!.toString(16)}}`);
        }
    }, visitor: { Identifier(path) {
        if (/^[\x00-\x7f]*$/u.test(path.node.name)) return;
        const { parent } = path;
        if ((babelTypes.isObjectProperty(parent) || babelTypes.isObjectMethod(parent))
            && parent.key === path.node && !parent.computed) {
            path.replaceWith(babelTypes.stringLiteral(path.node.name));
        } else if (babelTypes.isMemberExpression(parent) && parent.property === path.node && !parent.computed) {
            path.parentPath.replaceWith({
                ...parent,
                computed: true,
                property: babelTypes.stringLiteral(path.node.name),
            });
        }
    } } });
}

async function lowerHermesSyntax(artifactId: string, source: string): Promise<Uint8Array> {
    const isAscii = /^[\x00-\x7f]*$/u.test(source);
    const hasClass = /\bclass\b/u.test(source);
    const hasBlockScoping = /\b(?:let|const)\b/u.test(source);
    if (isAscii && !hasClass && !hasBlockScoping) {
        return new TextEncoder().encode(source);
    }
    const [babelCore, transformClassesMod, transformBlockScopingMod] = await Promise.all([
        import('@babel/core'),
        hasClass ? import('@babel/plugin-transform-classes') : Promise.resolve(null),
        hasBlockScoping ? import('@babel/plugin-transform-block-scoping') : Promise.resolve(null),
    ]);
    const plugins: Array<unknown> = [];
    if (transformClassesMod) plugins.push(transformClassesMod.default ?? transformClassesMod);
    if (transformBlockScopingMod) plugins.push(transformBlockScopingMod.default ?? transformBlockScopingMod);
    if (!isAscii) plugins.push(createKeepAsciiOutput(babelCore.types));
    const lowered = await babelCore.transformAsync(source, {
        configFile: false, babelrc: false, browserslistConfigFile: false, sourceType: 'script', minified: true,
        // Keep esbuild's ASCII escapes when strings are reprinted.
        generatorOpts: { jsescOption: { minimal: false } },
        shouldPrintComment: comment => /@license|@preserve|^!/u.test(comment),
        plugins: plugins as Parameters<typeof babelCore.transformAsync>[1] extends { plugins?: infer P } ? P : never,
    }).catch((cause: unknown) => {
        throw new PluginUiUniversalCompilerError('compile_failed', artifactId,
            `Executable Plugin UI artifact "${artifactId}" failed to compile: ${cause instanceof Error ? cause.message : String(cause)}`);
    });
    if (typeof lowered?.code !== 'string') {
        throw new PluginUiUniversalCompilerError('compile_failed', artifactId, `Executable Plugin UI artifact "${artifactId}" produced no output`);
    }
    const bytes = new TextEncoder().encode(lowered.code);
    // Escaping a regular expression can change its observable `.source`.
    // Keep parser-owned spellings intact when ASCII output would change them.
    if (describeNonAsciiCode(bytes)) {
        console.warn('[non_ascii_output] Plugin UI artifact retained non-ASCII syntax', { artifactId });
    }
    return bytes;
}

async function reportBundledHostModules(projectRoot: string, artifactId: string, metafile: Metafile): Promise<void> {
    const packages = new Map<string, Readonly<{ name: string; root: string }> | null>();
    async function packageAt(directory: string): Promise<Readonly<{ name: string; root: string }> | null> {
        if (packages.has(directory)) return packages.get(directory)!;
        let owner = null;
        try {
            const manifest: unknown = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
            if (manifest && typeof manifest === 'object' && 'name' in manifest && typeof manifest.name === 'string') {
                owner = { name: manifest.name, root: directory };
            }
        } catch (cause) {
            if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause;
            const parent = dirname(directory);
            if (parent !== directory) owner = await packageAt(parent);
        }
        packages.set(directory, owner);
        return owner;
    }
    const modules = new Set<string>();
    for (const output of Object.values(metafile.outputs)) {
        for (const [path, contribution] of Object.entries(output.inputs)) {
            if (contribution.bytesInOutput === 0) continue;
            const absolutePath = resolve(projectRoot, path);
            const owner = await packageAt(dirname(absolutePath));
            if (!owner) continue;
            if (isPluginUiHostRuntimeExternalSpecifierV1(owner.name)) modules.add(owner.name);
            else if (owner.name === '@happier-dev/plugin-sdk'
                && /^(?:src|dist)[/\\]ui[/\\]client[/\\]/u.test(relative(owner.root, absolutePath))) {
                modules.add('@happier-dev/plugin-sdk/ui/client');
            }
        }
    }
    if (modules.size > 0) {
        console.warn('[bundled_host_module] Plugin UI artifact includes host-provided module code', {
            artifactId, modules: [...modules].sort(),
        });
    }
}

export async function compileUniversalPluginUiCommonJs(input: Readonly<{
    projectRoot: string;
    entryPath: string;
    artifactId: string;
    requestedExports: readonly string[];
    exportConditions?: readonly string[];
    resolveSourceImport?: (specifier: string) => string | undefined;
    collectionMigrationManifest?: Readonly<Record<string, unknown>>;
    observeProtocolExternal?: (specifier: string, external: boolean) => void;
}>): Promise<UniversalPluginUiCommonJsCompileResult> {
    const projectRoot = resolve(input.projectRoot);
    const entryPath = isAbsolute(input.entryPath) ? input.entryPath : resolve(projectRoot, input.entryPath);
    const relativePath = `react-native/${input.artifactId}/entry.cjs.bundle` as const;
    const outputPath = join(projectRoot, relativePath);
    // Discovery supplies the same captured declaration used to select this
    // artifact. Its authored entry returns only callbacks, so portable code
    // never has to evaluate the daemon's full plugin definition.
    // The installed host parses this as a manifest, then reads only the
    // plugin identity and Collection declarations. Preserve those declarations
    // verbatim so their contracts and callback admission keep the same basis.
    const migrationManifest = input.collectionMigrationManifest;
    const portableMigrationManifest = migrationManifest && projectCollectionMigrationArtifactManifest(migrationManifest);
    const entry = portableMigrationManifest
        ? { stdin: {
            contents: [
                `export * from ${JSON.stringify(entryPath)};`,
                ...(input.requestedExports.includes('default')
                    ? [`export { default } from ${JSON.stringify(entryPath)};`]
                    : []),
                `import { collectionMigrations as callbacks } from ${JSON.stringify(entryPath)};`,
                `const manifest = JSON.parse(${JSON.stringify(JSON.stringify(portableMigrationManifest))});`,
                'export function collectionMigrations() { return { manifest, collectionMigrations: callbacks() }; }',
            ].join('\n'),
            resolveDir: projectRoot,
            sourcefile: 'collection-migration-artifact.js',
            loader: 'js' as const,
        } }
        : { entryPoints: [entryPath] };
    const resolutionOptions = {
        absWorkingDir: projectRoot,
        bundle: true,
        packages: 'bundle',
        platform: 'browser',
        mainFields: ['module', 'main'],
        conditions: [...(input.exportConditions ?? []), ...UNIVERSAL_PLUGIN_UI_EXPORT_CONDITIONS],
    } satisfies Pick<BuildOptions, 'absWorkingDir' | 'bundle' | 'packages' | 'platform' | 'mainFields' | 'conditions'>;
    let result;
    try {
        result = await build({
            ...resolutionOptions,
            ...entry,
            outfile: outputPath,
            format: 'cjs',
            splitting: false,
            minify: true,
            treeShaking: true,
            jsx: 'automatic',
            sourcemap: false,
            legalComments: 'eof',
            // Hosts evaluate this text with `new Function`; one non-ASCII
            // character would make the engine keep the whole source two-byte.
            charset: 'ascii',
            target: 'es2020',
            // Hermes's dynamic evaluator leaves async arrows undefined in large
            // artifacts. esbuild lowers them to supported generator functions.
            supported: { 'async-await': false },
            metafile: true,
            write: false,
            plugins: [
                compilerPolicyPlugin(input.artifactId, input.resolveSourceImport, input.observeProtocolExternal),
            ],
            logLevel: 'silent',
        });
    } catch (cause) {
        if (cause instanceof PluginUiUniversalCompilerError) throw cause;
        const policyError = (cause as Readonly<{
            errors?: readonly Readonly<{ detail?: unknown; text?: string }>[];
        }>).errors?.find((error) => error.detail instanceof PluginUiUniversalCompilerError)?.detail;
        if (policyError instanceof PluginUiUniversalCompilerError) throw policyError;
        const diagnostic = (cause as Readonly<{
            errors?: readonly Readonly<{ text?: string }>[];
        }>).errors?.find((error) => typeof error.text === 'string')?.text
            ?? (cause instanceof Error ? cause.message : undefined);
        throw new PluginUiUniversalCompilerError(
            'compile_failed',
            input.artifactId,
            `Executable Plugin UI artifact "${input.artifactId}" failed to compile${diagnostic ? `: ${diagnostic}` : ''}`,
        );
    }

    if (result.outputFiles.length !== 1) {
        throw new PluginUiUniversalCompilerError(
            'unexpected_output_graph',
            input.artifactId,
            `Executable Plugin UI artifact "${input.artifactId}" must emit exactly one file`,
        );
    }
    await assertPortablePluginOwnedInputs(projectRoot, input.artifactId, result.metafile.inputs);
    const externalSpecifiers = [...new Set(
        Object.values(result.metafile.outputs).flatMap((metafileOutput) => (
            metafileOutput.imports
                .filter((importRecord) => importRecord.external)
                .map((importRecord) => importRecord.path)
        )),
    )].sort();
    const unexpectedExternal = externalSpecifiers.find((specifier) => !isPluginUiHostRuntimeExternalSpecifierV1(specifier));
    if (unexpectedExternal) {
        throw new PluginUiUniversalCompilerError(
            'unexpected_external',
            input.artifactId,
            `Executable Plugin UI artifact "${input.artifactId}" retained unexpected external import "${unexpectedExternal}"`,
        );
    }
    const output = result.outputFiles[0]!;
    // Overlap V8 Babel lowering with Go-side exportAnalysis and bundled-module fs inspection.
    const [bytes, , exportAnalysis] = await Promise.all([
        lowerHermesSyntax(input.artifactId, output.text),
        reportBundledHostModules(projectRoot, input.artifactId, result.metafile),
        build({
            ...resolutionOptions,
            // Follow re-exports from the authored entry without letting the
            // migration wrapper supply a missing export.
            entryPoints: [entryPath],
            outfile: join(projectRoot, '.happier-plugin-ui-export-analysis.mjs'),
            format: 'esm',
            jsx: 'automatic',
            target: 'es2020',
            metafile: true,
            write: false,
            plugins: [compilerPolicyPlugin(input.artifactId, input.resolveSourceImport)],
            logLevel: 'silent',
        }),
    ]);
    const emittedExports = [...(Object.values(exportAnalysis.metafile.outputs)[0]?.exports ?? [])].sort();
    const requestedExports = [...new Set(input.requestedExports)].sort();
    const missingExport = requestedExports.find((name) => !emittedExports.includes(name));
    if (missingExport) {
        throw new PluginUiUniversalCompilerError(
            'requested_export_missing',
            input.artifactId,
            `Executable Plugin UI artifact "${input.artifactId}" does not export "${missingExport}"`,
        );
    }

    return Object.freeze({
        artifactId: input.artifactId,
        relativePath,
        bytes,
        exports: Object.freeze(requestedExports),
        externalSpecifiers: Object.freeze(externalSpecifiers),
        esbuildVersion,
        metafile: result.metafile,
        outputFiles: Object.freeze([Object.freeze({
            path: output.path,
            bytes: bytes.slice(),
        })]),
    });
}
