import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import { BOARD_PATH, liveBoardArchives, readBoardEntries } from '../../../../../scripts/board/postBoardEntry.mjs';

const dayMs = 24 * 60 * 60 * 1000;
const boardActivityMs = 72 * 60 * 60 * 1000;
const roots = ['.project/tmp', '.happier/design-lab', '.happier/qa'];
const permanentRoots = new Set(['parked', 'worktree-patches', 'worktree-archive-1114']);
const p03Directory = '.project/tmp/p03-perf-areas';
const p03Ledger = p03Directory + '/P03-LEDGER.md';
const terminalLedgerStatus = /^(?:DONE|SUPERSEDED|CLOSED)\b/i;
const custodyDirectory = /^(?:sessions?|transcripts?|rollouts?|(?:cli|agent|identity|happier)[-_]?homes?|connected-services|agent[-_]logs?|\.(?:codex|claude|gemini|opencode|happier|cursor|aider))$/i;
const custodyFile = /\.(?:jsonl|ndjson)(?:\.|$)|^(?:transcript|rollout|session)(?:[-_.]|\d).*\.(?:log|json|txt)(?:\.|$)|^\.(?:codex|claude|gemini|opencode|happier|cursor|aider)(?:[.-]|$)/i;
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

function readLedgerRows(text, { p03 = false, active }) {
  const cells = line => line.trim().slice(1).replace(/\|$/, '').split('|')
    .map(cell => cell.trim().replace(/^[*`_]+|[*`_]+$/g, '').trim());
  function record(lane, status, history) {
    if (lane && status && status !== '-' && !history && !terminalLedgerStatus.test(status)) active.add(lane.toLowerCase());
  }
  let history = false;
  let table;
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (/^#{1,2} /.test(line)) history = /\b(?:history|archives?|completed|closed)\b/i.test(line);
    if (line.startsWith('|')) {
      const row = cells(line);
      const divider = lines[index + 1]?.trim();
      if (divider?.startsWith('|') && cells(divider).every(cell => /^:?-{2,}:?$/.test(cell))) {
        const lane = row.findIndex(cell => /^lane\b/i.test(cell));
        const status = row.findIndex(cell => /^(?:status|state|verdict)$/i.test(cell));
        table = lane >= 0 && status >= 0 ? { lane, status } : undefined;
        index++;
      } else if (table) {
        record(row[table.lane], row[table.status], history);
      }
    } else {
      table = undefined;
      if (!p03 || !/^[-*] /.test(line) || !line.includes('|')) continue;
      // P03's lane rows declare lane | run | state | scope.
      const [lane, , status] = cells('|' + line.slice(2));
      record(lane, status, history);
    }
  }
}

async function readLaneActivity(repo, now) {
  const boardPath = join(repo, BOARD_PATH);
  const board = readText(boardPath);
  if (!board) return undefined;
  const active = new Set();
  const cutoff = now - boardActivityMs;
  for (const content of [board, ...(await liveBoardArchives(boardPath, cutoff)).map(readText)]) {
    for (const { heading, sender } of readBoardEntries(content)) {
      const date = /^### (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC — /.exec(heading);
      const posted = date ? Date.parse(`${date[1]}T${date[2]}:00Z`) : NaN;
      if (posted >= cutoff && posted <= now) active.add(sender.toLowerCase());
    }
  }

  const ledger = readText(join(repo, p03Ledger));
  readLedgerRows(ledger, { p03: true, active });
  for (const name of ['TRACKING.md', '.project/TRACKING.md', p03Directory + '/TRACKING.md']) {
    readLedgerRows(readText(join(repo, name)), { active });
  }
  const plans = [join(repo, '.project/plans')];
  for (const dir of plans) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      if (entry.isDirectory() && !/^(?:\.|_?historical$|archives?$|board-archive$|node_modules$|evidence$|eval$|qa$)/i.test(entry.name)) plans.push(file);
      if (entry.isFile() && entry.name === 'TRACKING.md') readLedgerRows(readText(file), { active });
    }
  }
  // The ledger uses both repo-relative paths and bare evidence filenames.
  // Match by final component so an ambiguous relative pointer keeps all matches.
  const pointers = ledger.match(/[\w.@+~-]+(?:\/[\w.@+~-]+)+\/?|[\w@+~-]+\.[\w.-]+/g) ?? [];
  const ledgerNames = new Set(pointers.map(pointer => basename(pointer).toLowerCase()));
  return { active, ledger, ledgerNames };
}

function laneActive(name, activity, p03) {
  const key = name.toLowerCase();
  if (activity.active.has(key)) return true;
  if (!p03) return false;
  for (const separator of key.matchAll(/[-_.]/g)) {
    if (activity.active.has(key.slice(0, separator.index))) return true;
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

function gitProbe(cwd, args) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
}

function inspectWorktree(path, repo, v03) {
  const status = gitProbe(path, ['status', '--short', '--untracked-files=all']);
  if (status.status !== 0) return { reason: 'Git status unavailable' };
  if (status.stdout) return { reason: 'uncommitted work', status: status.stdout.trimEnd().split('\n') };
  const head = gitProbe(path, ['rev-parse', '--verify', 'HEAD']);
  if (!v03 || head.status !== 0) return { reason: 'Git comparison unavailable' };
  const installedHead = head.stdout.trim();
  const landed = gitProbe(repo, ['merge-base', '--is-ancestor', installedHead, v03]);
  if (landed.status !== 0) return { reason: 'HEAD not proven landed on v0.3', head: installedHead };
  const files = gitProbe(path, ['ls-files', '-z']);
  if (files.status !== 0) return { reason: 'Git index unavailable' };
  return { tracked: new Set(files.stdout.split('\0').map(file => join(path, file))) };
}

function inspectTree(path, { repo, v03, device, cutoff, collect, p03, activity, tracked }) {
  const first = fs.lstatSync(path, { throwIfNoEntry: false });
  if (!first) return undefined;
  const stack = [{ path, stat: first, inOutput: false, keep: false, tracked }];
  const inodes = new Set();
  const files = [];
  let newestMtimeMs = first.mtimeMs;
  let bytes = 0;
  const worktrees = [];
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
    let keep = entry.keep || name === '.git' || database.test(name) || retainedName.test(name)
      || activity.ledgerNames.has(name.toLowerCase()) || tracked.has(entry.path) || entry.tracked.has(entry.path)
      || laneActive(name, activity, p03);
    let worktreeTracked = entry.tracked;
    if (stat.isDirectory()) {
      keep ||= custodyDirectory.test(name);
      if (collect && !keep && fs.lstatSync(join(entry.path, '.git'), { throwIfNoEntry: false })) {
        const worktree = inspectWorktree(entry.path, repo, v03);
        if (worktree.reason) {
          keep = true;
          worktrees.push({ path: relative(repo, entry.path), ...worktree });
        } else {
          worktreeTracked = worktree.tracked;
        }
      }
      try {
        for (const child of fs.readdirSync(entry.path)) {
          stack.push({ path: join(entry.path, child), keep, inOutput: entry.inOutput || output.test(name), tracked: worktreeTracked });
        }
      } catch (error) {
        if (!['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) throw error;
        incomplete = true;
      }
    } else if (collect && !keep && !custodyFile.test(name) && stat.isFile() && stat.mtimeMs < cutoff
      && (capture.test(name) || (!p03 && entry.inOutput && !opaqueArchive.test(name)))
      && !(stat.size < 1_000_000 && /\.(?:json|txt|log|csv|tsv|ya?ml|xml|html|text)$/i.test(name))) {
      files.push({ path: entry.path, stat });
    }
  }
  return { first, bytes, newestMtimeMs, worktrees, incomplete, files };
}

function sameObservation(a, b) {
  return b && a.dev === b.dev && a.ino === b.ino && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

export async function reclaimLaneEvidence({ repo, apply = false, writeInventory, recordRemoval, now = Date.now() }) {
  if (process.platform !== 'linux' || !fs.lstatSync(join(repo, '.git'), { throwIfNoEntry: false })?.isDirectory()) return undefined;
  const activity = await readLaneActivity(repo, now);
  if (!activity) return undefined;
  const index = gitProbe(repo, ['ls-files', '-z', '--', ...roots]);
  if (index.error || index.status !== 0) throw new Error('Cannot observe tracked evidence paths');
  const tracked = new Set(index.stdout.split('\0').filter(Boolean).map(path => join(repo, path)));
  const branch = gitProbe(repo, ['rev-parse', '--verify', 'refs/heads/v0.3']);
  const v03 = branch.status === 0 ? branch.stdout.trim() : undefined;
  const cutoff = now - 7 * dayMs;
  const census = [];
  const selected = [];

  function observe(path, { device, permanent, p03 = false, grouped = false }) {
    const name = basename(path);
    const active = laneActive(name, activity, p03);
    const tree = inspectTree(path, { repo, v03, device, cutoff, collect: !active && !permanent && !grouped, p03, activity, tracked });
    if (!tree) return;
    const row = { path: relative(repo, path), bytes: tree.bytes, newestMtime: new Date(tree.newestMtimeMs).toISOString(),
      old: tree.newestMtimeMs < cutoff, active, status: null, reclaimableBytes: 0,
      ...(tree.worktrees.length ? { preservedWorktrees: tree.worktrees } : {}) };
    if (permanent) row.status = 'protected-root';
    else if (grouped) row.status = 'p03-ledger-hub';
    else if (active) row.status = 'board-or-ledger';
    else if (tree.incomplete) row.status = 'incomplete-tree';
    else if (!row.old && !p03) row.status = 'recent';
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
    v03, directories: census, removedPaths: 0, removedBytes: 0 };
  writeInventory?.(result);
  if (!apply) return result;

  // Re-read activity after the inventory traversal. Then verify the nominated
  // inode and parent before unlinking, including when a lane has moved a tree.
  const currentActivity = await readLaneActivity(repo, Date.now());
  if (!currentActivity) return result;
  for (const { path, row, tree, device, p03 } of applicable) {
    if (laneActive(basename(path), currentActivity, p03) || (p03 && !currentActivity.ledger)
      || !sameObservation(tree.first, fs.lstatSync(path, { throwIfNoEntry: false }))) continue;
    const currentTree = inspectTree(path, { repo, v03, device, cutoff, collect: true, p03, activity: currentActivity, tracked });
    if (!currentTree || currentTree.incomplete || (!p03 && currentTree.newestMtimeMs >= cutoff)) continue;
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
