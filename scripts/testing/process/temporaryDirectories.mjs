import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, URL as NodeURL } from 'node:url';
import { reclaimScratchBeforeAllocation } from '../../../apps/stack/scripts/utils/dev_targets/registered_scratch.mjs';
import { removeOwnedDirectorySync } from '../../../apps/stack/scripts/utils/fs/fs.mjs';

const roots = new Set();
const inheritedRoots = String(process.env.HAPPIER_TEST_TEMP_ROOTS ?? '').split('\n').filter(Boolean);
// Keep Node script paths out of Vite's browser-asset new URL() transformation in jsdom suites.
const nativeIdentity = fileURLToPath(new NodeURL('../../../apps/stack/scripts/utils/proc/native_process_identity.sh', import.meta.url));
const custody = fileURLToPath(new NodeURL('../../../apps/stack/scripts/utils/dev_targets/remote_execution_custody.sh', import.meta.url));
let owner;
// A run's top-level producer (one that inherited no binding) owns reclaiming
// roots abandoned by earlier runs: pool workers end by signal, so their exit
// cleanup never runs, and roots retained for a live descendant outlive it.
const reapParents = new Set();

function publishRoots() {
  const owned = [...roots].map(fixture => fixture.root).filter(root => !/[\r\n]/.test(root));
  const bindings = [...new Set([...inheritedRoots, ...owned])];
  if (bindings.length) process.env.HAPPIER_TEST_TEMP_ROOTS = bindings.join('\n');
  else delete process.env.HAPPIER_TEST_TEMP_ROOTS;
}

function cleanupFixtures(fixtures) {
  let retained = new Set();
  if (process.platform === 'linux' && fixtures.length) {
    const removing = new Set(fixtures.map(fixture => fixture.root));
    // The probe itself must not inherit the roots it is checking: it is an
    // observer, not a root consumer. Other descendants retain their binding.
    const probeRoots = String(process.env.HAPPIER_TEST_TEMP_ROOTS ?? '').split('\n').filter(root => root && !removing.has(root));
    const users = spawnSync('/bin/bash', [custody, 'test-temp-users', fixtures[0].root, 'test-temp-cleanup'], {
      env: { ...process.env, HAPPIER_TEST_TEMP_ROOTS: probeRoots.join('\n') },
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    });
    // Unknown observation retains all roots. Batch exit cleanup observes once,
    // even when a failed teardown left several fixtures registered.
    if (users.status !== 0) return;
    retained = new Set(users.stdout.split('\n'));
  }
  for (const fixture of fixtures) {
    if (retained.has(fixture.root)) continue;
    removeOwnedDirectorySync(fixture.root);
    roots.delete(fixture);
  }
  publishRoots();
  if (!roots.size) process.off('exit', cleanupOnExit);
}

function ownerMarker() {
  if (owner !== undefined) return owner;
  owner = null;
  if (process.platform !== 'linux') return owner;
  // The same kernel identity owner is used by native admission and custody;
  // test tooling must not introduce another /proc start-token parser.
  const identity = spawnSync('/bin/bash', ['-c',
    '. "$1"; heavyweight_read_process_token "$2"; print_native_temp_owner "$2" "$heavyweight_process_token_value" "$heavyweight_process_group"',
    'test-temp-owner', nativeIdentity, String(process.pid)], { encoding: 'utf8' });
  if (identity.status === 0) owner = identity.stdout;
  return owner;
}

function reapAbandonedRoots() {
  for (const parent of reapParents) {
    // The custody owner decides abandonment (creator gone, group gone, no
    // binding user). The reaper is an observer and must not hold any binding.
    const env = { ...process.env, TMPDIR: parent };
    delete env.HAPPIER_TEST_TEMP_ROOTS;
    const result = spawnSync('/bin/bash', [custody, 'reap-test-temp-roots', '-', '-'], { env, encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'] });
    const reclaimed = String(result.stderr ?? '').split('\n').filter(line => line.startsWith('[preferred-execution] removing abandoned test temporary root ')).length;
    if (result.status !== 0) process.stderr.write(`[test-temp] abandoned-root reclamation failed in ${parent} (status ${result.status ?? result.signal})\n${result.stderr ?? ''}`);
    else if (reclaimed) process.stderr.write(`[test-temp] reclaimed ${reclaimed} abandoned test temporary root(s) in ${parent}\n`);
  }
}

function cleanupOnExit() {
  try { cleanupFixtures([...roots]); }
  catch (error) {
    process.stderr.write(`[test-temp] cleanup failed: ${String(error)}\n`);
    process.exitCode = 1;
  }
}

export function createTestTempDirectory(prefix, parentDirectory = tmpdir()) {
  if (!inheritedRoots.length) reclaimScratchBeforeAllocation(parentDirectory);
  const root = mkdtempSync(join(parentDirectory, prefix));
  const fixture = {
    root,
    cleanup() {
      cleanupFixtures([fixture]);
    },
  };
  if (!roots.size) process.once('exit', cleanupOnExit);
  roots.add(fixture);
  // The launcher of a direct test reclaims abandoned roots beside the test, one pass at a time.
  if (process.platform === 'linux' && !process.env.HAPPIER_TEST_PROCESS_SCOPE && !inheritedRoots.length && !reapParents.has(parentDirectory)) {
    if (!reapParents.size) process.once('exit', reapAbandonedRoots);
    reapParents.add(parentDirectory);
  }
  // A root's creator has a kernel identity; detached children inherit this
  // explicit binding even after that creator and its process group are gone.
  // Line breaks cannot be represented in the binding, so do not grant orphan
  // reclamation authority for such an unusual parent/prefix.
  publishRoots();
  const marker = /[\r\n]/.test(root) ? null : ownerMarker();
  if (marker) writeFileSync(join(root, '.happier-test-temp-owner'), marker, { flag: 'wx', mode: 0o600 });
  return fixture;
}
