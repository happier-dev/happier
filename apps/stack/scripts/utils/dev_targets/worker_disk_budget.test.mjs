// @happier-test-preparation source-condition
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, utimes, access, symlink, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import childProcess, { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createHappierTempDir, getHappierTempDirOwnerPath } from '@happier-dev/cli-common/tempDirs';
import { inspectWorkerDiskBudget, maintainWorkerDisk } from './worker_disk_budget.mjs';

const requiredAdditionalBytes = 2_352_234_496;

test('CommonJS can load the worker disk budget without running its CLI', () => {
  const owner = fileURLToPath(new URL('./worker_disk_budget.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [
    '--input-type=commonjs', '--eval', 'require(process.argv[2])', 'import-only', owner,
  ], { encoding: 'utf8' });

  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
});

test('workspace publication protects separate capture and shared output devices only when used', async () => {
  for (const full of ['/capture', '/cache']) {
    const options = { commandClass: 'package-dist', repoDir: '/checkout', minimumFreeBytes: 100,
      observeFilesystem: path => ({ device: path, availableBytes: path === full ? 99 : 100 }) };
    const budget = await inspectWorkerDiskBudget({ ...options, additionalWriteRoots: ['/capture', '/cache'] });
    assert.equal(budget.admitted, false, full);
    assert.equal(budget.code, 'WORKER_DISK_FLOOR_NOT_MET');
    assert.equal((await inspectWorkerDiskBudget(options)).admitted, true, 'checkout-only publication fits');
  }
});

test('disk admission applies the configured host floor in addition to class demand', async () => {
  const totalBytes = 100_000_000_000;
  const minimumFreeBytes = 25_000_000_000;
  let availableBytes = minimumFreeBytes - 1;
  const options = { repoDir: '/fixture', commandClass: 'package-dist', minimumFreeBytes, requiredAdditionalBytes,
    observeFilesystem: () => ({ device: 'fixture', totalBytes, availableBytes }) };
  const below = await inspectWorkerDiskBudget(options);
  assert.equal(below.admitted, false);
  assert.equal(below.code, 'WORKER_DISK_FLOOR_NOT_MET');
  assert.equal(below.minimumFreeBytes, minimumFreeBytes);
  assert.equal(below.filesystems[0].availableBytes, availableBytes);
  assert.match(below.reason, /25000000000/);
  availableBytes = minimumFreeBytes + requiredAdditionalBytes - 1;
  assert.equal((await inspectWorkerDiskBudget(options)).admitted, false);
  availableBytes++;
  assert.equal((await inspectWorkerDiskBudget(options)).admitted, true);
});

test('a WSL2 guest admits against the Windows drive that holds its virtual disk', { skip: process.platform !== 'linux' }, async t => {
  // windows2-linux 2026-12-13: the guest root had 681 GB free while C:\\,
  // which holds the growing vhdx, had 16.7 GB. Only the OS mount table and
  // df boundaries are modelled; the guest filesystem observation stays real.
  const { root } = await createTempFixture(t, { prefix: 'hstack-wsl-host-disk-' });
  const hostAvailableKiB = 16_695_400;
  const readFileSync = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (path, ...args) => path === '/proc/self/mounts'
    // The real windows2-linux line, 2026-12-13, with its octal-escaped device.
    ? '/dev/sdd / ext4 rw,relatime 0 0\ndrivers /usr/lib/wsl/drivers 9p ro,nosuid,nodev,noatime,aname=drivers;fmask=222;dmask=222,cache=0x5,access=client,msize=65536,trans=fd,rfd=8,wfd=8 0 0\n'
      + 'C:\\134 /mnt/c 9p rw,noatime,aname=drvfs;path=C:\\;uid=1000;gid=1000;symlinkroot=/mnt/,cache=0x5,access=client,msize=65536,trans=fd,rfd=6,wfd=6 0 0\n'
      + 'E:\\ /mnt/e 9p rw,noatime,aname=drvfs;path=E:\\;uid=1000;gid=1000 0 0\n'
    : readFileSync(path, ...args));
  const original = childProcess.spawnSync;
  // A removable or network drive that cannot be read must not fail the host.
  t.mock.method(childProcess, 'spawnSync', (command, args, options) => command === 'df' && args.at(-1) === '/mnt/c'
    ? { status: 0, stdout: `Filesystem 1024-blocks Used Available Capacity Mounted on\nC:\\ 997872636 981177236 ${hostAvailableKiB} 99% /mnt/c\n`, stderr: '' }
    : command === 'df' && args.at(-1) === '/mnt/e' ? { status: 1, stdout: '', stderr: 'df: /mnt/e: Input/output error\n' }
      : original(command, args, options));
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const result = await inspectWorkerDiskBudget({ repoDir: root, commandClass: 'package-dist', minimumFreeBytes: 20_000_000_000 });
  assert.equal(result.admitted, false);
  assert.equal(result.code, 'WORKER_DISK_FLOOR_NOT_MET');
  assert.equal(result.filesystems[0].availableBytes, hostAvailableKiB * 1024);
  assert.equal(result.filesystems[0].hostFilesystem, '/mnt/c');
});

test('read-only disk checks refuse exhausted filesystems without running reclamation', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-disk-placement-' });
  const bin = join(root, 'bin');
  await mkdir(bin);
  const reads = join(root, 'reads');
  const owner = fileURLToPath(new URL('./worker_disk_budget.mjs', import.meta.url));
  const requiredKiB = Math.ceil(requiredAdditionalBytes / 1024);
  for (const free of [0, 1, requiredKiB - 1, requiredKiB]) {
    await writeFile(reads, '');
    await writeFile(join(bin, 'df'), `#!/bin/sh\nprintf '%s\\n' "$2" >> "$DISK_READS"\nprintf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\nfixture 4000000 999999 ${free} 100%% /\\n'\n`, { mode: 0o700 });
    const result = spawnSync(process.execPath, [owner, '--check', '--class=package-dist', `--required-additional-bytes=${requiredAdditionalBytes}`,
      `--repo=${root}`, `--cache=${root}`, '--minimum-free-bytes=0'], {
      encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DISK_READS: reads },
    });
    assert.equal(result.status, free >= requiredKiB ? 0 : 76, result.stderr);
    assert.equal(JSON.parse(result.stdout).admitted, free >= requiredKiB);
    if (free >= requiredKiB) {
      assert.equal(result.stderr, '');
    } else {
      assert.match(result.stderr, new RegExp(
        `^HSTACK_WORKER_DISK_REFUSED filesystem=/ freeBytes=${free * 1024} floorBytes=0 requiredAdditionalBytes=${requiredAdditionalBytes}$`, 'm'));
    }
    // WSL also probes the Windows volume that holds its virtual disk.
    const probes = (await readFile(reads, 'utf8')).trim().split('\n');
    assert.ok(probes.includes(root));
    assert.equal(probes.length, new Set(probes).size, 'one observation per filesystem, no reclamation');
  }
});

test('a read-only multi-filesystem disk check reports only the failing filesystem', { skip: process.platform !== 'linux' }, async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-disk-placement-' });
  const cache = '/dev/shm';
  if (!fs.existsSync(cache) || fs.statSync(cache).dev === fs.statSync(root).dev) {
    t.skip('requires separate temporary and shared-memory filesystems');
    return;
  }
  const bin = join(root, 'bin');
  await mkdir(bin);
  await writeFile(join(bin, 'df'), `#!/bin/sh
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\n'
case "$2" in
  /dev/shm) printf 'cache 1000000 1000000 0 100%% /fixture-cache\n' ;;
  *) printf 'repo 1000000 100000 900000 10%% /fixture-repo\n' ;;
esac
`, { mode: 0o700 });
  const owner = fileURLToPath(new URL('./worker_disk_budget.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [owner, '--check', '--class=dependency-install',
    `--repo=${root}`, `--cache=${cache}`, '--minimum-free-bytes=1024'], {
    encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  assert.equal(result.status, 76);
  assert.deepEqual(JSON.parse(result.stdout).filesystems.map(fs => fs.filesystem), ['/fixture-repo', '/fixture-cache']);
  assert.match(result.stderr, /^HSTACK_WORKER_DISK_REFUSED filesystem=\/fixture-cache /m);
  assert.doesNotMatch(result.stderr, /filesystem=\/fixture-repo /);
});

test('maintenance reclaims expired target scratch siblings while retaining live and fresh roots', { skip: process.platform !== 'linux' }, async t => {
  {
    for (const nestedScratch of [false, true]) {
      await t.test(`maintenance with ${nestedScratch ? 'private' : 'explicit'} scratch`, async t => {
        const { root } = await createTempFixture(t, { prefix: 'hstack-target-retention-' });
        const repoDir = join(root, 'repo'), cacheBaseDir = join(root, 'cli/cache');
        const targetScratch = join(root, 'cli/tmp'), procRoot = join(root, 'proc');
        const scratchRoot = nestedScratch ? join(targetScratch, 'hstack-current') : join(root, 'explicit');
        await mkdir(repoDir);
        await mkdir(cacheBaseDir, { recursive: true });
        await mkdir(scratchRoot, { recursive: true });
        await mkdir(join(procRoot, '42/fd'), { recursive: true });
        const stale = Array.from({ length: 4 }, (_, index) => join(targetScratch, `hstack-completed-${index}`));
        const held = join(targetScratch, 'hstack-held'), fresh = join(targetScratch, 'hstack-fresh');
        const unknown = join(targetScratch, 'unrelated-data');
        const old = new Date(Date.now() - 48 * 3600000);
        for (const path of [...stale, held, fresh, unknown]) {
          await mkdir(path, { recursive: true });
          await writeFile(join(path, 'payload'), 'scratch allocation');
          await utimes(join(path, 'payload'), old, old);
          await utimes(path, old, old);
        }
        await utimes(join(fresh, 'payload'), new Date(), new Date());
        await writeFile(join(procRoot, '42/status'), `State:\tS\nUid:\t${Array(4).fill(process.getuid()).join('\t')}\n`);
        await writeFile(join(procRoot, '42/maps'), '');
        await writeFile(join(procRoot, '42/environ'), '');
        await writeFile(join(procRoot, '42/cmdline'), '');
        await symlink(held, join(procRoot, '42/cwd'));
        const result = await maintainWorkerDisk({ repoDir, cacheBaseDir, scratchRoot, procRoot,
          commandClass: 'runtime-build', observeFilesystem: () => ({ device: 'fixture', availableBytes: 1e9, totalBytes: 2e9 }) });
        assert.equal(result.reclamation.at(-1).reclaimedRoots, stale.length, 'all expired unheld target siblings are reclaimed');
        assert.ok(result.reclaimedBytes > 0);
        for (const path of stale) await assert.rejects(access(path), { code: 'ENOENT' });
        for (const path of [held, fresh, unknown, scratchRoot]) await access(path);
        assert.equal(result.reclamation.at(-1).observationUnavailable, null);
      });
    }
  }
});

test('disk maintenance sweeps nominated system scratch once and preserves fresh or unrelated data', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-system-scratch-' });
  const repoDir = join(root, 'repo'), cacheBaseDir = join(root, 'cli/cache');
  const scratchRoot = join(root, 'tmp'), systemScratch = join(root, 'var-tmp'), procRoot = join(root, 'proc');
  await Promise.all([repoDir, cacheBaseDir, scratchRoot, systemScratch, procRoot].map(path => mkdir(path, { recursive: true })));
  const stale = join(systemScratch, 'happier-source-runtime-old');
  const fresh = join(systemScratch, 'happier-source-runtime-fresh');
  const unrelated = join(systemScratch, 'other-data');
  const old = new Date(Date.now() - 48 * 3600000);
  for (const path of [stale, unrelated]) {
    await mkdir(path);
    await writeFile(join(path, 'payload'), Buffer.alloc(8192));
    await utimes(join(path, 'payload'), old, old);
    await utimes(path, old, old);
  }
  await mkdir(fresh);
  const result = await maintainWorkerDisk({ repoDir, cacheBaseDir, scratchRoot, procRoot,
    additionalScratchRoots: [systemScratch, systemScratch], commandClass: 'package-dist',
    observeFilesystem: () => ({ device: 'fixture', availableBytes: 1e9, totalBytes: 2e9 }) });
  assert.equal(result.reclamation.at(-1).reclaimedRoots, 1);
  assert.ok(result.reclaimedBytes >= 8192);
  await assert.rejects(access(stale), { code: 'ENOENT' });
  await access(fresh);
  await access(unrelated);
});

test('disk maintenance retires unused legacy runtime generations and incoming roots through canonical custody', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-disk-budget-' });
  const repoDir = join(root, 'repo'), cacheBaseDir = join(root, 'cli/cache');
  const retiredStage = join(root, 'cli/runtime-build/old/linux-x64');
  const scratchRoot = join(root, 'scratch'), procRoot = join(root, 'proc');
  await mkdir(repoDir);
  await writeFile(join(repoDir, 'yarn.lock'), '# yarn lockfile v1\nfixture:\n  resolved "https://example/current.tgz#hash"\n');
  await mkdir(join(cacheBaseDir, 'yarn/v6'), { recursive: true });
  await mkdir(join(retiredStage, 'repo'), { recursive: true });
  await writeFile(join(retiredStage, 'source-files.json'), '[]');
  await mkdir(scratchRoot);
  await mkdir(procRoot);
  const incoming = join(root, 'cli/runtime-build/old/.incoming-happier-runtime-build-abandoned');
  const unknown = join(root, 'cli/runtime-build/old/unrelated');
  await mkdir(incoming);
  await mkdir(unknown);
  const old = new Date(Date.now() - 48 * 3600000);
  await utimes(join(retiredStage, 'repo'), old, old);
  await utimes(join(retiredStage, 'source-files.json'), old, old);
  await utimes(retiredStage, old, old);
  await utimes(incoming, old, old);
  await utimes(unknown, old, old);
  const obsolete = join(cacheBaseDir, 'yarn/v6/npm-obsolete/node_modules/obsolete');
  await mkdir(obsolete, { recursive: true });
  await writeFile(join(obsolete, '.yarn-metadata.json'), JSON.stringify({ remote: { resolved: 'https://example/obsolete.tgz#hash' } }));
  await mkdir(join(scratchRoot, 'happier-runtime-build-old'));
  await utimes(join(scratchRoot, 'happier-runtime-build-old'), old, old);
  const result = await maintainWorkerDisk({ repoDir, cacheBaseDir, scratchRoot, procRoot, commandClass: 'runtime-build',
    observeFilesystem: () => ({ device: 'fixture', availableBytes: 0, totalBytes: 1e9 }) });
  assert.equal(result.admitted, false);
  assert.deepEqual(result.reclamation.map(step => step.kind), ['runtime-build', 'scratch']);
  await assert.rejects(access(retiredStage), { code: 'ENOENT' });
  await assert.rejects(access(incoming), { code: 'ENOENT' });
  await access(unknown);
  await access(obsolete); // Package-manager cache retention is not this owner's authority.
  await assert.rejects(access(join(scratchRoot, 'happier-runtime-build-old')), { code: 'ENOENT' });
  assert.equal(result.reason, 'worker write filesystem exhausted');
});

test('roomy-worker maintenance preserves held, fresh and unknown runtime-build children', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-runtime-retention-' });
  const repoDir = join(root, 'repo'), cacheBaseDir = join(root, 'cli/cache');
  const parent = join(root, 'cli/runtime-build/stack'), procRoot = join(root, 'proc');
  await mkdir(repoDir);
  await mkdir(join(cacheBaseDir, 'yarn/v6'), { recursive: true });
  await mkdir(join(procRoot, '42/fd'), { recursive: true });
  await writeFile(join(procRoot, '42/status'), `State:\tS\nUid:\t${Array(4).fill(process.getuid()).join('\t')}\n`);
  await writeFile(join(procRoot, '42/environ'), '');
  await writeFile(join(procRoot, '42/cmdline'), '');
  await writeFile(join(procRoot, '42/maps'), '');
  const old = new Date(Date.now() - 48 * 3600000);
  for (const name of ['linux-x64', 'darwin-arm64', 'store', '.incoming-happier-runtime-build-old', 'unrelated']) {
    await mkdir(join(parent, name), { recursive: true });
    await utimes(join(parent, name), old, old);
  }
  await writeFile(join(parent, 'store/fresh-artifact'), 'recently built');
  await symlink(join(parent, 'linux-x64'), join(procRoot, '42/cwd'));
  await symlink(join(parent, 'unrelated'), join(parent, 'win32-x64'));
  const result = await maintainWorkerDisk({ repoDir, cacheBaseDir, scratchRoot: join(root, 'absent'), procRoot,
    commandClass: 'runtime-build',
    observeFilesystem: () => ({ device: 'fixture', availableBytes: 1e9, totalBytes: 2e9 }) });
  assert.equal(result.admitted, true);
  assert.equal(result.reclamation.find(step => step.kind === 'runtime-build')?.reclaimedRoots, 2);
  for (const name of ['linux-x64', 'store', 'unrelated', 'win32-x64']) await access(join(parent, name));
  for (const name of ['darwin-arm64', '.incoming-happier-runtime-build-old']) await assert.rejects(access(join(parent, name)), { code: 'ENOENT' });
});

test('runtime build disk admission observes the mirror, cache and final scratch instead of retired source staging', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-disk-runtime-write-owner-' });
  const repoDir = join(root, 'repo'), cacheBaseDir = join(root, 'cli/cache'), scratchRoot = join(root, 'scratch');
  const actualWrites = [repoDir, cacheBaseDir, scratchRoot];
  const result = await inspectWorkerDiskBudget({ repoDir, cacheBaseDir, scratchRoot, commandClass: 'runtime-build',
    observeFilesystem: path => ({ device: path, availableBytes: actualWrites.includes(path) ? 1 : 0, totalBytes: 2e9 }) });
  assert.equal(result.admitted, true, 'a retired source tree is not a write resource for a mirror build');
  assert.deepEqual(result.filesystems.map(filesystem => filesystem.path).sort(), actualWrites.sort());
});

test('runtime staging retention preserves SDK creators and unknown ownership, and retires only departed runtime builders', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-sdk-runtime-retention-' });
  const repoDir = join(root, 'repo'), cacheBaseDir = join(root, 'cli/cache'), scratchRoot = join(root, 'tmp'), procRoot = join(root, 'proc');
  await mkdir(repoDir); await mkdir(scratchRoot); await mkdir(procRoot);
  const live = createHappierTempDir({ purpose: 'runtime-build', root: scratchRoot });
  const unknown = createHappierTempDir({ purpose: 'runtime-build', root: scratchRoot });
  const ownerPath = getHappierTempDirOwnerPath(unknown);
  const owner = JSON.parse(await readFile(ownerPath, 'utf8'));
  await writeFile(ownerPath, JSON.stringify({ ...owner, processInstanceFingerprint: null }));
  const createDeparted = purpose => {
    const child = spawnSync(process.execPath, ['--conditions=happier-source', '--import', './packages/cli-common/registerSourceRuntime.mjs',
      '--input-type=module', '-e', 'import{createHappierTempDir}from"@happier-dev/cli-common/tempDirs";console.log(createHappierTempDir({root:process.argv[1],purpose:process.argv[2]}));', scratchRoot, purpose], {
      cwd: fileURLToPath(new URL('../../../../../', import.meta.url)), encoding: 'utf8',
    });
    assert.equal(child.status, 0, child.stderr);
    return child.stdout.trim();
  };
  const orphan = createDeparted('runtime-build'), other = createDeparted('unrelated');
  const old = new Date(Date.now() - 48 * 3600000);
  for (const directory of [live, unknown, orphan, other]) {
    await utimes(directory, old, old);
    await utimes(getHappierTempDirOwnerPath(directory), old, old);
  }
  const result = await maintainWorkerDisk({ repoDir, cacheBaseDir, scratchRoot, procRoot, commandClass: 'runtime-build',
    observeFilesystem: () => ({ device: 'fixture', availableBytes: 1e9, totalBytes: 2e9 }) });
  assert.equal(result.reclamation.find(step => step.kind === 'runtime-build').reclaimedRoots, 1);
  await assert.rejects(access(orphan), { code: 'ENOENT' });
  await assert.rejects(access(getHappierTempDirOwnerPath(orphan)), { code: 'ENOENT' });
  for (const directory of [live, unknown, other]) await access(directory);
});

test('unknown same-user visibility retains scratch, but other-user processes do not block reclamation or bypass holders', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-disk-unknown-' });
  const repoDir = join(root, 'repo'), cacheBaseDir = join(root, 'cli/cache'), scratchRoot = join(root, 'scratch'), procRoot = join(root, 'proc');
  await mkdir(join(repoDir, 'node_modules'), { recursive: true });
  await writeFile(join(repoDir, 'node_modules/data'), 'x'.repeat(8192));
  await mkdir(join(cacheBaseDir, 'yarn/v6'), { recursive: true });
  await mkdir(join(scratchRoot, 'happier-old'), { recursive: true });
  await mkdir(join(procRoot, '42'), { recursive: true });
  await writeFile(join(procRoot, '42/status'), 'State:\tS\n');
  const old = new Date(Date.now() - 48 * 3600000);
  await utimes(join(scratchRoot, 'happier-old'), old, old);
  const result = await maintainWorkerDisk({ repoDir, cacheBaseDir, scratchRoot, procRoot, commandClass: 'dependency-install', observeFilesystem: () => ({ device: 'fixture', availableBytes: 0, totalBytes: 1e9 }) });
  assert.equal(result.admitted, false);
  assert.equal(result.reclaimedBytes, 0);
  await access(join(scratchRoot, 'happier-old'));
  assert.match(result.reclamation.at(-1).observationUnavailable, /references unavailable/);

  // Add the genuine Linux procfs boundary where PID 1 belongs to another user
  // and may deny cwd/fd visibility. No privilege or foreign-process mutation.
  await rm(join(procRoot, '42'), { recursive: true });
  if (process.platform === 'linux') {
    const initUids = (await readFile('/proc/1/status', 'utf8')).match(/^Uid:\s+(.*)$/m)[1].split(/\s+/);
    if (!initUids.includes(String(process.getuid()))) await symlink('/proc/1', join(procRoot, '1'));
  }
  const held = join(scratchRoot, 'happier-held');
  await mkdir(held);
  await utimes(held, old, old);
  await mkdir(join(procRoot, '43/fd'), { recursive: true });
  await writeFile(join(procRoot, '43/status'), `State:\tS\nUid:\t${Array(4).fill(process.getuid()).join('\t')}\n`);
  await writeFile(join(procRoot, '43/maps'), '');
  await writeFile(join(procRoot, '43/environ'), '');
  await writeFile(join(procRoot, '43/cmdline'), '');
  await symlink(held, join(procRoot, '43/cwd'));
  // Procfs inode ownership can differ from the process UID (dumpability).
  // Foreign status UIDs, not this same-user fixture directory, decide visibility.
  await mkdir(join(procRoot, '44'));
  await writeFile(join(procRoot, '44/status'), `State:\tS\nUid:\t${Array(4).fill(process.getuid() + 1).join('\t')}\n`);
  const reclaimed = await maintainWorkerDisk({ repoDir, cacheBaseDir, scratchRoot, procRoot, commandClass: 'dependency-install', observeFilesystem: () => ({ device: 'fixture', availableBytes: 0, totalBytes: 1e9 }) });
  assert.equal(reclaimed.admitted, false, 'cleanup cannot fabricate available disk');
  assert.equal(reclaimed.reclamation.at(-1).observationUnavailable, null);
  await assert.rejects(access(join(scratchRoot, 'happier-old')), { code: 'ENOENT' });
  await access(held);
});

test('available filesystem space admits work without resident dependency or cache sizing', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-disk-free-' });
  const repoDir = join(root, 'repo'), cacheBaseDir = join(root, 'cli/cache'), scratchRoot = join(root, 'scratch');
  await mkdir(repoDir);
  const options = { repoDir, cacheBaseDir, scratchRoot, observeFilesystem: path => ({ device: path, availableBytes: 1, totalBytes: 2000000 }) };
  for (const commandClass of ['dependency-install', 'runtime-build', 'source-bundle', 'package-dist']) {
    assert.equal((await inspectWorkerDiskBudget({ ...options, commandClass })).admitted, true, `${commandClass} must not reserve an unmeasured resident closure`);
  }
  const separateFilesystems = { ...options, observeFilesystem: path => ({ device: path, availableBytes: path === repoDir ? 1 : 0, totalBytes: 2000000 }) };
  assert.equal((await inspectWorkerDiskBudget({ ...separateFilesystems, commandClass: 'dependency-install' })).admitted, false, 'install writes must fit the cache filesystem too');
  assert.equal((await inspectWorkerDiskBudget({ ...separateFilesystems, commandClass: 'runtime-build' })).admitted, false, 'runtime writes use the staging filesystem');
  assert.equal((await inspectWorkerDiskBudget({ ...separateFilesystems, commandClass: 'source-bundle' })).admitted, false, 'shared source bundles write to the target home filesystem containing its cache');
});

test('resident dependencies and caches do not become additional disk demand', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-disk-inplace-' });
  const repoDir = join(root, 'repo'), cacheBaseDir = join(root, 'cli/cache');
  await mkdir(join(repoDir, 'node_modules'), { recursive: true });
  await writeFile(join(repoDir, 'node_modules/data'), 'dependency'.repeat(8192));
  await mkdir(join(cacheBaseDir, 'yarn'), { recursive: true });
  await writeFile(join(cacheBaseDir, 'yarn/data'), 'cache'.repeat(8192));
  const options = { repoDir, cacheBaseDir, observeFilesystem: () => ({ device: 'fixture', availableBytes: 4096, totalBytes: 2e9 }) };
  for (const commandClass of ['dependency-install', 'runtime-build', 'package-dist']) {
    assert.equal((await inspectWorkerDiskBudget({ ...options, commandClass })).admitted, true, `${commandClass} reuses the existing install`);
  }
});
