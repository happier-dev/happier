import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import { BOARD_PATH, liveBoardArchives, readBoardEntries } from '../../../../../scripts/board/postBoardEntry.mjs';

const dayMs = 24 * 60 * 60 * 1000;
const roots = ['.project/tmp', '.happier/design-lab', '.happier/qa'];
const permanentRoots = new Set(['parked', 'worktree-patches', 'worktree-archive-1114']);
const p03Directory = '.project/tmp/p03-perf-areas';
const p03Ledger = p03Directory + '/P03-LEDGER.md';
const closed = /^\s*(?:[-*]\s*)?(?:\*\*)?(?:DONE|VERIFIED_COMPLETE|COMPLETED|LANDED|CLOSED|SUPERSEDED|CANCELLED|RETIRED)\b(?!\s*[-–—]\s*pending)/im;
const open = /\b(?:wip|in.progress|in.flight|active|running|blocked|pending|queued|verify|owed|todo|decide|resumed?|planned|parked)\b/i;
const custody = /(?:^|[-_.])(?:sessions?|transcripts?|rollout|(?:cli|agent|identity|happier)[-_]?home|codex|claude|gemini|opencode|connected-services|agent[-_]logs?)(?:[-_.]|$)|\.(?:jsonl|ndjson)(?:\.|$)/i;
const database = /^(?:pgdata|postgres(?:ql)?|database|databases|dumps?|server-light|server-light-data)$|(?:\.(?:db[23]?|sqlite[23]?|sql|dump|rdb)(?:[.\-]|$))/i;
const retainedName = /\.(?:md|patch|diff|bundle|msg)$|^report(?:[.-]|$)|^disk-reclaim-/i;
const capture = /\.(?:png|jpe?g|gif|webp|avif|bmp|mp4|m4v|mov|webm|avi|har|trace|cpuprofile|heapsnapshot|asciinema|cast)$|(?:^|[-_.])trace(?:[-_.][\w-]+)?\.zip$/i;
const output = /^(?:node_modules|dist|build|out|coverage|\.next|\.expo|\.turbo)$/i;
const opaqueArchive = /\.(?:zip|tar|gz|bz2|xz|zst|7z|rar|tgz|tbz2)$/i;

function absent(error) {
  if (error.code === 'ENOENT' || error.code === 'ESRCH') return undefined;
  throw error;
}

function readText(path) {
  const stat = fs.lstatSync(path, { throwIfNoEntry: false });
  return stat?.isFile() ? fs.readFileSync(path, 'utf8') : '';
}

function tokens(text) {
  return text.toLowerCase().match(/[\w-]+/g) ?? [];
}

async function readLaneActivity(repo, now) {
  const boardPath = join(repo, BOARD_PATH);
  const board = readText(boardPath);
  if (!board) return undefined;
  const active = new Set();
  const activeLaneIds = new Set();
  const finished = new Set();
  const cutoff = now - 7 * dayMs;
  const since = new Date(cutoff).toISOString().slice(0, 10);
  for (const content of [board, ...(await liveBoardArchives(boardPath, cutoff)).map(readText)]) {
    for (const { heading, sender, entries, kind, subject, body } of readBoardEntries(content)) {
      if (kind === 'RESULT' && closed.test(subject)) finished.add(sender.toLowerCase());
      if (heading.slice(4, 14) >= since) {
        for (const token of tokens([heading, ...body].join('\n'))) active.add(token);
        for (const name of [sender, ...entries.flatMap(entry => [...entry.names])]) {
          activeLaneIds.add(name.toLowerCase());
        }
      }
    }
  }

  const ledger = readText(join(repo, p03Ledger));
  function readRows(text) {
    let history = false;
    for (const line of text.split('\n')) {
      if (/^#{1,2} /.test(line)) history = /\b(?:history|archive|completed|closed)\b/i.test(line);
      if (history || !/^(?:[-*] |\|)/.test(line) || !open.test(line)) continue;
      for (const token of tokens(line)) active.add(token);
      const lane = line.replace(/^(?:[-*] |\|)/, '').split('|', 1)[0].trim();
      activeLaneIds.add(lane.toLowerCase());
    }
  }
  readRows(ledger);
  const plans = [join(repo, '.project/plans')];
  for (const dir of plans) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      if (entry.isDirectory() && !/^(?:_?historical|archives?|board-archive|node_modules|evidence|qa)$/i.test(entry.name)) plans.push(file);
      if (entry.isFile() && /(?:^TRACKING|ledger).*\.md$/i.test(entry.name)) readRows(readText(file));
    }
  }
  // The ledger uses both repo-relative paths and bare evidence filenames.
  // Match by final component so an ambiguous relative pointer keeps all matches.
  const pointers = ledger.match(/[\w.@+~-]+(?:\/[\w.@+~-]+)+\/?|[\w@+~-]+\.[\w.-]+/g) ?? [];
  const ledgerNames = new Set(pointers.map(pointer => basename(pointer).toLowerCase()));
  return { active, activeLaneIds, finished, ledger, ledgerNames };
}

function laneActive(name, activity) {
  const key = name.toLowerCase();
  if (activity.active.has(key) || activity.activeLaneIds.has(key)) return true;
  for (const separator of key.matchAll(/[-_.]/g)) {
    if (activity.activeLaneIds.has(key.slice(0, separator.index))) return true;
  }
  return false;
}

// Procfs is the only process boundary for this category. Read cwd/fd links
// only. The bounded privileged read handles nondumpable processes. Unlink
// and permission changes always run as the maintenance user.
function observeHolders() {
  const paths = new Set();
  const workingDirectories = new Set();
  const inaccessible = [];
  function add(target, isCwd = false) {
    if (!target?.startsWith('/')) return;
    let path = target.replace(/ \(deleted\)$/, '');
    if (isCwd) workingDirectories.add(path);
    while (path !== '/') {
      paths.add(path);
      path = dirname(path);
    }
  }
  function inspect(path, read) {
    try { return read(); }
    catch (error) {
      if (error.code === 'EACCES' || error.code === 'EPERM') inaccessible.push(path);
      else absent(error);
    }
  }
  for (const pid of fs.readdirSync('/proc').filter(name => /^\d+$/.test(name))) {
    const cwd = join('/proc', pid, 'cwd');
    const fd = join('/proc', pid, 'fd');
    add(inspect(cwd, () => fs.readlinkSync(cwd)), true);
    for (const name of inspect(fd, () => fs.readdirSync(fd)) ?? []) {
      const link = join(fd, name);
      add(inspect(link, () => fs.readlinkSync(link)));
    }
  }
  if (inaccessible.length) {
    const result = spawnSync('sudo', ['-n', '--', '/usr/bin/find', ...inaccessible, '-maxdepth', '1',
      '-type', 'l', '-printf', '%p\\0%l\\0'], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
    // Processes and descriptors can exit between the two observations.
    const unavailable = result.stderr?.split('\n').filter(line => line && !line.endsWith(': No such file or directory'));
    if (result.error || result.signal || unavailable?.length || (result.status !== 0 && !result.stderr)) {
      return { paths, workingDirectories, unavailable: 'cwd/fd census incomplete', privilegedPaths: inaccessible.length };
    }
    const links = result.stdout.split('\0');
    for (let index = 0; index + 1 < links.length; index += 2) {
      add(links[index + 1], links[index].endsWith('/cwd'));
    }
  }
  return { paths, workingDirectories, privilegedPaths: inaccessible.length };
}

function inspectTree(path, { device, cutoff, collect, p03, activity, tracked }) {
  const first = fs.lstatSync(path, { throwIfNoEntry: false });
  if (!first) return undefined;
  const stack = [{ path, stat: first, inOutput: false, keep: false }];
  const inodes = new Set();
  const files = [];
  let newestMtimeMs = first.mtimeMs;
  let bytes = 0;
  let sensitive = false;
  let incomplete = false;
  while (stack.length) {
    const entry = stack.pop();
    const name = basename(entry.path);
    const stat = entry.stat ?? fs.lstatSync(entry.path, { throwIfNoEntry: false });
    if (!stat || stat.dev !== device) {
      incomplete = true;
      continue;
    }
    newestMtimeMs = Math.max(newestMtimeMs, stat.mtimeMs);
    if (stat.nlink === 1 || stat.isDirectory() || !inodes.has(stat.ino)) bytes += stat.blocks * 512;
    if (stat.nlink > 1 && !stat.isDirectory()) inodes.add(stat.ino);
    // Installed test fixtures can include transcript-like names. They still
    // require explicit evidence of disposability before any sibling is retired.
    sensitive ||= custody.test(name) || ['.git', '.happier', '.cursor', '.aider'].includes(name.toLowerCase());
    const keep = entry.keep || database.test(name) || retainedName.test(name)
      || activity.ledgerNames.has(name.toLowerCase()) || tracked.has(entry.path)
      || (p03 && laneActive(name, activity));
    if (stat.isDirectory()) {
      try {
        for (const child of fs.readdirSync(entry.path)) {
          stack.push({ path: join(entry.path, child), keep, inOutput: entry.inOutput || output.test(name) });
        }
      } catch (error) {
        if (!['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) throw error;
        incomplete = true;
      }
    } else if (collect && !keep && stat.isFile() && stat.mtimeMs < cutoff
      && (capture.test(name) || (!p03 && entry.inOutput && !opaqueArchive.test(name)))
      && !(stat.size < 1_000_000 && /\.(?:json|txt|log|csv|tsv|ya?ml|xml|html|text)$/i.test(name))) {
      files.push({ path: entry.path, stat });
    }
  }
  return { first, bytes, newestMtimeMs, sensitive, incomplete, files };
}

function laneFinished(path, activity) {
  return activity.finished.has(basename(path).toLowerCase())
    || [join(path, 'REPORT.md'), join(path, 'report.md'), path + '.md']
      .some(report => closed.test(readText(report).split('\n').slice(0, 12).join('\n')));
}

function sameObservation(a, b) {
  return b && a.dev === b.dev && a.ino === b.ino && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

export async function reclaimLaneEvidence({ repo, apply = false, writeInventory, recordRemoval, now = Date.now() }) {
  if (process.platform !== 'linux' || !fs.lstatSync(join(repo, '.git'), { throwIfNoEntry: false })?.isDirectory()) return undefined;
  const activity = await readLaneActivity(repo, now);
  if (!activity) return undefined;
  const index = spawnSync('git', ['ls-files', '-z', '--', ...roots], { cwd: repo, encoding: 'utf8' });
  if (index.error || index.status !== 0) throw new Error('Cannot observe tracked evidence paths');
  const tracked = new Set(index.stdout.split('\0').filter(Boolean).map(path => join(repo, path)));
  const cutoff = now - 7 * dayMs;
  const census = [];
  const selected = [];

  function observe(path, { device, permanent, p03 = false, grouped = false }) {
    const name = basename(path);
    const active = laneActive(name, activity);
    const finished = !active && (p03 || laneFinished(path, activity));
    const tree = inspectTree(path, { device, cutoff, collect: finished && !permanent && !grouped, p03, activity, tracked });
    if (!tree) return;
    const row = { path: relative(repo, path), bytes: tree.bytes, newestMtime: new Date(tree.newestMtimeMs).toISOString(),
      old: tree.newestMtimeMs < cutoff, active, status: null, reclaimableBytes: 0 };
    if (permanent) row.status = 'protected-root';
    else if (grouped) row.status = 'p03-ledger-hub';
    else if (active) row.status = 'board-or-ledger';
    else if (tree.sensitive) row.status = 'session-or-git-material';
    else if (tree.incomplete) row.status = 'incomplete-tree';
    else if (!row.old && !p03) row.status = 'recent';
    else if (!finished) row.status = 'unknown-owner-or-status';
    else if (!tree.files.length) row.status = 'no-eligible-captures';
    else selected.push({ path, row, tree, device, p03 });
    census.push(row);
  }

  for (const name of roots) {
    const root = join(repo, name);
    const stat = fs.lstatSync(root, { throwIfNoEntry: false });
    if (!stat?.isDirectory() || fs.realpathSync(root) !== root) continue;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const path = join(root, entry.name);
      const grouped = relative(repo, path) === p03Directory;
      observe(path, { device: stat.dev, permanent: name === '.project/tmp' && permanentRoots.has(entry.name), grouped });
      if (!grouped || !activity.ledger) continue;
      for (const child of fs.readdirSync(path, { withFileTypes: true })) {
        if (child.isDirectory() || (child.isFile() && capture.test(child.name))) {
          observe(join(path, child.name), { device: stat.dev, p03: true });
        }
      }
    }
  }

  const holders = observeHolders();
  const p03Cwd = holders.workingDirectories.has(join(repo, p03Directory));
  for (const row of census) {
    const live = holders.paths.has(join(repo, row.path)) || (p03Cwd && row.path.startsWith(p03Directory + sep));
    row.live = live ? true : holders.unavailable ? null : false;
  }
  const applicable = selected.filter(({ row, tree }) => {
    row.status = row.live === true ? 'live' : row.live === null ? 'process-census-incomplete' : 'eligible';
    if (row.status !== 'eligible') return false;
    row.reclaimableBytes = tree.files.reduce((sum, { stat }) => sum + (stat.nlink === 1 ? stat.blocks * 512 : 0), 0);
    return true;
  });
  const result = { observedAt: new Date(now).toISOString(), cutoff: new Date(cutoff).toISOString(),
    processObservation: { unavailable: holders.unavailable ?? null, privilegedPaths: holders.privilegedPaths },
    directories: census, removedPaths: 0, removedBytes: 0 };
  writeInventory?.(result);
  if (!apply) return result;

  // Re-read activity after the inventory traversal. Then verify the nominated
  // inode and parent before unlinking, including when a lane has moved a tree.
  const currentActivity = await readLaneActivity(repo, Date.now());
  if (!currentActivity) return result;
  for (const { path, row, tree, device, p03 } of applicable) {
    if (laneActive(basename(path), currentActivity) || (p03 ? !currentActivity.ledger : !laneFinished(path, currentActivity))
      || !sameObservation(tree.first, fs.lstatSync(path, { throwIfNoEntry: false }))) continue;
    const currentTree = inspectTree(path, { device, cutoff, collect: true, p03, activity: currentActivity, tracked });
    if (!currentTree || currentTree.incomplete || currentTree.sensitive || (!p03 && currentTree.newestMtimeMs >= cutoff)) continue;
    const currentFiles = new Set(currentTree.files.map(file => file.path));
    for (const file of tree.files) {
      if (!currentFiles.has(file.path)) continue;
      const parent = dirname(file.path);
      try {
        if (fs.realpathSync(parent) !== parent || !sameObservation(file.stat, fs.lstatSync(file.path, { throwIfNoEntry: false }))) continue;
        const mode = fs.statSync(parent).mode & 0o7777;
        if (!(mode & 0o200)) fs.chmodSync(parent, mode | 0o200);
        try {
          fs.unlinkSync(file.path);
          const bytes = file.stat.nlink === 1 ? file.stat.blocks * 512 : 0;
          result.removedPaths++;
          result.removedBytes += bytes;
          recordRemoval?.({ path: relative(repo, file.path), bytes, logicalBytes: file.stat.size, lane: row.path });
        } finally {
          if (!(mode & 0o200)) fs.chmodSync(parent, mode);
        }
      } catch (error) { absent(error); }
    }
  }
  return result;
}
