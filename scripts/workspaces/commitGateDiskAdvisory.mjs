import { execFile } from 'node:child_process';
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { BOARD_PATH, postBoardEntry, readBoardHeadings } from '../board/postBoardEntry.mjs';
import { observeWorkerFilesystem } from '../../apps/stack/scripts/utils/dev_targets/worker_disk_budget.mjs';
import { CONTROLLER_DISK_FLOOR_BYTES } from './commitGateDiskFloor.mjs';
import { commitGateScratchRoot } from './commitGateScratch.mjs';

const advisoryBytes = 2 * CONTROLLER_DISK_FLOOR_BYTES;
const subject = 'Controller commit disk headroom is low';
const sender = 'P03-COMMIT-CHECKS';
const exec = promisify(execFile);

// The board's rolling reporter owns this sampling. The commit writer and its
// admission checks never wait for directory traversal or board publication.
async function measureBytes(_name, path, device) {
  const stat = await lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!stat) return 0;
  if (!stat.isDirectory() || String(stat.dev) !== device) return null;
  const { stdout } = await exec('timeout', ['--kill-after=3s', '25s', 'ionice', '-c2', '-n7', 'nice', '-n15',
    'du', '--summarize', '--one-file-system', '--block-size=1', '--', path]);
  const bytes = Number(/^([0-9]+)\s/u.exec(stdout)?.[1]);
  if (!Number.isSafeInteger(bytes)) throw new Error('allocated byte measurement unavailable');
  return bytes;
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
  if (first.availableBytes >= advisoryBytes) return;
  const board = join(repo, BOARD_PATH);
  const content = await readFile(board, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (content === null) return;
  const day = now.toISOString().slice(0, 10);
  if (readBoardHeadings(content).some(entry => entry.sender === sender && entry.kind === 'URGENT'
    && entry.subject === subject && entry.heading.startsWith(`### ${day} `))) return;

  const cache = join(home, '.happier-stack', 'cache');
  const stacks = join(home, '.happier', 'stacks');
  const roots = [
    ['commit-typecheck', join(cache, 'commit-typecheck')],
    ['p03-commit-gate', env.P03_GATE_CACHE || join(cache, 'p03-commit-gate')],
    ['dependencies', join(cache, 'dependencies')],
    ['workspace-package-output', join(cache, 'workspace-package-output')],
    ['source-bundles', join(stacks, 'source-bundles')],
    ['source-revision-trees', join(stacks, 'source-revision-trees')],
  ];
  const measured = [];
  const unavailable = [];
  for (const [producer, path] of roots) {
    try {
      const bytes = await measure(producer, path, first.device);
      if (bytes === null) unavailable.push(`- ${producer}: outside sampled filesystem`);
      else measured.push({ producer, bytes });
    } catch (error) {
      unavailable.push(`- ${producer}: unavailable (${error.code ?? error.name})`);
    }
  }
  measured.sort((a, b) => b.bytes - a.bytes);
  const last = observe(scratch).availableBytes;
  const low = Math.min(first.availableBytes, last);
  const high = Math.max(first.availableBytes, last);
  const worktrees = await describeLinkedWorktrees(repo, now, env);
  const stamp = now.toISOString().replace('T', ' ').slice(0, 16);
  const entry = [
    `### ${stamp} UTC — ${sender} → Systemic, P03 ORCH — URGENT — ${subject}`,
    '',
    `The rolling commit reporter observed ${low}–${high} bytes available across its before and after samples. The advisory threshold is ${advisoryBytes} bytes and commit admission requires ${CONTROLLER_DISK_FLOOR_BYTES} bytes.`,
    '',
    'Allocated bytes by producer directory. Shared hardlinks may be counted in more than one directory.',
    ...measured.map(({ producer, bytes }) => `- ${producer}: ${bytes} bytes`),
    ...unavailable,
    '',
    ...worktrees,
    '',
  ].join('\n');
  const directory = await mkdtemp(join(tmpdir(), 'happier-commit-disk-advisory-'));
  try {
    const file = join(directory, 'entry.md');
    await writeFile(file, entry);
    await postBoardEntry(board, file, { repo, env, oncePerUtcDay: true });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
