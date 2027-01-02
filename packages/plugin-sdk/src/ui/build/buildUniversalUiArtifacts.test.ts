import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { tmpdir } from 'node:os';
import { evaluatePortableCommonJs } from '../../test-support/evaluatePortableCommonJs.js';

import { webcrypto } from 'node:crypto';

import { afterEach, describe, expect, it } from 'vitest';

import {
    createPluginUiArtifactArchiveV1,
    encodePluginUiArtifactArchiveBodyV1,
    openPluginUiArtifactArchiveV1,
} from '@happier-dev/protocol/plugins/ui/artifactArchive';

import { buildUniversalPluginUiArtifacts } from './buildUniversalUiArtifacts.js';

const roots: string[] = [];

afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function hostedFixture(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), 'happier-ui-static-'));
    roots.push(root);
    await mkdir(join(root, '.happier-plugin/ui/hosted-web/panel/assets'), { recursive: true });
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'fixture' }), 'utf8');
    await writeFile(join(root, '.happier-plugin/plugin.json'), JSON.stringify({
        contributes: {
            ui: {
                renderers: [{
                    id: 'panel-renderer',
                    kind: 'hostedWeb',
                    source: { kind: 'artifact', artifact: 'panel' },
                }],
            },
        },
    }), 'utf8');
    await writeFile(join(root, '.happier-plugin/ui/hosted-web/panel/index.html'), '<script src="./assets/app.js"></script>', 'utf8');
    await writeFile(join(root, '.happier-plugin/ui/hosted-web/panel/assets/app.js'), 'globalThis.loaded = true;', 'utf8');
    return root;
}

describe('buildUniversalPluginUiArtifacts hosted static staging', () => {
    it('stages an imported package asset closure with runtime-relative paths', async () => {
        const root = await hostedFixture();
        const source = join(root, '.happier-plugin/ui/hosted-web/panel');
        const dependency = join(root, 'node_modules', 'fixture-wasm');
        await mkdir(join(dependency, 'dist', 'runtime'), { recursive: true });
        await writeFile(join(dependency, 'package.json'), JSON.stringify({
            name: 'fixture-wasm',
            exports: { './core': { import: './dist/core.js' } },
        }));
        await writeFile(join(dependency, 'dist', 'core.js'), 'export const core = true;');
        await writeFile(join(dependency, 'dist', 'runtime', 'module.wasm'), Uint8Array.of(0, 97, 115, 109));
        await writeFile(join(dependency, 'dist', 'runtime', 'excluded.wasm'), 'excluded');
        await writeFile(join(root, 'fixture.assets.json'), JSON.stringify({
            entry: 'fixture-wasm/core', target: 'fixture-wasm',
            files: ['core.js', 'runtime/module.wasm'],
        }));
        await writeFile(join(source, 'entry.ts'), `
            import directory, { importModule } from '../../../../fixture.assets.json?hosted-package';
            globalThis.packageRoot = new URL(directory, import.meta.url).href;
            globalThis.core = importModule('core.js');
        `);

        const result = await buildUniversalPluginUiArtifacts(root);
        const artifact = result.manifest.entries.find(entry => entry.artifactId === 'panel');
        const target = 'hosted-web/panel/assets/';
        expect(artifact?.files.map(file => file.relativePath).sort()).toEqual([
            target + 'app.js', target + 'fixture-wasm/core.js', target + 'fixture-wasm/runtime/module.wasm',
            'hosted-web/panel/index.html',
        ]);
        expect(await readFile(join(result.artifactsRoot, target, 'fixture-wasm/runtime/module.wasm')))
            .toEqual(Buffer.from([0, 97, 115, 109]));
        expect(await readFile(join(result.artifactsRoot, target, 'app.js'), 'utf8')).toContain('./fixture-wasm/');
    });

    it('validates the renderer export through a relative star re-export', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-ui-renderer-barrel-'));
        roots.push(root);
        await mkdir(join(root, '.happier-plugin'));
        await mkdir(join(root, 'src'));
        await writeFile(join(root, 'package.json'), JSON.stringify({
            name: 'fixture',
            exports: { './happier-plugin-ui/panel': './src/panel.ts' },
        }));
        await writeFile(join(root, '.happier-plugin/plugin.json'), JSON.stringify({
            contributes: { ui: { renderers: [{ id: 'panel', kind: 'reactNative', artifact: 'panel' }] } },
        }));
        await writeFile(join(root, 'src/panel.ts'), 'export * from "./renderer";');
        const rendererPath = join(root, 'src/renderer.ts');
        await writeFile(rendererPath, 'export default function renderSurface() { return "default"; }');
        await expect(buildUniversalPluginUiArtifacts(root)).rejects.toMatchObject({ code: 'requested_export_missing' });

        await writeFile(rendererPath, 'export function renderSurface() { return "panel"; }');
        const result = await buildUniversalPluginUiArtifacts(root);
        expect(result.manifest.entries).toHaveLength(1);
        const [artifact] = result.manifest.entries;
        if (!artifact) throw new Error('Missing renderer artifact');
        expect(artifact).toMatchObject({ executable: { exports: ['renderSurface'] } });
        const module: { exports: Record<string, unknown> } = { exports: {} };
        evaluatePortableCommonJs(await readFile(join(result.artifactsRoot, artifact.entry), 'utf8'), module);
        const renderSurface = module.exports.renderSurface;
        if (typeof renderSurface !== 'function') throw new Error('Missing renderer export');
        expect(renderSurface()).toBe('panel');
    });

    it('builds the exact Collection migration artifact declared by the Account Collection owner', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-ui-collection-migration-'));
        roots.push(root);
        await mkdir(join(root, '.happier-plugin'), { recursive: true });
        await mkdir(join(root, 'src'), { recursive: true });
        await writeFile(join(root, 'package.json'), JSON.stringify({
            name: 'fixture',
            exports: {
                './happier-plugin-ui/collection-migrations': './src/collectionMigrations.ts',
            },
        }), 'utf8');
        const unrelatedActionSchema = 'unrelated Schema property '.repeat(10_000);
        const capturedManifest = {
            schemaVersion: 2,
            displayName: 'Fixture Collections',
            engines: { happier: '>=0.3.0' },
            runtime: { apiVersion: 1 },
            id: 'fixture.collections',
            version: '2.0.0',
            contributes: {
                actions: [{ inputSchema: { description: unrelatedActionSchema }, execution: { target: 'client', client: {
                    artifactId: 'collection-migrations', exportName: 'default',
                } } }],
                accountCollections: [{
                    id: 'tasks',
                    migrations: [{ id: 'tasks-v1-to-v2', fromSchemaVersion: 1, toSchemaVersion: 2 }],
                    migrationArtifact: {
                        artifactId: 'collection-migrations',
                        exportName: 'collectionMigrations',
                    },
                }],
                ui: {
                    renderers: [{ id: 'panel', kind: 'reactNative', artifact: 'panel' }],
                },
            },
        };
        const manifestPath = join(root, '.happier-plugin/captured.json');
        await writeFile(manifestPath, JSON.stringify(capturedManifest), 'utf8');
        await writeFile(
            join(root, 'src/collectionMigrations.ts'),
            'export function collectionMigrations() { return { tasks: [{ id: "tasks-v1-to-v2", fromSchemaVersion: 1, toSchemaVersion: 2, migrate: (value, context) => ({ ...value, migrated: context.currentRevision === 14 }) }] }; } export function sharedExport() { return "shared"; } export default function clientAction() { return "client-action"; }',
            'utf8',
        );
        await writeFile(
            join(root, 'src/panel.ts'),
            'export function renderSurface() { return null; }',
            'utf8',
        );
        const packageJsonPath = join(root, 'package.json');
        const packageJson = JSON.parse(await readFile(packageJsonPath, 'utf8')) as { exports: Record<string, string> };
        packageJson.exports['./happier-plugin-ui/panel'] = './src/panel.ts';
        await writeFile(packageJsonPath, JSON.stringify(packageJson), 'utf8');

        const result = await buildUniversalPluginUiArtifacts(root, manifestPath);

        expect(result.manifest.entries).toEqual(expect.arrayContaining([
            expect.objectContaining({
                artifactId: 'collection-migrations',
                executable: { exports: ['collectionMigrations', 'default'], hostModules: [] },
            }),
            expect.objectContaining({
                artifactId: 'panel',
                executable: expect.objectContaining({ exports: ['renderSurface'] }),
            }),
        ]));
        const artifact = result.manifest.entries.find((entry) => entry.artifactId === 'collection-migrations')!;
        const module = { exports: {} as Record<string, unknown> };
        evaluatePortableCommonJs(await readFile(join(result.artifactsRoot, artifact.entry), 'utf8'), module);
        const factory = module.exports.collectionMigrations;
        if (typeof factory !== 'function') throw new Error('Missing migration factory');
        const payload = factory();
        expect(artifact.files[0]!.byteSize).toBeLessThan(unrelatedActionSchema.length);
        expect(payload.manifest).toEqual({
            schemaVersion: capturedManifest.schemaVersion,
            id: capturedManifest.id,
            version: capturedManifest.version,
            displayName: capturedManifest.displayName,
            engines: capturedManifest.engines,
            runtime: capturedManifest.runtime,
            contributes: { accountCollections: capturedManifest.contributes.accountCollections },
        });
        expect(payload.collectionMigrations.tasks[0].migrate({ retained: 'value' }, { currentRevision: 14 })).toEqual({
            retained: 'value', migrated: true,
        });
        // Other exports on the authored module retain their ordinary behavior.
        const sharedExport = module.exports.sharedExport;
        if (typeof sharedExport !== 'function') throw new Error('Missing neighboring export');
        expect(sharedExport()).toBe('shared');
        const clientAction = module.exports.default;
        if (typeof clientAction !== 'function') throw new Error('Missing declared client Action');
        expect(clientAction()).toBe('client-action');
    });

    it('does not infer Collection migration authority from a renderer export', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-ui-renderer-only-migration-'));
        roots.push(root);
        await mkdir(join(root, '.happier-plugin'), { recursive: true });
        await mkdir(join(root, 'src'), { recursive: true });
        await writeFile(join(root, 'package.json'), JSON.stringify({
            name: 'fixture',
            exports: { './happier-plugin-ui/panel': './src/panel.ts' },
        }), 'utf8');
        await writeFile(join(root, '.happier-plugin/plugin.json'), JSON.stringify({
            contributes: {
                accountCollections: [{
                    id: 'tasks',
                    migrations: [{ id: 'tasks-v1-to-v2', fromSchemaVersion: 1, toSchemaVersion: 2 }],
                }],
                ui: { renderers: [{ id: 'panel', kind: 'reactNative', artifact: 'panel' }] },
            },
        }), 'utf8');
        await writeFile(
            join(root, 'src/panel.ts'),
            'export function renderSurface() { return null; } export function collectionMigrations() { return {}; }',
            'utf8',
        );

        await expect(buildUniversalPluginUiArtifacts(root)).rejects.toMatchObject({
            code: 'collection_migration_artifact_missing',
        });
    });

    it('publishes an empty exact inventory for a plugin with no UI artifacts', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-ui-empty-'));
        roots.push(root);
        await mkdir(join(root, '.happier-plugin'), { recursive: true });
        await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'fixture' }), 'utf8');
        await writeFile(join(root, '.happier-plugin/plugin.json'), JSON.stringify({
            contributes: { actions: [] },
        }), 'utf8');
        await mkdir(join(root, 'dist/happier-plugin-ui/react-native/stale'), { recursive: true });
        await writeFile(
            join(root, 'dist/happier-plugin-ui/react-native/stale/entry.cjs.bundle'),
            'stale',
            'utf8',
        );

        const result = await buildUniversalPluginUiArtifacts(root);

        expect(result.manifest.entries).toEqual([]);
        await expect(readFile(join(result.artifactsRoot, 'ui-artifacts.json'), 'utf8'))
            .resolves.toContain('"entries": []');
        await expect(readFile(
            join(result.artifactsRoot, 'react-native/stale/entry.cjs.bundle'),
            'utf8',
        )).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('stages and digests an arbitrary nested static directory without compiling it', async () => {
        const root = await hostedFixture();

        const result = await buildUniversalPluginUiArtifacts(root);

        expect(result.manifest.entries).toEqual([
            expect.objectContaining({
                artifactId: 'panel',
                tier: 'hostedWeb',
                entry: 'hosted-web/panel/index.html',
                builtWith: { staging: 'staticDirectory' },
                files: [
                    expect.objectContaining({ relativePath: 'hosted-web/panel/assets/app.js' }),
                    expect.objectContaining({ relativePath: 'hosted-web/panel/index.html' }),
                ],
            }),
        ]);
        await expect(readFile(join(result.artifactsRoot, 'hosted-web/panel/assets/app.js'), 'utf8'))
            .resolves.toBe('globalThis.loaded = true;');
    });

    it('compiles the conventional hosted source entry without author-owned build config', async () => {
        const root = await hostedFixture();
        await writeFile(
            join(root, '.happier-plugin/ui/hosted-web/panel/entry.ts'),
            'const status: string = "ready"; globalThis.document?.documentElement.setAttribute("data-status", status);',
            'utf8',
        );

        const result = await buildUniversalPluginUiArtifacts(root);
        const entry = result.manifest.entries[0];

        expect(entry?.files.map((file) => file.relativePath)).toEqual([
            'hosted-web/panel/assets/app.js',
            'hosted-web/panel/index.html',
        ]);
        const compiled = await readFile(join(result.artifactsRoot, 'hosted-web/panel/assets/app.js'), 'utf8');
        expect(compiled).toContain('data-status');
        expect(compiled).not.toContain('const status: string');
        await expect(readFile(join(result.artifactsRoot, 'hosted-web/panel/entry.ts'), 'utf8')).rejects.toMatchObject({
            code: 'ENOENT',
        });
    });

    it('emits identical hosted bytes for relative and workspace routes to the same module', async () => {
        async function compile(imports: readonly string[]) {
            const root = await hostedFixture();
            const source = join(root, '.happier-plugin/ui/hosted-web/panel');
            await writeFile(join(root, 'package.json'), JSON.stringify({
                name: 'fixture', type: 'module', sideEffects: false, exports: { './unused': './.happier-plugin/ui/hosted-web/panel/unused.ts' },
            }));
            await writeFile(join(source, 'unused.ts'), 'globalThis.unusedHostedFixture = true;');
            await writeFile(join(source, 'entry.ts'), [
                ...imports.map(specifier => `import "${specifier}";`),
                'globalThis.liveHostedFixture = true;',
            ].join('\n'));
            const { artifactsRoot, manifest } = await buildUniversalPluginUiArtifacts(root, undefined, {
                resolveSourceImport: specifier => specifier === 'fixture/unused' ? join(source, 'unused.ts') : undefined,
            });
            return {
                digest: manifest.entries[0]!.digest,
                script: await readFile(join(artifactsRoot, 'hosted-web/panel/assets/app.js'), 'utf8'),
            };
        }

        const relative = await compile(['./unused']);
        expect(relative.script).toContain('liveHostedFixture');
        expect(relative.script).not.toContain('unusedHostedFixture');
        expect(await compile(['fixture/unused'])).toEqual(relative);
        expect(await compile(['./unused', 'fixture/unused'])).toEqual(relative);
        expect(await compile(['fixture/unused', './unused'])).toEqual(relative);
    });

    it('builds a hosted page from an exact source export when only the manifest lives outside src', async () => {
        const root = await hostedFixture();
        await rm(join(root, '.happier-plugin/ui'), { recursive: true });
        await mkdir(join(root, 'src/hosted-web/panel'), { recursive: true });
        await writeFile(join(root, 'package.json'), JSON.stringify({
            name: 'fixture',
            exports: { './happier-plugin-ui/hosted-web/panel/index.html': './src/hosted-web/panel/index.html' },
        }));
        await writeFile(join(root, 'src/hosted-web/panel/index.html'), '<script src="./assets/app.js"></script>');
        await writeFile(join(root, 'src/hosted-web/panel/entry.ts'), 'globalThis.document.title = "Design";');

        const result = await buildUniversalPluginUiArtifacts(root);
        expect(result.manifest.entries[0]).toMatchObject({ artifactId: 'panel', entry: 'hosted-web/panel/index.html' });
        await expect(readFile(join(result.artifactsRoot, 'hosted-web/panel/assets/app.js'), 'utf8')).resolves.toContain('"Design"');
    });

    it('emits a stylesheet imported by the conventional hosted source entry beside its script', async () => {
        const root = await hostedFixture();
        await mkdir(join(root, 'vendor'), { recursive: true });
        await writeFile(join(root, 'vendor/player.css'), '.player-frame { color: rgb(1, 2, 3); }', 'utf8');
        await writeFile(
            join(root, '.happier-plugin/ui/hosted-web/panel/entry.ts'),
            'import "../../../../vendor/player.css"; globalThis.document?.documentElement.setAttribute("data-status", "ready");',
            'utf8',
        );

        const result = await buildUniversalPluginUiArtifacts(root);

        expect(result.manifest.entries[0]?.files.map((file) => file.relativePath)).toEqual([
            'hosted-web/panel/assets/app.css',
            'hosted-web/panel/assets/app.js',
            'hosted-web/panel/index.html',
        ]);
        await expect(readFile(join(result.artifactsRoot, 'hosted-web/panel/assets/app.css'), 'utf8'))
            .resolves.toContain('.player-frame');
        await expect(readFile(join(result.artifactsRoot, 'hosted-web/panel/assets/app.js'), 'utf8'))
            .resolves.not.toContain('.player-frame');
    });

    it('keeps a lazily imported module inside the one page script, its worker and WebAssembly beside it', async () => {
        const root = await hostedFixture();
        const source = join(root, '.happier-plugin/ui/hosted-web/panel');
        // Keep the relative URLs in dependency sources, as published by browser engines.
        await mkdir(join(root, 'vendor'), { recursive: true });
        await writeFile(join(source, 'entry.ts'), 'void import("../../../../vendor/viewer.mjs").then(({ open }) => open());');
        await writeFile(join(root, 'vendor/viewer.mjs'), 'export const open = () => new Worker(new URL("./engine.mjs", import.meta.url), { type: "module" });');
        await writeFile(join(root, 'vendor/engine.mjs'), 'const url = new URL("./engine.wasm", import.meta.url); void WebAssembly.instantiateStreaming(fetch(url)).then(() => self.postMessage("ready"));');
        const wasm = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
        await writeFile(join(root, 'vendor/engine.wasm'), wasm);

        const result = await buildUniversalPluginUiArtifacts(root);
        const files = result.manifest.entries[0]!.files;
        const app = await readFile(join(result.artifactsRoot, 'hosted-web/panel/assets/app.js'), 'utf8');
        const worker = files.find(({ relativePath }) => /\.worker-[^/]+\.js$/u.test(relativePath));
        expect(worker).toBeDefined();
        // The opaque frame maps every page script by address, so a page split into hundreds of modules never opens.
        expect(files.filter(file => file.relativePath.endsWith('.js') && file !== worker).map(file => file.relativePath))
            .toEqual(['hosted-web/panel/assets/app.js']);
        expect(app).toContain(worker!.relativePath.split('/').at(-1));
        const wasmFile = files.find(({ relativePath }) => relativePath.endsWith('.wasm'));
        expect(wasmFile).toBeDefined();
        const workerCode = await readFile(join(result.artifactsRoot, worker!.relativePath), 'utf8');
        expect(workerCode).toContain(wasmFile!.relativePath.split('/').at(-1));
        await expect(readFile(join(result.artifactsRoot, wasmFile!.relativePath))).resolves.toEqual(wasm);
    });

    it('keeps a referenced empty runtime asset staged and readable in the hosted archive', async () => {
        const root = await hostedFixture();
        const source = join(root, '.happier-plugin/ui/hosted-web/panel');
        await mkdir(join(root, 'vendor'), { recursive: true });
        await writeFile(join(root, 'vendor/empty.txt'), '');
        await writeFile(join(source, 'entry.ts'), 'globalThis.emptyAsset = new URL("../../../../vendor/empty.txt", import.meta.url);');

        const result = await buildUniversalPluginUiArtifacts(root);
        const graph = result.manifest.entries[0]!;
        const empty = graph.files.find((file) => file.byteSize === 0);
        const app = await readFile(join(result.artifactsRoot, 'hosted-web/panel/assets/app.js'), 'utf8');
        expect(empty).toBeDefined();
        expect(app).toContain(`./${empty!.relativePath.split('/').at(-1)}`);
        await expect(readFile(join(result.artifactsRoot, empty!.relativePath))).resolves.toHaveLength(0);

        const pluginId = 'fixture';
        const archive = createPluginUiArtifactArchiveV1({
            pluginId,
            artifactGraph: graph,
            files: await Promise.all(graph.files.map(async ({ relativePath }) => ({
                relativePath,
                bytes: await readFile(join(result.artifactsRoot, relativePath)),
            }))),
        });
        expect(archive).not.toBeNull();
        const opened = openPluginUiArtifactArchiveV1({
            pluginId,
            expectedArtifactDigest: graph.digest,
            header: archive!.header,
            body: encodePluginUiArtifactArchiveBodyV1(archive!.body),
        });
        expect(opened?.files.get(empty!.relativePath)).toHaveLength(0);
    });

    it('runs a hosted entry that reads the Node-style global, as React Native Web does', async () => {
        const root = await hostedFixture();
        await writeFile(join(root, '.happier-plugin/ui/hosted-web/panel/entry.ts'), 'global.opened = true;');

        const result = await buildUniversalPluginUiArtifacts(root);
        const app = await readFile(join(result.artifactsRoot, 'hosted-web/panel/assets/app.js'), 'utf8');
        const page: { opened?: boolean } = {};
        runInNewContext(app, page);

        expect(page.opened).toBe(true);
    });

    it('gives a page and its worker the crypto functions the browser leaves out', async () => {
        const root = await hostedFixture();
        await mkdir(join(root, 'vendor'), { recursive: true });
        const create = `globalThis.ids = [crypto.randomUUID(), crypto.randomUUID()];
            globalThis.hashed = Promise.all(inputs.map(input => crypto.subtle.digest('SHA-256', input)));
            globalThis.refused = crypto.subtle.digest({ name: 'SHA-1' }, inputs[0]).catch(error => error.name);`;
        const large = webcrypto.getRandomValues(new Uint32Array(16_384)).buffer;
        const inputs = [new Uint8Array(), new TextEncoder().encode('abc'), Buffer.alloc(3_000_001, 7), large, new DataView(large, 5, 1_000)];
        const expected = await Promise.all(inputs.map(input => webcrypto.subtle.digest('SHA-256', input)));
        await writeFile(join(root, 'vendor/engine.mjs'), create);
        await writeFile(join(root, '.happier-plugin/ui/hosted-web/panel/entry.ts'),
            `${create} globalThis.open = () => new Worker(new URL("../../../../vendor/engine.mjs", import.meta.url), { type: "module" });`);

        const result = await buildUniversalPluginUiArtifacts(root);
        const scripts = result.manifest.entries[0]!.files.filter(({ relativePath }) => relativePath.endsWith('.js'));
        expect(scripts).toHaveLength(2);
        for (const { relativePath } of scripts) {
            const script = await readFile(join(result.artifactsRoot, relativePath), 'utf8');
            // An opaque frame and an HTTP page have crypto, but no secure context.
            const realm: { ids?: string[]; hashed?: Promise<ArrayBuffer[]>; refused?: Promise<string>; [name: string]: unknown } = { inputs, ArrayBuffer, Uint8Array, DOMException, crypto: { getRandomValues: (bytes: Uint8Array) => webcrypto.getRandomValues(bytes) } };
            runInNewContext(script.replaceAll('import.meta.url', '"https://page.test/app.js"'), realm);
            expect(new Set(realm.ids).size).toBe(2);
            expect((await realm.hashed!).map(hash => Buffer.from(hash).toString('hex'))).toEqual(expected.map(hash => Buffer.from(hash).toString('hex')));
            expect(await realm.refused).toBe('NotSupportedError');
            for (const id of realm.ids!) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);

            // Where the browser has its own, that one stays.
            const own = 'from-the-browser';
            const secure: { ids?: string[]; hashed?: Promise<string[]>; [name: string]: unknown } = { inputs, crypto: { randomUUID: () => own, subtle: { digest: async () => own } } };
            runInNewContext(script.replaceAll('import.meta.url', '"https://page.test/app.js"'), secure);
            expect(secure.ids).toEqual([own, own]);
            expect(await secure.hashed).toEqual(inputs.map(() => own));
        }
    });

    it('rejects symlinks anywhere in a hosted static artifact', async () => {
        const root = await hostedFixture();
        await symlink(
            join(root, '.happier-plugin/ui/hosted-web/panel/assets/app.js'),
            join(root, '.happier-plugin/ui/hosted-web/panel/linked.js'),
        );

        await expect(buildUniversalPluginUiArtifacts(root)).rejects.toMatchObject({
            code: 'hosted_static_symlink_unsupported',
        });
    });
});
