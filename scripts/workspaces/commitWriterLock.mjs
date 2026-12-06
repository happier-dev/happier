import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmSync,
  writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { gitIn } from './commitProducerClosure.mjs';
import { syncPublishedIndex } from './commitSharedIndex.mjs';

export function commitGateLockPath(repo) {
  const common = gitIn(repo)(['rev-parse', '--path-format=absolute', '--git-common-dir']).trim();
  return join(common, 'p03-commit-partial.lock');
}

async function flock(repo, fd, flags) {
  const child = spawn('flock', [...flags, '3'], { cwd: repo, stdio: ['ignore', 'ignore', 'inherit', fd] });
  const [code, signal] = await once(child, 'exit');
  if (code === 1 && flags.includes('-n')) return false;
  if (code !== 0) throw new Error(`commit gate: flock failed (${signal ?? code})`);
  return true;
}

function readRecord(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function openTicket(dir) {
  try { return openSync(join(dir, 'writer'), 'r+'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

/** The record exists only while this admitted writer is waiting or landing. Its
 * flock releases if the process dies, even if the pathname survives the writer.
 */
export async function withCommitLock(options, run) {
  const { repo, ref = 'HEAD' } = options;
  const git = gitIn(repo);
  const checkout = git(['rev-parse', '--symbolic-full-name', 'HEAD']).trim();
  const scopeRef = ref === 'HEAD' ? checkout : git(['rev-parse', '--symbolic-full-name', ref]).trim();
  const updatesCheckout = checkout === scopeRef && git(['rev-parse', '--is-bare-repository']).trim() === 'false';
  let published;
  const moveRef = ({ commit, head, reason }) => {
    git(['update-ref', '-m', reason, ref, commit, head]);
    if (updatesCheckout) published = { commit, base: head };
  };
  try {
    return await withPreparedCommitLock({ ...options, ref, git, scopeRef, moveRef }, run);
  } finally {
    if (published) {
      try {
        const count = await syncPublishedIndex({ repo, checkout, ...published });
        if (count) console.error(`shared index: realigned ${count} entries`);
      } catch (error) {
        console.error(`WARNING HSTACK_SHARED_INDEX_SYNC_FAILED after ${published.commit}: ${error.message}`);
      }
    }
  }
}

async function withPreparedCommitLock({ repo, ref, git, scopeRef, moveRef, label = 'commit-gate', arrival, plan,
  onPublishedHold, restoresHead, refresh }, run) {
  const currentHead = () => git(['rev-parse', '--verify', ref]).trim();
  const withoutLock = async () => await run(moveRef, plan && await plan());
  if (process.platform === 'win32') return await withoutLock();

  const path = commitGateLockPath(repo);
  const queue = `${path}.writers`;
  mkdirSync(queue, { recursive: true, mode: 0o700 });
  const draft = mkdtempSync(join(queue, '.writer-'));
  const ticket = openSync(join(draft, 'writer'), 'wx+', 0o600);
  const at = Number(arrival);
  const arrived = String(Number.isSafeInteger(at) && at > 0 ? at : Date.now()).padStart(16, '0');
  // Keep the existing sortable ticket spelling so writers already waiting see the priority too.
  const priorityPrefix = '0'.repeat(16);
  const suffix = basename(draft).slice('.writer-'.length);
  const priorityName = `${priorityPrefix}-${arrived}${suffix}`;
  let name = restoresHead ? priorityName : `${arrived}-${suffix}`;
  let dir = draft;
  let mark;
  let lock;
  let lockedAt;
  try {
    try { await flock(repo, ticket, ['-x', '-n']); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      process.stderr.write('commit gate: no flock on this host; plain compare-and-swap\n');
      return await withoutLock();
    }
    writeFileSync(ticket, JSON.stringify({ repo, ref: scopeRef, restoresHead }));
    renameSync(draft, join(queue, name));
    dir = join(queue, name);

    const tickets = () => readdirSync(queue).filter(entry => /^\d{16}-\w+$/u.test(entry));
    const pendingPredecessor = () => tickets().sort().find(entry => {
      if (entry >= name) return false;
      let record;
      // A live writer rewrites its ticket in place when it is promoted, so a concurrent reader
      // can see a partial file. Only a live writer is ever mid-write: treat it as pending.
      try { record = readRecord(join(queue, entry, 'writer')); }
      catch (error) { if (error instanceof SyntaxError) return true; throw error; }
      return record?.repo === repo && record.ref === scopeRef &&
        (!entry.startsWith(priorityPrefix) || record.restoresHead);
    });
    const pruneTicket = async (entry, wait) => {
      const waiting = join(queue, entry);
      const fd = openTicket(waiting);
      if (fd === undefined) return;
      try {
        if (await flock(repo, fd, wait ? ['-s'] : ['-x', '-n'])) rmSync(waiting, { recursive: true, force: true });
      } finally { closeSync(fd); }
    };

    // Dead ordinary writers never delay a live writer. Reap their records outside the ref lock.
    for (const entry of tickets()) {
      if (entry < name && !entry.startsWith(priorityPrefix)) await pruneTicket(entry, false);
    }
    let prepared;
    for (;;) {
      const predecessor = pendingPredecessor();
      if (predecessor) {
        await pruneTicket(predecessor, true);
        continue;
      }
      // Judge the packet when it reaches the front. Admission stays outside the ref lock.
      if (plan && !prepared) prepared = await plan();

      lock = openSync(path, 'a');
      const waitingAt = performance.now();
      await flock(repo, lock, ['-x']);
      lockedAt = performance.now();
      if (!pendingPredecessor()) {
        if (plan) console.error(`commit gate: ref lock acquisition ${Math.round(lockedAt - waitingAt)} ms`);
        const head = plan && currentHead();
        if (plan && prepared.head !== head) {
          prepared = refresh && await refresh(prepared, head);
          if (!prepared) {
            // Reserve the next publication turn using the same ticket that
            // already protects verified HEAD repairs. Keep admission outside flock.
            if (refresh && name !== priorityName) {
              writeFileSync(join(dir, 'writer'), JSON.stringify({ repo, ref: scopeRef, restoresHead: true }));
              renameSync(dir, join(queue, priorityName));
              name = priorityName;
              dir = join(queue, name);
            }
            console.error(refresh
              ? 'commit gate: prepared ref moved; priority recheck before publication'
              : 'commit gate: prepared ref moved; rechecking before publication');
          }
        }
        if (!plan || prepared) break;
      }
      closeSync(lock);
      lock = undefined;
      lockedAt = undefined;
    }
    mark = `${path}.holder`;
    writeFileSync(mark, `pid=${process.pid} since=${new Date().toISOString().slice(11, 19)}Z msg=${label}\n`);
    return await run(moveRef, prepared);
  } finally {
    try { if (mark) rmSync(mark, { force: true }); }
    finally {
      if (lock !== undefined) closeSync(lock);
      const holdMs = lockedAt === undefined ? undefined : performance.now() - lockedAt;
      try { rmSync(dir, { recursive: true, force: true }); }
      finally { closeSync(ticket); }
      if (holdMs !== undefined && mark) onPublishedHold?.(holdMs);
    }
  }
}
