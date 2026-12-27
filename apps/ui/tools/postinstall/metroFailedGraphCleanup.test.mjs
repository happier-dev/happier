import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import vm from 'node:vm';
import { applyPatch, parsePatch, reversePatch } from 'diff';
import { readMetroFileChanges } from '../../scripts/metroFileChanges.mjs';

const uiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const requireFromUi = createRequire(path.join(uiDir, 'package.json'));
const metroVersion = requireFromUi('metro/package.json').version;
const patchPath = path.resolve(uiDir, `../../patches/metro@${metroVersion}.patch`);

function createMetroFixture() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'happier-metro-failure-cleanup-')));
    try {
        const packageDir = path.join(root, 'node_modules/metro');
        const installedMetroDir = path.dirname(requireFromUi.resolve('metro/package.json'));
        fs.cpSync(installedMetroDir, packageDir, {
            recursive: true,
            filter: source => source !== path.join(installedMetroDir, 'node_modules'),
        });
        // Dependency support is read-only; Metro's owning classes execute from the
        // private package copy, never mutate the installation serving another Stack.
        const installedRequire = createRequire(path.join(installedMetroDir, 'package.json'));
        const dependencies = JSON.parse(fs.readFileSync(path.join(installedMetroDir, 'package.json'), 'utf8')).dependencies;
        for (const name of Object.keys(dependencies)) {
            const destination = path.join(root, 'node_modules', name);
            fs.mkdirSync(path.dirname(destination), { recursive: true });
            fs.symlinkSync(path.dirname(installedRequire.resolve(`${name}/package.json`)), destination, 'junction');
        }
        // Normalize the private copy to the upstream preimage, then apply the
        // native pnpm patch; never mutate dependencies serving another Stack.
        for (const effect of parsePatch(fs.readFileSync(patchPath, 'utf8'))) {
            const file = path.join(packageDir, effect.newFileName.replace(/^b\//, ''));
            const installed = fs.readFileSync(file, 'utf8');
            const upstream = applyPatch(installed, reversePatch(effect));
            const patched = applyPatch(upstream === false ? installed : upstream, effect);
            assert.notEqual(patched, false, file);
            fs.writeFileSync(file, patched);
        }
        const projectRoot = path.join(root, 'project');
        fs.mkdirSync(projectRoot);
        fs.writeFileSync(path.join(projectRoot, 'entry.js'), "require('./good'); require('./missing');\n");
        fs.writeFileSync(path.join(projectRoot, 'good.js'), 'module.exports = "GOOD";\n');
        return { root, projectRoot, Server: requireFromUi(path.join(packageDir, 'src/Server.js')).default,
            HmrServer: requireFromUi(path.join(packageDir, 'src/HmrServer.js')).default };
    } catch (error) {
        fs.rmSync(root, { recursive: true, force: true });
        throw error;
    }
}

async function startMetro(fixture) {
    const config = await requireFromUi('metro-config').getDefaultConfig(fixture.projectRoot);
    config.watchFolders = [fixture.projectRoot, path.dirname(requireFromUi.resolve('metro-runtime/package.json'))];
    config.maxWorkers = 1;
    config.resolver.useWatchman = false;
    config.resolver.nodeModulesPaths = [path.join(uiDir, 'node_modules'), path.resolve(uiDir, '../../node_modules')];
    config.cacheStores = [new (requireFromUi('metro-cache').FileStore)({ root: path.join(fixture.root, 'transforms') })];
    config.fileMapCacheDirectory = path.join(fixture.root, 'filemap');
    fs.mkdirSync(config.fileMapCacheDirectory);
    config.reporter = { update() {} };
    const metro = new fixture.Server(config, { watch: true });
    await metro.ready();
    return metro;
}

async function writeObservedModule(projectRoot, watcher, contents = 'module.exports = "RECOVERED";\n') {
    const filename = path.join(projectRoot, 'missing.js');
    const changed = new Promise(resolve => {
        const onChange = event => {
            if (!readMetroFileChanges(event).some(change => change.filePath === filename)) return;
            watcher.off('change', onChange);
            resolve();
        };
        watcher.on('change', onChange);
    });
    fs.writeFileSync(filename, contents);
    await changed;
}

function requestBundle(port, entry = 'entry') {
    return new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}/${entry}.bundle?platform=web&dev=true&minify=false`, response => {
            let body = '';
            response.on('data', chunk => { body += chunk; });
            response.on('error', reject);
            response.on('end', () => resolve({ status: response.statusCode, body }));
        }).on('error', reject);
    });
}

test('failed initial HTTP graphs release subscriptions, then a recovered graph remains watched', async () => {
    const fixture = createMetroFixture();
    let metro;
    let listener;
    try {
        metro = await startMetro(fixture);
        const watcher = metro.getBundler().getBundler().getWatcher();
        const baseline = watcher.listenerCount('change');
        listener = http.createServer((request, response) => metro.processRequest(request, response, () => {
            response.statusCode = 404;
            response.end();
        }));
        await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
        const port = listener.address().port;
        for (let attempt = 0; attempt < 3; attempt++) {
            const response = await requestBundle(port);
            assert.equal(response.status, 500);
            assert.equal(JSON.parse(response.body).type, 'UnableToResolveError');
            assert.equal(watcher.listenerCount('change'), baseline, 'a rejected graph must release its watcher subscription');
        }
        await writeObservedModule(fixture.projectRoot, watcher);
        const recovered = await requestBundle(port);
        assert.equal(recovered.status, 200, recovered.body);
        assert.ok(recovered.body.includes('RECOVERED'));
        assert.equal(watcher.listenerCount('change'), baseline + 1, 'the successful graph retains its active subscription');
        const repeated = await requestBundle(port);
        assert.equal(repeated.status, 200);
        assert.equal(watcher.listenerCount('change'), baseline + 1);
        await writeObservedModule(fixture.projectRoot, watcher, "require('./stillMissing');\n");
        const failedUpdate = await requestBundle(port);
        assert.equal(failedUpdate.status, 500);
        assert.equal(JSON.parse(failedUpdate.body).type, 'UnableToResolveError');
        assert.equal(watcher.listenerCount('change'), baseline + 1, 'an existing graph remains watched after a failed update');
        await writeObservedModule(fixture.projectRoot, watcher, 'module.exports = "RECOVERED_AGAIN";\n');
        const recoveredUpdate = await requestBundle(port);
        assert.equal(recoveredUpdate.status, 200, recoveredUpdate.body);
        assert.ok(recoveredUpdate.body.includes('RECOVERED_AGAIN'));
        assert.equal(watcher.listenerCount('change'), baseline + 1);
        await metro.end();
        metro = null;
    } finally {
        if (metro) await metro.end();
        if (listener) await new Promise(resolve => listener.close(resolve));
        fs.rmSync(fixture.root, { recursive: true, force: true });
    }
});

test('finite asset dependency traversal releases subscriptions on failure and success', async () => {
    const fixture = createMetroFixture();
    let metro;
    try {
        metro = await startMetro(fixture);
        const watcher = metro.getBundler().getBundler().getWatcher();
        const baseline = watcher.listenerCount('change');
        const options = { ...fixture.Server.DEFAULT_BUNDLE_OPTIONS, entryFile: path.join(fixture.projectRoot, 'entry.js'), platform: 'web' };
        for (let attempt = 0; attempt < 3; attempt++) {
            await assert.rejects(metro.getAssets(options), { type: 'UnableToResolveError' });
            assert.equal(watcher.listenerCount('change'), baseline, 'finite failed traversal must release its watcher subscription');
        }
        await writeObservedModule(fixture.projectRoot, watcher);
        assert.deepEqual(await metro.getAssets(options), []);
        assert.equal(watcher.listenerCount('change'), baseline);
    } finally {
        if (metro) await metro.end();
        fs.rmSync(fixture.root, { recursive: true, force: true });
    }
});

test('HMR advances the client revision and releases the group on disconnect during an edit', { timeout: 15_000 }, async () => {
    const fixture = createMetroFixture();
    let metro, listener;
    try {
        fs.writeFileSync(path.join(fixture.projectRoot, 'missing.js'), 'globalThis.hmrValue = 0;');
        metro = await startMetro(fixture);
        listener = http.createServer((req, res) => void metro.processRequest(req, res));
        await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
        const port = listener.address().port;
        assert.equal((await requestBundle(port)).status, 200);
        const bundleUrl = `http://127.0.0.1:${port}/entry.bundle?platform=web&dev=true&minify=false`;
        const hmr = new fixture.HmrServer(metro.getBundler(), metro._createModuleId, metro._config);
        let update, done, closeOnUpdate;
        const send = payload => {
            const message = JSON.parse(payload);
            if (message.type === 'update-start') closeOnUpdate?.();
            if (message.type === 'update') update = message.body;
            if (message.type === 'update-done') done?.resolve();
        };
        const client = await hmr.onClientConnect(bundleUrl, send);
        await hmr.onClientMessage(client, JSON.stringify({ type: 'register-entrypoints', entryPoints: [bundleUrl] }), send);
        const watcher = metro.getBundler().getBundler().getWatcher();
        done = Promise.withResolvers();
        await writeObservedModule(fixture.projectRoot, watcher, 'globalThis.hmrValue = 1;');
        await done.promise;
        assert.match(JSON.stringify(update.modified), /hmrValue\s*=\s*1/);
        const revisions = [...client.revisionIds];
        const latest = update.revisionId;
        closeOnUpdate = () => queueMicrotask(() => hmr.onClientDisconnect(client));
        done = Promise.withResolvers();
        await writeObservedModule(fixture.projectRoot, watcher, 'globalThis.hmrValue = 2;');
        await done.promise;
        assert.deepEqual({ revisions, groups: hmr._clientGroups.size }, { revisions: [latest], groups: 0 });
    } finally {
        if (listener) await new Promise(resolve => listener.close(resolve));
        if (metro) await metro.end();
        fs.rmSync(fixture.root, { recursive: true, force: true });
    }
});

test('an oversized HMR update reloads only its graph and Metro serves the fresh bundle', { timeout: 15_000 }, async t => {
    const fixture = createMetroFixture();
    let metro, listener;
    try {
        fs.writeFileSync(path.join(fixture.projectRoot, 'missing.js'), 'globalThis.hmrValue = 0;');
        fs.writeFileSync(path.join(fixture.projectRoot, 'small.js'), 'globalThis.smallValue = 0;');
        metro = await startMetro(fixture);
        listener = http.createServer((req, res) => void metro.processRequest(req, res));
        await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
        const port = listener.address().port;
        const hmr = new fixture.HmrServer(metro.getBundler(), metro._createModuleId, metro._config);
        const { outputFiles: [expoHmr] } = requireFromUi('esbuild').buildSync({
            entryPoints: [path.join(path.dirname(requireFromUi.resolve('expo/package.json')), 'src/async-require/hmr.ts')],
            bundle: true,
            write: false,
            format: 'iife',
            globalName: 'ExpoHmr',
            define: { 'process.env.EXPO_OS': '"web"' },
        });
        async function connect(entry) {
            assert.equal((await requestBundle(port, entry)).status, 200);
            const url = `http://127.0.0.1:${port}/${entry}.bundle?platform=web&dev=true&minify=false`;
            const messages = [];
            const applied = [];
            const reloads = [];
            let done, socket;
            const location = new URL(url);
            // Supply browser boundaries and run the installed Expo and Metro clients.
            location.reload = () => reloads.push(requestBundle(port, entry));
            const browser = {
                URL, location, window: { location }, document: { currentScript: { src: url } },
                WebSocket: class { constructor() { socket = this; } },
                globalEvalWithSourceUrl: code => applied.push(code),
            };
            browser.global = browser;
            vm.runInNewContext(expoHmr.text, browser);
            browser.ExpoHmr.default.setup({ isEnabled: true });
            const send = payload => {
                const message = JSON.parse(payload);
                messages.push(message);
                socket.onmessage({ data: payload });
                if (message.type === 'update-done') done?.resolve();
            };
            const client = await hmr.onClientConnect(url, send);
            await hmr.onClientMessage(client, JSON.stringify({ type: 'register-entrypoints', entryPoints: [url] }), send);
            return {
                messages, applied, reloads,
                disconnect: () => hmr.onClientDisconnect(client),
                nextUpdate() {
                    messages.length = 0;
                    done = Promise.withResolvers();
                    return done.promise;
                },
            };
        }

        const large = await connect('entry');
        const small = await connect('small');
        const stringify = JSON.stringify;
        const serializer = t.mock.method(JSON, 'stringify', (value, ...args) => {
            // Stub V8's string limit at the wire serialization boundary.
            if (value?.type === 'update' &&
                value.body.modified.some(({ module: [, code] }) => code.includes('oversizedHmrValue'))) {
                throw new RangeError('Invalid string length');
            }
            return stringify(value, ...args);
        });
        const largeDone = large.nextUpdate();
        const smallDone = small.nextUpdate();
        const watcher = metro.getBundler().getBundler().getWatcher();
        const largeEdit = writeObservedModule(fixture.projectRoot, watcher, 'globalThis.oversizedHmrValue = 1;');
        fs.writeFileSync(path.join(fixture.projectRoot, 'small.js'), 'globalThis.smallValue = 1;');
        await Promise.all([largeEdit, largeDone, smallDone]);

        assert.equal(serializer.mock.calls.filter(call => call.error instanceof RangeError).length, 1);
        assert.equal(large.messages.find(message => message.type === 'error')?.body.type, 'UpdateTooLargeError');
        assert.equal(large.messages.some(message => message.type === 'update'), false);
        assert.match(small.applied.join('\n'), /smallValue\s*=\s*1/);
        assert.equal(small.reloads.length, 0);
        assert.equal(large.reloads.length, 1);
        large.disconnect();
        const fresh = await large.reloads[0];
        assert.equal(fresh.status, 200);
        assert.match(fresh.body, /oversizedHmrValue\s*=\s*1/);
        small.disconnect();
    } finally {
        if (listener) await new Promise(resolve => listener.close(resolve));
        if (metro) await metro.end();
        fs.rmSync(fixture.root, { recursive: true, force: true });
    }
});
