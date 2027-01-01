import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { mkdir, readdir, readFile, symlink, writeFile, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createTempFixture } from '../../stack/scripts/testkit/core/temp_fixture.mjs';
import { openLocaleMapReader, openLocalePreparation, prepareLocaleAssets } from './prepareLocaleAssets.mjs';
import { prepareSourceUiAssets, publishSourceUiAssets, readSourceUiAssetsRecord } from './prepareSourceUiAssets.mjs';
import { SOURCE_UI_ASSET_OUTPUT_PATHS } from './sourceUiAssetPaths.mjs';

test('locale preparation reuses identical content and defers publication until admission', async t => {
    const { root } = await createTempFixture(t, { prefix: 'happier-locale-publication-' });
    const uiPackageDir = join(root, 'apps/ui');
    const put = async (path, contents) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, contents); };
    await put(join(root, 'package.json'), '{"private":true,"type":"module"}');
    await put(join(uiPackageDir, 'package.json'), '{"name":"@fixture/ui","type":"module"}');
    await put(join(uiPackageDir, 'sources/text/_all.ts'), "export const SUPPORTED_LANGUAGE_CODES = ['en', 'fr'];");
    await put(join(uiPackageDir, 'sources/text/bundledPluginTranslations/fr.generated.ts'), 'export const BUNDLED_PLUGIN_TRANSLATIONS = {};');
    const translation = join(uiPackageDir, 'sources/text/translations/fr.ts');
    const prepare = async value => {
        await put(translation, `export const fr = { greeting: ${JSON.stringify(value)} };`);
        return prepareLocaleAssets({ uiPackageDir });
    };
    const a = await prepare('bonjour');
    // Cold publication must pair both platform maps with this producer's bytes,
    // including the relative paths Metro resolves from each map's directory.
    const referenced = [];
    const mapNames = (await readdir(dirname(a.outputPath))).filter(name =>
        name.startsWith(basename(a.outputPath, '.js')) && name.endsWith('.js'));
    for (const name of mapNames) {
        const mapPath = join(dirname(a.outputPath), name);
        const map = await readFile(mapPath, 'utf8');
        const specifiers = [...map.matchAll(/require\("([^"\n]+)"\)/gu)].map(match => match[1]);
        assert.ok(specifiers.length > 0, 'each platform map packages the selected non-English locales');
        for (const specifier of specifiers) {
            const assetPath = join(dirname(mapPath), specifier);
            const bytes = await readFile(assetPath);
            assert.equal(basename(assetPath).split('.')[0], createHash('sha256').update(bytes).digest('hex'),
                'a map references the content-addressed bytes its producer actually wrote');
            referenced.push(assetPath);
        }
    }
    assert.deepEqual(referenced.sort(), [...a.assetPaths].sort(),
        'both maps reference exactly the assets returned by this preparation');
    const before = await stat(a.outputPath);
    const same = await prepareLocaleAssets({ uiPackageDir });
    assert.deepEqual(same.assetPaths, a.assetPaths, 'identical compiled bytes retain their hash');
    assert.equal((await stat(a.outputPath)).mtimeMs, before.mtimeMs, 'unchanged references are not republished');
    const b = await prepare('salut');
    await prepareLocaleAssets({ uiPackageDir });
    await put(translation, "export const fr = { greeting: 'coucou' };");
    const beforeCandidate = await readFile(b.outputPath, 'utf8');
    const beforeWebCandidate = await readFile(b.webOutputPath, 'utf8');
    const candidate = join(root, 'candidate.js');
    const prepared = await prepareLocaleAssets({ uiPackageDir, outputPath: candidate, publicationPath: b.outputPath });
    assert.equal(await readFile(b.outputPath, 'utf8'), beforeCandidate, 'preparation does not publish before admission');
    assert.equal(await readFile(b.webOutputPath, 'utf8'), beforeWebCandidate, 'web preparation shares admission');
    const recordPath = join(root, 'prepared.json');
    await put(recordPath, JSON.stringify({ publications: [{ candidatePath: candidate, outputPath: b.outputPath },
        { candidatePath: prepared.webOutputPath, outputPath: b.webOutputPath }] }));
    await publishSourceUiAssets({ recordPath });
    assert.equal(await readFile(b.outputPath, 'utf8'), await readFile(candidate, 'utf8'));
    assert.equal(await readFile(b.webOutputPath, 'utf8'), await readFile(prepared.webOutputPath, 'utf8'));
    const publishedBytes = await readFile(b.outputPath, 'utf8');
    const publishedAt = await stat(recordPath);
    await rm(candidate);
    await publishSourceUiAssets({ recordPath });
    assert.equal(await readFile(b.outputPath, 'utf8'), publishedBytes,
        'republication reads the published record without replaying retired candidates');
    assert.equal((await stat(recordPath)).mtimeMs, publishedAt.mtimeMs,
        'republication of settled references makes no new publication');
});


test('independent locale producers replace pre-existing references and preserve loaded translations after restart', async t => {
    const fixture = await createTempFixture(t, { prefix: 'happier-locale-producers-' });
    const uiPackageDir = fixture.path('apps/ui');
    const put = async (path, contents) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, contents); };
    await put(fixture.path('package.json'), '{"private":true,"type":"module"}');
    await put(join(uiPackageDir, 'package.json'), '{"name":"@fixture/ui","type":"module"}');
    await put(join(uiPackageDir, 'sources/text/_all.ts'), "export const SUPPORTED_LANGUAGE_CODES = ['en', 'fr'];");
    await put(join(uiPackageDir, 'sources/text/translations/fr.ts'), "export const fr = { greeting: 'bonjour' };");
    const pluginTranslations = join(uiPackageDir, 'sources/text/bundledPluginTranslations/fr.generated.ts');
    await put(pluginTranslations, "export const BUNDLED_PLUGIN_TRANSLATIONS = { 'happier.alpha': { greeting: 'plugin-before' } };");
    const outputPath = join(uiPackageDir, 'sources/text/localeAssets.generated.js');
    await put(outputPath, 'stale references from an interrupted preparation');
    const owner = new URL('./prepareLocaleAssets.mjs', import.meta.url).href;
    const runProducer = () => promisify(execFile)(process.execPath, ['--input-type=module', '-e',
        `import { prepareLocaleAssets } from ${JSON.stringify(owner)}; await prepareLocaleAssets(${JSON.stringify({ uiPackageDir })});`],
        { cwd: fileURLToPath(new URL('../../../', import.meta.url)) });
    // Finite validation preparation and live Expo can produce these shared
    // content-addressed locale files from separate processes.
    await Promise.all([runProducer(), runProducer()]);
    const loadPublished = async () => {
        const references = await readFile(outputPath, 'utf8');
        const specifier = /"fr": require\(("(?:[^"\\]|\\.)*")\)/u.exec(references);
        assert.ok(specifier, 'the public locale inventory contains the compiled French asset');
        const assetPath = join(dirname(outputPath), JSON.parse(specifier[1]));
        const module = { exports: {} };
        runInNewContext(await readFile(assetPath, 'utf8'), { module, exports: module.exports });
        return { assetPath, bundle: module.exports.bundle };
    };
    const before = await loadPublished();
    assert.equal(before.bundle.host.greeting, 'bonjour');
    assert.equal(before.bundle.plugins['happier.alpha']?.greeting, 'plugin-before');
    await put(pluginTranslations, "export const BUNDLED_PLUGIN_TRANSLATIONS = { 'happier.alpha': { greeting: 'plugin-after' } };");
    // A Stack still serving the earlier graph names it in its source asset record.
    const servingRecord = join(uiPackageDir, '.expo/hstack/plugin-ui-inputs/source-assets.json');
    await put(servingRecord, JSON.stringify({ assetPaths: [before.assetPath] }));
    await runProducer();
    const after = await loadPublished();
    assert.equal(after.bundle.host.greeting, 'bonjour');
    assert.equal(after.bundle.plugins['happier.alpha'].greeting, 'plugin-after');
    assert.notEqual(after.assetPath, before.assetPath, 'changed plugin copy selects new content-addressed bytes');
    const delayed = { exports: {} };
    runInNewContext(await readFile(before.assetPath, 'utf8'), { module: delayed, exports: delayed.exports });
    assert.equal(delayed.exports.bundle.plugins['happier.alpha'].greeting, 'plugin-before',
        'a graph a Stack still serves can fetch its old locale asset after producer restart');
    await rm(servingRecord);
    await runProducer();
    await assert.rejects(readFile(before.assetPath), { code: 'ENOENT' }, 'an unreferenced generation is retired');
    await readFile(after.assetPath);
});

const localeFixture = async (t, prefix) => {
    const fixture = await createTempFixture(t, { prefix });
    const uiPackageDir = fixture.path('apps/ui');
    const put = async (path, contents) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, contents); };
    await put(fixture.path('package.json'), '{"private":true,"type":"module"}');
    await put(join(uiPackageDir, 'package.json'), '{"name":"@fixture/ui","type":"module"}');
    await put(join(uiPackageDir, 'sources/text/_all.ts'), "export const SUPPORTED_LANGUAGE_CODES = ['en', 'fr'];");
    await put(join(uiPackageDir, 'sources/text/bundledPluginTranslations/fr.generated.ts'), 'export const BUNDLED_PLUGIN_TRANSLATIONS = {};');
    await put(fixture.path('packages/plugins/design/src/registry/illustrations.json'), '{"items":[]}');
    const publish = async value => {
        await put(join(uiPackageDir, 'sources/text/translations/fr.ts'), `export const fr = { greeting: ${JSON.stringify(value)} };`);
        return prepareLocaleAssets({ uiPackageDir });
    };
    const bundles = async () => (await readdir(join(uiPackageDir, '.expo/hstack/locales')))
        .filter(name => name.endsWith('.locale.bundle')).sort();
    return { fixture, uiPackageDir, put, publish, bundles };
};

test('concurrent source preparations retain staged locale maps across another publisher and delayed admission', async t => {
    const { fixture, uiPackageDir, publish } = await localeFixture(t, 'happier-locale-source-race-');
    await symlink(fileURLToPath(new URL('../../../node_modules', import.meta.url)), fixture.path('node_modules'), 'junction');
    const initial = await publish('avant');
    const owner = new URL('./prepareSourceUiAssets.mjs', import.meta.url).href;
    const prepare = async name => {
        const recordPath = join(uiPackageDir, `.expo/hstack/${name}/source-assets.json`);
        const options = { uiPackageDir, recordPath, outputDir: fixture.path(name), deferPublication: true };
        // Separate processes exercise the real compiler, record registration and
        // store lock. Neither child keeps a preparation marker after exiting.
        await promisify(execFile)(process.execPath, ['--input-type=module', '-e',
            `import { prepareSourceUiAssets } from ${JSON.stringify(owner)}; await prepareSourceUiAssets(${JSON.stringify(options)});`],
            { env: { ...process.env, HAPPIER_UI_POSTINSTALL_TASKS: '[]' } });
        return recordPath;
    };
    const records = await Promise.all([prepare('consumer-a'), prepare('consumer-b')]);
    const assertPublished = async expected => {
        const map = await readFile(initial.outputPath, 'utf8');
        const paths = [...map.matchAll(/require\(("(?:[^"\\]|\\.)*\.locale\.bundle")\)/gu)]
            .map(match => join(dirname(initial.outputPath), JSON.parse(match[1])));
        assert.ok(paths.length > 0);
        for (const path of paths) {
            const module = { exports: {} };
            runInNewContext(await readFile(path, 'utf8'), { module, exports: module.exports });
            assert.equal(module.exports.bundle.host.greeting, expected);
        }
    };
    await assertPublished('avant');
    // Both preparers have exited; only their actual source records retain the
    // staged generation while a third preparation publishes different bytes.
    await publish('après');
    await assertPublished('après');
    await Promise.all(records.map(recordPath => publishSourceUiAssets({ recordPath })));
    await assertPublished('avant');
    for (const recordPath of records) await rm(recordPath);
    await publish('fin');
    await assertPublished('fin');
    await assert.rejects(readFile(initial.assetPaths[0]), { code: 'ENOENT' },
        'finished consumers release their old generation rather than retaining every bundle');
});

test('locale publication keeps only bundles a published map or source asset record names', async t => {
    const { uiPackageDir, put, publish, bundles } = await localeFixture(t, 'happier-locale-retention-');
    const first = await publish('un');
    await put(join(uiPackageDir, '.expo/hstack/source-assets/source-assets.json'), JSON.stringify({ assetPaths: first.assetPaths }));
    await publish('deux');
    await publish('trois');
    const current = await publish('quatre');
    assert.deepEqual(await bundles(), [...first.assetPaths, ...current.assetPaths].map(path => basename(path)).sort(),
        'three publications leave the current map and the recorded generation, nothing else');
});

test('a concurrent publisher keeps the bundles an in-flight preparation has written but not yet published', async t => {
    const { uiPackageDir, publish, bundles } = await localeFixture(t, 'happier-locale-concurrent-');
    await publish('un');
    // Another process is mid-preparation: its bundle exists, no map names it yet.
    const directory = join(uiPackageDir, '.expo/hstack/locales');
    const inFlight = await openLocalePreparation(directory);
    const pending = join(directory, `${'f'.repeat(64)}.locale.bundle`);
    await inFlight.retain(pending, 'module.exports = { bundle: { host: {}, plugins: {} } };');
    const current = await publish('deux');
    assert.deepEqual(await bundles(), [basename(pending), ...current.assetPaths.map(path => basename(path))].sort(),
        'the earlier generation is retired; the in-flight bundle survives');
    await inFlight.close();
    await publish('deux');
    assert.deepEqual(await bundles(), current.assetPaths.map(path => basename(path)).sort(),
        'a finished preparation that never published releases its bundle');
});

test('a preparation under another storage root keeps the bundles a first root\'s record names until that record is gone', async t => {
    const { fixture, put, publish, bundles } = await localeFixture(t, 'happier-locale-roots-');
    const previous = process.env.HAPPIER_STACK_STORAGE_DIR;
    t.after(() => { if (previous === undefined) delete process.env.HAPPIER_STACK_STORAGE_DIR; else process.env.HAPPIER_STACK_STORAGE_DIR = previous; });
    // This process prepares under storage root B (a QA bed, a lane HOME, a routed guest).
    process.env.HAPPIER_STACK_STORAGE_DIR = fixture.path('root-b');
    const served = await publish('un');
    // A Stack under storage root A publishes the record its inventory serves.
    const staged = fixture.path('root-a/repo-dev/expo-dev/instance/plugin-ui/.happier-plugin-ui-stage-x/inputs/source-assets.json');
    const record = fixture.path('root-a/repo-dev/expo-dev/instance/plugin-ui/source-assets.json');
    await put(staged, JSON.stringify({ assetPaths: served.assetPaths, publications: [] }));
    await publishSourceUiAssets({ recordPath: staged, outputPath: record });
    await rm(dirname(dirname(staged)), { recursive: true });
    const current = await publish('deux');
    assert.deepEqual(await bundles(), [...served.assetPaths, ...current.assetPaths].map(path => basename(path)).sort(),
        'root B\'s publication keeps the bundles root A\'s record names');
    await rm(record);
    await publish('deux');
    assert.deepEqual(await bundles(), current.assetPaths.map(path => basename(path)).sort(),
        'once the record is gone its bundles retire, so the store stays bounded');
});

test('locale publication bounds serving Metro maps to two generations (owner decision 2026-11-29)', async t => {
    const { uiPackageDir, fixture, put, publish, bundles } = await localeFixture(t, 'happier-locale-readers-');
    const { protectMetroDependencyConsumption } = createRequire(import.meta.url)('./metroDependencyConsumption.cjs');
    const serve = () => {
        let readGraph;
        // Metro supplies this callback for its actual graph read and ends it at shutdown.
        const metro = {
            getBundler: () => ({
                getBundler: () => ({
                    async transformFile() { throw new Error('locale-retention fixture does not transform files'); },
                }),
                getDeltaBundler: () => ({
                    unstable_setDependencyConsumption(read) { readGraph = read; },
                }),
            }),
            end: async () => {},
        };
        protectMetroDependencyConsumption(metro, uiPackageDir);
        t.after(() => metro.end());
        return { read: callback => readGraph(callback), end: () => metro.end() };
    };

    const first = await publish('un');
    const readerA = serve();
    const mapA = await readerA.read(() => readFile(first.outputPath, 'utf8'));
    assert.ok(mapA.includes(basename(first.assetPaths[0])));

    const translation = join(uiPackageDir, 'sources/text/translations/fr.ts');
    await put(translation, "export const fr = { greeting: 'deux' };");
    const recordPath = fixture.path('source-assets.json');
    const candidatePath = fixture.path('candidate.js');
    const second = await prepareLocaleAssets({ uiPackageDir, outputPath: candidatePath, publicationPath: first.outputPath });
    await put(recordPath, JSON.stringify({ assetPaths: second.assetPaths,
        publications: [{ candidatePath, outputPath: first.outputPath },
            { candidatePath: second.webOutputPath, outputPath: first.webOutputPath }] }));
    await publishSourceUiAssets({ recordPath });
    const readerB = serve();
    const mapB = await readerB.read(() => readFile(first.outputPath, 'utf8'));
    assert.ok(mapB.includes(basename(second.assetPaths[0])));

    const third = await publish('trois');
    const names = generation => generation.assetPaths.map(path => basename(path));
    assert.deepEqual(await bundles(), [...names(second), ...names(third)].sort());
    await assert.rejects(readFile(first.assetPaths[0]), { code: 'ENOENT' });

    await readerA.end();
    await rm(recordPath);
    await publish('trois');
    assert.deepEqual(await bundles(), [...names(second), ...names(third)].sort());

    await readerB.end();
    await publish('trois');
    assert.deepEqual(await bundles(), names(third).sort());
});

test('six publications under a live Metro reader retire all but the current and previous locale generations', async t => {
    const { uiPackageDir, publish, bundles } = await localeFixture(t, 'happier-locale-bounded-reader-');
    const reader = await openLocaleMapReader(uiPackageDir);
    t.after(() => reader.close());
    const generations = [];
    for (let generation = 0; generation < 6; generation++) {
        generations.push(await publish(`generation-${generation}`));
    }
    const retained = generations.slice(-2).flatMap(generation => generation.assetPaths);
    const markers = join(uiPackageDir, '.expo/hstack/locales/.tmp.locale-preparations');
    const markerNames = await readdir(markers);
    assert.equal(markerNames.length, 1);
    const marker = JSON.parse(await readFile(join(markers, markerNames[0]), 'utf8'));
    assert.ok(marker.paths.length <= retained.length, 'the reader marker does not accumulate older generations');
    assert.deepEqual(await bundles(), retained.map(path => basename(path)).sort());
    for (const path of retained) await readFile(path);
    for (const generation of generations.slice(0, -2)) {
        await assert.rejects(readFile(generation.assetPaths[0]), { code: 'ENOENT' });
    }
});

test('a dead Metro reader releases its marker and older locale bundles', async t => {
    const { uiPackageDir, publish, bundles } = await localeFixture(t, 'happier-locale-dead-reader-');
    const first = await publish('un');
    const owner = new URL('./prepareLocaleAssets.mjs', import.meta.url).href;
    // A real exited process leaves a reader marker; no internal liveness logic is mocked.
    await promisify(execFile)(process.execPath, ['--input-type=module', '-e',
        `import { openLocaleMapReader } from ${JSON.stringify(owner)}; await openLocaleMapReader(${JSON.stringify(uiPackageDir)});`]);
    const markers = join(uiPackageDir, '.expo/hstack/locales/.tmp.locale-preparations');
    assert.equal((await readdir(markers)).length, 1);
    const current = await publish('deux');
    assert.deepEqual(await readdir(markers), []);
    assert.deepEqual(await bundles(), current.assetPaths.map(path => basename(path)).sort());
    await assert.rejects(readFile(first.assetPaths[0]), { code: 'ENOENT' });
});

test('a compiler stage left by an exited preparation stops retaining its locale bundles', async t => {
    const { uiPackageDir, put, publish, bundles } = await localeFixture(t, 'happier-locale-dead-stage-');
    const first = await publish('un');
    // A killed preparation leaves its stage directory and record behind (nl4, 2026-12-23).
    const { stdout } = await promisify(execFile)(process.execPath, ['-e', 'process.stdout.write(String(process.pid))']);
    const stageRecord = name => join(uiPackageDir, `.expo/hstack/plugin-ui-inputs/.happier-plugin-ui-stage-${name}/inputs/source-assets.json`);
    await put(stageRecord(`${stdout}-dead`), JSON.stringify({ assetPaths: first.assetPaths }));
    const live = await publish('deux');
    await put(stageRecord(`${process.pid}-live`), JSON.stringify({ assetPaths: live.assetPaths }));
    const current = await publish('trois');
    assert.deepEqual(await bundles(), [...live.assetPaths, ...current.assetPaths].map(path => basename(path)).sort(),
        'a live preparation\'s stage keeps its bundles; an exited one\'s does not');
    await assert.rejects(readFile(first.assetPaths[0]), { code: 'ENOENT' });
});

test('reusing source assets never pairs another publisher’s locale map with an older record', async t => {
    const { fixture, uiPackageDir, publish, put } = await localeFixture(t, 'happier-locale-reuse-');
    const previousTasks = process.env.HAPPIER_UI_POSTINSTALL_TASKS;
    process.env.HAPPIER_UI_POSTINSTALL_TASKS = '[]';
    t.after(() => {
        if (previousTasks === undefined) delete process.env.HAPPIER_UI_POSTINSTALL_TASKS;
        else process.env.HAPPIER_UI_POSTINSTALL_TASKS = previousTasks;
    });
    await symlink(fileURLToPath(new URL('../../../node_modules', import.meta.url)), fixture.path('node_modules'), 'junction');
    const translation = join(uiPackageDir, 'sources/text/translations/fr.ts');
    await put(translation, 'export const fr = { greeting: "un" };');
    const recordPath = join(uiPackageDir, '.expo/hstack/consumer-a/source-assets.json');
    const first = await prepareSourceUiAssets({ uiPackageDir, recordPath, outputDir: fixture.path('stage-a') });
    const locale = first.groups.find(group => group.outputPath.endsWith('localeAssets.generated.js'));
    const firstMap = await readFile(locale.outputPath, 'utf8');
    const other = await publish('deux');
    assert.notEqual(await readFile(other.outputPath, 'utf8'), firstMap);
    // Restoring the source lets A legitimately reuse its own recorded bytes.
    // The mutable map still names B's bundles until A republishes.
    await put(translation, 'export const fr = { greeting: "un" };');
    await prepareSourceUiAssets({ uiPackageDir, recordPath, outputDir: fixture.path('stage-a-refresh') });
    assert.equal(await readFile(locale.outputPath, 'utf8'), firstMap);
    await readFile(locale.assetPaths[0]);
});

test('exact source asset preparation reuses unchanged outputs after retiring the first checkout', async t => {
    const make = async (label, greeting = 'un') => {
        const view = await localeFixture(t, `happier-exact-assets-${label}-`);
        await symlink(fileURLToPath(new URL('../../../node_modules', import.meta.url)), view.fixture.path('node_modules'), 'junction');
        await view.put(join(view.uiPackageDir, 'sources/text/translations/fr.ts'), `export const fr = { greeting: "${greeting}" };`);
        for (const entry of ['sources/sync/encryption/nativeCryptoWorker/webCryptoWorker.ts',
            'sources/auth/password/passwordKdf.worker.ts', 'sources/components/ui/code/highlighting/shiki/shiki.worker.ts',
            'sources/components/atmosphere/atmosphere.worker.ts']) {
            await view.put(join(view.uiPackageDir, entry), 'globalThis.workerMarker = 1;');
        }
        const face = 'sources/assets/fonts/IBMPlexMono-Regular.ttf';
        await view.put(join(view.uiPackageDir, face), await readFile(new URL('../' + face, import.meta.url)));
        return view;
    };
    const pair = await createTempFixture(t, { prefix: 'happier-exact-assets-pair-' });
    const owner = new URL('./prepareSourceUiAssets.mjs', import.meta.url).href;
    const run = async (view, pairedPreparation, label, includePublicBrowserWorkers) => {
        const outputDir = join(view.uiPackageDir, '.expo/hstack/source-assets');
        const options = { uiPackageDir: view.uiPackageDir, outputDir, recordPath: join(outputDir, 'source-assets.json'),
            pairedPreparation, includePublicBrowserWorkers };
        const before = performance.now();
        const result = await promisify(execFile)(process.execPath, ['--input-type=module', '-e',
            `import { prepareSourceUiAssets } from ${JSON.stringify(owner)}; await prepareSourceUiAssets(${JSON.stringify(options)});`],
        { env: { ...process.env, HAPPIER_UI_POSTINSTALL_TASKS: JSON.stringify([
            'prepare-atmosphere-renderers', 'vendor-password-kdf-worker', 'vendor-crypto-worker', 'vendor-shiki-worker',
        ]), HAPPIER_UI_VENDOR_WEB_ASSETS: '1', HAPPIER_UI_POSTINSTALL_DEPENDENCIES_ONLY: '0' } });
        t.diagnostic(`${label}: ${result.stdout.trim()} elapsedMs=${Math.round(performance.now() - before)}`);
        return result.stdout;
    };
    const capture = { directory: pair.root, installIdentity: 'fixture-install', retain: true };
    const red = await make('red');
    const green = await make('green');
    const changed = await make('changed', 'deux');
    assert.match(await run(await make('baseline-red'), undefined, 'baseline RED'), /compiled=10 reused=0/);
    assert.match(await run(await make('baseline-green'), undefined, 'baseline GREEN'), /compiled=10 reused=0/);
    assert.match(await run(red, capture, 'paired RED'), /compiled=10 reused=0/);
    await rm(red.fixture.root, { recursive: true, force: true });
    assert.match(await run(green, { ...capture, retain: false }, 'paired GREEN'), /compiled=0 reused=10/);
    assert.match(await run(changed, { ...capture, retain: false }, 'changed translation'), /compiled=2 reused=8/);
    assert.match(await run(await make('new-install'), { ...capture, retain: false, installIdentity: 'new-install' },
        'changed installation'), /compiled=10 reused=0/);
    for (const view of [green, changed]) assert.equal((await view.bundles()).length, 2);
    assert.notDeepEqual(await green.bundles(), await changed.bundles());

    const publicWorkers = Object.values(SOURCE_UI_ASSET_OUTPUT_PATHS).filter(path => path.startsWith('public/'));
    const record = view => readSourceUiAssetsRecord(join(view.uiPackageDir, '.expo/hstack/source-assets/source-assets.json'));
    const sourceOutputs = view => Object.values(SOURCE_UI_ASSET_OUTPUT_PATHS)
        .filter(path => !publicWorkers.includes(path)).map(path => join(view.uiPackageDir, path));
    const pairedReferencesExist = await Promise.all(record(green).assetPaths.map(
        path => stat(path).then(info => info.isFile(), error => {
            if (error.code === 'ENOENT') return false;
            throw error;
        })));
    const workerPaths = publicWorkers.map(path => join(green.uiPackageDir, path));
    const workerTimes = await Promise.all(workerPaths.map(async path => (await stat(path)).mtimeMs));

    assert.match(await run(green, undefined, 'full to Node only', false), /compiled=0 reused=6/);
    assert.ok(pairedReferencesExist.every(Boolean), 'paired reuse materializes its referenced bundles');
    assert.deepEqual(record(green).outputPaths.toSorted(), sourceOutputs(green).toSorted());
    assert.deepEqual(await Promise.all(workerPaths.map(async path => (await stat(path)).mtimeMs)), workerTimes);
    for (const asset of record(green).assetPaths) assert.ok((await stat(asset)).isFile());
    assert.match(await run(green, undefined, 'Node only to full'), /compiled=0 reused=10/);

    const workerEntry = join(green.uiPackageDir, 'sources/components/atmosphere/atmosphere.worker.ts');
    await green.put(workerEntry, 'globalThis.workerMarker = 2;');
    assert.match(await run(green, undefined, 'Node only after browser worker edit', false), /compiled=0 reused=6/);
    assert.match(await run(green, undefined, 'full after browser worker edit'), /compiled=1 reused=9/);
    assert.match(await readFile(join(green.uiPackageDir, SOURCE_UI_ASSET_OUTPUT_PATHS.atmosphereWorker), 'utf8'), /workerMarker=2/);

    const nodeOnly = await make('cold-node-only');
    assert.match(await run(nodeOnly, undefined, 'cold Node only', false), /compiled=6 reused=0/);
    for (const path of publicWorkers) await assert.rejects(stat(join(nodeOnly.uiPackageDir, path)), { code: 'ENOENT' });
    for (const path of sourceOutputs(nodeOnly)) assert.ok((await stat(path)).isFile());
    assert.match(await run(nodeOnly, undefined, 'first full after cold Node only'), /compiled=4 reused=6/);
});

test('native locale packs exclude protocol schema runtime and zod closures', async t => {
    const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
    const uiPackageDir = join(repoRoot, 'apps/ui');
    const fixture = await createTempFixture(t, { prefix: 'happier-locale-closure-' });
    const outputDirectory = fixture.path('locales');
    const outputPath = fixture.path('candidate.js');
    const prepared = await prepareLocaleAssets({
        uiPackageDir,
        outputDirectory,
        outputPath,
        publicationPath: fixture.path('published.js'),
        projection: 'native',
    });
    const forbidden = prepared.inputPaths.filter(input =>
        input.includes('/node_modules/zod/')
        || input.endsWith('/zodRuntimePolicy.ts')
        || input.endsWith('/actionSpecs.ts')
        || input.endsWith('/workflowV1.ts'));
    assert.deepEqual(forbidden, [], 'native locale compilation must stay on pure copy modules without schema or zod closures');

    const map = await readFile(outputPath, 'utf8');
    const specifier = /"fr": require\(("(?:[^"\\]|\\.)*")\)/u.exec(map);
    assert.ok(specifier, 'native locale map contains the compiled French asset');
    const frAssetPath = join(dirname(outputPath), JSON.parse(specifier[1]));
    const module = { exports: {} };
    runInNewContext(await readFile(frAssetPath, 'utf8'), { module, exports: module.exports });
    assert.equal(typeof module.exports.bundle.host.workflows.problem.preExecution.selectionUnavailable, 'string');
    assert.ok(module.exports.bundle.host.workflows.problem.preExecution.selectionUnavailable.length > 0);
});

test('locale preparation prunes sibling languages from shared multi-locale tables while preserving target and English fallback', async t => {
    const fixture = await createTempFixture(t, { prefix: 'happier-locale-prune-' });
    const uiPackageDir = fixture.path('apps/ui');
    const put = async (path, contents) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, contents); };
    await put(fixture.path('package.json'), '{"private":true,"type":"module"}');
    await put(join(uiPackageDir, 'package.json'), '{"name":"@fixture/ui","type":"module"}');
    await put(join(uiPackageDir, 'sources/text/_all.ts'),
        "export const DEFAULT_LANGUAGE = 'en';\nexport const SUPPORTED_LANGUAGE_CODES = ['en', 'fr', 'de', 'zh-Hans', 'zh-Hant'];");
    await put(join(uiPackageDir, 'sources/text/translations/sharedFeatureTranslations.ts'), `
const defaultRequesterLabel = 'DEFAULT_REQUESTER_SENTINEL';
const frCopy = {
    title: 'FR_SHARED_KEEP_SENTINEL',
    greet: ({ label = defaultRequesterLabel } = {}) => label,
};
const deCopy = {
    title: 'DE_SHARED_PRUNE_SENTINEL',
    greet: ({ label = defaultRequesterLabel } = {}) => label,
};
const zhHansCopy = { title: 'ZHHANS_SHARED_SENTINEL' };
const zhHantCopy = { title: 'ZHHANT_SHARED_SENTINEL' };
export const languageDisplayNames = {
    en: 'English',
    fr: 'Français',
    de: 'Deutsch',
};
export const sharedFeatureTranslations = {
    en: { title: 'EN_FALLBACK_KEEP_SENTINEL', onlyEnglish: 'EN_ONLY_SENTINEL' },
    fr: frCopy,
    de: deCopy /* comment before comma */,
    'zh-Hans': zhHansCopy,
    'zh-Hant': zhHantCopy,
};
`);
    await put(join(uiPackageDir, 'sources/text/translations/fr.ts'),
        "import { languageDisplayNames, sharedFeatureTranslations } from './sharedFeatureTranslations';\nexport const fr = { shared: sharedFeatureTranslations.fr, fallback: sharedFeatureTranslations.en.onlyEnglish, names: languageDisplayNames };");
    await put(join(uiPackageDir, 'sources/text/translations/de.ts'),
        "import { sharedFeatureTranslations } from './sharedFeatureTranslations';\nexport const de = { shared: sharedFeatureTranslations.de };");
    await put(join(uiPackageDir, 'sources/text/translations/zh-Hans.ts'),
        "import { sharedFeatureTranslations } from './sharedFeatureTranslations';\nexport const zhHans = { shared: sharedFeatureTranslations['zh-Hans'] };");
    await put(join(uiPackageDir, 'sources/text/translations/zh-Hant.ts'),
        "import { zhHans } from './zh-Hans';\nimport { sharedFeatureTranslations } from './sharedFeatureTranslations';\nexport const zhHant = { base: zhHans.shared.title, own: sharedFeatureTranslations['zh-Hant'].title };");
    for (const lang of ['fr', 'de', 'zh-Hans', 'zh-Hant']) {
        await put(join(uiPackageDir, `sources/text/bundledPluginTranslations/${lang}.generated.ts`),
            'export const BUNDLED_PLUGIN_TRANSLATIONS = {};');
    }
    const outputDirectory = fixture.path('locales');
    const outputPath = fixture.path('candidate.js');
    const prepared = await prepareLocaleAssets({
        uiPackageDir,
        outputDirectory,
        outputPath,
        publicationPath: fixture.path('published.js'),
        projection: 'native',
    });
    const map = await readFile(outputPath, 'utf8');
    const readLocaleSource = async lang => {
        const escaped = lang.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const match = new RegExp(`"${escaped}": require\\(("(?:[^"\\\\]|\\\\.)*")\\)`, 'u').exec(map);
        assert.ok(match, `map contains ${lang}`);
        return await readFile(join(dirname(outputPath), JSON.parse(match[1])), 'utf8');
    };
    const frSource = await readLocaleSource('fr');
    const frMod = { exports: {} };
    runInNewContext(frSource, { module: frMod, exports: frMod.exports });
    assert.equal(frMod.exports.bundle.host.shared.title, 'FR_SHARED_KEEP_SENTINEL', 'French keeps French copy');
    assert.equal(frMod.exports.bundle.host.shared.greet(), 'DEFAULT_REQUESTER_SENTINEL', 'destructured default helper stays alive');
    assert.equal(frMod.exports.bundle.host.fallback, 'EN_ONLY_SENTINEL', 'missing French text still falls back to English');
    assert.equal(frMod.exports.bundle.host.names.de, 'Deutsch', 'plain-text language name map stays intact');
    assert.equal(frSource.includes('DE_SHARED_PRUNE_SENTINEL'), false, 'French excludes German copy');
    assert.equal(frSource.includes('ZHHANS_SHARED_SENTINEL'), false, 'French excludes zh-Hans copy');

    const zhHantSource = await readLocaleSource('zh-Hant');
    const zhHantMod = { exports: {} };
    runInNewContext(zhHantSource, { module: zhHantMod, exports: zhHantMod.exports });
    assert.equal(zhHantMod.exports.bundle.host.base, 'ZHHANS_SHARED_SENTINEL', 'zh-Hant preserves zh-Hans base');
    assert.equal(zhHantMod.exports.bundle.host.own, 'ZHHANT_SHARED_SENTINEL', 'zh-Hant preserves zh-Hant own copy');
    assert.equal(zhHantSource.includes('DE_SHARED_PRUNE_SENTINEL'), false, 'zh-Hant excludes German copy');
    assert.ok(prepared.inputPaths.some(p => p.endsWith('sharedFeatureTranslations.ts')),
        'inputPaths retains shared multi-locale source path for cache invalidation');
});
