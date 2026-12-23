import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE, withWorkspaceBundleLock } from '../../../../packages/cli-common/workspaceBundleLock.mjs';
import { BOARD_PATH, postBoardEntry, readBoardGreenPointer } from '../../../../scripts/board/postBoardEntry.mjs';
import { readJsonIfExists, writeJsonAtomic } from '../utils/fs/json.mjs';

// ROLLING-CHECKS owns the verified ref. Board proof is retained only as the missing-ref fallback.
const self = fileURLToPath(import.meta.url);
const REVISION = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const VERIFIED_QA_REF = 'refs/happier/verified/v0.3';
/** The bed the green check reloads; `stack qa-bed create` makes it once (fake Claude, own database). */
export const DEFAULT_QA_GREEN_STACK = 'agent-qa-p03-qa-green-bed';
export const RETAINED_QA_CUTS_ENV = 'HAPPIER_STACK_RETAINED_QA_CUTS';

export function isManagedQaSourceStack(env) {
  return env.HAPPIER_STACK_QA_TRAIN === '1' || Boolean(env.HAPPIER_STACK_QA_DAEMON_TARGETS?.trim());
}


const runGit = promisify(execFile);
async function git(repoDir, args) {
  const env = { ...process.env };
  for (const name of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete env[name];
  return (await runGit('git', ['-C', repoDir, ...args], { env, maxBuffer: 1 << 20 })).stdout.trim();
}

async function isAncestor(repoDir, ancestor, descendant) {
  try { await git(repoDir, ['merge-base', '--is-ancestor', ancestor, descendant]); return true; }
  catch (error) { if (error.code === 1) return false; throw error; }
}

/** One place per repository, beside its repository dev stack's dev-targets.json. Derived from the repository and the
 * machine's stack storage only: a committer's env that selects another stack must not split the pointer. */
export async function resolveQaGreenStateDir({ repoDir, env = process.env }) {
  const { resolveRepoStackIdentity, resolveStacksStorageRoot } = await import('../utils/stack/repo_stack_identity.mjs');
  const { stackBaseDir } = resolveRepoStackIdentity({ repoRoot: resolve(repoDir), stacksStorageRoot: resolveStacksStorageRoot(env) });
  return join(stackBaseDir, 'qa-green');
}

/** Read the producer-owned commit without creating or advancing any QA pointer. */
export async function readVerifiedQaRevision({ repoDir, log = message => console.error(message) }) {
  const revision = await git(repoDir, ['rev-parse', '--verify', '--quiet', `${VERIFIED_QA_REF}^{commit}`]).catch(error => {
    if (error.code === 1) return null;
    throw error;
  });
  if (revision) return revision;
  log(`[qa-green] ${VERIFIED_QA_REF} is absent; selecting as before`);
  return null;
}

/** Current QA selection when repoDir is supplied; otherwise the historical diagnostic record. */
export async function readQaGreen({ repoDir, stateDir, log }) {
  if (repoDir) {
    const revision = await readVerifiedQaRevision({ repoDir, log });
    if (revision) return { revision, proof: VERIFIED_QA_REF };
  }
  const record = await readJsonIfExists(join(stateDir, 'green.json')).catch(() => null);
  return REVISION.test(record?.revision ?? '') ? record : null;
}

async function readQaCutRecords({ stateDir }) {
  const content = await readFile(join(stateDir, 'checks.log'), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  const revisions = new Set();
  const replacements = new Map();
  for (const line of content.split('\n')) {
    const revision = / (?:NAMED rev=([0-9a-f]+)|READY rev=([0-9a-f]+) phase=systemic_ruling)$/.exec(line);
    const value = revision?.[1] ?? revision?.[2];
    if (REVISION.test(value ?? '')) revisions.add(value);
    const replaced = / REPLACED rev=([0-9a-f]+) by=([0-9a-f]+)$/.exec(line);
    if (replaced && REVISION.test(replaced[1]) && REVISION.test(replaced[2])) replacements.set(replaced[1], replaced[2]);
  }
  return { revisions, replacements };
}

/** NAMED precedes proof. Replaced cuts remain named; only retention excludes them. */
export async function readNamedQaCuts({ stateDir }) {
  return [...(await readQaCutRecords({ stateDir })).revisions];
}

export async function isNamedQaCut({ stateDir, revision }) {
  if (!REVISION.test(revision ?? '')) return false;
  return (await readNamedQaCuts({ stateDir })).includes(revision);
}

/** Retain the current verified commit alongside the host's recent explicit cut names. */
export async function readRetainedNamedQaCuts({ repoDir, stacksRoot, env = process.env }) {
  // Remote commands carry the controller's already-read result. Mirrors have
  // no naming authority and must not re-derive it from their own Stack state.
  if (env[RETAINED_QA_CUTS_ENV]) return new Set(JSON.parse(env[RETAINED_QA_CUTS_ENV]));
  let verified = null;
  if (repoDir) {
    const { canResolveSourceRevisions } = await import('../build/source_revision_selection.mjs');
    if (await canResolveSourceRevisions({ repoDir, env })) verified = await readVerifiedQaRevision({ repoDir, log: () => {} });
  }
  const { readdir } = await import('node:fs/promises');
  const stacks = await readdir(stacksRoot, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const cuts = await Promise.all(stacks.filter(entry => entry.isDirectory()).map(async entry => {
    const stateDir = join(stacksRoot, entry.name, 'qa-green');
    const [{ revisions, replacements }, green] = await Promise.all([
      readQaCutRecords({ stateDir }), verified ? null : readQaGreen({ stateDir }),
    ]);
    const live = [...revisions].filter(revision => !replacements.has(revision));
    return [...live.slice(-2), ...(green ? [green.revision] : [])];
  }));
  return new Set([...cuts.flat(), ...(verified ? [verified] : [])]);
}

/** Systemic's naming command uses the existing cut log and lock, never the proven pointer. */
export async function nameQaCut({ repoDir, stateDir, ref, replaces }) {
  const revision = await resolveCutCommit(repoDir, ref);
  if (!revision) throw new Error('cut naming requires a resolvable commit SHA');
  const replaced = replaces === undefined ? null : await resolveCutCommit(repoDir, replaces);
  if (replaces !== undefined && !replaced) throw new Error('cut replacement requires a resolvable commit SHA');
  if (replaced === revision) throw new Error('a cut cannot replace itself');
  await mkdir(stateDir, { recursive: true });
  await withWorkspaceBundleLock(async () => {
    const { revisions, replacements } = await readQaCutRecords({ stateDir });
    if (replaced && !revisions.has(replaced)) throw new Error('the replaced cut must already be named');
    const at = new Date().toISOString();
    let records = revisions.has(revision) ? '' : `${at} NAMED rev=${revision}\n`;
    if (replaced && replacements.get(replaced) !== revision) records += `${at} REPLACED rev=${replaced} by=${revision}\n`;
    if (records) await appendFile(join(stateDir, 'checks.log'), records);
  }, { lockPath: join(stateDir, 'check.lock') });
  return { revision };
}

/** Admission is controller-owned; workers consume this result without consulting their own cut logs. */
export async function admitQaUiExport({ repoDir, stateDir, revision, candidateReason, functionalQa = false, env = process.env, log = console.log }) {
  const reason = String(candidateReason ?? '').trim();
  if (reason && REVISION.test(revision?.revision ?? '')) {
    const { userInfo } = await import('node:os');
    await log(JSON.stringify({ event: 'ui_export_candidate', requester: env.USER || env.USERNAME || userInfo().username,
      revision: revision.revision, overlayDigest: revision.overlayDigest ?? null, reason, functionalQa }));
    return { revision: revision.revision, candidate: true, functionalQa };
  }
  stateDir ??= await resolveQaGreenStateDir({ repoDir, env });
  if (!revision?.overlayDigest && await isNamedQaCut({ stateDir, revision: revision?.revision })) {
    return { revision: revision.revision, candidate: false, functionalQa };
  }
  const { projectBorrowedExpoWebappEnv } = await import('../runtime/shared/borrowed_expo.mjs');
  const borrowed = await projectBorrowedExpoWebappEnv({ rootDir: repoDir,
    consumerStackName: env.HAPPIER_STACK_STACK || 'source-qa', producerStackName: env.HAPPIER_STACK_EXPO_SOURCE_STACK,
    env: { ...env, HAPPIER_WEBAPP_URL: '' } });
  let borrowedUrl = '';
  if (borrowed.HAPPIER_WEBAPP_URL) {
    const url = new URL(borrowed.HAPPIER_WEBAPP_URL);
    url.searchParams.set('happier_hmr', '0');
    borrowedUrl = ` (${url})`;
  }
  const nextAction = `Use --ui=borrowed with ?happier_hmr=0${borrowedUrl} for functional and visual QA, or name the cut with qa_green.mjs --name <revision>.`;
  throw Object.assign(new Error(`[source-ui] export requires a named cut (rev=${revision?.revision ?? 'unresolved'}). ${nextAction}`), {
    code: 'source_ui_export_not_named_cut', component: 'ui', sourceStack: env.HAPPIER_STACK_STACK || 'source-qa',
    reason: revision?.overlayDigest ? 'source_overlay_not_named_cut' : 'revision_not_named_cut', nextAction,
  });
}

/**
 * Check HEAD once. `check(revision)` returns the reload verdict (`status`, `check`, `durationMs`).
 * Every verdict is appended to checks.log; a READY one moves green forward (never backwards: a
 * rewound HEAD proven later is not newer than the green it descends from).
 */
export async function runQaGreenPass({ repoDir, stateDir, check, ready = async () => true, log = () => {} }) {
  const head = await git(repoDir, ['rev-parse', 'HEAD']);
  const last = await readJsonIfExists(join(stateDir, 'checked.json')).catch(() => null);
  if (last?.revision === head) return { revision: head, skipped: true };
  if (!await ready(head)) {
    log(`[qa-green] waiting for a green runtime entry verdict for ${head}`);
    return { revision: head, status: 'UNAVAILABLE' };
  }
  await mkdir(stateDir, { recursive: true });
  const startedAt = Date.now();
  const verdict = await check(head);
  const durationMs = verdict.durationMs ?? Date.now() - startedAt;
  const status = verdict.status === 'READY' ? 'READY' : verdict.status === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'NOT_READY';
  await appendFile(join(stateDir, 'checks.log'), `${new Date().toISOString()} ${status} rev=${head}`
    + `${verdict.check ? ` check=${verdict.check}` : ''}${verdict.code ? ` code=${verdict.code}` : ''} ms=${durationMs}\n`);
  // An unavailable checker proved nothing about HEAD: the next kick checks it again.
  if (status === 'UNAVAILABLE') { log(`[qa-green] checker unavailable for ${head}: ${verdict.code ?? 'unknown'}`); return { revision: head, status }; }
  await writeJsonAtomic(join(stateDir, 'checked.json'), { revision: head, status, at: new Date().toISOString() });
  const green = await readQaGreen({ stateDir });
  if (status === 'READY' && (!green || await isAncestor(repoDir, green.revision, head))) {
    await writeJsonAtomic(join(stateDir, 'green.json'), { revision: head, checkedAt: new Date().toISOString(), durationMs });
    log(`[qa-green] green ${head}`);
  } else log(`[qa-green] ${status} ${head}${verdict.check ? ` (${verdict.check})` : ''}; green stays ${green?.revision ?? 'unset'}`);
  return { revision: head, status };
}

/** Reload the checker bed at `revision` with `--verify` and return its verdict line. The reload's own owners bound it
 * (admission owns preparation, the start's readiness budget bounds readiness and the verify probes); `signal` is the
 * checker's cancellation: it stops the reload's process group and reports a check that proved nothing. */
export async function checkRevisionOnBed({ repoDir, stackName, revision, env = process.env, signal }) {
  const { resolveStacksStorageRoot } = await import('../utils/stack/repo_stack_identity.mjs');
  const bedDir = join(resolveStacksStorageRoot(env), stackName);
  if (!existsSync(join(bedDir, 'env'))) return { status: 'UNAVAILABLE', code: 'checker_stack_missing' };
  // `stack qa-bed create` seeds and signs the bed in after its first start; a bed whose create stopped earlier can only
  // fail at sign-in, which says nothing about this revision.
  if (!existsSync(join(bedDir, 'qa-bed', 'seed.json'))) return { status: 'UNAVAILABLE', code: 'checker_bed_not_seeded' };
  // The bed's own env selects everything; a committer's stack selection (HAPPIER_STACK_*) must not leak in.
  const childEnv = Object.fromEntries(Object.entries(env).filter(([name]) => !/^(GIT_(INDEX_FILE|DIR|WORK_TREE|COMMON_DIR)|HAPPIER_STACK_)/.test(name)
    || name === 'HAPPIER_STACK_STORAGE_DIR'));
  if (signal?.aborted) return { status: 'UNAVAILABLE', code: 'check_cancelled' };
  // Its own process group, so cancellation reaches the whole reload (remote transport included), not just its launcher.
  const child = spawn(process.execPath, [join(repoDir, 'apps/stack/scripts/repo_local.mjs'), 'stack', 'start', stackName,
    '--runtime=source', '--restart', '--verify', '--no-ui', `--rev=${revision}`], { cwd: repoDir, env: childEnv, detached: true, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', chunk => { out += chunk; process.stdout.write(chunk); });
  const exited = new Promise(resolveExit => { child.once('error', () => resolveExit(null)); child.once('close', resolveExit); });
  const cancel = () => { void import('../utils/proc/proc.mjs').then(({ killProcessTree }) => killProcessTree(child, 'SIGTERM')); };
  signal?.addEventListener('abort', cancel, { once: true });
  const code = await exited.finally(() => signal?.removeEventListener('abort', cancel));
  if (signal?.aborted) return { status: 'UNAVAILABLE', code: 'check_cancelled' };
  let verdict = null;
  for (const line of out.split('\n')) {
    try { const parsed = JSON.parse(line); if (parsed?.status === 'READY' || parsed?.status === 'NOT_READY') verdict = parsed; } catch { /* reload log lines */ }
  }
  return verdict ?? { status: 'UNAVAILABLE', code: `verify_no_verdict_exit_${code}` };
}

async function resolveCutCommit(repoDir, ref) {
  const revision = await git(repoDir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).catch(error => {
    if (error.code === 1) return '';
    throw error;
  });
  return REVISION.test(revision) && revision.startsWith(ref) ? revision : null;
}

async function reportCutFailure({ repoDir, stateDir, board, revision, phase, ruling, log }) {
  const incumbent = await readQaGreen({ stateDir });
  const at = new Date().toISOString();
  const checked = await readJsonIfExists(join(stateDir, 'checked.json')).catch(() => null);
  if (checked?.revision === revision && checked.phase === phase && checked.ruling === ruling) return 1;
  await appendFile(join(stateDir, 'checks.log'), `${at} NOT_READY rev=${revision} phase=${phase}\n`);
  log(`[qa-green] ${revision} ${phase}; green stays ${incumbent?.revision ?? 'unset'}`);
  if (!board) return 1;
  const scratch = await mkdtemp(join(stateDir, 'report-'));
  try {
    const entry = join(scratch, 'entry.md');
    await writeFile(entry, `### ${at.slice(0, 16).replace('T', ' ')} UTC — P03-COMMIT-CHECKS → Systemic, P03 ORCH — URGENT — QA cut ${revision} ${phase}\n\n`
      + 'affects: qa-green\n\n' + (ruling ? `Systemic ruling: ${ruling}\n\n` : '')
      + `Green pointer retained at ${incumbent?.revision ?? 'unset'}.\n`);
    await postBoardEntry(board, entry, { repo: repoDir });
    await writeJsonAtomic(join(stateDir, 'checked.json'), { revision, status: 'NOT_READY', phase, ruling, at });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  return 1;
}

async function reconcileBoardCut({ repoDir, stateDir, log }) {
  // The ref is already proven by ROLLING-CHECKS; never mirror it into another writable pointer.
  if (await readVerifiedQaRevision({ repoDir, log })) return 0;
  const head = await git(repoDir, ['rev-parse', 'HEAD']);
  const board = join(repoDir, BOARD_PATH);
  const content = await readFile(board, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  const ruling = content === null ? null : readBoardGreenPointer(content);
  const fail = (revision, phase) => reportCutFailure({
    repoDir, stateDir, board: ruling ? board : null, revision, phase, ruling: ruling?.subject, log,
  });
  if (content === null) return fail(head, 'board_unavailable');
  if (!ruling) return fail(head, 'missing_systemic_ruling');
  const revision = await resolveCutCommit(repoDir, ruling.revision);
  if (!revision) return fail(ruling.revision, 'unresolved_cut_revision');
  if (!await isAncestor(repoDir, revision, head)) return fail(revision, 'cut_not_on_head');

  const green = await readQaGreen({ stateDir });
  if (green?.revision === revision && green.proof) return 0;
  if (green && !await isAncestor(repoDir, green.revision, revision)) return fail(revision, 'cut_would_rewind_green');
  const checkedAt = new Date().toISOString();
  await appendFile(join(stateDir, 'checks.log'), `${checkedAt} READY rev=${revision} phase=systemic_ruling\n`);
  await writeJsonAtomic(join(stateDir, 'checked.json'), { revision, status: 'READY', at: checkedAt });
  await writeJsonAtomic(join(stateDir, 'green.json'), { revision, checkedAt, proof: ruling.subject });
  log(`[qa-green] green ${revision} from Systemic's Board ruling`);
  return 0;
}

export async function runQaGreenRolling({ repoDir, env = process.env, log = message => console.error(message) }) {
  const stateDir = await resolveQaGreenStateDir({ repoDir, env });
  await mkdir(stateDir, { recursive: true });
  // A queued invocation reads the producer's current ref, or the legacy Board fallback.
  return await withWorkspaceBundleLock(() => reconcileBoardCut({ repoDir, stateDir, log }), {
    lockPath: join(stateDir, 'check.lock'),
  });
}

/** An explicit diagnostic bed with its own state. */
async function runLegacyQaGreenBed({ repoDir, env = process.env, stackName = env.HAPPIER_STACK_QA_GREEN_STACK || DEFAULT_QA_GREEN_STACK,
  signal, check = revision => checkRevisionOnBed({ repoDir, stackName, revision, env, signal }), log = message => console.error(message) }) {
  const stateDir = join(await resolveQaGreenStateDir({ repoDir, env }), 'legacy-bed');
  const { readRollingRuntimeEntryVerdict } = await import('../../../../scripts/workspaces/commitPackageTypecheck.mjs');
  const ready = async revision => {
    const verdict = readRollingRuntimeEntryVerdict({ repo: repoDir, env });
    return verdict?.revision === revision && verdict.status === 'GREEN';
  };
  for (;;) {
    let last;
    try {
      await withWorkspaceBundleLock(async () => {
        do last = await runQaGreenPass({ repoDir, stateDir, check, ready, log });
        while (!last.skipped && last.status !== 'UNAVAILABLE');
      }, { lockPath: join(stateDir, 'check.lock'), timeoutMs: null, wait: false });
    } catch (error) {
      if (error?.code === WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE) return 0; // the holder re-reads HEAD before it lets go
      throw error;
    }
    if (last?.status === 'UNAVAILABLE') return 1;
    // Closes the window between the holder's last HEAD read and its release.
    const checked = await readJsonIfExists(join(stateDir, 'checked.json')).catch(() => null);
    if (checked?.revision === await git(repoDir, ['rev-parse', 'HEAD'])) return 0;
  }
}

/** The rolling HEAD and legacy Board writers schedule the same reconciler. */
export async function kickQaGreenCheck({ repoDir, env = process.env }) {
  const stateDir = await resolveQaGreenStateDir({ repoDir, env });
  await mkdir(stateDir, { recursive: true });
  const descriptor = await open(join(stateDir, 'runs.log'), 'a');
  try {
    const childEnv = { ...env };
    for (const name of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete childEnv[name];
    const child = spawn(process.execPath, [self, '--rolling', resolve(repoDir)], { cwd: repoDir, env: childEnv, detached: true,
      stdio: ['ignore', descriptor.fd, descriptor.fd] });
    await once(child, 'spawn');
    child.unref();
  } finally { await descriptor.close(); }
  return `QA green check kicked; verdicts in ${join(stateDir, 'checks.log')}`;
}

if (process.argv[1] === self) {
  const [command, ...args] = process.argv.slice(2);
  try {
    let replaces;
    if (command === '--name' && args.includes('--replaces')) {
      const index = args.indexOf('--replaces');
      if (!args[index + 1]) throw new Error('--replaces requires a commit SHA');
      [, replaces] = args.splice(index, 2);
    }
    const [firstArg, secondArg] = args;
    const repoDir = resolve((command === '--name' ? secondArg : firstArg) ?? process.cwd());
    if (command === '--name') console.log(JSON.stringify(await nameQaCut({ repoDir,
      stateDir: await resolveQaGreenStateDir({ repoDir }), ref: firstArg, replaces })));
    else if (command === '--rolling') process.exitCode = await runQaGreenRolling({ repoDir });
    else if (command === '--legacy-bed') {
      // Stopping the checker (TERM/INT) cancels its check: the reload stops, nothing is proven, the lock is released.
      const cancellation = new AbortController();
      for (const name of ['SIGTERM', 'SIGINT']) process.once(name, () => cancellation.abort());
      process.exitCode = await runLegacyQaGreenBed({ repoDir, signal: cancellation.signal });
    }
    else if (command === '--kick') console.log(await kickQaGreenCheck({ repoDir }));
    else if (command === '--show') console.log(JSON.stringify(await readQaGreen({ repoDir, stateDir: await resolveQaGreenStateDir({ repoDir }) })));
    else { console.error('usage: qa_green.mjs --name <revision> [--replaces <old-revision>] [repoDir] | --show | --kick | --rolling | --legacy-bed [repoDir]'); process.exitCode = 2; }
  } catch (error) {
    console.error(`[qa-green] ${error?.message ?? error}`);
    process.exitCode = 2;
  }
}
