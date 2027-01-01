import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

const require = createRequire(import.meta.url);
const Server = require('metro/private/Server').default;
const { keepUnchangedWebModules } = require('./metroWebDevelopmentBundle.cjs');
const { withExpoSerializers } = require('@expo/metro-config/build/serializer/withExpoSerializers');

test('a development page gets the script Expo writes, before and after code and imports change', { timeout: 60_000 }, async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'web-development-bundle-'));
  const file = name => path.join(root, name);
  writeFileSync(file('entry.js'), "require('./first'); require('./early'); import('./second'); globalThis.entry = 1;");
  writeFileSync(file('early.js'), "globalThis.early = true;");
  writeFileSync(file('first.js'), "module.exports = 'caf\u00e9 \u{1f5a5}\ufe0f';");
  writeFileSync(file('second.js'), "module.exports = 2;");
  writeFileSync(file('third.js'), "module.exports = 3;");
  writeFileSync(file('fourth.js'), "module.exports = 4;");
  mkdirSync(file('cache'));
  const config = await require('metro-config').getDefaultConfig(root);
  config.watchFolders = [root, path.dirname(require.resolve('metro-runtime/package.json'))];
  config.maxWorkers = 1;
  config.resolver.nodeModulesPaths = ['../node_modules', '../../../node_modules'].map(dir => path.resolve(import.meta.dirname, dir));
  config.resolver.useWatchman = false;
  config.serializer.getPolyfills = () => [file('early.js')]; // also a module of the page
  config.transformer.asyncRequireModulePath = file('third.js');
  config.cacheStores = [];
  config.fileMapCacheDirectory = file('cache');
  config.reporter = { update() {} };
  withExpoSerializers(config);
  const expo = config.serializer.customSerializer;
  const keeping = keepUnchangedWebModules(expo);
  const seen = [];
  const numbers = config.serializer.createModuleIdFactory(); // of their own, so that both have to give the same ones
  config.serializer.customSerializer = async (...args) => {
    const expected = await expo(...args.slice(0, 3), { ...args[3], createModuleId: numbers }), actual = await keeping(...args);
    const text = value => typeof value === 'string' ? value : Buffer.from(value.code).toString();
    // Without dev, Expo names the script by its content; the kept one is named without its modules.
    const unnamed = value => text(value).replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, 'ID');
    seen.push([unnamed(actual), unnamed(expected), typeof (actual.code ?? '') !== 'string']);
    return actual;
  };
  const metro = new Server(config, { watch: true });
  const http = createServer((req, res) => { void metro.processRequest(req, res); });
  t.after(async () => {
    await new Promise(resolve => http.close(resolve));
    await metro.end();
    rmSync(root, { recursive: true, force: true });
  });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  const read = async (options = '&lazy=false', dev = true) => {
    const response = await fetch(`http://127.0.0.1:${http.address().port}/entry.bundle?platform=web&dev=${dev}&minify=false${options}`);
    const body = await response.text();
    assert.equal(response.status, 200, body);
    const [actual, expected, kept] = seen.at(-1);
    assert.equal(actual, expected);
    return { body, kept };
  };
  const until = async pattern => {
    for (let tries = 0; tries < 100; tries++) {
      const { body } = await read();
      if (pattern.test(body)) return body;
      await sleep(100);
    }
    assert.fail(`${pattern} never came`);
  };
  // Where a line of the script comes from, as an error in the browser asks for it.
  const placeOf = async (body, words) => {
    const at = body.indexOf(words);
    const stack = [{ file: `http://127.0.0.1:${http.address().port}/entry.bundle?platform=web&dev=true&minify=false&lazy=false`,
      lineNumber: body.slice(0, at).split('\n').length, column: at - body.lastIndexOf('\n', at) - 1, methodName: 'f' }];
    const response = await fetch(`http://127.0.0.1:${http.address().port}/symbolicate`, { method: 'POST', body: JSON.stringify({ stack }) });
    const [found] = (await response.json()).stack;
    return `${path.basename(found.file)}:${found.lineNumber}`;
  };
  const first = await read();
  assert.ok(first.kept);
  assert.match(first.body, /caf\u00e9 \u{1f5a5}\ufe0f/u);
  writeFileSync(file('first.js'), "// one\n// two\nmodule.exports = 'changed';");
  const changed = await until(/'changed'|"changed"/);
  assert.doesNotMatch(changed, /caf\u00e9/);
  assert.equal(await placeOf(changed, /'changed'/.test(changed) ? "'changed'" : '"changed"'), 'first.js:3');
  writeFileSync(file('entry.js'), "require('./second'); require('./third'); require('./fourth'); globalThis.entry = 2;");
  assert.doesNotMatch(await until(/entry = 2/), /changed/);
  assert.ok((await read('&lazy=false&modulesOnly=true&runModule=false')).kept);
  // Expo makes a source map nobody asked for here, and for the whole app it is too long for one string.
  assert.ok((await read('&lazy=false', false)).kept);
  assert.equal((await read('&lazy=false&serializer.output=static')).kept, false);
  assert.equal((await read('&lazy=true')).kept, false, 'Expo writes a script whose modules name other scripts');
});
