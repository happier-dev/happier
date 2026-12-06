// @happier-test-preparation source
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('normal export admission checks deferred web chunks and the native source map', async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-demo-exclusion-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const web = join(directory, 'web');
    const scripts = join(web, '_expo/static/js/web');
    const native = join(directory, 'native');
    await mkdir(scripts, { recursive: true });
    await mkdir(native);
    const sourceMap = (source) => ({ version: 3, sources: [source], names: [], mappings: 'AAAA' });
    await writeFile(join(scripts, 'entry.js'), 'console.log(1);');
    await writeFile(join(scripts, 'entry.js.map'), JSON.stringify(sourceMap('apps/ui/index.ts')));
    const lazy = join(scripts, 'lazy.js');
    await writeFile(lazy, 'console.log(2);');
    const bundle = join(native, 'index.hbc');
    await writeFile(bundle, Buffer.from([0, 1, 2]));
    const run = (...args) => spawnSync(process.execPath, [
        fileURLToPath(new URL('./measureWebEntry.mjs', import.meta.url)),
        `--from-export=${web}`, '--verify-no-demo', ...args,
    ], { encoding: 'utf8' });

    assert.match(run().stderr, /Missing source map.*lazy\.js/);
    await writeFile(`${lazy}.map`, JSON.stringify(sourceMap('apps/ui/sources/demoMode/runtime/demoBoot.ts')));
    assert.match(run().stderr, /lazy\.js\.map.*demoMode\/runtime\/demoBoot/);
    await writeFile(`${lazy}.map`, JSON.stringify(sourceMap('apps/ui/sources/lazy.ts')));
    const outsideExpo = join(web, 'extra.js');
    await writeFile(outsideExpo, 'console.log(3);');
    await writeFile(`${outsideExpo}.map`, JSON.stringify(sourceMap('packages/protocol/src/demo/story.ts')));
    assert.match(run().stderr, /extra\.js\.map.*demo\/story\.ts/);
    await writeFile(`${outsideExpo}.map`, JSON.stringify(sourceMap('apps/ui/sources/extra.ts')));
    await writeFile(`${bundle}.map`, JSON.stringify({ version: 3, sections: [
        { offset: { line: 0, column: 0 }, map: sourceMap('packages\\protocol\\src\\demo\\story.ts') },
    ] }));
    assert.match(run(`--native-from-export=${native}`).stderr, /index\.hbc\.map.*story\.ts/);
    await writeFile(`${bundle}.map`, JSON.stringify(sourceMap('apps/ui/index.ts')));
    const result = run(`--native-from-export=${native}`);
    assert.equal(result.status, 0, result.stderr);
    const nativeOnly = spawnSync(process.execPath, [
        fileURLToPath(new URL('./measureWebEntry.mjs', import.meta.url)), `--native-from-export=${native}`,
    ], { encoding: 'utf8' });
    assert.equal(nativeOnly.status, 0, nativeOnly.stderr);
    assert.deepEqual(JSON.parse(nativeOnly.stdout).normalBuildChunks, { native: 1 });

    const webAssets = join(web, 'assets', 'plugins');
    await mkdir(webAssets, { recursive: true });
    await writeFile(join(webAssets, 'entry.cjs.d41d8cd98f00b204e9800998ecf8427e.bundle'), '');
    assert.equal(run().status, 0, run().stderr);
    await writeFile(join(webAssets, 'unmapped.bundle'), 'console.log(4);');
    assert.match(run().stderr, /Missing source map.*unmapped\.bundle/);
});

test('demo export admission rejects a deferred concrete Sync engine', async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-demo-engine-exclusion-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const file = join(directory, 'deferred.js');
    await writeFile(file, 'console.log(1);');
    const writeMap = (source) => writeFile(`${file}.map`, JSON.stringify({
        version: 3, sources: [source], names: [], mappings: 'AAAA',
    }));
    const scan = () => spawnSync(process.execPath, [
        fileURLToPath(new URL('./measureWebEntry.mjs', import.meta.url)),
        `--from-export=${directory}`, '--verify-no-sync-engine',
    ], { encoding: 'utf8' });

    await writeMap('apps/ui/sources/sync/syncEngine.ts');
    assert.match(scan().stderr, /deferred\.js\.map.*syncEngine\.ts/);
    await writeMap('apps/ui/sources/sync/runtime/syncTuning.ts');
    const result = scan();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).demoBuildChunks, 1);
});

test('export measurement rejects each emitted entry leak and admits demanded leaves', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-entry-leaks-'));
    const scripts = join(directory, '_expo/static/js/web');
    const source = 'export const marker = 1;';
    const context = '__d((function(g,r,i,a,m,e,d){m.exports={"./(app)/_layout.tsx":{get:()=>r(d[0])},'
        + '"./(app)/index.tsx":{get:()=>r(d[0])},"./_layout.tsx":{get:()=>r(d[0])}}}),1,{"0":0,"paths":{}});';
    const cases = [
        ['/node_modules/@hugeicons/core-free-icons/dist/esm/index.js', 'hugeIconsBarrel'],
        ['/apps/ui/sources/components/ui/icons/iconRegistry.generated.ts', 'phosphorIconRegistry'],
        ['/apps/ui/sources/text/translations/ru.ts', 'nonEnglishHostLocales'],
        ['/apps/ui/sources/text/bundledPluginTranslations/ja.generated.ts', 'nonEnglishPluginLocales'],
        ['/packages/protocol/src/index.ts', 'protocolRoot'],
        ['/node_modules/@revenuecat/purchases-js/dist/index.js', 'revenueCatSdk'],
        ['/apps/ui/sources/text/bundledPluginTranslations/en.generated.ts', null],
        ['/node_modules/@hugeicons/core-free-icons/dist/esm/Alert01Icon.js', null],
    ];
    try {
        await mkdir(scripts, { recursive: true });
        await writeFile(join(directory, 'index.html'), '<script src="/_expo/static/js/web/entry.js"></script>');
        await writeFile(join(scripts, 'entry.js'), `${source}\n${context}`);
        for (const [file, expectedLeak] of cases) {
            // The external export boundary supplies a standard one-segment source map.
            // The real Metro consumer, byte attribution and demand assertion run below.
            await writeFile(join(scripts, 'entry.js.map'), JSON.stringify({
                version: 3, sources: [file], names: [], mappings: 'AAAA', sourcesContent: [source],
            }));
            const result = spawnSync(process.execPath, [
                fileURLToPath(new URL('./measureWebEntry.mjs', import.meta.url)),
                `--from-export=${directory}`, '--verify-entry-demand',
            ], { encoding: 'utf8' });
            const measurement = JSON.parse(result.stdout);
            assert.equal(result.status, expectedLeak ? 1 : 0, result.stderr);
            const leaks = measurement.required[0].entryLeaks;
            assert.deepEqual(Object.entries(leaks).filter(([, leak]) => leak.bytes > 0).map(([name]) => name),
                expectedLeak ? [expectedLeak] : []);
            if (expectedLeak) assert.equal(leaks[expectedLeak].bytes, Buffer.byteLength(source));
        }
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});
