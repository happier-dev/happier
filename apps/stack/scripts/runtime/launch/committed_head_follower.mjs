import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

import {
  EMBEDDED_FEATURE_POLICIES_OUTPUT, REVISION_FEATURE_POLICY_INPUTS, prepareRevisionPolicy,
} from '../../../../../scripts/workspaces/revisionFeaturePolicies.mjs';
import { startDevReloadCoordinator } from '../../utils/dev/devReloadCoordinator.mjs';
import { namesCommit, parseBoardPosts } from '../../perf/break-attribution.mjs';
import { failureLine } from '../../utils/proc/childErrorLine.mjs';
import { redactFailureDiagnostic } from '../../utils/proc/proc.mjs';
import { GENERATED_CURRENT_REF, resolveHeadReflogPath, resolveSourceRevisionIdentity } from '../../build/source_revision.mjs';
import { recordStackRuntimeUpdate } from '../../utils/stack/runtime_state.mjs';
import { isRepoDevStack } from '../shared/runtime_mode.mjs';

const execFileAsync = promisify(execFile);
const short = sha => String(sha ?? 'none').slice(0, 11);

async function git(repoDir, args, encoding = 'utf8') {
  // Lock-free reads: the shared checkout's index belongs to its writers.
  const { stdout } = await execFileAsync('git', ['-C', repoDir, ...args], { encoding, maxBuffer: 1 << 22,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  return typeof stdout === 'string' ? stdout.trim() : stdout;
}

export async function readCommittedHead(repoDir, ref = 'HEAD') {
  return (await resolveSourceRevisionIdentity({ repoDir, rev: ref })).revision;
}

const REPO_DEV_SERVING_REF = 'refs/happier/repo-dev-serving';
const REPO_DEV_APP_REF = 'refs/happier/repo-dev-app';

/** Repo-dev's App runs the commit of the Home that answers. Its supervisor sets the ref;
 * a Home that fails to start leaves the App where it is. */
export async function publishAnsweringHomeRevision({ repoDir, stackName, revision, logger = console }) {
  if (!isRepoDevStack(stackName) || !revision) return;
  try {
    await git(repoDir, ['update-ref', '--create-reflog', REPO_DEV_APP_REF, revision]);
    logger.log(`[committed:${stackName}] the Home answers at ${short(revision)}; the App follows`);
  } catch (error) {
    logger.error(`[committed:${stackName}] could not set ${REPO_DEV_APP_REF} to ${short(revision)}: ${error?.message ?? error}`);
  }
}

/** The one command that brings the last answering Home back after a start that failed; null when
 * the ordered revision is that one, or none is known. */
export async function describeWayBack({ repoDir, stackName }) {
  if (!isRepoDevStack(stackName)) return null;
  const [answered, ordered] = await Promise.all([REPO_DEV_APP_REF, REPO_DEV_SERVING_REF]
    .map(ref => readCommittedHead(repoDir, ref).catch(() => null)));
  if (!answered || answered === ordered) return null;
  return `[committed:${stackName}] ${short(ordered)} did not start; ${short(answered)} answered last. If the Stack does not come back by itself, this brings ${short(answered)} back:
  git -C '${repoDir}' update-ref ${REPO_DEV_SERVING_REF} ${answered} && node '${join(repoDir, 'apps/stack/bin/hstack.mjs')}' stack dev ${stackName} --restart`;
}

/** Repo-dev's local Server and daemon share a ref independent of Metro's worktree. */
export async function resolveCommittedServingRevision({ repoDir, stackName, logger = console }) {
  if (!isRepoDevStack(stackName)) return null;
  const reflog = await resolveHeadReflogPath(repoDir, REPO_DEV_SERVING_REF);
  let rev;
  try {
    await access(reflog);
    rev = await readCommittedHead(repoDir, REPO_DEV_SERVING_REF);
  } catch (cause) {
    throw Object.assign(new Error(`Set the repo-dev serving revision with git update-ref --create-reflog ${REPO_DEV_SERVING_REF} <commit>`, { cause }),
      { code: 'EREPODEVSERVINGREFUNAVAILABLE' });
  }
  let compared;
  const warnOnUnverifiedRevision = async revision => {
    if (revision === compared) return;
    compared = revision;
    const generated = await resolveSourceRevisionIdentity({ repoDir, generatedFallbackRef: null, log: message => logger.warn?.(message) });
    if (generated) {
      try { await git(repoDir, ['merge-base', '--is-ancestor', revision, generated.revision]); }
      catch (error) {
        if (error.code !== 1) throw error;
        logger.warn?.(`[committed:${stackName}] serving ${short(revision)} is outside ${GENERATED_CURRENT_REF} at ${short(generated.revision)}`);
      }
    }
  };
  await warnOnUnverifiedRevision(rev);
  return {
    rev,
    descriptor: {
      id: 'serving:ref', target: 'server', paths: [reflog], invalidatesGeneration: 'signature',
      async readSignatureAsync() {
        const revision = await readCommittedHead(repoDir, REPO_DEV_SERVING_REF);
        await warnOnUnverifiedRevision(revision);
        return revision;
      },
    },
  };
}

/**
 * Follows a selected ref and calls `advance(head)` after commits. Ref changes
 * trigger it through native file events. The existing reload coordinator
 * coalesces: one advance runs at a time, and commits that land meanwhile produce
 * exactly one trailing advance to the then-newest HEAD. A refused advance leaves
 * the loaded revision in place; the first refusal after a success is reported, and
 * the next commit retries.
 */
export async function startCommittedHeadFollower({ repoDir, ref = 'HEAD', loadedRevision, advance, report = async () => {},
  onState = async () => {}, isShuttingDown, logger = console, stackName = '' }) {
  let loaded = loadedRevision;
  let refusedHead = null;
  const label = stackName ? `[committed:${stackName}]` : '[committed]';
  const executor = {
    target: 'source-runtime',
    async build() {
      const head = await readCommittedHead(repoDir, ref);
      if (head === loaded || head === refusedHead) return { skipped: true };
      logger.log(`${label} HEAD ${short(loaded)} -> ${short(head)}`);
      await onState({ phase: 'advancing', loaded, head });
      try {
        await advance(head, loaded);
      } catch (error) {
        logger.error(`${label} advance to ${short(head)} refused; checkout stays at ${short(loaded)}; the next commit retries`);
        await onState({ phase: 'refused', loaded, head, error });
        const firstRefusal = refusedHead === null;
        refusedHead = head;
        if (firstRefusal) {
          await report({ loaded, head, error }).catch(reportError =>
            logger.error(`${label} refusal report failed: ${reportError?.message ?? reportError}`));
        }
        throw error;
      }
      loaded = head;
      refusedHead = null;
      await onState({ phase: 'following', loaded, head });
      return { skipped: true };
    },
  };
  const watcher = startDevReloadCoordinator({
    descriptors: [{ id: 'committed-head', target: 'source-runtime', paths: [await resolveHeadReflogPath(repoDir, ref)] }],
    executors: [executor], debounceMs: 500, pollIntervalMs: 0, isShuttingDown, logger,
  });
  // Commits that landed while the Stack started move it on at once.
  void watcher.requestReload('source-runtime');
  return watcher;
}

/** One URGENT to whoever runs the Stack (`HAPPIER_STACK_OPERATOR`) and to the lanes that posted
 * the commits since the incumbent, through the canonical board writer. */
export async function postCommittedAdvanceRefusal({ repoDir, board, stackName, loaded, head, error, notTaken, env = process.env,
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
  const operator = env.HAPPIER_STACK_OPERATOR?.trim();
  lanes.delete(operator);
  // Without "(act)": the board refuses that for a name that has not posted lately.
  const addressees = [...operator ? [operator] : [], ...lanes];
  if (!addressees.length) throw new Error('nobody to address on the board; set HAPPIER_STACK_OPERATOR');
  const stamp = now.toISOString().replace('T', ' ').slice(0, 16);
  const code = error?.code ? ` (${error.code})` : '';
  const message = redactFailureDiagnostic(failureLine(error), env);
  const statusLines = notTaken ? [notTaken, `- act: ${code.trim()} ${message}`] : [
    `${stackName} could not advance to HEAD ${short(head)}; checkout stays at ${short(loaded)}`,
    `- act: advancing the committed checkout was refused${code}: ${message}`,
    `- ${stackName} retries on the next commit.`,
  ];
  const [subject, ...statusBody] = statusLines;
  const entry = [
    `### ${stamp} UTC — ${stackName} committed mode → ${addressees.join(', ')} — URGENT — ${subject}`,
    ...statusBody,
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

async function assertCleanCommittedWorktree(worktreeDir) {
  if (await git(worktreeDir, ['status', '--porcelain=v1', '--untracked-files=normal'])) {
    throw Object.assign(new Error(`[committed] ${worktreeDir} contains local changes; keep the serving checkout clean`),
      { code: 'committed_checkout_refused' });
  }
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

/** Prepare ignored compiler inputs before any service reads the committed worktree.
 * `advance` (an explicit restart) first moves the clean worktree to the commit the restart
 * serves, so a revision the previous run refused is retried before anything builds.
 * `goBack` (a restart that failed) returns repo-dev's worktree to the Home that answered last,
 * so that its App never runs ahead of its Home. */
export async function prepareCommittedStackWorktree({ worktreeDir, stackName = '', advance = false, goBack = false, env = process.env, logger = console }) {
  const { sourceRepoDir } = await resolveCommittedSource(worktreeDir);
  await assertCleanCommittedWorktree(worktreeDir);
  if (advance) {
    const head = await readCommittedHead(sourceRepoDir, isRepoDevStack(stackName) ? REPO_DEV_SERVING_REF : 'HEAD');
    if (head !== await readCommittedHead(worktreeDir)) await fastForwardWorktree(worktreeDir, head);
  }
  if (goBack && isRepoDevStack(stackName)) {
    const answered = await readCommittedHead(sourceRepoDir, REPO_DEV_APP_REF).catch(() => null);
    if (answered && answered !== await readCommittedHead(worktreeDir)) await fastForwardWorktree(worktreeDir, answered);
  }
  const loadedRevision = await readCommittedHead(worktreeDir);
  await applyCommittedPolicy({ worktreeDir, revision: loadedRevision, env, logger });
  return { worktreeDir, sourceRepoDir, loadedRevision };
}

/** dev.mjs wiring for committed mode: live mode rooted at a committed worktree
 * (`HAPPIER_STACK_REPO_DIR`), fast-forwarded to its primary checkout's newest HEAD.
 * Status: `committedHead` in the runtime state (stack info `runtime.committedHead`);
 * board: the Stack env `HAPPIER_STACK_BOARD` (relative to the primary checkout).
 * `tellServing` puts there, and in the log, a revision that the Server and daemon did not take, and
 * keeps a line about it in the note `HAPPIER_STACK_NOTE`; null once they took one. */
export async function startCommittedStackFollower({ worktree: { worktreeDir, sourceRepoDir, loadedRevision },
  stackName, runtimeStatePath, env = process.env,
  requestRuntimeReconcile, isShuttingDown, logger = console }) {
  const boardPath = String(env.HAPPIER_STACK_BOARD ?? '').trim();
  const board = boardPath ? resolve(sourceRepoDir, boardPath) : null;
  const notePath = String(env.HAPPIER_STACK_NOTE ?? '').trim();
  const ref = isRepoDevStack(stackName) ? REPO_DEV_APP_REF : 'HEAD';
  const report = refusal => board ? postCommittedAdvanceRefusal({ repoDir: sourceRepoDir, board, stackName, env, ...refusal }) : Promise.resolve();
  let shown;
  let notServing = null;
  const record = async state => {
    shown = state;
    const { phase, loaded, head, error } = notServing ?? shown;
    if (runtimeStatePath) await recordStackRuntimeUpdate(runtimeStatePath, { committedHead: { phase,
      loaded: loaded ?? null, head: head ?? null, at: new Date().toISOString(),
      refusal: error ? { code: error.code ?? null, reason: redactFailureDiagnostic(failureLine(error), env) } : null } });
  };
  const tellServing = async refusal => {
    notServing = refusal && { phase: 'refused', ...refusal };
    await record(shown).catch(error => logger.error(`[committed:${stackName}] could not record the state: ${error?.message ?? error}`));
    const { loaded, head, error } = refusal ?? {};
    const reason = refusal && redactFailureDiagnostic(`${error.code ? `${error.code}: ` : ''}${failureLine(error)}`, env);
    try {
      // Loaded here: the published package does not have the repository's own scripts.
      if (notePath) (await import('../../../../../scripts/landed/ownLine.mjs')).writeOwnLine(resolve(sourceRepoDir, notePath), `${stackName} (writes this line itself):`, refusal
        && `FALLBACK since ${new Date().toISOString().slice(11, 16)} UTC: runs ${short(loaded)}, ${short(head)} failed (${reason}).${env.HAPPIER_STACK_OPERATOR ? ` ${env.HAPPIER_STACK_OPERATOR} repairs it.` : ''}`);
    } catch (noteError) {
      logger.error(`[committed:${stackName}] could not write the note: ${noteError?.message ?? noteError}`);
    }
    if (!refusal) return;
    const notTaken = `${stackName} ${head === loaded ? `runs ${short(head)}, but part of it failed` : `did not take ${short(head)} and runs ${short(loaded)}`}; the next move of the ref or a restart tries again`;
    logger.error(`[committed:${stackName}] ${notTaken}: ${error.serverError ?? error.message ?? error}`);
    await report({ loaded, head, error, notTaken }).catch(reportError =>
      logger.error(`[committed:${stackName}] refusal report failed: ${reportError?.message ?? reportError}`));
  };
  await record({ phase: 'following', loaded: loadedRevision, head: loadedRevision });
  if (ref === REPO_DEV_APP_REF && !await readCommittedHead(sourceRepoDir, ref).catch(() => null)) {
    logger.warn(`[committed:${stackName}] ${ref} is absent; the App stays at ${short(loadedRevision)}`);
    return { close() {}, tellServing };
  }
  logger.log(`[committed:${stackName}] live mode on ${worktreeDir} at ${short(loadedRevision)}, following ${ref} in ${sourceRepoDir}`);
  const follower = await startCommittedHeadFollower({ repoDir: sourceRepoDir, ref, loadedRevision, stackName, isShuttingDown, logger,
    onState: record,
    report,
    async advance(revision, loaded) {
      const started = performance.now();
      await assertCleanCommittedWorktree(worktreeDir);
      const changedPaths = (await git(worktreeDir, ['diff', '--no-renames', '--name-only', '-z', loaded, revision, '--'], 'buffer'))
        .toString('utf8').split('\0').filter(Boolean);
      const policyChanged = REVISION_FEATURE_POLICY_INPUTS.some(path => changedPaths.includes(path));
      const checkout = () => fastForwardWorktree(worktreeDir, revision);
      if (policyChanged) await applyCommittedPolicy({ worktreeDir, revision, env, logger, checkout });
      else await checkout();
      requestRuntimeReconcile?.();
      logger.log(`[committed:${stackName}] revision=${short(revision)} checkoutMs=${Math.round(performance.now() - started)}`);
    },
  });
  return { ...follower, tellServing };
}
