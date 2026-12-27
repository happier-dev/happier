import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { readMetroFileChanges } from './metroFileChanges.mjs';

const require = createRequire(import.meta.url);
const Server = require('metro/private/Server').default;

test('web bundle readers share bytes until the next revision, and failures can retry', { timeout: 15_000 }, async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'expo-bundle-responses-'));
    const entry = path.join(root, 'entry.js');
    let metro, http;
    try {
        writeFileSync(entry, 'globalThis.stormValue = 1;');
        const config = await require('metro-config').getDefaultConfig(root);
        config.watchFolders = [root, path.dirname(require.resolve('metro-runtime/package.json'))];
        config.maxWorkers = 1;
        config.resolver.nodeModulesPaths = [path.resolve(import.meta.dirname, '../node_modules'), path.resolve(import.meta.dirname, '../../../node_modules'), path.resolve(import.meta.dirname, 'node_modules')];
        config.resolver.useWatchman = false;
        config.cacheStores = [];
        config.fileMapCacheDirectory = path.join(root, 'cache');
        mkdirSync(config.fileMapCacheDirectory);
        config.reporter = { update() {} };
        const base = require('metro/private/DeltaBundler/Serializers/baseJSBundle').default;
        const toString = require('metro/private/lib/bundleToString').default;
        const written = [];
        let constructions = 0, fail = false, beforeReturn;
        config.serializer.customSerializer = async (...args) => {
            constructions++;
            await readFile(entry);
            if (fail) throw new Error('fixture serializer failure');
            const result = toString(base(...args));
            await beforeReturn?.();
            return result;
        };
        metro = new Server(config, { watch: true });
        http = createServer((req, res) => {
            const end = res.end;
            res.end = function (body, ...args) {
                if (res.statusCode === 200) written.push(body);
                return end.call(this, body, ...args);
            };
            void metro.processRequest(req, res);
        });
        await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
        const request = async (suffix = '', headers) => {
            const url = `http://127.0.0.1:${http.address().port}/entry.bundle?platform=web&dev=true&minify=false`;
            const res = await fetch(url + suffix, { headers });
            return { status: res.status, body: await res.text(), date: res.headers.get('last-modified') };
        };
        const first = await Promise.all([request(), request(), request()]);
        assert.ok(first.every(response => response.status === 200 && /stormValue\s*=\s*1/.test(response.body)), first[0].body);
        const cached = await request();
        assert.equal(cached.body, first[0].body);
        assert.equal(constructions, 1, 'three cold readers and one warm reader serialize once');
        assert.equal(new Set(written).size, 1);
        assert.ok(Buffer.isBuffer(written[0]), 'all responses write the same Buffer');
        assert.equal((await request('', { 'if-modified-since': cached.date })).status, 304);
        assert.notEqual((await request('&modulesOnly=true')).body, cached.body);
        assert.equal(constructions, 2);

        fail = true;
        assert.equal((await request('&runModule=false')).status, 500);
        fail = false;
        const started = Promise.withResolvers();
        const release = Promise.withResolvers();
        beforeReturn = () => { started.resolve(); return release.promise; };
        const old = request('&runModule=false');
        await started.promise;
        beforeReturn = undefined;
        const watcher = metro.getBundler().getBundler().getWatcher();
        const observed = new Promise(resolve => {
            const onChange = event => {
                if (!readMetroFileChanges(event).some(change => change.filePath === entry)) return;
                watcher.off('change', onChange);
                resolve();
            };
            watcher.on('change', onChange);
        });
        writeFileSync(entry, 'globalThis.stormValue = 2;');
        try {
            await observed;
            assert.match((await request('&runModule=false')).body, /stormValue\s*=\s*2/);
        } finally { release.resolve(); }
        assert.match((await old).body, /stormValue\s*=\s*1/);
        assert.match((await request('&runModule=false')).body, /stormValue\s*=\s*2/);
        assert.equal(written.at(-1), written.at(-3), 'late completion cannot replace the newest revision bytes');
        assert.equal(constructions, 5);

        const current = await request('&variant=new');
        assert.match(current.body, /stormValue\s*=\s*2/);
        assert.match(current.body, /variant=new/);
        assert.equal(constructions, 6);
        const previous = await request('&runModule=false');
        assert.match(previous.body, /stormValue\s*=\s*2/);
        assert.equal(constructions, 7, 'a superseded serializer variant is released even without an edit');
        assert.equal((await request('&runModule=false')).body, previous.body);
        assert.equal(constructions, 7, 'the current variant still shares the completed response');
    } finally {
        if (http) await new Promise(resolve => http.close(resolve));
        if (metro) await metro.end();
        rmSync(root, { recursive: true, force: true });
    }
});
