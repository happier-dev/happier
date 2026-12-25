// @happier-test-preparation source-condition
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { smokeSourceRuntimeReload } from './smokeSourceRuntimeReload.mjs';
import { readSourceReloadRefusal } from '../shared/source_reload_refusal.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';

const repoDir = fileURLToPath(new URL('../../../../../', import.meta.url));

async function createServerFixture(root, provider, witness) {
  const serverDir = join(root, 'candidate', 'apps', 'server');
  const entrypoint = join(serverDir, 'sources', 'main.mjs');
  await mkdir(join(serverDir, 'sources'), { recursive: true });
  await writeFile(entrypoint, `
    import {createServer} from 'node:http';
    import {writeFileSync} from 'node:fs';
    const provider = process.env.HAPPIER_DB_PROVIDER;
    if (provider === 'sqlite' && !process.env.DATABASE_URL.startsWith('file:')) throw new Error('wrong sqlite scratch database');
    if (provider === 'pglite' && !process.env.HAPPIER_SERVER_LIGHT_DB_DIR.endsWith('/pglite')) throw new Error('wrong pglite scratch database');
    if (process.env.HAPPIER_STACK_SOURCE_GUEST_PACKAGE) throw new Error('a smoke boot must not build the guest package');
    writeFileSync(${JSON.stringify(witness)}, provider);
    createServer((_request,response)=>{
      response.setHeader('content-type','application/json');
      response.end(JSON.stringify({status:'ok',service:'happier-server'}));
    }).listen(Number(process.env.PORT),'127.0.0.1', () => console.log('API ready on port http://localhost:' + process.env.PORT));
  `);
  return {
    identity: `${provider}-candidate`,
    runtimeDir: serverDir,
    serverDir,
    entrypoint,
    serverComponent: 'happier-server-light',
    dbProvider: provider,
    env: { HAPPIER_DB_PROVIDER: provider, HAPPIER_STACK_SOURCE_GUEST_PACKAGE: '{}' },
    migration: { mode: 'disabled' },
  };
}

test('replacement smoke validates the export without installing browser tooling on the service host', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-smoke-export-' });
  const witness = fixture.path('boot');
  const server = await createServerFixture(fixture.root, 'sqlite', witness);
  const uiDir = fixture.path('web');
  await mkdir(uiDir);
  await writeFile(join(uiDir, 'index.html'), '<div id="root"></div><script src="/entry.js"></script>');
  await writeFile(join(uiDir, 'entry.js'), 'document.getElementById("root").textContent = "Ready";');
  const input = {
    components: { server }, ui: { uiDir },
    env: { ...process.env, HAPPIER_STACK_REPO_DIR: fixture.root }, logger: { log() {} },
  };
  await smokeSourceRuntimeReload(input);
  assert.equal(await readFile(witness, 'utf8'), 'sqlite');
  await rm(join(uiDir, 'entry.js'));
  await assert.rejects(smokeSourceRuntimeReload(input), { code: 'ENOENT' });
});

test('concurrent source reloads both boot their own smoke listener after a structured bind error', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-concurrent-smoke-' });
  const waiting = [];
  const barrier = createServer(socket => {
    waiting.push(socket);
    if (waiting.length === 2) {
      for (const peer of waiting) peer.end();
    }
  });
  barrier.listen(0, '127.0.0.1');
  await once(barrier, 'listening');
  t.after(() => {
    for (const peer of waiting) peer.destroy();
    return new Promise(resolve => barrier.close(resolve));
  });
  const candidates = await Promise.all(['first', 'second'].map(async name => {
    const root = fixture.path(name);
    const witness = join(root, 'bound-port');
    const server = await createServerFixture(root, 'sqlite', witness);
    await writeFile(server.entrypoint, `
      import {createServer} from 'node:http';
      import {connect} from 'node:net';
      import {once} from 'node:events';
      import {writeFileSync, openSync, closeSync} from 'node:fs';
      try {
        closeSync(openSync(${JSON.stringify(join(root, 'first-attempt'))}, 'wx'));
        const socket = connect(${barrier.address().port}, '127.0.0.1');
        socket.resume();
        await once(socket, 'end');
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
      const http = createServer((_request, response) => {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({status:'ok',service:'happier-server'}));
      });
      http.once('error', error => {
        // The Server entrypoint prints the redacted Error as a plain object.
        console.error({ ...error, type: error.name, message: error.message, stack: error.stack, cause: error.cause });
        process.exitCode = 1;
      });
      http.listen(Number(process.env.PORT), '127.0.0.1', () => {
        const { port } = http.address();
        writeFileSync(${JSON.stringify(witness)}, String(port));
        console.log('API ready on port http://localhost:' + port);
      });
    `);
    return { server, witness };
  }));
  const outcomes = await Promise.allSettled(candidates.map(({ server }) => smokeSourceRuntimeReload({
    components: { server }, env: { ...process.env, HAPPIER_STACK_SERVER_READY_TIMEOUT_MS: '10000' },
  })));
  for (const outcome of outcomes) {
    if (outcome.status === 'rejected') throw outcome.reason;
  }
  const ports = await Promise.all(candidates.map(({ witness }) => readFile(witness, 'utf8')));
  assert.notEqual(...ports);
});

test('source reload probes local database server code on isolated scratch data', async (t) => {
  for (const provider of ['sqlite', 'pglite']) {
    const root = await mkdtemp(join(tmpdir(), `hstack-reload-smoke-${provider}-`));
    t.after(() => rm(root, { recursive: true, force: true }));
    const witness = join(root, 'observed-provider');
    const server = await createServerFixture(root, provider, witness);
    await smokeSourceRuntimeReload({ components: { server },
      env: { ...process.env, HAPPIER_STACK_REPO_DIR: repoDir,
        DATABASE_URL: 'postgresql://retained.invalid/live', HAPPIER_DB_PROVIDER: 'postgres' } });
    assert.equal(await readFile(witness, 'utf8'), provider);
  }

  const root = await mkdtemp(join(tmpdir(), 'hstack-reload-smoke-unsupported-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const witness = join(root, 'observed-provider');
  await assert.rejects(smokeSourceRuntimeReload({
      components: { server: await createServerFixture(root, 'mysql', witness) },
      env: { ...process.env, HAPPIER_STACK_REPO_DIR: repoDir } }),
    /cannot smoke mysql without a separately authorized scratch database/);
  await assert.rejects(access(witness), { code: 'ENOENT' });
});

test('PostgreSQL replacement migrates, boots and serves /health on a scratch PostgreSQL endpoint, never the retained database', async (t) => {
  // P03 ORCH 2026-11-17: the health smoke runs on every flavour before retirement.
  const fixture = await createTempFixture(t, { prefix: 'hstack-postgres-health-smoke-' });
  const witness = fixture.path('observed');
  const server = await createServerFixture(fixture.root, 'postgres', witness);
  const migrate = join(server.serverDir, 'scripts', 'migrate.mjs');
  await mkdir(join(server.serverDir, 'scripts'), { recursive: true });
  // The fixture migration and server reach the scratch endpoint over the real
  // PostgreSQL wire protocol: a startup message must get an authentication reply.
  const probe = `
    import {connect} from 'node:net';
    import {appendFileSync} from 'node:fs';
    function assertScratchDatabase(databaseUrl) {
      const url = new URL(databaseUrl);
      if (url.hostname !== '127.0.0.1') throw new Error('retained database selected instead of scratch');
      return url;
    }
    if (process.env.HAPPIER_STACK_SHARED_DB_SOURCE_ENV_FILE || process.env.HAPPIER_STACK_SHARED_DB_SOURCE_STACK) throw new Error('retained database authority leaked');
  `;
  const connectToScratch = `
    const reply = await new Promise((resolve, reject) => {
      const socket = connect(Number(url.port), url.hostname);
      const params = Buffer.from('user\\0postgres\\0database\\0postgres\\0\\0');
      const header = Buffer.alloc(8); header.writeInt32BE(8 + params.length); header.writeInt32BE(196608, 4);
      socket.once('data', data => { socket.destroy(); resolve(String.fromCharCode(data[0])); });
      socket.once('error', reject);
      socket.write(Buffer.concat([header, params]));
    });
    if (reply !== 'R') throw new Error('no PostgreSQL authentication reply');
  `;
  const migrationEnv = new URL('../../../../server/scripts/migrationEnv.ts', import.meta.url);
  await writeFile(migrate, `${probe}
    import {resolveMigrationEnv} from ${JSON.stringify(migrationEnv.href)};
    const url = assertScratchDatabase(resolveMigrationEnv(process.env, 'postgres').DATABASE_URL);
    ${connectToScratch}
    appendFileSync(${JSON.stringify(witness)}, 'migrated\\n');
  `);
  await writeFile(server.entrypoint, `${probe}
    import {createServer} from 'node:http';
    const url = assertScratchDatabase(process.env.DATABASE_URL);
    ${connectToScratch}
    if (!process.env.HANDY_MASTER_SECRET) throw new Error('HANDY_MASTER_SECRET is required');
    if (process.env.HANDY_MASTER_SECRET !== 'fixture-owner-secret') throw new Error('wrong owner-provided master secret');
    appendFileSync(${JSON.stringify(witness)}, 'served\\n');
    createServer((_request,response)=>{
      response.setHeader('content-type','application/json');
      response.end(JSON.stringify({status:'ok',service:'happier-server'}));
    }).listen(Number(process.env.PORT),'127.0.0.1', () => console.log('API ready on port http://localhost:' + process.env.PORT));
  `);
  server.migration = { mode: 'external', command: migrate, args: [], cwd: server.serverDir };
  await writeFile(fixture.path('retained.env'), [
    'HAPPIER_DB_PROVIDER=postgres', 'DATABASE_URL=postgresql://retained.invalid/live',
    'HANDY_MASTER_SECRET=fixture-owner-secret',
    `HAPPIER_SERVER_LIGHT_DATA_DIR=${fixture.path('retained-data')}`,
  ].join('\n'));
  const env = { ...process.env, HAPPIER_STACK_REPO_DIR: repoDir, DATABASE_URL: 'postgresql://retained.invalid/live',
    DIRECT_URL: 'postgresql://retained-direct.invalid/live',
    HANDY_MASTER_SECRET: '', HAPPIER_STACK_SHARED_DB_SOURCE_STACK: 'fixture-source',
    HAPPIER_STACK_SHARED_DB_SOURCE_ENV_FILE: fixture.path('retained.env'),
    HAPPIER_SERVER_LIGHT_DATA_DIR: fixture.path('retained-data') };
  const diagnostics = [];
  await smokeSourceRuntimeReload({ components: { server }, env, logger: { log: line => diagnostics.push(line) } });
  assert.deepEqual(diagnostics.map(line => line.match(/^\[source-reload\] phase=([a-z-]+) elapsedMs=\d+$/)?.[1]),
    ['smoke-db-setup', 'smoke-migration', 'smoke-server-ready', 'smoke-health', 'smoke-cleanup']);
  assert.deepEqual((await readFile(witness, 'utf8')).trim().split('\n'), ['migrated', 'served']);
  await assert.rejects(access(fixture.path('retained-data')), { code: 'ENOENT' });

  await writeFile(server.entrypoint, 'throw new TypeError("replacement-schema.optional is not a function");');
  await assert.rejects(smokeSourceRuntimeReload({ components: { server }, env, logger: { log() {} } }),
    /exited before becoming ready|replacement-schema.optional is not a function/);
});

test('source reload isolates its health smoke on loopback despite inherited server exposure', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-smoke-listen-host-' });
  const witness = fixture.path('listen-host');
  const server = await createServerFixture(fixture.root, 'sqlite', witness);
  await writeFile(server.entrypoint, `
    import {createServer} from 'node:http';
    import {writeFileSync} from 'node:fs';
    const http = createServer((_request,response)=>{
      response.setHeader('content-type','application/json');
      response.end(JSON.stringify({status:'ok',service:'happier-server'}));
    });
    http.listen(Number(process.env.PORT), process.env.HAPPIER_SERVER_HOST ?? '0.0.0.0', () => {
      writeFileSync(${JSON.stringify(witness)}, http.address().address);
      console.log('API ready on port http://localhost:' + process.env.PORT);
    });
  `);
  await smokeSourceRuntimeReload({ components: { server },
    env: { ...process.env, HAPPIER_STACK_REPO_DIR: repoDir, HAPPIER_SERVER_HOST: '0.0.0.0',
      HAPPY_SERVER_HOST: '0.0.0.0' } });
  assert.equal(await readFile(witness, 'utf8'), '127.0.0.1');
});

test('read-only published runtimes reuse smoke from writable Stack state and receipt failures preserve success', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-smoke-readonly-' });
  const witness = fixture.path('boots');
  const server = await createServerFixture(fixture.root, 'sqlite', witness);
  server.inputIdentity = 'published-input';
  const source = (await readFile(server.entrypoint, 'utf8'))
    .replace('writeFileSync', 'appendFileSync').replace('writeFileSync', 'appendFileSync');
  await writeFile(server.entrypoint, source);
  const messages = [];
  const input = { stackBaseDir: fixture.path('stack'), components: { server },
    env: { ...process.env, HAPPIER_STACK_REPO_DIR: repoDir }, logger: { log: message => messages.push(message) } };
  if (process.platform !== 'win32') await chmod(server.runtimeDir, 0o555);
  try {
    for (let invocation = 0; invocation < 3; invocation++) await smokeSourceRuntimeReload(input);
    assert.equal(await readFile(witness, 'utf8'), 'sqlite', 'unchanged read-only publications boot once');
    await assert.rejects(access(join(server.runtimeDir, 'source-reload-smoke.json')), { code: 'ENOENT' });
    const receipt = JSON.parse(await readFile(join(input.stackBaseDir, 'source-runtime', 'source-reload-smoke.json'), 'utf8'));
    assert.equal(receipt.server, server.inputIdentity);

    // A genuine filesystem failure must lose only reuse, never the successful smoke result.
    const blockedState = fixture.path('blocked-state');
    await writeFile(blockedState, 'not a directory');
    await smokeSourceRuntimeReload({ ...input, stackBaseDir: blockedState });
    assert.equal(await readFile(witness, 'utf8'), 'sqlitesqlite');
    assert.ok(messages.some(message => message.includes('smoke receipt not recorded')));
  } finally {
    if (process.platform !== 'win32') await chmod(server.runtimeDir, 0o755);
  }
});

test('unchanged source reloads reuse successful smoke, while changed inputs and failed smoke boot again', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-smoke-reuse-' });
  const witness = fixture.path('boots');
  const server = await createServerFixture(fixture.root, 'sqlite', witness);
  server.sourceCapture = { inputIdentity: 'first-input' };
  const source = (await readFile(server.entrypoint, 'utf8'))
    .replace('writeFileSync', 'appendFileSync').replace('writeFileSync', 'appendFileSync');
  await writeFile(server.entrypoint, source);
  const input = { stackBaseDir: fixture.path('stack'), components: { server },
    env: { ...process.env, HAPPIER_STACK_REPO_DIR: repoDir }, logger: { log() {} } };
  for (let invocation = 0; invocation < 3; invocation++) await smokeSourceRuntimeReload(input);
  assert.equal(await readFile(witness, 'utf8'), 'sqlite', 'three unchanged reloads boot one scratch server');
  server.sourceCapture.inputIdentity = 'changed-input';
  await smokeSourceRuntimeReload(input);
  assert.equal(await readFile(witness, 'utf8'), 'sqlitesqlite');
  server.dbProvider = 'pglite';
  await smokeSourceRuntimeReload(input);
  assert.equal(await readFile(witness, 'utf8'), 'sqlitesqlitepglite');
  server.sourceCapture.inputIdentity = 'failed-input';
  await writeFile(server.entrypoint, 'throw new Error("fixture boot failed");');
  await assert.rejects(smokeSourceRuntimeReload(input), error => {
    assert.match(error.message, /exited before becoming ready/);
    assert.equal(readSourceReloadRefusal(error).serverError, 'Error: fixture boot failed');
    return true;
  });
  await writeFile(server.entrypoint, source);
  await smokeSourceRuntimeReload(input);
  assert.equal(await readFile(witness, 'utf8'), 'sqlitesqlitepglitepglite', 'failure never produces a reusable receipt');

  // A prior successful browser smoke is persisted at the filesystem boundary;
  // invalidation can be proved before acquiring another real browser.
  const receiptPath = join(input.stackBaseDir, 'source-runtime', 'source-reload-smoke.json');
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
  await writeFile(receiptPath, JSON.stringify({ ...receipt, ui: 'first-ui' }));
  const ui = { sourceCapture: { inputIdentity: 'first-ui' }, uiDir: fixture.path('missing-web-payload') };
  await smokeSourceRuntimeReload({ ...input, ui });
  assert.equal(await readFile(witness, 'utf8'), 'sqlitesqlitepglitepglite');
  ui.sourceCapture.inputIdentity = 'changed-ui';
  await assert.rejects(smokeSourceRuntimeReload({ ...input, ui }), { code: 'ENOENT' });
  assert.equal(await readFile(witness, 'utf8'), 'sqlitesqlitepglitepglitepglite', 'changed UI inputs invalidate server smoke too');
});
