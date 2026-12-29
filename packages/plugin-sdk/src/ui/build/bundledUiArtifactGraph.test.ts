import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { evaluatePortableCommonJs } from '../../test-support/evaluatePortableCommonJs.js';
import { pathToFileURL } from 'node:url';
import * as React from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { derivePluginAccountExecutionArtifactSlots } from '@happier-dev/protocol/plugins/contributions/catalog';
import { PLUGIN_UI_HOST_RUNTIME_EXTERNAL_SPECIFIERS } from '@happier-dev/protocol/plugins/ui';
import { pluginPackageNameToPackageId, readBundledPluginPackageNames } from '../../../../../apps/cli/scripts/build-owned/bundledPluginMembership.js';
import { bundledPluginManifestAssetRelativePath } from '../../../../../apps/cli/scripts/build-owned/bundledPlugins/manifestAssetPath.mjs';
import { readIndexedBundledDeclarationManifest } from '../../../../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { PLUGIN_MANIFEST as deepSeekManifest } from '../../../../plugins/deepseek/src/manifest.js';
import { packageNameOfSpecifier, readWorkspacePackages, resolveWorkspaceSource } from '../../../../cli-common/sourceRuntimeEntries.mjs';
import type { ProviderUsageParser } from '../../providers/index.js';
import { buildUniversalPluginUiArtifacts } from './buildUniversalUiArtifacts.js';
import { discoverExecutablePluginUiArtifacts, discoverPluginUiArtifactsFromManifest } from './manifestArtifactDiscovery.js';
import { compileUniversalPluginUiCommonJs } from './universalCommonJsCompiler.js';

const pluginNames = ['channels', 'deploy-cloudflare', 'deploy-vercel', 'deployment-neon', 'deployment-supabase', 'inspector', 'machine-freestyle', 'posthog', 'scm-azure-devops', 'scm-bitbucket', 'scm-github', 'scm-gitlab', 'sentry', 'triage'];

describe('portable Connected Account authentication entry graphs', () => {
    describe.each(['codex', 'claude', 'antigravity', 'deploy-cloudflare', 'gemini', 'machine-vercel'])('%s', (plugin) => {
        const repositoryRoot = resolve(import.meta.dirname, '../../../../..');
        const projectRoot = join(repositoryRoot, 'packages/plugins', plugin);
        let manifest: { contributes: { connectedAccountDescriptors?: readonly {
            authentication: { account?: { artifactId: string; exportName: string } };
        }[] } };
        beforeAll(async () => {
            ({ PLUGIN_MANIFEST: manifest } = await import(pathToFileURL(join(projectRoot, 'src/manifest.ts')).href));
        });
        it('discovers, compiles and evaluates the declared Account authentication without a Node or native host', async () => {
            const packages = await readWorkspacePackages(repositoryRoot);
            const scratch = await mkdtemp(join(tmpdir(), 'happier-auth-artifact-graph-'));
            try {
                const manifestPath = join(scratch, 'manifest.json');
                // Other executable families have independent publication gates. Keep
                // the real auth declaration and package export under this gate.
                await writeFile(manifestPath, JSON.stringify({ contributes: {
                    connectedAccountDescriptors: manifest.contributes.connectedAccountDescriptors,
                } }), 'utf8');
                const declarations = await discoverExecutablePluginUiArtifacts(projectRoot, manifestPath, ['happier-source']);
                const targets = manifest.contributes.connectedAccountDescriptors?.flatMap(descriptor =>
                    descriptor.authentication.account ? [descriptor.authentication.account] : []) ?? [];
                expect(targets.length, 'Auth must publish through the ordinary Account artifact declaration').toBeGreaterThan(0);
                for (const target of targets) {
                    const declaration = declarations.find(entry => entry.artifactId === target.artifactId);
                    if (!declaration) throw new Error('Account authentication artifact is missing');
                    expect(declaration.requestedExports).toContain(target.exportName);
                    const compiled = await compileUniversalPluginUiCommonJs({
                        ...declaration, projectRoot, exportConditions: ['happier-source'],
                        resolveSourceImport: specifier => packages.has(packageNameOfSpecifier(specifier))
                            ? resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] }) : undefined,
                    });
                    const module = { exports: {} as Record<string, unknown> };
                    evaluatePortableCommonJs(new TextDecoder().decode(compiled.bytes), module);
                    expect(module.exports[target.exportName]).toBeTypeOf('function');
                }
            } finally {
                await rm(scratch, { recursive: true, force: true });
            }
        });
    });
});

describe('bundled Account Provider parser artifacts', () => {
    const repositoryRoot = resolve(import.meta.dirname, '../../../../..');

    it('ships the Account parser slots from bundled plugin manifests in the App build', async () => {
        const app = JSON.parse(await readFile(join(repositoryRoot, 'apps/ui/package.json'), 'utf8'));
        const parserPackages = await Promise.all(readBundledPluginPackageNames(repositoryRoot).map(async (packageName) => {
            const id = pluginPackageNameToPackageId(packageName);
            const projectRoot = join(repositoryRoot, 'packages/plugins', id);
            const manifest = readIndexedBundledDeclarationManifest(join(repositoryRoot, 'apps/cli', bundledPluginManifestAssetRelativePath(id)));
            const { contributes } = manifest;
            if (!contributes || typeof contributes !== 'object' || Array.isArray(contributes)) {
                throw new Error(`Expected bundled contribution declarations for ${id}`);
            }
            const slots = derivePluginAccountExecutionArtifactSlots({ ...contributes })
                .filter(({ registrationRight }) => registrationRight.family === 'providers');
            if (slots.length === 0) return false;

            const pkg = JSON.parse(await readFile(join(projectRoot, 'package.json'), 'utf8'));
            expect.soft(app.dependencies[packageName], `the App includes ${packageName}`).toBe(pkg.version);
            const { executable } = discoverPluginUiArtifactsFromManifest(projectRoot, pkg, manifest, ['happier-source']);
            for (const { registrationRight: { target } } of slots) {
                expect.soft(executable.find(entry => entry.artifactId === target.artifactId)?.requestedExports,
                    `the compiler emits ${packageName}/${target.artifactId}:${target.exportName}`).toContain(target.exportName);
            }
            return true;
        }));
        expect(parserPackages).toContain(true);
    }, 120_000);

    it('emits and runs a real Account parser at the normalized export name', async () => {
        const projectRoot = join(repositoryRoot, 'packages/plugins/deepseek');
        const packages = await readWorkspacePackages(repositoryRoot);
        const scratch = await mkdtemp(join(tmpdir(), 'happier-provider-parser-graph-'));
        try {
            const manifestPath = join(scratch, 'manifest.json');
            // A serialized export name is normalized by the Account registration owner.
            const providers = deepSeekManifest.contributes.providers?.map(provider => {
                const { accountParsers } = provider;
                if (!accountParsers || typeof accountParsers !== 'object' ||
                    !('exportName' in accountParsers) || typeof accountParsers.exportName !== 'string') {
                    throw new Error('Expected a DeepSeek Account parser export');
                }
                return { ...provider, accountParsers: { ...accountParsers, exportName: ` ${accountParsers.exportName} ` } };
            });
            await writeFile(manifestPath, JSON.stringify({ contributes: { providers } }), 'utf8');
            const publication = await buildUniversalPluginUiArtifacts(projectRoot, manifestPath, {
                outputDir: join(scratch, 'artifacts'),
                exportConditions: ['happier-source'],
                resolveSourceImport: specifier => packages.has(packageNameOfSpecifier(specifier))
                    ? resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] }) : undefined,
            });
            const artifact = publication.manifest.entries.find(entry =>
                entry.tier === 'reactNative' && entry.artifactId === 'provider-parsers');
            if (!artifact || artifact.tier !== 'reactNative') throw new Error('DeepSeek Account artifact is missing');
            expect(artifact.executable.exports).toEqual(['activate']);

            const module = { exports: {} as Record<string, unknown> };
            evaluatePortableCommonJs(await readFile(join(publication.artifactsRoot, artifact.entry), 'utf8'), module);
            const activate = module.exports.activate;
            if (typeof activate !== 'function') throw new Error('DeepSeek Account activation is missing');
            const registerUsageParser = vi.fn<(providerId: string, parserId: string, parse: ProviderUsageParser) => void>();
            activate({ providers: { registerCatalogParser() {}, registerUsageParser } });
            const [providerId, parserId, parse] = registerUsageParser.mock.calls[0]!;
            expect([providerId, parserId]).toEqual(['deepseek', 'deepseek-balance']);
            expect(parse({
                is_available: true,
                balance_infos: [{ currency: 'USD', total_balance: '12.30' }],
            })).toMatchObject({ meters: [{ meterId: 'balance-USD', currency: 'USD', remaining: 12.3 }] });
        } finally {
            await rm(scratch, { recursive: true, force: true });
        }
    }, 120_000);
});

describe('bundled Plugin UI artifact graph', () => {
    it.each(pluginNames)('publishes every declared %s executable and evaluates UI exports through the canonical source compiler', async (plugin) => {
        const repositoryRoot = resolve(import.meta.dirname, '../../../../..');
        const packages = await readWorkspacePackages(repositoryRoot);
        const scratch = await mkdtemp(join(tmpdir(), 'happier-plugin-ui-artifact-graph-'));
        const resolveSourceImport = (specifier: string) => packages.has(packageNameOfSpecifier(specifier))
            ? resolveWorkspaceSource(packages, specifier, { conditions: ['react-native'] }) : undefined;
        // Host UI is outside the compiler process. This evaluation-only boundary
        // supplies framework namespaces; rendering remains the surface owner's gate.
        const hostUi = new Proxy({}, { get: (_target, property) => property === '__esModule' ? true
            : property === 'defineUiSurface' ? (surface: unknown) => surface : () => undefined });
        const requireHost = (specifier: string) => {
            if (!(PLUGIN_UI_HOST_RUNTIME_EXTERNAL_SPECIFIERS as readonly string[]).includes(specifier)) {
                throw new Error(`Unexpected require: ${specifier}`);
            }
            return specifier === 'react' ? React : hostUi;
        };
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const projectRoot = join(repositoryRoot, 'packages/plugins', plugin);
            const authored = await import(pathToFileURL(join(projectRoot, 'src/manifest.ts')).href);
            const accountArtifacts = new Set(derivePluginAccountExecutionArtifactSlots(authored.PLUGIN_MANIFEST.contributes)
                .map(({ registrationRight }) => registrationRight.target.artifactId));
            const manifestPath = join(scratch, `${plugin}.json`);
            await writeFile(manifestPath, JSON.stringify(authored.PLUGIN_MANIFEST), 'utf8');
            const declarations = await discoverExecutablePluginUiArtifacts(projectRoot, manifestPath, ['happier-source']);
            const outputDir = join(scratch, plugin);
            const publication = await buildUniversalPluginUiArtifacts(projectRoot, manifestPath, {
                outputDir, exportConditions: ['happier-source'], resolveSourceImport,
            });
            expect(warning).not.toHaveBeenCalledWith(expect.stringContaining('[bundled_host_module]'), expect.anything());
            const executableEntries = publication.manifest.entries.filter(entry => entry.tier === 'reactNative');
            expect(executableEntries.map(entry => entry.artifactId).sort()).toEqual(declarations.map(entry => entry.artifactId).sort());
            for (const declaration of declarations) {
                const compiled = await compileUniversalPluginUiCommonJs({
                    ...declaration, projectRoot, exportConditions: ['happier-source'], resolveSourceImport,
                });
                const artifact = executableEntries.find(entry => entry.artifactId === declaration.artifactId)!;
                const bytes = await readFile(join(outputDir, artifact.entry));
                expect(bytes.byteLength).toBe(artifact.files[0].byteSize);
                const retained = Object.values(compiled.metafile.outputs).flatMap(output =>
                    Object.entries(output.inputs).filter(([, input]) => input.bytesInOutput > 0));
                const libraries = Object.fromEntries(['protocol', 'zod', 'ajv', 'ajv-formats', 'semver', 'tweetnacl', '@noble'].map(name => [name,
                    retained.filter(([path]) => path.replaceAll('\\', '/').includes(`/${name}/`))
                        .reduce((total, [, input]) => total + input.bytesInOutput, 0),
                ]));
                const imports = Object.entries(compiled.metafile.inputs).flatMap(([path, input]) =>
                    input.imports.filter(edge => edge.original?.startsWith('@happier-dev/')
                        && /(?:^src\/ui\/|plugins\/.+\/src\/ui\/|triage-sources\/src\/|plugin-sdk\/src\/(?:protocol|actions)\/)/u.test(path))
                        .map(edge => ({ importer: path, specifier: edge.original, target: edge.path })));
                const protocolInputs = retained.filter(([path]) => path.includes('/protocol/'))
                    .sort((left, right) => right[1].bytesInOutput - left[1].bytesInOutput).slice(0, 8);
                const heavyEdges = Object.entries(compiled.metafile.inputs).flatMap(([path, input]) =>
                    input.imports.filter(edge => /(?:actionSpecs|jsonSchemaValidation|ed25519)\.(?:ts|js)$/u.test(edge.path))
                        .map(edge => ({ importer: path, specifier: edge.original, target: edge.path })));
                console.log('PLUGIN_UI_GRAPH', JSON.stringify({ plugin, artifactId: artifact.artifactId,
                    bytes: bytes.byteLength, libraries, imports, protocolInputs, heavyEdges }));
                const module = { exports: {} as Record<string, unknown> };
                // The CLI bundle test loads Account artifacts with the real Account resolver.
                if (accountArtifacts.has(declaration.artifactId)) continue;
                evaluatePortableCommonJs(bytes.toString('utf8'), module, requireHost);
                for (const name of declaration.requestedExports) {
                    expect(module.exports[name], `${plugin}/${artifact.artifactId}:${name}`).toBeTypeOf('function');
                }
            }
        } finally {
            warning.mockRestore();
            await rm(scratch, { recursive: true, force: true });
        }
    }, 120_000);
});
