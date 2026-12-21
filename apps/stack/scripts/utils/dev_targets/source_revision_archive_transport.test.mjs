// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { readdir, stat, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { createHappierTempDir, getHappierTempDirOwnerPath, getHappierTempRoot } from '../../../../../packages/cli-common/tempDirOwnership.mjs';
import { CONTROLLER_DISK_FLOOR_BYTES } from '../../../../../scripts/workspaces/commitGateDiskFloor.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { createSourceRevisionArchiveRequests, respondToSourceRevisionArchiveRequest } from './source_revision_archive_transport.mjs';

async function archiveFixture(t, availableBytes) {
  const repo = await createTempFixture(t);
  const scratch = await createTempFixture(t);
  for (const key of ['TMPDIR', 'TMP', 'TEMP']) {
    const original = process.env[key];
    process.env[key] = scratch.root;
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
  const { spawnSync } = childProcess;
  const reader = t.mock.method(childProcess, 'spawnSync', (command, args, options) => {
    if (command !== 'df' || args.at(-1) !== scratch.root) return spawnSync(command, args, options);
    return { status: 0, stdout: `fixture 1000000000 0 ${availableBytes / 1024} 0% ${scratch.root}\n` };
  });
  syncBuiltinESMExports();
  t.after(() => { reader.mock.restore(); syncBuiltinESMExports(); });
  const git = (...args) => execFileSync('git', ['-C', repo.root, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.test', ...args]);
  git('init', '--quiet');
  await writeFile(repo.path('source.txt'), 'exact revision\n');
  git('add', 'source.txt');
  git('commit', '--quiet', '-m', 'revision');
  const revision = git('rev-parse', 'HEAD').toString().trim();
  return { repoDir: repo.root, scratch: scratch.root, revision };
}

function openArchivePipe(t, { repoDir, transferFile, signal }) {
  const pipe = new PassThrough();
  const control = createInterface({ input: pipe });
  t.after(() => { control.close(); pipe.destroy(); });
  let response;
  const request = createSourceRevisionArchiveRequests({ control, output: { write(line) {
    response = respondToSourceRevisionArchiveRequest({ stream: 'stdout', line, repoDir, transferFile, signal,
      control: pipe });
    assert.ok(response);
  } } });
  return { pipe, request: revision => request({ revision, path: '/worker/revision.tar.gz' }), response: () => response };
}

async function assertArchiveScratchEmpty(scratch) {
  const namespace = getHappierTempRoot(scratch);
  assert.deepEqual((await readdir(scratch)).filter(name => name !== basename(namespace)), []);
  const entries = await readdir(namespace).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  assert.deepEqual(entries, []);
}

test('controller archive is refused below the floor and the requester receives the typed reason', async t => {
  const availableBytes = Math.floor(CONTROLLER_DISK_FLOOR_BYTES / 1024) * 1024;
  const { repoDir, scratch, revision } = await archiveFixture(t, availableBytes);
  let uploaded = false;
  const { request } = openArchivePipe(t, { repoDir, transferFile() { uploaded = true; } });
  await assert.rejects(request(revision), { code: 'COMMIT_GATE_DISK_LOW', availableBytes, floorBytes: CONTROLLER_DISK_FLOOR_BYTES });
  assert.equal(uploaded, false);
  assert.deepEqual(await readdir(scratch), []);
});

test('an admitted controller revision archive exists during upload and is removed before the reply', async t => {
  const { repoDir, scratch, revision } = await archiveFixture(t, Math.ceil(CONTROLLER_DISK_FLOOR_BYTES / 1024) * 1024);
  let archivePath;
  const { request } = openArchivePipe(t, { repoDir, async transferFile({ localPath }) {
    archivePath = localPath;
    assert.match(execFileSync('tar', ['-tzf', localPath], { encoding: 'utf8' }), /^source\.txt$/m);
  } });
  await request(revision);
  await assert.rejects(stat(dirname(archivePath)), { code: 'ENOENT' });
  await assertArchiveScratchEmpty(scratch);
});

test('a controller archive allocation reclaims interrupted scratch and preserves live archive custody', {
  skip: process.platform === 'win32',
}, async t => {
  const { repoDir, scratch, revision } = await archiveFixture(t, Math.ceil(CONTROLLER_DISK_FLOOR_BYTES / 1024) * 1024);
  const purpose = 'hstack-source-revision-archive';
  const live = createHappierTempDir({ root: scratch, purpose, lifetime: 'process' });
  const tempOwner = new URL('../../../../../packages/cli-common/tempDirOwnership.mjs', import.meta.url);
  const interrupted = childProcess.spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { createHappierTempDir } from ${JSON.stringify(tempOwner.href)};
    const directory = createHappierTempDir({ root: process.argv[1], purpose: process.argv[2], lifetime: 'process' });
    writeFileSync(join(directory, 'revision.tar.gz.tmp'), 'interrupted archive');
    writeFileSync(1, directory);
    process.kill(process.pid, 'SIGKILL');
  `, scratch, purpose], { encoding: 'utf8' });
  assert.equal(interrupted.signal, 'SIGKILL', interrupted.stderr);
  const abandoned = interrupted.stdout;
  assert.ok((await stat(join(abandoned, 'revision.tar.gz.tmp'))).isFile());

  const { request } = openArchivePipe(t, { repoDir, async transferFile({ localPath }) {
    assert.ok((await stat(localPath)).isFile());
    assert.ok((await stat(live)).isDirectory());
    await assert.rejects(stat(abandoned), { code: 'ENOENT' });
    await assert.rejects(stat(getHappierTempDirOwnerPath(abandoned)), { code: 'ENOENT' });
  } });
  await request(revision);
});

test('a Git archive write failure removes the controller archive directory before the reply', async t => {
  const { repoDir, scratch } = await archiveFixture(t, Math.ceil(CONTROLLER_DISK_FLOOR_BYTES / 1024) * 1024);
  const { request } = openArchivePipe(t, { repoDir, transferFile() { assert.fail('upload after Git archive failure'); } });
  await assert.rejects(request('0'.repeat(40)), /git .* archive --format=tar\.gz/);
  await assertArchiveScratchEmpty(scratch);
});

test('closing the controller pipe aborts a pending upload and retires its archive', async t => {
  const { repoDir, scratch, revision } = await archiveFixture(t, Math.ceil(CONTROLLER_DISK_FLOOR_BYTES / 1024) * 1024);
  const started = Promise.withResolvers();
  const { pipe, request, response } = openArchivePipe(t, { repoDir, async transferFile({ localPath, signal }) {
    started.resolve({ localPath, signal });
    if (signal) await once(signal, 'abort');
  } });
  const outcome = assert.rejects(request(revision), /control pipe closed/);
  const { localPath, signal } = await started.promise;
  assert.ok((await stat(localPath)).size > 0);
  pipe.end();
  await outcome;
  await response();
  assert.equal(signal?.aborted, true);
  await assertArchiveScratchEmpty(scratch);
});

test('an aborted reload retires the controller archive before its failure reply', async t => {
  const { repoDir, scratch, revision } = await archiveFixture(t, Math.ceil(CONTROLLER_DISK_FLOOR_BYTES / 1024) * 1024);
  const cancellation = new AbortController();
  const started = Promise.withResolvers();
  const { request } = openArchivePipe(t, { repoDir, signal: cancellation.signal, async transferFile({ signal }) {
    started.resolve();
    await once(signal, 'abort');
    signal.throwIfAborted();
  } });
  const outcome = assert.rejects(request(revision), /reload cancelled/);
  await started.promise;
  cancellation.abort(new Error('reload cancelled'));
  await outcome;
  await assertArchiveScratchEmpty(scratch);
});

test('a revision request after control pipe closure rejects without emitting a request', async () => {
  const pipe = new PassThrough();
  const control = createInterface({ input: pipe });
  const request = createSourceRevisionArchiveRequests({ control, output: { write() { assert.fail('request emitted after pipe closure'); } } });
  control.close();
  pipe.destroy();
  await assert.rejects(request({ revision: 'revision', path: '/worker/archive' }), /control pipe closed/);
});
