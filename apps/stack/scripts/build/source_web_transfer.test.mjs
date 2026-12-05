// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { withSourceBundlePublication, publishSourceBundleCandidate, setBundleReadOnly } from './build_source_runtime.mjs';
import { exportSourceWebUi } from './build_source_web_ui.mjs';
import { beginPendingSourceStart } from '../runtime/shared/pending_source_start.mjs';
import * as transfer from './source_web_transfer.mjs';
import { reuseSourceWebPublicationFromTarget, runRuntimeArchiveCommand } from '../utils/dev_targets/runtime_artifact_transfer.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const key = (repoDir, revision) => `web-rev-${hash(JSON.stringify([repoDir, revision]))}`;

test('cross-host web publication copies real static files, adopts aliases locally, and refuses damaged or foreign revisions', async t => {
  const f = await createTempFixture(t, { prefix: 'source-web-transfer-' });
  const repoDir = f.path('source/repo'), source = f.path('source/stack-state/producer');
  const destinationRepo = f.path('consumer/repo'), destination = f.path('consumer/stack-state/producer');
  for (const repo of [repoDir, destinationRepo]) {
    await mkdir(join(repo, 'apps/ui'), { recursive: true });
    await writeFile(join(repo, 'apps/ui/package.json'), '{}');
  }
  const revision = { revision: 'a'.repeat(40), overlayDigest: null };
  const alias = { revision: 'b'.repeat(40), overlayDigest: null };
  const root = join(dirname(source), 'source-bundles'), outputDir = join(root, 'web-fixture');
  await mkdir(join(outputDir, 'web'), { recursive: true });
  const html = '<html><script src="/app.js"></script></html>', js = 'console.log("export");';
  await writeFile(join(outputDir, 'web/index.html'), html);
  await writeFile(join(outputDir, 'web/app.js'), js);
  const record = { component: 'web', buildOptions: 'producer-options', inputIdentity: 'captured-inputs',
    reuseFingerprint: createHash('sha256').update(revision.revision).update('producer-options').digest('hex'),
    sourceCapture: { ...revision, inputIdentity: 'captured-inputs', capturedAt: new Date().toISOString() },
    uiInputDigest: hash('ui-inputs'), outputDigests: { 'app.js': hash(js), 'index.html': hash(html) } };
  const signal = new AbortController().signal;
  await withSourceBundlePublication({ stackBaseDir: source, outputDir, record, signal }, () =>
    publishSourceBundleCandidate({ bundleRoot: root, candidateKey: key(repoDir, alias.revision), outputDir, record,
      alias: { revision: alias.revision, uiInputDigest: record.uiInputDigest } }));
  const archivePath = f.path('remote.tar');
  assert.equal(await transfer.packSourceWebPublication({ repoDir, stackBaseDir: source, revision: alias, archivePath, signal }), true);
  const localArchive = f.path('download.tar');
  await cp(archivePath, localArchive);
  const sourceTarget = { name: 'nl3', platform: 'posix', repoDir, cliHomeDir: f.path('source') };
  const destinationTarget = { name: 'nl1', platform: 'posix', repoDir: destinationRepo, cliHomeDir: f.path('consumer') };
  let copies = 0;
  // SSH commands and SCP are OS boundaries; keep the archive, filesystem,
  // revision reader, publication, retention and consumer lookup real.
  const relayBoundary = { transferFile: async ({ direction, localPath, remotePath }) => {
    copies++;
    await cp(direction === 'download' ? remotePath : localPath, direction === 'download' ? localPath : remotePath);
  }, runCommand: async (_target, operation, input) => {
    const ok = operation === 'has' ? await transfer.hasSourceWebPublication(input) : operation === 'remove' ? await rm(input.archivePath, { force: true }).then(() => true)
      : await (operation === 'pack' ? transfer.packSourceWebPublication : transfer.importSourceWebPublication)({ ...input, signal });
    return { code: 0, out: `HSTACK_SOURCE_WEB_TRANSFER ${JSON.stringify({ ok })}\n` };
  } };
  const relay = { sourceTarget, destinationTarget, repoDir, producerStackBaseDir: f.path('controller/producer'),
    producerStackName: 'producer', revision: alias, signal };
  assert.equal(await reuseSourceWebPublicationFromTarget(relay, relayBoundary), true);
  assert.equal(copies, 2, 'one download and upload; no local export');
  assert.equal(await reuseSourceWebPublicationFromTarget(relay, relayBoundary), true);
  assert.equal(copies, 2, 'local publication wins before any repeated transfer');
  const pending = await beginPendingSourceStart({ stackBaseDir: destination });
  t.after(() => pending.dispose());
  const consumerOptions = { repoDir: destinationRepo, stackBaseDir: destination, pending, revision: alias,
    reuseOnly: true, env: { ...process.env, HAPPIER_STACK_STACK: 'producer', HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK: 'producer' } };
  assert.ok(await exportSourceWebUi(consumerOptions), 'retain the active publication before publishing another revision');

  await assert.rejects(reuseSourceWebPublicationFromTarget({ ...relay, destinationTarget: null }, {
    ...relayBoundary, transferFile: async () => { throw Object.assign(new Error('transport unavailable'), { code: 'ECONNRESET' }); },
  }), error => error.code === 'source_web_transfer_failed', 'an existing remote export must not trigger a duplicate build on transfer failure');
  await assert.rejects(reuseSourceWebPublicationFromTarget({ ...relay, destinationTarget: null }, {
    ...relayBoundary, runCommand: async () => ({ code: 255, out: '' }),
  }), error => error.code === 'source_web_transfer_failed', 'an unreachable publisher is not proof that no export exists');
  assert.equal(await reuseSourceWebPublicationFromTarget({ ...relay, revision: { revision: 'c'.repeat(40) } }, relayBoundary), false);
  assert.equal(copies, 2, 'missing revision transfers no payload');
  let builds = 0;
  const absentRevision = { revision: 'c'.repeat(40), overlayDigest: null };
  const buildOnSource = async () => {
    builds++;
    await setBundleReadOnly(outputDir, false);
    // Fake the Expo compiler boundary by publishing its finished static result.
    // Indexing, archive transport and destination verification stay real.
    await withSourceBundlePublication({ stackBaseDir: source, outputDir, record, signal }, () =>
      publishSourceBundleCandidate({ bundleRoot: root, candidateKey: key(repoDir, absentRevision.revision), outputDir, record,
        alias: { revision: absentRevision.revision, uiInputDigest: record.uiInputDigest } }));
  };
  const buildRequest = { ...relay, revision: absentRevision, buildOnSource };
  assert.equal(await reuseSourceWebPublicationFromTarget(buildRequest, relayBoundary), true);
  assert.equal(await reuseSourceWebPublicationFromTarget(buildRequest, relayBoundary), true);
  assert.equal(builds, 1, 'a miss builds once on the source host and later requests reuse it');
  assert.equal(copies, 4, 'the built publication transfers once');

  await setBundleReadOnly(outputDir, false);
  await rm(f.path('source'), { recursive: true, force: true });
  const built = await exportSourceWebUi(consumerOptions);
  assert.equal(await readFile(join(built.uiDir, 'app.js'), 'utf8'), js);
  assert.equal(built.sourceCapture.revision, revision.revision);
  const empty = f.path('empty/stacks/producer');
  assert.equal(await transfer.packSourceWebPublication({ repoDir: destinationRepo, stackBaseDir: destination,
    revision: { revision: 'd'.repeat(40) }, archivePath: f.path('missing.tar'), signal }), false);
  assert.equal(await transfer.importSourceWebPublication({ repoDir: destinationRepo, stackBaseDir: empty,
    revision: { revision: 'c'.repeat(40) }, archivePath: localArchive, signal }), false, 'alias archive must not satisfy another revision');
  assert.equal(await transfer.importSourceWebPublication({ repoDir: destinationRepo, stackBaseDir: empty,
    revision: { ...alias, overlayDigest: hash('overlay') }, archivePath: localArchive, signal }), false);
  const unpacked = f.path('unpacked');
  await mkdir(unpacked);
  await runRuntimeArchiveCommand(['-xf', localArchive, '-C', unpacked]);
  await setBundleReadOnly(unpacked, false);
  await writeFile(join(unpacked, 'web/app.js'), 'damaged');
  const damaged = f.path('damaged.tar');
  await runRuntimeArchiveCommand(['-cf', damaged, '-C', unpacked, 'candidate.json', 'source-bundle.json', 'web']);
  assert.equal(await transfer.importSourceWebPublication({ repoDir: destinationRepo, stackBaseDir: empty,
    revision: alias, archivePath: damaged, signal }), false);
  assert.deepEqual((await readdir(join(dirname(empty), 'source-bundles'))).filter(name => name.startsWith('candidate-')), []);
});
