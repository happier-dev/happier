import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

import {
  EMBEDDED_FEATURE_POLICIES_OUTPUT, REVISION_FEATURE_POLICY_INPUTS, prepareRevisionPolicy,
} from '../../../../../scripts/workspaces/revisionFeaturePolicies.mjs';
import { startDevReloadCoordinator } from '../../utils/dev/devReloadCoordinator.mjs';
import { namesCommit, parseBoardPosts } from '../../perf/break-attribution.mjs';
import { redactFailureDiagnostic } from '../../utils/proc/proc.mjs';
import { resolveHeadReflogPath, resolveSourceRevisionIdentity } from '../../build/source_revision.mjs';
import { recordStackRuntimeUpdate } from '../../utils/stack/runtime_state.mjs';

const execFileAsync = promisify(execFile);
const short = sha => String(sha ?? 'none').slice(0, 11);

async function git(repoDir, args, encoding = 'utf8') {
  // Lock-free reads: the shared checkout's index belongs to its writers.
  const { stdout } = await execFileAsync('git', ['-C', repoDir, ...args], { encoding, maxBuffer: 1 << 22,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  return typeof stdout === 'string' ? stdout.trim() : stdout;
}

export async function readCommittedHead(repoDir) {
  return (await resolveSourceRevisionIdentity({ repoDir })).revision;
}

/**
 * Follows `repoDir`'s HEAD and calls `advance(head)` after commits. Only HEAD's reflog
 * triggers it (native file events, no poll). The existing reload coordinator
 * coalesces: one advance runs at a time, and commits that land meanwhile produce
 * exactly one trailing advance to the then-newest HEAD. A refused advance leaves
 * the loaded revision in place; the first refusal after a success is reported, and
 * the next commit retries.
 */
export async function startCommittedHeadFollower({ repoDir, loadedRevision, advance, report = async () => {},
  onState = async () => {}, isShuttingDown, logger = console, stackName = '' }) {
  let loaded = loadedRevision;
  let refused = false;
  const label = stackName ? `[committed:${stackName}]` : '[committed]';
  const executor = {
    target: 'source-runtime',
    async build() {
      const head = await readCommittedHead(repoDir);
      if (head === loaded) return { skipped: true };
      logger.log(`${label} HEAD ${short(loaded)} -> ${short(head)}`);
      await onState({ phase: 'advancing', loaded, head });
      try {
        await advance(head, loaded);
      } catch (error) {
        logger.error(`${label} advance to ${short(head)} refused; ${short(loaded)} stays loaded; the next commit retries`);
        await onState({ phase: 'refused', loaded, head, error });
        if (!refused) {
          refused = true;
          await report({ loaded, head, error }).catch(reportError =>
            logger.error(`${label} refusal report failed: ${reportError?.message ?? reportError}`));
        }
        throw error;
      }
      loaded = head;
      refused = false;
      await onState({ phase: 'following', loaded, head });
      return { skipped: true };
    },
  };
  const watcher = startDevReloadCoordinator({
    descriptors: [{ id: 'committed-head', target: 'source-runtime', paths: [await resolveHeadReflogPath(repoDir)] }],
    executors: [executor], debounceMs: 500, pollIntervalMs: 0, recursive: false, isShuttingDown, logger,
  });
  // Commits that landed while the Stack started move it on at once.
  void watcher.requestReload('source-runtime');
  return watcher;
}

/** One URGENT to Systemic (it runs repo-dev) and to the lanes that posted the
 * commits since the incumbent, through the canonical board writer. */
export async function postCommittedAdvanceRefusal({ repoDir, board, stackName, loaded, head, error, env = process.env,
  now = new Date(), postEntry }) {
  const range = loaded ? `${loaded}..${head}` : head;
  const commits = (await git(repoDir, ['log', '--format=%H %s', range]).catch(() => '')).split('\n').filter(Boolean);
  let posts = [];
  try { posts = parseBoardPosts(await readFile(board, 'utf8')); } catch { posts = []; }
  const lanes = new Set();
  for (const line of commits) {
    // The board is newest first: the earliest mention is normally the committing lane.
    const post = posts.filter(item => namesCommit(item.text, line.slice(0, 40))).at(-1);
    if (post) lanes.add(post.from);
  }
  lanes.delete('Systemic');
  const stamp = now.toISOString().replace('T', ' ').slice(0, 16);
  const code = error?.code ? ` (${error.code})` : '';
  const message = redactFailureDiagnostic(String(error?.message ?? error).split('\n')[0], env);
  const entry = [
    `### ${stamp} UTC — ${stackName} committed mode → ${['Systemic', ...lanes].join(', ')} — URGENT — ${stackName} could not advance to HEAD ${short(head)}; ${short(loaded)} stays loaded`,
    `- act: advancing the committed checkout was refused${code}: ${message}`,
    `- ${stackName} keeps ${short(loaded)} and retries on the next commit.`,
    ...(error?.logPath ? [`- Log: ${error.logPath}`] : []),
    `- Commits since ${short(loaded)}: ${commits.map(line => `${line.slice(0, 11)} ${line.slice(41)}`).join('; ') || 'none listed'}`,
    '',
  ].join('\n');
  if (postEntry) return await postEntry(entry);
  const temporary = await mkdtemp(join(tmpdir(), 'hstack-committed-refusal-'));
  try {
    const file = join(temporary, 'entry.md');
    await writeFile(file, entry, { mode: 0o600 });
    const { postBoardEntry } = await import(new URL('../../../../../scripts/board/postBoardEntry.mjs', import.meta.url).href);
    await postBoardEntry(board, file);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

/** The primary checkout a committed worktree follows (its repository's main worktree).
 * A checkout that is not a linked worktree is refused, so committed mode never runs
 * or moves the shared checkout itself. */
export async function resolveCommittedSource(worktreeDir) {
  const gitDir = resolve(worktreeDir, await git(worktreeDir, ['rev-parse', '--git-dir']));
  const commonDir = resolve(worktreeDir, await git(worktreeDir, ['rev-parse', '--git-common-dir']));
  if (gitDir === commonDir) {
    throw Object.assign(new Error(`[committed] ${worktreeDir} is not a linked worktree; create one with \`git worktree add --detach <path> HEAD\` and point HAPPIER_STACK_REPO_DIR at it`),
      { code: 'committed_checkout_not_worktree' });
  }
  return { sourceRepoDir: dirname(commonDir) };
}

/** Git rewrites only the files the commits changed; the live watchers (Metro, server,
 * daemon, dependencies) then react exactly as they do to an edit. */
async function fastForwardWorktree(worktreeDir, rev) {
  try {
    await execFileAsync('git', ['-C', worktreeDir, 'checkout', '--detach', '--quiet', rev], { encoding: 'utf8' });
  } catch (error) {
    throw Object.assign(new Error(`[committed] checkout --detach ${short(rev)} refused: ${String(error.stderr || error.message).trim().split('\n')[0]}`),
      { code: 'committed_checkout_refused' });
  }
}

async function applyCommittedPolicy({ worktreeDir, revision, env, logger, checkout = async () => {} }) {
  const tree = await git(worktreeDir, ['ls-tree', '-r', '--name-only', revision, '--', ...REVISION_FEATURE_POLICY_INPUTS]);
  const bytes = await prepareRevisionPolicy({
    read: path => git(worktreeDir, ['show', `${revision}:${path}`], 'buffer'),
    paths: new Set(tree.split('\n')),
    env,
  });
  if (!bytes) return await checkout();
  const output = join(worktreeDir, EMBEDDED_FEATURE_POLICIES_OUTPUT);
  const previous = await readFile(output).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (previous?.equals(bytes)) return await checkout();

  // Generate and stage before checkout so a preparation failure leaves the
  // loaded revision intact. Publish after checkout so live readers see whole bytes.
  await mkdir(dirname(output), { recursive: true });
  const temporary = await mkdtemp(join(dirname(output), '.embedded-policy-'));
  try {
    const staged = join(temporary, 'policies');
    await writeFile(staged, bytes);
    await checkout();
    await rename(staged, output);
  } finally {
    await rm(temporary, { recursive: true, force: true }).catch(error => {
      logger.warn(`[committed] failed to clean up staged feature policy: ${error.code ?? error.message}`);
    });
  }
}

/** Prepare ignored compiler inputs before any service reads the committed worktree. */
export async function prepareCommittedStackWorktree({ worktreeDir, env = process.env, logger = console }) {
  const { sourceRepoDir } = await resolveCommittedSource(worktreeDir);
  const loadedRevision = await readCommittedHead(worktreeDir);
  await applyCommittedPolicy({ worktreeDir, revision: loadedRevision, env, logger });
  return { worktreeDir, sourceRepoDir, loadedRevision };
}

/** dev.mjs wiring for committed mode: live mode rooted at a committed worktree
 * (`HAPPIER_STACK_REPO_DIR`), fast-forwarded to its primary checkout's newest HEAD.
 * Status: `committedHead` in the runtime state (stack info `runtime.committedHead`);
 * board: the Stack env `HAPPIER_STACK_BOARD` (relative to the primary checkout). */
export async function startCommittedStackFollower({ worktree: { worktreeDir, sourceRepoDir, loadedRevision },
  stackName, runtimeStatePath, env = process.env,
  isShuttingDown, logger = console }) {
  const boardPath = String(env.HAPPIER_STACK_BOARD ?? '').trim();
  const board = boardPath ? resolve(sourceRepoDir, boardPath) : null;
  const record = state => runtimeStatePath ? recordStackRuntimeUpdate(runtimeStatePath, { committedHead: { phase: state.phase,
    loaded: state.loaded ?? null, head: state.head ?? null, at: new Date().toISOString(),
    refusal: state.error ? { code: state.error.code ?? null } : null } }) : Promise.resolve();
  await record({ phase: 'following', loaded: loadedRevision, head: loadedRevision });
  logger.log(`[committed:${stackName}] live mode on ${worktreeDir} at ${short(loadedRevision)}, following ${sourceRepoDir}`);
  return await startCommittedHeadFollower({ repoDir: sourceRepoDir, loadedRevision, stackName, isShuttingDown, logger,
    onState: record,
    report: refusal => board ? postCommittedAdvanceRefusal({ repoDir: sourceRepoDir, board, stackName, env, ...refusal }) : Promise.resolve(),
    async advance(revision, loaded) {
      const checkout = () => fastForwardWorktree(worktreeDir, revision);
      const changed = await git(worktreeDir, ['diff', '--name-only', loaded, revision, '--', ...REVISION_FEATURE_POLICY_INPUTS]);
      if (changed) await applyCommittedPolicy({ worktreeDir, revision, env, logger, checkout });
      else await checkout();
    },
  });
}
