import { execFile } from 'node:child_process';
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { BOARD_PATH, postBoardEntry, readBoardEntries } from '../board/postBoardEntry.mjs';
import { observeWorkerFilesystem } from '../../apps/stack/scripts/utils/dev_targets/worker_disk_budget.mjs';
import { CONTROLLER_DISK_FLOOR_BYTES } from './commitGateDiskFloor.mjs';
import { commitGateScratchRoot } from './commitGateScratch.mjs';
import { runLaneWorktreeCommand } from './laneWorktree.mjs';

const advisoryBytes = 2 * CONTROLLER_DISK_FLOOR_BYTES;
const subject = 'Controller commit disk headroom is low';
const sender = 'P03-COMMIT-CHECKS';
const exec = promisify(execFile);

// The board's rolling reporter owns this sampling. The commit writer and its
// admission checks never wait for directory traversal or board publication.
async function measureBytes(_name, path, device) {
  const stat = await lstat(path);
  if (!stat.isDirectory() || String(stat.dev) !== device) return null;
  const { stdout } = await exec('timeout', ['--kill-after=3s', '25s', 'ionice', '-c2', '-n7', 'nice', '-n15',
    'du', '--summarize', '--one-file-system', '--block-size=1', '--', path]);
  const bytes = Number(/^([0-9]+)\s/u.exec(stdout)?.[1]);
  if (!Number.isSafeInteger(bytes)) throw new Error('allocated byte measurement unavailable');
  return bytes;
}

function describeProducerUsage(measured, unavailable, device, warnings, day) {
  const heading = `Allocated bytes by producer directory on device ${device}.`;
  const lines = [
    heading,
    'Shared hardlinks may be counted in more than one directory.',
    ...measured.map(({ producer, bytes, directory }) => `- ${producer}: ${bytes} bytes at ${directory}`),
    ...unavailable,
    '',
  ];
  // The board prepends new posts. Older reports without a device cannot establish a baseline.
  const previous = warnings.find(entry => entry.heading.slice(4, 14) < day && entry.body.includes(heading));
  if (!previous) return lines;
  const baseline = new Map();
  for (const line of previous.body) {
    const row = /^- ([\w-]+): (\d+) bytes at (.+)$/u.exec(line);
    if (row && Number.isSafeInteger(Number(row[2]))) baseline.set(row[1], { bytes: Number(row[2]), directory: row[3] });
  }
  const changes = measured.filter(({ producer, directory }) => baseline.get(producer)?.directory === directory)
    .map(({ producer, bytes }) => ({ producer, delta: bytes - baseline.get(producer).bytes }))
    .sort((a, b) => b.delta - a.delta);
  if (changes.length) lines.push(
    `Directory allocation changes since ${previous.heading.slice(4, 24)} for producers measured both times. These figures exclude reserve adjustments.`,
    ...changes.map(({ producer, delta }) => `- ${producer}: ${delta >= 0 ? '+' : ''}${delta} bytes`),
    '',
  );
  return lines;
}

async function describeLinkedWorktrees(repo, now, env) {
  try {
    const { stdout } = await exec('git', ['worktree', 'list', '--porcelain', '-z'], { cwd: repo, env });
    const paths = stdout.split('\0\0').slice(1).map(record => record.split('\0')[0])
      .filter(field => field.startsWith('worktree ')).map(field => field.slice('worktree '.length));
    const worktrees = await Promise.all(paths.map(async path => {
      const metadata = await lstat(path).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      const age = metadata ? Math.max(0, Math.floor((now.getTime() - metadata.mtimeMs) / 3_600_000)) : null;
      return { path, age };
    }));
    worktrees.sort((a, b) => (b.age ?? -1) - (a.age ?? -1));
    return [
      `Git reports ${worktrees.length} linked worktree(s). Directory mtime ages do not establish that a worktree is idle.`,
      ...worktrees.map(({ path, age }) => `- ${JSON.stringify(path)} (${age === null ? 'path missing' : `directory mtime age ${age} h`})`),
    ];
  } catch (error) {
    return [`Git worktree inventory unavailable (${error.code ?? error.name}).`];
  }
}

export async function postCommitGateDiskAdvisory({ repo, home = homedir(), env = process.env, now = new Date(),
  observe = observeWorkerFilesystem, measure = measureBytes }) {
  if (process.platform !== 'linux' || env.HAPPIER_DEV_TARGET_EXECUTION === '1') return;
  const scratch = commitGateScratchRoot(env);
  const first = observe(scratch);
  const board = join(repo, BOARD_PATH);
  const content = await readFile(board, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  const day = now.toISOString().slice(0, 10);
  const warnings = readBoardEntries(content ?? '').filter(entry =>
    entry.sender === sender && entry.kind === 'URGENT' && entry.subject === subject);
  const warningPublished = warnings.some(entry => entry.heading.startsWith(`### ${day} `));

  const laneLines = [];
  let removed = 0;
  try {
    const laneWorktrees = await runLaneWorktreeCommand({
      args: ['sweep'], repo, env, now: () => now, write() {}, includeInventory: first.availableBytes < advisoryBytes && !warningPublished,
    });
    removed = laneWorktrees.removed.length;
    for (const { lane, path, archive, bytes } of laneWorktrees.removed) {
      laneLines.push(`- ${lane} ${JSON.stringify(path)}: ${bytes === null ? 'allocation unavailable' : `${bytes} bytes`} before removal, archived at ${JSON.stringify(archive)}.`);
    }
    for (const { lane, path, bytes, ageHours, releasedAt } of laneWorktrees.inventory) {
      laneLines.push(`- ${lane} ${JSON.stringify(path)}: registered ${ageHours} h ago, ${bytes === null ? 'allocation unavailable' : `${bytes} bytes`}, ${releasedAt ? 'released' : 'active custody'}.`);
    }
    for (const { lane, reason } of laneWorktrees.held) laneLines.push(`- ${lane} retained (${JSON.stringify(reason)}).`);
  } catch (error) {
    laneLines.push(`Registered P03 worktree inventory or sweep unavailable (${error.code ?? error.name}).`);
  }
  if (content === null || first.availableBytes >= advisoryBytes) return;
  if (warningPublished && !removed) return;

  const cache = join(home, '.happier-stack', 'cache');
  const stacks = join(home, '.happier', 'stacks');
  const roots = [
    ['commit-typecheck', join(cache, 'commit-typecheck')],
    ['commit-typecheck-workers', join(cache, 'commit-typecheck-worker')],
    ['p03-commit-gate', env.P03_GATE_CACHE || join(cache, 'p03-commit-gate')],
    ['dependencies', join(cache, 'dependencies')],
    ['workspace-package-output', join(cache, 'workspace-package-output')],
    ['source-bundles', join(stacks, 'source-bundles')],
    ['source-revision-trees', join(stacks, 'source-revision-trees')],
    ['dev-targets', join(home, '.happier', 'dev-targets')],
    ['project-scratch', join(repo, '.project', 'tmp')],
    ['git-packs', join(repo, '.git', 'objects', 'pack')],
  ];
  const measured = [];
  const unavailable = [];
  for (const [producer, path] of warningPublished ? [] : roots) {
    try {
      const bytes = await measure(producer, path, first.device);
      if (bytes === null) unavailable.push(`- ${producer}: outside sampled filesystem`);
      else measured.push({ producer, bytes, directory: JSON.stringify(resolve(path)) });
    } catch (error) {
      unavailable.push(`- ${producer}: unavailable (${error.code ?? error.name})`);
    }
  }
  measured.sort((a, b) => b.bytes - a.bytes);
  const last = observe(scratch).availableBytes;
  const low = Math.min(first.availableBytes, last);
  const high = Math.max(first.availableBytes, last);
  const worktrees = warningPublished ? [] : await describeLinkedWorktrees(repo, now, env);
  const stamp = now.toISOString().replace('T', ' ').slice(0, 16);
  const title = warningPublished ? 'Released P03 worktrees reclaimed' : subject;
  const entry = [
    `### ${stamp} UTC — ${sender} → Systemic, P03 ORCH — ${warningPublished ? 'CLAIM' : 'URGENT'} — ${title}`,
    '',
    `The rolling commit reporter observed ${low}–${high} bytes available across its before and after samples. The advisory threshold is ${advisoryBytes} bytes and commit admission requires ${CONTROLLER_DISK_FLOOR_BYTES} bytes.`,
    '',
    ...(warningPublished ? [] : describeProducerUsage(measured, unavailable, first.device, warnings, day)),
    ...worktrees,
    ...laneLines,
    '',
  ].join('\n');
  const directory = await mkdtemp(join(tmpdir(), 'happier-commit-disk-advisory-'));
  try {
    const file = join(directory, 'entry.md');
    await writeFile(file, entry);
    await postBoardEntry(board, file, { repo, env, oncePerUtcDay: !warningPublished });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
