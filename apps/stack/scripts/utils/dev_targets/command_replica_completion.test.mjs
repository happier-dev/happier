// @happier-test-preparation source
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import * as retirement from './command_replica_retirement.mjs';
import { resolveMutagenSessionName } from './mutagen_project.mjs';
import { renderCommandReplicaOwner } from './remote_commands.mjs';

test('the last completed dispatch retires only its exact command replica', { skip: process.platform === 'win32' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'hstack-replica-completion-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const stackDir = join(root, 'stack');
  const executorRepoRoot = join(root, 'source', 'executor');
  const sourceDir = join(root, 'source', 'worktree');
  const stateDir = join(stackDir, 'commands-worktree');
  const cacheDir = join(stateDir, 'dev-target-command-load-native');
  const target = name => ({
    name, platform: 'posix', ssh: name,
    repoDir: join(root, name, 'worktree'),
    executorRepoDir: join(root, name, 'executor'),
    cliHomeDir: join(root, name, 'cli'),
  });
  const worker = target('worker');
  const peer = target('peer');
  await Promise.all([sourceDir, cacheDir, ...[worker, peer].map(host => join(host.repoDir, '.happier'))]
    .map(path => mkdir(path, { recursive: true })));
  const configPath = join(stateDir, 'dev-targets.json');
  await writeFile(configPath, JSON.stringify({ version: 3, targets: [worker, peer] }));
  for (const host of [worker, peer]) {
    await writeFile(join(host.repoDir, '.happier', 'command-replica.json'), renderCommandReplicaOwner(host));
  }
  const session = host => ({
    identifier: `${host.name}-sync-id`,
    name: resolveMutagenSessionName(host.name, sourceDir),
    alpha: { protocol: 'local', path: sourceDir },
    beta: { protocol: 'ssh', host: host.ssh, path: host.repoDir },
    mode: 'one-way-replica',
    labels: { 'io.mutagen.project': 'project' },
  });
  const sessions = [session(worker), session(peer)];
  const procRoot = join(root, 'proc');
  await mkdir(procRoot);
  const liveProcess = join(procRoot, '123');
  const effects = [];
  const runProcess = async ({ command, args, input }) => {
    if (command === 'mutagen' && args[1] === 'list') return { code: 0, out: JSON.stringify(sessions) };
    if (command === 'mutagen') {
      assert.equal(args[1], 'pause');
      effects.push(args[2]);
      return { code: 0 };
    }
    const replicas = JSON.parse(input.split('\n')[1]);
    const dryRun = input.split('\n')[0].includes('--dry-run');
    if (!dryRun) assert.deepEqual(effects, ['worker-sync-id']);
    const lines = await retirement.retireWorkerCommandReplicas(replicas, { dryRun, procRoot });
    return { code: 0, out: lines.join('\n') };
  };
  const finish = () => retirement.retireCompletedCommandReplica({
    stackDir, executorRepoRoot, sourceDir, targetName: worker.name,
    env: { ...process.env, HAPPIER_STACK_STORAGE_DIR: join(root, 'stacks') },
  }, { runProcess });

  const queued = join(cacheDir, 'worker.active.queued');
  await writeFile(queued, 'another dispatch reserved this replica');
  await writeFile(join(cacheDir, 'peer.active.running'), 'another worker owns its own replica');
  await finish();
  await access(worker.repoDir);
  assert.deepEqual(effects, []);

  await rm(queued);
  await mkdir(join(liveProcess, 'fd'), { recursive: true });
  await symlink(worker.repoDir, join(liveProcess, 'cwd'));
  await writeFile(join(liveProcess, 'cmdline'), '');
  await writeFile(join(liveProcess, 'environ'), '');
  assert.equal((await finish()).state, 'retained');
  await access(worker.repoDir);
  assert.deepEqual(effects, []);

  await rm(liveProcess, { recursive: true });
  assert.equal((await finish()).state, 'removed');
  await assert.rejects(access(worker.repoDir), { code: 'ENOENT' });
  await Promise.all([access(peer.repoDir), access(sourceDir), access(configPath)]);
  assert.deepEqual(effects, ['worker-sync-id']);

  // nl4 2026-12-23: 16 copies outlived their synchronization session and stayed for good.
  await mkdir(join(worker.repoDir, '.happier'), { recursive: true });
  await writeFile(join(worker.repoDir, '.happier', 'command-replica.json'), renderCommandReplicaOwner(worker));
  sessions[0].name = 'renamed-by-another-project';
  assert.equal((await finish()).state, 'retained', 'a session that still writes into the copy keeps it');
  sessions.shift();
  assert.equal((await finish()).state, 'removed');
  await assert.rejects(access(worker.repoDir), { code: 'ENOENT' });
  await access(peer.repoDir);
});
