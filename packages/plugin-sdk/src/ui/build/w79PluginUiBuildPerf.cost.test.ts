import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { evaluatePortableCommonJs } from '../../test-support/evaluatePortableCommonJs.js';
import { buildUniversalPluginUiArtifacts } from './buildUniversalUiArtifacts.js';
import { compileUniversalPluginUiCommonJs } from './universalCommonJsCompiler.js';

const roots: string[] = [];

afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const SDK_ROOT = resolve(import.meta.dirname, '../../..');
const REPO_ROOT = resolve(SDK_ROOT, '../..');

describe('W79 plugin UI build performance & bundle size cost contracts', () => {
    it('does not eagerly load @babel/core or esbuild when importing manifestArtifactDiscovery', () => {
        const targetUrl = pathToFileURL(resolve(SDK_ROOT, 'dist/ui/build/manifestArtifactDiscovery.js')).href;
        const probe = spawnSync(
            process.execPath,
            [
                '--input-type=module',
                '-e',
                `
                import { registerHooks } from 'node:module';
                const loaded = [];
                registerHooks({
                  load(url, context, nextLoad) {
                    loaded.push(url);
                    return nextLoad(url, context);
                  },
                });
                await import(${JSON.stringify(targetUrl)});
                const hasBabel = loaded.some((u) => u.includes('@babel/core') || u.includes('babel+core'));
                const hasEsbuild = loaded.some((u) => u.includes('/esbuild/') || u.includes('esbuild@'));
                console.log(JSON.stringify({ hasBabel, hasEsbuild }));
                `,
            ],
            { cwd: REPO_ROOT, encoding: 'utf8' },
        );
        expect(probe.status, probe.stderr).toBe(0);
        const parsed = JSON.parse(probe.stdout.trim().split('\n').at(-1)!);
        expect(parsed).toEqual({ hasBabel: false, hasEsbuild: false });
    });

    it('0-UI plugin build skips loading @babel/core and esbuild, and avoids rewriting unchanged empty inventory', async () => {
        const root = await mkdtemp(join(tmpdir(), 'w79-0ui-fastpath-'));
        roots.push(root);
        await mkdir(join(root, '.happier-plugin'), { recursive: true });
        await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'fixture-0ui' }), 'utf8');
        await writeFile(join(root, '.happier-plugin/plugin.json'), JSON.stringify({ contributes: { actions: [] } }), 'utf8');

        const builderUrl = pathToFileURL(resolve(SDK_ROOT, 'dist/ui/build/buildUniversalUiArtifacts.js')).href;
        const probe = spawnSync(
            process.execPath,
            [
                '--input-type=module',
                '-e',
                `
                import { registerHooks } from 'node:module';
                const loaded = [];
                registerHooks({
                  load(url, context, nextLoad) {
                    loaded.push(url);
                    return nextLoad(url, context);
                  },
                });
                const { buildUniversalPluginUiArtifacts } = await import(${JSON.stringify(builderUrl)});
                await buildUniversalPluginUiArtifacts(${JSON.stringify(root)});
                const hasBabel = loaded.some((u) => u.includes('@babel/core') || u.includes('babel+core'));
                const hasEsbuild = loaded.some((u) => u.includes('/esbuild/') || u.includes('esbuild@'));
                console.log(JSON.stringify({ hasBabel, hasEsbuild }));
                `,
            ],
            { cwd: REPO_ROOT, encoding: 'utf8' },
        );
        expect(probe.status, probe.stderr).toBe(0);
        const parsed = JSON.parse(probe.stdout.trim().split('\n').at(-1)!);
        expect(parsed).toEqual({ hasBabel: false, hasEsbuild: false });

        const manifestFile = join(root, 'dist/happier-plugin-ui/ui-artifacts.json');
        const firstStat = await stat(manifestFile);
        // Second call with identical empty inventory must be an exact no-op (same inode, no rewrite/rename)
        const second = await buildUniversalPluginUiArtifacts(root);
        const secondStat = await stat(manifestFile);
        expect(second.manifest.entries).toEqual([]);
        expect(secondStat.ino).toBe(firstStat.ino);
        expect(secondStat.mtimeMs).toBe(firstStat.mtimeMs);
    });

    it('keeps design-collection-migrations artifact under 10 KB via host-provided zod/mini while preserving strict validation', async () => {
        const designRoot = resolve(REPO_ROOT, 'packages/plugins/design');
        const entryPath = resolve(designRoot, 'src/collectionMigrationArtifact.ts');
        const compiled = await compileUniversalPluginUiCommonJs({
            projectRoot: designRoot,
            entryPath,
            artifactId: 'design-collection-migrations',
            requestedExports: ['collectionMigrations'],
            collectionMigrationManifest: {
                schemaVersion: 2,
                id: 'happier.design',
                version: '0.0.0',
                displayName: 'Design',
                engines: { happier: '>=0.3.0' },
                runtime: { apiVersion: 1 },
                contributes: {
                    accountCollections: [{
                        id: 'preview-sources',
                        migrations: [{ id: 'preserve-artifact-source', fromSchemaVersion: 1, toSchemaVersion: 2 }],
                        migrationArtifact: {
                            artifactId: 'design-collection-migrations',
                            exportName: 'collectionMigrations',
                        },
                    }],
                },
            },
        });
        expect(compiled.externalSpecifiers).toContain('zod/mini');
        expect(compiled.bytes.byteLength).toBeLessThan(10_000);

        const mod = { exports: {} as Record<string, unknown> };
        evaluatePortableCommonJs(new TextDecoder().decode(compiled.bytes), mod);
        const payload = (mod.exports.collectionMigrations as () => {
            collectionMigrations: Record<string, readonly { migrate: (v: unknown) => unknown }[]>;
        })();
        const migrate = payload.collectionMigrations['preview-sources']![0]!.migrate;
        expect(migrate({ id: 'src-1', workArtifactId: 'art-1' })).toEqual({ id: 'src-1', workArtifactId: 'art-1' });
        expect(() => migrate({ id: '', workArtifactId: 'art-1' })).toThrow();
        expect(() => migrate({ id: 'src-1', workArtifactId: 'art-1', extra: true })).toThrow();
    });

    it('compiles multiple executable UI artifacts with deterministic sorted manifest ordering', async () => {
        const root = await mkdtemp(join(tmpdir(), 'w79-parallel-ui-'));
        roots.push(root);
        await mkdir(join(root, '.happier-plugin'), { recursive: true });
        await mkdir(join(root, 'src'), { recursive: true });
        const names = ['zeta', 'alpha', 'gamma', 'beta'];
        const exportsMap: Record<string, string> = {};
        const renderers = names.map((name) => {
            exportsMap[`./happier-plugin-ui/${name}`] = `./src/${name}.ts`;
            return { id: `${name}-r`, kind: 'reactNative', artifact: name };
        });
        await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'fixture-multi', exports: exportsMap }), 'utf8');
        await writeFile(join(root, '.happier-plugin/plugin.json'), JSON.stringify({ contributes: { ui: { renderers } } }), 'utf8');
        for (const name of names) {
            await writeFile(join(root, `src/${name}.ts`), `export function renderSurface() { return ${JSON.stringify(name)}; }\n`, 'utf8');
        }
        const res = await buildUniversalPluginUiArtifacts(root);
        expect(res.manifest.entries.map((e) => e.artifactId)).toEqual(['alpha', 'beta', 'gamma', 'zeta']);
    });
});
