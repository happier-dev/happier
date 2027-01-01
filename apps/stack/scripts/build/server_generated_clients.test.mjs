import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { prepareExactServerClients, readStaleServerGeneratedClients, serverGeneratedClientPaths } from './server_generated_clients.mjs';

test('workspace build tooling loads in an MIT checkout without the FSL workspaces', () => {
  // The MIT artifact jobs move these workspaces away before they build packages.
  const result = spawnSync(process.execPath, [...process.execArgv.filter(arg => !arg.startsWith('--test')), '--input-type=module', '--eval', `
    import { registerHooks } from 'node:module';
    import { FSL_WORKSPACES } from '${new URL('../../../../scripts/testing/migrations/lib/fslWorkspaces.mjs', import.meta.url)}';
    registerHooks({ resolve(specifier, context, next) {
      const resolved = next(specifier, context);
      if (FSL_WORKSPACES.some(({ directory }) => resolved.url.includes('/' + directory + '/'))) {
        throw new Error('FSL workspace imported: ' + resolved.url);
      }
      return resolved;
    } });
    await import('${new URL('../../../../scripts/workspaces/ensureWorkspacePackagesBuilt.mjs', import.meta.url)}');
  `], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('a tree cannot reuse clients across schema sync changes or a replacement toolchain publication', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hstack-schema-inputs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const candidate = async (installIdentity = 'first') =>
    (await serverGeneratedClientPaths({ dir: root, root, installDir: root, installIdentity })).cached;
  for (const path of ['scripts/schemaSync.ts', 'sources/app/kv/userKvKeyStorage.ts', 'sources/storage/enums.generated.ts']) {
    await t.test(path, async () => {
      const before = await candidate();
      const input = join(root, 'apps/server', path);
      await mkdir(dirname(input), { recursive: true });
      await writeFile(input, 'edited');
      assert.notEqual(await candidate(), before);
    });
  }
  assert.notEqual(await candidate('replacement'), await candidate(), 'same install path, new dependency publication');
});

for (const scope of ['command', 'worker']) test(`a failed ${scope} copy neither refuses RED nor seeds GREEN with partial files`, {
  skip: process.platform !== 'linux' ? 'Linux exact worker scratch' : false,
}, async t => {
  // The Linux Unix-domain socket path limit applies before any copy can run.
  const root = await mkdtemp('/tmp/hstack-seed-');
  t.after(() => rm(root, { recursive: true, force: true }));
  const run = (phase, generate) => prepareExactServerClients({
    root, dir: join(root, phase), installIdentity: 'shared', retain: phase === 'RED',
    workerRoot: scope === 'worker' ? join(root, 'worker') : undefined,
  }, generate);
  const output = phase => join(root, phase, 'apps/server/generated');
  // A socket makes the real recursive filesystem copy fail after creating its destination.
  const socket = createServer();
  try {
    await run('RED', async () => {
      await mkdir(output('RED'), { recursive: true });
      socket.listen(join(output('RED'), 'uncopyable'));
      await once(socket, 'listening');
    });
  } finally { socket.close(); }
  await mkdir(dirname(output('GREEN')), { recursive: true });
  const failure = Object.assign(new Error('provider failed'), { code: 'GENERATOR_FAILED' });
  await assert.rejects(run('GREEN', async () => {
    assert.equal(existsSync(output('GREEN')), false);
    throw failure;
  }), error => error === failure);
});

test('schema reuse follows the server layout for owned and borrowed installations', async t => {
  const root = await mkdtemp(join(tmpdir(), 'happier-client-layout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const installed = join(root, 'installation/apps/server/node_modules/@prisma/client');
  await mkdir(installed, { recursive: true });
  await writeFile(join(installed, 'package.json'), JSON.stringify({ name: '@prisma/client' }));
  const source = Buffer.from('model Machine { id String @id }');
  const stamp = Buffer.from(createHash('sha256').update(source).digest('hex'));
  for (const [name, client] of [['installation', 'apps/server/node_modules/.prisma/client'],
    ['capture', 'apps/server/generated/default-client']]) {
    const repoDir = join(root, name);
    if (name === 'capture') {
      await mkdir(join(repoDir, 'apps/server/node_modules/@prisma'), { recursive: true });
      await symlink(installed, join(repoDir, 'apps/server/node_modules/@prisma/client'), process.platform === 'win32' ? 'junction' : 'dir');
    }
    const readSchema = path => path === 'apps/server/prisma/schema.prisma' ? source : null;
    const readStamp = path => path === `${client}/.happier-source-schema.sha256` ? stamp : null;
    assert.deepEqual(readStaleServerGeneratedClients({ repoDir, readSchema, readStamp }), [], name);
    assert.deepEqual(readStaleServerGeneratedClients({ repoDir, readSchema, readStamp: () => null }), [client], `${name}: missing stamp refuses reuse`);
    assert.deepEqual(readStaleServerGeneratedClients({ repoDir, readSchema, readStamp: () => Buffer.from('another schema') }), [client], `${name}: foreign schema refuses reuse`);
  }
});
