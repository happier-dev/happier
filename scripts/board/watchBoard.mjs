import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { watch } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { defaultBoard, isBoardBroadcast } from './postBoardEntry.mjs';
import { createSharedBoardReader } from './sharedReader.mjs';

const usage = 'Usage: node scripts/board/watchBoard.mjs [--board <path> (default: the canonical BOARD.md; the archived handoff board only when named)] --name <caller> [--name <watched-lane>] [--self-name <sender-alias>] --seen <caller.jsonl> --heartbeat-ms <ms> [--reports <directory-or-*.md>] [--action-only] [--wake-regex <regex>] [--wake-on-backlog] [--affects <host|resource> ...]';

const reportVerdict = line => line.replace(/^#+\s*/, '').replaceAll('**', '').replace(/^status:?\s*/i, '');
const markdownCells = line => line.trim().slice(1).replace(/\|$/, '').split('|')
  .map(cell => cell.trim().replaceAll('**', '').replaceAll('`', ''));

function hasUnheldRows(lines) {
  let status = -1;
  let holder = -1;
  let listedOpen = false;
  for (const line of lines) {
    if (!line.trimStart().startsWith('|')) {
      status = -1;
      holder = -1;
      continue;
    }
    const cells = markdownCells(line);
    if (status < 0) {
      status = cells.findIndex(cell => /^(?:status|verdict|result)$/i.test(cell));
      holder = cells.findIndex(cell => /^(?:live holder|holder|assignee)$/i.test(cell));
      continue;
    }
    if (!/^(?:OPEN|PARTIAL|BLOCKED|UNASSIGNED)\b/i.test(cells[status] ?? '')) continue;
    listedOpen = true;
    if (holder < 0 || /^(?:[-–—]+|none|unassigned|unheld|no live holder)?$/i.test(cells[holder] ?? '')) return true;
  }
  if (listedOpen) return false;
  return lines.some(line => /\b(?:remains? open|open rows?)\b/i.test(line)
    && (/\b(?:no live holder|unassigned|unheld)\b/i.test(line)
      || !/\b(?:held by|assigned to|picked up by|live holder)\b/i.test(line)));
}

export async function watchBoard(args, { signal, onActions } = {}) {
  const { values } = parseArgs({ args, options: {
    board: { type: 'string', multiple: true }, name: { type: 'string', multiple: true },
    'self-name': { type: 'string', multiple: true },
    seen: { type: 'string' }, reports: { type: 'string', multiple: true },
    'heartbeat-ms': { type: 'string' }, 'wake-regex': { type: 'string' },
    'action-only': { type: 'boolean' },
    'wake-on-backlog': { type: 'boolean' }, affects: { type: 'string', multiple: true },
  } });
  const heartbeat = Number(values['heartbeat-ms']);
  const actionOnly = values['action-only'];
  if (!values.name?.length || !values.seen || (!signal && (!Number.isSafeInteger(heartbeat) || heartbeat <= 0))) throw new Error(usage);
  const resolvedBoards = await Promise.all((values.board ?? [defaultBoard]).map(async board => {
    try { return await fs.realpath(board); }
    catch (error) { if (error.code !== 'ENOENT') throw error; return path.resolve(board); }
  }));
  const boards = [...new Set(resolvedBoards)];
  const roots = [...new Set((values.reports ?? (onActions ? [] : ['lanes/*.md'])).map((root) => path.resolve(root.replace(/[\\/]\*\.md$/, ''))))];
  const names = new Set(values.name);
  // Recipient subscriptions include watched lanes; they are not caller identities.
  const selfNames = new Set([values.name[0], ...(values['self-name'] ?? [])]);
  const wakeRegex = values['wake-regex'] === undefined ? undefined : new RegExp(values['wake-regex']);
  // A broadcast names what it affects; a watcher that listed its own hosts and resources sleeps through the rest.
  const affects = (values.affects ?? []).map((tag) => tag.trim().toLowerCase()).filter(Boolean);
  const concerns = tags => !tags || affects.length === 0 || /\ball\b/.test(tags) || affects.some((tag) => tags.includes(tag));
  const seenPath = path.resolve(values.seen);
  const seen = new Set();
  const reports = new Set();
  const reportKey = (file, line, digest) => JSON.stringify([file, digest ?? line]);
  let history = '';
  try { history = await fs.readFile(seenPath, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  for (const line of history.split('\n').filter(Boolean)) {
    const item = JSON.parse(line);
    if (item.heading) seen.add(item.heading);
    else if (item.report) reports.add(reportKey(item.report, item.line, item.digest));
  }
  let baseline = history.trim() === '' && !values['wake-on-backlog'];
  const baselineBoards = new Set(boards);
  const baselineItems = [];
  await fs.mkdir(path.dirname(seenPath), { recursive: true });
  const record = async (item) => {
    const line = JSON.stringify(item) + '\n';
    if (baseline) baselineItems.push(line);
    else await fs.appendFile(seenPath, line);
  };
  const watchers = new Map();
  const observedRoots = new Set();
  const readBoard = createSharedBoardReader(names);
  const expiry = new AbortController();
  let pending = new Map();
  let notify;
  let watchError;
  function observe(directory, source, relevant) {
    const subscription = { source, relevant };
    const existing = watchers.get(directory);
    if (existing) { existing.subscriptions.push(subscription); return; }
    const subscriptions = [subscription];
    const watcher = watch(directory, (event, name) => {
      const filename = name === null ? null : String(name);
      for (const { source, relevant } of subscriptions) {
        if (filename !== null && !relevant(filename)) continue;
        const change = pending.get(source) ?? { files: new Set(), rescan: false };
        if (filename === null || directory !== source && observedRoots.has(source)) change.rescan = true;
        else change.files.add(filename);
        if (event === 'rename' && directory !== source) change.replaced = true;
        pending.set(source, change);
      }
      if (pending.size > 0) notify?.();
    });
    watcher.on('error', (error) => { watchError = error; expiry.abort(); notify?.(); });
    watchers.set(directory, { watcher, subscriptions });
  }
  const read = async (file) => {
    try { return await fs.readFile(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
  };
  async function scan(initial, changed) {
    let wake = false;
    const actions = [];
    const emit = line => onActions ? actions.push(line) : process.stdout.write(line + '\n');
    const silent = baseline;
    // Establish report baselines before emitting initial board headings. A caller
    // can act on delivered output immediately without racing report initialization.
    for (const root of roots) {
      if (!initial && !changed.has(root)) continue;
      let entries;
      const change = changed?.get(root);
      try {
        if (change?.replaced && observedRoots.delete(root)) {
          watchers.get(root)?.watcher.close();
          watchers.delete(root);
        }
        if (!observedRoots.has(root)) {
          observe(root, root, (filename) => filename.endsWith('.md'));
          observedRoots.add(root);
        }
        entries = initial || change?.rescan || change?.replaced
          ? (await fs.readdir(root, { withFileTypes: true })).filter(entry => entry.isFile()).map(entry => entry.name)
          : change.files;
      }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      for (const entry of entries) {
        if (!entry.endsWith('.md')) continue;
        const file = path.join(root, entry);
        if (!initial && !change?.rescan && !change?.replaced) {
          const info = await fs.lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
          if (!info?.isFile()) continue;
        }
        const content = await read(file);
        const lines = content.split(/\r?\n/);
        const title = '# ' + path.basename(file, '.md');
        const summary = lines[0].toLowerCase() === title.toLowerCase() ? lines.slice(1).find(item => item.trim()) : null;
        const line = summary && /^PARTIAL\b/i.test(reportVerdict(summary)) ? summary : lines[0];
        const verdict = reportVerdict(line);
        const partial = /^PARTIAL\b/i.test(verdict);
        const digest = partial ? createHash('sha256').update(content).digest('hex') : undefined;
        const key = reportKey(file, line, digest);
        if (reports.has(key)) continue;
        reports.add(key);
        await record({ report: file, line, ...(digest && { digest }) });
        const terminal = /^[A-Z][A-Z_]{2,}\b/.test(verdict) && !/^(?:IN[ _]PROGRESS|RUNNING)\b/.test(verdict);
        if (!silent && (partial ? hasUnheldRows(lines) : terminal)) {
          emit(`${file}: ${line}`);
          wake = true;
        }
      }
    }
    for (const board of boards) {
      if (!initial && !changed.has(board)) continue;
      const headings = await readBoard(board, expiry.signal);
      if (headings === null) continue;
      baselineBoards.delete(board);
      for (const { heading, sender, entries, kind, affects: tags } of headings) {
        // Exact names only: a post that merely mentions a lane never reaches it.
        const addressed = (entry) => entry !== undefined && [...entry.names].some((name) => names.has(name));
        const directlyAddressed = entries.some(addressed);
        const broadcast = isBoardBroadcast({ entries, kind });
        if (!broadcast && !directlyAddressed) continue;
        if (seen.has(heading)) continue;
        await record({ heading });
        seen.add(heading);
        if (silent) continue;
        const isRoleTagged = entries.some((entry) => entry.role);
        const actionAddressed = entries.some((entry) => entry.role === 'act' && addressed(entry));
        const firstAddressed = addressed(entries[0]);
        let wakesNow;
        if (onActions && (!directlyAddressed || !entries.some(entry => addressed(entry) && entry.role !== 'info'))) {
          continue;
        }
        if (actionOnly) {
          wakesNow = actionAddressed
            || (['ASK', 'HOLD', 'LIFTED'].includes(kind) && !isRoleTagged && firstAddressed)
            || (kind === 'URGENT' && directlyAddressed)
            || (kind === 'RULING' && entries.some((entry) => entry.role !== 'info' && addressed(entry)))
            || (broadcast && concerns(tags));
        } else if (isRoleTagged && (!broadcast || directlyAddressed)) {
          wakesNow = actionAddressed;
        } else {
          const elsewhere = broadcast && !directlyAddressed && !concerns(tags);
          wakesNow = !(!firstAddressed && ['RESULT', 'CLAIM'].includes(kind)) && (firstAddressed
            || (!elsewhere && ['ASK', 'URGENT', 'HOLD', 'LIFTED', 'RULING'].includes(kind)) || wakeRegex?.test(heading));
        }
        const shouldWake = !selfNames.has(sender) && wakesNow;
        if (!actionOnly || shouldWake) emit(heading);
        if (shouldWake) wake = true;
      }
    }
    // A timed-out first scan can rearm with an empty cursor. A partial set of
    // records would make that rearm treat older actions as new work.
    if (silent && baselineBoards.size === 0) {
      await record({ baseline: true });
      await fs.appendFile(seenPath, baselineItems.join(''));
      baseline = false;
      baselineItems.length = 0;
    }
    if (onActions && actions.length && !signal.aborted) onActions(actions);
    return wake && !onActions;
  }
  const stop = () => { expiry.abort(); notify?.(); };
  const timer = signal ? undefined : setTimeout(stop, heartbeat);
  signal?.addEventListener('abort', stop, { once: true });
  if (signal?.aborted) stop();
  try {
    for (const board of boards) observe(path.dirname(board), board, (filename) => filename === path.basename(board));
    for (const root of roots) {
      // Watch the parent too so a not-yet-created default lanes directory can appear.
      try { observe(path.dirname(root), root, (filename) => filename === path.basename(root)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    if (await scan(true)) return;
    for (;;) {
      if (watchError) throw watchError;
      if (expiry.signal.aborted) {
        if (!actionOnly) process.stdout.write('HEARTBEAT\n');
        return;
      }
      if (pending.size === 0) await new Promise((resolve) => { notify = resolve; });
      notify = undefined;
      const changed = pending;
      pending = new Map();
      if (changed.size > 0 && await scan(false, changed)) return;
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    for (const { watcher } of watchers.values()) watcher.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  watchBoard(process.argv.slice(2)).catch((error) => { console.error(error.message); process.exitCode = 1; });
}
