import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { watch } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { defaultBoard, readBoardHeadings } from './postBoardEntry.mjs';

const usage = 'Usage: node scripts/board/watchBoard.mjs [--board <path> (default: the canonical BOARD.md; the archived handoff board only when named)] --name <caller> [--name <watched-lane>] [--self-name <sender-alias>] --seen <caller.jsonl> --heartbeat-ms <ms> [--reports <directory-or-*.md>] [--wake-regex <regex>] [--wake-on-backlog] [--affects <host|resource> ...]';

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

async function main() {
  const { values } = parseArgs({ options: {
    board: { type: 'string', multiple: true }, name: { type: 'string', multiple: true },
    'self-name': { type: 'string', multiple: true },
    seen: { type: 'string' }, reports: { type: 'string', multiple: true },
    'heartbeat-ms': { type: 'string' }, 'wake-regex': { type: 'string' },
    'wake-on-backlog': { type: 'boolean' }, affects: { type: 'string', multiple: true },
  } });
  const heartbeat = Number(values['heartbeat-ms']);
  if (!values.name?.length || !values.seen || !Number.isSafeInteger(heartbeat) || heartbeat <= 0) throw new Error(usage);
  const boards = [...new Set((values.board ?? [defaultBoard]).map((board) => path.resolve(board)))];
  const roots = [...new Set((values.reports ?? ['lanes/*.md']).map((root) => path.resolve(root.replace(/[\\/]\*\.md$/, ''))))];
  const names = new Set(values.name);
  // Recipient subscriptions include watched lanes; they are not caller identities.
  const selfNames = new Set([values.name[0], ...(values['self-name'] ?? [])]);
  const wakeRegex = values['wake-regex'] === undefined ? undefined : new RegExp(values['wake-regex']);
  // A broadcast names what it affects; a watcher that listed its own hosts and resources sleeps through the rest.
  const affects = (values.affects ?? []).map((tag) => tag.trim().toLowerCase()).filter(Boolean);
  const concerns = (content, heading) => {
    if (affects.length === 0) return true;
    const tagged = /^\s*affects:\s*(.+)$/im.exec(content.slice(content.indexOf(heading) + heading.length).split(/\r?\n/, 4).join('\n').split(/^### /m)[0]);
    if (!tagged) return true;
    const tags = tagged[1].toLowerCase();
    return /\ball\b/.test(tags) || affects.some((tag) => tags.includes(tag));
  };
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
  const baseline = history.trim() === '' && !values['wake-on-backlog'];
  await fs.mkdir(path.dirname(seenPath), { recursive: true });
  const record = (item) => fs.appendFile(seenPath, JSON.stringify(item) + '\n');
  const watchers = new Map();
  const observedRoots = new Set();
  let pending = new Set();
  let notify;
  let watchError;
  function observe(directory, source, relevant) {
    const subscription = { source, relevant };
    const existing = watchers.get(directory);
    if (existing) { existing.subscriptions.push(subscription); return; }
    const subscriptions = [subscription];
    const watcher = watch(directory, (_event, filename) => {
      for (const { source, relevant } of subscriptions) {
        if (filename === null || relevant(String(filename))) pending.add(source);
      }
      if (pending.size > 0) notify?.();
    });
    watcher.on('error', (error) => { watchError = error; notify?.(); });
    watchers.set(directory, { watcher, subscriptions });
  }
  const read = async (file) => {
    try { return await fs.readFile(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
  };
  async function scan(initial, changed) {
    let wake = false;
    const silent = initial && baseline;
    // Establish report baselines before emitting initial board headings. A caller
    // can act on delivered output immediately without racing report initialization.
    for (const root of roots) {
      if (!initial && !changed.has(root)) continue;
      let entries;
      try {
        if (!observedRoots.has(root)) {
          observe(root, root, (filename) => filename.endsWith('.md'));
          observedRoots.add(root);
        }
        entries = await fs.readdir(root, { withFileTypes: true });
      }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
        const file = path.join(root, entry.name);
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
          process.stdout.write(`${file}: ${line}\n`);
          wake = true;
        }
      }
    }
    for (const board of boards) {
      if (!initial && !changed.has(board)) continue;
      const content = await read(board);
      for (const { heading, sender, entries, kind } of readBoardHeadings(content)) {
        // Exact names only: a post that merely mentions a lane never reaches it.
        const addressed = (entry) => entry !== undefined && [...entry.names].some((name) => names.has(name));
        const broadcast = entries.some((entry) => entry.raw.toLowerCase() === 'all leads') && ['URGENT', 'RULING', 'HOLD'].includes(kind);
        if (!broadcast && !entries.some(addressed)) continue;
        if (seen.has(heading)) continue;
        await record({ heading });
        seen.add(heading);
        if (silent) continue;
        process.stdout.write(heading + '\n');
        // Informational cc posts remain delivered/seen, but cannot end this watch alone.
        const informationalCc = !addressed(entries[0]) && ['RESULT', 'CLAIM'].includes(kind);
        const elsewhere = broadcast && !entries.some(addressed) && !concerns(content, heading);
        const wakesNow = !informationalCc && (addressed(entries[0])
          || (!elsewhere && ['ASK', 'URGENT', 'HOLD', 'LIFTED', 'RULING'].includes(kind)) || wakeRegex?.test(heading));
        if (!selfNames.has(sender) && wakesNow) wake = true;
      }
    }
    // Persist initialization even when there were no current items to record.
    if (silent) await record({ baseline: true });
    return wake;
  }
  let expired = false;
  const timer = setTimeout(() => { expired = true; notify?.(); }, heartbeat);
  try {
    for (const board of boards) observe(path.dirname(board), board, (filename) => filename === path.basename(board));
    for (const root of roots) {
      // Watch the parent too so a not-yet-created default lanes directory can appear.
      try { observe(path.dirname(root), root, (filename) => filename === path.basename(root)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    if (await scan(true)) return;
    for (;;) {
      if (watchError) throw watchError;
      if (expired) { process.stdout.write('HEARTBEAT\n'); return; }
      if (pending.size === 0) await new Promise((resolve) => { notify = resolve; });
      notify = undefined;
      const changed = pending;
      pending = new Set();
      if (changed.size > 0 && await scan(false, changed)) return;
    }
  } finally {
    clearTimeout(timer);
    for (const { watcher } of watchers.values()) watcher.close();
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
